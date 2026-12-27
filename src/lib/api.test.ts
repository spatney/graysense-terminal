import { invoke } from '@tauri-apps/api/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { changeFolder, changeSettings, closePane, detachShell, focusBay, learnsIn, newShell, openBeside, openSession, openWorkspace, openWorktreeTerminal, runInTerminal, setMode, setProjectLearning, showSettings, signInToCopilot, startInWorktree, toggleDrawer } from './api';
import { applyUpdate, useUi } from './store';
import type { AppDto, BayDto, Settings, UiUpdate } from './types';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

const off = (keys: string[]) => useUi.setState({ settings: { 'memory.no_learn_projects': keys } as Settings, toasts: [] });
const sent = () => vi.mocked(invoke).mock.calls.map((c) => (c[1] as { action: unknown }).action);

afterEach(() => {
  useUi.setState({ settings: null, toasts: [] });
  vi.mocked(invoke).mockClear();
});

describe('links into Settings', () => {
  it('open it at the category asked for, each time (a search on it gives way)', async () => {
    useUi.setState({ settings: { side_panel: 'hidden' } as Settings, settingsCat: 'appearance', settingsLink: 0 });
    await showSettings('sync');
    await showSettings('sync');
    expect(useUi.getState()).toMatchObject({ settingsCat: 'sync', settingsLink: 2 });
    expect(sent()).toContainEqual({ type: 'setSide', panel: 'settings' });
  });
});

describe('learning per project', () => {
  it('turns learning off in one project, keeping the others, and offers to undo it', async () => {
    off(['c:\\client']);
    expect(learnsIn(useUi.getState().settings, 'c:\\code\\app')).toBe(true);
    await setProjectLearning('c:\\code\\app', false, 'app');
    expect(sent()).toEqual([{ type: 'setSettings', changes: { 'memory.no_learn_projects': ['c:\\client', 'c:\\code\\app'] } }]);
    const [t] = useUi.getState().toasts;
    expect(t.text).toContain("won't learn from app");
    expect(t.action).toEqual(['Undo', { type: 'setSettings', changes: { 'memory.no_learn_projects': ['c:\\client'] } }]);
  });

  it('turns it back on quietly from the panel', async () => {
    off(['c:\\client', 'c:\\code\\app']);
    expect(learnsIn(useUi.getState().settings, 'c:\\code\\app')).toBe(false);
    await setProjectLearning('c:\\code\\app', true);
    expect(sent()).toEqual([{ type: 'setSettings', changes: { 'memory.no_learn_projects': ['c:\\client'] } }]);
    expect(useUi.getState().toasts).toEqual([]);
  });
});

describe('choosing a folder on the home screen', () => {
  afterEach(() => useUi.setState({ drafts: {}, focusTick: {} }));

  it('carries the draft into the new session without sending it', async () => {
    useUi.setState({ drafts: { 0: 'review the import' }, focusTick: {} });
    vi.mocked(invoke).mockResolvedValueOnce(7);
    await changeFolder(null, 'C:\\work');
    expect(sent()).toEqual([{ type: 'newAgent', dir: 'C:\\work', worktree: false }]);
    expect(useUi.getState()).toMatchObject({ drafts: { 7: 'review the import' }, focusTick: { 7: 1 } });
    expect(useUi.getState().drafts[0]).toBeUndefined();
  });

  it('keeps the draft at home if the folder cannot be opened', async () => {
    useUi.setState({ drafts: { 0: 'review the import' } });
    vi.mocked(invoke).mockRejectedValueOnce('Folder unavailable');
    await changeFolder(null, 'C:\\missing');
    expect(useUi.getState().drafts).toEqual({ 0: 'review the import' });
    expect(useUi.getState().toasts.map((t) => t.text)).toEqual(['Folder unavailable']);
  });
});

