import { act as flush, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from '../../lib/api';
import { dockOf, setDock, useUi } from '../../lib/store';
import type { BayDto, ItemDto, PermissionDto, SubagentDto, SubagentItem, ToolDto } from '../../lib/types';
import { AgentBay } from './AgentBay';
import { WorkLog } from './WorkLog';

vi.mock('../../lib/api', async (original) => ({ ...(await original<typeof import('../../lib/api')>()), act: vi.fn() }));
vi.mock('../lazy', async () => ({ Dock: (await import('./Dock')).Dock }));
vi.mock('./Composer', () => ({ Composer: () => null }));

const START = 1_798_000_000_000;
const sub = (id: string, over: Partial<SubagentDto> = {}): SubagentDto => ({
  id, parent: null, name: id, kind: 'explore', description: `Do ${id}`, model: 'claude-haiku-4.5', effort: null, state: 'done', error: null, asking: false,
  tools: 2, step: null, target: null, tokens: 0, started: START, since: null, took: 4000, ...over,
});
const tool = (label: string): ToolDto => ({
  type: 'tool', name: 'view', label, verb: 'Read', family: 'read', target: 'a.ts', state: 'ok', args: { path: 'a.ts' }, progress: null, output: '', result: 'text', error: null,
  files: [], elapsed: 1, started: START, mcpServer: null, hasApp: false, diff: null,
});
const user = (text: string): ItemDto => ({ type: 'user', text, files: [] });
const said = (text: string): ItemDto => ({ type: 'assistant', text, done: true });
const bay = {
  id: 1, title: 'Fix the build', kind: 'agent', cwd: 'C:\\repo', folder: 'repo', shell: null, owner: null,
  agent: {
    sessionId: 'test', status: { kind: 'idle', label: 'Ready', detail: null, busy: false, attention: false }, canvases: [], apps: [], attachments: [], sentHistory: [], queued: [],
    changedFiles: [], usage: [], turns: 1, resumable: true, project: 'repo', projectKey: 'repo',
  },
} as unknown as BayDto;

const show = (subagents: SubagentDto[], items: ItemDto[] = [user('Go')]) => useUi.setState({ bays: [bay], subagents: { 1: subagents }, transcripts: { 1: items } });
const panel = () => within(screen.getByRole('complementary'));
const names = () => panel().getAllByRole('button').map((b) => b.dataset.agent).filter(Boolean);

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.mocked(act).mockReset();
  useUi.setState({ transcripts: {}, subagents: {}, threads: {}, dock: {}, missions: [], app: null });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('is offered once the session has subagents, and lists the ones at work first', () => {
  show([]);
  render(<AgentBay visible bay={bay} />);
  expect(screen.queryByRole('button', { name: /^Subagents/ })).toBeNull();
  flush(() => show([sub('old', { started: START - 9000 }), sub('first', { state: 'running', since: START }), sub('newer'), sub('second', { state: 'running', since: START, parent: 'first' })]));
  fireEvent.click(screen.getByRole('button', { name: 'Subagents: 2 subagents working' }));
  expect(names()).toEqual(['first', 'second']);
  fireEvent.click(panel().getByRole('button', { name: 'Finished 2' }));
  expect(names()).toEqual(['first', 'second', 'newer', 'old']);
  // Files has a button of its own: it changes the panel's tab, and the panel stays.
  fireEvent.click(screen.getByRole('button', { name: 'Files, changes and canvases' }));
  expect(dockOf(1)).toMatchObject({ open: true, tab: 'files' });
});

it('shows what one was asked, did and answered, asking for it once', () => {
  show([sub('review'), sub('other')]);
  render(<AgentBay visible bay={bay} />);
  flush(() => setDock(1, { open: true, tab: 'agents' }));
  const row = panel().getByText('review').closest('button')!;
  row.focus();
  fireEvent.click(row);
  expect(act).toHaveBeenCalledExactlyOnceWith({ type: 'subagentShow', bay: 1, agent: 'review' });
  expect(panel().getByText('Loading what it did…')).toBeTruthy();
  // The first piece of a long one isn't shown as if it were all of it.
  const items = [user('## Goal\nFind bugs'), tool('Read'), said('No bugs.'), user('And the tests?'), said('They pass.')];
  flush(() => useUi.setState({ threads: { '1:review': { items: items.slice(0, 2), ready: false } } }));
  expect(panel().queryByText('Goal')).toBeNull();
  flush(() => useUi.setState({ threads: { '1:review': { items, ready: true } } }));
  expect(within(panel().getByRole('region', { name: 'Task' })).getByText('Goal')).toBeTruthy();
  expect(within(panel().getByRole('region', { name: 'Follow-up' })).getByText('And the tests?')).toBeTruthy();
  expect(panel().getByText('No bugs.') && panel().getByText('They pass.')).toBeTruthy();
  // The keyboard goes with it, on to the next, and back to the row it was opened from.
  const page = document.querySelector('.sub-panel')!;
  expect(document.activeElement).toBe(page);
  fireEvent.keyDown(page, { key: 'ArrowDown', altKey: true });
  expect(dockOf(1).tab).toBe('agent:other');
  fireEvent.keyDown(page, { key: 'Escape' });
  expect(dockOf(1).tab).toBe('agents');
  expect((document.activeElement as HTMLElement).dataset.agent).toBe('other');
  expect(act).toHaveBeenCalledTimes(2);
});

it('folds the finished ones away only while others work, and keeps them open while you go through them', () => {
  show([sub('done'), sub('busy', { state: 'running', since: START })]);
  setDock(1, { open: true, tab: 'agent:done' });
  render(<AgentBay visible bay={bay} />);
  const heading = () => panel().queryByRole('button', { name: /^Finished/ });
  const back = () => fireEvent.keyDown(document.querySelector('.sub-panel')!, { key: 'Escape' });
  // Back from one that's folded away, the keyboard is on what it's under, and goes on from there.
  back();
  expect(names()).toEqual(['busy']);
  expect(document.activeElement).toBe(heading());
  fireEvent.click(heading()!);
  fireEvent.keyDown(heading()!, { key: 'ArrowDown' });
  const row = document.activeElement as HTMLElement;
  expect(row.dataset.agent).toBe('done');
  fireEvent.click(row);
  back();
  expect((document.activeElement as HTMLElement).dataset.agent).toBe('done');
  fireEvent.click(heading()!);
  expect(names()).toEqual(['busy']);
  // With none at work they're all there is, until another starts.
  flush(() => show([sub('done'), sub('busy')]));
  expect(names()).toEqual(['done', 'busy']);
  expect(heading()).toBeNull();
  flush(() => show([sub('done'), sub('busy'), sub('next', { state: 'running', since: START })]));
  expect(names()).toEqual(['next']);
});

it('goes straight to the only one, stops it, and leads to what it needs approved', () => {
  const asks = { type: 'permission', requestId: 'r', kind: 'write', what: 'Edit a file', summary: 'Edit', paths: [], pending: true, outcome: null, agent: 'tests' } as unknown as PermissionDto;
  show([sub('tests', { state: 'running', asking: true, since: START })], [user('Go'), asks]);
  render(<AgentBay visible bay={bay} />);
  // The request says who's asking.
  expect(screen.getByRole('group', { name: 'Approval needed' }).textContent).toContain('tests');
  fireEvent.click(screen.getByRole('button', { name: 'Subagents: A subagent needs your approval' }));
  expect(dockOf(1).tab).toBe('agent:tests');
  expect(panel().queryByRole('button', { name: 'All subagents' })).toBeNull();
  fireEvent.click(panel().getByRole('button', { name: 'Review' }));
  expect(useUi.getState().promptTick).toMatchObject({ bay: 1, index: 1 });
  fireEvent.click(panel().getByRole('button', { name: 'Stop tests' }));
  expect(act).toHaveBeenLastCalledWith({ type: 'subagentStop', bay: 1, agent: 'tests' });
});

it('says why one has nothing to show, and reads it again when that failed', () => {
  show([sub('broken', { state: 'failed', error: 'Rate limited' }), sub('halted', { state: 'stopped' })]);
  useUi.setState({
    threads: {
      '1:broken': { items: [{ type: 'notice', level: 'error', text: "Couldn't read what it did before: busy" }], ready: true },
      '1:halted': { items: [user('Wait'), tool('Run')], ready: true },
    },
  });
  setDock(1, { open: true, tab: 'agent:broken' });
  render(<AgentBay visible bay={bay} />);
  expect(panel().getByText('Rate limited')).toBeTruthy();
  fireEvent.click(panel().getByRole('button', { name: 'Try again' }));
  expect(act).toHaveBeenLastCalledWith({ type: 'subagentShow', bay: 1, agent: 'broken' });
  // With no answer, its steps are what there is to see.
  flush(() => setDock(1, { tab: 'agent:halted' }));
  expect(panel().getByText('Stopped before it finished') && panel().getByText('Run')).toBeTruthy();
});

it("isn't still starting when it ended without saying anything", () => {
  const nothing = { items: [], ready: true };
  show([sub('new', { state: 'running', since: START }), sub('broken', { state: 'failed', error: 'No such model' }), sub('quiet')]);
  useUi.setState({ threads: { '1:new': nothing, '1:broken': nothing, '1:quiet': nothing } });
  setDock(1, { open: true, tab: 'agent:new' });
  render(<AgentBay visible bay={bay} />);
  expect(panel().getByText('Starting…')).toBeTruthy();
  for (const [tab, says] of [['agent:broken', 'No such model'], ['agent:quiet', 'It ended without saying or doing anything']]) {
    flush(() => setDock(1, { tab }));
    expect(panel().getByText(says)).toBeTruthy();
    expect(panel().queryByText('Starting…')).toBeNull();
  }
});

it('keeps a subagent at work in sight in a long turn, and opens it from its card', () => {
  const item = (x: SubagentDto): SubagentItem => ({ type: 'subagent', ...x });
  const steps = [item(sub('running', { state: 'running', step: 'Read', target: 'a.ts', since: START })), item(sub('done')), ...Array.from({ length: 12 }, (_, i) => tool(`Step ${i}`))];
  const parts = steps.map((it, i) => ({ t: 'step' as const, i, item: it }));
  const open = vi.fn();
  render(<WorkLog turn={{ parts, live: true, took: null, tokens: 0 }} toolDetail={() => null} onSubagent={open} />);
  expect(screen.queryByText('Step 3')).toBeNull();
  expect(screen.queryByText('done')).toBeNull();
  fireEvent.click(screen.getByText('running').closest('button')!);
  expect(open).toHaveBeenCalledWith('running');
  expect(screen.getByRole('button', { name: 'Show 5 earlier steps' })).toBeTruthy();
});
