import {
  encodeFrame,
  parseFrame,
  parseUpgradeRequired,
  REVOKED_CLOSE_CODE,
  VERSION_TABLE,
  type Envelope,
  type Frame,
  type HelloOk,
  type Presence,
  type RelayError,
} from '@remote-control/protocol';

import type { Clock } from '../ports/clock.js';
import type { Random } from '../ports/random.js';
import type { Timer, TimerHandle } from '../ports/timer.js';
import type { WebSocketConnection, WebSocketFactory } from '../ports/web-socket.js';

/** First reconnect delay ceiling (D15). */
export const BACKOFF_MIN_MS = 1_000;
/** Largest reconnect delay ceiling (D15). */
export const BACKOFF_MAX_MS = 60_000;
/** The relay must answer `hello` within this time, or the socket is dropped. */
export const HELLO_OK_TIMEOUT_MS = 10_000;
/** How often a held connect attempt (`canConnect` said no) asks again. */
export const HOLD_RETRY_MS = 2_000;
const PING_INTERVAL_MS = 25_000;
const INBOUND_TIMEOUT_MS = 35_000;
const HEARTBEAT_TIMEOUT_CODE = 4008;
/** The attempt from which {@link backoffDelay} stays at its ceiling. */
const SLOWEST_ATTEMPT = 16;

/**
 * Full-jitter-half backoff: the ceiling doubles per failed attempt from 1 s up to 60 s,
 * and the delay is uniform in `[ceiling / 2, ceiling]` (drawn from the `Random` port).
 */
export function backoffDelay(attempt: number, random: Random): number {
  const ceiling = Math.min(
    BACKOFF_MAX_MS,
    BACKOFF_MIN_MS * 2 ** Math.min(attempt, SLOWEST_ATTEMPT),
  );
  const bytes = random.bytes(4);
  const fraction = ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
  return Math.round(ceiling / 2 + (fraction / 2 ** 32) * (ceiling / 2));
}

export interface RelayClientOptions {
  /** The relay's WebSocket endpoint (`wss://…/ws`). */
  readonly url: string;
  /** The agent's bearer token. */
  readonly token: string;
  /** The `remotectl` package version, sent in `hello`. */
  readonly version: string;
  readonly webSocket: WebSocketFactory;
  readonly clock: Clock;
  readonly timer: Timer;
  readonly random: Random;
  /**
   * Asked before every connect attempt. `false` holds the attempt (for example while
   * `remotectl pair` owns the device's relay socket) and asks again after a short wait.
   */
  readonly canConnect?: () => Promise<boolean>;
  /** The relay accepted the socket; envelopes may be sent from now on. */
  readonly onReady: (helloOk: HelloOk) => void;
  /** A data envelope addressed to this agent (already acked to the relay). */
  readonly onEnvelope: (envelope: Envelope) => void;
  readonly onPresence?: (presence: Presence) => void;
  readonly onRelayError?: (error: RelayError) => void;
  /** The socket went away after `onReady`; a reconnect is already scheduled. */
  readonly onDown?: (code: number, reason: string) => void;
  /** Every connection attempt that ended, with its close code and the next delay. */
  readonly onRetry?: (code: number, reason: string, delayMs: number) => void;
  /** The relay revoked one of the account's phones (`peer_revoked`, M1-10). */
  readonly onPeerRevoked?: (deviceId: string) => void;
  /**
   * Asked after an attempt that failed before `hello_ok` (a refused upgrade shows only as
   * a dropped socket): `true` when the relay no longer knows this agent's token.
   */
  readonly isRevoked?: () => Promise<boolean>;
  /**
   * This agent was revoked or its account deleted (close 4002, or {@link isRevoked}):
   * the client has stopped and never reconnects.
   */
  readonly onRevoked?: (reason: string) => void;
  /**
   * The relay refuses this version of `remotectl` and names the oldest one it accepts.
   * Reported once per minimum until a hello succeeds. The client keeps retrying at the
   * slowest pace, because the relay's operator may lower the minimum again.
   */
  readonly onUpgradeRequired?: (minimum: string) => void;
}

export interface RelayClient {
  /** Opens the first connection; reconnects on every loss until {@link stop}. */
  start(): void;
  /** Sends a frame on the ready socket; `false` when the relay link is down. */
  send(frame: Frame): boolean;
  /** True between `hello_ok` and the next disconnect. */
  readonly ready: boolean;
  /** Closes the socket for good; no reconnect follows. */
  stop(): void;
}

/**
 * The agent's outbound relay link (D15, 03 §5): connects with the bearer token, sends
 * `hello` with the protocol range and package version, waits for `hello_ok`, acks every
 * data envelope it receives, and reconnects with jittered backoff (1 → 60 s) on every
 * loss. It never gives up: a disconnect is a state, not an exit.
 */
