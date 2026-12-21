import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

const guard = fileURLToPath(new URL('./check-cycles.mjs', import.meta.url));

function check(edge: string, ...args: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), 'workspace-cycles-'));
  try {
    const src = join(cwd, 'apps', 'example', 'src');
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, 'a.ts'), "export * from './b.js';");
    writeFileSync(join(src, 'b.tsx'), edge);
    return spawnSync(process.execPath, [guard, ...args], { cwd, encoding: 'utf8' });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

it('detects a runtime cycle', () => {
  const result = check("import './a.js';");
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/a\.ts -> .*b\.tsx -> .*a\.ts/);
});

it('includes type-only edges only on request', () => {
  const edge = "import type * as A from './a.js';";
  const result = check(edge);
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe('0 runtime cycles');
  expect(check(edge, '--types').status).toBe(1);
});

it('ignores lazy imports and comments', () => {
  expect(check("void import('./a.js'); // import './a.js'").status).toBe(0);
});
