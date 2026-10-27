import type { Clock } from '@remote-control/protocol';
import type { Logger } from 'pino';

import type { DeviceDirectory } from '../ports/device-directory.js';
import type { ApnsEnvironment, ApnsPort, PushPort, PushResult } from '../ports/push.js';
import type {
  PushSubscriptionRecord,
  PushSubscriptionStore,
} from '../ports/push-subscription-store.js';
import type { AuditSink, PendingRequestSink, UndeliveredEnvelope } from '../ports/relay-seams.js';
import type { Timer } from '../ports/timer.js';
import type { TrackedDelivery } from './ack-tracker.js';
import { apnsExpiration, encodeApnsAlert } from './apns-payload.js';
import type { AccountQuotas } from './account-quotas.js';
import { encodePendingPayload, pushTopic, pushTtlSeconds } from './push-payload.js';
import { FixedWindowRateLimiter, type RateLimit } from './rate-limiter.js';

/** A local APNs sender can report a corrected environment without changing the gateway port. */
export type DeliveryResult = PushResult & { readonly correctedEnvironment?: ApnsEnvironment };

export interface PushLimits {
  /** Pushes per phone device (the per-device rate cap). */
  readonly perDevice: RateLimit;
  /** Pushes per request id: a request re-sent in the same session buzzes once. */
  readonly perRequest: RateLimit;
}

export const DEFAULT_PUSH_LIMITS: PushLimits = {
  perDevice: { max: 20, windowMs: 60_000 },
  perRequest: { max: 1, windowMs: 5 * 60_000 },
};

const RETRY_DELAY_MS = 3000;

export interface PushNotifierDeps {
  readonly timer: Timer;
  readonly clock: Clock;
  readonly directory: DeviceDirectory;
  readonly store: PushSubscriptionStore;
  /** Web Push sender; `undefined` without VAPID keys (webpush rows are then skipped). */
  readonly push?: PushPort;
  /** APNs sender (M4-05); `undefined` without the `.p8` key (apns rows are then skipped). */
  readonly apns?: ApnsPort;
  readonly logger: Logger;
  readonly limits?: PushLimits;
  /** Writes one `push_sent` audit row per notified phone (M1-13). */
  readonly audit?: Pick<AuditSink, 'pushSent' | 'quotaExceeded'>;
  /** Per-account pushes per hour (P-5). */
  readonly quotas?: Pick<AccountQuotas, 'push'>;
}

interface PendingRequest {
  readonly envelopeId: string;
  readonly userId: string;
  readonly from: string;
  readonly to: string;
  readonly expiresAt: number | null;
  /** The agent's sealed summary (D5), copied into the payload; never logged. */
  readonly pushBlob?: string;
}

/**
 * The relay's {@link PendingRequestSink} (M0-12, D4, D5): a `cls: request` for a phone
 * with no live socket, or one that stayed unacked for 3 s, becomes a metadata-only push to
 * each of that phone's subscriptions: Web Push for the PWA, an APNs alert for the native
 * app (M4-05). Live Activity tokens (`apns_activity`) are not alerted. Sending is fire-and-forget — the hub's
 * routing path never waits for it — and best-effort: failures are logged (never the
 * endpoint, D19) and swallowed; 404/410 delete the subscription.
 */
export class PushNotifier implements PendingRequestSink {
  readonly #limiter: FixedWindowRateLimiter;
  readonly #limits: PushLimits;
  readonly #inFlight = new Map<string, Promise<void>>();

  constructor(private readonly deps: PushNotifierDeps) {
    this.#limiter = new FixedWindowRateLimiter(deps.clock);
    this.#limits = deps.limits ?? DEFAULT_PUSH_LIMITS;
  }

  undelivered(envelope: UndeliveredEnvelope): void {
    if (envelope.cls !== 'request') return;
    this.#start(envelope, 'offline');
  }

  unacked(delivery: TrackedDelivery): void {
    // The router watches only `cls: request` deliveries to phones.
    if (!delivery.watch) return;
    this.#start(delivery, 'unacked');
  }

