import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

const map = new URL('../docs/testing/invariants.md', import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const document = readFileSync(map, 'utf8');

function checkMap(markdown: string): void {
  const rows = markdown.split('\n').filter((line) => /^\|\s*[IJ]\d+\s*\|/.test(line));
  const ids = ['I1', 'I2', 'I3', 'I4', ...Array.from({ length: 12 }, (_, i) => 'J' + (i + 1))];
  expect(rows.map((row) => row.split('|')[1]?.trim())).toEqual(ids);
  for (const row of rows) {
    const id = row.split('|')[1]!.trim();
    const links = [...row.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1]!);
    expect(links.length, id).toBeGreaterThan(0);
    for (const link of links) {
      expect(link, id).toMatch(/^\.\.\/\.\.\/(apps|packages)\/[\w./-]+\.test\.tsx?$/);
      const path = fileURLToPath(new URL(link, map));
      expect(
        path.startsWith(root) && existsSync(path) && statSync(path).isFile(),
        id + ' ' + link,
      ).toBe(true);
      if (id.startsWith('J')) expect(link).toContain('/journeys/' + id.toLowerCase() + '-');
    }
  }
}

it('links every invariant and journey to existing tests', () => {
  checkMap(document);
});

it('rejects a stale test link', () => {
  const stale = document.replace(/\.test\.tsx?\)/, '-removed-file.test.ts)');
  expect(() => checkMap(stale)).toThrow(/removed-file/);
});
