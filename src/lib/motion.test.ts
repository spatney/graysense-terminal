import { act, renderHook } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { useSmoothText } from './motion';

beforeAll(() => vi.useFakeTimers());
afterAll(() => vi.useRealTimers());

describe('smooth streaming', () => {
  it('reveals what arrives over the next frames, without splitting a character, and all of it once done', () => {
    const { result, rerender } = renderHook(({ text, on }) => useSmoothText(text, on), { initialProps: { text: 'Hello', on: true } });
    // What was there already shows at once.
    expect(result.current).toBe('Hello');
    const more = 'Hello, world 😀😀😀 and then some more words as they stream in';
    rerender({ text: more, on: true });
    expect(result.current).toBe('Hello');
    const seen: string[] = [];
    for (let i = 0; i < 30; i++) {
      act(() => vi.advanceTimersByTime(16));
      seen.push(result.current);
    }
    expect(seen[0].length).toBeGreaterThan(5);
    expect(seen[0].length).toBeLessThan(more.length);
    expect(seen.every((s) => more.startsWith(s) && !/[\ud800-\udbff]$/.test(s))).toBe(true);
    // Caught up within a few hundred milliseconds.
    expect(result.current).toBe(more);
    rerender({ text: `${more}. Done.`, on: false });
    expect(result.current).toBe(`${more}. Done.`);
  });
});
