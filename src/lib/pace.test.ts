import { invoke } from '@tauri-apps/api/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tellPainted } from './pace';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));

const told = () => vi.mocked(invoke).mock.calls.map(([command, args]) => [command, (args as { seq: number }).seq]);

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('tells the core how far the page has got once it is painted, not at each update', () => {
  tellPainted(1);
  tellPainted(2);
  expect(told()).toEqual([]);
  vi.advanceTimersByTime(20);
  expect(told()).toEqual([['painted', 2]]);
  tellPainted(3);
  vi.advanceTimersByTime(20);
  expect(told()).toEqual([['painted', 2], ['painted', 3]]);
});

it('does not leave the core waiting while nothing is painted', () => {
  // Covered by another window: no frames come, whatever the page is told.
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0);
  tellPainted(4);
  vi.advanceTimersByTime(300);
  expect(told()).toEqual([['painted', 4]]);
  // Minimized, timers come late too.
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  tellPainted(5);
  expect(told().at(-1)).toEqual(['painted', 5]);
});
