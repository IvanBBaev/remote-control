import { toolInfo, type ToolKind } from '@remote-control/protocol';
import { z } from 'zod';

import type { PendingRequest } from './pending-request.js';

/**
 * The opt-in demand counter (V3-P02): how many requests were held for a phone and how many
 * a phone allowed, per day and class of tool. It shows whether standing rules or an
 * exceptions-only mode would save the owner anything. Counts only, no tool input, command
 * or folder name; kept on this computer and never sent anywhere.
 */

/** Days the report covers, today included; older days are dropped at the next count. */
export const DEMAND_DAYS = 7;

const DAY_MS = 86_400_000;

const TOOL_KINDS = [
  'command',
  'file',
  'search',
  'web',
  'agent',
  'plan',
  'question',
  'mcp',
  'other',
] as const satisfies readonly ToolKind[];

const Count = z.int().nonnegative();
const DemandCounts = z.strictObject({ prompts: Count, approvals: Count });
export type DemandCounts = z.infer<typeof DemandCounts>;
export type DemandField = keyof DemandCounts;

/** `demand.json` (0600, data dir): counters per UTC day and tool class. */
export const DemandFile = z.strictObject({
  version: z.literal(1),
  days: z.record(z.iso.date(), z.partialRecord(z.enum(TOOL_KINDS), DemandCounts)),
});
export type DemandFile = z.infer<typeof DemandFile>;

export function emptyDemand(): DemandFile {
  return { version: 1, days: {} };
}

/** The file's counters; `undefined` when the text is not a valid demand file. */
export function parseDemand(text: string): DemandFile | undefined {
  try {
    return DemandFile.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

/** The class a held request counts under: what its tool touches. */
export function demandClass(request: Pick<PendingRequest, 'payload'>): ToolKind {
  const tool = request.payload['tool_name'];
  return toolInfo(typeof tool === 'string' ? tool : '').kind;
}

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The days of the window that ends today, as a filter over `demand.days`. */
function recentDays(demand: DemandFile, now: number) {
  const first = utcDay(now - (DEMAND_DAYS - 1) * DAY_MS);
  const today = utcDay(now);
  return Object.entries(demand.days).filter(([day]) => day >= first && day <= today);
}

/** `demand` with one more `field` under `toolClass` today, without the days gone stale. */
export function recordDemand(
  demand: DemandFile,
  toolClass: ToolKind,
  field: DemandField,
  now: number,
): DemandFile {
  const days = Object.fromEntries(recentDays(demand, now));
  const today = days[utcDay(now)] ?? {};
  const counts = { ...(today[toolClass] ?? { prompts: 0, approvals: 0 }) };
  counts[field] += 1;
  return { ...demand, days: { ...days, [utcDay(now)]: { ...today, [toolClass]: counts } } };
}

/** What `remotectl stats --json` prints. */
export interface DemandReport {
  /** Whether the agent counts; when `false` the counts are what an earlier opt-in left. */
  readonly enabled: boolean;
  readonly prompts_7d: number;
  readonly approvals_7d: number;
  /** Only classes that were counted, most prompts first. */
  readonly by_class: Readonly<Partial<Record<ToolKind, DemandCounts>>>;
}

export function demandReport(demand: DemandFile, enabled: boolean, now: number): DemandReport {
  const totals = new Map<ToolKind, DemandCounts>();
  const all = { prompts: 0, approvals: 0 };
  for (const [, day] of recentDays(demand, now)) {
    for (const kind of TOOL_KINDS) {
      const counts = day[kind];
      if (counts === undefined) continue;
      const total = totals.get(kind) ?? { prompts: 0, approvals: 0 };
      for (const sum of [total, all]) {
        sum.prompts += counts.prompts;
        sum.approvals += counts.approvals;
      }
      totals.set(kind, total);
    }
  }
  return {
    enabled,
    prompts_7d: all.prompts,
    approvals_7d: all.approvals,
    by_class: Object.fromEntries([...totals].sort(([, a], [, b]) => b.prompts - a.prompts)),
  };
}

/** `remotectl stats` lines. */
export function formatDemand(report: DemandReport): string[] {
  const line = ({ prompts, approvals }: DemandCounts): string =>
    `${String(prompts)} ${prompts === 1 ? 'request' : 'requests'}, ${String(approvals)} approved`;
  return [
    `last ${String(DEMAND_DAYS)} days: ${line({ prompts: report.prompts_7d, approvals: report.approvals_7d })}`,
    ...Object.entries(report.by_class).map(([kind, counts]) => `  ${kind}: ${line(counts)}`),
  ];
}
