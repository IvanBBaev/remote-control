import {
  HOOK_SEEN,
  NO_HOOK_SEEN,
  SETUP_CHECKLIST,
  setupCheckLine,
  toBase64Url,
  type SetupCheckId,
} from '@remote-control/protocol';

import type { Container } from '../container.js';
import type { AgentConfig } from '../core/agent-config.js';
import { KeyStoreError } from '../core/key-store-error.js';
import { loadConfig, type LoadConfigResult } from '../core/load-config.js';
import { createPairingLock, PAIRING_LOCK_FILE } from '../core/pairing-lock.js';
import { isRelayTrusted, runPairing, type PairingOutcome } from '../core/pairing.js';
import { isPaused, parseDuration, pauseAt, pauseStatusText } from '../core/pause-state.js';
import { relayEndpoints } from '../core/relay-url.js';
import { resolveRepository } from '../core/resolve-repository.js';
import { formatStats } from '../core/usage-stats.js';
import { openAgentHookSeen, openHookSeen, openPause, openStats } from './agent-files.js';
import {
  EXIT_ERROR,
  EXIT_OK,
  EXIT_USAGE,
  UsageError,
  noArguments,
  parse,
  reportInvalidConfig,
  type RunCliOptions,
} from './common.js';
import { hooksCommand, hooksComplete } from './hooks.js';
import { loginCommand } from './login.js';
import { runCommand } from './run.js';
import { runSelfTest } from './self-test.js';
import { installService, serviceStatusLine, uninstallService } from './service.js';
import { updateCommand, updateStatusLine } from './update.js';

export { EXIT_ERROR, EXIT_OK, EXIT_USAGE, type RunCliOptions } from './common.js';
export { CODEX_TRUST_HINT, GEMINI_HINT, TRUST_HINT } from './hooks.js';

const DEFAULT_LOG_LINES = 50;
const MAX_LOG_LINES = 10_000;
const LOG_TAIL_BYTES = 1024 * 1024;
const LOG_POLL_MS = 500;

export const HELP_TEXT = `Usage: remotectl <command> [options]

Commands:
  run                      Start the agent in the foreground
  install [--dry-run]      Run the agent as a login service (launchd, systemd --user,
                           Task Scheduler)
  uninstall [--dry-run]    Stop and remove the login service
  status [--self-test]     Show configuration, allowed repositories, keys and the
                           setup checklist (--self-test sends a test request to the
                           paired phones and waits for an answer)
  login [--relay <url>] <rc-enroll:token> [--user-id <uuid>]
                           Store the relay credentials from the enrolment token
                           (--relay records the relay URL in the config)
  pair [--allow-relay-trust]
                           Pair a phone with this agent (--allow-relay-trust accepts a
                           phone without passkey keys: the relay alone checks its
                           passkey)
  devices                  List paired phones
  devices revoke <id>      Unpair a phone: forget its key here and revoke it at the
                           relay (its sessions end, it must pair again)
  hooks install [--agent <agent>]
                           Install hooks for claude-code (default), codex or gemini
  hooks remove [--agent <agent>]
                           Remove the selected agent's hooks
  hooks status [--agent <agent>]
                           Show whether the selected agent's hooks are installed
  logs [-f] [-n <lines>]   Print the agent log (-f follows it)
  update                   Check npm for a newer remotectl (never installs it)
  pause [--for <duration>] Hand every request straight back to the terminal; nothing
                           reaches the phones (duration: 30m, 2h, 1d; default: until
                           \`remotectl resume\`)
  resume                   End a pause

Options:
  -h, --help               Show this help
  -v, --version            Show the version

Environment:
  REMOTECTL_NO_UPDATE_CHECK=1   No automatic update check in \`run\` and \`status\`
`;

type Command = (args: readonly string[], c: Container, options: RunCliOptions) => Promise<number>;

const COMMANDS: Readonly<Record<string, Command>> = {
  run: runCommand,
  status: statusCommand,
  login: loginCommand,
  pair: pairCommand,
  devices: devicesCommand,
  hooks: hooksCommand,
  logs: logsCommand,
  install: installCommand,
  uninstall: uninstallCommand,
  update: updateCliCommand,
  pause: pauseCommand,
  resume: resumeCommand,
};

