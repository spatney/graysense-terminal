import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act as request, cleanupWorktree, closeBay, goTo, openBeside, worktreeDetails, worktreeList } from '../lib/api';
import { topBays } from '../lib/bays';
import { useUi } from '../lib/store';
import type { AppDto, BayDto, PastSessionDto, Settings } from '../lib/types';
import { ProjectCopies } from './ProjectCopies';
import { buildEntries, SessionList } from './SessionList';

vi.mock('../lib/api', () => ({ act: vi.fn(), closeBay: vi.fn(), closePage: vi.fn(), closePane: vi.fn(), focusBay: vi.fn(), goTo: vi.fn(), newShell: vi.fn(), openBeside: vi.fn(), cleanupWorktree: vi.fn(), worktreeList: vi.fn(), worktreeDetails: vi.fn() }));

const idle = { kind: 'idle', label: 'Ready', detail: null, busy: false, attention: false };
const agent = (id: number, title: string, sessionId: string | null = null) =>
  ({ id, kind: 'agent', title, cwd: `C:\\${title}`, folder: title, shell: null, owner: null, agent: { sessionId, status: idle, deferred: false, incognito: false, pending: 0, compare: null, worktree: null } }) as unknown as BayDto;
const terminal = (id: number, owner: number | null = null) => ({ id, kind: 'shell', title: 'pwsh', cwd: 'C:\\code\\tidy', folder: 'tidy', shell: null, owner, agent: null }) as BayDto;
const now = new Date(2026, 11, 11, 15);
const past = (id: string, title: string, daysAgo: number, pinned = false) => ({ id, title, modified: '', modifiedTs: now.getTime() / 1000 - daysAgo * 86400, pinned, external: false, folder: null, openBay: null }) as PastSessionDto;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the sidebar’s sessions', () => {
  it('groups kept copies, reopens a copy for review and only offers cleanup when it is unused', async () => {
    const copy = (id: string) => ({ id, repo: 'C:\\app', branch: `graysense/${id}`, baseBranch: 'main', path: `C:\\app.worktrees\\${id}` });
    const term = { ...terminal(1), cwd: 'c:/APP.worktrees/in-use/src' };
    useUi.setState({ bays: [term], sessions: { loaded: true, items: [] }, overlay: null });
    vi.mocked(worktreeList).mockResolvedValue([copy('in-use'), copy('login'), copy('done')]);
    vi.mocked(worktreeDetails).mockImplementation(async (path) => ({
      files: path.endsWith('login') ? 2 : 0, partial: false, modified: 1, ahead: 0, ignored: false, unused: !path.endsWith('login'), bytes: 2048,
    }));
    vi.mocked(request).mockResolvedValueOnce(9);
    render(<ProjectCopies />);
    const remove = await screen.findByRole('button', { name: 'Clean up done' });
    expect(screen.getAllByText('Main project')).toHaveLength(1);
    expect(screen.getByText('Kept · 2 files changed')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Clean up/ })).toHaveLength(1);
    fireEvent.click(remove);
    expect(useUi.getState().overlay?.kind).toBe('confirm');
    expect(cleanupWorktree).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Review login' }));
    await waitFor(() => expect(useUi.getState().overlay).toEqual({ kind: 'worktree', bay: 9 }));
    expect(request).toHaveBeenCalledWith({ type: 'openWorktree', path: copy('login').path, id: 'login' });
    expect(goTo).toHaveBeenCalledWith(9);
    useUi.setState({ overlay: null });
  });

  it('lists what’s open (sessions and terminals of their own), then pinned ones, then the rest by date, each once', () => {
    const bays = [agent(1, 'Fix login', 's1'), terminal(2), terminal(3, 1)];
    const items = [past('s1', 'Fix login', 0), past('s2', 'Release checklist', 3, true), past('s3', 'Sync is slow', 0), past('s4', 'Docs dark mode', 1), past('s5', 'Installer', 4)];
    expect(buildEntries(items, topBays(bays), now).map((e) => e.key)).toEqual(['h:open', 'b:1', 'b:2', 'h:pinned', 's:s2', 'h:Today', 's:s3', 'h:Yesterday', 's:s4', 'h:Previous 7 days', 's:s5']);
  });

  it('hides CLI history and its date headings, but keeps open and pinned sessions', () => {
    const cli = { ...past('cli', 'CLI task', 0), external: true };
    const items = [cli, { ...cli, id: 'open' }, { ...cli, id: 'pin', pinned: true }, past('local', 'Graysense task', 1)];
    const open = [agent(1, 'Open task', 'open')];
    expect(buildEntries(items, open, now).map((e) => e.key)).toEqual(['h:open', 'b:1', 'h:pinned', 's:pin', 'h:Yesterday', 's:local']);
    expect(buildEntries(items, open, now, true).map((e) => e.key)).toEqual(['h:open', 'b:1', 'h:pinned', 's:pin', 'h:Today', 's:cli', 'h:Yesterday', 's:local']);
  });

  it('switches an all-CLI history between the empty state and the original rows without reloading', () => {
    const items = [{ ...past('cli', 'CLI task', 0), external: true }];
    useUi.setState({ bays: [], settings: null, sessions: { loaded: true, items } });
    render(<SessionList />);
    expect(screen.getByText('Your conversations will appear here.')).toBeTruthy();
    act(() => useUi.setState({ settings: { show_cli_sessions: true } as Settings }));
    expect(screen.getByText('CLI task')).toBeTruthy();
    expect(screen.getByText('CLI')).toBeTruthy();
    act(() => useUi.setState({ settings: { show_cli_sessions: false } as Settings }));
    expect(screen.queryByText('CLI task')).toBeNull();
    expect(screen.getByText('Your conversations will appear here.')).toBeTruthy();
  });

  it('updates live rows without regrouping history, then regroups when a session opens or moves', () => {
    const modified = vi.fn(() => now.getTime() / 1000);
    const items = [{ ...past('s1', 'Past title', 0), get modifiedTs() { return modified(); } }];
    useUi.setState({ bays: [agent(1, 'Starting'), terminal(2)], sessions: { loaded: true, items } });
    render(<SessionList />);
    expect(screen.getByText('Past title')).toBeTruthy();
    modified.mockClear();
    act(() => useUi.setState({ bays: [agent(1, 'Writing'), terminal(2)] }));
    expect(screen.getByText('Writing')).toBeTruthy();
    expect(modified).not.toHaveBeenCalled();
    act(() => useUi.setState({ bays: [agent(1, 'Writing', 's1'), terminal(2)] }));
    expect(screen.queryByText('Past title')).toBeNull();
    act(() => useUi.setState({ bays: [terminal(2), agent(1, 'Writing', 's1')] }));
    expect(screen.getByText('Writing').closest('[data-ses-row]')?.getAttribute('data-ses-key')).toBe('b:1');
  });

  it('goes to a row on click, opens it to the side on Ctrl+click and closes it on a middle click', () => {
    useUi.setState({
      bays: [agent(1, 'Fix login'), terminal(2), terminal(3, 1)],
      app: { focused: 1, split: [], maximized: false, home: null } as unknown as AppDto,
      settings: null,
      sessions: { loaded: true, items: [] },
    });
    render(<SessionList />);
    const rows = screen.getAllByRole('button').filter((r) => r.hasAttribute('data-ses-row'));
    // A session's own terminal is in its drawer, not the list.
    expect(rows.map((r) => r.querySelector('.sb-title')?.textContent)).toEqual(['Fix login', 'pwsh']);
    expect(rows[0].classList.contains('on')).toBe(true);
    fireEvent.click(rows[1]);
    expect(goTo).toHaveBeenCalledWith(2);
    fireEvent.click(rows[1], { ctrlKey: true });
    expect(openBeside).toHaveBeenCalledWith(2);
    // The one in front can't open beside itself.
    fireEvent.click(rows[0], { ctrlKey: true });
    expect(openBeside).toHaveBeenCalledTimes(1);
    fireEvent(rows[1], new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    expect(closeBay).toHaveBeenCalledWith(2);
  });

  it('marks the sessions on screen side by side', () => {
    useUi.setState({
      bays: [agent(1, 'Fix login'), agent(2, 'Release notes'), agent(3, 'Docs')],
      app: { focused: 2, split: [1, 2], maximized: false, home: null } as unknown as AppDto,
      settings: null,
      sessions: { loaded: true, items: [] },
    });
    render(<SessionList />);
    const rows = screen.getAllByRole('button').filter((r) => r.hasAttribute('data-ses-row'));
    expect(rows.map((r) => ['on', 'shown'].filter((c) => r.classList.contains(c)).join(' '))).toEqual(['shown', 'on shown', '']);
  });
});
