import { webCryptoRandom } from '@remote-control/crypto';
import { createLogger } from '@remote-control/log';
import type { Clock, Random } from '@remote-control/protocol';
import type { DestinationStream, Logger } from 'pino';

import { disabledDatabaseHealth } from './adapters/disabled-database-health.js';
import { createDrizzleAccountStore } from './adapters/drizzle-account-store.js';
import { createDrizzleAuditLog } from './adapters/drizzle-audit-log.js';
import { createDrizzleChallengeLedger } from './adapters/drizzle-challenge-ledger.js';
import { createPgDb } from './adapters/pg-db.js';
import { createPgNotifyBus } from './adapters/pg-notify-bus.js';
import { createScryptSecretHasher } from './adapters/scrypt-secret-hasher.js';
import { createSimpleWebAuthn } from './adapters/simple-webauthn.js';
import { createDrizzlePushSubscriptionStore } from './adapters/drizzle-push-subscription-store.js';
import { createSentryReporter } from './adapters/sentry-reporter.js';
import { createApnsSender } from './adapters/apns-sender.js';
import { createWebPushSender } from './adapters/web-push-sender.js';
import { createDrizzleDeviceDirectory } from './adapters/drizzle-device-directory.js';
import { createDrizzleDeviceRegistry } from './adapters/drizzle-device-registry.js';
import { createDrizzleDeviceRevocations } from './adapters/drizzle-device-revocations.js';
import { systemClock } from './adapters/system-clock.js';
import { systemTimer } from './adapters/system-timer.js';
import type { Config } from './config.js';
import { AccountService } from './core/account-service.js';
import { AuditRecorder } from './core/audit-recorder.js';
import { DecisionVerifier } from './core/decision-verifier.js';
import { RevocationService } from './core/revocation-service.js';
import { DrainState } from './core/drain-state.js';
import { AccountQuotas } from './core/account-quotas.js';
import { DEVICE_CAP } from './core/hub-limits.js';
import { LocalHub } from './core/local-hub.js';
import { PairingService } from './core/pairing-service.js';
import { NotifyHub } from './core/notify-hub.js';
import { PushNotifier } from './core/push-notifier.js';
import { RelayRouter } from './core/relay-router.js';
import { MIGRATIONS_DIR, SPIKE_DIR } from './package-paths.js';
import type { SpikeDeps } from './app.js';
import type { AdminStatsStore } from './ports/audit-log.js';
import type { DatabaseHealth } from './ports/database-health.js';
import type { Db } from './ports/db.js';
import type { DeviceDirectory } from './ports/device-directory.js';
import { noopErrorReporter, type ErrorReporter } from './ports/error-reporter.js';
import type { HubPort } from './ports/hub.js';
import type { NotifyBus } from './ports/notify-bus.js';
import type { Timer } from './ports/timer.js';
import type { PushSubscriptionStore } from './ports/push-subscription-store.js';

export interface Container {
  readonly logger: Logger;
  readonly clock: Clock;
  /** The relay database; `undefined` when no database URL is configured. */
  readonly db: Db | undefined;
  /** `/health`'s view of `db` (`disabled` without one). */
  readonly database: DatabaseHealth;
  readonly drain: DrainState;
  readonly random: Random;
  /** Sentry error reports (D16); a no-op without `RC_SENTRY_DSN`. */
  readonly errors: ErrorReporter;
  /** Accounts and passkeys (D8); `undefined` without a database. */
  readonly accounts: AccountService | undefined;
  /** The WebSocket hub (D15); `undefined` without a database. */
  readonly relay:
    | {
        readonly router: RelayRouter;
        readonly hub: HubPort;
        readonly directory: DeviceDirectory;
        readonly pairing: PairingService;
        readonly decisions: DecisionVerifier;
        readonly revocations: RevocationService;
        /** Joins and leaves the other replicas (`RC_HUB=pg`, ADR 0012); `undefined` for one replica. */
        readonly cluster:
          { readonly start: () => Promise<void>; readonly stop: () => Promise<void> } | undefined;
      }
    | undefined;
  /** Web Push (M0-12) and APNs (M4-05); `undefined` without a database or any push keys. */
  readonly push:
    | {
        readonly notifier: PushNotifier;
        readonly close: () => void;
        readonly store: PushSubscriptionStore;
        /** `undefined` without VAPID keys (APNs only). */
        readonly publicKey: string | undefined;
        readonly apns: boolean;
      }
    | undefined;
  /** Audit rows written by routing and push (M1-13); `undefined` without a database. */
  readonly audit: AuditRecorder | undefined;
  /** `GET /api/admin/counters` (M1-13); `undefined` without a database or `RC_ADMIN_TOKEN`. */
  readonly admin: { readonly token: string; readonly stats: AdminStatsStore } | undefined;
  /** The M0-03 device spike; `undefined` unless `RC_SPIKE=1` (needs no database). */
  readonly spike: SpikeDeps | undefined;
}

/** The relying party name shown by the passkey manager. */
const RP_NAME = 'remote-control';

export interface ContainerOptions {
  /** Log destination; default stdout. Tests pass a memory destination. */
  readonly destination?: DestinationStream;
  /** Overrides the `pg` database (tests pass a PGlite `Db`). */
  readonly db?: Db;
  /** A shared time source for deterministic expiry and scheduling in journeys. */
  readonly time?: Clock & Timer;
  /** Replicas using an embedded database share its notification bus instead of a pg connection. */
  readonly notifyBus?: NotifyBus;
}

