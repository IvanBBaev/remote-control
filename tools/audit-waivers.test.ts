import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

function checkWaivers(ids: string[], workspace: string, today: string): void {
  for (const id of ids) {
    const declarations = workspace
      .split(/\r?\n/)
      .filter((line) => line.trim().startsWith(`- ${id} `));
    const expires = declarations[0]?.match(/ # expires (\d{4}-\d{2}-\d{2})\s*$/)?.[1];
    if (declarations.length !== 1 || !expires) throw new Error(`${id} needs one expiry date`);
    const date = new Date(expires);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== expires) {
      throw new Error(`${id} has an invalid expiry date`);
    }
    if (today > expires)
      throw new Error(`${id} expired on ${expires}. Recheck and remove the waiver.`);
  }
}

it('requires a current UTC expiry for every advisory ignored by pnpm', () => {
  const root = new URL('../', import.meta.url);
  // Use pnpm's effective list so alternate YAML syntax cannot silently bypass the test.
  const raw = execSync('pnpm config get auditConfig --json', {
    cwd: root,
    encoding: 'utf8',
  }).trim();
  const config =
    raw && raw !== 'undefined' ? (JSON.parse(raw) as { ignoreGhsas?: string[] }) : null;
  const workspace = readFileSync(new URL('pnpm-workspace.yaml', root), 'utf8');
  checkWaivers(config?.ignoreGhsas ?? [], workspace, new Date().toISOString().slice(0, 10));
});

it('allows the last day and rejects stale, missing, ambiguous or invalid dates', () => {
  const ids = ['GHSA-test-test-test'];
  const line = '- GHSA-test-test-test # expires 2028-02-29';
  checkWaivers(ids, line, '2028-02-29');
  expect(() => checkWaivers(ids, line, '2028-03-01')).toThrow('expired');
  expect(() => checkWaivers(ids, '- GHSA-test-test-test', '2028-02-29')).toThrow('needs one');
  expect(() => checkWaivers(ids, line + '\n' + line, '2028-02-29')).toThrow('needs one');
  expect(() => checkWaivers(ids, line.replace('2028', '2027'), '2027-01-01')).toThrow('invalid');
  checkWaivers([], line, '2030-01-01');
});
