import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createNodeFileSystem, nodePaths } from '../adapters/node-file-system.js';
import { systemRandom } from '../adapters/system-random.js';
import {
  CODEX_FEED_EVENTS,
  FEED_EVENTS,
  GEMINI_FEED_EVENTS,
  GEMINI_GATE_MATCHER,
  HOOK_SCRIPT_FILE,
  HooksSettingsError,
  createHooksInstaller,
  hookCommand,
  hookSpecs,
  installOwnHooks,
  isOwnCommand,
  removeOwnHooks,
} from './hooks-installer.js';

const posixOnly = process.platform === 'win32' ? it.skip : it;
const NOW = Date.UTC(2026, 9, 12, 10, 30, 0);
const EXEC = process.execPath;

/** The owner's real-world shape: a usage monitor and an agenthropic feed hook. */
const FIXTURE = `{
  "model": "opus",
  "permissions": {
    "allow": ["Bash(pnpm check)"]
  },
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node ~/.claude/usage-monitor.js"
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "*",
        "hooks": [
          { "type": "command", "command": "node ~/.claude/usage-monitor.js", "timeout": 10 },
          { "type": "command", "command": "curl -s -X POST http://127.0.0.1:4317/events -d @-" }
        ]
      }
    ],
    "SubagentStop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node /Users/owner/Development/agenthropic/hooks/collect.js"
          }
        ]
      }
    ]
  },
  "statusLine": { "type": "command", "command": "~/.claude/statusline.sh" }
}
`;

