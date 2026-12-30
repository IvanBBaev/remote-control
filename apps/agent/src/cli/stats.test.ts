import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEMAND_FILE } from '../adapters/file-demand-store.js';
import { createContainer, type Container } from '../container.js';
import type { PendingRequest } from '../core/pending-request.js';
import { openDemand } from './agent-files.js';
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE, runCli } from './main.js';

const NOW = Date.UTC(2026, 11, 30, 12);

const request: PendingRequest = {
  id: 'r1',
  sessionId: 's1',
  kind: 'permission',
  fingerprint: 'f1',
  payload: { tool_name: 'Bash', tool_input: { command: 'npm test' }, cwd: '/work/secret-name' },
  createdAt: NOW,
  deadline: NOW,
};

describe('remotectl stats', () => {
  let base: string;
  let c: Container;
  let stdout: string;
  let stderr: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'remotectl-demand-'));
    stdout = '';
    stderr = '';
    c = createContainer({
      platform: 'linux',
      env: {},
      homedir: join(base, 'home'),
      tmpdir: join(base, 'tmp'),
      output: { stdout: (text) => (stdout += text), stderr: (text) => (stderr += text) },
      clock: { now: () => NOW },
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(base, { recursive: true, force: true });
  });

  const run = (...args: string[]) =>
    runCli(['stats', ...args], c, { signal: new AbortController().signal });

  async function config(value: unknown): Promise<void> {
    await mkdir(c.paths.config, { recursive: true });
    await writeFile(join(c.paths.config, 'config.json'), JSON.stringify(value));
  }

  async function count(): Promise<void> {
    const demand = openDemand(c);
    await Promise.all([
      demand.record(request, 'prompts'),
      demand.record(request, 'prompts'),
      demand.record(request, 'approvals'),
    ]);
  }

  it('prints the 7-day counts as JSON without any network call', async () => {
    await config({ stats: { demand: true } });
    await count();
    // Every TCP or TLS client in Node, `fetch` and `ws` included, connects through here.
    const connect = vi.spyOn(Socket.prototype, 'connect');
    const fetched = vi.spyOn(globalThis, 'fetch');
    expect(await run('--json')).toBe(EXIT_OK);
    expect(JSON.parse(stdout)).toEqual({
      enabled: true,
      prompts_7d: 2,
      approvals_7d: 1,
      by_class: { command: { prompts: 2, approvals: 1 } },
    });
    expect(connect).not.toHaveBeenCalled();
    expect(fetched).not.toHaveBeenCalled();
  });

  it('keeps no command and no folder name in the file', async () => {
    await count();
    const path = join(c.paths.data, DEMAND_FILE);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      version: 1,
      days: { '2026-12-30': { command: { prompts: 2, approvals: 1 } } },
    });
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it('prints the counts as text', async () => {
    await config({ stats: { demand: true } });
    await count();
    expect(await run()).toBe(EXIT_OK);
    expect(stdout).toBe('last 7 days: 2 requests, 1 approved\n  command: 2 requests, 1 approved\n');
  });

  it('says how to opt in, and still shows what an earlier opt-in counted', async () => {
    expect(await run()).toBe(EXIT_OK);
    expect(stdout).toContain('Not counting. Set "stats": { "demand": true } in ');
    expect(stdout).not.toContain('last 7 days');
    await count();
    expect(await run()).toBe(EXIT_OK);
    expect(stdout).toContain('last 7 days: 2 requests, 1 approved');
    stdout = '';
    expect(await run('--json')).toBe(EXIT_OK);
    expect(JSON.parse(stdout)).toMatchObject({ enabled: false, prompts_7d: 2 });
  });

  it('refuses an invalid config and unknown options', async () => {
    expect(await run('--csv')).toBe(EXIT_USAGE);
    await config({ stats: { demand: 'yes' } });
    expect(await run()).toBe(EXIT_ERROR);
    expect(stderr).toContain('invalid config file');
  });
});
