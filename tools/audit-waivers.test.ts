import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

// RV-OPS-06 (06 F7): an audit waiver in `pnpm-workspace.yaml` must not outlive its
// reason. Each GHSA under `auditConfig.ignoreGhsas` carries `# expires YYYY-MM-DD`; past
// that date this test fails until the entry is removed or its date extended.

interface Waiver {
  readonly ghsa: string;
  /** `YYYY-MM-DD`, or null when the entry has no expiry comment. */
  readonly expires: string | null;
}

const ENTRY = /^\s+-\s+['"]?(GHSA-[\w-]+)['"]?\s*(?:#\s*expires\s+(\d{4}-\d{2}-\d{2})\b.*)?$/;

/** The `auditConfig.ignoreGhsas` entries of a pnpm workspace file, with their expiry. */
function parseWaivers(yaml: string): Waiver[] {
  const lines = yaml.split('\n');
  const waivers: Waiver[] = [];
  let section: 'none' | 'audit' | 'list' = 'none';
  for (const line of lines) {
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      section = line.startsWith('auditConfig:') ? 'audit' : 'none';
      continue;
    }
    if (section === 'none') continue;
    if (/^\s+ignoreGhsas:\s*$/.test(line)) {
      section = 'list';
      continue;
    }
    if (section !== 'list') continue;
    const match = ENTRY.exec(line);
    if (match) waivers.push({ ghsa: match[1]!, expires: match[2] ?? null });
    else if (!line.trimStart().startsWith('-')) section = 'audit';
    else throw new Error(`audit waiver not understood: ${line.trim()}`);
  }
  return waivers;
}

/** Problems with the waivers on `today` (`YYYY-MM-DD`): a missing or a passed date. */
function waiverProblems(waivers: readonly Waiver[], today: string): string[] {
  return waivers.flatMap((waiver) => {
    if (waiver.expires === null) return [`${waiver.ghsa}: no "# expires YYYY-MM-DD" comment`];
    if (Number.isNaN(Date.parse(waiver.expires))) {
      return [`${waiver.ghsa}: expiry ${waiver.expires} is not a date`];
    }
    if (today > waiver.expires) {
      return [
        `${waiver.ghsa}: waiver expired on ${waiver.expires}; remove it or extend the date after re-checking the advisory`,
      ];
    }
    return [];
  });
}

const WORKSPACE = readFileSync(new URL('../pnpm-workspace.yaml', import.meta.url), 'utf8');

describe('audit waivers in pnpm-workspace.yaml', () => {
  it('lists at least the known waiver, each with an expiry that has not passed', () => {
    const waivers = parseWaivers(WORKSPACE);
    expect(waivers.map((waiver) => waiver.ghsa)).toContain('GHSA-mrhx-c7xc-m3w5');
    expect(waiverProblems(waivers, new Date().toISOString().slice(0, 10))).toEqual([]);
  });
});

describe('waiver checks', () => {
  const yaml = [
    'packages:',
    '  - apps/*',
    '# a comment',
    'auditConfig:',
    '  ignoreGhsas:',
    '    # why the first one is waived',
    '    - GHSA-aaaa-bbbb-cccc # expires 2026-11-03',
    "    - 'GHSA-dddd-eeee-ffff'",
    '  ignoreCves:',
    '    - CVE-2026-0001',
    'overrides:',
    "  'x@<1': 1.0.0",
  ].join('\n');

  it('reads the GHSA entries and their dates, and nothing outside the list', () => {
    expect(parseWaivers(yaml)).toEqual([
      { ghsa: 'GHSA-aaaa-bbbb-cccc', expires: '2026-11-03' },
      { ghsa: 'GHSA-dddd-eeee-ffff', expires: null },
    ]);
  });

  it('fails a waiver the day after its date and one without a date', () => {
    const waivers = parseWaivers(yaml);
    expect(waiverProblems(waivers, '2026-11-03')).toEqual([
      'GHSA-dddd-eeee-ffff: no "# expires YYYY-MM-DD" comment',
    ]);
    expect(waiverProblems(waivers, '2026-11-04')).toEqual([
      'GHSA-aaaa-bbbb-cccc: waiver expired on 2026-11-03; remove it or extend the date after re-checking the advisory',
      'GHSA-dddd-eeee-ffff: no "# expires YYYY-MM-DD" comment',
    ]);
  });

  it('rejects a date that does not parse and an entry it cannot read', () => {
    expect(waiverProblems([{ ghsa: 'GHSA-x', expires: '2026-13-45' }], '2026-01-01')).toEqual([
      'GHSA-x: expiry 2026-13-45 is not a date',
    ]);
    expect(() => parseWaivers('auditConfig:\n  ignoreGhsas:\n    - not-a-ghsa\n')).toThrow(
      /not understood/,
    );
  });
});
