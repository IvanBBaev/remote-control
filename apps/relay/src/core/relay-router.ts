import {
  encodeFrame,
  VERSION_TABLE,
  type Envelope,
  type PresenceEntry,
} from '@remote-control/protocol';

import type { DeviceDirectory, DeviceIdentity } from '../ports/device-directory.js';
import type { HubConnection } from '../ports/hub.js';
import type { PeerSocket } from '../ports/peer-socket.js';
import {
  admitAllCommands,
  ignoreAudit,
  ignorePendingRequests,
  type AuditSink,
  type CommandGate,
  type PendingRequestSink,
} from '../ports/relay-seams.js';
import type { AccountQuotas, QuotaName, QuotaVerdict } from './account-quotas.js';
import { AckTracker } from './ack-tracker.js';
import { DeviceSession, type DeviceSessionDeps, type SocketEvents } from './device-session.js';

export type { SocketEvents } from './device-session.js';

/** Largest presence snapshot `hello_ok` carries (D14). */
const MAX_PRESENCE = 32;

export interface RelayRouterDeps extends DeviceSessionDeps {
  readonly directory: DeviceDirectory;
  readonly commandGate?: CommandGate;
  readonly pending?: PendingRequestSink;
  readonly audit?: AuditSink;
  /** Per-account abuse bounds (P-5); none when absent. */
  readonly quotas?: AccountQuotas;
}

/** Counters for metrics and tests; headers only (I3). */
export interface RelayStats {
  /** Envelopes addressed to a device of another user (or no device at all), dropped. */
  crossTenantDrops: number;
  /** Envelopes not sent because the recipient's socket had > 1 MiB queued. */
  backpressureDrops: number;
}

/**
 * The relay's message core (D14, D15, 03 §5): authenticated sockets go through
 * `hello` → `hello_ok`, then their envelopes are routed by header to devices of the same
 * user only. Payloads are opaque and never logged or stored (I3, D4, D19).
 */
export class RelayRouter {
  readonly stats: RelayStats = { crossTenantDrops: 0, backpressureDrops: 0 };
  readonly #sessions = new Set<DeviceSession>();
  readonly #acks: AckTracker;
  readonly #gate: CommandGate;
  readonly #pending: PendingRequestSink;
  readonly #audit: AuditSink;
  #draining = false;

  constructor(readonly deps: RelayRouterDeps) {
    this.#gate = deps.commandGate ?? admitAllCommands;
    this.#pending = deps.pending ?? ignorePendingRequests;
    this.#audit = deps.audit ?? ignoreAudit;
    this.#acks = new AckTracker(deps.timer, (delivery) => this.#pending.unacked(delivery));
    deps.hub.cluster?.bind({
      ack: (userId, recipientId, ids) => this.#settle(userId, recipientId, ids),
      lost: (device, localPeers) => this.#announce(device, false, localPeers),
    });
  }

  /** Starts serving an upgraded socket whose identity was established before the upgrade. */
  accept(identity: DeviceIdentity, socket: PeerSocket): SocketEvents {
    const session = new DeviceSession(this, identity, socket);
    this.#sessions.add(session);
    return session;
  }

  /** Sockets currently open (any phase). */
  get openSockets(): number {
    return this.#sessions.size;
  }

  /** Deliveries awaiting an ack. */
  get trackedDeliveries(): number {
    return this.#acks.size;
  }

  get draining(): boolean {
    return this.#draining;
  }

