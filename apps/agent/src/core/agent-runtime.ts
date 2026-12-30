// The daemon's object graph (RV-ARC-02): which module hears of what. Pure wiring over ports;
// `cli/run.ts` supplies the adapters and owns the process (files, receiver, signals).
import type { SdkClaudeCli, SdkSessionsOptions } from '../adapters/claude-sdk/sdk-sessions.js';
import type { PauseStore } from '../adapters/file-pause-store.js';
import type { DemandStore } from '../adapters/file-demand-store.js';
import type { StatsStore } from '../adapters/file-stats-store.js';
import type { Container, Logger } from '../container.js';
import type { AgentAdapter, AgentAdapterId } from '../ports/agent-adapter.js';
import type { HookSeenStore } from '../ports/hook-seen-store.js';
import type { DeviceKey, Peer, RelayCredentials } from '../ports/key-store.js';
import type { AgentConfig } from './agent-config.js';
import type { DemandField } from './demand-stats.js';
import { projectName } from './approval-view.js';
import { createDiffStore } from './diff-store.js';
import { createHookDispatcher, type HookHandler } from './hook-dispatcher.js';
import { createHookSeenTracker } from './hook-seen.js';
import { createLauncher, FOLLOW_UP_MIN_VERSION, versionAtLeast } from './launcher.js';
import { createPairingLock, PAIRING_LOCK_FILE } from './pairing-lock.js';
import { isPaused } from './pause-state.js';
import { createPauseWatch } from './pause-watch.js';
import type { PendingRequest } from './pending-request.js';
import { createPendingStore } from './pending-store.js';
import { noticeKind, noticeSummaryText } from './push-summary.js';
import { createRelayLink, type RelayLink } from './relay-link.js';
import { relayEndpoints, sameRelay } from './relay-url.js';
import { createSessionFeed } from './session-feed.js';
import { createSessionRegistry } from './session-registry.js';
import {
  createActivityTracker,
  decisionStat,
  statsHistory,
  type StatDelta,
} from './usage-stats.js';

/** The session id of the self-test request; the agent tracks no session for it. */
export const SELF_TEST_SESSION_ID = 'remotectl-self-test';

/** The adapters the graph needs beyond the container's ports. */
export interface AgentRuntimeParts {
  readonly stats: StatsStore;
  /** Present only when the owner opted in (`stats.demand`, V3-P02). */
  readonly demand: DemandStore | undefined;
  readonly pauseStore: PauseStore;
  /** The repositories Claude Code ran a hook in (M1-07). */
  readonly hookSeen: HookSeenStore;
  /**
   * The Codex `/hooks` trust canary (M2-01): the first Codex hook of each kind is recorded;
   * Gemini's the same way, so `status` shows its hooks run (04 W14).
   */
  readonly agentSeen: Readonly<Record<Exclude<AgentAdapterId, 'claude-code'>, HookSeenStore>>;
  /** The adapter that decodes and answers a held request; absent means Claude Code. */
  adapterFor(this: void, agent: AgentAdapterId | undefined): AgentAdapter;
  /** The deny reason when the hold expires unanswered. */
  readonly noDecisionMessage: string;
  createSdkCli(options: SdkSessionsOptions): SdkClaudeCli;
  /** Whether `agent`'s hooks are installed; `undefined` when its settings cannot be read. */
  hooksComplete(agent: AgentAdapterId): Promise<boolean | undefined>;
}

export interface AgentRuntimeOptions {
  readonly container: Container;
  readonly config: AgentConfig;
  readonly deviceKey: DeviceKey['keyPair'];
  /** Absent before `remotectl login`: the agent runs without a relay link. */
  readonly credentials: RelayCredentials | undefined;
  readonly logger: Logger;
  readonly parts: AgentRuntimeParts;
}

export interface AgentRuntime {
  /** Answers the hooks the receiver gets. */
  readonly handler: HookHandler;
  /** Connects to the relay; nothing to do without a relay URL or a login. */
  start(): void;
  /** Disconnects and hands every held request back to the terminal. */
  stop(): void;
}

