import { expect, it } from 'vitest';
import { testTimeScale } from './time-scale.js';

it('accepts positive integer scales within the longest journey timer range', () => {
  expect(testTimeScale('3')).toBe(3);
  for (const value of [undefined, '', '0', '-1', '1.5', 'Infinity', 'bad', '40000'])
    expect(testTimeScale(value)).toBe(1);
});