/** Runs one CLI invocation and returns the process exit code. */
export async function runCli(
  argv: readonly string[],
  c: Container,
  options: RunCliOptions,
): Promise<number> {
  const [first, ...rest] = argv;
  if (first === undefined) {
    c.output.stderr(HELP_TEXT);
    return EXIT_USAGE;
  }
  if (first === '-h' || first === '--help' || first === 'help') {
    c.output.stdout(HELP_TEXT);
    return EXIT_OK;
  }
  if (first === '-v' || first === '--version') {
    c.output.stdout(`${c.version}\n`);
    return EXIT_OK;
  }
  const command = Object.hasOwn(COMMANDS, first) ? COMMANDS[first] : undefined;
  if (command === undefined) {
    c.output.stderr(`remotectl: unknown command '${first}'\n\n${HELP_TEXT}`);
    return EXIT_USAGE;
  }
  if (rest.includes('-h') || rest.includes('--help')) {
    c.output.stdout(HELP_TEXT);
    return EXIT_OK;
  }
  try {
    return await command(rest, c, options);
  } catch (error) {
    if (error instanceof UsageError) {
      c.output.stderr(`remotectl ${first}: ${error.message}\n`);
      return EXIT_USAGE;
    }
    if (error instanceof KeyStoreError) {
      c.output.stderr(`remotectl ${first}: ${error.message}\n`);
      return EXIT_ERROR;
    }
    throw error;
  }
}

async function statusCommand(args: readonly string[], c: Container): Promise<number> {
  const { values } = parse(args, { options: { 'self-test': { type: 'boolean' } } });
  const out = (line: string): void => c.output.stdout(`${line}\n`);
  out(`remotectl ${c.version}`);
  if (c.claude.issue !== undefined) {
    out(`Claude Code:     ${c.claude.issue} (use the native installer and put claude.exe on PATH)`);
  }
  const loaded = await loadConfig(c.paths.config, c.fs, c.pathPort);
  let exitCode = EXIT_OK;
  if (loaded.status === 'missing') {
    out(`config:          ${loaded.path} (missing; \`remotectl run\` writes a default)`);
  } else if (loaded.status === 'invalid') {
    out(`config:          ${loaded.path} (invalid)`);
    reportInvalidConfig(c, loaded);
    exitCode = EXIT_ERROR;
  } else {
    const { config } = loaded;
    out(`config:          ${loaded.path}`);
    out(`hold seconds:    ${config.hooks.holdSeconds}`);
    out(`on expire:       ${config.agent.onExpire}`);
    if (config.agent.sessions === 'sdk') {
      out(`sessions:        sdk (ANTHROPIC_API_KEY ${c.apiKeySet ? 'set' : 'not set'})`);
    }
    if (config.relay?.url !== undefined) out(`relay:           ${config.relay.url}`);
    out(`repositories:    ${config.repositories.length === 0 ? '(none)' : ''}`.trimEnd());
    const seen = await openHookSeen(c).read();
    for (const { path: root, maxPermissionMode } of config.repositories) {
      const result = await resolveRepository([root], root, c.pathPort);
      const hooks = Object.hasOwn(seen, root) ? HOOK_SEEN : NO_HOOK_SEEN;
      const state = result.allowed ? `ok (${result.realPath}); ${hooks}` : result.reason;
      out(`  ${root}  ${state}  max mode: ${maxPermissionMode}`);
    }
  }
  out(`data dir:        ${c.paths.data}`);
  out(`log dir:         ${c.paths.log}`);
  const key = await c.keyStore.readDeviceKey();
  out(
    `device key:      ${key === undefined ? '(not created yet)' : toBase64Url(key.keyPair.publicKey)}`,
  );
  const peers = await c.keyStore.listPeers();
  out(`paired phones:   ${peers.length}`);
  if (peers.length === 0) out('  hooks hand off at once: no paired phone');
  for (const peer of peers.filter(isRelayTrusted)) {
    out(
      `  ${peer.deviceId}  ${peer.name}: relay-trust (no passkey keys; re-pair after ` +
        'registering a passkey on the phone)',
    );
  }
  out(`pause:           ${pauseStatusText(await openPause(c).read(), c.clock.now())}`);
  out(`codex hooks:     ${await agentHooksStatusText(c, loaded, 'codex')}`);
  out(`gemini hooks:    ${await agentHooksStatusText(c, loaded, 'gemini')}`);
  const [statsHead, ...statsProjects] = formatStats(await openStats(c, () => undefined).read());
  out(`local counters:  ${statsHead!}`);
  for (const line of statsProjects) out(line);
  out(`service:         ${await serviceStatusLine(c)}`);
  out(`update:          ${await updateStatusLine(c)}`);
  const config = loaded.status === 'ok' ? loaded.config : undefined;
  out('checklist:');
  const checks = await setupChecks(c, config);
  for (const check of SETUP_CHECKLIST) out(`  ${setupCheckLine(check, checks[check.id])}`);
  if (values['self-test'] !== true) return exitCode;
  const selfTest = await runSelfTest(c, config, out);
  return exitCode === EXIT_OK ? selfTest : exitCode;
}

