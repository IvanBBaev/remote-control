// `remotectl run`: loads what the daemon needs, builds its graph (`core/agent-runtime.ts`),
// binds the hook receiver and waits for the shutdown signal.
import { toBase64Url } from '@remote-control/protocol';

import { claudeCodeAdapter } from '../adapters/claude-code/adapter.js';
import { NO_DECISION_MESSAGE } from '../adapters/claude-code/decide.js';
import { createSdkClaudeCli } from '../adapters/claude-sdk/sdk-sessions.js';
import { codexAdapter } from '../adapters/codex/adapter.js';
import { geminiAdapter } from '../adapters/gemini/adapter.js';
import { HookReceiverBindError, type HookReceiver } from '../adapters/hook-receiver.js';
import type { Container } from '../container.js';
import { createAgentRuntime } from '../core/agent-runtime.js';
import { defaultConfigText } from '../core/default-config-text.js';
import { loadConfig } from '../core/load-config.js';
import type { AgentAdapter, AgentAdapterId } from '../ports/agent-adapter.js';
import {
  openAgentHookSeen,
  openDemand,
  openHookSeen,
  openPause,
  openStats,
} from './agent-files.js';
import {
  EXIT_ERROR,
  EXIT_OK,
  noArguments,
  reportInvalidConfig,
  type RunCliOptions,
  relayMismatch,
} from './common.js';
import { hooksComplete } from './hooks.js';
import { startUpdateChecks } from './update.js';

export const RUN_HELP = `  run                      Start the agent in the foreground
`;

/** Owner-only modes for the config directory and file. */
const CONFIG_DIR_MODE = 0o700;
const CONFIG_FILE_MODE = 0o600;
/** Random bytes of the hook bearer token (D11). */
const HOOK_TOKEN_BYTES = 32;

/** The adapter that decodes and answers a held request; absent means Claude Code. */
function adapterFor(agent: AgentAdapterId | undefined): AgentAdapter {
  if (agent === 'codex') return codexAdapter;
  if (agent === 'gemini') return geminiAdapter;
  return claudeCodeAdapter;
}

/** Largest delay a Node timer accepts. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Blocks until `signal` aborts. A pending timer (not a bare promise) keeps the event
 * loop alive while nothing else does yet.
 */
async function waitForAbort(c: Container, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    try {
      await c.sleep(MAX_TIMER_MS, signal);
    } catch {
      // Aborted; the loop condition ends the wait.
    }
  }
}

export async function runCommand(
  args: readonly string[],
  c: Container,
  options: RunCliOptions,
): Promise<number> {
  noArguments(args);
  let loaded = await loadConfig(c.paths.config, c.fs, c.pathPort);
  if (loaded.status === 'missing') {
    await c.fs.ensureDir(c.paths.config, CONFIG_DIR_MODE);
    await c.fs.writeTextAtomic(loaded.path, defaultConfigText(), CONFIG_FILE_MODE);
    c.output.stdout(
      `Wrote a default config to ${loaded.path}; add repository paths to "repositories".\n`,
    );
    loaded = await loadConfig(c.paths.config, c.fs, c.pathPort);
  }
  if (loaded.status !== 'ok') {
    if (loaded.status === 'invalid') reportInvalidConfig(c, loaded);
    return EXIT_ERROR;
  }
  const { config } = loaded;
  const key = await c.keyStore.loadOrCreateDeviceKey();
  const credentials = await c.keyStore.readRelayCredentials();
  const mismatch =
    credentials === undefined || config.relay === undefined
      ? undefined
      : relayMismatch(credentials, config.relay.url);
  // The hooks keep working: without a relay link every request goes to the terminal.
  if (mismatch !== undefined) c.output.stderr(`remotectl run: not connecting: ${mismatch}\n`);
  const log = await c.openLog();
  const updates = startUpdateChecks(c, log.logger);
  const statsWarning = (message: string): void =>
    log.logger.warn({ event: 'stats_write_failed' }, message);
  const stats = openStats(c, statsWarning);
  const demand = config.stats.demand ? openDemand(c, statsWarning) : undefined;
  const runtime = await createAgentRuntime({
    container: c,
    config,
    deviceKey: key.keyPair,
    credentials,
    logger: log.logger,
    parts: {
      stats,
      demand,
      pauseStore: openPause(c),
      hookSeen: openHookSeen(c),
      agentSeen: {
        codex: openAgentHookSeen(c, 'codex'),
        gemini: openAgentHookSeen(c, 'gemini'),
      },
      adapterFor,
      noDecisionMessage: NO_DECISION_MESSAGE,
      createSdkCli: createSdkClaudeCli,
      hooksComplete: (agent) => hooksComplete(c, config.hooks, agent),
    },
  });
  const token = toBase64Url(c.random.bytes(HOOK_TOKEN_BYTES));
  let receiver: HookReceiver | undefined;
  try {
    receiver = await c.startHookReceiver({
      port: config.hooks.port,
      token,
      handler: runtime.handler,
      defaultHookTimeoutMs: config.hooks.holdSeconds * 1000,
    });
    // Published only after the bind succeeded: a second agent never overwrites it.
    const endpoint = await c.keyStore.publishHookEndpoint({ port: receiver.port, token });
    log.logger.info(
      {
        event: 'agent_start',
        version: c.version,
        repositories: config.repositories.length,
        keyCreated: key.created,
        hookPort: endpoint.port,
        generation: endpoint.generation,
      },
      'agent started',
    );
    runtime.start();
    c.output.stdout(
      `remotectl ${c.version} running; hooks on 127.0.0.1:${endpoint.port}; press Ctrl-C to stop.\n`,
    );
    await waitForAbort(c, options.signal);
    log.logger.info({ event: 'agent_stop' }, 'agent stopped');
  } catch (error) {
    if (!(error instanceof HookReceiverBindError)) throw error;
    log.logger.error({ event: 'hook_bind_failed', port: config.hooks.port }, error.message);
    c.output.stderr(`remotectl run: ${error.message}\n`);
    return EXIT_ERROR;
  } finally {
    runtime.stop();
    await receiver?.close();
    await stats.flush();
    await demand?.flush();
    await updates.stop();
    await log.close();
  }
  return EXIT_OK;
}