/** The only place where ports are bound to concrete adapters (ROADMAP §5). */
export function createContainer(config: Config, options: ContainerOptions = {}): Container {
  const logger = createLogger({
    name: 'relay',
    level: config.logLevel,
    ...(options.destination === undefined ? {} : { destination: options.destination }),
  });
  const db =
    options.db ??
    (config.databaseUrl === undefined
      ? undefined
      : createPgDb(config.databaseUrl, logger, MIGRATIONS_DIR));
  const clock = options.time ?? systemClock;
  const timer = options.time ?? systemTimer;
  const random = webCryptoRandom;
  const directory = db && createDrizzleDeviceDirectory(db.orm);
  const bus =
    config.hub === 'pg'
      ? (options.notifyBus ??
        (config.databaseUrl === undefined
          ? undefined
          : createPgNotifyBus(config.databaseUrl, logger)))
      : undefined;
  const pgHub = bus
    ? new NotifyHub({
        clock,
        timer,
        random,
        bus,
        logger,
        deviceCap: DEVICE_CAP,
      })
    : undefined;
  const hub: HubPort = pgHub ?? new LocalHub(clock, DEVICE_CAP);
  const store = db && createDrizzleAccountStore(db.orm);
  const webauthn = createSimpleWebAuthn({ id: config.rpId, origin: config.origin, name: RP_NAME });
  // Replicas share challenges through Postgres (ADR 0016); one replica keeps them in memory.
  const ledger = pgHub && db && createDrizzleChallengeLedger(db.orm);
  const decisions =
    store && new DecisionVerifier({ store, webauthn, clock, ...(ledger && { ledger }) });
  const revocationStore = db && createDrizzleDeviceRevocations(db.orm);
  const auditLog = db && createDrizzleAuditLog(db.orm);
  const audit = auditLog && new AuditRecorder({ clock, store: auditLog, logger });
  const quotas = new AccountQuotas(clock, config.quotas);
  const pushStore =
    db && (config.push || config.apns) ? createDrizzlePushSubscriptionStore(db.orm) : undefined;
  const apns =
    pushStore &&
    config.apns &&
    createApnsSender(config.apns, {
      onRejected: (reason, environment) =>
        logger.warn({ event: 'apns_rejected', reason, environment }, 'APNs rejected alert'),
    });
  const push = directory &&
    pushStore && {
      notifier: new PushNotifier({
        clock,
        timer,
        directory,
        store: pushStore,
        ...(config.push && { push: createWebPushSender(config.push) }),
        ...(apns && { apns }),
        logger,
        quotas,
        ...(audit && { audit }),
      }),
      store: pushStore,
      publicKey: config.push?.publicKey,
      apns: apns !== undefined,
      close: () => apns?.close(),
    };
  if (config.nodeEnv === 'production' && push === undefined) {
    logger.warn({ event: 'push_disabled' }, 'no push transport configured (Web Push or APNs)');
  } else if (db !== undefined) {
    if (!config.push)
      logger.info({ event: 'web_push_disabled' }, 'web push disabled (RC_VAPID_* not set)');
    if (!config.apns) logger.info({ event: 'apns_disabled' }, 'apns disabled (RC_APNS_* not set)');
  }
  const errors =
    config.sentry === undefined
      ? noopErrorReporter
      : createSentryReporter({
          dsn: config.sentry,
          release: config.commit ?? undefined,
          environment: config.nodeEnv,
          clock,
          random,
          logger,
        });
  return {
    logger,
    clock,
    db,
    database: db ?? disabledDatabaseHealth,
    drain: new DrainState(),
    random,
    errors,
    accounts:
      store &&
      new AccountService({
        store,
        webauthn,
        hasher: createScryptSecretHasher(random),
        clock,
        random,
        signupCap: { max: 200, windowMs: 60 * 60 * 1000 },
        ...(ledger && { ledger }),
      }),
    relay: db &&
      directory &&
      revocationStore &&
      decisions && {
        router: new RelayRouter({
          clock,
          timer,
          hub,
          directory,
          logger,
          commandGate: decisions,
          revocations: revocationStore,
          quotas,
          ...(push && { pending: push.notifier }),
          ...(audit && { audit }),
        }),
        hub,
        directory,
        pairing: new PairingService({
          registry: createDrizzleDeviceRegistry(db.orm),
          clock,
          random,
          deviceCap: DEVICE_CAP,
        }),
        decisions,
        revocations: new RevocationService({
          store: revocationStore,
          hub,
          verifier: decisions,
          clock,
          logger,
        }),
        cluster: pgHub && { start: () => pgHub.start(), stop: () => pgHub.stop() },
      },
    push,
    audit,
    admin:
      auditLog && config.adminToken !== undefined
        ? { token: config.adminToken, stats: auditLog }
        : undefined,
    spike:
      config.spike && config.push
        ? {
            dir: SPIKE_DIR,
            push: createWebPushSender(config.push),
            publicKey: config.push.publicKey,
            origin: config.origin,
            timer,
          }
        : undefined,
  };
}
