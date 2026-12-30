import type { Clock } from '../ports/clock.js';
import type { FileSystem } from '../ports/file-system.js';
import type { PathPort } from '../ports/path-port.js';
import { DEFAULT_GEMINI_HOLD_SECONDS } from './agent-config.js';
import {
  type JsonArrayNode,
  type JsonNode,
  type JsonObjectNode,
  JsonTextError,
  appendArrayItem,
  appendObjectMember,
  findMember,
  parseJsonText,
  removeArrayItem,
  removeObjectMember,
} from './json-text-edit.js';

/** Blocking events (D11): held up to `hooks.holdSeconds`. */
export const BLOCKING_HOOKS = [
  { event: 'PermissionRequest' },
  { event: 'PreToolUse', matcher: '^AskUserQuestion$' },
  { event: 'Elicitation' },
] as const;
/** Feed events (D11): never decide, answered at once. */
export const FEED_EVENTS = [
  'PostToolUse',
  'UserPromptSubmit',
  'Notification',
  'Stop',
  'SubagentStop',
  'SessionStart',
  'SessionEnd',
  'PreCompact',
] as const;
/** Timeout of a feed hook in seconds (D11). */
export const FEED_TIMEOUT_SECONDS = 5;
/**
 * Codex feed events (04 §5.9): no `Notification`, and `PreToolUse` only feeds — Codex
 * has no question tool. `PermissionRequest` is the one blocking hook.
 */
export const CODEX_FEED_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'UserPromptSubmit',
  'Stop',
  'SessionStart',
  'SessionEnd',
] as const;
/** Codex caps `SessionEnd` hooks at 3 s (04 §2.11). */
export const CODEX_SESSION_END_TIMEOUT_SECONDS = 3;
/**
 * Gemini's `BeforeTool` fires for every tool call, read-only ones too (04 §2.12): the gate
 * holds only the built-in tools that change files or run commands (ADR 0013).
 */
export const GEMINI_GATE_MATCHER = '^(run_shell_command|write_file|replace)$';
/** Gemini feed events (04 §5.9): never decide, answered at once. */
export const GEMINI_FEED_EVENTS = [
  'AfterTool',
  'Notification',
  'SessionStart',
  'SessionEnd',
] as const;
/** Gemini hook timeouts are milliseconds, ours are seconds (04 §2.12). */
export const GEMINI_TIMEOUT_SCALE = 1000;
/** `~/.codex/hooks.json` (04 §2.11). */
export const CODEX_HOOKS_FILE = 'hooks.json';
/** Our hook script, copied into the data directory next to `agent.json`. */
export const HOOK_SCRIPT_FILE = 'hook.cjs';
export const SETTINGS_FILE = 'settings.json';
const SETTINGS_FILE_MODE = 0o600;
const BACKUPS_TO_KEEP = 3;
const BACKUP_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
const DIR_MODE = 0o700;

/** One hook entry the installer manages. */
export interface HookSpec {
  readonly event: string;
  readonly matcher?: string;
  readonly timeout: number;
}

/** The D11 hook set: three blocking hooks with `holdSeconds`, eight feed hooks with 5 s. */
export function hookSpecs(holdSeconds: number): readonly HookSpec[] {
  return [
    ...BLOCKING_HOOKS.map((hook) => ({ ...hook, timeout: holdSeconds })),
    ...FEED_EVENTS.map((event) => ({ event, timeout: FEED_TIMEOUT_SECONDS })),
  ];
}

/** The Codex hook set: `PermissionRequest` with `holdSeconds`, six feed hooks (04 §5.9). */
export function codexHookSpecs(holdSeconds: number): readonly HookSpec[] {
  return [
    { event: 'PermissionRequest', timeout: holdSeconds },
    ...CODEX_FEED_EVENTS.map((event) => ({
      event,
      timeout: event === 'SessionEnd' ? CODEX_SESSION_END_TIMEOUT_SECONDS : FEED_TIMEOUT_SECONDS,
    })),
  ];
}

/**
 * The Gemini hook set (04 §5.9): the `BeforeTool` gate with `holdSeconds`, four feed hooks.
 * Timeouts are in seconds here; the installer writes them as milliseconds.
 */
export function geminiHookSpecs(holdSeconds = DEFAULT_GEMINI_HOLD_SECONDS): readonly HookSpec[] {
  return [
    { event: 'BeforeTool', matcher: GEMINI_GATE_MATCHER, timeout: holdSeconds },
    ...GEMINI_FEED_EVENTS.map((event) => ({ event, timeout: FEED_TIMEOUT_SECONDS })),
  ];
}

/** The agents whose hooks `remotectl hooks` manages. */
export type HooksAgent = 'claude-code' | 'codex' | 'gemini';

