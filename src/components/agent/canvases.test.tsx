import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, listDir } from '../../lib/api';
import { dockOf, useUi } from '../../lib/store';
import type { AgentDto, BayDto, CanvasDto, ItemDto, ToolDto } from '../../lib/types';
import { AgentBay } from './AgentBay';

vi.mock('../../lib/api', async (original) => ({ ...(await original<typeof import('../../lib/api')>()), act: vi.fn(), listDir: vi.fn() }));
vi.mock('../lazy', async () => ({ Dock: (await import('./Dock')).Dock }));
vi.mock('./Composer', () => ({ Composer: () => null }));

const report: CanvasDto = { canvasId: 'document', instanceId: 'triage', title: 'Triage', state: { markdown: 'Full report' }, hasEdits: false };
const table: CanvasDto = { canvasId: 'table', instanceId: 'by-team', title: 'By team', state: { columns: ['Team'], rows: [['Portal']] }, hasEdits: false };
const checklist: CanvasDto = { canvasId: 'checklist', instanceId: 'follow-up', title: 'Follow-up', state: { items: [{ text: 'Verify fix', done: false }] }, hasEdits: false };
const dashboard: CanvasDto = { canvasId: 'dashboard', instanceId: 'stats', title: 'Progress', state: {}, hasEdits: false };
const opened = (c: CanvasDto): ToolDto => ({
  type: 'tool', name: 'open_canvas', label: 'Open canvas', verb: 'Open canvas', family: 'canvas', target: c.title, state: 'ok',
  args: { instanceId: c.instanceId, canvasId: c.canvasId }, progress: null, output: '', result: null, error: null, files: [], elapsed: 0, started: 0, mcpServer: null, hasApp: false, diff: null,
});
const items: ItemDto[] = [
  { type: 'user', text: 'What needs attention?', files: [] }, opened(report), opened(report), { type: 'assistant', text: 'Check publishing first.', done: true },
  { type: 'user', text: 'Break it down by team.', files: [] }, opened(table), opened(dashboard), { type: 'assistant', text: 'Start with Portal.', done: true },
];
function bay(canvases: CanvasDto[], apps: AgentDto['apps'] = []): BayDto {
  return {
    id: 1, title: 'Test', kind: 'agent', cwd: 'C:\\repo', folder: 'repo', shell: null, owner: null,
    agent: {
      sessionId: 'test', model: null, effort: null, contextTier: null, mode: 'interactive', status: { kind: 'idle', label: 'Ready', detail: null, busy: false, attention: false },
      intent: null, name: null, deferred: false, incognito: false, tokensIn: 0, tokensOut: 0, context: null, toolCount: 0, turns: 2, changedFiles: [], busySince: null,
      mission: null, canvases, apps, attachments: [], autoApprove: false, pending: 0, memoryUsed: 0, subagentsActive: 0, project: 'repo', projectKey: 'repo',
      sentHistory: [], queued: [], canRewind: false, rewind: null, handoff: null, resumable: true, premiumCost: null,
    },
  };
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.mocked(act).mockReset();
  useUi.setState({ transcripts: { 1: items }, dock: {}, missions: [], drafts: { 1: 'My next question' } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('reviews a reopened mission beside its changes and only marks it done on request', async () => {
  const b = bay([]);
  b.agent!.changedFiles = ['C:\\repo\\gallery.ts'];
  useUi.setState({ missions: [{ id: 7, title: 'Gallery', notes: '', dir: null, status: 'review', created: 1, sessionId: 'test', fromAgent: false, bay: null }] });
  render(<AgentBay visible bay={b} />);
  fireEvent.click(screen.getByRole('button', { name: 'View changes' }));
  expect(dockOf(1)).toMatchObject({ open: true, tab: 'changes' });
  expect(act).not.toHaveBeenCalled();
  vi.mocked(act).mockResolvedValueOnce(null);
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  expect(act).toHaveBeenCalledExactlyOnceWith({ type: 'missionStatus', id: 7, status: 'done' });
  await waitFor(() => expect(useUi.getState().toasts.at(-1)?.action).toEqual(['Undo', { type: 'missionStatus', id: 7, status: 'review' }]));
});

it('opens the same in-app file from the folder and a relative change reported by a tool', async () => {
  const b = bay([]);
  b.agent!.changedFiles = ['src/example.ts'];
  const dir = 'C:\\repo\\src';
  const path = `${dir}\\example.ts`;
  vi.mocked(listDir)
    .mockResolvedValueOnce([{ name: 'src', path: dir, isDir: true, size: 0, modified: 0 }])
    .mockResolvedValueOnce([{ name: 'example.ts', path, isDir: false, size: 20, modified: 0 }])
    .mockResolvedValueOnce([{ name: 'example.ts', path, isDir: false, size: 20, modified: 0 }]);
  useUi.setState({ bays: [b] });
  render(<AgentBay visible bay={b} />);
  fireEvent.click(screen.getByRole('button', { name: 'Files, changes and canvases' }));
  fireEvent.click(await screen.findByText('src'));
  fireEvent.click(await screen.findByText('example.ts'));
  expect(useUi.getState().overlay).toMatchObject({ kind: 'file', bay: b.id, path });
  fireEvent.scroll(screen.getByText('example.ts').closest('.dock-body')!, { target: { scrollTop: 45 } });
  useUi.setState({ overlay: null });
  fireEvent.click(screen.getByRole('tab', { name: 'Changes 1' }));
  fireEvent.click(screen.getByText('example.ts'));
  expect(useUi.getState().overlay).toMatchObject({ kind: 'file', bay: b.id, path });
  useUi.setState({ overlay: null });
  fireEvent.click(screen.getByRole('button', { name: 'Hide panel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Files, changes and canvases' }));
  fireEvent.click(screen.getByRole('tab', { name: 'Files' }));
  const file = await screen.findByText('example.ts');
  expect(listDir).toHaveBeenLastCalledWith(dir);
  expect(file.closest('button')?.getAttribute('aria-current')).toBe('true');
  expect(file.closest('.dock-body')?.scrollTop).toBe(45);
  useUi.setState({ bays: [], overlay: null });
});

describe('optional side reports', () => {
  it('links from the reply that made the report without opening the panel or taking its current tab', () => {
    const app = [{ view: 3, title: 'Existing app' }];
    const { rerender } = render(<AgentBay visible bay={bay([], app)} />);
    rerender(<AgentBay visible bay={bay([report], app)} />);
    expect(screen.queryByRole('complementary')).toBeNull();
    const first = screen.getByText('Check publishing first.').closest<HTMLElement>('.turn')!;
    const open = within(first).getByRole('button', { name: 'Open report: Triage' });
    fireEvent.click(open);
    expect(screen.getByText('Full report')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));
    rerender(<AgentBay visible bay={bay([report, table, dashboard], app)} />);
    expect(screen.getByRole('tab', { name: 'Changes', selected: true })).toBeTruthy();

    for (const name of ['Open table: By team', 'Open dashboard: Progress', 'Open report: Triage']) {
      fireEvent.click(screen.getByRole('button', { name }));
      const panel = within(screen.getByRole('complementary'));
      expect(panel.queryByRole('button', { name: /send|draft/i })).toBeNull();
      fireEvent.click(panel.getByRole('button', { name: 'Hide panel' }));
      expect(screen.queryByRole('complementary')).toBeNull();
    }
    expect(act).not.toHaveBeenCalled();
    // A report removed by the agent no longer offers a dead link.
    rerender(<AgentBay visible bay={bay([table], app)} />);
    expect(screen.queryByRole('button', { name: 'Open report: Triage' })).toBeNull();
  });

  it('opens the new interactive view, and puts only an edited checklist update in the existing draft', async () => {
    const app = [{ view: 3, title: 'Existing app' }];
    const { rerender } = render(<AgentBay visible bay={bay([report], app)} />);
    // A checklist replaces a report without changing the total number of views.
    rerender(<AgentBay visible bay={bay([checklist], app)} />);
    expect(screen.getByRole('tab', { name: 'Follow-up', selected: true })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add update to draft' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Verify fix' }));
    expect(act).toHaveBeenCalledWith({ type: 'canvasCheck', bay: 1, instance: 'follow-up', index: 0, done: true });

    rerender(<AgentBay visible bay={bay([{ ...checklist, hasEdits: true, state: { items: [{ text: 'Verify fix', done: true }] } }], app)} />);
    const text = 'Checklist update: Follow-up\n\n- [x] Verify fix';
    vi.mocked(act).mockResolvedValueOnce(text);
    fireEvent.click(screen.getByRole('button', { name: 'Add update to draft' }));
    await waitFor(() => expect(useUi.getState().drafts[1]).toBe(`${text}\n\nMy next question`));
    expect(dockOf(1).open).toBe(false);
    expect(vi.mocked(act).mock.calls.map(([a]) => a.type)).toEqual(['canvasCheck', 'canvasDraft']);

    rerender(<AgentBay visible bay={bay([checklist], [{ view: 4, title: 'New app' }])} />);
    expect(dockOf(1)).toMatchObject({ open: true, tab: 'app:4' });
  });
});