  /**
   * Shutdown (D15, 03 §5.13): closes every socket with 1012, terminates the ones that do
   * not finish the closing handshake within {@link CLOSE_GRACE_MS}, stamps `last_seen_at`
   * of every connected device and forgets every ack timer.
   */
  async drain(): Promise<number> {
    this.#draining = true;
    const sessions = [...this.#sessions];
    const seen = sessions.filter((session) => session.attached).map((s) => s.identity.deviceId);
    for (const session of sessions) session.shutdown();
    this.#acks.clear();
    const now = this.deps.clock.now();
    await Promise.all(seen.map((deviceId) => this.markSeen(deviceId, now)));
    return sessions.length;
  }

  /** @internal */
  forget(session: DeviceSession): void {
    this.#sessions.delete(session);
  }

  /** @internal Writes `last_seen_at`; a failure is logged, never thrown. */
  async markSeen(deviceId: string, now: number): Promise<void> {
    try {
      await this.deps.directory.markSeen(deviceId, now);
    } catch (error) {
      this.deps.logger.warn(
        { event: 'last_seen_failed', device_id: deviceId, err: error },
        'could not write last_seen_at',
      );
    }
  }

  /** @internal The `hello_ok` presence snapshot: the user's other live devices. */
  async presenceSnapshot(identity: DeviceIdentity): Promise<PresenceEntry[]> {
    const now = this.deps.clock.now();
    const devices = await this.deps.directory.listDevices(identity.userId);
    return devices
      .filter((device) => device.revokedAt === null && device.id !== identity.deviceId)
      .slice(0, MAX_PRESENCE)
      .map((device) => {
        const online = this.deps.hub.connection(identity.userId, device.id) !== undefined;
        return {
          deviceId: device.id,
          kind: device.kind,
          name: device.name.slice(0, 64) || device.kind,
          online,
          lastSeen: online ? now : device.lastSeenAt,
        };
      });
  }

  /** @internal Tells the user's other devices that `identity` came online or left. */
  broadcastPresence(identity: DeviceIdentity, online: boolean): void {
    this.#announce(identity, online, this.deps.hub.connections(identity.userId));
  }

  #announce(identity: DeviceIdentity, online: boolean, peers: readonly HubConnection[]): void {
    if (this.#draining) return;
    const text = encodeFrame({
      v: VERSION_TABLE.v,
      kind: 'presence',
      deviceId: identity.deviceId,
      online,
      at: this.deps.clock.now(),
    });
    for (const peer of peers) {
      if (peer.identity.deviceId !== identity.deviceId) peer.send(text);
    }
  }

  /** @internal Routes one envelope from `sender` (already parsed; `text` is forwarded as is). */
  async route(sender: DeviceSession, envelope: Envelope, text: string): Promise<void> {
    const { identity } = sender;
    if (envelope.from !== identity.deviceId || envelope.to === identity.deviceId) {
      sender.error('bad_frame', envelope.id, 'sender or recipient does not match the socket');
      return;
    }
    const now = this.deps.clock.now();
    if (envelope.expiresAt !== null && envelope.expiresAt <= now) {
      sender.error('expired', envelope.id, 'envelope expired');
      return;
    }
    if (!this.#withinQuotas(sender, envelope, text)) return;
    if (envelope.cls === 'command') {
      // The gate may answer asynchronously (ADR 0016); DeviceSession routes one frame at a
      // time, so a command is not overtaken by the sender's next frame.
      let admitted: boolean;
      try {
        const answer = this.#gate.admit(envelope, identity);
        admitted = typeof answer === 'boolean' ? answer : await answer;
      } catch (error) {
        this.deps.logger.error(
          {
            event: 'gate_failed',
            device_id: identity.deviceId,
            envelope_id: envelope.id,
            err: error,
          },
          'decision check failed',
        );
        sender.error('unverified', envelope.id, 'decision could not be checked');
        return;
      }
      if (!admitted) {
        this.deps.logger.warn(
          {
            event: 'command_refused',
            reason: 'unverified',
            user_id: identity.userId,
            device_id: identity.deviceId,
            envelope_id: envelope.id,
          },
          'command without a verified decision dropped',
        );
        sender.error('unverified', envelope.id, 'decision not verified');
        return;
      }
      if (envelope.to !== null) this.deps.quotas?.userActed(envelope.to);
    }
    if (envelope.to === null) {
      for (const peer of this.deps.hub.connections(identity.userId)) {
        if (peer.identity.deviceId !== identity.deviceId)
          this.#deliver(sender, peer, envelope, text);
      }
      return;
    }
    const target = this.deps.hub.connection(identity.userId, envelope.to);
    if (target !== undefined) {
      this.#deliver(sender, target, envelope, text);
      return;
    }
    const owner = await this.deps.directory.ownerOf(envelope.to);
    if (owner === identity.userId) {
      this.#pending.undelivered({
        envelopeId: envelope.id,
        userId: identity.userId,
        from: identity.deviceId,
        to: envelope.to,
        cls: envelope.cls,
        expiresAt: envelope.expiresAt,
        ...(envelope.pushBlob === undefined ? {} : { pushBlob: envelope.pushBlob }),
      });
      return;
    }
    this.stats.crossTenantDrops += 1;
    this.deps.logger.warn(
      {
        event: 'envelope_dropped',
        reason: owner === undefined ? 'unknown_device' : 'cross_tenant',
        user_id: identity.userId,
        device_id: identity.deviceId,
        envelope_id: envelope.id,
      },
      'envelope for a device outside the user dropped',
    );
    sender.error('unknown_device', envelope.id, 'unknown recipient');
  }

