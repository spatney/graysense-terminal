import { act as settle, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, newAgent, runToastAction } from '../../lib/api';
import { useUi } from '../../lib/store';
import type { MissionDto, MissionStatus, OrganizerDto, Settings } from '../../lib/types';
import { PageNarrow } from '../PageHead';
import { MenuHost } from '../ui';
import { MissionsPanel } from './MissionsPanel';

vi.mock('../../lib/api', async (original) => {
  const act = vi.fn();
  return { ...(await original<typeof import('../../lib/api')>()), act, tryAct: act, newAgent: vi.fn() };
});

let nextId = 1;
const mission = (status: MissionStatus, title: string, over: Partial<MissionDto> = {}): MissionDto => ({ id: nextId++, title, notes: '', dir: null, status, created: Math.floor(Date.now() / 1000) - 3600, sessionId: null, fromAgent: false, finished: null, tags: [], bay: null, ...over });
const nothing: OrganizerDto = { reading: null, report: null, same: [] };

/** Show the page with these missions; returns a way to make it narrow (or wide) again. */
function show(missions: MissionDto[], narrow = false) {
  useUi.setState({ missions, organizer: nothing, bays: [], app: null, ready: true });
  const page = (n: boolean) => (
    <PageNarrow.Provider value={n}>
      <MissionsPanel />
      <MenuHost />
    </PageNarrow.Provider>
  );
  const { rerender } = render(page(narrow));
  return (n: boolean) => rerender(page(n));
}

const column = (name: string) => screen.getByRole('region', { name });
const cards = (name: string) => within(column(name)).queryAllByRole('group').map((c) => c.getAttribute('aria-label'));
const card = (title: string) => screen.getByRole('group', { name: title });
/** The mission being read. */
const reading = () => screen.queryByRole('article');
const readTitle = () => reading()?.querySelector('h2')?.textContent;
/** What the core was asked for, once it has been. */
const asked = async (n = 1) => {
  await waitFor(() => expect(vi.mocked(act).mock.calls.length).toBeGreaterThanOrEqual(n));
  return vi.mocked(act).mock.calls.map(([action]) => action);
};

/** What's under the pointer (jsdom lays nothing out). */
let under: Element | null = null;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  document.elementFromPoint = () => under;
  Element.prototype.scrollIntoView = vi.fn();
  localStorage.clear();
  vi.mocked(act).mockReset().mockResolvedValue(null);
});
afterEach(async () => {
  // The page comes back to the mission being read.
  while (reading()) fireEvent.keyDown(reading()!, { key: 'Escape' });
  cleanup();
  vi.unstubAllGlobals();
  under = null;
  // Let the click a drag swallows through again.
  await new Promise((r) => setTimeout(r, 0));
});