/**
 * Our entries are recognised by the script path in the command: `remotectl/hook.cjs`
 * (env-paths data dir; `remotectl\Data\hook.cjs` on Windows) or 04's earlier
 * `.remote-control/hook.js`. Anything else is foreign and never touched.
 */
const OWN_COMMAND = [
  /remotectl[\\/]+(?:Data[\\/]+)?hook\.c?js\b/,
  /\.remote-control[\\/]+hook\.js\b/,
];

export function isOwnCommand(command: string): boolean {
  return OWN_COMMAND.some((pattern) => pattern.test(command));
}

/**
 * `"<node>" "<data>/hook.cjs" <T>`: absolute paths, so the agent's PATH does not matter.
 * Codex and Gemini hooks add `--adapter <id>` so the receiver knows whose hook it holds
 * (M2-01).
 */
export function hookCommand(
  execPath: string,
  scriptPath: string,
  timeout: number,
  agent: HooksAgent = 'claude-code',
): string {
  const adapter = agent === 'claude-code' ? '' : ` --adapter ${agent}`;
  return `"${execPath}" "${scriptPath}" ${timeout}${adapter}`;
}

/** The settings file cannot be edited safely; nothing was changed. */
export class HooksSettingsError extends Error {
  override readonly name = 'HooksSettingsError';
}

interface OwnHook {
  readonly event: string;
  readonly eventIndex: number;
  readonly eventArray: JsonArrayNode;
  readonly group: JsonObjectNode;
  readonly groupIndex: number;
  readonly hooks: JsonArrayNode;
  readonly hookIndex: number;
  readonly hook: JsonObjectNode;
}

interface Settings {
  readonly root: JsonObjectNode;
  readonly hooks?: { readonly node: JsonObjectNode; readonly index: number };
}

function parseSettings(text: string, path: string): Settings {
  let root: JsonNode;
  try {
    root = parseJsonText(text);
  } catch (error) {
    if (error instanceof JsonTextError) {
      throw new HooksSettingsError(
        `${path} is not valid JSON (${error.message}); fix or move it and retry — nothing was changed`,
      );
    }
    throw error;
  }
  if (root.type !== 'object') {
    throw new HooksSettingsError(
      `${path}: the top level is not a JSON object; nothing was changed`,
    );
  }
  const found = findMember(root, 'hooks');
  if (found === undefined) return { root };
  if (found.member.value.type !== 'object') {
    throw new HooksSettingsError(`${path}: "hooks" is not an object; nothing was changed`);
  }
  return { root, hooks: { node: found.member.value, index: found.index } };
}

function scalarOf(object: JsonObjectNode, key: string): unknown {
  const value = findMember(object, key)?.member.value;
  return value?.type === 'scalar' ? value.value : undefined;
}

function ownHooks(settings: Settings): OwnHook[] {
  const found: OwnHook[] = [];
  settings.hooks?.node.members.forEach((member, eventIndex) => {
    if (member.value.type !== 'array') return;
    const eventArray = member.value;
    eventArray.items.forEach((group, groupIndex) => {
      if (group.type !== 'object') return;
      const hooks = findMember(group, 'hooks')?.member.value;
      if (hooks?.type !== 'array') return;
      hooks.items.forEach((hook, hookIndex) => {
        if (hook.type !== 'object') return;
        const command = scalarOf(hook, 'command');
        if (typeof command !== 'string' || !isOwnCommand(command)) return;
        found.push({
          event: member.key,
          eventIndex,
          eventArray,
          group,
          groupIndex,
          hooks,
          hookIndex,
          hook,
        });
      });
    });
  });
  return found;
}

/**
 * Removes our entries. A group, event array or `hooks` object left empty by the removal
 * goes too, so `remove` after `install` restores the original bytes.
 */
export function removeOwnHooks(text: string, path: string): string {
  for (;;) {
    const settings = parseSettings(text, path);
    const [own] = ownHooks(settings);
    if (own === undefined || settings.hooks === undefined) return text;
    if (own.hooks.items.length > 1) {
      text = removeArrayItem(text, own.hooks, own.hookIndex);
    } else if (own.eventArray.items.length > 1) {
      text = removeArrayItem(text, own.eventArray, own.groupIndex);
    } else if (settings.hooks.node.members.length > 1) {
      text = removeObjectMember(text, settings.hooks.node, own.eventIndex);
    } else {
      text = removeObjectMember(text, settings.root, settings.hooks.index);
    }
  }
}

function groupFor(spec: HookSpec, command: string, timeoutScale: number): Record<string, unknown> {
  return {
    ...(spec.matcher !== undefined ? { matcher: spec.matcher } : {}),
    hooks: [{ type: 'command', command, timeout: spec.timeout * timeoutScale }],
  };
}

