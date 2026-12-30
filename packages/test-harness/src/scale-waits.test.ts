import { expect, it, vi } from 'vitest';
import { scaleWaitOptions, scaleWaits } from './scale-waits.js';

it('multiplies the deadline and keeps the polling interval', () => {
  expect(scaleWaitOptions(undefined, 3)).toEqual({ timeout: 3_000 });
  expect(scaleWaitOptions(200, 3)).toEqual({ timeout: 600 });
  expect(scaleWaitOptions({ timeout: 200, interval: 5 }, 3)).toEqual({ timeout: 600, interval: 5 });
  expect(scaleWaitOptions({ interval: 5 }, 3)).toEqual({ timeout: 3_000, interval: 5 });
});

it('wraps both waits and passes the callback and the result through', async () => {
  const waitFor = vi.fn().mockResolvedValue('for');
  const waitUntil = vi.fn().mockResolvedValue('until');
  const target = { waitFor, waitUntil };
  const callback = () => true;
  scaleWaits(target, 4);
  await expect(target.waitFor(callback)).resolves.toBe('for');
  await expect(target.waitUntil(callback, 50)).resolves.toBe('until');
  expect(waitFor).toHaveBeenCalledWith(callback, { timeout: 4_000 });
  expect(waitUntil).toHaveBeenCalledWith(callback, { timeout: 200 });
});

it('leaves the waits alone at scale 1', () => {
  const waitFor = vi.fn();
  const waitUntil = vi.fn();
  const target = { waitFor, waitUntil };
  scaleWaits(target, 1);
  expect(target).toEqual({ waitFor, waitUntil });
  expect(target.waitFor).toBe(waitFor);
});
