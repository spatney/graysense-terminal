import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, newSession } from '../lib/api';
import { openOverlay, useUi } from '../lib/store';
import type { AppDto, BayDto } from '../lib/types';
import { Overlays, parseQuery, rankCommands, recentCommands } from './Overlays';

vi.mock('../lib/api', async (original) => ({ ...(await original<typeof import('../lib/api')>()), act: vi.fn(), newSession: vi.fn(), search: vi.fn(async () => []) }));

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