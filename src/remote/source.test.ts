// @vitest-environment node
import { Terminal } from '@xterm/xterm';
import { afterEach, expect, it, vi } from 'vitest';
import { tryAct, writeTerminal } from '../lib/api';
import { useUi } from '../lib/store';
import type { AppDto, BayDto, ItemDto, Settings, ToolDto } from '../lib/types';
import { sourceFor, workspaceSource } from './source';
import { registerTerminal } from './terminals';

vi.mock('../lib/api', () => ({ tryAct: vi.fn(), writeTerminal: vi.fn() }));

const bay = { id: 2, kind: 'agent', title: 'Shared', folder: 'repo', cwd: 'C:\\repo', agent: { incognito: false, sessionId: 'abc', status: { label: 'Ready' } } } as BayDto;

afterEach(() => {
  useUi.setState({ bays: [], transcripts: {}, app: null, settings: null });
  vi.clearAllMocks();
});

it('projects only the selected chat and builds a fresh allow-listed action, not one from the wire', async () => {
  const items: ItemDto[] = [
    { type: 'user', text: 'Hello', files: ['private'] },
    { type: 'reasoning', text: 'private', done: false },
    { type: 'assistant', text: 'Streaming', done: false },
  ];
  useUi.setState({ bays: [bay], transcripts: { 2: items, 3: [{ type: 'user', text: 'private', files: [] }] } });
  const share = sourceFor(2);
  const source = share.open();
  expect(source.screen()).toMatchObject({ messages: [{ role: 'user', text: 'Hello' }, { role: 'assistant', text: 'Streaming' }] });
  expect(JSON.stringify(source.screen())).not.toContain('private');
  await source.input({ type: 'message', bay: 3, text: 'Next' });
  await expect(source.input({ type: 'setAutoApprove', on: true })).rejects.toThrow();
  await expect(source.input({ type: 'select', id: 3 })).rejects.toThrow();
  await expect(source.input({ type: 'create', folder: null })).rejects.toThrow();
  await expect(source.input({ type: 'keys', text: 'echo hello' })).rejects.toThrow();
  expect(writeTerminal).not.toHaveBeenCalled();
  expect(tryAct).toHaveBeenCalledExactlyOnceWith({ type: 'remoteSend', bay: 2, text: 'Next' });
  const end = vi.fn();
  const off = share.watch(vi.fn(), end);
  useUi.setState({ bays: [] });
  expect(end).toHaveBeenCalled();
  off();
  useUi.setState({ bays: [{ ...bay, agent: { ...bay.agent!, incognito: true } }] });
  expect(() => sourceFor(2)).toThrow();
});

it('uses only the selected live PTY, not its replacement, and mirrors parsed output', async () => {
  const terminal = new Terminal({ allowProposedApi: true });
  useUi.setState({ bays: [{ ...bay, kind: 'shell', agent: null, owner: null }] });
  const unregister = registerTerminal(2, terminal);
  const share = sourceFor(2);
  const source = share.open();
  const end = vi.fn();
  const off = share.watch(vi.fn(), end);
  await new Promise<void>((done) => terminal.write('Hello shell', done));
  expect(source.screen()).toMatchObject({ kind: 'shell', screen: expect.stringContaining('Hello shell') });
  await source.input({ type: 'keys', text: 'whoami\r', bay: 3 });
  await expect(source.input({ type: 'message', text: 'whoami' })).rejects.toThrow();
  unregister();
  expect(end).toHaveBeenCalled();
  await expect(source.input({ type: 'keys', text: 'stale' })).rejects.toThrow();
  expect(writeTerminal).toHaveBeenCalledExactlyOnceWith(2, 'whoami\r');
  off();
  terminal.dispose();
});