describe('hooks installer', () => {
  let base: string;
  let settingsDir: string;
  let dataDir: string;
  let hookSource: string;
  let settingsPath: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'remotectl-hooks-'));
    settingsDir = join(base, 'claude');
    dataDir = join(base, 'data', 'remotectl');
    hookSource = join(base, 'pkg', 'hook.cjs');
    settingsPath = join(settingsDir, 'settings.json');
    await mkdir(join(base, 'pkg'));
    await writeFile(hookSource, '// hook v1\n');
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  const installer = (holdSeconds = 1800, now = NOW, execPath = EXEC) =>
    createHooksInstaller({
      fs: createNodeFileSystem(systemRandom),
      paths: nodePaths,
      clock: { now: () => now },
      settingsDir,
      dataDir,
      hookSource,
      execPath,
      holdSeconds,
    });

  const writeSettings = async (text: string): Promise<void> => {
    await mkdir(settingsDir, { recursive: true });
    await writeFile(settingsPath, text, { mode: 0o600 });
  };

  it('installs next to foreign entries and remove restores the fixture byte for byte', async () => {
    await writeSettings(FIXTURE);
    const hooks = installer();
    const result = await hooks.install();
    expect(result.changed).toBe(true);
    expect(result.backupPath).toBe(`${settingsPath}.backup-2026-10-12T10-30-00-000Z`);
    expect(await readFile(result.backupPath!, 'utf8')).toBe(FIXTURE);

    const installed = await readFile(settingsPath, 'utf8');
    // Only our entries were added: stripping them gives the original bytes.
    expect(removeOwnHooks(installed, settingsPath)).toBe(FIXTURE);
    const parsed = JSON.parse(installed) as { hooks: Record<string, unknown[]> };
    const original = JSON.parse(FIXTURE) as { hooks: Record<string, unknown[]> };
    for (const [event, groups] of Object.entries(original.hooks)) {
      expect(parsed.hooks[event]!.slice(0, groups.length)).toEqual(groups);
    }
    const script = join(dataDir, HOOK_SCRIPT_FILE);
    expect(parsed.hooks['PermissionRequest']).toEqual([
      { hooks: [{ type: 'command', command: hookCommand(EXEC, script, 1800), timeout: 1800 }] },
    ]);
    expect(parsed.hooks['PreToolUse']).toEqual([
      {
        matcher: '^AskUserQuestion$',
        hooks: [{ type: 'command', command: hookCommand(EXEC, script, 1800), timeout: 1800 }],
      },
    ]);
    for (const event of FEED_EVENTS) {
      expect(parsed.hooks[event]!.at(-1)).toEqual({
        hooks: [{ type: 'command', command: hookCommand(EXEC, script, 5), timeout: 5 }],
      });
    }
    expect(await readFile(script, 'utf8')).toBe('// hook v1\n');

    expect(await hooks.install()).toMatchObject({ changed: false });

    const removed = await installer(1800, NOW + 1000).remove();
    expect(removed.changed).toBe(true);
    expect(await readFile(settingsPath, 'utf8')).toBe(FIXTURE);
    expect(await installer().remove()).toMatchObject({ changed: false });
  });

  posixOnly('keeps the settings mode and writes owner-only backups', async () => {
    await writeSettings(FIXTURE);
    const { backupPath } = await installer().install();
    expect((await stat(settingsPath)).mode & 0o777).toBe(0o600);
    expect((await stat(backupPath!)).mode & 0o777).toBe(0o600);
    expect((await stat(join(dataDir, HOOK_SCRIPT_FILE))).mode & 0o777).toBe(0o600);
  });

  it('installs the Codex set into hooks.json with --adapter codex (04 §5.9)', async () => {
    const codexDir = join(base, 'codex');
    const codex = createHooksInstaller({
      fs: createNodeFileSystem(systemRandom),
      paths: nodePaths,
      clock: { now: () => NOW },
      settingsDir: codexDir,
      dataDir,
      hookSource,
      execPath: EXEC,
      holdSeconds: 1800,
      agent: 'codex',
    });
    const hooksPath = join(codexDir, 'hooks.json');
    expect(codex.settingsPath).toBe(hooksPath);
    expect(await codex.install()).toMatchObject({ changed: true });
    const script = join(dataDir, HOOK_SCRIPT_FILE);
    const parsed = JSON.parse(await readFile(hooksPath, 'utf8')) as {
      hooks: Record<string, unknown[]>;
    };
    expect(Object.keys(parsed.hooks)).toEqual(['PermissionRequest', ...CODEX_FEED_EVENTS]);
    expect(parsed.hooks['PermissionRequest']).toEqual([
      {
        hooks: [
          {
            type: 'command',
            command: `"${EXEC}" "${script}" 1800 --adapter codex`,
            timeout: 1800,
          },
        ],
      },
    ]);
    // No matcher: PreToolUse only feeds for Codex; SessionEnd is capped at 3 s.
    expect(parsed.hooks['PreToolUse']).toEqual([
      { hooks: [{ type: 'command', command: hookCommand(EXEC, script, 5, 'codex'), timeout: 5 }] },
    ]);
    expect(parsed.hooks['SessionEnd']).toEqual([
      { hooks: [{ type: 'command', command: hookCommand(EXEC, script, 3, 'codex'), timeout: 3 }] },
    ]);
    expect((await codex.status()).hooks.every((hook) => hook.state === 'installed')).toBe(true);
    // The Claude Code settings are untouched.
    await expect(stat(settingsPath)).rejects.toThrow();
    await codex.remove();
    expect(await readFile(hooksPath, 'utf8')).toBe('{}\n');
  });

  it('installs the Gemini set into its settings.json with millisecond timeouts (04 §5.9)', async () => {
    const geminiDir = join(base, 'gemini');
    const gemini = createHooksInstaller({
      fs: createNodeFileSystem(systemRandom),
      paths: nodePaths,
      clock: { now: () => NOW },
      settingsDir: geminiDir,
      dataDir,
      hookSource,
      execPath: EXEC,
      holdSeconds: 1800,
      agent: 'gemini',
    });
    const geminiSettings = join(geminiDir, 'settings.json');
    expect(gemini.settingsPath).toBe(geminiSettings);
    expect(await gemini.install()).toMatchObject({ changed: true });
    const script = join(dataDir, HOOK_SCRIPT_FILE);
    const parsed = JSON.parse(await readFile(geminiSettings, 'utf8')) as {
      hooks: Record<string, unknown[]>;
    };
    expect(Object.keys(parsed.hooks)).toEqual(['BeforeTool', ...GEMINI_FEED_EVENTS]);
    // The command's `T` stays in seconds; Gemini's own timeout is in milliseconds.
    expect(parsed.hooks['BeforeTool']).toEqual([
      {
        matcher: GEMINI_GATE_MATCHER,
        hooks: [
          {
            type: 'command',
            command: `"${EXEC}" "${script}" 120 --adapter gemini`,
            timeout: 120_000,
          },
        ],
      },
    ]);
    expect(parsed.hooks['AfterTool']).toEqual([
      {
        hooks: [
          { type: 'command', command: hookCommand(EXEC, script, 5, 'gemini'), timeout: 5000 },
        ],
      },
    ]);
    expect((await gemini.status()).hooks.every((hook) => hook.state === 'installed')).toBe(true);
    // The Claude Code settings are untouched.
    await expect(stat(settingsPath)).rejects.toThrow();
    await gemini.remove();
    expect(await readFile(geminiSettings, 'utf8')).toBe('{}\n');
  });

  it('matches only the Gemini tools that change files or run commands (ADR 0013)', () => {
    const gate = new RegExp(GEMINI_GATE_MATCHER);
    for (const tool of ['run_shell_command', 'write_file', 'replace']) {
      expect(gate.test(tool)).toBe(true);
    }
    for (const tool of ['read_file', 'glob', 'list_directory', 'write_file_x', 'my_replace']) {
      expect(gate.test(tool)).toBe(false);
    }
  });

  it('keeps only the three newest backups', async () => {
    await writeSettings(FIXTURE);
    const unrelated = [
      join(settingsDir, 'hooks.json.backup-2025-01-01T00-00-00-000Z'),
      settingsPath + '.backup-manual',
      settingsPath + '.backup-2027-01-01T00-00-00-000Z',
      settingsPath + '.backup-2025-01-01T00-00-00-000Z.saved',
    ];
    for (const path of unrelated) await writeFile(path, 'keep');
    const directory = settingsPath + '.backup-2025-02-01T00-00-00-000Z';
    await mkdir(directory);
    const backups: string[] = [];
    for (let i = 0; i < 6; i++) {
      const current = installer(1800, NOW + i);
      const previous = await readFile(settingsPath, 'utf8');
      const change = i % 2 === 0 ? await current.install() : await current.remove();
      expect(await readFile(change.backupPath!, 'utf8')).toBe(previous);
      backups.push(change.backupPath!);
    }
    const names = (await readdir(settingsDir)).map((name) => join(settingsDir, name));
    expect(names.sort()).toEqual(
      [settingsPath, directory, ...unrelated, ...backups.slice(-3)].sort(),
    );
  });

  posixOnly('leaves symlinks with backup names untouched', async () => {
    await writeSettings(FIXTURE);
    const link = settingsPath + '.backup-2025-01-01T00-00-00-000Z';
    await symlink(settingsPath, link);
    for (let i = 0; i < 4; i++) await installer(1800 + i, NOW + i).install();
    expect(await readFile(link, 'utf8')).toBe(await readFile(settingsPath, 'utf8'));
  });

  it('creates a missing settings file without a backup', async () => {
    const result = await installer().install();
    expect(result).toMatchObject({ changed: true });
    expect(result.backupPath).toBeUndefined();
    const text = await readFile(settingsPath, 'utf8');
    expect(Object.keys((JSON.parse(text) as { hooks: object }).hooks)).toHaveLength(11);
    await installer().remove();
    expect(await readFile(settingsPath, 'utf8')).toBe('{}\n');
    expect(await installer().remove()).toMatchObject({ changed: false });
  });

  it('does nothing on remove when there is no settings file', async () => {
    expect(await installer().remove()).toMatchObject({ changed: false });
    await expect(stat(settingsPath)).rejects.toThrow();
  });

  it.each([
    ['corrupt JSON', '{ "hooks": ', /not valid JSON/],
    ['a non-object root', '[]', /top level is not a JSON object/],
    ['a non-object hooks', '{ "hooks": [] }', /"hooks" is not an object/],
    ['a non-array event', '{ "hooks": { "Stop": {} } }', /"hooks.Stop" is not an array/],
  ])('refuses %s and leaves the file untouched', async (_name, text, message) => {
    await writeSettings(text);
    await expect(installer().install()).rejects.toThrow(HooksSettingsError);
    await expect(installer().install()).rejects.toThrow(message);
    expect(await readFile(settingsPath, 'utf8')).toBe(text);
    expect((await readdir(settingsDir)).filter((name) => name.includes('backup'))).toEqual([]);
  });

  posixOnly('writes through a symlinked settings.json to its target', async () => {
    const target = join(base, 'dotfiles', 'settings.json');
    await mkdir(join(base, 'dotfiles'));
    await writeFile(target, FIXTURE, { mode: 0o644 });
    await mkdir(settingsDir);
    await symlink(target, settingsPath);
    await installer().install();
    expect(removeOwnHooks(await readFile(target, 'utf8'), target)).toBe(FIXTURE);
    expect((await stat(target)).mode & 0o777).toBe(0o644);
    await installer().remove();
    expect(await readFile(target, 'utf8')).toBe(FIXTURE);
  });

  it('refuses to install without the bundled hook script', async () => {
    await rm(hookSource);
    await expect(installer().install()).rejects.toThrow(/hook script not found/);
    await expect(stat(settingsPath)).rejects.toThrow();
  });

  it('status reports node_missing when the hook execPath does not exist', async () => {
    const oldNode = join(base, 'old Node', 'node');
    const old = installer(1800, NOW, oldNode);
    await old.install();
    for (const current of [old, installer()]) {
      expect((await current.status()).hooks.map((hook) => hook.state)).toEqual([
        'node_missing',
        'node_missing',
        'node_missing',
        ...FEED_EVENTS.map(() => 'node_missing'),
      ]);
    }
    await installer().install();
    expect((await installer().status()).hooks.every((hook) => hook.state === 'installed')).toBe(
      true,
    );
  });

  it('reports installed, outdated and missing hooks and the script state', async () => {
    let status = await installer().status();
    expect(status).toMatchObject({ settingsExists: false, script: 'missing' });
    expect(status.hooks.every((hook) => hook.state === 'missing')).toBe(true);
    expect(status.hooks[1]).toEqual({
      event: 'PreToolUse',
      matcher: '^AskUserQuestion$',
      state: 'missing',
    });

    await installer().install();
    status = await installer().status();
    expect(status).toMatchObject({ settingsExists: true, script: 'current' });
    expect(status.hooks.every((hook) => hook.state === 'installed')).toBe(true);

    // A different holdSeconds makes the blocking hooks outdated; reinstall fixes them.
    status = await installer(600).status();
    expect(status.hooks.map((hook) => hook.state)).toEqual([
      'outdated',
      'outdated',
      'outdated',
      ...FEED_EVENTS.map(() => 'installed'),
    ]);
    await installer(600).install();
    expect((await installer(600).status()).hooks.every((hook) => hook.state === 'installed')).toBe(
      true,
    );

    await writeFile(hookSource, '// hook v2\n');
    expect((await installer(600).status()).script).toBe('outdated');
    await rm(hookSource);
    expect((await installer(600).status()).script).toBe('current');
  });
});

