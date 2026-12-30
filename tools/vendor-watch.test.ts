import { readFile } from 'node:fs/promises';

import { beforeAll, describe, expect, it } from 'vitest';

import { normalise } from './market-watch.js';
import {
  evaluateVendors,
  exitCode,
  formatVendors,
  VENDOR_PAGES,
  type VendorPageId,
  type VendorTexts,
} from './vendor-watch.js';

const FIXTURES: Readonly<Record<VendorPageId, string>> = {
  remoteControl: 'remote-control.md',
  codexRemote: 'codex-remote.html',
  coucou: 'coucou.md',
  happy: 'happy.md',
  channels: 'channels.md',
  channelsReference: 'channels-reference.md',
};

let saved: VendorTexts;

beforeAll(async () => {
  const entries = await Promise.all(
    Object.entries(FIXTURES).map(async ([id, name]) => {
      const url = new URL(`./market-watch-fixtures/${name}`, import.meta.url);
      return [id, normalise(await readFile(url, 'utf8'))] as const;
    }),
  );
  saved = Object.fromEntries(entries) as unknown as VendorTexts;
});

const unmatched = (texts: VendorTexts): string[] =>
  evaluateVendors(texts)
    .filter((result) => !result.matched)
    .map((result) => `${result.id} ${result.url}`);

describe('vendor-watch (V3-P01)', () => {
  it('matches every entry on the saved pages and exits 0', () => {
    const results = evaluateVendors(saved);
    expect(results.map((r) => r.id)).toEqual(['V-K1', 'V-K2', 'V-K3', 'V-K4']);
    expect(results.every((r) => r.matched)).toBe(true);
    expect(exitCode(results)).toBe(0);
  });

  it.each<[string, VendorPageId, string, string]>([
    ['V-K1', 'remoteControl', 'are not supported', 'are supported'],
    ['V-K2', 'channels', 'research preview', 'stable feature'],
    ['V-K2', 'channelsReference', 'dangerously-load-development-channels', 'channels'],
    ['V-K2', 'channelsReference', 'affects future calls', 'is limited to one call'],
    ['V-K3', 'codexRemote', "can't set it up", 'can set it up'],
    ['V-K4', 'coucou', 'Coucou', 'Coucou keeps an audit log.'],
    ['V-K4', 'happy', 'Happy', 'Happy keeps an audit log.'],
  ])('flips %s when the %s page changes "%s"', (id, page, from, to) => {
    const texts = { ...saved, [page]: saved[page]?.replaceAll(from, to) };
    expect(unmatched(texts)).toEqual([`${id} ${VENDOR_PAGES[page]}`]);
    expect(exitCode(evaluateVendors(texts))).toBe(1);
  });

  it('does not match a page that could not be fetched', () => {
    expect(unmatched({ ...saved, happy: undefined })).toEqual([`V-K4 ${VENDOR_PAGES.happy}`]);
  });

  it('prints one JSON object per id, or plain lines', () => {
    const results = evaluateVendors(saved);
    const lines = formatVendors(results, true).split('\n');
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual(results);
    expect(formatVendors(results, false).split('\n')[0]).toBe(
      `V-K1: matched ${VENDOR_PAGES.remoteControl}`,
    );
  });
});
