import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('documents every relay configuration key as an assignment in .env.example', () => {
  const config = readFileSync(new URL('./config.ts', import.meta.url), 'utf8');
  const example = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
  const keys = new Set(config.match(/\bRC_[A-Z0-9_]+\b/g));
  const documented = new Set(
    [...example.matchAll(/^\s*(RC_[A-Z0-9_]+)=/gm)].map((match) => match[1]),
  );

  expect(keys.has('RC_SPIKE')).toBe(true);
  expect([...keys].filter((key) => !documented.has(key))).toEqual([]);
});
