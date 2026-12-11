import { invoke } from '@tauri-apps/api/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { changeSettings, focusBay, learnsIn, openWorkspace, setMode, setProjectLearning, startInWorktree } from './api';
import { applyUpdate, useUi } from './store';
import type { AppDto, BayDto, Settings, UiUpdate } from './types';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

const off = (keys: string[]) => useUi.setState({ settings: { 'memory.no_learn_projects': keys } as Settings, toasts: [] });
const sent = () => vi.mocked(invoke).mock.calls.map((c) => (c[1] as { action: unknown }).action);

afterEach(() => {
  useUi.setState({ settings: null, toasts: [] });
  vi.mocked(invoke).mockClear();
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