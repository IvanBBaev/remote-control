import { afterEach, describe, expect, it } from 'vitest';

import { createCanaries } from '../canaries.js';
import { eventually } from '../eventually.js';
import { findLeaks, PrivacyLeakError } from '../privacy-gate.js';
import { scenario, type Scenario } from '../scenario.js';
import { JOURNEY, nextRequest, permissionRequest } from './fixtures.js';

/** The relay's "phone did not ack the `cls: request`" window (03 §5.12), on the fake clock. */
const UNACKED_PUSH_MS = 3_000;

describe('privacy gate meta-test — a planted leak fails the run (M0-22)', () => {
  let running: Scenario | undefined;
  afterEach(async () => {
    await running?.close();
    running = undefined;
  });

  it('reports encoded markers in logs and HTTP bodies once per line', () => {
    const canary = 'CANARY-"\n😀?';
    const bytes = Buffer.from(canary);
    const lines = [
      bytes.toString('base64'),
      bytes.toString('hex'),
      bytes.toString('base64url'),
      JSON.stringify(canary),
      canary + bytes.toString('hex'),
    ];
    for (const name of ['relay-log', 'relay-http', 'relay-ws-out']) {
      expect(findLeaks([{ name, lines }], [canary])).toEqual(
        lines.map((_, line) => ({ canary, source: name, line })),
      );
    }
  });

  it('catches a canary the relay legitimately stores and pushes', JOURNEY, async () => {
    const canaries = createCanaries('CANARY');
    // The enrol name is metadata the relay keeps and puts in the push (`dev`): planting a
    // canary there exercises the database row, token rotation response and push.
    const planted = canaries.mint('PLANTED');
    running = await scenario({ enrolName: planted, canaries });
    const { phone, agent, relay, clock } = running;

    const hook = agent.fire(permissionRequest(canaries));
    await nextRequest(phone);
    clock.advance(UNACKED_PUSH_MS);
    await eventually(() => relay.push.received.length > 0, 'no push');

    const sources = await running.leakSources();
    // The device id is visible metadata in both enrolment and routed envelopes.
    const visible = findLeaks(sources, [running.agentDeviceId]).map((leak) => leak.source);
    expect(visible).toContain('relay-http');
    expect(visible).toContain('relay-ws-out');
    const error = await running.assertNoLeaks().then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(PrivacyLeakError);
    const leaks = (error as PrivacyLeakError).leaks;
    expect(new Set(leaks.map((leak) => leak.canary))).toEqual(new Set([planted]));
    expect(new Set(leaks.map((leak) => leak.source))).toEqual(
      new Set(['pglite', 'relay-http', 'push']),
    );

    // Only the rotation response may echo the name over HTTP. Never print the bearer.
    const echoes = sources
      .filter((source) => source.name === 'relay-http')
      .flatMap((source) => source.lines.filter((line) => line.includes(planted)));
    expect(echoes.length).toBe(1);
    const rotation = JSON.parse(echoes[0]!) as Record<string, unknown>;
    expect(Object.keys(rotation).sort()).toEqual(['name', 'token', 'userId']);
    expect(rotation['name']).toBe(planted);

    // Let the hold end so `close` does not race an open hook call.
    await phone.decide('deny', (await nextRequest(phone)).request);
    await hook;
  });
});