describe('the missions page', () => {
  it('goes straight to the requested mission, which is in the list after it', () => {
    const review = mission('review', 'Check the installer');
    localStorage.setItem('gs-missions-collapsed', JSON.stringify(['review']));
    useUi.setState({ revealMission: review.id });
    show([mission('idea', 'Add a --json flag'), review], true);
    expect(readTitle()).toBe(review.title);
    expect(document.activeElement).toBe(reading());
    expect(useUi.getState().revealMission).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'All missions' }));
    expect(document.activeElement).toBe(card(review.title));
  });

  it('lays missions out in four columns, the way a mission goes', () => {
    show([mission('idea', 'Add a --json flag'), mission('idea', 'Group sessions by project'), mission('active', 'Fix the login loop'), mission('review', 'Tidy the downloads'), mission('done', 'Port the installer')]);
    const heads = screen.getAllByRole('region').map((c) => [c.querySelector('h2')?.textContent, c.querySelector('.msn-sec-count')?.textContent]);
    expect(heads).toEqual([
      ['Ideas', '2'],
      ['In progress', '1'],
      ['Ready for review', '1'],
      ['Done', '1'],
    ]);
    expect(cards('Ideas')).toEqual(['Add a --json flag', 'Group sessions by project']);
    expect(cards('Ready for review')).toEqual(['Tidy the downloads']);
    expect(within(column('Ideas')).getByRole('textbox', { name: 'Capture an idea' })).toBeTruthy();
    expect(screen.getByText('4 open · 1 ready for review')).toBeTruthy();
  });

  it('moves a card to the column it’s dropped on, and hands it to the session it’s dropped on', async () => {
    const idea = mission('idea', 'Add a --json flag');
    const other = mission('active', 'Fix the login loop');
    show([idea, other]);
    const card = within(column('Ideas')).getByRole('group', { name: 'Add a --json flag' });
    const drag = (over: Element) => {
      under = over;
      fireEvent.pointerDown(card, { button: 0, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(window, { clientX: 300, clientY: 40 });
    };
    const drop = () => fireEvent.pointerUp(window, { clientX: 300, clientY: 40 });

    // Its own column: it stays as it was.
    drag(column('Ideas'));
    expect(column('Ideas').classList.contains('drop')).toBe(false);
    drop();
    expect(act).not.toHaveBeenCalled();

    card.focus();
    drag(column('In progress').querySelector('.msn-card')!);
    expect(column('In progress').classList.contains('drop')).toBe(true);
    drop();
    expect(column('In progress').classList.contains('drop')).toBe(false);
    expect(act).toHaveBeenCalledWith({ type: 'missionMove', id: idea.id, status: 'active', before: null });
    const hint = /Drag an idea onto a session/;
    expect(screen.queryByText(hint)).not.toBeNull();

    // Handing one over is what the hint is about: done that, it goes.
    const row = document.body.appendChild(document.createElement('div'));
    row.setAttribute('data-bay-drop-row', '7');
    drag(row);
    drop();
    await waitFor(() => expect(act).toHaveBeenLastCalledWith({ type: 'missionDelegate', id: idea.id, bay: 7 }));
    expect(screen.queryByText(hint)).toBeNull();
    row.remove();

    // Once the core moves it, the keyboard goes with it.
    settle(() => useUi.setState({ missions: [{ ...idea, status: 'active' }, other] }));
    expect(document.activeElement).toBe(within(column('In progress')).getByRole('group', { name: 'Add a --json flag' }));
  });

  it('shows the latest five done, and the rest on request', () => {
    const done = Array.from({ length: 7 }, (_, i) => mission('done', `Done ${i + 1}`));
    const late = mission('review', 'Tidy the downloads');
    show([...done, late]);
    expect(cards('Done')).toEqual(['Done 1', 'Done 2', 'Done 3', 'Done 4', 'Done 5']);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 7' }));
    expect(cards('Done')).toHaveLength(7);
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
    expect(cards('Done')).toHaveLength(5);

    // One just finished comes first, wherever it was.
    settle(() => useUi.setState({ missions: [...done, { ...late, status: 'done', finished: Date.now() / 1000 }] }));
    expect(cards('Done')[0]).toBe('Tidy the downloads');
    expect(screen.getByRole('button', { name: 'Show all 8' })).toBeTruthy();
  });

  it('goes from card to card with the arrow keys, down a column and across', () => {
    show([mission('idea', 'A'), mission('idea', 'B'), mission('active', 'C'), mission('done', 'D')]);
    card('A').focus();
    fireEvent.keyDown(card('A'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(card('B'));
    fireEvent.keyDown(card('B'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(card('C'));
    // Ready for review has none: on to Done.
    fireEvent.keyDown(card('C'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(card('D'));
    // With one open beside them, it's the one you're on.
    fireEvent.click(card('D'));
    fireEvent.keyDown(card('D'), { key: 'ArrowLeft' });
    expect([readTitle(), document.activeElement]).toEqual(['C', card('C')]);
  });

  it('puts a mission where it’s dropped in a column', () => {
    const [a, b, c] = ['A', 'B', 'C'].map((title) => mission('idea', title));
    show([a, b, c]);
    // One under another, 100px each.
    [a, b, c].forEach((m, i) => { card(m.title).getBoundingClientRect = () => new DOMRect(0, i * 100, 200, 100); });
    under = column('Ideas');
    const drop = (title: string, y: number) => {
      vi.mocked(act).mockClear();
      fireEvent.pointerDown(card(title), { button: 0, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(window, { clientX: 20, clientY: y });
      const marked = document.querySelector('.msn-card.slot')?.getAttribute('aria-label') ?? (document.querySelector('.msn-end') ? 'end' : null);
      fireEvent.pointerUp(window, { clientX: 20, clientY: y });
      return [marked, ...vi.mocked(act).mock.calls.map(([action]) => (action as { before: number | null }).before)];
    };
    expect(drop('C', 20)).toEqual(['A', a.id]);
    expect(drop('A', 220)).toEqual(['C', c.id]);
    expect(drop('A', 290)).toEqual(['end', null]);
    // Around itself, it stays where it is.
    expect(drop('B', 120)).toEqual([null]);
    expect(drop('B', 220)).toEqual([null]);
    // Done keeps no order of its own, and a mission its place for when it's reopened.
    under = column('Done');
    expect(drop('A', 20)).toEqual([null, undefined]);
    expect(act).toHaveBeenCalledExactlyOnceWith({ type: 'missionStatus', id: a.id, status: 'done' });
  });

  it('lists missions by status on a narrow page', () => {
    show([mission('idea', 'Add a --json flag'), mission('active', 'Fix the login loop'), mission('review', 'Tidy the downloads'), mission('done', 'Port the installer')], true);
    expect(screen.queryAllByRole('region')).toEqual([]);
    const sections = screen.getAllByRole('button').filter((b) => b.hasAttribute('aria-expanded'));
    expect(sections.map((b) => [b.querySelector('.section-label')?.textContent, b.getAttribute('aria-expanded')])).toEqual([
      ['In progress', 'true'],
      ['Ready for review', 'true'],
      ['Ideas', 'true'],
      ['Done', 'false'],
    ]);
    expect(screen.getAllByRole('group').map((c) => c.getAttribute('aria-label'))).toEqual(['Fix the login loop', 'Tidy the downloads', 'Add a --json flag']);
    expect(screen.getByRole('textbox', { name: 'Capture an idea' })).toBeTruthy();
  });

  it('keeps the idea being written, and the keyboard, when the page changes width', () => {
    const resize = show([mission('idea', 'Add a --json flag')]);
    const box = screen.getByRole('textbox', { name: 'Capture an idea' });
    box.focus();
    fireEvent.change(box, { target: { value: 'Try the long-context model' } });
    resize(true);
    const now = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Capture an idea' });
    expect(now).not.toBe(box);
    expect(now.value).toBe('Try the long-context model');
    expect(document.activeElement).toBe(now);
  });
});

it('only asks an older PC that shares its Graysense for what it knows', () => {
  const [a, b] = ['A', 'B'].map((title) => mission('idea', title, { finished: undefined, tags: undefined }));
  show([a, b]);
  settle(() => useUi.setState({ organizer: null }));
  expect(screen.queryByRole('button', { name: 'Organize' })).toBeNull();
  fireEvent.contextMenu(card('B'));
  const items = screen.getAllByRole('menuitem').map((x) => x.querySelector('.ellipsis')?.textContent);
  expect(items).toContain('Launch in a new session');
  expect(items.filter((x) => ['Open as a draft', 'Move to top', 'Tags', 'Combine with'].includes(x!))).toEqual([]);
  under = column('In progress');
  fireEvent.pointerDown(card('B'), { button: 0, clientX: 10, clientY: 10 });
  fireEvent.pointerMove(window, { clientX: 300, clientY: 40 });
  fireEvent.pointerUp(window, { clientX: 300, clientY: 40 });
  expect(act).toHaveBeenCalledExactlyOnceWith({ type: 'missionStatus', id: b.id, status: 'active' });
});

describe('reading a mission', () => {
  const notes = '**Today:** `release.yml` runs the checks twice.\n\n- [x] Find out why\n- [ ] Run them once';

  it('shows its notes as they’re meant to look, on its card too', async () => {
    const m = mission('idea', 'Run the checks once', { notes, fromAgent: true });
    show([m, mission('idea', 'Add a --json flag')]);
    const line = card(m.title).querySelector('.msn-notes')!;
    expect(line.textContent!.replace(/\s+/g, ' ').trim()).toBe('Today: release.yml runs the checks twice. • Find out why • Run them once');
    expect(line.querySelector('code')?.textContent).toBe('release.yml');
    expect(within(card(m.title)).getByText('1/2')).toBeTruthy();

    fireEvent.click(card(m.title));
    expect(readTitle()).toBe(m.title);
    expect(reading()!.querySelector('.md strong')?.textContent).toBe('Today:');
    expect(card(m.title).getAttribute('aria-current')).toBe('true');
    expect(within(reading()!).getByText('1 of 2')).toBeTruthy();
    expect(act).not.toHaveBeenCalled();

    // Its checklist is there to be ticked.
    fireEvent.click(within(reading()!).getAllByRole('checkbox')[1]);
    expect(await asked()).toEqual([expect.objectContaining({ type: 'missionEdit', id: m.id, title: m.title, notes: notes.replace('[ ]', '[x]') })]);
  });

  it('keeps every tick, however soon the next one comes', async () => {
    const m = mission('idea', 'Pack', { notes: '- [ ] one\n- [ ] two\n- [ ] three' });
    show([m]);
    fireEvent.click(card('Pack'));
    const boxes = () => within(reading()!).getAllByRole<HTMLInputElement>('checkbox');
    const tick = (i: number) => fireEvent.click(boxes()[i]);
    tick(0);
    tick(1);
    // It shows right away, also once the core has only the first.
    expect(boxes().map((b) => b.checked)).toEqual([true, true, false]);
    settle(() => useUi.setState({ missions: [{ ...m, notes: '- [x] one\n- [ ] two\n- [ ] three' }] }));
    expect(boxes().map((b) => b.checked)).toEqual([true, true, false]);
    tick(2);
    expect(boxes().map((b) => b.checked)).toEqual([true, true, true]);
    await waitFor(() => expect(act).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'missionEdit', id: m.id, title: 'Pack', notes: '- [x] one\n- [x] two\n- [x] three' })));
  });

  it('goes on to the next by keyboard, and back to the card of the last one read', async () => {
    show([mission('idea', 'A'), mission('idea', 'B'), mission('active', 'C')]);
    card('A').focus();
    fireEvent.keyDown(card('A'), { key: 'Enter' });
    expect(document.activeElement).toBe(reading());
    fireEvent.keyDown(reading()!, { key: 'ArrowDown', altKey: true });
    expect([readTitle(), document.activeElement]).toEqual(['B', reading()]);
    // The last in its column.
    fireEvent.keyDown(reading()!, { key: 'ArrowDown', altKey: true });
    expect(readTitle()).toBe('B');
    fireEvent.keyDown(reading()!, { key: 'Escape' });
    expect([reading(), document.activeElement]).toEqual([null, card('B')]);
    // Enter on one that's open already goes to it.
    fireEvent.click(card('B'));
    card('B').focus();
    fireEvent.keyDown(card('B'), { key: 'Enter' });
    expect(document.activeElement).toBe(reading());
    // Deleted, it makes way for the one after it (or before).
    fireEvent.keyDown(reading()!, { key: 'Delete' });
    expect(readTitle()).toBe('A');
    expect(await asked()).toEqual([expect.objectContaining({ type: 'missionRemove' })]);
  });

  const box = (name = 'Notes') => within(reading()!).getByRole<HTMLTextAreaElement>('textbox', { name });
  const write = (text: string) => {
    fireEvent.keyDown(reading()!, { key: 'e' });
    fireEvent.change(box(), { target: { value: text } });
  };

  it('is edited where it’s read, and keeps what was written unless you say not to', async () => {
    const [a, b] = [mission('idea', 'A', { notes: 'First.' }), mission('idea', 'B')];
    show([a, b]);
    const edit = (notes: string) => (expect.objectContaining({ type: 'missionEdit', id: a.id, title: 'A', notes }));
    fireEvent.click(card('A'));
    write('Second.');
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    expect(await asked()).toEqual([edit('Second.')]);
    expect(document.activeElement).toBe(reading());

    // Going to another keeps it too.
    write('Third.');
    fireEvent.click(card('B'));
    expect((await asked(2)).at(-1)).toEqual(edit('Third.'));

    // It's saved while it's written: Esc puts back what it said before.
    fireEvent.click(card('A'));
    write('Never mind.');
    expect((await asked(3)).at(-1)).toEqual(edit('Never mind.'));
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect((await asked(4)).at(-1)).toEqual(edit('Third.'));
    expect(readTitle()).toBe('A');
    settle(() => runToastAction(useUi.getState().toasts.at(-1)?.action?.[1]));
    expect(within(reading()!).getByText('Never mind.')).toBeTruthy();
    expect((await asked(5)).at(-1)).toEqual(edit('Never mind.'));

    // Nothing was written: there's nothing to save.
    vi.mocked(act).mockClear();
    fireEvent.keyDown(reading()!, { key: 'e' });
    fireEvent.keyDown(box(), { key: 'Escape' });
    fireEvent.keyDown(reading()!, { key: 'e' });
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    await settle(async () => {});
    expect(act).not.toHaveBeenCalled();
  });

  it('goes to an agent, or away, with all that was written', async () => {
    const a = mission('idea', 'A', { notes: 'First.' });
    show([a]);
    fireEvent.click(card('A'));
    write('Second.');
    fireEvent.click(within(card('A')).getByRole('button', { name: 'Launch in a new session' }));
    const edit = (notes: string) => expect.objectContaining({ type: 'missionEdit', id: a.id, title: 'A', notes });
    expect(await asked(2)).toEqual([edit('Second.'), { type: 'missionLaunch', id: a.id }]);
    // Esc in the editor would take back what the agent was told: it's closed.
    expect(within(reading()!).queryByRole('textbox')).toBeNull();

    // It can't be saved: nothing starts on what it said before.
    vi.mocked(act).mockReset().mockRejectedValue('Out of reach.');
    write('Third.');
    fireEvent.click(within(card('A')).getByRole('button', { name: 'Launch in a new session' }));
    await waitFor(() => expect(useUi.getState().toasts.at(-1)?.text).toBe('“A” isn’t saved yet: Out of reach.'));
    expect(await asked()).toEqual([edit('Third.')]);
    vi.mocked(act).mockReset().mockResolvedValue(null);
    fireEvent.click(within(reading()!).getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Delete/ }));
    expect(await asked(2)).toEqual([edit('Third.'), { type: 'missionRemove', id: a.id }]);
  });

  it('only changes what you write in, whatever changes elsewhere meanwhile', async () => {
    const a = mission('idea', 'A', { notes: 'First.' });
    show([a]);
    fireEvent.keyDown(card('A'), { key: 'F2' });
    settle(() => useUi.setState({ missions: [{ ...a, notes: 'From the other PC.' }] }));
    expect(box().value).toBe('From the other PC.');
    fireEvent.change(box('Title'), { target: { value: '' } });
    fireEvent.change(box('Title'), { target: { value: ' A  better title' } });
    fireEvent.blur(box('Title'));
    expect((await asked()).at(-1)).toEqual(expect.objectContaining({ type: 'missionEdit', id: a.id, title: 'A better title', notes: 'From the other PC.' }));
    fireEvent.change(box(), { target: { value: 'Mine.' } });
    settle(() => useUi.setState({ missions: [{ ...a, notes: 'From the other PC again.' }] }));
    expect(box().value).toBe('Mine.');
  });

  it('goes on from what was written on another device while its editor was left open', async () => {
    vi.useFakeTimers();
    try {
      const a = mission('idea', 'A', { notes: 'Old.' });
      show([a]);
      const says = (notes: string) => settle(() => useUi.setState({ missions: [{ ...a, notes }] }));
      const pass = (ms: number) => settle(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      fireEvent.keyDown(card('A'), { key: 'F2' });
      fireEvent.change(box(), { target: { value: 'Old. Mine. ' } });
      await pass(500);
      says('Old. Mine.');
      await pass(4000);
      // Saved, and nothing's lost of what's being typed.
      expect(box().value).toBe('Old. Mine. ');
      says('Old. Mine. And from the phone.');
      expect(box().value).toBe('Old. Mine. And from the phone.');
      fireEvent.change(box(), { target: { value: 'Old. Mine. And from the phone!' } });
      await pass(500);
      expect(act).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'missionEdit', id: a.id, title: 'A', notes: 'Old. Mine. And from the phone!' }));
      fireEvent.keyDown(box(), { key: 'Escape' });
      await pass(0);
      expect(act).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'missionEdit', id: a.id, title: 'A', notes: 'Old. Mine. And from the phone.' }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks where to start on what an agent suggested without a folder', async () => {
    useUi.setState({ settings: { recent_dirs: ['C:\\code\\shop', 'C:\\code\\graytrace'] } as unknown as Settings });
    const lost = mission('idea', 'Find out why Graytrace’s check fails', { fromAgent: true });
    show([lost, mission('idea', 'Mine'), mission('idea', 'Filed', { fromAgent: true, dir: 'C:\\code\\shop' })]);
    const launch = (title: string) => {
      fireEvent.click(card(title));
      fireEvent.click(within(reading()!).getByRole('button', { name: 'Launch' }));
    };
    launch(lost.title);
    await settle(async () => {});
    expect(act).not.toHaveBeenCalled();
    // The folder it mentions comes first.
    const choices = screen.getAllByRole('menuitem').map((x) => x.querySelector('.ellipsis')?.textContent);
    expect(choices).toEqual(['graytrace', 'shop', 'Choose a folder…', 'In a new folder']);
    fireEvent.click(screen.getByRole('menuitem', { name: /graytrace/ }));
    await waitFor(() => expect(vi.mocked(act).mock.calls.map(([a]) => a)).toEqual([
      { type: 'missionSetDir', id: lost.id, dir: 'C:\\code\\graytrace' },
      { type: 'missionLaunch', id: lost.id },
    ]));
    // Your own idea, and one that's filed, start right away.
    for (const title of ['Mine', 'Filed']) {
      vi.mocked(act).mockClear();
      launch(title);
      expect(await asked()).toEqual([expect.objectContaining({ type: 'missionLaunch' })]);
    }
  });

  it('takes the list’s place on a narrow page', () => {
    show([mission('idea', 'A', { notes }), mission('idea', 'B')], true);
    fireEvent.click(card('A'));
    expect(document.activeElement).toBe(reading());
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Capture an idea' })).toBeNull();
    // Capturing an idea goes back to where they're written.
    settle(() => useUi.setState((s) => ({ captureTick: s.captureTick + 1 })));
    expect(reading()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Capture an idea' }));
  });
});

describe('finding missions', () => {
  const some = () => [
    mission('idea', 'Speed up the checks', { dir: 'C:\\code\\shop', notes: `${'Some words before it. '.repeat(8)}The **release** waits for them.` }),
    mission('idea', 'Add a --json flag', { dir: 'C:\\code\\cli' }),
    mission('active', 'Write the release notes', { dir: 'C:\\code\\shop' }),
    ...Array.from({ length: 7 }, (_, i) => mission('done', `Release ${i}`, { dir: 'C:\\code\\cli' })),
  ];

  it('shows those that say it, with what they say around it', () => {
    show(some());
    const search = screen.getByRole('searchbox', { name: 'Search missions' });
    fireEvent.change(search, { target: { value: 'RELEASE' } });
    expect([cards('Ideas'), cards('In progress'), cards('Done').length]).toEqual([['Speed up the checks'], ['Write the release notes'], 7]);
    const line = card('Speed up the checks').querySelector('.msn-notes')!;
    expect(line.textContent).toMatch(/^….*The release waits for them\.$/);
    expect(line.querySelector('mark')?.textContent).toBe('release');
    // Enter reads the first; the search stays.
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(readTitle()).toBe('Speed up the checks');

    fireEvent.change(search, { target: { value: 'nothing says this' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show all missions' }));
    expect(cards('Ideas')).toHaveLength(2);
  });

  it('shows one folder’s, and files what you capture there', async () => {
    show(some());
    fireEvent.click(screen.getByRole('button', { name: 'Show missions of: All folders' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /shop/ }));
    expect([cards('Ideas'), cards('In progress'), cards('Done')]).toEqual([['Speed up the checks'], ['Write the release notes'], []]);
    vi.mocked(act).mockResolvedValue(99);
    const box = screen.getByRole('textbox', { name: 'Capture an idea' });
    fireEvent.change(box, { target: { value: 'Add a gift note' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(act).toHaveBeenCalledWith({ type: 'missionSetDir', id: 99, dir: 'C:\\code\\shop' }));
    // Back on the page later, that's still where they go.
    cleanup();
    show(some());
    expect(screen.getByRole('button', { name: 'Folder for new ideas: shop' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show missions of: shop' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'All folders' }));
    expect(cards('Ideas')).toHaveLength(2);
  });

  it('puts one dropped at the end after the last that’s shown', async () => {
    const [a, b, hidden, c] = [mission('idea', 'Red one'), mission('idea', 'Red two'), mission('idea', 'Blue'), mission('active', 'Red three')];
    show([a, b, hidden, c, ...some().slice(3)]);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search missions' }), { target: { value: 'red' } });
    under = column('Ideas');
    const drop = (title: string) => {
      fireEvent.pointerDown(card(title), { button: 0, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(window, { clientX: 20, clientY: 900 });
      fireEvent.pointerUp(window, { clientX: 20, clientY: 900 });
    };
    drop('Red one');
    drop('Red three');
    expect(await asked(2)).toEqual([
      { type: 'missionMove', id: a.id, before: hidden.id },
      { type: 'missionMove', id: c.id, before: hidden.id, status: 'idea' },
    ]);
  });
});

describe('the board in order', () => {
  const [shop, api] = ['C:\\code\\shop', 'C:\\code\\api'];
  const heads = () => screen.getAllByRole('button').filter((b) => b.classList.contains('msn-grp-name'));
  const head = (name: string) => heads().find((b) => b.querySelector('.ellipsis')?.textContent === name)!;
  const pick = (name: string | RegExp) => fireEvent.click(screen.getByRole('menuitem', { name }));
  const drag = (title: string, over: Element) => {
    under = over;
    fireEvent.pointerDown(card(title), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 20, clientY: 900 });
    const marked = document.querySelector('.msn-grp.drop .ellipsis')?.textContent;
    fireEvent.pointerUp(window, { clientX: 20, clientY: 900 });
    return marked;
  };

  it('has ideas under their project, and folds away the ones you’re not at', () => {
    const all = [mission('idea', 'A', { dir: shop }), mission('idea', 'B'), mission('idea', 'C', { dir: 'c:/code/shop/' }), mission('idea', 'D', { dir: api }), mission('active', 'E', { dir: shop })];
    show(all);
    expect(heads().map((b) => b.textContent)).toEqual(['No folder1', 'api1', 'shop2']);
    expect(cards('Ideas')).toEqual(['B', 'D', 'A', 'C']);
    // It's said once, above them.
    expect(within(card('A')).queryByRole('button', { name: 'Folder: shop' })).toBeNull();
    expect(within(card('E')).getByRole('button', { name: 'Folder: shop' })).toBeTruthy();

    fireEvent.click(head('api'));
    expect(cards('Ideas')).toEqual(['B', 'A', 'C']);
    cleanup();
    show(all);
    expect(cards('Ideas')).toEqual(['B', 'A', 'C']);
    // The next one is the next that's shown.
    fireEvent.click(card('B'));
    expect(within(reading()!).getByText('1 of 3')).toBeTruthy();
    fireEvent.keyDown(reading()!, { key: 'ArrowDown', altKey: true });
    expect(readTitle()).toBe('A');
    // One that's folded away comes out when it's asked for.
    settle(() => useUi.setState({ revealMission: all[3].id }));
    expect([readTitle(), cards('Ideas')]).toEqual(['D', ['B', 'D', 'A', 'C']]);
    // With one project's shown there are no groups, nor what the menu was opened from: the keyboard is with the mission.
    const more = screen.getByRole('button', { name: 'More for api' });
    more.focus();
    fireEvent.click(more);
    pick('Show only these');
    expect(cards('Ideas')).toEqual(['D']);
    expect(document.activeElement).toBe(reading());
    fireEvent.click(screen.getByRole('button', { name: 'Show missions of: api' }));
    pick('All folders');
    expect(cards('Ideas')).toHaveLength(4);
  });

  it('moves an idea to another project by dropping it there, and back', async () => {
    const [a, b, c, d] = [mission('idea', 'A', { dir: shop }), mission('idea', 'B', { dir: api }), mission('active', 'C', { dir: api }), mission('idea', 'D', { dir: api })];
    show([b, a, c, d]);
    const group = (name: string) => head(name).closest('.msn-grp')!;
    expect(drag('B', group('shop'))).toBe('shop');
    // After the last one there, wherever that is among them all.
    expect(await asked()).toEqual([{ type: 'missionSetDir', id: b.id, dir: shop }, { type: 'missionMove', id: b.id, before: c.id }]);
    settle(() => runToastAction(useUi.getState().toasts.at(-1)?.action?.[1]));
    expect(act).toHaveBeenLastCalledWith({ type: 'missionSetDir', id: b.id, dir: api });
    // In its own it's only put elsewhere, and over none it goes to its own.
    vi.mocked(act).mockClear();
    expect(drag('A', group('shop'))).toBeUndefined();
    expect(drag('B', column('Ideas'))).toBeUndefined();
    expect(act).not.toHaveBeenCalled();
    drag('C', column('Ideas'));
    expect(await asked()).toEqual([{ type: 'missionMove', id: c.id, before: null, status: 'idea' }]);
  });

  it('shows what has a tag, and puts ideas together by them', async () => {
    const a = mission('idea', 'A', { tags: ['ci', 'docs'] });
    show([a, mission('idea', 'B', { tags: ['docs'] }), mission('idea', 'C'), mission('active', 'D', { tags: ['ci'] }), mission('done', 'E'), mission('done', 'F')]);
    const tag = (title: string, name: string) => within(card(title)).getByRole('button', { name });
    fireEvent.click(tag('A', '#ci'));
    expect([cards('Ideas'), cards('In progress')]).toEqual([['A'], ['D']]);
    expect(tag('A', '#ci').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(tag('A', '#ci'));
    expect(cards('Ideas')).toEqual(['A', 'B', 'C']);

    fireEvent.click(screen.getByRole('button', { name: 'Show missions of: All folders' }));
    pick('Group ideas by');
    pick('Tag');
    expect(heads().map((x) => x.textContent)).toEqual(['No tag1', '#docs2']);
    expect(within(card('B')).queryByRole('button', { name: '#docs' })).toBeNull();
    // It's in that group for its tag, so that's what changes.
    expect(drag('A', head('No tag').closest('.msn-grp')!)).toBe('No tag');
    expect(await asked()).toContainEqual({ type: 'missionSetTags', id: a.id, tags: [] });
    drag('C', head('#docs').closest('.msn-grp')!);
    expect(act).toHaveBeenCalledWith(expect.objectContaining({ type: 'missionSetTags', tags: ['docs'] }));
  });

  it('keeps the keyboard in a card that goes to another group', () => {
    const [a, b] = [mission('idea', 'A', { dir: shop }), mission('idea', 'B', { dir: api })];
    show([a, b, mission('idea', 'C', { dir: api })]);
    card('B').focus();
    settle(() => useUi.setState({ missions: [a, { ...b, dir: shop }, useUi.getState().missions[2]] }));
    expect(document.activeElement).toBe(card('B'));
    expect(card('B').closest('.msn-grp')).toBe(head('shop').closest('.msn-grp'));
    // Elsewhere by then, it stays there.
    const box = screen.getByRole('textbox', { name: 'Capture an idea' });
    box.focus();
    settle(() => useUi.setState({ missions: [a, b, useUi.getState().missions[2]] }));
    expect(document.activeElement).toBe(box);
    // Nowhere is elsewhere too: the list doesn't jump back to the card.
    card('B').focus();
    settle(() => card('B').blur());
    settle(() => useUi.setState({ missions: [a, { ...b, dir: shop }, useUi.getState().missions[2]] }));
    expect(document.activeElement).toBe(document.body);
  });

  it('changes a mission’s tags where it’s read', async () => {
    const m = mission('idea', 'A', { tags: ['ci'] });
    show([m, mission('idea', 'B', { tags: ['docs'] })]);
    fireEvent.click(card('A'));
    const menu = () => fireEvent.click(within(reading()!).getByRole('button', { name: 'Tags' }));
    menu();
    pick('#docs');
    expect(act).toHaveBeenLastCalledWith({ type: 'missionTag', id: m.id, tag: 'docs', on: true });
    menu();
    pick('#ci');
    expect(act).toHaveBeenLastCalledWith({ type: 'missionTag', id: m.id, tag: 'ci', on: false });
    menu();
    pick('New tag…');
    const box = screen.getByRole('textbox', { name: 'New tag' });
    expect(document.activeElement).toBe(box);
    // The next can follow before the page has the first: it doesn't take that one's place.
    for (const value of ['Release checks', 'ui']) {
      fireEvent.change(box, { target: { value } });
      fireEvent.keyDown(box, { key: 'Enter' });
      expect(act).toHaveBeenLastCalledWith({ type: 'missionTag', id: m.id, tag: value, on: true });
    }
    // Esc leaves the box, not the mission: the keyboard is back where it was.
    vi.mocked(act).mockClear();
    fireEvent.change(box, { target: { value: 'nope' } });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect([screen.queryByRole('textbox', { name: 'New tag' }), readTitle()]).toEqual([null, 'A']);
    expect(act).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(within(reading()!).getByRole('button', { name: 'Tags' }));
  });

  it('has Copilot put it in order, says what it did, and takes it back', () => {
    show([mission('idea', 'A'), mission('idea', 'B')]);
    const say = (organizer: Partial<OrganizerDto>) => settle(() => useUi.setState({ organizer: { ...nothing, ...organizer } }));
    const organize = screen.getByRole('button', { name: 'Organize' });
    fireEvent.click(organize);
    expect(act).toHaveBeenLastCalledWith({ type: 'missionsOrganize' });
    say({ reading: 2 });
    expect(screen.getByRole('status').textContent).toMatch(/^Copilot is reading 2 missions/);
    fireEvent.click(organize);
    expect(act).toHaveBeenCalledTimes(1);
    say({ report: { id: 4, filed: 2, tagged: 2, left: 0, asked: true } });
    expect(screen.getByRole('status').textContent).toMatch(/^Copilot filed and tagged 2 missions\./);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(act).toHaveBeenLastCalledWith({ type: 'missionsUndo', id: 4 });
    const dismiss = () => {
      const button = screen.getByRole('button', { name: 'Dismiss' });
      button.focus();
      fireEvent.click(button);
      expect(act).toHaveBeenLastCalledWith({ type: 'missionsSeen', id: 4 });
      say({});
    };
    // The keyboard stays on the page when that goes, with the mission being read if there's one.
    dismiss();
    expect(document.activeElement?.classList.contains('pg-missions')).toBe(true);
    say({ report: { id: 4, filed: 2, tagged: 2, left: 0, asked: true } });
    fireEvent.click(card('A'));
    dismiss();
    expect(document.activeElement).toBe(reading());
  });

  it('opens a session to check what’s still needed, with what it’s asked still to send', async () => {
    show([mission('idea', 'A', { dir: shop }), mission('idea', 'B', { dir: shop })]);
    vi.mocked(newAgent).mockResolvedValue(9);
    fireEvent.click(screen.getByRole('button', { name: 'More ways to organize' }));
    pick('Check what’s still needed in shop…');
    await waitFor(() => expect(useUi.getState().drafts[9]).toContain(`(folder: ${shop})`));
    expect(newAgent).toHaveBeenCalledWith(shop);
    expect(act).not.toHaveBeenCalled();
    useUi.setState({ drafts: {} });
  });

  it('asks about ideas that look like the same work, and shows the one they become', async () => {
    const [a, b] = [mission('idea', 'A', { notes: 'Old' }), mission('idea', 'B', { dir: shop })];
    show([a, b]);
    const same = [{ id: 7, missions: [b.id, a.id], title: 'A and B', why: 'Both do it.' }];
    settle(() => useUi.setState({ organizer: { ...nothing, same } }));
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(readTitle()).toBe('B');
    const asks = () => screen.queryByRole('complementary', { name: 'The same work as another mission' });
    expect(asks()?.textContent).toContain('Both do it.');
    fireEvent.click(within(asks()!).getByRole('button', { name: 'A' }));
    expect(readTitle()).toBe('A');
    const keep = within(asks()!).getByRole('button', { name: 'Keep both' });
    keep.focus();
    fireEvent.click(keep);
    expect(act).toHaveBeenLastCalledWith({ type: 'missionsKeepApart', same: 7 });
    // The question goes, and the keyboard stays with the mission: Esc closes that, not the page.
    settle(() => useUi.setState({ organizer: nothing }));
    expect(document.activeElement).toBe(reading());
    settle(() => useUi.setState({ organizer: { ...nothing, same } }));

    // Written in a moment ago: what they become doesn't say that alone.
    fireEvent.keyDown(reading()!, { key: 'F2' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Notes' }), { target: { value: 'New' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Notes' }), { key: 'Enter', ctrlKey: true });
    vi.mocked(act).mockImplementation((async (action: { type: string }) => {
      if (action.type === 'missionEdit') settle(() => useUi.setState({ missions: [{ ...a, notes: 'New' }, b] }));
      if (action.type !== 'missionsCombine') return null;
      useUi.setState({ missions: [{ ...b, title: 'A and B', notes: 'All of it' }], organizer: nothing });
      return b.id;
    }) as typeof act);
    fireEvent.click(within(asks()!).getByRole('button', { name: 'Combine' }));
    await waitFor(() => expect(readTitle()).toBe('A and B'));
    expect(vi.mocked(act).mock.calls.slice(-2).map(([x]) => x.type)).toEqual(['missionEdit', 'missionsCombine']);
    expect(reading()!.textContent).toContain('All of it');
    expect(asks()).toBeNull();
  });

  it('combines two by hand, and what was just written in one is not shown over what they became', async () => {
    const [a, b] = [mission('idea', 'A', { dir: shop, notes: 'Old' }), mission('idea', 'B', { dir: shop })];
    show([mission('idea', 'Private', { private: true }), a, b, mission('idea', 'C')]);
    fireEvent.click(card('A'));
    fireEvent.keyDown(reading()!, { key: 'F2' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Notes' }), { target: { value: 'New' } });
    vi.mocked(act).mockImplementation((async (action: { type: string }) => {
      if (action.type !== 'missionsCombine') return null;
      settle(() => useUi.setState({ missions: [{ ...a, notes: 'New and B' }] }));
      return a.id;
    }) as typeof act);
    fireEvent.contextMenu(card('A'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Combine with' }));
    // Its project's first.
    expect(within(document.querySelector<HTMLElement>('.menu-sub')!).getAllByRole('menuitem').map((x) => x.textContent)).toEqual(['B', 'C']);
    pick('B');
    await waitFor(() => expect(act).toHaveBeenLastCalledWith({ type: 'missionsCombine', ids: [a.id, b.id], title: 'A' }));
    await waitFor(() => expect(reading()?.textContent).toContain('New and B'));
  });

  it('lets nothing be written over what combined missions say, however late the page hears of it', async () => {
    const [a, b] = [mission('idea', 'A', { dir: shop, notes: '- [ ] One' }), mission('idea', 'B', { dir: shop, notes: 'Two' })];
    show([a, b]);
    fireEvent.click(card('A'));
    // A phone's answer comes first, and what's new on the board after it.
    let answer: (id: number) => void = () => {};
    vi.mocked(act).mockImplementation(((action: { type: string }) => (action.type === 'missionsCombine' ? new Promise<number>((r) => { answer = r; }) : Promise.resolve(null))) as unknown as typeof act);
    const combine = () => {
      fireEvent.contextMenu(card('A'));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Combine with' }));
      pick('B');
    };
    combine();
    await waitFor(() => expect(act).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'missionsCombine' })));
    // Again, for want of an answer: that would only say that B is gone.
    combine();
    const tick = () => fireEvent.click(within(reading()!).getByRole('checkbox'));
    tick();
    await settle(async () => answer(a.id));
    tick();
    await settle(() => new Promise((r) => setTimeout(r, 20)));
    settle(() => useUi.setState({ missions: [{ ...a, notes: '- [ ] One\n\n## B\n\nTwo' }] }));
    await waitFor(() => expect(reading()!.textContent).toContain('Two'));
    expect(vi.mocked(act).mock.calls.map(([x]) => x.type)).toEqual(['missionsCombine']);
    // From then on it can be.
    tick();
    await waitFor(() => expect(act).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'missionEdit', id: a.id, title: 'A', notes: '- [x] One\n\n## B\n\nTwo' })));
  });

  it('says of what an incognito session came up with that it stays here', () => {
    show([mission('idea', 'A', { private: true }), mission('idea', 'B')]);
    const said = () => !!within(reading()!).queryByText('Incognito');
    fireEvent.click(card('A'));
    expect(said()).toBe(true);
    fireEvent.click(card('B'));
    expect(said()).toBe(false);
  });

  it('marks what agents added since you were last here, until it’s read', () => {
    const now = Math.floor(Date.now() / 1000);
    const [old, mine] = [mission('idea', 'Old', { fromAgent: true, created: now - 100 }), mission('idea', 'Mine', { created: now })];
    const news = () => screen.queryAllByRole('img', { name: 'New' }).map((x) => x.closest('[data-msn-card]')?.getAttribute('aria-label'));
    // The first visit: nothing's new, or everything would be.
    show([old]);
    expect(news()).toEqual([]);
    cleanup();
    show([mission('idea', 'Newer', { fromAgent: true, created: now - 10 }), old, mine]);
    expect(news()).toEqual(['Newer']);
    fireEvent.click(card('Newer'));
    expect(news()).toEqual([]);
  });
});
