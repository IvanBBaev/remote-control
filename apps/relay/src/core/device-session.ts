import {
  encodeFrame,
  negotiateVersion,
  parseFrame,
  VERSION_TABLE,
  type Clock,
  type Envelope,
  type Frame,
  type Hello,
  type PresenceEntry,
  type RelayErrorCode,
} from '@remote-control/protocol';
import type { Logger } from 'pino';

import type { DeviceIdentity } from '../ports/device-directory.js';
import type { DeviceRevocations } from '../ports/device-revocations.js';
import type { HubConnection, HubPort } from '../ports/hub.js';
import type { PeerSocket } from '../ports/peer-socket.js';
import type { Timer, TimerHandle } from '../ports/timer.js';
import {
  BACKPRESSURE_BYTES,
  CLOSE_GRACE_MS,
  CloseCode,
  FRAMES_PER_SECOND,
  HELLO_TIMEOUT_MS,
  LAST_SEEN_INTERVAL_MS,
  PING_INTERVAL_MS,
  SILENCE_LIMIT_MS,
} from './hub-limits.js';
import { TokenBucket } from './token-bucket.js';

/** Frames a socket may send between `hello` and `hello_ok`; they are replayed after it. */
const MAX_EARLY_FRAMES = FRAMES_PER_SECOND;

/** What the transport adapter calls for one accepted socket. */
export interface SocketEvents {
  /** A text message (`string`) or a binary one (`null`, always refused). */
  message(data: string | null): void;
  /** A protocol-level pong. */
  pong(): void;
  /** The socket is gone (closed or terminated). */
  closed(): void;
}

type Phase = 'awaiting_hello' | 'joining' | 'open' | 'closed';

export interface DeviceSessionDeps {
  readonly clock: Clock;
  readonly timer: Timer;
  readonly hub: HubPort;
  readonly logger: Logger;
  /** Revoked pairings replayed to an agent after `hello_ok` (M1-10); none when absent. */
  readonly revocations?: Pick<DeviceRevocations, 'revokedPeers'>;
}

/** The router operations available to one authenticated socket. */
interface SessionRouter {
  readonly deps: DeviceSessionDeps;
  readonly draining: boolean;
  forget(session: DeviceSession): void;
  markSeen(deviceId: string, now: number): Promise<void>;
  presenceSnapshot(identity: DeviceIdentity): Promise<PresenceEntry[]>;
  broadcastPresence(identity: DeviceIdentity, online: boolean): void;
  route(sender: DeviceSession, envelope: Envelope, text: string): Promise<void>;
  forwardAck(recipient: DeviceSession, ids: readonly string[]): void;
}

/** One socket's state machine: hello deadline, rate limit, heartbeat, dispatch. */
export class DeviceSession implements HubConnection, SocketEvents {
  #phase: Phase = 'awaiting_hello';
  #attached = false;
  #lastActivity: number;
  #lastMarkedAt: number;
  #helloTimer: TimerHandle | undefined;
  #heartbeat: TimerHandle | undefined;
  #terminator: TimerHandle | undefined;
  readonly #bucket: TokenBucket;
  readonly #early: string[] = [];
  /** The last routed frame; the next one waits for it so a sender's order holds. */
  #routing: Promise<void> | undefined;

