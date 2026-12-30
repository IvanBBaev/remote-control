// Watches the public pages behind the v3 vendor criteria V-K1…V-K4 (V3-P01,
// docs/analysis/v3/reports/01-product.md §5).
//
//   pnpm watch:vendors [--json]
//
// `matched` means every page of the entry still has the wording our positioning relies on.
// Exit code 1 means at least one entry did not match, or its page could not be fetched: read
// the page before you act on it.
import { fileURLToPath } from 'node:url';

import { fetchPages, PAGES } from './market-watch.js';

export const VENDOR_PAGES = {
  ...PAGES,
  channels: 'https://code.claude.com/docs/en/channels.md',
  channelsReference: 'https://code.claude.com/docs/en/channels-reference.md',
} as const;

export type VendorPageId = keyof typeof VENDOR_PAGES;
export type VendorTexts = Readonly<Record<VendorPageId, string | undefined>>;

interface Check {
  readonly id: 'V-K1' | 'V-K2' | 'V-K3' | 'V-K4';
  readonly page: VendorPageId;
  /** Wording that must be on the page. */
  readonly present?: readonly RegExp[];
  /** Wording that must not be on the page. */
  readonly absent?: readonly RegExp[];
}

const AUDIT = [/\baudit\b/i];

const CHECKS: readonly Check[] = [
  { id: 'V-K1', page: 'remoteControl', present: [/API keys are not supported/i] },
  { id: 'V-K2', page: 'channels', present: [/research preview/i] },
  {
    id: 'V-K2',
    page: 'channelsReference',
    present: [/dangerously-load-development-channels/i, /affects? future calls/i],
  },
  { id: 'V-K3', page: 'codexRemote', present: [/can't set it up from the Codex CLI/i] },
  { id: 'V-K4', page: 'coucou', absent: AUDIT },
  { id: 'V-K4', page: 'happy', absent: AUDIT },
];

export interface VendorResult {
  readonly id: Check['id'];
  /** The first page that did not match, otherwise the first page of the entry. */
  readonly url: string;
  readonly matched: boolean;
}

function holds(check: Check, text: string | undefined): boolean {
  if (text === undefined) return false;
  return (
    (check.present ?? []).every((wording) => wording.test(text)) &&
    !(check.absent ?? []).some((wording) => wording.test(text))
  );
}

/** One result per V-K id. */
export function evaluateVendors(texts: VendorTexts): readonly VendorResult[] {
  return [...new Set(CHECKS.map((check) => check.id))].map((id) => {
    const checks = CHECKS.filter((check) => check.id === id);
    const failed = checks.find((check) => !holds(check, texts[check.page]));
    const page = (failed ?? checks[0])?.page ?? 'remoteControl';
    return { id, url: VENDOR_PAGES[page], matched: failed === undefined };
  });
}

export const exitCode = (results: readonly VendorResult[]): 0 | 1 =>
  results.every((result) => result.matched) ? 0 : 1;

export const formatVendors = (results: readonly VendorResult[], json: boolean): string =>
  results
    .map((r) =>
      json ? JSON.stringify(r) : `${r.id}: ${r.matched ? 'matched' : 'read the page'} ${r.url}`,
    )
    .join('\n');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const results = evaluateVendors(await fetchPages(VENDOR_PAGES));
  console.log(formatVendors(results, process.argv.includes('--json')));
  process.exitCode = exitCode(results);
}
