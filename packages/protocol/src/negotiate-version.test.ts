import { describe, expect, it } from 'vitest';

import { negotiateVersion } from './negotiate-version.js';
import {
  MinimumVersions,
  parseUpgradeRequired,
  requiredUpgrade,
  UpgradeRequired,
} from './upgrade-required.js';
import { VERSION_TABLE } from './version.js';

describe('VERSION_TABLE', () => {
  it('is protocol v1 with floor 1', () => {
    expect(VERSION_TABLE).toEqual({ id: 'rc/v1', v: 1, min_supported: 1 });
  });
});

describe('negotiateVersion', () => {
  it.each([
    [{ min: 1, max: 1 }, { min: 1, max: 1 }, 1],
    [{ min: 1, max: 3 }, { min: 2, max: 5 }, 3],
    [{ min: 2, max: 5 }, { min: 1, max: 3 }, 3],
    [{ min: 1, max: 1 }, { min: 2, max: 2 }, null],
    [{ min: 4, max: 6 }, { min: 1, max: 3 }, null],
  ])('peer %j with local %j gives %s', (peer, local, expected) => {
    expect(negotiateVersion(peer, local)).toBe(expected);
  });

  it('uses the version table as the local range by default', () => {
    expect(negotiateVersion({ min: 1, max: 9 })).toBe(1);
    expect(negotiateVersion({ min: 2, max: 9 })).toBeNull();
  });
});

describe('software version gate', () => {
  const limits = MinimumVersions.parse({ MIN_APP_VERSION: '2.0.0', MIN_AGENT_VERSION: '1.10.0' });
  it('selects only the corresponding floor and a client-owned upgrade hint', () => {
    expect(requiredUpgrade({ kind: 'agent', version: '1.9.9' }, limits)).toEqual({
      kind: 'upgrade_required',
      v: 1,
      hint: 'npx',
      minimum: '1.10.0',
    });
    expect(requiredUpgrade({ kind: 'phone', version: '1.10.0' }, limits)).toEqual({
      kind: 'upgrade_required',
      v: 1,
      hint: 'store',
      minimum: '2.0.0',
    });
    expect(requiredUpgrade({ kind: 'agent', version: '1.10.0' }, limits)).toBeNull();
  });
  it('allows legacy labels only when the corresponding floor is disabled', () => {
    const client = { kind: 'phone', version: 'dev' } as const;
    expect(requiredUpgrade(client, { MIN_AGENT_VERSION: '2.0.0' })).toBeNull();
    expect(requiredUpgrade(client, limits)?.hint).toBe('store');
  });
  it.each([
    ['1.0.0+build.2', '1.0.0+build.9', true],
    ['1.0.0-beta.9', '1.0.0-beta.10', false],
    ['1.0.0-beta.10', '1.0.0-beta.9', true],
    ['1.0.0-rc.1', '1.0.0', false],
    ['1.0.0', '1.0.0-rc.1', true],
    ['1.0.0-rc', '1.0.0-rc.1', false],
    ['1.0.0-rc.1', '1.0.0-rc', true],
    ['1.0.0-1', '1.0.0-alpha', false],
    ['1.0.0-alpha', '1.0.0-1', true],
    ['1.0.0-beta', '1.0.0-alpha', true],
    ['9007199254740992.0.0', '9007199254740993.0.0', false],
    ['2.0.0-alpha', '1.99.99', true],
  ])('checks %s against %s', (version, minimum, allowed) => {
    expect(
      requiredUpgrade({ kind: 'agent', version }, { MIN_AGENT_VERSION: minimum }) === null,
    ).toBe(allowed);
  });
  it.each([
    '',
    '1.2',
    '1.02.3',
    '1.2.3-01',
    '1.2.3+',
    '1.2.3+ok+bad',
    '1.2.3-a..b',
    '2.3.4+' + 'a'.repeat(60),
  ])('rejects invalid floors %s', (minimum) => {
    expect(MinimumVersions.safeParse({ MIN_APP_VERSION: minimum }).success).toBe(false);
  });
  it('rejects arbitrary instructions from the relay', () => {
    const frame = requiredUpgrade({ kind: 'agent', version: '0.0.0' }, limits);
    expect(UpgradeRequired.safeParse({ ...frame, hint: 'run this' }).success).toBe(false);
    expect(UpgradeRequired.safeParse({ ...frame, url: 'https://example.invalid' }).success).toBe(
      false,
    );
  });
  it('reads a refusal and nothing else', () => {
    const frame = requiredUpgrade({ kind: 'agent', version: '0.0.0' }, limits);
    expect(parseUpgradeRequired(JSON.stringify(frame))).toEqual(frame);
    for (const text of ['', '{', 'null', '{"kind":"hello_ok"}'])
      expect(parseUpgradeRequired(text)).toBeNull();
    expect(parseUpgradeRequired(JSON.stringify({ ...frame, url: 'https://x.invalid' }))).toBeNull();
  });
});
