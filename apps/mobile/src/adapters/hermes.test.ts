import { expect, it, vi } from 'vitest';
import { installRandomValues, systemRandom } from './system-random';
import { nobleBackend } from '@remote-control/crypto/noble';
const fill = vi.hoisted(() => vi.fn((bytes: Uint8Array) => bytes.fill(7)));
vi.mock('expo-crypto', () => ({ getRandomValues: fill }));

it('fills only the requested view and splits large requests at the Expo limit', () => {
  const scope: { crypto?: { getRandomValues?: Crypto['getRandomValues'] } } = {};
  installRandomValues(scope);
  const random = scope.crypto!.getRandomValues!;
  expect(Reflect.apply(random, undefined, [null])).toBeNull();
  const target = new Uint8Array(4);
  random(target.subarray(1, 3));
  expect([...target]).toEqual([0, 7, 7, 0]);
  expect(systemRandom.bytes(65537)[65536]).toBe(7);
  expect(fill.mock.calls.map(([bytes]) => bytes.length)).toEqual([2, 65536, 1]);
  installRandomValues(scope);
  expect(scope.crypto!.getRandomValues).toBe(random);
});
it('supplies digest, UTF-8 and timeout APIs on a minimal runtime', async () => {
  const expected = await nobleBackend.sha256(new Uint8Array([1]));
  vi.useFakeTimers();
  vi.stubGlobal('crypto', {});
  vi.stubGlobal('AbortSignal', class {});
  vi.stubGlobal('TextDecoder', undefined);
  try {
    await import('./platform');
    const view = new Uint8Array([9, 1, 2]).subarray(1, 2);
    for (const digest of [
      crypto.subtle.digest('sha-256', view),
      crypto.subtle.digest({ name: 'SHA-256' }, new Uint8Array([1]).buffer),
    ]) {
      expect(new Uint8Array(await digest)).toEqual(expected);
    }
    await expect(crypto.subtle.digest('unsupported', view)).rejects.toThrow('not available');
    const decoder = new TextDecoder();
    expect(decoder.decode()).toBe('');
    expect(decoder.decode(new Uint8Array([0, 195, 169]).subarray(1))).toBe('é');
    expect(decoder.decode(new Uint8Array([65]).buffer)).toBe('A');
    const signal = AbortSignal.timeout(20);
    expect(signal.aborted).toBe(false);
    vi.advanceTimersByTime(20);
    expect(signal.aborted).toBe(true);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