/**
 * Replaces our entries with the given set: our old entries are removed, one matcher
 * group per spec is appended at the end of its event array. Foreign entries keep their
 * bytes. `text` is `undefined` for a missing file. `timeoutScale` turns the spec's seconds
 * into the file's unit (1000 for Gemini's milliseconds).
 */
export function installOwnHooks(
  text: string | undefined,
  path: string,
  specs: readonly HookSpec[],
  commandFor: (spec: HookSpec) => string,
  timeoutScale = 1,
): string {
  let current = removeOwnHooks(text ?? '{}\n', path);
  for (const spec of specs) {
    const settings = parseSettings(current, path);
    const group = groupFor(spec, commandFor(spec), timeoutScale);
    if (settings.hooks === undefined) {
      current = appendObjectMember(current, settings.root, 'hooks', { [spec.event]: [group] });
      continue;
    }
    const event = findMember(settings.hooks.node, spec.event);
    if (event === undefined) {
      current = appendObjectMember(current, settings.hooks.node, spec.event, [group]);
    } else if (event.member.value.type === 'array') {
      current = appendArrayItem(current, event.member.value, group);
    } else {
      throw new HooksSettingsError(
        `${path}: "hooks.${spec.event}" is not an array; nothing was changed`,
      );
    }
  }
  return current;
}

export type HookState = 'installed' | 'outdated' | 'missing' | 'node_missing';

export interface HookStateEntry {
  readonly event: string;
  readonly matcher?: string;
  readonly state: HookState;
}

/** Resolve the recorded Node once per path, even when the CLI now uses a different Node. */
async function ownHookStates(
  paths: PathPort,
  text: string | undefined,
  path: string,
  specs: readonly HookSpec[],
  commandFor: (spec: HookSpec) => string,
  timeoutScale = 1,
): Promise<readonly HookStateEntry[]> {
  const own = text === undefined ? [] : ownHooks(parseSettings(text, path));
  const missing = new Set<string>();
  const resolved = new Map<string, boolean>();
  for (const entry of own) {
    const command = scalarOf(entry.hook, 'command');
    const executable = typeof command === 'string' ? /^"([^"]+)" /.exec(command)?.[1] : undefined;
    if (!executable || !paths.isAbsolute(executable)) continue;
    if (!resolved.has(executable)) {
      resolved.set(executable, (await paths.realpath(executable)) !== undefined);
    }
    if (!resolved.get(executable)) missing.add(entry.event);
  }
  return specs.map((spec) => {
    const mine = own.filter((hook) => hook.event === spec.event);
    const base = {
      event: spec.event,
      ...(spec.matcher !== undefined ? { matcher: spec.matcher } : {}),
    };
    if (mine.length === 0) return { ...base, state: 'missing' };
    if (missing.has(spec.event)) return { ...base, state: 'node_missing' };
    const [hook] = mine;
    const exact =
      mine.length === 1 &&
      hook !== undefined &&
      hook.hooks.items.length === 1 &&
      scalarOf(hook.group, 'matcher') === spec.matcher &&
      scalarOf(hook.hook, 'command') === commandFor(spec) &&
      scalarOf(hook.hook, 'timeout') === spec.timeout * timeoutScale;
    return { ...base, state: exact ? 'installed' : 'outdated' };
  });
}

export interface HooksInstallerOptions {
  readonly fs: FileSystem;
  readonly paths: PathPort;
  readonly clock: Clock;
  /**
   * `$CLAUDE_CONFIG_DIR`, else `~/.claude`; for Codex `$CODEX_HOME`, else `~/.codex`; for
   * Gemini `~/.gemini`.
   */
  readonly settingsDir: string;
  /**
   * Whose hooks: `settings.json` for Claude Code (default) and Gemini, `hooks.json` for
   * Codex.
   */
  readonly agent?: HooksAgent;
  /** The agent's data dir: `hook.cjs` goes next to `agent.json`. */
  readonly dataDir: string;
  /** The bundled `hook.cjs` shipped with the package. */
  readonly hookSource: string;
  /** Absolute path of the Node binary for the hook command. */
  readonly execPath: string;
  readonly holdSeconds: number;
  readonly geminiHoldSeconds?: number | undefined;
}

export interface HooksChange {
  readonly settingsPath: string;
  readonly scriptPath: string;
  /** False when the file already had exactly this content. */
  readonly changed: boolean;
  /** Copy of the previous file, written before a change. */
  readonly backupPath?: string;
}

export interface HooksStatus {
  readonly settingsPath: string;
  readonly settingsExists: boolean;
  readonly scriptPath: string;
  readonly script: 'current' | 'outdated' | 'missing';
  readonly hooks: readonly HookStateEntry[];
}

/**
 * `settings.json` install, remove and status (D11, 04 §5.6); with `agent: 'codex'` the
 * same for `~/.codex/hooks.json` (04 §5.9, M2-01); with `agent: 'gemini'` for
 * `~/.gemini/settings.json` (04 W14).
 */
