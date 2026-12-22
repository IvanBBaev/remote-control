import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';
import { compareMain } from './compare.js';
import { TempEnv } from './test-env.js';

let t: TempEnv;
beforeEach(() => {
  t = new TempEnv();
});
afterEach(() => t.cleanup());

function compare(args = [t.cwd]) {
  const lines: string[] = [];
  const log = (text: string) => lines.push(text);
  return { code: compareMain(args, { stdout: log, stderr: log }), text: lines.join('') };
}

function record(change: (data: Record<string, unknown>) => void = () => {}) {
  const expected = JSON.parse(
    readFileSync(new URL('../fixtures/key-sets.json', import.meta.url), 'utf8'),
  ) as Record<string, string[][]>;
  let index = 0;
  for (const [event, variants] of Object.entries(expected)) {
    for (const keys of variants) {
      const data: Record<string, unknown> = Object.fromEntries(
        [...keys].reverse().map((key) => [key, 'private detail']),
      );
      data.hook_event_name = event;
      if (event === 'Stop') change(data);
      writeFileSync(join(t.cwd, `${String(index++)}.json`), JSON.stringify(data));
    }
  }
}

it('compares distinct event shapes without writing or trusting a local snapshot', () => {
  record((data) => {
    data._meta = {};
  });
  const first = readFileSync(join(t.cwd, '0.json'));
  writeFileSync(join(t.cwd, 'duplicate.json'), first);
  writeFileSync(join(t.cwd, 'key-sets.json'), '{}');
  const before = readdirSync(t.cwd);
  expect(compare().code).toBe(0);
  expect(readdirSync(t.cwd)).toEqual(before);
  expect(readFileSync(join(t.cwd, '0.json'))).toEqual(first);
});

it('flags an added key without exposing recorded content', () => {
  record((data) => {
    data['private field'] = 'private detail';
  });
  const result = compare();
  expect(result.code).toBe(1);
  expect(result.text).toContain('Stop: 1 missing, 1 unexpected');
  expect(result.text).not.toContain('private');
});

it('flags a removed key', () => {
  record((data) => {
    delete data.session_id;
  });
  expect(compare().code).toBe(1);
});

it('reports missing and unknown events without printing an untrusted name', () => {
  record((data) => {
    data.hook_event_name = 'private event';
  });
  const result = compare();
  expect(result.code).toBe(1);
  expect(result.text).toContain('Stop: 1 missing, 0 unexpected');
  expect(result.text).toContain('Unexpected hook events: 1');
  expect(result.text).not.toContain('private');
});

it('rejects invalid usage, empty directories, malformed input and missing event names', () => {
  expect(compare([]).code).toBe(2);
  expect(compare(['--help']).code).toBe(2);
  expect(compare().code).toBe(2);
  for (const value of [
    'private input',
    'null',
    '{}',
    '{"hook_event_name":1}',
    '{"hook_event_name":" "}',
  ]) {
    writeFileSync(join(t.cwd, 'private.json'), value);
    const result = compare();
    expect(result.code).toBe(2);
    expect(result.text).not.toContain('private');
  }
});

it('requires both PermissionRequest variants even when their union is unchanged', () => {
  record();
  for (const file of readdirSync(t.cwd)) {
    const path = join(t.cwd, file);
    const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    if (data.hook_event_name === 'PermissionRequest') {
      writeFileSync(path, JSON.stringify({ ...data, permission_suggestions: [] }));
    }
  }
  const result = compare();
  expect(result.code).toBe(1);
  expect(result.text).toContain('PermissionRequest: 1 missing, 0 unexpected');
});
