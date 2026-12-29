import { act as settle, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tryAct } from './api';
import { saveMissions, textKey, useMissions, writeMission } from './missionText';
import { useUi } from './store';
import type { MissionDto } from './types';

vi.mock('./api', () => ({ tryAct: vi.fn() }));

const a = { id: 1, created: 100, title: 'A', notes: 'Old' } as MissionDto;
const says = (over: Partial<MissionDto> = {}) => useUi.setState({ ready: true, missions: [{ ...a, ...over }] });
const gone = () => useUi.setState({ ready: false, missions: [] });
const sent = () => vi.mocked(tryAct).mock.calls.map(([action]) => (action as { notes: string }).notes);
const toasts = () => useUi.getState().toasts.map((t) => t.level);
const pass = (ms: number) => settle(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** What the page shows of it. */
const shown = () => {
  const { result } = renderHook(() => useMissions());
  return () => result.current[0]?.notes;
};
/** The PC, this far away: how long it takes to answer, and how much longer until what it says has the change. */
function away(ms: number, behind = ms / 2) {
  let [now, most] = [0, 0];
  vi.mocked(tryAct).mockImplementation(async (action) => {
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, ms));
    now--;
    setTimeout(() => says({ title: (action as Text).title, notes: (action as Text).notes }), behind);
  });
  return () => most;
}
type Text = { title: string; notes: string };

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(tryAct).mockReset().mockResolvedValue(null);
  says();
});
afterEach(async () => {
  cleanup();
  says();
  await vi.advanceTimersByTimeAsync(20_000);
  vi.useRealTimers();
  useUi.setState(useUi.getInitialState(), true);
});

it('shows what is written at once, and saves the latest of it twice a second', async () => {
  const page = shown();
  settle(() => writeMission(a, { notes: 'O' }));
  settle(() => writeMission(a, { notes: 'On' }));
  expect([page(), sent()]).toEqual(['On', []]);
  await pass(500);
  expect(sent()).toEqual(['On']);
  // Only what's written in is changed: the title is what it is by then.
  says({ title: 'B', notes: 'On' });
  settle(() => writeMission(a, { notes: 'One' }));
  expect(await saveMissions(1)).toBe(true);
  // It says over what, for what's written in.
  const over = { notes: ['Old', 'On', 'One'].map(textKey) };
  expect(tryAct).toHaveBeenLastCalledWith({ type: 'missionEdit', id: 1, title: 'B', notes: 'One', over });
});

it('makes the same number of a text as the core', () => {
  // missions.rs has the same two.
  expect([textKey('Round “totals” once 🧮'), textKey('')]).toEqual([3871652628, 2166136261]);
});

it('asks once it hears what the core didn’t let it write over', async () => {
  vi.mocked(tryAct).mockResolvedValueOnce(false);
  settle(() => writeMission(a, { notes: 'Old and mine' }));
  let saved: boolean | undefined;
  void saveMissions(1).then((all) => (saved = all));
  await pass(300);
  expect([saved, sent().length, useUi.getState().overlay]).toEqual([undefined, 1, null]);
  says({ notes: 'Old\n\n## Another\n\nIts notes' });
  await pass(0);
  expect([saved, sent().length]).toEqual([false, 1]);
  expect(useUi.getState().overlay).toMatchObject({ kind: 'confirm', title: 'Use what you wrote in “A”?' });
  useUi.setState({ overlay: null });

  // It can be gone, too: part of another one by now.
  vi.mocked(tryAct).mockResolvedValueOnce(false);
  settle(() => writeMission(useUi.getState().missions[0], { notes: 'Mine' }));
  void saveMissions();
  await pass(300);
  useUi.setState({ missions: [] });
  await pass(0);
  expect(useUi.getState().toasts.at(-1)?.text).toContain('it isn’t on the board anymore');
  expect(sent()).toHaveLength(2);
});

it('asks before it writes over what something else made of it meanwhile', async () => {
  settle(() => writeMission(a, { notes: 'Old and mine' }));
  await pass(500);
  // An agent has made one mission of it and another.
  says({ notes: 'Old\n\n## Another\n\nIts notes' });
  settle(() => writeMission(a, { notes: 'Old and mine, and more' }));
  // Until you've answered, no agent starts on it with half of that.
  expect(await saveMissions(1)).toBe(false);
  expect(sent()).toEqual(['Old and mine']);
  expect(useUi.getState().overlay).toMatchObject({ kind: 'confirm', title: 'Use what you wrote in “A”?' });
  useUi.setState({ overlay: null });
  expect(await saveMissions(1)).toBe(true);
  expect(useUi.getState().missions[0].notes).toContain('Its notes');
});