it('only accepts one-shot replies to the current, fully displayed request', async () => {
  const approval: ItemDto = {
    type: 'permission', requestId: 'one', kind: 'commands', command: 'npm test', paths: [], pending: true, what: 'Run', summary: 'npm test',
    headline: null, intention: null, warning: null, fileName: null, diff: null, diffTruncated: false, url: null, server: null, tool: null,
    toolDescription: null, args: null, canSession: true, outcome: null,
  };
  useUi.setState({ bays: [bay], transcripts: { 2: [approval] } });
  const source = sourceFor(2).open();
  const reply = { kind: 'permission', decision: 'once' };
  useUi.setState({ transcripts: { 2: [{ ...approval, diffTruncated: true }] } });
  expect(source.screen()).toMatchObject({ request: { type: 'local' } });
  await expect(source.input({ type: 'reply', id: 'one', reply })).rejects.toThrow();
  useUi.setState({ transcripts: { 2: [approval] } });
  await expect(source.input({ type: 'reply', id: 'one', reply: { ...reply, decision: 'session' } })).rejects.toThrow();
  await source.input({ type: 'reply', id: 'one', reply });
  useUi.setState({ transcripts: { 2: [{ type: 'ask', requestId: 'two', question: 'Which?', choices: ['A'], freeform: false, pending: true, outcome: null }] } });
  await expect(source.input({ type: 'reply', id: 'one', reply })).rejects.toThrow();
  await expect(source.input({ type: 'reply', id: 'two', reply: { kind: 'ask', answer: 'B', freeform: false } })).rejects.toThrow();
  expect(tryAct).toHaveBeenCalledExactlyOnceWith({ type: 'remoteReply', bay: 2, requestId: 'one', reply });
});

it('mirrors visible thinking and bounded tool previews, not hidden host data', () => {
  const tool: ToolDto = {
    type: 'tool', family: 'shell', name: 'powershell', label: 'Test', verb: 'Run', target: null, state: 'ok', started: 0, elapsed: 2,
    output: 'x'.repeat(50_000) + 'passed', args: { command: 'npm test', env: 'private' }, progress: null, files: [], error: null, result: null,
    hasApp: false, mcpServer: null, diff: null,
  };
  const items: ItemDto[] = [
    { type: 'user', text: 'Check this', files: ['private'] },
    { type: 'reasoning', text: 'Inspecting tests', done: true },
    tool,
    { ...tool, family: 'edit', diff: { added: 1, removed: 0, text: '+ change', truncated: false } },
    { ...tool, family: 'memory', output: 'private', target: 'private' },
    { type: 'recall', entries: [{ id: 1, text: 'private', reason: 'private', kind: 'note' }] },
    {
      type: 'subagent', id: 'private', parent: 'private', name: 'reviewer', kind: 'code-review', description: 'Review it', model: 'fast', effort: null, state: 'running', error: null,
      asking: false, tools: 3, step: 'Read', target: 'app.ts', tokens: 10, started: 0, since: 0, took: 0,
    },
    { type: 'assistant', text: '**Done**', done: false },
  ];
  useUi.setState({ bays: [bay], transcripts: { 2: items }, settings: { show_reasoning: true } as Settings });
  const share = sourceFor(2);
  const source = share.open();
  const changed = vi.fn();
  const off = share.watch(changed, vi.fn());
  const wire = JSON.stringify(source.screen());
  expect(wire).toContain('Inspecting tests');
  expect(wire).toContain('npm test');
  expect(wire).toContain('passed');
  expect(wire).toContain('+ change');
  // How a subagent is going, also in the words of pages opened before the host updated.
  expect(wire).toContain('"name":"reviewer"');
  expect(wire).toContain('"done":null,"current":"Read app.ts"');
  expect(wire).not.toContain('private');
  expect(wire.length).toBeLessThan(7000);
  useUi.setState({ settings: { show_reasoning: false } as Settings });
  expect(changed).toHaveBeenCalled();
  expect(JSON.stringify(source.screen())).not.toContain('Inspecting tests');
  off();
});