export function createRelayClient(options: RelayClientOptions): RelayClient {
  const { timer, random } = options;
  let stopped = false;
  let started = false;
  let attempt = 0;
  let socket: WebSocketConnection | undefined;
  let ready = false;
  let refusedBelow: string | undefined;
  let pendingTimer: TimerHandle | undefined;
  let helloTimer: TimerHandle | undefined;
  let pingTimer: TimerHandle | undefined;
  let inboundTimer: TimerHandle | undefined;

  function cancelSocketTimers(): void {
    helloTimer?.cancel();
    pingTimer?.cancel();
    inboundTimer?.cancel();
  }

  function schedule(ms: number, run: () => void): void {
    pendingTimer?.cancel();
    pendingTimer = timer.after(ms, () => {
      pendingTimer = undefined;
      run();
    });
  }

  function revoked(reason: string): void {
    if (stopped) return;
    stopped = true;
    ready = false;
    pendingTimer?.cancel();
    options.onRevoked?.(reason);
  }

  async function failedBeforeReady(code: number, reason: string): Promise<void> {
    if (options.isRevoked !== undefined && !stopped) {
      let gone: boolean;
      try {
        gone = await options.isRevoked();
      } catch {
        gone = false;
      }
      if (gone) {
        revoked('revoked');
        return;
      }
    }
    retry(code, reason);
  }

  function retry(code: number, reason: string): void {
    if (stopped) return;
    const delay = backoffDelay(attempt, random);
    attempt += 1;
    options.onRetry?.(code, reason, delay);
    schedule(delay, () => void connect());
  }

  async function connect(): Promise<void> {
    if (stopped) return;
    if (options.canConnect !== undefined && !(await options.canConnect())) {
      if (!stopped) schedule(HOLD_RETRY_MS, () => void connect());
      return;
    }
    if (stopped) return;
    let open = true;
    let wasReady = false;
    function closed(code: number, reason: string): void {
      if (!open) return;
      open = false;
      cancelSocketTimers();
      if (socket === connection) socket = undefined;
      // After `stop` the owner is shutting down (its log may be closed): no `onDown`.
      if (wasReady && !stopped) {
        ready = false;
        options.onDown?.(code, reason);
      }
      if (code === REVOKED_CLOSE_CODE) revoked(reason);
      else if (wasReady) retry(code, reason);
      else void failedBeforeReady(code, reason);
    }

    function ping(): void {
      if (!open || stopped) return;
      pingTimer = timer.after(PING_INTERVAL_MS, ping);
      connection.send(encodeFrame({ v: VERSION_TABLE.v, kind: 'ping', t: options.clock.now() }));
    }

    function watchInbound(): void {
      inboundTimer?.cancel();
      inboundTimer = timer.after(INBOUND_TIMEOUT_MS, () => {
        // A half-open socket may never complete its close handshake. Retire it now
        // and ignore any late callbacks after the next connection takes over.
        closed(HEARTBEAT_TIMEOUT_CODE, 'relay timeout');
        connection.close(HEARTBEAT_TIMEOUT_CODE, 'relay timeout');
      });
    }

    const connection = options.webSocket(
      options.url,
      { authorization: `Bearer ${options.token}` },
      {
        onOpen() {
          if (!open || stopped) return;
          connection.send(
            encodeFrame({
              v: VERSION_TABLE.v,
              kind: 'hello',
              protocol: { min: VERSION_TABLE.min_supported, max: VERSION_TABLE.v },
              client: { kind: 'agent', version: options.version.slice(0, 64) },
            }),
          );
          helloTimer = timer.after(HELLO_OK_TIMEOUT_MS, () =>
            connection.close(1000, 'no hello_ok'),
          );
        },
        onMessage(text) {
          if (!open || stopped) return;
          const refusal = wasReady ? null : parseUpgradeRequired(text);
          if (refusal !== null) {
            attempt = SLOWEST_ATTEMPT;
            if (refusedBelow === refusal.minimum) return;
            refusedBelow = refusal.minimum;
            options.onUpgradeRequired?.(refusal.minimum);
            return;
          }
          const parsed = parseFrame(text);
          if (!parsed.ok) return;
          const frame = parsed.frame;
          if (!wasReady) {
            if (frame.kind !== 'hello_ok') return;
            helloTimer?.cancel();
            wasReady = true;
            ready = true;
            attempt = 0;
            refusedBelow = undefined;
            pingTimer = timer.after(PING_INTERVAL_MS, ping);
            watchInbound();
            options.onReady(frame);
            return;
          }
          watchInbound();
          switch (frame.kind) {
            case 'data':
              connection.send(encodeFrame({ v: VERSION_TABLE.v, kind: 'ack', ids: [frame.id] }));
              options.onEnvelope(frame);
              return;
            case 'presence':
              options.onPresence?.(frame);
              return;
            case 'error':
              options.onRelayError?.(frame);
              return;
            case 'peer_revoked':
              options.onPeerRevoked?.(frame.deviceId);
              return;
            default:
              // ack, pong and anything else the agent does not act on.
              return;
          }
        },
        onClose: closed,
      },
    );
    socket = connection;
  }

  return {
    start() {
      if (started) return;
      started = true;
      void connect();
    },
    send(frame) {
      if (!ready || socket === undefined) return false;
      socket.send(encodeFrame(frame));
      return true;
    },
    get ready() {
      return ready;
    },
    stop() {
      stopped = true;
      ready = false;
      pendingTimer?.cancel();
      cancelSocketTimers();
      socket?.close(1000, 'agent stopping');
      socket = undefined;
    },
  };
}
