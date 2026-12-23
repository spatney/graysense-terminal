import { expect, it } from 'vitest';
import { cadence } from './perf';

it.each([60, 120])('counts skipped display intervals relative to %i Hz', (hz) => {
  const frame = 1000 / hz;
  const times = [frame, frame, frame, 2 * frame, frame, frame, 3 * frame, frame, frame];
  expect(cadence(times)).toEqual({ hz, missed: 3, onTime: 75 });
});