/** The answers to the "Can't connect?" checklist on this computer (M1-07). */
async function setupChecks(
  c: Container,
  config: AgentConfig | undefined,
): Promise<Record<SetupCheckId, boolean | undefined>> {
  const credentials = await c.keyStore.readRelayCredentials().catch(() => undefined);
  const relay =
    config?.relay === undefined || credentials === undefined
      ? false
      : await c
          .relayApi(relayEndpoints(config.relay.url).http, credentials.token)
          .health()
          .then((result) => result.ok)
          .catch(() => false);
  const roots = (config?.repositories ?? []).map((entry) => entry.path);
  const seen = await openHookSeen(c).read();
  return {
    agent: await c.agentAlive(),
    relay,
    hooks: await hooksComplete(c, config?.hooks),
    trust: roots.length === 0 ? undefined : roots.every((root) => Object.hasOwn(seen, root)),
  };
}

/** `remotectl status`: whether the Codex (M2-01) or Gemini (04 W14) hooks are installed and ran. */
async function agentHooksStatusText(
  c: Container,
  loaded: LoadConfigResult,
  agent: 'codex' | 'gemini',
): Promise<string> {
  const installed = await hooksComplete(
    c,
    loaded.status === 'ok' ? loaded.config.hooks : undefined,
    agent,
  );
  const name = agent === 'codex' ? 'Codex' : 'Gemini';
  if (installed === undefined) {
    return agent === 'codex' ? 'hooks.json unreadable' : 'settings.json unreadable';
  }
  if (!installed) return `not installed (\`remotectl hooks install --agent ${agent}\`)`;
  const seen = await openAgentHookSeen(c, agent).read();
  // A Codex hook arrived, so the user trusted the entries in Codex's `/hooks` (04 risk 9).
  if (Object.keys(seen).length > 0) return `installed; a ${name} hook arrived`;
  return agent === 'codex'
    ? 'installed; no Codex hook yet (trust them in `/hooks`)'
    : 'installed; no Gemini hook yet (restart running `gemini` sessions)';
}

/**
 * `remotectl pause [--for <duration>]` (M1-03): a running agent hands every blocking hook
 * straight back to the terminal (D10 handoff) and sends nothing to the phones.
 */
async function pauseCommand(args: readonly string[], c: Container): Promise<number> {
  const { values } = parse(args, { options: { for: { type: 'string' } } });
  let durationMs: number | undefined;
  if (values.for !== undefined) {
    durationMs = parseDuration(String(values.for));
    if (durationMs === undefined) {
      throw new UsageError(
        `invalid duration '${String(values.for)}' (use minutes, hours or days: 30m, 2h, 1d; at most 30d)`,
      );
    }
  }
  const state = pauseAt(c.clock.now(), durationMs);
  await openPause(c).write(state);
  c.output.stdout(
    `Paused: requests go straight to the terminal; nothing reaches your phones` +
      `${state.until === null ? ' until `remotectl resume`' : ` until ${new Date(state.until).toISOString()}`}.\n`,
  );
  return EXIT_OK;
}

/** `remotectl resume` (M1-03): ends a pause; requests reach the phones again. */
async function resumeCommand(args: readonly string[], c: Container): Promise<number> {
  noArguments(args);
  const pause = openPause(c);
  const was = isPaused(await pause.read(), c.clock.now());
  await pause.clear();
  c.output.stdout(was ? 'Resumed: requests reach your phones again.\n' : 'Not paused.\n');
  return EXIT_OK;
}

