import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from '../../lib/api';
import { applyUpdate, useUi } from '../../lib/store';
import type { AgentDto, BayDto, ItemDto, MemoryDto, PermissionDto, ToolDto } from '../../lib/types';
import { findHits, matcher, rangesIn } from './find';
import { PromptDock } from './Prompts';
import { Transcript, group, quotable } from './Transcript';
import { MenuHost, closeMenu } from '../ui';

vi.mock('../../lib/api', async (original) => ({ ...(await original<typeof import('../../lib/api')>()), act: vi.fn() }));

const tool = (label: string, state: ToolDto['state'] = 'ok'): ToolDto => ({
  type: 'tool',
  name: 'powershell',
  label,
  verb: 'Run command',
  target: null,
  family: 'shell',
  state,
  progress: null,
  output: '',
  result: null,
  error: null,
  files: [],
  elapsed: 1,
  started: 0,
  mcpServer: null,
  hasApp: false,
  args: {},
  diff: null,
});

describe('transcript turns', () => {
  it('folds steps into a work log and keeps the last text as the answer', () => {
    const items: ItemDto[] = [
      { type: 'user', text: 'fix the build', files: [] },
      { type: 'assistant', text: 'Let me look.', done: true },
      tool('Run the build'),
      { type: 'assistant', text: 'Fixed: the import was wrong.', done: true },
    ];
    const blocks = group(items, false, true);
    expect(blocks.map((b) => b.kind)).toEqual(['user', 'agent']);
    const turn = blocks[1];
    if (turn.kind !== 'agent') throw new Error('expected an agent turn');
    expect(turn.answer?.item.text).toBe('Fixed: the import was wrong.');
    // The text written before the step is narration inside the log.
    expect(turn.parts.map((p) => p.t)).toEqual(['note', 'step']);
    expect(turn.live).toBe(false);
  });

  it('shows a pending approval as a card, and a live turn before anything arrives', () => {
    const items: ItemDto[] = [
      { type: 'user', text: 'deploy', files: [] },
      { type: 'permission', kind: 'commands', what: 'Run a command', summary: 'npm run deploy', headline: null, intention: null, command: 'npm run deploy', warning: null, fileName: null, diff: null, diffTruncated: false, paths: [], url: null, server: null, tool: null, toolDescription: null, args: null, canSession: true, pending: true, outcome: null },
    ];
    const blocks = group(items, true, true);
    const turn = blocks[1];
    if (turn.kind !== 'agent') throw new Error('expected an agent turn');
    expect(turn.parts[0].t).toBe('prompt');
    expect(turn.live).toBe(true);

    // The agent asking makes what it said so far narration. A subagent asking doesn't: the answer stays where it is.
    const said: ItemDto = { type: 'assistant', text: 'Two reviewers are on it.', done: true };
    const asks = (agent: string | null) => group([items[0], said, { ...items[1], agent } as ItemDto], true, true)[1];
    expect(asks(null)).toMatchObject({ answer: null, parts: [{ t: 'note' }, { t: 'prompt' }] });
    expect(asks('reviewer')).toMatchObject({ answer: { item: said }, parts: [{ t: 'prompt' }] });

    const waiting = group([{ type: 'user', text: 'hi', files: [] }], true, true);
    expect(waiting).toHaveLength(2);
    expect(waiting[1].kind === 'agent' && waiting[1].live).toBe(true);
  });

  it('counts a notice that comes again in a turn instead of repeating it', () => {
    const compacted: ItemDto = { type: 'notice', level: 'info', text: 'Context compacted to free up space' };
    const items: ItemDto[] = [
      { type: 'user', text: 'refactor it all', files: [] },
      compacted,
      tool('Run the build'),
      compacted,
      compacted,
      { type: 'notice', level: 'warn', text: 'Something else' },
      compacted,
    ];
    const turn = group(items, false, true)[1];
    if (turn.kind !== 'agent') throw new Error('expected an agent turn');
    const notices = turn.parts.flatMap((p) => (p.item.type === 'notice' ? [[p.item.text, p.n ?? 1]] : []));
    expect(notices).toEqual([
      ['Context compacted to free up space', 3],
      ['Something else', 1],
      ['Context compacted to free up space', 1],
    ]);
  });

  it('hides reasoning when it is turned off', () => {
    const items: ItemDto[] = [
      { type: 'user', text: 'q', files: [] },
      { type: 'reasoning', text: 'thinking…', done: true },
      { type: 'assistant', text: 'a', done: true },
    ];
    const turn = group(items, false, false)[1];
    expect(turn.kind === 'agent' && turn.parts.length).toBe(0);
  });

  it('times a turn by the whole of the work on its message, not just its steps', () => {
    const items: ItemDto[] = [
      { type: 'user', text: 'write tidy.py', files: [], took: 14_000 },
      tool('Create tidy.py'),
      { type: 'assistant', text: 'Done.', done: true },
      { type: 'user', text: 'thanks', files: [] },
      { type: 'assistant', text: 'Any time.', done: true },
    ];
    const blocks = group(items, false, true);
    expect(blocks.map((b) => (b.kind === 'agent' ? b.took : 'user'))).toEqual(['user', 14_000, 'user', null]);
  });
});

