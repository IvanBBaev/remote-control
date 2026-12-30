import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import {
  evaluate,
  fetchPages,
  markdownRow,
  normalise,
  type PageTexts,
  verdictLine,
} from './market-watch.js';

const fixture = async (name: string): Promise<string> =>
  normalise(await readFile(new URL(`./market-watch-fixtures/${name}`, import.meta.url), 'utf8'));

const saved = async (): Promise<PageTexts> => ({
  remoteControl: await fixture('remote-control.md'),
  codexRemote: await fixture('codex-remote.html'),
  coucou: await fixture('coucou.md'),
  happy: await fixture('happy.md'),
});

const statuses = (pages: PageTexts): string[] => evaluate(pages).map((v) => `${v.id} ${v.status}`);

describe('market-watch (V2-P01)', () => {
  it('holds every criterion on the saved pages', async () => {
    expect(statuses(await saved())).toEqual(['K1 holds', 'K2 holds', 'K3 holds']);
  });

  it('flips K1 only when API keys and "Always allow" are both there', async () => {
    const pages = await saved();
    const always = `${pages.remoteControl ?? ''} Tap Always allow on your phone.`;
    expect(statuses({ ...pages, remoteControl: always })[0]).toBe('K1 holds');
    const both = always.replace('API keys are not supported', 'API keys are supported');
    expect(statuses({ ...pages, remoteControl: both })).toEqual([
      'K1 review',
      'K2 holds',
      'K3 holds',
    ]);
  });

  it('flips K2 when the Codex page drops the CLI restriction', async () => {
    const pages = await saved();
    const codexRemote = pages.codexRemote?.replace("can't set it up", 'can also set it up');
    expect(statuses({ ...pages, codexRemote })).toEqual(['K1 holds', 'K2 review', 'K3 holds']);
  });

  it.each(['coucou', 'happy'] as const)('flips K3 when %s ships signed decisions', async (id) => {
    const pages = await saved();
    const text = `${pages[id] ?? ''} Signed decisions with an exportable audit log.`;
    expect(statuses({ ...pages, [id]: text })).toEqual(['K1 holds', 'K2 holds', 'K3 review']);
  });

  it('reports unknown, not holds, for pages that could not be fetched', async () => {
    const failing = (() => Promise.reject(new Error('offline'))) as typeof fetch;
    const notFound = (() => Promise.resolve(new Response('', { status: 404 }))) as typeof fetch;
    const urls = { remoteControl: 'u', codexRemote: 'u', coucou: 'u', happy: 'u' };
    for (const fetchFn of [failing, notFound])
      expect(statuses(await fetchPages(urls, fetchFn))).toEqual([
        'K1 unknown',
        'K2 unknown',
        'K3 unknown',
      ]);
  });

  it('formats the verdict line and the table row', () => {
    const verdict = { id: 'K2', status: 'holds', note: 'n' } as const;
    expect(verdictLine(verdict)).toBe('K2: holds (n)');
    expect(markdownRow('2026-12-30', verdict)).toBe('| 2026-12-30 | K2 | holds | n |');
  });
});
