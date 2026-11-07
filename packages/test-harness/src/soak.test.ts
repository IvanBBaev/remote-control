import { describe, expect, it } from 'vitest';

import { createSleepMeter, runSoak, SLEEP_GAP_MS } from './soak.js';

describe('soak (M1-15)', () => {
  it(
    'allows every request through phone and agent drops, with no duplicate decision or leak',
    { timeout: 60_000 },
    async () => {
      const rounds: number[] = [];
      const report = await runSoak({
        rounds: 7,
        intervalMs: 5_000,
        tickMs: 5,
        phoneDropEvery: 2,
        agentDropEvery: 3,
        sampleEvery: 1,
        warmupRounds: 2,
        onRound: (round) => rounds.push(round),
      });

      expect(report.failures).toEqual([]);
      expect(report).toMatchObject({
        rounds: 7,
        allowed: 7,
        sleptMs: 0,
        duplicateDecisions: 0,
        phoneReconnects: 3,
        agentDrops: 2,
        agentReconnects: 2,
        leaks: [],
      });
      expect(rounds).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(report.samples.map((sample) => sample.round)).toEqual([1, 2, 3, 4, 5, 6, 7]);
      // Medians of the first and the last three samples from the end of warm-up (round 2).
      const rss = report.samples.slice(1).map((sample) => sample.rssBytes);
      const median = (values: number[]) => values.sort((a, b) => a - b)[1]!;
      expect(report.baselineRssBytes).toBe(median(rss.slice(0, 3)));
      expect(report.rssGrowthBytes).toBe(median(rss.slice(-3)) - median(rss.slice(0, 3)));
      expect(report.latencyMs.p99).toBeGreaterThan(0);
    },
  );

  it(
    'reports no growth while the two RSS medians would share samples',
    { timeout: 60_000 },
    async () => {
      const report = await runSoak({
        rounds: 3,
        intervalMs: 1_000,
        tickMs: 1,
        phoneDropEvery: 0,
        agentDropEvery: 0,
        sampleEvery: 1,
        warmupRounds: 1,
      });

      expect(report.samples).toHaveLength(3);
      expect(report.baselineRssBytes).not.toBeNull();
      expect(report.rssGrowthBytes).toBeNull();
    },
  );

  it('counts only the gaps a sleep leaves between ticks', () => {
    let now = 1_000;
    const meter = createSleepMeter(() => now);
    const after = (ms: number) => {
      now += ms;
      meter.tick();
    };

    after(1_000);
    after(SLEEP_GAP_MS - 1);
    expect(meter.sleptMs()).toBe(0);
    after(3_600_000);
    after(1_000);
    after(SLEEP_GAP_MS);
    expect(meter.sleptMs()).toBe(3_600_000 + SLEEP_GAP_MS);
  });

  it(
    'stops at the first round that took longer than its wall-time limit (the machine slept)',
    { timeout: 60_000 },
    async () => {
      // Real-time ticks: a 2 s interval against a 1 s limit overruns in round 1.
      const report = await runSoak({
        rounds: 3,
        intervalMs: 2_000,
        tickMs: 1_000,
        maxRoundWallMs: 1_000,
      });

      expect(report.rounds).toBe(1);
      expect(report.allowed).toBe(1);
      expect(report.failures).toEqual([
        expect.stringMatching(/^round 1: \d+ s of wall time \(limit 1 s\): the machine slept$/),
      ]);
    },
  );
});