  /** Charges the account's quotas (P-5); a refusal is answered `rate_limited` and audited once. */
  #withinQuotas(sender: DeviceSession, envelope: Envelope, text: string): boolean {
    const quotas = this.deps.quotas;
    if (quotas === undefined) return true;
    const { identity } = sender;
    const checks: [QuotaName, () => QuotaVerdict][] = [
      ['bytes', () => quotas.bytes(identity.userId, Buffer.byteLength(text))],
    ];
    if (envelope.cls === 'command')
      checks.push(['commands', () => quotas.command(identity.userId)]);
    if (envelope.cls === 'request') {
      checks.push([
        'pending',
        () => quotas.requestOpened(identity.deviceId, envelope.to, envelope.id, envelope.expiresAt),
      ]);
    }
    for (const [quota, check] of checks) {
      const verdict = check();
      if (verdict.ok) continue;
      if (verdict.first) {
        this.#audit.quotaExceeded(identity.userId, identity.deviceId, quota);
        this.deps.logger.warn(
          {
            event: 'quota_exceeded',
            quota,
            user_id: identity.userId,
            device_id: identity.deviceId,
          },
          'account quota exceeded',
        );
      }
      sender.error('rate_limited', envelope.id, `${quota} quota exceeded`);
      return false;
    }
    return true;
  }

  /** @internal Forwards the recipient's `ack` to each original sender (D4). */
  forwardAck(recipient: DeviceSession, ids: readonly string[]): void {
    const { userId, deviceId } = recipient.identity;
    this.#settle(userId, deviceId, ids);
    // The envelope may have been routed (and tracked) by another replica (ADR 0012).
    this.deps.hub.cluster?.publishAck(userId, deviceId, ids);
  }

  #settle(userId: string, recipientId: string, ids: readonly string[]): void {
    const bySender = this.#acks.ack(recipientId, ids);
    for (const [from, settled] of bySender) {
      this.deps.hub
        .connection(userId, from)
        ?.send(encodeFrame({ v: VERSION_TABLE.v, kind: 'ack', ids: settled }));
    }
  }

  #deliver(sender: DeviceSession, target: HubConnection, envelope: Envelope, text: string): void {
    if (!target.send(text)) {
      this.stats.backpressureDrops += 1;
      sender.error('rate_limited', envelope.id, 'recipient is not reading');
    } else if (envelope.cls === 'command' && envelope.decisionHash !== undefined) {
      this.#audit.decisionForwarded(sender.identity, envelope.decisionHash);
    }
    this.#acks.track({
      envelopeId: envelope.id,
      userId: sender.identity.userId,
      from: sender.identity.deviceId,
      to: target.identity.deviceId,
      watch: envelope.cls === 'request' && target.identity.kind === 'phone',
      expiresAt: envelope.expiresAt,
      ...(envelope.pushBlob === undefined ? {} : { pushBlob: envelope.pushBlob }),
    });
  }
}
