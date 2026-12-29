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

  it('shows no more often on a 240 Hz display: the text is read again each time', () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => setTimeout(() => run(performance.now()), 4));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
    const { result, rerender } = renderHook(({ text }) => useSmoothText(text, true), { initialProps: { text: '' } });
    const seen = new Set<string>();
    for (let n = 1; n <= 25; n++) {
      rerender({ text: 'word '.repeat(n * 30) });
      for (let i = 0; i < 10; i++) {
        act(() => vi.advanceTimersByTime(4));
        seen.add(result.current);
      }
    }
    vi.unstubAllGlobals();
    // In a second: about 60 times, not 240.
    expect(seen.size).toBeGreaterThan(40);
    expect(seen.size).toBeLessThan(90);
  });
});
