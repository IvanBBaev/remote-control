// Checks the public pages behind the kill criteria K1–K3 (V2-P01,
// docs/analysis/v2/reports/01-product.md §5.3) and appends dated rows to
// docs/verification/market-watch.md.
//
//   pnpm tsx tools/market-watch [--dry-run]
//
// It matches wording, not meaning: `review` asks a person to read the page, `unknown` means
// the page could not be fetched or no longer has the wording the check relies on.
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PAGES = {
  remoteControl: 'https://code.claude.com/docs/en/remote-control.md',
  codexRemote: 'https://learn.chatgpt.com/docs/remote-connections',
  coucou: 'https://raw.githubusercontent.com/Louis-CFM/coucou/HEAD/README.md',
  happy: 'https://raw.githubusercontent.com/slopus/happy/HEAD/README.md',
} as const;

export type PageId = keyof typeof PAGES;
export type PageTexts = Readonly<Record<PageId, string | undefined>>;
export type Status = 'holds' | 'review' | 'unknown';

export interface Verdict {
  readonly id: 'K1' | 'K2' | 'K3';
  readonly status: Status;
  readonly note: string;
}

/** Page source to one line of plain text: no tags or scripts, straight apostrophes. */
export function normalise(source: string): string {
  return source
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:#39|#x27|rsquo|apos);|[‘’]/gi, "'")
    .replace(/[*`_]/g, '')
    .replace(/\s+/g, ' ');
}

const ALWAYS = /\balways[- ](?:allow|approve)\b/i;
const NO_API_KEYS = /API keys are not supported/i;
const CODEX_APP_ONLY = /can't set it up from the Codex CLI/i;
const SIGNED = /\bsigned (?:decision|approval|verdict)s?\b/i;
const AUDIT = /\baudit (?:log|trail|export)\b/i;

const unknown = (id: Verdict['id'], note: string): Verdict => ({ id, status: 'unknown', note });

function k1(page: string | undefined): Verdict {
  if (page === undefined) return unknown('K1', 'Remote Control page not available');
  const keys = !NO_API_KEYS.test(page);
  const always = ALWAYS.test(page);
  const note = `API keys ${keys ? 'no longer ruled out' : 'not supported'}; "Always allow" ${always ? 'mentioned' : 'not mentioned'}`;
  return { id: 'K1', status: keys && always ? 'review' : 'holds', note };
}

function k2(page: string | undefined): Verdict {
  if (page === undefined) return unknown('K2', 'Codex remote page not available');
  return CODEX_APP_ONLY.test(page)
    ? { id: 'K2', status: 'holds', note: 'setup from the Codex CLI is ruled out' }
    : { id: 'K2', status: 'review', note: 'the page no longer rules out setup from the Codex CLI' };
}

function k3(pages: PageTexts): Verdict {
  const found: string[] = [];
  const missing: string[] = [];
  for (const [name, page] of [
    ['Coucou', pages.coucou],
    ['Happy', pages.happy],
  ] as const) {
    if (page === undefined) missing.push(name);
    else if (SIGNED.test(page) && AUDIT.test(page)) found.push(name);
  }
  if (found.length > 0)
    return {
      id: 'K3',
      status: 'review',
      note: `signed decisions and an audit log mentioned by ${found.join(', ')}`,
    };
  if (missing.length > 0) return unknown('K3', `README not available: ${missing.join(', ')}`);
  return { id: 'K3', status: 'holds', note: 'no signed decisions with an audit log mentioned' };
}

/** `pages` holds normalised text; undefined for a page that could not be fetched. */
export function evaluate(pages: PageTexts): readonly Verdict[] {
  return [k1(pages.remoteControl), k2(pages.codexRemote), k3(pages)];
}

export const verdictLine = (v: Verdict): string => `${v.id}: ${v.status} (${v.note})`;

export const markdownRow = (date: string, v: Verdict): string =>
  `| ${date} | ${v.id} | ${v.status} | ${v.note} |`;

/** Fetches one page as normalised text; undefined on any network or HTTP error. */
export async function fetchPage(
  url: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | undefined> {
  try {
    const response = await fetchFn(url, { signal: AbortSignal.timeout(30_000) });
    return response.ok ? normalise(await response.text()) : undefined;
  } catch {
    return undefined;
  }
}

export async function fetchPages<K extends string>(
  urls: Readonly<Record<K, string>>,
  fetchFn: typeof fetch = fetch,
): Promise<Record<K, string | undefined>> {
  const ids = Object.keys(urls) as K[];
  const texts = await Promise.all(ids.map((id) => fetchPage(urls[id], fetchFn)));
  return Object.fromEntries(ids.map((id, i) => [id, texts[i]])) as Record<K, string | undefined>;
}

async function main(args: readonly string[]): Promise<void> {
  const verdicts = evaluate(await fetchPages(PAGES));
  for (const verdict of verdicts) console.log(verdictLine(verdict));
  if (args.includes('--dry-run')) return;
  const date = new Date().toISOString().slice(0, 10);
  const file = fileURLToPath(new URL('../docs/verification/market-watch.md', import.meta.url));
  appendFileSync(file, verdicts.map((v) => `${markdownRow(date, v)}\n`).join(''));
}

if (process.argv[1]?.replace(/\.ts$/, '') === fileURLToPath(import.meta.url).replace(/\.ts$/, ''))
  await main(process.argv.slice(2));