describe('turn tokens', () => {
  it('come from the message the turn answers', () => {
    const blocks = group(
      [
        { type: 'user', text: 'one', files: [], tokens: 2050 },
        { type: 'assistant', text: 'done', done: true },
        { type: 'user', text: 'two', files: [] },
      ],
      true,
      true,
    );
    expect(blocks.map((b) => (b.kind === 'agent' ? b.tokens : 'user'))).toEqual(['user', 2050, 'user', 0]);
  });
});
describe('a live turn', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('says what the agent is doing once while it has no steps yet', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const bay: BayDto = {
      id: 1, kind: 'agent', title: 'Test', cwd: 'C:\\repo', folder: 'repo', shell: null, owner: null,
      agent: {
        sessionId: 'test', model: null, effort: null, contextTier: null, mode: 'interactive',
        status: { kind: 'thinking', label: 'Thinking', detail: null, busy: true, attention: false },
        intent: null, name: null, deferred: false, incognito: false, tokensIn: 0, tokensOut: 0,
        context: null, toolCount: 0, turns: 0, changedFiles: [], busySince: Date.now(), mission: null,
        canvases: [], apps: [], attachments: [], autoApprove: false, pending: 0, memoryUsed: 0,
        subagentsActive: 0, project: 'repo', projectKey: 'repo', sentHistory: [], queued: [], canRewind: false, rewind: null, handoff: null, resumable: true, premiumCost: null,
      },
    };
    render(createElement(Transcript, { bay, items: [{ type: 'user', text: 'fix the flaky test', files: [] }], visible: true }));
    expect(screen.getAllByText('Thinking')).toHaveLength(1);
  });

  it('heads an open log with what the turn is about, not its running step again', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const bay: BayDto = {
      id: 1, kind: 'agent', title: 'Test', cwd: 'C:\\repo', folder: 'repo', shell: null, owner: null,
      agent: {
        sessionId: 'test', model: null, effort: null, contextTier: null, mode: 'interactive',
        status: { kind: 'tool', label: 'Running powershell', detail: null, busy: true, attention: false },
        intent: null, name: null, deferred: false, incognito: false, tokensIn: 0, tokensOut: 0,
        context: null, toolCount: 1, turns: 0, changedFiles: [], busySince: Date.now(), mission: null,
        canvases: [], apps: [], attachments: [], autoApprove: false, pending: 0, memoryUsed: 0,
        subagentsActive: 0, project: 'repo', projectKey: 'repo', sentHistory: [], queued: [], canRewind: false, rewind: null, handoff: null, resumable: true, premiumCost: null,
      },
    };
    render(createElement(Transcript, { bay, items: [{ type: 'user', text: 'run the tests', files: [] }, tool('Run the unit tests', 'running')], visible: true }));
    expect(screen.getAllByText('Run the unit tests')).toHaveLength(1);
    expect(screen.getByText('Working')).toBeTruthy();
  });
});

