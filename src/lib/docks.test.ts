import { beforeEach, expect, it, vi } from 'vitest';
import type { BayDto } from './types';

const session = (id: number, sessionId: string, a: { resumable?: boolean; incognito?: boolean } = {}) =>
  ({ id, kind: 'agent', cwd: 'C:\\code', agent: { sessionId, resumable: a.resumable ?? true, incognito: !!a.incognito } }) as unknown as BayDto;
const kept = () => JSON.parse(localStorage.getItem('gs-docks')!);

/** Graysense starts anew, with these sessions back. */
async function start(...bays: BayDto[]) {
  vi.resetModules();
  const [{ useUi, setDock, dockOf }, { installDocks }] = await Promise.all([import('./store'), import('./docks')]);
  installDocks();
  useUi.setState({ ready: true, bays });
  return { useUi, setDock, dockOf };
}

beforeEach(() => localStorage.clear());

it('opens side panels again with their sessions, as they were left', async () => {
  let ui = await start(session(1, 'a'), session(2, 'b'), session(3, 'c'), session(4, 'd'), session(5, 'secret', { incognito: true }));
  ui.setDock(1, { open: true, tab: 'agent:review-1' });
  ui.setDock(2, { open: true, tab: 'changes' });
  ui.setDock(2, { width: 600 });
  ui.setDock(3, { open: true, tab: 'files' });
  // A canvas goes with its session's process.
  ui.setDock(4, { open: true, tab: 'canvas:plan' });
  ui.setDock(5, { open: true, tab: 'files' });
  ui.setDock(3, { open: false });

  ui = await start(session(1, 'b'), session(2, 'a'), session(3, 'c'), session(4, 'd'), session(5, 'secret', { incognito: true }));
  expect(ui.useUi.getState().dock).toEqual({ 1: { open: true, tab: 'changes', width: 600 }, 2: { open: true, tab: 'agents', width: 420 } });
  // The next one opens as wide as the last was made.
  expect(ui.dockOf(3).width).toBe(600);
  expect(Object.keys(kept().open).sort()).toEqual(['a', 'b']);
});

it('gives a session opened later its panel, and leaves one that was closed since alone', async () => {
  localStorage.setItem('gs-docks', JSON.stringify({ width: 500, open: { a: { tab: 'files', width: 500 }, bad: { tab: 3 } } }));
  const ui = await start(session(1, 'new', { resumable: false }));
  expect(ui.useUi.getState().dock).toEqual({});
  ui.setDock(1, { open: true });
  expect(kept().open).not.toHaveProperty('new');
  // Its first message makes it one that can be opened again.
  ui.useUi.setState({ bays: [session(1, 'new'), session(2, 'a')] });
  expect(ui.dockOf(2)).toEqual({ open: true, tab: 'files', width: 500 });
  expect(Object.keys(kept().open)).toEqual(['new', 'a']);
  ui.setDock(2, { open: false });
  ui.useUi.setState({ bays: [session(1, 'new'), session(2, 'a'), session(3, 'b')] });
  expect(ui.dockOf(2).open).toBe(false);
  expect(Object.keys(kept().open)).toEqual(['new']);
});