/** The relay URL from a valid config, or an error message. */
async function relayUrl(c: Container): Promise<string | undefined> {
  const loaded = await loadConfig(c.paths.config, c.fs, c.pathPort);
  if (loaded.status === 'invalid') {
    reportInvalidConfig(c, loaded);
    return undefined;
  }
  if (loaded.status === 'ok' && loaded.config.relay !== undefined) return loaded.config.relay.url;
  c.output.stderr(`remotectl: no relay configured; set "relay": { "url": … } in ${loaded.path}\n`);
  return undefined;
}

const PAIRING_FAILURES: Readonly<Record<string, string>> = {
  attempts: 'three failed handshakes; the pairing slot is closed. Start again',
  expired: 'the code expired; start again',
  aborted: 'cancelled',
  relay: 'the relay refused the request',
  keyless:
    'the phone handed over no passkey keys, so this agent could not check its approvals ' +
    'itself; nothing was stored. Register a passkey on the phone and pair again, or ' +
    'pass --allow-relay-trust to rely on the relay alone',
};

function describePairing(outcome: Exclude<PairingOutcome, { status: 'paired' }>): string {
  if (outcome.status === 'declined') return 'declined; nothing was stored';
  const text = PAIRING_FAILURES[outcome.reason]!;
  return outcome.detail === undefined ? text : `${text} (${outcome.detail})`;
}

async function pairCommand(
  args: readonly string[],
  c: Container,
  options: RunCliOptions,
): Promise<number> {
  const { values } = parse(args, { options: { 'allow-relay-trust': { type: 'boolean' } } });
  const url = await relayUrl(c);
  if (url === undefined) return EXIT_ERROR;
  const credentials = await c.keyStore.readRelayCredentials();
  if (credentials === undefined) {
    c.output.stderr('remotectl pair: not logged in; run `remotectl login` first\n');
    return EXIT_ERROR;
  }
  const key = await c.keyStore.loadOrCreateDeviceKey();
  const endpoints = relayEndpoints(url);
  const lock = createPairingLock(c.fs, c.pathPort.join(c.paths.data, PAIRING_LOCK_FILE), c.clock);
  await lock.acquire();
  let outcome: PairingOutcome;
  try {
    outcome = await runPairing({
      clock: c.clock,
      random: c.random,
      timer: c.timer,
      userId: credentials.userId,
      deviceKey: key.keyPair,
      agentName: credentials.name ?? c.hostname,
      relayHost: endpoints.host,
      wsUrl: endpoints.ws,
      token: credentials.token,
      version: c.version,
      webSocket: c.webSocket,
      api: c.relayApi(endpoints.http, credentials.token),
      prompt: c.prompt,
      print: (line) => c.output.stdout(`${line}\n`),
      addPeer: (peer) => c.keyStore.addPeer(peer),
      signal: options.signal,
      allowRelayTrust: values['allow-relay-trust'] === true,
    });
  } finally {
    await lock.release();
  }
  if (outcome.status === 'paired') {
    c.output.stdout(`Paired with "${outcome.peer.name}" (${outcome.peer.deviceId}).\n`);
    return EXIT_OK;
  }
  c.output.stderr(`remotectl pair: ${describePairing(outcome)}\n`);
  return EXIT_ERROR;
}

const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * `remotectl devices revoke <id>` (M1-10): forgets the phone's key at once (the agent
 * refuses its handshakes from now on), then revokes it at the relay, which closes its
 * socket and drops its login sessions and push subscriptions.
 */
async function revokeDevice(args: readonly string[], c: Container): Promise<number> {
  const [deviceId, ...rest] = args;
  if (deviceId === undefined || rest.length > 0) {
    throw new UsageError('expects exactly one phone ID: remotectl devices revoke <id>');
  }
  const id = deviceId.toLowerCase();
  if (!DEVICE_ID.test(id)) throw new UsageError('the phone ID is a UUID (see `remotectl devices`)');
  const forgotten = await c.keyStore.removePeer(id);
  const url = await relayUrl(c);
  const credentials = await c.keyStore.readRelayCredentials();
  if (url === undefined || credentials === undefined) {
    if (credentials === undefined) {
      c.output.stderr('remotectl devices revoke: not logged in; the relay was not told\n');
    }
    if (forgotten) c.output.stdout(`Forgot ${id} on this computer.\n`);
    return EXIT_ERROR;
  }
  const result = await c.relayApi(relayEndpoints(url).http, credentials.token).revokeDevice(id);
  if (result.ok) {
    c.output.stdout(`Revoked ${id}: it must pair again to reach this computer.\n`);
    return EXIT_OK;
  }
  if (result.status === 404 && forgotten) {
    // Already revoked (for example from another phone): only the local key was left.
    c.output.stdout(`Forgot ${id} on this computer; the relay no longer knew it.\n`);
    return EXIT_OK;
  }
  if (result.status === 404) {
    c.output.stderr(`remotectl devices revoke: no phone ${id} on this account\n`);
    return EXIT_ERROR;
  }
  if (forgotten) c.output.stdout(`Forgot ${id} on this computer.\n`);
  c.output.stderr(
    `remotectl devices revoke: the relay did not revoke it (${result.error}); run it again\n`,
  );
  return EXIT_ERROR;
}