  constructor(
    private readonly router: SessionRouter,
    readonly identity: DeviceIdentity,
    private readonly socket: PeerSocket,
  ) {
    const { clock, timer } = router.deps;
    this.#lastActivity = clock.now();
    this.#lastMarkedAt = this.#lastActivity;
    this.#bucket = new TokenBucket(clock, {
      capacity: FRAMES_PER_SECOND,
      perSecond: FRAMES_PER_SECOND,
    });
    this.#helloTimer = timer.after(HELLO_TIMEOUT_MS, () => {
      if (this.#phase === 'awaiting_hello') this.close(CloseCode.policy, 'hello timeout');
    });
    this.#scheduleHeartbeat(PING_INTERVAL_MS);
  }

  get attached(): boolean {
    return this.#attached;
  }

  // ── HubConnection ────────────────────────────────────────────────────────────────

  send(text: string): boolean {
    if (this.#phase === 'closed' || this.socket.bufferedAmount > BACKPRESSURE_BYTES) return false;
    this.socket.send(text);
    return true;
  }

  close(code: number, reason: string): void {
    if (this.#phase === 'closed') return;
    this.#phase = 'closed';
    this.#stopTimers();
    this.socket.close(code, reason);
    this.#terminator = this.router.deps.timer.after(CLOSE_GRACE_MS, () => this.socket.terminate());
  }

  /** Drain: 1012 without presence broadcasts (the whole replica is going away). */
  shutdown(): void {
    this.close(CloseCode.serviceRestart, 'service restart');
  }

  // ── SocketEvents ─────────────────────────────────────────────────────────────────

  message(data: string | null): void {
    if (this.#phase === 'closed') return;
    if (!this.#bucket.take()) {
      this.close(CloseCode.policy, 'rate limited');
      return;
    }
    this.#lastActivity = this.router.deps.clock.now();
    if (data === null) {
      this.close(CloseCode.policy, 'binary frames are not accepted');
      return;
    }
    if (this.#phase === 'joining') {
      if (this.#early.length >= MAX_EARLY_FRAMES) this.close(CloseCode.policy, 'too early');
      else this.#early.push(data);
      return;
    }
    this.#dispatch(data);
  }

  pong(): void {
    this.#lastActivity = this.router.deps.clock.now();
  }

  closed(): void {
    this.#phase = 'closed';
    this.#stopTimers();
    this.#terminator?.cancel();
    this.router.forget(this);
    if (!this.#attached) return;
    this.#attached = false;
    const draining = this.router.draining;
    if (!this.router.deps.hub.detach(this, draining ? 'drain' : undefined) || draining) return;
    this.router.broadcastPresence(this.identity, false);
    void this.router.markSeen(this.identity.deviceId, this.router.deps.clock.now());
  }

  /** Sends an `error` frame (never closes). */
  error(code: RelayErrorCode, ref: string | null, message: string): void {
    this.send(encodeFrame({ v: VERSION_TABLE.v, kind: 'error', code, ref, message }));
  }

  // ── internals ────────────────────────────────────────────────────────────────────

  #dispatch(text: string): void {
    const parsed = parseFrame(text);
    if (!parsed.ok) {
      if (parsed.error.code === 'unsupported_version') {
        this.error('unsupported_version', null, 'unsupported protocol version');
      }
      this.close(parsed.error.closeCode, parsed.error.code);
      return;
    }
    const frame: Frame = parsed.frame;
    if (this.#phase === 'awaiting_hello') {
      if (frame.kind === 'hello') void this.#hello(frame);
      else this.close(CloseCode.policy, 'expected hello');
      return;
    }
    switch (frame.kind) {
      case 'data':
        this.#route(frame, text);
        return;
      case 'ack':
        this.router.forwardAck(this, frame.ids);
        return;
      case 'ping':
        this.send(
          encodeFrame({
            v: VERSION_TABLE.v,
            kind: 'pong',
            t: frame.t,
            relayTs: this.router.deps.clock.now(),
          }),
        );
        return;
      default:
        // A second `hello`, or a frame only the relay may send.
        this.close(CloseCode.policy, 'unexpected frame');
    }
  }

  /** Routes `frame` now, or after the previous frame if that one is still awaiting. */
  #route(frame: Envelope, text: string): void {
    const run = (): Promise<void> =>
      this.router.route(this, frame, text).catch((error: unknown) => {
        this.router.deps.logger.error(
          { event: 'route_failed', device_id: this.identity.deviceId, err: error },
          'routing failed',
        );
      });
    const routing = this.#routing === undefined ? run() : this.#routing.then(run);
    this.#routing = routing;
    void routing.then(() => {
      if (this.#routing === routing) this.#routing = undefined;
    });
  }

  async #hello(hello: Hello): Promise<void> {
    this.#helloTimer?.cancel();
    if (hello.client.kind !== this.identity.kind) {
      this.close(CloseCode.policy, 'client kind mismatch');
      return;
    }
    const protocol = negotiateVersion(hello.protocol);
    if (protocol === null) {
      this.error('unsupported_version', null, 'no common protocol version');
      this.close(CloseCode.unsupportedVersion, 'unsupported_version');
      return;
    }
    this.#phase = 'joining';
    let presence: PresenceEntry[];
    let revokedPeers: string[] = [];
    try {
      presence = await this.router.presenceSnapshot(this.identity);
      const revocations = this.router.deps.revocations;
      if (this.identity.kind === 'agent' && revocations !== undefined) {
        revokedPeers = await revocations.revokedPeers(this.identity.deviceId);
      }
    } catch (error) {
      this.router.deps.logger.error(
        { event: 'presence_failed', device_id: this.identity.deviceId, err: error },
        'presence snapshot failed',
      );
      this.close(CloseCode.serviceRestart, 'try again');
      return;
    }
    // The socket may have closed, or the relay started draining, while we waited.
    if (this.#phase !== 'joining') return;
    const result = this.router.deps.hub.attach(this);
    if (!result.ok) {
      this.close(CloseCode.policy, 'device cap');
      return;
    }
    this.#attached = true;
    if (result.superseded !== undefined) {
      result.superseded.close(CloseCode.superseded, 'superseded');
    }
    this.#phase = 'open';
    const now = this.router.deps.clock.now();
    this.send(
      encodeFrame({
        v: VERSION_TABLE.v,
        kind: 'hello_ok',
        protocol,
        min_supported: VERSION_TABLE.min_supported,
        deviceId: this.identity.deviceId,
        relayTs: now,
        presence,
      }),
    );
    // An agent offline at revocation time learns it now and drops the peer key (M1-10).
    for (const deviceId of revokedPeers) {
      this.send(encodeFrame({ v: VERSION_TABLE.v, kind: 'peer_revoked', deviceId }));
    }
    if (result.superseded === undefined) this.router.broadcastPresence(this.identity, true);
    this.#lastMarkedAt = now;
    void this.router.markSeen(this.identity.deviceId, now);
    for (const early of this.#early.splice(0)) {
      if (this.#phase !== 'open') break;
      this.#dispatch(early);
    }
  }

  #scheduleHeartbeat(ms: number): void {
    this.#heartbeat = this.router.deps.timer.after(ms, () => this.#tick());
  }

  /** D15: ping every 25 s; terminate after 35 s without any inbound frame or pong. */
  #tick(): void {
    const now = this.router.deps.clock.now();
    const silentFor = now - this.#lastActivity;
    if (silentFor >= SILENCE_LIMIT_MS) {
      this.router.deps.logger.info(
        { event: 'socket_silent', device_id: this.identity.deviceId },
        'terminating a silent socket',
      );
      this.#phase = 'closed';
      this.#stopTimers();
      this.socket.terminate();
      return;
    }
    this.socket.ping();
    if (this.#attached && now - this.#lastMarkedAt >= LAST_SEEN_INTERVAL_MS) {
      this.#lastMarkedAt = now;
      void this.router.markSeen(this.identity.deviceId, now);
    }
    this.#scheduleHeartbeat(Math.min(PING_INTERVAL_MS, SILENCE_LIMIT_MS - silentFor));
  }

  #stopTimers(): void {
    this.#helloTimer?.cancel();
    this.#heartbeat?.cancel();
  }
}
