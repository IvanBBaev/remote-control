/** Scale real test deadlines only. Simulated protocol clocks keep their original units. */
export function testTimeScale(value: string | undefined): number {
  const scale = Number(value);
  if (!Number.isInteger(scale) || scale < 1 || scale > Math.floor(2147483647 / 60000)) return 1;
  return scale;
}

export const TEST_TIME_SCALE = testTimeScale(process.env['RC_TEST_TIME_SCALE']);
