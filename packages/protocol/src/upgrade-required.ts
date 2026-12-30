import { z } from 'zod';

import type { Hello } from './control-frames.js';
import { VERSION_TABLE } from './version.js';

const digits = /^[0-9]+$/;
const identifier = /^[0-9A-Za-z-]+$/;

function validNumber(part: string): boolean {
  return digits.test(part) && (part === '0' || !part.startsWith('0'));
}

/** SemVer precedence ignores build metadata. Keep numeric identifiers as strings to avoid rounding. */
function parts(version: string) {
  if (version.length > 64) return null;
  const [release, build, ...extra] = version.split('+');
  if (
    !release ||
    extra.length ||
    (build !== undefined && !build.split('.').every((part) => identifier.test(part)))
  )
    return null;
  const dash = release.indexOf('-');
  const core = (dash < 0 ? release : release.slice(0, dash)).split('.');
  if (core.length !== 3 || !core.every(validNumber)) return null;
  const pre = dash < 0 ? [] : release.slice(dash + 1).split('.');
  if (!pre.every((part) => identifier.test(part) && (!digits.test(part) || validNumber(part))))
    return null;
  return { core, pre };
}

function compare(left: string[], right: string[]): number {
  for (const [index, a] of left.entries()) {
    const b = right[index];
    if (b === undefined) return 1;
    if (a === b) continue;
    const numeric = digits.test(a);
    if (numeric !== digits.test(b)) return numeric ? -1 : 1;
    if (numeric && a.length !== b.length) return a.length - b.length;
    return a < b ? -1 : 1;
  }
  return left.length - right.length;
}

function meetsMinimum(version: string, minimum: string): boolean {
  const current = parts(version);
  const floor = parts(minimum);
  if (!current || !floor) return false;
  const difference = compare(current.core, floor.core);
  if (difference !== 0) return difference > 0;
  if (!current.pre.length) return true;
  return floor.pre.length > 0 && compare(current.pre, floor.pre) >= 0;
}

const releaseVersion = z
  .string()
  .refine((value) => parts(value) !== null, 'Expected a semantic version of at most 64 characters');
export const MinimumVersions = z.object({
  MIN_APP_VERSION: releaseVersion.optional(),
  MIN_AGENT_VERSION: releaseVersion.optional(),
});

// Hints select client-owned instructions. The relay cannot supply a command or URL.
export const UpgradeRequired = z.strictObject({
  v: z.literal(VERSION_TABLE.v),
  kind: z.literal('upgrade_required'),
  minimum: releaseVersion,
  hint: z.enum(['store', 'npx']),
});
export type UpgradeRequired = z.infer<typeof UpgradeRequired>;

/**
 * Reads the relay's refusal of a hello. It is not a member of `Frame`: it can only come
 * before `hello_ok`, so a client checks for it there and nowhere else.
 */
export function parseUpgradeRequired(text: string): UpgradeRequired | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return UpgradeRequired.safeParse(value).data ?? null;
}

/** A missing floor keeps older clients with non-SemVer development labels compatible. */
export function requiredUpgrade(
  client: Hello['client'],
  limits: z.infer<typeof MinimumVersions>,
): UpgradeRequired | null {
  const phone = client.kind === 'phone';
  const minimum = phone ? limits.MIN_APP_VERSION : limits.MIN_AGENT_VERSION;
  if (minimum === undefined || meetsMinimum(client.version, minimum)) return null;
  return UpgradeRequired.parse({
    v: VERSION_TABLE.v,
    kind: 'upgrade_required',
    minimum,
    hint: phone ? 'store' : 'npx',
  });
}
