import { describe, expect, it } from 'vitest';

import {
  demandClass,
  demandReport,
  emptyDemand,
  formatDemand,
  parseDemand,
  recordDemand,
} from './demand-stats.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 30, 12);

describe('demandClass', () => {
  it('is what the tool touches', () => {
    const of = (tool_name?: unknown) => demandClass({ payload: { tool_name } });
    expect(of('Bash')).toBe('command');
    expect(of('run_shell_command')).toBe('command');
    expect(of('Write')).toBe('file');
    expect(of('mcp__github__create_issue')).toBe('mcp');
    expect(of('Unheard')).toBe('other');
    expect(of()).toBe('other');
  });
});

describe('recordDemand and demandReport', () => {
  it('sums the last 7 days by class, most prompts first', () => {
    let demand = recordDemand(emptyDemand(), 'file', 'prompts', NOW - 6 * DAY);
    demand = recordDemand(demand, 'command', 'prompts', NOW - DAY);
    demand = recordDemand(demand, 'command', 'prompts', NOW);
    demand = recordDemand(demand, 'command', 'approvals', NOW);
    expect(demandReport(demand, true, NOW)).toEqual({
      enabled: true,
      prompts_7d: 3,
      approvals_7d: 1,
      by_class: {
        command: { prompts: 2, approvals: 1 },
        file: { prompts: 1, approvals: 0 },
      },
    });
    expect(Object.keys(demandReport(demand, true, NOW).by_class)).toEqual(['command', 'file']);
  });

  it('leaves out days older than the window and drops them at the next count', () => {
    const old = recordDemand(emptyDemand(), 'file', 'prompts', NOW - 7 * DAY);
    expect(demandReport(old, true, NOW)).toMatchObject({ prompts_7d: 0, by_class: {} });
    expect(recordDemand(old, 'web', 'prompts', NOW).days).toEqual({
      '2026-12-30': { web: { prompts: 1, approvals: 0 } },
    });
  });
});

describe('parseDemand', () => {
  it('reads what recordDemand writes and refuses anything else', () => {
    const demand = recordDemand(emptyDemand(), 'mcp', 'approvals', NOW);
    expect(parseDemand(JSON.stringify(demand))).toEqual(demand);
    expect(parseDemand('{oops')).toBeUndefined();
    expect(parseDemand('{"version":2,"days":{}}')).toBeUndefined();
    expect(parseDemand('{"version":1,"days":{"today":{}}}')).toBeUndefined();
    expect(parseDemand('{"version":1,"days":{"2026-12-30":{"shell":{}}}}')).toBeUndefined();
  });
});

describe('formatDemand', () => {
  it('prints the total and one line per class', () => {
    let demand = recordDemand(emptyDemand(), 'command', 'prompts', NOW);
    demand = recordDemand(demand, 'command', 'approvals', NOW);
    demand = recordDemand(demand, 'file', 'prompts', NOW);
    expect(formatDemand(demandReport(demand, true, NOW))).toEqual([
      'last 7 days: 2 requests, 1 approved',
      '  command: 1 request, 1 approved',
      '  file: 1 request, 0 approved',
    ]);
  });
});
