import { describe, expect, it } from 'vitest';

import { createFakeTime } from '../testing/fake-time.js';
import { AccountQuotas, DEFAULT_ACCOUNT_QUOTAS } from './account-quotas.js';

const make = (limits: Partial<typeof DEFAULT_ACCOUNT_QUOTAS> = {}) => {
  const time = createFakeTime();
  return { time, quotas: new AccountQuotas(time.clock, { ...DEFAULT_ACCOUNT_QUOTAS, ...limits }) };
};

describe('AccountQuotas', () => {
  it('charges bytes per account until the day window ends', () => {
    const { time, quotas } = make({ bytesPerDay: 100 });
    expect(quotas.bytes('u1', 60)).toEqual({ ok: true });
    expect(quotas.bytes('u1', 41)).toEqual({ ok: false, first: true });
    expect(quotas.bytes('u1', 41)).toEqual({ ok: false, first: false });
    expect(quotas.bytes('u2', 100)).toEqual({ ok: true });
    time.advance(24 * 60 * 60 * 1000);
    expect(quotas.bytes('u1', 100)).toEqual({ ok: true });
  });

  it('limits commands and pushes per hour per account', () => {
    const { time, quotas } = make({ commandsPerHour: 1, pushPerHour: 1 });
    expect(quotas.command('u1').ok).toBe(true);
    expect(quotas.command('u1').ok).toBe(false);
    expect(quotas.command('u2').ok).toBe(true);
    expect(quotas.push('u1').ok).toBe(true);
    expect(quotas.push('u1')).toEqual({ ok: false, first: true });
    time.advance(60 * 60 * 1000);
    expect(quotas.push('u1').ok).toBe(true);
  });

  it('counts pending requests per machine and phone, until the user acts or they expire', () => {
    const { time, quotas } = make({ pendingPerMachine: 2 });
    expect(quotas.requestOpened('m1', 'p1', 'a', null).ok).toBe(true);
    expect(quotas.requestOpened('m1', 'p1', 'b', time.clock.now() + 1000).ok).toBe(true);
    expect(quotas.requestOpened('m1', 'p1', 'a', null).ok).toBe(true); // a re-send is not a new request
    expect(quotas.requestOpened('m1', 'p1', 'c', null)).toEqual({ ok: false, first: true });
    expect(quotas.requestOpened('m1', 'p1', 'c', null)).toEqual({ ok: false, first: false });
    expect(quotas.requestOpened('m2', 'p1', 'c', null).ok).toBe(true);
    expect(quotas.requestOpened('m1', 'p2', 'c', null).ok).toBe(true); // another phone's copy
    quotas.userActed('m1');
    expect(quotas.requestOpened('m1', 'p1', 'c', null).ok).toBe(true);
    expect(quotas.requestOpened('m1', 'p1', 'd', time.clock.now() + 1000).ok).toBe(true);
    expect(quotas.requestOpened('m1', 'p1', 'e', null).ok).toBe(false);
    time.advance(2000);
    expect(quotas.requestOpened('m1', 'p1', 'e', null).ok).toBe(true); // d expired
  });
});
