import type { Container } from '../container.js';
import { DEFAULT_HOLD_SECONDS, type AgentConfig } from '../core/agent-config.js';
import {
  HooksSettingsError,
  createHooksInstaller,
  type HookStateEntry,
  type HooksAgent,
} from '../core/hooks-installer.js';
import { loadConfig } from '../core/load-config.js';
import { EXIT_ERROR, EXIT_OK, UsageError, parse, reportInvalidConfig } from './common.js';

export const HOOKS_HELP = `  hooks install [--agent <agent>]
                           Install hooks for claude-code (default), codex or gemini
  hooks remove [--agent <agent>]
                           Remove the selected agent's hooks
  hooks status [--agent <agent>]
                           Show whether the selected agent's hooks are installed
`;

const HOOK_ACTIONS = new Set(['install', 'remove', 'status']);

/** Hooks run only in folders Claude Code trusts (04 §2.6). */
export const TRUST_HINT =
  'Claude Code runs hooks only in folders you have trusted: open each repository once\n' +
  'with `claude` and accept the trust prompt. Sessions started before an install pick\n' +
  'up the hooks after a restart (or a review in `/hooks`).\n';

/** Codex runs user hooks only after they are trusted in its `/hooks` view (04 §2.11). */
export const CODEX_TRUST_HINT =
  'Codex runs these hooks only after you trust them: start `codex`, open `/hooks` and\n' +
  'trust the remotectl entries. `remotectl status` shows whether a Codex hook arrived.\n';

/** Gemini can only be stopped from the phone, never approved (04 A6, ADR 0013). */
export const GEMINI_HINT =
  'Gemini sessions started before an install pick up the hooks after a restart. The phone\n' +
  "can deny a shell command or a file edit; an allow leaves the call to Gemini's own\n" +
  'confirmation in the terminal. `remotectl status` shows whether a Gemini hook arrived.\n';

const HOOKS_AGENTS: readonly HooksAgent[] = ['claude-code', 'codex', 'gemini'];
const HOOKS_DIRS: Readonly<Record<HooksAgent, (c: Container) => string>> = {
  'claude-code': (c) => c.claudeConfigDir,
  codex: (c) => c.codexConfigDir,
  gemini: (c) => c.geminiConfigDir,
};
const HOOKS_HINTS: Readonly<Record<HooksAgent, string>> = {
  'claude-code': TRUST_HINT,
  codex: CODEX_TRUST_HINT,
  gemini: GEMINI_HINT,
};

function describeHook(entry: HookStateEntry): string {
  const name = entry.matcher === undefined ? entry.event : `${entry.event} (${entry.matcher})`;
  return `  ${name.padEnd(34)}${entry.state}`;
}

function hooksInstaller(
  c: Container,
  hooks: AgentConfig['hooks'] | undefined,
  agent: HooksAgent = 'claude-code',
) {
  return createHooksInstaller({
    fs: c.fs,
    paths: c.pathPort,
    clock: c.clock,
    settingsDir: HOOKS_DIRS[agent](c),
    dataDir: c.paths.data,
    hookSource: c.hookSource,
    execPath: c.execPath,
    holdSeconds: hooks?.holdSeconds ?? DEFAULT_HOLD_SECONDS,
    geminiHoldSeconds: hooks?.gemini.holdSeconds,
    agent,
  });
}

function installComplete(status: Awaited<ReturnType<ReturnType<typeof hooksInstaller>['status']>>) {
  return status.script === 'current' && status.hooks.every((entry) => entry.state === 'installed');
}

/** Whether the current hooks are installed; `undefined` when the settings cannot be read. */
export async function hooksComplete(
  c: Container,
  hooks: AgentConfig['hooks'] | undefined,
  agent: HooksAgent = 'claude-code',
): Promise<boolean | undefined> {
  try {
    return installComplete(await hooksInstaller(c, hooks, agent).status());
  } catch {
    return undefined;
  }
}

export async function hooksCommand(args: readonly string[], c: Container): Promise<number> {
  const [action, ...rest] = args;
  if (action === undefined || !HOOK_ACTIONS.has(action)) {
    throw new UsageError('expected one of: install, remove, status');
  }
  const { values } = parse(rest, { options: { agent: { type: 'string' } } });
  const agent = HOOKS_AGENTS.find((id) => id === (values['agent'] ?? 'claude-code'));
  if (agent === undefined) {
    throw new UsageError('--agent must be claude-code, codex or gemini');
  }
  const trustHint = HOOKS_HINTS[agent];
  const agentFlag = agent === 'claude-code' ? '' : ` --agent ${agent}`;
  const loaded = await loadConfig(c.paths.config, c.fs, c.pathPort);
  if (loaded.status === 'invalid') {
    reportInvalidConfig(c, loaded);
    return EXIT_ERROR;
  }
  const installer = hooksInstaller(
    c,
    loaded.status === 'ok' ? loaded.config.hooks : undefined,
    agent,
  );
  const out = (line: string): void => c.output.stdout(`${line}\n`);
  try {
    if (action === 'status') {
      const status = await installer.status();
      out(`settings:     ${status.settingsPath}${status.settingsExists ? '' : ' (missing)'}`);
      out(`hook script:  ${status.scriptPath} (${status.script})`);
      for (const entry of status.hooks) out(describeHook(entry));
      out(
        installComplete(status)
          ? 'Hooks are installed.'
          : `Run \`remotectl hooks install${agentFlag}\` to install or update them.`,
      );
      c.output.stdout(`\n${trustHint}`);
      return EXIT_OK;
    }
    const change = action === 'install' ? await installer.install() : await installer.remove();
    if (!change.changed) {
      out(
        action === 'install'
          ? `Hooks already installed in ${change.settingsPath}.`
          : `No remotectl hooks in ${change.settingsPath}.`,
      );
    } else {
      out(`${action === 'install' ? 'Installed' : 'Removed'} the hooks in ${change.settingsPath}.`);
      if (change.backupPath !== undefined) out(`Backup: ${change.backupPath}`);
    }
    if (action === 'install') c.output.stdout(`\n${trustHint}`);
    return EXIT_OK;
  } catch (error) {
    if (!(error instanceof HooksSettingsError)) throw error;
    c.output.stderr(`remotectl hooks ${action}: ${error.message}\n`);
    return EXIT_ERROR;
  }
}