/** The snapshot's platform (D-protocol `Machine.platform`); other Unixes report `linux`. */
function snapshotPlatform(platform: NodeJS.Platform): 'darwin' | 'linux' | 'win32' {
  return platform === 'darwin' || platform === 'win32' ? platform : 'linux';
}

async function dropPeers(c: Container, peers: readonly Peer[]): Promise<void> {
  for (const peer of peers) await c.keyStore.removePeer(peer.deviceId);
}

type RelayDisabledReason = 'no_relay_url' | 'not_logged_in' | 'relay_mismatch';

/** The relay to connect to with these credentials, or why there is none (P-4). */
function relayTarget(
  config: AgentConfig,
  credentials: RelayCredentials | undefined,
): { url: string; credentials: RelayCredentials } | { reason: RelayDisabledReason } {
  if (config.relay === undefined) return { reason: 'no_relay_url' };
  if (credentials === undefined) return { reason: 'not_logged_in' };
  const { url } = config.relay;
  // The token belongs to the relay that issued it and is sent nowhere else.
  if (!sameRelay(credentials.relayUrl, url)) return { reason: 'relay_mismatch' };
  return { url, credentials };
}

export async function createAgentRuntime(options: AgentRuntimeOptions): Promise<AgentRuntime> {
  const { container: c, config, deviceKey, logger, parts } = options;
  const { stats, demand, pauseStore, agentSeen, adapterFor } = parts;
  const target = relayTarget(config, options.credentials);
  /** The phones paired through the configured relay; one from another relay is unknown (P-4). */
  const listPeers = async () => {
    const peers = await c.keyStore.listPeers();
    return 'url' in target ? peers.filter((peer) => sameRelay(peer.relayUrl, target.url)) : peers;
  };
  const activity = createActivityTracker();
  let link: RelayLink | undefined;
  // The relay revoked this machine: the link never reconnects, so no phone can answer.
  let linkRevoked = false;
  /** Counts `delta`; a phone hears of it unless only a tool call was added (M2-06). */
  const count = (cwd: unknown, delta: StatDelta): void => {
    void stats.record(projectName(cwd), delta).then(() => {
      if (Object.keys(delta).some((field) => field !== 'toolCalls')) link?.hub.historyChanged();
    });
  };
  const countDemand = (request: PendingRequest, field: DemandField): void => {
    if (request.sessionId !== SELF_TEST_SESSION_ID) void demand?.record(request, field);
  };
  // `remotectl pause` is re-read per blocking hook (and polled while requests are held),
  // so a running agent follows pause and resume without a restart.
  const paused = async (): Promise<boolean> => isPaused(await pauseStore.read(), c.clock.now());
  const pending: { changed?: () => void } = {};
  const store = createPendingStore({
    clock: c.clock,
    timer: c.timer,
    random: c.random,
    isShowable: (request) => link?.hub.isShowable(request) ?? false,
    onEvent: (event) => {
      link?.hub.pendingEvent(event);
      pending.changed?.();
      // Ids, kinds and outcomes only: hook payloads never reach the log.
      const { id, kind, sessionId } = event.request;
      if (event.type === 'added') {
        if (!event.duplicate) countDemand(event.request, 'prompts');
        logger.info({
          event: 'pending_added',
          id,
          kind,
          sessionId,
          duplicate: event.duplicate,
        });
      } else {
        const outcome = event.outcome.type === 'decided' ? 'decided' : event.outcome.reason;
        logger.info({ event: 'pending_removed', id, kind, sessionId, outcome });
      }
    },
  });
  const pauseWatch = createPauseWatch({ store, timer: c.timer, paused });
  pending.changed = () => pauseWatch.pendingChanged();
  // `agent.sessions: "sdk"` (04 W15, ADR 0015): phone sessions run through the Agent SDK,
  // whose callbacks reach the same dispatcher as `hook.js`.
  const sdkCli =
    config.agent.sessions === 'sdk'
      ? parts.createSdkCli({
          sdk: () => c.agentSdk(),
          cli: c.claude,
          dispatch: (input, context) => handler(input, context),
          holdSeconds: config.hooks.holdSeconds,
          apiKeySet: c.apiKeySet,
          timer: c.timer,
          // Event names and ids only (I3).
          log: (event, fields) => logger.info({ ...fields, event }),
        })
      : undefined;
  const claude = sdkCli ?? c.claude;
  // Sessions on this machine, from hooks and the CLI roster (M1-04, 04 §5.3).
  const sessions = createSessionRegistry({
    clock: c.clock,
    timer: c.timer,
    cli: claude,
    onChange: () => link?.hub.sessionsChanged(),
  });
  // The live feed (M1-05): per-session content from hook events, kept in memory only.
  const feed = createSessionFeed();
  // The transcript backfill (M3, 04 W11): off unless the config turns it on.
  const transcripts = config.transcripts.backfill
    ? c.transcripts((event, fields) => logger.info({ ...fields, event }))
    : undefined;
  // Which repositories Claude Code runs the hooks in, i.e. trusts (M1-07, 04 §2.6).
  const hookSeen = createHookSeenTracker({
    roots: config.repositories.map((entry) => entry.path),
    paths: c.pathPort,
    clock: c.clock,
    store: parts.hookSeen,
    onChange: () => link?.hub.sessionsChanged(),
  });
  // Diffs of changed files (M2-02): memory only, sent when a phone asks for one.
  const diffs = createDiffStore();
  const handler = createHookDispatcher({
    store,
    paused,
    canAnswer: async () => link !== undefined && !linkRevoked && (await listPeers()).length > 0,
    onNoAnswerer: () => logger.info({ event: 'hook_handoff_no_answerer' }),
    onEvent: (input, agent, context) => {
      logger.debug({ event: 'hook', hook: input.hook_event_name, agent });
      // `remotectl status --self-test` is a request, not a session: nothing else to track.
      if (input.session_id === SELF_TEST_SESSION_ID) return;
      const cwd = input['cwd'];
      if (agent !== 'claude-code') {
        agentSeen[agent].record(input.hook_event_name, c.clock.now()).catch((error: unknown) => {
          logger.warn({ event: 'hook_seen_write_failed' }, (error as Error).message);
        });
      }
      if (typeof cwd === 'string') {
        sessions.observe(input.session_id, cwd, input.hook_event_name === 'SessionEnd', agent);
        // Claude Code trust is per folder (04 §2.6); Codex trust is per hook (`/hooks`), and
        // Gemini user hooks need none. An SDK session runs no settings-file hook at all.
        if (agent === 'claude-code' && context.origin !== 'sdk') {
          hookSeen.observe(cwd).catch((error: unknown) => {
            logger.warn({ event: 'hook_seen_write_failed' }, (error as Error).message);
          });
        }
      }
      // A Claude Code session the feed has not seen yet: its history is in the transcript.
      const transcriptPath = input['transcript_path'];
      const backfill =
        transcripts !== undefined &&
        agent === 'claude-code' &&
        typeof transcriptPath === 'string' &&
        transcriptPath !== '' &&
        feed.startBackfill(input.session_id);
      const update = feed.observe(input);
      if (update !== undefined) link?.hub.feedEvent(input.session_id, update.seq, update.event);
      if (backfill) {
        const sessionId = input.session_id;
        void transcripts.history(transcriptPath).then((history) => {
          if (feed.backfill(sessionId, history) !== undefined) link?.hub.sessionsChanged();
        });
      }
      diffs.observe(input);
      const delta = activity.observe(input, c.clock.now());
      if (delta !== undefined) count(cwd, delta);
      const notice = noticeKind(input, config.notifications);
      if (notice !== undefined) link?.hub.notice(noticeSummaryText(input, notice));
    },
    ...(config.agent.onExpire === 'deny'
      ? {
          onDeadline: (request) =>
            adapterFor(request.agent).decide(request, {
              behavior: 'deny',
              message: parts.noDecisionMessage,
            }),
        }
      : {}),
  });
  if ('url' in target) {
    const { credentials } = target;
    const endpoints = relayEndpoints(target.url);
    const lock = createPairingLock(c.fs, c.pathPort.join(c.paths.data, PAIRING_LOCK_FILE), c.clock);
    // Follow-ups need `--resume <id> --bg` to keep the session id (04 §2.8); an SDK session
    // takes them as further turns.
    const claudeVersion = await c.claude.version();
    const followUps = sdkCli !== undefined || versionAtLeast(claudeVersion, FOLLOW_UP_MIN_VERSION);
    logger.info({ event: 'claude_cli', version: claudeVersion ?? null, followUps });
    const launcher = createLauncher({
      repositories: config.repositories,
      paths: c.pathPort,
      cli: claude,
      registry: sessions,
      random: c.random,
      followUps,
      // Ids and codes only, never a prompt or a path (I3).
      log: (event, fields) => logger.info({ ...fields, event }),
    });
    link = createRelayLink({
      clock: c.clock,
      random: c.random,
      timer: c.timer,
      userId: credentials.userId,
      deviceKey,
      store,
      listPeers,
      recordPasskeyUse: (deviceId, credentialId, counter) =>
        c.keyStore.recordPasskeyUse(deviceId, credentialId, counter),
      decide: (request, decision) => {
        const field = decisionStat(decision.behavior);
        if (field !== undefined) count(request.payload['cwd'], { [field]: 1 });
        if (field === 'approvals') countDemand(request, 'approvals');
        return adapterFor(request.agent).decide(request, decision);
      },
      machine: {
        name: credentials.name ?? c.hostname,
        platform: snapshotPlatform(c.platform),
        agentVersion: c.version,
      },
      capabilities: [
        { ...adapterFor('claude-code').capabilities, startSession: true, instructions: followUps },
        // Codex approvals only, offered once its hooks are installed (M2-01).
        ...((await parts.hooksComplete('codex')) === true
          ? [adapterFor('codex').capabilities]
          : []),
        // Gemini observe and deny only, offered once its hooks are installed (04 W14).
        ...((await parts.hooksComplete('gemini')) === true
          ? [adapterFor('gemini').capabilities]
          : []),
      ],
      launcher,
      feed: (sessionId) => feed.get(sessionId),
      diff: (sessionId, file) => diffs.get(sessionId, file),
      alwaysDestinations: config.always.destinations,
      allowSupported: (agent) => adapterFor(agent).capabilities.allow !== false,
      history: async () => statsHistory(await stats.read()),
      setup: async () => ({
        hookSeen: await hookSeen.seen(),
        hooksInstalled: await parts.hooksComplete('claude-code'),
      }),
      url: endpoints.ws,
      token: credentials.token,
      version: c.version,
      webSocket: c.webSocket,
      // `remotectl pair` owns the device's relay socket while it runs.
      canConnect: async () => !(await lock.held()),
      // Event names, ids and codes only (I3).
      log: (event, fields) => logger.info({ ...fields, event }),
      forgetPeer: (phoneId) => c.keyStore.removePeer(phoneId),
      // A refused upgrade is only a dropped socket: the token's 401 tells revocation apart.
      isRevoked: async () => {
        const me = await c.relayApi(endpoints.http, credentials.token).whoami();
        return !me.ok && me.status === 401;
      },
      onRevoked: (reason) => {
        linkRevoked = true;
        // The phones belonged to a revoked machine or a deleted account (M1-10).
        void listPeers()
          .then((peers) => dropPeers(c, peers))
          .catch(() => logger.warn({ event: 'peer_forget_failed' }));
        c.output.stderr(
          `remotectl run: the relay revoked this computer (${reason}); requests stay in the ` +
            'terminal. Run `remotectl login` with a new enrolment token to use the phone again.\n',
        );
      },
      onUpgradeRequired: (minimum) => {
        c.output.stderr(
          `remotectl run: the relay needs remotectl ${minimum} or newer (this is ${c.version}); ` +
            'requests stay in the terminal. Stop this and run `npx remotectl@latest run`.\n',
        );
      },
    });
  } else {
    logger.info({ event: 'relay_disabled', reason: target.reason });
  }
  return {
    handler,
    start: () => link?.start(),
    stop() {
      link?.stop();
      sdkCli?.close();
      sessions.close();
      pauseWatch.stop();
      // Held hooks get `{}` (handoff) instead of a dropped connection.
      store.releaseAll('shutdown');
    },
  };
}