describe('a phone far from its PC', () => {
  it('has all of it there after two round trips, however long it was written', async () => {
    const atOnce = away(1500);
    const page = shown();
    for (let i = 1; i <= 80; i++) {
      settle(() => writeMission(a, { notes: `${i} words` }));
      await pass(100);
      expect(page()).toBe(`${i} words`);
    }
    let saved: boolean | undefined;
    void saveMissions(1).then((all) => (saved = all));
    await pass(3000);
    expect([saved, sent().at(-1), atOnce()]).toEqual([true, '80 words', 1]);
    expect(sent().length).toBeLessThan(10);
    // It never goes back to what the PC said before, and in the end shows what it says.
    for (let i = 0; i < 40; i++) {
      await pass(100);
      expect(page()).toBe('80 words');
    }
    says({ notes: 'Changed there' });
    await pass(0);
    expect(page()).toBe('Changed there');
  });

  it('goes on from what was just written, not from what the PC still says', async () => {
    away(1500);
    writeMission(a, { notes: '- [ ] one, and more' });
    void saveMissions();
    await pass(200);
    writeMission(a, ({ notes }) => ({ notes: notes.replace('[ ]', '[x]') }));
    await pass(10_000);
    expect(sent().at(-1)).toBe('- [x] one, and more');
  });

  it('doesn’t go back to what was taken back, though the PC says it for a moment', async () => {
    away(400, 2000);
    writeMission(a, { notes: 'Half' });
    await pass(600);
    writeMission(a, { notes: 'Old' });
    const page = shown();
    for (let i = 0; i < 80; i++) {
      await pass(100);
      // Something else about it changes, in between.
      if (i === 10) settle(() => says({ dir: 'C:\\code' }));
      expect(page()).toBe('Old');
    }
    expect(useUi.getState().missions[0].notes).toBe('Old');
  });

  it('keeps what it cannot send until it is back, and sends it then', async () => {
    gone();
    writeMission(a, { notes: 'Kept' });
    expect(await saveMissions(1)).toBe(false);
    await pass(20_000);
    expect([sent(), toasts()]).toEqual([[], ['error']]);
    says();
    const page = shown();
    expect(page()).toBe('Kept');
    await pass(0);
    expect([sent(), toasts()]).toEqual([['Kept'], ['error', 'ok']]);
  });

  it('asks before it writes over what the PC says by then', async () => {
    vi.mocked(tryAct).mockRejectedValueOnce('The connection was lost.');
    writeMission(a, { notes: 'Old, half a sent' });
    await saveMissions();
    gone();
    says({ notes: 'Old, and finished at the PC.' });
    const page = shown();
    await pass(6000);
    expect(sent()).toEqual(['Old, half a sent']);
    expect(page()).toBe('Old, and finished at the PC.');
    const question = useUi.getState().overlay;
    if (question?.kind !== 'confirm') throw new Error('It didn’t ask.');
    expect(question.body).toContain('half a sent');
    // As the dialog does it: it closes first.
    useUi.setState({ overlay: null });
    settle(() => question.onConfirm());
    await pass(500);
    expect(sent()).toEqual(['Old, half a sent', 'Old, half a sent']);
  });

  it('asks again when it loses the PC before you answer', async () => {
    vi.mocked(tryAct).mockRejectedValueOnce('The connection was lost.');
    writeMission(a, { notes: 'Mine' });
    await saveMissions();
    gone();
    says({ notes: 'Theirs' });
    await pass(0);
    expect(useUi.getState().overlay?.kind).toBe('confirm');
    // As Remote does it: everything goes with the connection.
    useUi.setState(useUi.getInitialState(), true);
    says({ notes: 'Theirs' });
    await pass(0);
    const again = useUi.getState().overlay;
    if (again?.kind !== 'confirm') throw new Error('It didn’t ask again.');
    // Answered, that's it.
    useUi.setState({ overlay: null });
    settle(() => again.onConfirm());
    await pass(6000);
    expect([useUi.getState().overlay, sent()]).toEqual([null, ['Mine', 'Mine']]);
  });

  it('checks everything that waited, not only what failed', async () => {
    const b = { ...a, id: 2, title: 'B' };
    const both = (notes: string) => useUi.setState({ ready: true, missions: [a, { ...b, notes }] });
    both('Old');
    vi.mocked(tryAct).mockRejectedValue('The connection was lost.');
    writeMission(a, { notes: 'Mine' });
    writeMission(b, { notes: 'Half a sent' });
    await saveMissions();
    gone();
    // Written while it's away, too.
    const c = { ...a, id: 3, title: 'C' };
    writeMission(c, { notes: 'Half of C' });
    vi.mocked(tryAct).mockReset().mockResolvedValue(null);
    useUi.setState({ ready: true, missions: [a, { ...b, notes: 'Finished at the PC' }, { ...c, notes: 'C too' }] });
    await pass(0);
    expect(sent()).toEqual(['Mine']);
    expect(useUi.getState().overlay).toMatchObject({ kind: 'confirm', title: 'Use what you wrote in “B”?' });
    // One question at a time.
    useUi.setState({ overlay: null });
    await pass(5000);
    expect(useUi.getState().overlay).toMatchObject({ kind: 'confirm', title: 'Use what you wrote in “C”?' });
    useUi.setState({ overlay: null });
    await pass(6000);
    expect(sent()).toEqual(['Mine']);
  });

  it('has nothing to ask when only the answer was lost', async () => {
    vi.mocked(tryAct).mockRejectedValueOnce('The connection was lost.');
    writeMission(a, { notes: 'New' });
    await saveMissions();
    gone();
    writeMission(a, { notes: 'New and more' });
    says({ notes: 'New' });
    await pass(6000);
    expect([useUi.getState().overlay, sent()]).toEqual([null, ['New', 'New and more']]);
  });

  it('never writes in another mission that has the same id on another PC', async () => {
    gone();
    writeMission(a, { notes: 'Mine' });
    useUi.setState({ ready: true, missions: [{ ...a, created: 200, title: 'Another', notes: 'Theirs' }] });
    const page = shown();
    expect(page()).toBe('Theirs');
    await pass(20_000);
    expect(tryAct).not.toHaveBeenCalled();
    expect(useUi.getState().toasts.at(-1)?.text).toContain('it isn’t on the board anymore');
  });
});