describe('own-entry recognition', () => {
  it('matches our script paths only', () => {
    expect(isOwnCommand('"/n" "/Users/a/Library/Application Support/remotectl/hook.cjs" 5')).toBe(
      true,
    );
    expect(
      isOwnCommand('"C:\\node.exe" "C:\\Users\\a\\AppData\\Local\\remotectl\\Data\\hook.cjs" 5'),
    ).toBe(true);
    expect(isOwnCommand('node ~/.remote-control/hook.js')).toBe(true);
    expect(isOwnCommand('node ~/.claude/usage-monitor.js')).toBe(false);
    expect(isOwnCommand('node ~/remotectl-tools/hook.cjs')).toBe(false);
  });

  it('replaces a legacy entry and a duplicated one in place of the old set', () => {
    const legacy = `{
  "hooks": {
    "Stop": [
      { "hooks": [{ "type": "command", "command": "node ~/.remote-control/hook.js" }] },
      {
        "hooks": [
          { "type": "command", "command": "node ~/.claude/usage-monitor.js" },
          { "type": "command", "command": "node ~/.remote-control/hook.js" }
        ]
      }
    ]
  }
}
`;
    const next = installOwnHooks(legacy, 'settings.json', hookSpecs(1800), (spec) =>
      hookCommand(EXEC, '/data/remotectl/hook.cjs', spec.timeout),
    );
    const stop = (JSON.parse(next) as { hooks: Record<string, unknown[]> }).hooks['Stop'];
    expect(stop).toEqual([
      { hooks: [{ type: 'command', command: 'node ~/.claude/usage-monitor.js' }] },
      {
        hooks: [{ type: 'command', command: `"${EXEC}" "/data/remotectl/hook.cjs" 5`, timeout: 5 }],
      },
    ]);
  });
});