describe('starting over in a worktree', () => {
  it('gives the message being written to the session that takes its place', async () => {
    useUi.setState({ drafts: { 4: 'fix the login flow', 5: 'something else' }, focusTick: {} });
    vi.mocked(invoke).mockResolvedValueOnce(9);
    await startInWorktree(4);
    expect(sent()).toEqual([{ type: 'startInWorktree', bay: 4 }]);
    expect(useUi.getState().drafts).toEqual({ 5: 'something else', 9: 'fix the login flow' });
    expect(useUi.getState().focusTick).toEqual({ 9: 1 });
  });

  it('keeps it where it is when the session can’t start over', async () => {
    useUi.setState({ drafts: { 4: 'fix the login flow' }, focusTick: {} });
    vi.mocked(invoke).mockRejectedValueOnce('This session has started already: fork it into a worktree instead.');
    await startInWorktree(4);
    expect(useUi.getState().drafts).toEqual({ 4: 'fix the login flow' });
    expect(useUi.getState().toasts.map((t) => t.text)).toEqual(['This session has started already: fork it into a worktree instead.']);
  });
});

describe('changes shown before the core confirms them', () => {
  const focused = () => useUi.getState().app?.focused;
  const update = (seq: number, focus: number) => applyUpdate({ seq, app: { focused: focus } as AppDto } as UiUpdate);

  afterEach(() => useUi.setState({ app: null, bays: [] }));

  it('goes to a bay at once, and back if the core can’t', async () => {
    update(1, 1);
    vi.mocked(invoke).mockRejectedValueOnce('That tab is closed.');
    const going = focusBay(2);
    expect(focused()).toBe(2);
    await going;
    expect(focused()).toBe(1);
  });

  it('isn’t taken back by an update from before, or by an earlier request failing', async () => {
    update(1, 1);
    let refuse!: (why: string) => void;
    vi.mocked(invoke).mockImplementationOnce(() => new Promise((_, no) => (refuse = no)));
    const first = focusBay(2);
    const second = focusBay(3);
    update(7, 1);
    expect(focused()).toBe(3);
    await second;
    refuse('That tab is closed.');
    await first;
    expect(focused()).toBe(3);
    // Once answered, the core decides again.
    update(8, 1);
    expect(focused()).toBe(1);
  });

  it('puts a mode or a setting back when the core says no', async () => {
    useUi.setState({ bays: [{ id: 4, kind: 'agent', agent: { mode: 'interactive' } } as BayDto], settings: { layout: 'grid', theme: 'graphite' } as unknown as Settings });
    vi.mocked(invoke).mockRejectedValueOnce('That agent is closed.').mockRejectedValueOnce('Invalid value for layout.');
    const mode = setMode(4, 'plan');
    const layout = changeSettings({ layout: 'columns' });
    expect([useUi.getState().bays[0].agent?.mode, useUi.getState().settings?.layout]).toEqual(['plan', 'columns']);
    await Promise.all([mode, layout]);
    expect([useUi.getState().bays[0].agent?.mode, useUi.getState().settings?.layout, useUi.getState().settings?.theme]).toEqual(['interactive', 'grid', 'graphite']);
  });
});

describe('switching to a saved workspace', () => {
  it('asks first while agents are working, and closes them only once you say so', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ working: 2 });
    await openWorkspace('Web', true);
    expect(sent()).toEqual([{ type: 'workspaceOpen', name: 'Web', replace: true }]);
    const o = useUi.getState().overlay;
    if (o?.kind !== 'confirm') throw new Error('expected a confirmation');
    expect(o.title).toBe('Switch to Web?');
    expect(o.body).toContain('2 agents are still working');
    o.onConfirm();
    expect(sent()[1]).toEqual({ type: 'workspaceOpen', name: 'Web', replace: true, confirmed: true });
    useUi.setState({ overlay: null });
  });

  it('just opens it when nothing is working', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(null);
    await openWorkspace('Web');
    expect(sent()).toEqual([{ type: 'workspaceOpen', name: 'Web', replace: false }]);
    expect(useUi.getState().overlay).toBeNull();
  });
});

describe('Copilot sign-in', () => {
  it('keeps setup open on failure and gets it out of the way of the sign-in terminal on success', async () => {
    useUi.setState({ overlay: { kind: 'setup' } });
    vi.mocked(invoke).mockRejectedValueOnce('No terminal.').mockResolvedValueOnce(9);
    await signInToCopilot();
    expect(useUi.getState().overlay?.kind).toBe('setup');
    await signInToCopilot();
    expect(sent()[1]).toEqual({ type: 'clientLogin' });
    expect(useUi.getState().overlay).toBeNull();
  });
});