describe('a long message of yours', () => {
  const bay: BayDto = {
    id: 1, kind: 'agent', title: 'Test', cwd: 'C:\\repo', folder: 'repo', shell: null, owner: null,
    agent: {
      sessionId: 'test', model: null, effort: null, contextTier: null, mode: 'interactive',
      status: { kind: 'idle', label: 'Ready', detail: null, busy: false, attention: false },
      intent: null, name: null, deferred: false, incognito: false, tokensIn: 0, tokensOut: 0,
      context: null, toolCount: 0, turns: 1, changedFiles: [], busySince: null, mission: null,
      canvases: [], apps: [], attachments: [], autoApprove: false, pending: 0, memoryUsed: 0,
      subagentsActive: 0, project: 'repo', projectKey: 'repo', sentHistory: [], queued: [], canRewind: false, rewind: null, handoff: null, resumable: true, premiumCost: null,
    },
  };
  const items: ItemDto[] = [
    { type: 'user', text: `Why does this fail?\n${'at frame\n'.repeat(60)}the needle`, files: [] },
    { type: 'assistant', text: 'A missing import.', done: true },
  ];
  const folded = () => document.querySelector('.user-bubble')!.classList.contains('folded');

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    // Taller than it folds at (jsdom lays nothing out).
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('user-text') ? 1500 : 0;
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('folds, opens with Show more, and opens to show what Find found in it', () => {
    render(createElement(Transcript, { bay, items, visible: true }));
    expect(folded()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(folded()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(folded()).toBe(true);
    fireEvent(window, new CustomEvent('gs-chat-find', { detail: 1 }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Find in conversation' }), { target: { value: 'needle' } });
    expect(folded()).toBe(false);
  });
});

describe('rewinding', () => {
  const settled = (canRewind: boolean): BayDto => ({
    id: 1, kind: 'agent', title: 'Test', cwd: 'C:\\repo', folder: 'repo', shell: null, owner: null,
    agent: {
      sessionId: 'test', model: null, effort: null, contextTier: null, mode: 'interactive',
      status: { kind: 'idle', label: 'Ready', detail: null, busy: false, attention: false },
      intent: null, name: null, deferred: false, incognito: false, tokensIn: 0, tokensOut: 0,
      context: null, toolCount: 0, turns: 2, changedFiles: [], busySince: null, mission: null,
      canvases: [], apps: [], attachments: [], autoApprove: false, pending: 0, memoryUsed: 0,
      subagentsActive: 0, project: 'repo', projectKey: 'repo', sentHistory: [], queued: [], canRewind, rewind: null, handoff: null, resumable: true, premiumCost: null,
    } satisfies AgentDto,
  });
  const items: ItemDto[] = [
    { type: 'user', text: 'first', files: [], eventId: 'e1' },
    { type: 'assistant', text: 'one', done: true },
    { type: 'user', text: 'second', files: [], eventId: 'e2' },
    { type: 'assistant', text: 'two', done: true },
  ];
  const tips = (tip: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-tip="${tip}"]`));
  /** Open the ⋯ menu of your `n`th message (from 0). */
  const more = (n: number) => fireEvent.click(screen.getAllByRole('button', { name: 'More' })[n]);
  const menuItem = (name: string) => screen.queryByRole('menuitem', { name });

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.mocked(act).mockReset().mockResolvedValue(null);
    useUi.setState({ drafts: {}, focusTick: {} });
    render(createElement(MenuHost));
  });
  afterEach(() => {
    closeMenu();
    cleanup();
    vi.unstubAllGlobals();
  });

  it('offers to undo any message and retry the last once the agent has settled', () => {
    render(createElement(Transcript, { bay: settled(true), items, visible: true }));
    expect(tips('Retry')).toHaveLength(1);
    fireEvent.click(tips('Retry')[0]);
    expect(act).toHaveBeenCalledWith({ type: 'rewindStart', bay: 1, index: 2, then: 'retry' });
    fireEvent.click(tips('Edit and send again')[0]);
    expect(act).toHaveBeenCalledWith({ type: 'rewindStart', bay: 1, index: 0, then: 'edit' });
    more(1);
    fireEvent.click(menuItem('Undo from here')!);
    expect(act).toHaveBeenCalledWith({ type: 'rewindStart', bay: 1, index: 2, then: 'undo' });
  });

  it('can quote either side of a conversation without posting or losing the draft', () => {
    render(createElement(Transcript, { bay: settled(true), items, visible: true }));
    fireEvent.click(tips('Quote in reply')[1]);
    expect(useUi.getState().drafts[1]).toBe('> one\n\n');
    fireEvent.click(tips('Quote in reply')[0]);
    expect(useUi.getState().drafts[1]).toContain('> first');
    expect(useUi.getState().drafts[1]).toContain('> one');
    expect(act).not.toHaveBeenCalled();
  });

  it('only copies a message to the message box when the conversation can’t be rewound', () => {
    render(createElement(Transcript, { bay: settled(false), items, visible: true }));
    expect(tips('Retry')).toHaveLength(0);
    more(0);
    expect(menuItem('Undo from here')).toBeNull();
    fireEvent.click(tips('Copy to the message box')[1]);
    expect(act).not.toHaveBeenCalled();
    expect(useUi.getState().drafts[1]).toBe('second');
  });

  it('forks from any message the runtime has, even while the agent works', () => {
    render(createElement(Transcript, { bay: settled(false), items: [...items, { type: 'user', text: 'third', files: [] }], visible: true }));
    more(2);
    expect(menuItem('Fork into a new session')).toBeNull();
    more(1);
    fireEvent.click(menuItem('Fork into a new session')!);
    expect(act).toHaveBeenCalledWith({ type: 'fork', bay: 1, index: 2 });
  });

  it('puts an undone message above what is being written', () => {
    useUi.setState({ drafts: { 1: 'half a thought', 2: 'redo this' } });
    applyUpdate({ seq: 1, full: false, fills: [{ bay: 1, text: 'redo this' }, { bay: 2, text: 'redo this' }, { bay: 3, text: 'new' }] });
    const { drafts, focusTick } = useUi.getState();
    expect(drafts).toEqual({ 1: 'redo this\n\nhalf a thought', 2: 'redo this', 3: 'new' });
    expect(focusTick[1]).toBe(1);
  });
});

describe('what an agent was given from memory', () => {
  const memory = (id: number, text: string, patch: Partial<MemoryDto> = {}): MemoryDto => ({
    id, kind: 'fact', kindLabel: 'Fact', project: null, projectName: null, text, state: 'active', origin: 'learned',
    confidence: 0.9, pinned: false, proposal: null, created: 0, updated: 0, lastUsed: null, uses: 1, reinforced: 0,
    sources: [], history: [], commands: [], stale: false, userOwned: false, archivedReason: null, attachments: [],
    votes: 0, opens: 0, lastOpened: null, relevance: 0, ...patch,
  });
  const bay: BayDto = {
    id: 1, kind: 'agent', title: 'Test', cwd: 'C:\\repo', folder: 'repo', shell: null, owner: null,
    agent: {
      sessionId: 'test', model: null, effort: null, contextTier: null, mode: 'interactive',
      status: { kind: 'idle', label: 'Ready', detail: null, busy: false, attention: false },
      intent: null, name: null, deferred: false, incognito: false, tokensIn: 0, tokensOut: 0,
      context: null, toolCount: 0, turns: 1, changedFiles: [], busySince: null, mission: null,
      canvases: [], apps: [], attachments: [], autoApprove: false, pending: 0, memoryUsed: 0,
      subagentsActive: 0, project: 'repo', projectKey: 'repo', sentHistory: [], queued: [], canRewind: false, rewind: null, handoff: null, resumable: true, premiumCost: null,
    },
  };
  const items: ItemDto[] = [
    { type: 'user', text: 'start the api', files: [] },
    { type: 'recall', entries: [
      { id: 1, kind: 'fact', text: 'The API listens on port 8080', reason: 'Matched “api”' },
      { id: 2, kind: 'fact', text: 'Tests need Docker', reason: 'Pinned' },
      { id: 3, kind: 'fact', text: 'Uses yarn', reason: 'Looked up by Copilot' },
    ] },
    { type: 'assistant', text: 'Started.', done: true },
  ];
  const tips = (tip: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-tip="${tip}"]`));

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.mocked(act).mockReset().mockResolvedValue(null);
    useUi.setState({
      memory: {
        memories: [memory(1, 'The API listens on port 8080'), memory(2, 'Tests need Docker', { pinned: true }), memory(3, 'Uses yarn', { state: 'archived', archivedReason: 'Marked wrong' })],
        lastRun: null,
        learning: 0,
        tidying: false,
        lastTidy: null,
      },
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('lists them on demand, with a way to say one is wrong', () => {
    render(createElement(Transcript, { bay, items, visible: true }));
    expect(screen.queryByText('Tests need Docker')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Used 3 memories/ }));
    expect(screen.getByText('Tests need Docker')).toBeTruthy();
    // Gone ones say why, and only a memory still saved can be flagged.
    expect(screen.getByText('Marked wrong')).toBeTruthy();
    expect(tips('Wrong or outdated: forget it, and tell the agent')).toHaveLength(2);
    fireEvent.click(tips('Wrong or outdated: forget it, and tell the agent')[0]);
    expect(act).toHaveBeenCalledWith({ type: 'memoryFlag', id: 1 });
    fireEvent.click(tips('Unpin')[0]);
    expect(act).toHaveBeenCalledWith({ type: 'memoryPin', id: 2, pinned: false });
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(act).toHaveBeenCalledWith({ type: 'memoryRestore', id: 3 });
  });

  it('explains the actual snapshot, not a later edit to the memory', () => {
    useUi.setState((s) => ({ memory: { ...s.memory, memories: [memory(1, 'The API now uses port 3000')] } }));
    render(createElement(Transcript, { bay, items, visible: true }));
    fireEvent.click(screen.getByRole('button', { name: /Used 3 memories/ }));
    expect(screen.getByText('Matched “api”')).toBeTruthy();
    expect(screen.getByText('The API listens on port 8080')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Show current version/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Wrong or outdated' })).toBeNull();
  });
});

describe('where a resumed session left off', () => {
  const resumed = (handoff: AgentDto['handoff'], busy = false): BayDto => ({
    id: 4, kind: 'agent', title: 'Login', cwd: 'C:\\repo', folder: 'repo', shell: null, owner: null,
    agent: {
      sessionId: 'abc', model: null, effort: null, contextTier: null, mode: 'interactive',
      status: { kind: busy ? 'thinking' : 'idle', label: busy ? 'Thinking' : 'Ready', detail: null, busy, attention: false },
      intent: null, name: null, deferred: false, incognito: false, tokensIn: 0, tokensOut: 0,
      context: null, toolCount: 0, turns: 1, changedFiles: [], busySince: null, mission: null,
      canvases: [], apps: [], attachments: [], autoApprove: false, pending: 0, memoryUsed: 0,
      subagentsActive: 0, project: 'repo', projectKey: 'repo', sentHistory: [], queued: [], canRewind: false, rewind: null, handoff, resumable: true, premiumCost: null,
    },
  });
  const items: ItemDto[] = [
    { type: 'user', text: 'move login to device codes', files: [] },
    { type: 'assistant', text: 'Started on it.', done: true },
  ];
  const handoff = { summary: 'Started moving the login flow to OAuth device codes.', next: 'Add a regression test for the token refresh', at: Date.now() - 2 * 86_400_000 };

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.mocked(act).mockReset().mockResolvedValue(null);
    useUi.setState({ drafts: { 4: 'and keep the old flow' }, focusTick: {} });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('offers the next step, above what is being written', () => {
    render(createElement(Transcript, { bay: resumed(handoff), items, visible: true }));
    expect(screen.getByText('Where you left off')).toBeTruthy();
    expect(screen.getByText('2 days ago')).toBeTruthy();
    expect(screen.getByText(handoff.summary)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(useUi.getState().drafts[4]).toBe('Add a regression test for the token refresh\n\nand keep the old flow');
    expect(useUi.getState().focusTick[4]).toBe(1);
    expect(act).toHaveBeenCalledWith({ type: 'handoffDismiss', bay: 4 });
  });

  it('clears a completed next step without writing or sending a message', () => {
    render(createElement(Transcript, { bay: resumed(handoff), items, visible: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear next step' }));
    expect(act).toHaveBeenCalledExactlyOnceWith({ type: 'handoffDismiss', bay: 4, complete: true });
    expect(useUi.getState().drafts[4]).toBe('and keep the old flow');
  });

  it('only summarises finished work, and stays out of the way while the agent works', () => {
    render(createElement(Transcript, { bay: resumed({ ...handoff, next: null }), items, visible: true }));
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(act).toHaveBeenCalledWith({ type: 'handoffDismiss', bay: 4 });
    cleanup();
    render(createElement(Transcript, { bay: resumed(handoff, true), items, visible: true }));
    expect(screen.queryByText('Where you left off')).toBeNull();
  });
});

describe('finding in a conversation', () => {
  const items: ItemDto[] = [
    { type: 'user', text: 'Why does the build fail?', files: [] },
    { type: 'assistant', text: 'Let me run the build.', done: true },
    { ...tool('Run the build'), args: { command: 'npm run build' }, output: 'build failed: missing import' },
    { type: 'assistant', text: 'The [build](https://example.com/build) failed on an import.', done: true },
  ];
  const bay: BayDto = {
    id: 5, kind: 'agent', title: 'Build', cwd: 'C:\\repo', folder: 'repo', shell: null, owner: null,
    agent: {
      sessionId: 'find', model: null, effort: null, contextTier: null, mode: 'interactive',
      status: { kind: 'idle', label: 'Ready', detail: null, busy: false, attention: false },
      intent: null, name: null, deferred: false, incognito: false, tokensIn: 0, tokensOut: 0,
      context: null, toolCount: 1, turns: 1, changedFiles: [], busySince: null, mission: null,
      canvases: [], apps: [], attachments: [], autoApprove: false, pending: 0, memoryUsed: 0,
      subagentsActive: 0, project: 'repo', projectKey: 'repo', sentHistory: [], queued: [], canRewind: false, rewind: null, handoff: null, resumable: true, premiumCost: null,
    },
  };

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    // jsdom lays nothing out, so a match has no box to scroll to.
    if (!('getBoundingClientRect' in Range.prototype)) Object.defineProperty(Range.prototype, 'getBoundingClientRect', { value: () => new DOMRect(), configurable: true });
    useUi.setState({ drafts: {}, focusTick: {} });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('finds every match top to bottom: the message, the work log (each step’s row, then what it opens to) and the answer', () => {
    expect(findHits(group(items, false, true), 'BUILD')).toEqual([
      { block: 0, i: 0, part: 'text', n: 0 },
      { block: 1, i: 1, part: 'text', n: 0 },
      { block: 1, i: 2, part: 'row', n: 0 },
      { block: 1, i: 2, part: 'detail', n: 0 },
      { block: 1, i: 2, part: 'detail', n: 1 },
      // Not the link's address.
      { block: 1, i: 3, part: 'text', n: 0 },
    ]);
    expect(findHits(group(items, false, true), '  ')).toEqual([]);
    expect(findHits(group(items, false, true), 'b.ild')).toEqual([]);
  });

  it('leaves out reasoning that isn’t shown', () => {
    const thought: ItemDto[] = [
      { type: 'user', text: 'q', files: [] },
      { type: 'reasoning', text: 'The test is flaky.', done: true },
      { type: 'assistant', text: 'a', done: true },
    ];
    expect(findHits(group(thought, false, false), 'flaky')).toEqual([]);
    expect(findHits(group(thought, false, true), 'flaky').map((h) => h.part)).toEqual(['row', 'detail']);
  });

  it('matches the text as it reads: across formatting, not markup, and not from one line into the next', () => {
    const said: ItemDto[] = [
      { type: 'user', text: 'q', files: [] },
      { type: 'assistant', text: 'Now **run** `npm test`, it is *fine*.\n\n- Next step', done: true },
    ];
    const hits = (q: string) => findHits(group(said, false, false), q).length;
    expect([hits('run npm test'), hits('is fine'), hits('**'), hits('`'), hits('fine.Next')]).toEqual([1, 1, 0, 0, 0]);

    const page = document.createElement('div');
    page.innerHTML = '<p>Now <strong>run</strong> <code>npm test</code>, it is <em>fine</em>.</p>\n<ul><li>Next step</li></ul><span class="step-meta">2s</span>';
    expect(rangesIn(page, matcher('run npm test')!).map((r) => r.toString())).toEqual(['run npm test']);
    expect(rangesIn(page, matcher('fine.Next')!)).toEqual([]);
    expect(rangesIn(page, matcher('2s')!)).toEqual([]);
  });

  it('finds what an approval card shows, with paths as its diff names them', () => {
    const asked: ItemDto[] = [
      { type: 'user', text: 'q', files: [] },
      {
        type: 'permission', kind: 'write', what: 'Edit a file', summary: 'Approve this', headline: null, intention: 'Fix the typo', command: null, warning: null, fileName: 'app.ts',
        diff: 'diff --git a/C:/repo/src/app.ts b/C:/repo/src/app.ts\n--- a/C:/repo/src/app.ts\n+++ b/C:/repo/src/app.ts\n@@ -1 +1 @@\n-const a = 1\n+const b = 2\n',
        diffTruncated: false, paths: [], url: null, server: null, tool: null, toolDescription: null, args: null, canSession: true, pending: true, outcome: null,
      },
    ];
    const hits = (q: string) => findHits(group(asked, true, true), q, 'C:\\repo').length;
    expect([hits('typo'), hits('src\\app.ts'), hits('const'), hits('Approve'), hits('+const')]).toEqual([1, 1, 2, 0, 0]);
  });

  it('opens with Ctrl+F, starts at the latest match and opens the step a match is in', async () => {
    render(createElement(Transcript, { bay, items, visible: true }));
    expect(document.body.textContent).not.toContain('missing import');
    window.dispatchEvent(new CustomEvent('gs-chat-find', { detail: 5 }));
    const box = await screen.findByRole('textbox', { name: 'Find in conversation' });
    fireEvent.change(box, { target: { value: 'build' } });
    expect(screen.getByText('6 of 6')).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByText('1 of 6')).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(screen.getByText('5 of 6')).toBeTruthy();
    expect(document.body.textContent).toContain('missing import');
    await new Promise((done) => requestAnimationFrame(done));
    fireEvent.change(box, { target: { value: 'nowhere' } });
    expect(screen.getByText('No results')).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Find in conversation' })).toBeNull();
    // What a find opened stays open.
    expect(document.body.textContent).toContain('missing import');
  });
});

describe('turns that fade in', () => {
  const bay: BayDto = {
    id: 1, kind: 'agent', title: 'Test', cwd: 'C:\\repo', folder: 'repo', shell: null, owner: null,
    agent: {
      sessionId: 'test', model: null, effort: null, contextTier: null, mode: 'interactive',
      status: { kind: 'idle', label: 'Ready', detail: null, busy: false, attention: false },
      intent: null, name: null, deferred: false, incognito: false, tokensIn: 0, tokensOut: 0,
      context: null, toolCount: 0, turns: 1, changedFiles: [], busySince: null, mission: null,
      canvases: [], apps: [], attachments: [], autoApprove: false, pending: 0, memoryUsed: 0,
      subagentsActive: 0, project: 'repo', projectKey: 'repo', sentHistory: [], queued: [], canRewind: false, rewind: null, handoff: null, resumable: true, premiumCost: null,
    },
  };
  const turn = (q: string): ItemDto[] => [
    { type: 'user', text: q, files: [] },
    { type: 'assistant', text: `answer to ${q}`, done: true },
  ];
  const fresh = () => Array.from(document.querySelectorAll('.turn--new')).map((t) => t.textContent);

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('are the ones that come while you watch, not those there already or read in at once', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const first = turn('first');
    const { rerender } = render(createElement(Transcript, { bay, items: first, visible: true }));
    expect(fresh()).toEqual([]);
    const next = [...first, ...turn('second')];
    rerender(createElement(Transcript, { bay, items: next, visible: true }));
    expect(fresh()).toEqual([expect.stringContaining('second'), expect.stringContaining('answer to second')]);
    rerender(createElement(Transcript, { bay, items: next, visible: false }));
    rerender(createElement(Transcript, { bay, items: next, visible: true }));
    expect(fresh()).toEqual([]);
    const history = [...next, ...Array.from({ length: 12 }, (_, i) => turn(`old ${i}`)).flat()];
    rerender(createElement(Transcript, { bay, items: history, visible: true }));
    expect(fresh()).toEqual([]);
  });
});
describe('a message waiting for the agent', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('can be changed, sent at once or taken back while the runtime can', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.mocked(act).mockReset();
    const bay: BayDto = {
      id: 1, kind: 'agent', title: 'Test', cwd: 'C:\\repo', folder: 'repo', shell: null, owner: null,
      agent: {
        sessionId: 'test', model: null, effort: null, contextTier: null, mode: 'interactive',
        status: { kind: 'thinking', label: 'Thinking', detail: null, busy: true, attention: false },
        intent: null, name: null, deferred: false, incognito: false, tokensIn: 0, tokensOut: 0,
        context: null, toolCount: 0, turns: 1, changedFiles: [], busySince: Date.now(), mission: null,
        canvases: [], apps: [], attachments: [], autoApprove: false, pending: 0, memoryUsed: 0,
        subagentsActive: 0, project: 'repo', projectKey: 'repo', sentHistory: [], canRewind: false, rewind: null, handoff: null, resumable: true, premiumCost: null,
        queued: [
          { text: 'Then run it', files: [], steer: false, key: 7 },
          // Still on its way to the runtime: nothing takes it back yet.
          { text: 'Use tabs', files: [], steer: true, key: null },
        ],
      },
    };
    render(createElement(Transcript, { bay, items: [{ type: 'user', text: 'Write tidy.py', files: [] }], visible: true }));
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(vi.mocked(act).mock.calls.map((c) => c[0])).toEqual([
      { type: 'queueSendNow', bay: 1, key: 7 },
      { type: 'queueEdit', bay: 1, key: 7 },
      { type: 'queueRemove', bay: 1, key: 7 },
    ]);
  });
});

describe('a prompt waiting for you', () => {
  const permission: PermissionDto = {
    type: 'permission', kind: 'commands', what: 'Run a command', summary: 'npm run deploy', headline: null, intention: null, command: 'npm run deploy', warning: null, fileName: null,
    diff: null, diffTruncated: false, paths: [], url: null, server: null, tool: null, toolDescription: null, args: null, canSession: true, pending: true, outcome: null,
  };
  const bay: BayDto = {
    id: 1, kind: 'agent', title: 'Deploy', cwd: 'C:\\repo', folder: 'repo', shell: null, owner: null,
    agent: {
      sessionId: 'test', model: null, effort: null, contextTier: null, mode: 'interactive',
      status: { kind: 'waiting', label: 'Needs you', detail: null, busy: true, attention: true },
      intent: null, name: null, deferred: false, incognito: false, tokensIn: 0, tokensOut: 0,
      context: null, toolCount: 1, turns: 1, changedFiles: [], busySince: Date.now(), mission: null,
      canvases: [], apps: [], attachments: [], autoApprove: false, pending: 0, memoryUsed: 0,
      subagentsActive: 0, project: 'repo', projectKey: 'repo', sentHistory: [], queued: [], canRewind: false, rewind: null, handoff: null, resumable: true, premiumCost: null,
    },
  };
  /** The conversation and the prompts above its message box, as a session shows them. */
  const session = (items: ItemDto[]) => createElement('div', { className: 'chat' }, createElement(Transcript, { bay, items, visible: true }), createElement(PromptDock, { bay: 1, items, cwd: 'C:\\repo' }));

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    useUi.setState({ promptTick: null, overlay: null, app: null });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('sits above the message box, out of the conversation, and the work log marks where it came', async () => {
    const items: ItemDto[] = [{ type: 'user', text: 'deploy', files: [] }, tool('Run the build'), permission];
    const { rerender } = render(session(items));
    const allow = within(screen.getByRole('region', { name: 'Waiting for you' })).getByRole('button', { name: 'Allow' });
    expect(document.querySelector('.chat-scroll')!.contains(allow)).toBe(false);
    // Its row on the timeline goes to it.
    fireEvent.click(screen.getByText('Waiting for your approval'));
    expect(useUi.getState().promptTick).toMatchObject({ bay: 1, index: 2 });
    await new Promise((done) => requestAnimationFrame(done));
    expect(document.activeElement).toBe(allow);
    // Answered, it's gone from both.
    rerender(session([...items.slice(0, 2), { ...permission, pending: false, outcome: 'denied' }]));
    expect(screen.queryByRole('region', { name: 'Waiting for you' })).toBeNull();
    expect(screen.queryByText('Waiting for your approval')).toBeNull();
  });
});

describe('quoting a selection in a reply', () => {
  const select = (from: Node, a: number, to: Node, b: number) => {
    const r = document.createRange();
    r.setStart(from, a);
    r.setEnd(to, b);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    return sel;
  };

  it('quotes prose from an answer and fences output from a step, but not your messages or diffs', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<div class="user-bubble">Fix the build</div>' +
      '<div class="answer"><p>Clear the cache.</p><p>Then retry.</p></div>' +
      '<div class="step-detail"><div class="well"><pre>npm ERR! missing script: build</pre></div><div class="diff-view"><pre>+ added</pre></div></div>';
    document.body.append(root);
    const [first, second] = root.querySelectorAll('.answer p');
    expect(quotable(root, select(first.firstChild!, 0, second.firstChild!, 11))?.text).toBe('> Clear the cache.Then retry.');
    const out = root.querySelector('.well pre')!.firstChild!;
    expect(quotable(root, select(out, 0, out, 8))?.text).toBe('```\nnpm ERR!\n```');
    const mine = root.querySelector('.user-bubble')!.firstChild!;
    expect(quotable(root, select(mine, 0, mine, 3))).toBeNull();
    const diff = root.querySelector('.diff-view pre')!.firstChild!;
    expect(quotable(root, select(diff, 0, diff, 7))).toBeNull();
    root.remove();
  });
});