export function createHooksInstaller(options: HooksInstallerOptions) {
  const { fs, paths } = options;
  const agent = options.agent ?? 'claude-code';
  const settingsFile = agent === 'codex' ? CODEX_HOOKS_FILE : SETTINGS_FILE;
  const settingsPath = paths.join(options.settingsDir, settingsFile);
  const scriptPath = paths.join(options.dataDir, HOOK_SCRIPT_FILE);
  const specs =
    agent === 'codex'
      ? codexHookSpecs(options.holdSeconds)
      : agent === 'gemini'
        ? geminiHookSpecs(options.geminiHoldSeconds)
        : hookSpecs(options.holdSeconds);
  const timeoutScale = agent === 'gemini' ? GEMINI_TIMEOUT_SCALE : 1;
  const commandFor = (spec: HookSpec): string =>
    hookCommand(options.execPath, scriptPath, spec.timeout, agent);

  async function pruneBackups(current: string): Promise<void> {
    const prefix = settingsFile + '.backup-';
    const names = await fs.listFiles(options.settingsDir);
    // ISO stamps sort chronologically. Never prune the current or a concurrent newer backup.
    const backups = names
      .filter(
        (name) =>
          name.startsWith(prefix) &&
          BACKUP_STAMP.test(name.slice(prefix.length)) &&
          paths.join(options.settingsDir, name) <= current,
      )
      .sort()
      .reverse();
    for (const name of backups.slice(BACKUPS_TO_KEEP)) {
      await fs.remove(paths.join(options.settingsDir, name));
    }
  }

  /** Writes through a symlinked `settings.json` to its target, keeping its mode. */
  async function writeSettings(
    previous: string | undefined,
    next: string,
  ): Promise<string | undefined> {
    await fs.ensureDir(options.settingsDir, DIR_MODE);
    const target = (await paths.realpath(settingsPath)) ?? settingsPath;
    let backupPath: string | undefined;
    if (previous !== undefined) {
      const stamp = new Date(options.clock.now()).toISOString().replace(/[:.]/g, '-');
      backupPath = `${settingsPath}.backup-${stamp}`;
      await fs.writeTextAtomic(backupPath, previous, SETTINGS_FILE_MODE);
    }
    const mode = (await fs.permissions(target)) ?? SETTINGS_FILE_MODE;
    await fs.writeTextAtomic(target, next, mode);
    if (backupPath !== undefined) {
      // Settings are already committed. Retry cleanup on the next change if a file is busy.
      await pruneBackups(backupPath).catch(() => undefined);
    }
    return backupPath;
  }

  async function readSource(): Promise<string> {
    const source = await fs.readText(options.hookSource);
    if (source === undefined) {
      throw new HooksSettingsError(
        `hook script not found at ${options.hookSource}; reinstall remotectl`,
      );
    }
    return source;
  }

  return {
    settingsPath,
    scriptPath,
    async install(): Promise<HooksChange> {
      const previous = await fs.readText(settingsPath);
      const next = installOwnHooks(previous, settingsPath, specs, commandFor, timeoutScale);
      const source = await readSource();
      // The script first: settings never point at a missing file.
      if ((await fs.readText(scriptPath)) !== source) {
        await fs.ensureDir(options.dataDir, DIR_MODE);
        await fs.writeTextAtomic(scriptPath, source, SETTINGS_FILE_MODE);
      }
      if (next === previous) return { settingsPath, scriptPath, changed: false };
      const backupPath = await writeSettings(previous, next);
      return { settingsPath, scriptPath, changed: true, ...(backupPath ? { backupPath } : {}) };
    },
    async remove(): Promise<HooksChange> {
      const previous = await fs.readText(settingsPath);
      if (previous === undefined) return { settingsPath, scriptPath, changed: false };
      const next = removeOwnHooks(previous, settingsPath);
      if (next === previous) return { settingsPath, scriptPath, changed: false };
      const backupPath = await writeSettings(previous, next);
      return { settingsPath, scriptPath, changed: true, ...(backupPath ? { backupPath } : {}) };
    },
    async status(): Promise<HooksStatus> {
      const text = await fs.readText(settingsPath);
      const hooks = await ownHookStates(paths, text, settingsPath, specs, commandFor, timeoutScale);
      const installed = await fs.readText(scriptPath);
      const source = await fs.readText(options.hookSource);
      const script =
        installed === undefined
          ? 'missing'
          : source === undefined || installed === source
            ? 'current'
            : 'outdated';
      return { settingsPath, settingsExists: text !== undefined, scriptPath, script, hooks };
    },
  };
}

export type HooksInstaller = ReturnType<typeof createHooksInstaller>;