it('keeps workspace selections independent and checks control targets against live host state', async () => {
  const other = { ...bay, id: 3, title: 'Other', agent: { ...bay.agent!, status: { ...bay.agent!.status, busy: true } } };
  const hidden = { ...bay, id: 4, title: 'Private', agent: { ...bay.agent!, incognito: true } };
  const shell = { ...bay, id: 5, kind: 'shell' as const, title: 'Private', agent: null };
  const app = { focused: 2, defaultDir: 'C:\\default', models: [{ id: 'fast', name: 'Fast', efforts: ['low'] }] } as AppDto;
  useUi.setState({ app, bays: [bay, other, hidden, shell], transcripts: { 3: [{ type: 'user', text: 'Only in other', files: [] }] } });
  const share = workspaceSource(null);
  const a = share.open();
  const b = share.open();
  expect(JSON.stringify(a.screen())).not.toMatch(/Private|Only in other/);
  for (const id of [4, 5]) {
    await expect(a.input({ target: 2, type: 'select', id })).rejects.toThrow();
    await expect(a.input({ target: 2, type: 'create', folder: id })).rejects.toThrow();
  }
  await a.input({ type: 'select', target: 2, id: 3 });
  expect(a.screen()).toMatchObject({ title: 'Other', workspace: { active: 3 } });
  expect(b.screen()).toMatchObject({ title: 'Shared', workspace: { active: 2 } });
  await expect(a.input({ type: 'message', target: 2, text: 'stale' })).rejects.toThrow();
  await expect(a.input({ type: 'model', target: 3, model: 'unknown' })).rejects.toThrow();
  await expect(a.input({ type: 'model', target: 3, model: 'fast', effort: 'high' })).rejects.toThrow();
  await expect(a.input({ type: 'create', target: 3, folder: 'C:\\arbitrary' })).rejects.toThrow();
  expect(tryAct).not.toHaveBeenCalled();
  await a.input({ type: 'model', target: 3, model: 'fast', effort: 'low', autoApprove: true });
  await a.input({ type: 'stop', target: 3 });
  expect(tryAct).toHaveBeenCalledWith({ type: 'setModel', bay: 3, model: 'fast', effort: 'low' });
  expect(tryAct).toHaveBeenCalledWith({ type: 'abort', bay: 3 });
  useUi.setState({ bays: [bay] });
  expect(a.screen()).toMatchObject({ kind: 'home', workspace: { active: null } });
  await expect(a.input({ type: 'stop', target: 3 })).rejects.toThrow();
  vi.mocked(tryAct).mockImplementationOnce(async () => {
    useUi.setState({ bays: [bay, { ...bay, id: 6 }] });
    return 6;
  });
  await a.input({ type: 'create', target: null, folder: 2, dir: 'C:\\arbitrary' });
  expect(tryAct).toHaveBeenLastCalledWith({ type: 'remoteNewSession', folder: 2 });
  expect(a.screen().workspace?.active).toBe(6);
  expect(b.screen().workspace?.active).toBe(2);
});

it('exposes only the workspace terminal chosen on the host and never its replacement', async () => {
  const term = new Terminal({ allowProposedApi: true });
  const shell = { ...bay, kind: 'shell' as const, owner: null, agent: null };
  useUi.setState({ bays: [shell, { ...shell, id: 3 }] });
  const unregister = registerTerminal(2, term);
  const closed = vi.fn();
  const share = workspaceSource(2, closed);
  const off = share.watch(vi.fn(), vi.fn());
  const view = share.open();
  expect(view.screen().workspace?.tabs.map((t) => t.id)).toEqual([2]);
  await view.input({ type: 'keys', target: 2, text: 'hello' });
  unregister();
  const remove = registerTerminal(2, term);
  expect(closed).toHaveBeenCalledTimes(1);
  await expect(view.input({ type: 'keys', target: 2, text: 'stale' })).rejects.toThrow();
  expect(view.screen().workspace?.tabs).toEqual([]);
  expect(writeTerminal).toHaveBeenCalledExactlyOnceWith(2, 'hello');
  remove();
  off();
  term.dispose();
});
