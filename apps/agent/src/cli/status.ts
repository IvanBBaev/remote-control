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
import { loadConfig, type LoadConfigResult } from '../core/load-config.js';
import { isRelayTrusted } from '../core/pairing.js';
import { pauseStatusText } from '../core/pause-state.js';
import { relayEndpoints, sameRelay } from '../core/relay-url.js';
import { resolveRepository } from '../core/resolve-repository.js';
import { formatStats } from '../core/usage-stats.js';
import { openAgentHookSeen, openHookSeen, openPause, openStats } from './agent-files.js';
import { EXIT_ERROR, EXIT_OK, parse, reportInvalidConfig } from './common.js';
import { hooksComplete } from './hooks.js';
import { runSelfTest } from './self-test.js';
import { serviceStatusLine } from './service.js';
import { updateStatusLine } from './update.js';

export const STATUS_HELP = `  status [--self-test]     Show configuration, allowed repositories, keys and the
                           setup checklist (--self-test sends a test request to the
                           paired phones and waits for an answer)
`;

export async function statusCommand(args: readonly string[], c: Container): Promise<number> {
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
    config?.relay === undefined ||
    credentials === undefined ||
    !sameRelay(credentials.relayUrl, config.relay.url)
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
