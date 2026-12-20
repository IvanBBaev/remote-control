import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

const guard = fileURLToPath(new URL('../scripts/check-migrations.mjs', import.meta.url));

function check(...migrations: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-migrations-'));
  try {
    migrations.forEach((sql, index) => writeFileSync(join(dir, `${index}.sql`), sql));
    return spawnSync(process.execPath, [guard, dir], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it('reports every unmarked contract migration by file and operation', () => {
  const result = check(
    'ALTER TABLE t DROP COLUMN x;',
    '-- contract:  \nALTER TABLE t rename column a to b;',
    "SELECT '-- contract: not a marker'; ALTER TABLE t ALTER COLUMN b SET /* pending */ NOT\nNULL;",
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('0.sql: DROP COLUMN');
  expect(result.stderr).toContain('1.sql: RENAME');
  expect(result.stderr).toContain('2.sql: SET NOT NULL');
});

it('allows additive changes and restricts a contract marker to its own file', () => {
  const marked = '-- contract: Old readers drained.\nALTER TABLE t DROP COLUMN a;';
  const additive = `-- RENAME later
    ALTER TABLE t ADD COLUMN "rename" text DEFAULT 'DROP COLUMN';
    ALTER TABLE t ALTER COLUMN b DROP NOT NULL;`;
  expect(check(marked, additive).status).toBe(0);
  expect(check(marked, 'ALTER TABLE t DROP COLUMN b;').status).toBe(1);
});