async function devicesCommand(args: readonly string[], c: Container): Promise<number> {
  if (args[0] === 'revoke') return revokeDevice(args.slice(1), c);
  noArguments(args);
  const peers = await c.keyStore.listPeers();
  if (peers.length === 0) {
    c.output.stdout('No paired phones.\n');
    return EXIT_OK;
  }
  for (const peer of peers) {
    c.output.stdout(
      `${peer.deviceId}  ${peer.name}  paired ${new Date(peer.pairedAt).toISOString()}\n`,
    );
  }
  return EXIT_OK;
}

function parseLineCount(value: unknown): number {
  if (value === undefined) return DEFAULT_LOG_LINES;
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > MAX_LOG_LINES) {
    throw new UsageError(`--lines must be an integer from 1 to ${MAX_LOG_LINES}`);
  }
  return n;
}

async function logsCommand(
  args: readonly string[],
  c: Container,
  options: RunCliOptions,
): Promise<number> {
  const { values } = parse(args, {
    options: {
      follow: { type: 'boolean', short: 'f' },
      lines: { type: 'string', short: 'n' },
    },
  });
  const lines = parseLineCount(values['lines']);
  const follow = values['follow'] === true;
  let file = await c.logReader.newest();
  let offset = 0;
  if (file === undefined) {
    if (!follow) {
      c.output.stdout(`No logs yet in ${c.paths.log}.\n`);
      return EXIT_OK;
    }
  } else {
    const size = await c.logReader.size(file);
    const start = Math.max(0, size - LOG_TAIL_BYTES);
    const text = await c.logReader.read(file, start, size);
    const all = text.split('\n');
    if (all.at(-1) === '') all.pop();
    // A chunk that starts mid-file may begin with a partial line.
    if (start > 0) all.shift();
    const tail = all.slice(-lines);
    if (tail.length > 0) c.output.stdout(`${tail.join('\n')}\n`);
    offset = size;
  }
  while (follow && !options.signal.aborted) {
    try {
      await c.sleep(LOG_POLL_MS, options.signal);
    } catch {
      break;
    }
    const newest = await c.logReader.newest();
    if (newest !== file) {
      file = newest;
      offset = 0;
    }
    if (file === undefined) continue;
    const size = await c.logReader.size(file);
    if (size < offset) offset = 0;
    if (size > offset) {
      c.output.stdout(await c.logReader.read(file, offset, size));
      offset = size;
    }
  }
  return EXIT_OK;
}

async function installCommand(args: readonly string[], c: Container): Promise<number> {
  const { values } = parse(args, { options: { 'dry-run': { type: 'boolean' } } });
  if (c.platform === 'darwin' || c.platform === 'linux') {
    const loaded = await loadConfig(c.paths.config, c.fs, c.pathPort);
    if (loaded.status === 'ok' && loaded.config.agent.sessions === 'sdk') {
      c.output.stderr(
        'remotectl install: SDK sessions require ANTHROPIC_API_KEY in the service environment. ' +
          'The installer does not copy it from your shell. Configure it separately or use `remotectl run`.\n',
      );
    }
  }
  return installService(c, { dryRun: values['dry-run'] === true });
}

function uninstallCommand(args: readonly string[], c: Container): Promise<number> {
  const { values } = parse(args, { options: { 'dry-run': { type: 'boolean' } } });
  return uninstallService(c, { dryRun: values['dry-run'] === true });
}

function updateCliCommand(args: readonly string[], c: Container): Promise<number> {
  noArguments(args);
  return updateCommand(c);
}