describe('a session’s terminal (Ctrl+J)', () => {
  const session = { id: 1, kind: 'agent', owner: null, agent: {} } as BayDto;
  const terminal = { id: 9, kind: 'shell', owner: 1, agent: null } as BayDto;
  afterEach(() => useUi.setState({ bays: [], drawer: {}, termFocus: null, focusTick: {}, overlay: null, app: null, drafts: {} }));

  it('never starts a shell in the source while the copy is pending, even from New terminal', async () => {
    const worktree = { path: 'C:\\project', repo: 'C:\\project', branch: '', base: null, pending: true, busy: null };
    const pending = { ...session, cwd: worktree.repo, agent: { ...session.agent!, deferred: true, worktree } };
    useUi.setState({ app: { focused: 1 } as AppDto, bays: [pending], drawer: {}, drafts: { 1: 'not sent' } });
    await toggleDrawer(1);
    const drawer = useUi.getState().overlay;
    if (drawer?.kind !== 'confirm') throw new Error('expected checkout confirmation');
    expect(sent()).toEqual([]);
    vi.mocked(invoke).mockResolvedValueOnce(null);
    drawer.onConfirm();
    expect(sent()).toEqual([{ type: 'worktreeTerminal', bay: 1 }]);
    useUi.setState({ overlay: null });
    await newShell();
    expect(sent()).toHaveLength(1);
    const o = useUi.getState().overlay;
    if (o?.kind !== 'confirm') throw new Error('expected confirmation');
    vi.mocked(invoke).mockResolvedValueOnce(null);
    await o.onConfirm();
    expect(sent()[1]).toEqual({ type: 'worktreeTerminal', bay: 1, standalone: true });
    expect(useUi.getState().drafts).toEqual({ 1: 'not sent' });
    useUi.setState({ overlay: null, bays: [{ ...pending, agent: { ...pending.agent, worktree: { ...worktree, busy: 'Creating…' } } }] });
    await toggleDrawer(1);
    expect(useUi.getState().overlay).toBeNull();
    expect(sent()).toHaveLength(2);
  });

  it('asks the core to preserve the old drawer and focuses the new one', async () => {
    useUi.setState({ bays: [session, terminal], drawer: { 1: true } });
    vi.mocked(invoke).mockResolvedValueOnce(10);
    await openWorktreeTerminal(1, 9);
    expect(sent()).toEqual([{ type: 'worktreeTerminal', bay: 1, replace: 9 }]);
    expect(useUi.getState().termFocus?.bay).toBe(10);
  });

  it('starts one in the session’s folder the first time, then hides and shows it without starting another', async () => {
    useUi.setState({ bays: [session], drawer: {}, termFocus: null, focusTick: {} });
    vi.mocked(invoke).mockResolvedValueOnce(9);
    await toggleDrawer(1);
    expect(sent()).toEqual([{ type: 'newShell', owner: 1 }]);
    expect(useUi.getState().drawer[1]).toBe(true);
    expect(useUi.getState().termFocus?.bay).toBe(9);
    useUi.setState({ bays: [session, terminal] });
    await toggleDrawer(1);
    expect(useUi.getState().drawer[1]).toBe(false);
    // The keyboard goes back to the message box.
    expect(useUi.getState().focusTick[1]).toBe(1);
    await toggleDrawer(1);
    expect(useUi.getState().drawer[1]).toBe(true);
    expect(sent()).toHaveLength(1);
  });

  it('stays shut when the terminal can’t start', async () => {
    useUi.setState({ bays: [session], drawer: {} });
    vi.mocked(invoke).mockRejectedValueOnce('No shell.');
    await toggleDrawer(1);
    expect(useUi.getState().drawer[1]).toBe(false);
  });

  it('opens before a command starts it, and shuts again if the command can’t run', async () => {
    useUi.setState({ bays: [session], drawer: {}, termFocus: null });
    vi.mocked(invoke).mockResolvedValueOnce({ bay: 9, own: true }).mockRejectedValueOnce('Hidden characters.');
    const running = runInTerminal(1, 'npm test', 'powershell');
    expect(useUi.getState().drawer[1]).toBe(true);
    await running;
    expect(invoke).toHaveBeenCalledExactlyOnceWith('run_command', { bay: 1, command: 'npm test', lang: 'powershell' });
    expect(useUi.getState()).toMatchObject({ drawer: { 1: true }, termFocus: { bay: 9 } });
    await runInTerminal(1, 'npm\u0007 test');
    expect(useUi.getState().drawer[1]).toBe(false);
    expect(useUi.getState().toasts.map((t) => t.text)).toEqual(['Hidden characters.']);
  });

  it('is left as it is while in use: the command’s own terminal gets the keyboard', async () => {
    useUi.setState({ bays: [session, terminal], drawer: { 1: false }, termFocus: null });
    vi.mocked(invoke).mockResolvedValueOnce({ bay: 12, own: false }).mockResolvedValueOnce({ bay: 9, own: true });
    await runInTerminal(1, 'npm test');
    expect(useUi.getState()).toMatchObject({ drawer: { 1: false }, termFocus: { bay: 12 } });
    // Free again, it shows.
    await runInTerminal(1, 'npm test');
    expect(useUi.getState()).toMatchObject({ drawer: { 1: true }, termFocus: { bay: 9 } });
  });

  it('is never what’s in front: going to it brings its session, with the terminal open and the keyboard in it', async () => {
    useUi.setState({ bays: [session, terminal], drawer: {}, termFocus: null, app: { focused: 5, split: [], maximized: false } as unknown as AppDto, settings: null });
    vi.mocked(invoke).mockResolvedValueOnce(null);
    await focusBay(9);
    expect(sent()).toEqual([{ type: 'focusBay', bay: 1 }]);
    expect(useUi.getState().app?.focused).toBe(1);
    expect(useUi.getState().drawer[1]).toBe(true);
    expect(useUi.getState().termFocus?.bay).toBe(9);
    useUi.setState({ app: null });
  });

  it('pops out as a terminal of its own at once, and goes back in the drawer if the core can’t', async () => {
    useUi.setState({ bays: [session, terminal], drawer: { 1: true }, app: { focused: 1, split: [], maximized: false } as unknown as AppDto });
    vi.mocked(invoke).mockRejectedValueOnce('That terminal is closed.');
    const popping = detachShell(9);
    expect(useUi.getState().bays[1].owner).toBeNull();
    expect(useUi.getState().app?.focused).toBe(9);
    await popping;
    expect(useUi.getState().bays[1].owner).toBe(1);
    expect(useUi.getState().drawer[1]).toBe(true);
    expect(useUi.getState().app?.focused).toBe(1);
    useUi.setState({ app: null });
  });
});

