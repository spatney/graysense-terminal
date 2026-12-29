import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, newSession, openSession, revealMission, showMemory } from '../lib/api';
import { openOverlay, useUi } from '../lib/store';
import type { AppDto, BayDto, MemoryDto, MissionDto, PastSessionDto, Settings } from '../lib/types';
import { NextUp } from './NextUp';
import { Overlays, parseQuery, rankCommands, recentCommands } from './Overlays';

vi.mock('../lib/api', async (original) => ({
  ...(await original<typeof import('../lib/api')>()),
  act: vi.fn(), newSession: vi.fn(), openSession: vi.fn(), revealMission: vi.fn(), showMemory: vi.fn(), search: vi.fn(async () => []),
}));

const titles = () => Array.from(document.querySelectorAll('.finder-item .finder-item-title')).map((t) => t.textContent);
const bar = () => screen.getByRole('textbox', { name: 'Search or run a command' });

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  useUi.setState({ overlay: null });
});

describe('the command bar', () => {
  it('reads what a query asks for from its first character', () => {
    expect(parseQuery('> new')).toEqual({ mode: 'commands', q: 'new' });
    expect(parseQuery('@api')).toEqual({ mode: 'sessions', q: 'api' });
    expect(parseQuery('#main.rs')).toEqual({ mode: 'files', q: 'main.rs' });
    expect(parseQuery(' fix the build ')).toEqual({ mode: 'all', q: 'fix the build' });
  });

  it('puts commands run lately ahead of others that match about as well', () => {
    const cmd = (id: string, label: string) => ({ id, label, icon: 'x', group: 'Start', run: () => {} });
    const all = [cmd('term', 'New terminal'), cmd('new', 'New session')];
    expect(rankCommands(all, 'new', []).map((c) => c.id)).toEqual(['term', 'new']);
    expect(rankCommands(all, 'new', ['new']).map((c) => c.id)).toEqual(['new', 'term']);
  });

  it('opens with > for commands, recent first, and remembers what you run', () => {
    useUi.setState({ app: { focused: null } as unknown as AppDto, bays: [] as BayDto[], transcripts: {} });
    localStorage.setItem('gs-recent-commands', JSON.stringify(['term']));
    openOverlay({ kind: 'palette' });
    render(<Overlays />);
    expect(bar()).toHaveProperty('value', '> ');
    expect(titles()[0]).toBe('New terminal');
    fireEvent.change(bar(), { target: { value: '> new session' } });
    fireEvent.keyDown(bar(), { key: 'Enter' });
    expect(newSession).toHaveBeenCalled();
    expect(recentCommands()).toEqual(['new', 'term']);
  });

  it('switches search modes without losing the query or keyboard focus', () => {
    useUi.setState({ app: { focused: null } as AppDto, bays: [], transcripts: {} });
    openOverlay({ kind: 'search' });
    render(<Overlays />);
    fireEvent.change(bar(), { target: { value: '@ new' } });
    expect(screen.getByRole('button', { name: 'Sessions', pressed: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    expect(document.activeElement).toBe(bar());
    expect(bar()).toHaveProperty('value', '> new');
    expect(titles()).toContain('New session');
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(bar()).toHaveProperty('value', 'new');
  });
});

it('finds missions by what they say, and opens them', () => {
  const found = (id: number, title: string, notes = ''): MissionDto => ({ id, status: 'idea', title, dir: 'C:\\code\\shop', created: 10, notes, sessionId: null, fromAgent: false, bay: null });
  useUi.setState({ app: { focused: null } as AppDto, bays: [], transcripts: {}, missions: [found(1, 'Add a gift note'), found(2, 'Round once', 'Every total in the cart.'), found(3, 'Tidy the cart')] });
  openOverlay({ kind: 'search' });
  render(<Overlays />);
  fireEvent.change(bar(), { target: { value: 'cart' } });
  expect(titles().slice(0, 2)).toEqual(['Tidy the cart', 'Round once']);
  fireEvent.click(screen.getByText('Round once'));
  expect(revealMission).toHaveBeenCalledWith(2);
  useUi.setState({ missions: [] });
});

describe('Next up', () => {
  const session = (id: string, title: string): PastSessionDto => ({ id, title, modified: '', modifiedTs: 0, external: false, folder: null, openBay: null, pinned: false });
  const step = (id: number, session: string, next: string, stale = false) => ({
    id, kind: 'episode', state: 'active', next, stale, created: id, sources: [{ session, title: null, quote: null, at: id }],
  }) as MemoryDto;
  const mission: MissionDto = { id: 2, status: 'review', title: 'Tidy the workspace', dir: 'C:\\work', created: 10, notes: '', sessionId: 'a', fromAgent: false, bay: null };

  function show(enabled = true) {
    useUi.setState({
      app: null, bays: [], settings: { 'memory.enabled': enabled } as Settings, missions: [mission, { ...mission, id: 3, title: 'Check copy', sessionId: null }],
      sessions: { loaded: true, items: [session('a', 'Layout'), session('b', 'Dark mode'), session('c', 'Old work')] },
      memory: {
        ...useUi.getState().memory,
        memories: [step(1, 'a', 'Already in review'), step(2, 'b', 'Try the installer'), step(3, 'c', 'Old task', true), step(4, 'gone', 'Unknown session'), { ...step(5, 'b', 'Not accepted'), state: 'pending' }],
      },
    });
    render(<><NextUp /><Overlays /></>);
  }

  afterEach(() => {
    useUi.setState({ settings: null, missions: [], sessions: { loaded: false, items: [] }, savedDraftSessions: [], memory: { ...useUi.getState().memory, memories: [] } });
    vi.clearAllMocks();
  });

  it('puts reviews first and resumes a known unfinished session from search without sending', () => {
    show();
    expect(titles()).toEqual(['Tidy the workspace', 'Check copy', 'Memory suggestions']);
    fireEvent.click(screen.getByRole('button', { name: 'See all 4' }));
    expect(bar()).toHaveProperty('value', '! ');
    fireEvent.change(bar(), { target: { value: '! dark' } });
    expect(document.querySelector('.finder-list')?.textContent).not.toContain('Tidy the workspace');
    fireEvent.change(bar(), { target: { value: '! installer dark' } });
    expect(screen.getByText('Try the installer')).toBeTruthy();
    fireEvent.keyDown(bar(), { key: 'Enter' });
    expect(openSession).toHaveBeenCalledExactlyOnceWith('b', true);
    expect(act).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Check copy'));
    expect(revealMission).toHaveBeenCalledWith(3);
    fireEvent.click(screen.getByText('Memory suggestions'));
    expect(showMemory).toHaveBeenCalledWith('review');
  });

  it('leaves out handoffs and memory decisions when memory is off', () => {
    show(false);
    expect(titles()).toEqual(['Tidy the workspace', 'Check copy']);
  });

  it('recovers a closed session draft even with memory off, without showing the draft text', () => {
    useUi.setState({ savedDraftSessions: ['removed', 'b'] });
    show(false);
    fireEvent.click(screen.getByText('Unsent draft'));
    expect(openSession).toHaveBeenCalledExactlyOnceWith('b');
  });
});

describe('the workspaces dialog', () => {
  const show = () => {
    useUi.setState({ app: { workspaces: [{ name: 'Web', bays: 3 }] } as unknown as AppDto, bays: [{ id: 1 }] as BayDto[] });
    openOverlay({ kind: 'workspaces', save: true });
    render(<Overlays />);
  };

  it('says when saving would replace a workspace of the same name', () => {
    show();
    const name = screen.getByRole('textbox', { name: 'Workspace name' });
    expect(document.activeElement).toBe(name);
    fireEvent.change(name, { target: { value: 'api' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
    fireEvent.change(name, { target: { value: ' web ' } });
    expect(screen.getByRole('button', { name: 'Replace' })).toBeTruthy();
    expect(screen.getByText('Replaces the saved Web.')).toBeTruthy();
  });

  it('leaves a rename with Esc, keeping the dialog open', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Rename Web' }));
    const field = screen.getByRole('textbox', { name: 'New name for Web' });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'New name for Web' })).toBeNull();
    expect(useUi.getState().overlay?.kind).toBe('workspaces');
  });
});

describe('sending to several models', () => {
  it('takes two to four models, says what they cost, and sends the message to each', async () => {
    const models = ['a', 'b', 'c', 'd', 'e'].map((id, i) => ({ id, name: `Model ${id.toUpperCase()}`, multiplier: i === 0 ? 0 : 1, category: null, efforts: [], defaultEffort: null, contexts: [] }));
    useUi.setState({ app: { models } as unknown as AppDto, bays: [{ id: 3, cwd: 'C:\\code', agent: { model: 'a', deferred: true } }] as unknown as BayDto[], transcripts: {}, drafts: { 3: 'Fix it' } });
    vi.mocked(act).mockResolvedValue(null);
    openOverlay({ kind: 'compare', bay: 3, text: 'Fix it' });
    render(<Overlays />);
    // The session's own model is picked to start with: one more is needed.
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
    for (const n of ['B', 'C', 'D']) fireEvent.click(screen.getByRole('checkbox', { name: `Model ${n}, 1×` }));
    expect(screen.getByRole('checkbox', { name: 'Model E, 1×' })).toHaveProperty('disabled', true);
    expect(screen.getByText('About 3 premium requests for this message.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send to 4 models' }));
    await waitFor(() => expect(useUi.getState().overlay).toBeNull());
    expect(act).toHaveBeenCalledWith({ type: 'compare', bay: 3, text: 'Fix it', models: ['a', 'b', 'c', 'd'], worktrees: false });
    expect(useUi.getState().drafts[3]).toBe('');
  });
});