  /** Resolves once every push started so far has finished (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.#inFlight.size > 0) await Promise.all(this.#inFlight.values());
  }

  #start(request: PendingRequest, reason: 'offline' | 'unacked'): void {
    const rid = request.envelopeId;
    if (
      this.#inFlight.has(rid) ||
      !this.#limiter.hasCapacity(`rid:${rid}`, this.#limits.perRequest)
    )
      return;
    const task = this.#notify(request, reason).catch((error: unknown) => {
      this.deps.logger.warn(
        { event: 'push_error', device: request.to, rid: request.envelopeId, err: errorName(error) },
        'push notification failed',
      );
    });
    this.#inFlight.set(rid, task);
    void task.finally(() => {
      this.#inFlight.delete(rid);
    });
  }

  async #notify(request: PendingRequest, reason: 'offline' | 'unacked'): Promise<void> {
    const retry = new Set<string>();
    let spent = false;
    let sent = false;
    const finish = (result: DeliveryResult, id: string) => {
      if (result.kind === 'failed') {
        const { status } = result;
        if (status === null || status === 429 || (status >= 500 && status < 600)) retry.add(id);
        return;
      }
      if (!spent) {
        this.#limiter.hit(`rid:${request.envelopeId}`, this.#limits.perRequest);
        spent = true;
      }
      if (!sent && result.kind === 'sent') {
        sent = true;
        this.deps.audit?.pushSent(request.userId, request.to);
      }
    };
    await this.#deliver(request, reason, finish);
    if (retry.size === 0) return;
    if (request.expiresAt !== null && request.expiresAt <= this.deps.clock.now() + RETRY_DELAY_MS)
      return;
    // A re-sent envelope after a failed attempt cannot schedule a second retry wave.
    if (
      !this.#limiter.hit(`retry:${request.envelopeId}`, {
        max: 1,
        windowMs: this.#limits.perRequest.windowMs,
      }).allowed
    )
      return;
    await new Promise<void>((resolve) => {
      this.deps.timer.after(RETRY_DELAY_MS, resolve);
    });
    await this.#deliver(request, reason, finish, retry);
  }

  /** Recheck expiry, device membership, subscriptions and device limits after the delay. */
  async #deliver(
    request: PendingRequest,
    reason: 'offline' | 'unacked',
    finish: (result: DeliveryResult, id: string) => void,
    retry?: ReadonlySet<string>,
  ): Promise<void> {
    const log = { device: request.to, rid: request.envelopeId, reason };
    if (pushTtlSeconds(request.expiresAt, this.deps.clock.now()) === 0) {
      this.deps.logger.debug({ event: 'push_skipped', ...log, why: 'expired' }, 'push skipped');
      return;
    }
    const devices = await this.deps.directory.listDevices(request.userId);
    const phone = devices.find((device) => device.id === request.to);
    if (phone === undefined || phone.kind !== 'phone' || phone.revokedAt !== null) return;
    const sender = devices.find((device) => device.id === request.from);

    const limits = this.#limits;
    if (!this.#limiter.hit(`device:${request.to}`, limits.perDevice).allowed) {
      this.deps.logger.warn({ event: 'push_skipped', ...log, why: 'rate_limited' }, 'push skipped');
      return;
    }

    // The retry belongs to a push that was already charged.
    const quota = retry === undefined ? this.deps.quotas?.push(request.userId) : undefined;
    if (quota !== undefined && !quota.ok) {
      if (quota.first) this.deps.audit?.quotaExceeded(request.userId, request.to, 'push');
      this.deps.logger.warn({ event: 'push_skipped', ...log, why: 'quota' }, 'push skipped');
      return;
    }

    const subscriptions = await this.deps.store.listForDevice(request.to);
    if (subscriptions.length === 0) {
      this.deps.logger.info(
        { event: 'push_skipped', ...log, why: 'no_subscription' },
        'push skipped',
      );
      return;
    }
    const now = this.deps.clock.now();
    const ttlSeconds = pushTtlSeconds(request.expiresAt, now);
    if (ttlSeconds === 0) return;
    const payload = encodePendingPayload(
      request.envelopeId,
      sender?.name ?? '',
      request.expiresAt,
      request.pushBlob,
    );
    const send = (subscription: PushSubscriptionRecord): Promise<DeliveryResult> | undefined => {
      if (subscription.kind === 'webpush') {
        return this.deps.push?.send(subscription, {
          payload,
          topic: pushTopic(request.envelopeId),
          ttlSeconds,
          urgency: 'high',
        });
      }
      if (subscription.kind === 'apns') {
        return this.deps.apns?.send(
          { token: subscription.endpoint, environment: subscription.environment },
          {
            payload: encodeApnsAlert(payload, request.from),
            collapseId: request.envelopeId,
            expiration: apnsExpiration(now, ttlSeconds),
          },
        );
      }
      return undefined;
    };
    const outcomes = await Promise.allSettled(
      subscriptions.map(async (subscription) => {
        if (retry !== undefined && !retry.has(subscription.id)) return;
        const pending = send(subscription);
        if (pending === undefined) return;
        const result = await pending;
        finish(result, subscription.id);
        const fields = {
          event: 'push_sent',
          ...log,
          subscription: subscription.id,
          kind: subscription.kind,
          result: result.kind,
        };
        if (result.kind === 'sent') {
          this.deps.logger.info(fields, 'push sent');
          if (subscription.kind === 'apns' && result.correctedEnvironment !== undefined) {
            await this.deps.store.correctApnsEnvironment(subscription, result.correctedEnvironment);
          }
        } else if (result.kind === 'gone') {
          await this.deps.store.remove(subscription.id);
          this.deps.logger.info(fields, 'push subscription gone, deleted');
        } else {
          await this.deps.store.markFailure(subscription.id, this.deps.clock.now());
          this.deps.logger.warn({ ...fields, status: result.status }, 'push failed');
        }
      }),
    );
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        this.deps.logger.warn(
          { event: 'push_error', ...log, err: errorName(outcome.reason) },
          'push notification failed',
        );
      }
    }
  }
}

/** Error class name only: messages can quote endpoints or keys (D19). */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
