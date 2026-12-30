import { TEST_TIME_SCALE } from './time-scale.js';

/** What `vi.waitFor` and `vi.waitUntil` take as their second argument. */
type WaitOptions = number | { readonly timeout?: number; readonly interval?: number };
type Wait = (callback: never, options?: WaitOptions) => Promise<unknown>;

/** vitest's own default, which no config option changes. */
const DEFAULT_WAIT_MS = 1_000;

/** The same options with the deadline multiplied; the polling interval stays as it was. */
export function scaleWaitOptions(
  options: WaitOptions | undefined,
  scale: number,
): { timeout: number; interval?: number } {
  const given = typeof options === 'number' ? { timeout: options } : options;
  return { ...given, timeout: (given?.timeout ?? DEFAULT_WAIT_MS) * scale };
}

/**
 * Applies `RC_TEST_TIME_SCALE` to `vi.waitFor` and `vi.waitUntil`. `testTimeout` and
 * `expect.poll` have config options; these two only take a deadline per call.
 */
export function scaleWaits(
  target: { waitFor: unknown; waitUntil: unknown },
  scale = TEST_TIME_SCALE,
): void {
  if (scale === 1) return;
  for (const name of ['waitFor', 'waitUntil'] as const) {
    const wait = target[name] as Wait;
    target[name] = (callback: never, options?: WaitOptions) =>
      wait(callback, scaleWaitOptions(options, scale));
  }
}
