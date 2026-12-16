import { act as settle, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from '../../lib/api';
import { useUi } from '../../lib/store';
import type { MissionDto, MissionStatus } from '../../lib/types';
import { PageNarrow } from '../PageHead';
import { MissionsPanel } from './MissionsPanel';

vi.mock('../../lib/api', async (original) => ({ ...(await original<typeof import('../../lib/api')>()), act: vi.fn() }));

let nextId = 1;
const mission = (status: MissionStatus, title: string): MissionDto => ({ id: nextId++, title, notes: '', dir: null, status, created: Math.floor(Date.now() / 1000) - 3600, sessionId: null, fromAgent: false, bay: null });

/** Show the page with these missions; returns a way to make it narrow (or wide) again. */
function show(missions: MissionDto[], narrow = false) {
  useUi.setState({ missions, bays: [], app: null });
  const page = (n: boolean) => (
    <PageNarrow.Provider value={n}>
      <MissionsPanel />
    </PageNarrow.Provider>
  );
  const { rerender } = render(page(narrow));
  return (n: boolean) => rerender(page(n));
}

const column = (name: string) => screen.getByRole('region', { name });
const cards = (name: string) => within(column(name)).queryAllByRole('group').map((c) => c.getAttribute('aria-label'));

/** What's under the pointer (jsdom lays nothing out). */
let under: Element | null = null;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  document.elementFromPoint = () => under;
  localStorage.clear();
  vi.mocked(act).mockReset().mockResolvedValue(null);
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  under = null;
  // Let the click a drag swallows through again.
  await new Promise((r) => setTimeout(r, 0));
});

describe('the missions page', () => {
  it('opens a collapsed column and goes straight to the requested mission', async () => {
    const review = mission('review', 'Check the installer');
    localStorage.setItem('gs-missions-collapsed', JSON.stringify(['review']));
    Element.prototype.scrollIntoView = vi.fn();
    useUi.setState({ revealMission: review.id });
    show([review], true);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('group', { name: review.title })));
    expect(useUi.getState().revealMission).toBeNull();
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

  it('moves a card to the column it’s dropped on, and hands it to the session it’s dropped on', () => {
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
    expect(act).toHaveBeenCalledWith({ type: 'missionStatus', id: idea.id, status: 'active' });
    const hint = /Drag an idea onto a session/;
    expect(screen.queryByText(hint)).not.toBeNull();

    // Handing one over is what the hint is about: done that, it goes.
    const row = document.body.appendChild(document.createElement('div'));
    row.setAttribute('data-bay-drop-row', '7');
    drag(row);
    drop();
    expect(act).toHaveBeenLastCalledWith({ type: 'missionDelegate', id: idea.id, bay: 7 });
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

    // One finished while the page is open comes first, though it was made before the rest.
    settle(() => useUi.setState({ missions: [...done, { ...late, status: 'done' }] }));
    expect(cards('Done')[0]).toBe('Tidy the downloads');
    expect(screen.getByRole('button', { name: 'Show all 8' })).toBeTruthy();
  });

  it('goes from card to card with the arrow keys, down a column and across', () => {
    show([mission('idea', 'A'), mission('idea', 'B'), mission('active', 'C'), mission('done', 'D')]);
    const card = (name: string) => screen.getByRole('group', { name });
    card('A').focus();
    fireEvent.keyDown(card('A'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(card('B'));
    fireEvent.keyDown(card('B'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(card('C'));
    // Ready for review has none: on to Done.
    fireEvent.keyDown(card('C'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(card('D'));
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