describe('opening a past session', () => {
  afterEach(() => useUi.setState({ app: null, settings: null, bays: [], focusTick: {} }));

  it('goes to it from a page, which closes', async () => {
    useUi.setState({ settings: { side_panel: 'memory' } as Settings, app: { focused: null, split: [], maximized: false } as unknown as AppDto, bays: [], focusTick: {} });
    vi.mocked(invoke).mockResolvedValueOnce(6);
    await openSession('s1');
    expect(sent()).toEqual([{ type: 'resumeSession', id: 's1' }, { type: 'setSide', panel: 'hidden' }, { type: 'focusBay', bay: 6 }]);
    expect(useUi.getState().settings?.side_panel).toBe('hidden');
    expect(useUi.getState().focusTick[6]).toBe(1);
  });
});

describe('sessions side by side', () => {
  afterEach(() => useUi.setState({ app: null }));

  it('shows one beside the session in front at once, and a closed pane gives the front to another', async () => {
    useUi.setState({ app: { focused: 1, split: [], maximized: false } as unknown as AppDto, settings: null });
    vi.mocked(invoke).mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    const opening = openBeside(2);
    expect(useUi.getState().app).toMatchObject({ split: [1, 2], focused: 2 });
    await opening;
    await closePane(2);
    expect(useUi.getState().app).toMatchObject({ split: [], focused: 1 });
    expect(sent()).toEqual([
      { type: 'splitOpen', bay: 2 },
      { type: 'splitClose', bay: 2 },
    ]);
  });
});