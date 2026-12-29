// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { readSessionFile, runCommand, saveSessionFile, tryAct } from '../../lib/api';
import { useUi } from '../../lib/store';
import type { Action, AppDto, BayDto, ItemDto, MissionDto, Settings, SubagentDto } from '../../lib/types';
import { appSource } from './host';
import { browserBackend } from './client';
import { type AppCall, AppReader, AppWriter, base64, UPLOAD_LIMIT, UPLOAD_PART } from './protocol';

const save = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({ tryAct: vi.fn(), readSessionFile: vi.fn(), runCommand: vi.fn(), saveSessionFile: vi.fn() }));
vi.mock('../../lib/platform', () => ({ native: { invoke: save }, invoke: vi.fn() }));

const app = { focused: 2, split: [], setup: null } as Partial<AppDto> as AppDto;
const chat = { id: 2, kind: 'agent', cwd: 'C:\\project', agent: { sessionId: 'chat', incognito: false, canRewind: true } } as BayDto;
const privateChat = { id: 3, kind: 'agent', title: 'secret', agent: { sessionId: 'private', incognito: true } } as BayDto;
const login = { id: 4, kind: 'shell', title: 'secret', privateShell: true } as BayDto;

afterEach(() => {
  useUi.setState(useUi.getInitialState(), true);
  vi.clearAllMocks();
});

function paired() {
  useUi.setState({
    ready: true, app, settings: { show_reasoning: false } as Settings, bays: [chat, privateChat, login],
    drafts: { 2: 'draft', 3: 'secret' },
    missions: [{ id: 1, title: 'secret', sessionId: 'private', bay: null }, { id: 2, title: 'secret', sessionId: null, private: true, bay: null }] as MissionDto[],
    transcripts: {
      2: [{ type: 'user', text: 'Hello', eventId: 'e1', files: [] }, { type: 'reasoning', text: 'secret', done: true }],
      3: [{ type: 'user', text: 'secret', files: [] }],
    },
    mcp: { servers: { Ok: [{ name: 'sample', config: { env: { SAMPLE: 'secret' } } }] } } as UiMcp,
  });
  const source = appSource();
  const off = source.watch(vi.fn(), vi.fn());
  const peer = source.open();
  const view = peer.screen();
  if (view.kind !== 'app') throw new Error('Expected app');
  const send = (call: AppCall) => peer.input({ type: 'app', epoch: view.epoch, call });
  return { peer, send, off, view };
}

type UiMcp = ReturnType<typeof useUi.getState>['mcp'];

it('omits private domains and pauses both directions across private screens, even for an old queued request', async () => {
  const { peer, send, off, view } = paired();
  expect(JSON.stringify(view)).not.toContain('secret');
  expect(view.state?.bays.map((b) => b.id)).toEqual([2]);
  await expect(send({ kind: 'action', action: { type: 'focusBay', bay: 3 } })).rejects.toThrow();
  await expect(send({ kind: 'query', name: 'terminal_spawn', args: {} })).rejects.toThrow();
  await expect(send({ kind: 'query', name: 'remote_google_sign_in', args: {} })).rejects.toThrow();
  for (const focused of [3, 4]) {
    useUi.setState({ app: { ...app, focused } });
    expect(peer.screen()).toMatchObject({ state: null });
    await expect(send({ kind: 'action', action: { type: 'focusBay', bay: 2 } })).rejects.toThrow();
  }
  useUi.setState({ app, overlay: { kind: 'remote' } });
  expect(peer.screen()).toMatchObject({ state: null });
  useUi.setState({ overlay: null });
  expect(peer.screen()).not.toMatchObject({ state: null });
  await expect(send({ kind: 'action', action: { type: 'send', bay: 2, text: 'old' } })).rejects.toThrow();
  expect(tryAct).not.toHaveBeenCalled();
  off();
});

it('shares what Copilot says about missions, but not about private ones', async () => {
  const { peer, send, off } = paired();
  const mission = (id: number, over: Partial<MissionDto> = {}) => ({ id, title: `m${id}`, sessionId: null, bay: null, ...over }) as MissionDto;
  const same = (id: number, missions: number[], why: string) => ({ id, missions, title: 't', why });
  useUi.setState({
    missions: [mission(5), mission(6), mission(7, { private: true })],
    organizer: { reading: null, report: { id: 1, filed: 1, tagged: 2, left: 0, asked: true }, same: [same(8, [5, 6], 'alike'), same(9, [5, 7], 'secret')] },
    // No private session is open anymore, but what's said can still be about one.
    bays: [chat],
    toasts: [{ id: 1, level: 'ok', text: 'Combined 2 missions', action: null, born: 0 }, { id: 2, level: 'ok', text: 'Combined 2 missions into “secret”', action: null, born: 0, private: true }],
  });
  const view = peer.screen();
  if (view.kind !== 'app') throw new Error('Expected app');
  expect(view.state?.organizer).toEqual({ reading: null, report: { id: 1, filed: 1, tagged: 2, left: 0, asked: true }, same: [same(8, [5, 6], 'alike')] });
  expect(view.state?.toasts.map((t) => t.id)).toEqual([1]);
  const actions: Action[] = [{ type: 'missionsOrganize' }, { type: 'missionsUndo', id: 1 }, { type: 'missionsCombine', ids: [5, 6], title: 't', same: 8 }, { type: 'missionSetTags', id: 5, tags: ['ci'] }, { type: 'missionTag', id: 5, tag: 'ci', on: true }];
  for (const action of actions) {
    await send({ kind: 'action', action });
    expect(tryAct).toHaveBeenLastCalledWith(action);
  }
  off();
});

it('binds retry, file confirmation and replies to their original turns rather than a mutable index', async () => {
  const { send, off } = paired();
  const retry = { type: 'rewindStart', then: 'retry', bay: 2, index: 0 } as const;
  await expect(send({ kind: 'action', action: retry, eventId: 'stale' })).rejects.toThrow();
  await send({ kind: 'action', action: retry, eventId: 'e1' });
  expect(tryAct).toHaveBeenCalledWith({ ...retry, eventId: 'e1' });
  await expect(send({ kind: 'action', action: { type: 'rewindConfirm', bay: 2, requestId: 'stale', restoreFiles: true } })).rejects.toThrow();
  useUi.setState({ transcripts: { 2: [{ type: 'ask', requestId: 'new', question: 'Ready?', freeform: false, choices: ['Yes'], outcome: null, pending: true }] } });
  const reply = { kind: 'ask', answer: 'Yes', freeform: false } as const;
  const action = { type: 'reply', bay: 2, index: 0, reply } as const;
  await expect(send({ kind: 'action', action, requestId: 'old' })).rejects.toThrow();
  await send({ kind: 'action', action, requestId: 'new' });
  expect(tryAct).toHaveBeenLastCalledWith({ type: 'remoteReply', bay: 2, requestId: 'new', reply });
  off();
});

it('updates the actual host draft without overwriting simultaneous host edits', async () => {
  const { send, view, off } = paired();
  const write = (bay: number) => send({ kind: 'ui', changes: [{ key: 'drafts', bay, before: 'draft', value: 'edited' }] });
  await write(2);
  expect(useUi.getState().drafts[2]).toBe('edited');
  expect(view.state?.drafts[2]).toBe('draft');
  await expect(write(3)).rejects.toThrow();
  useUi.setState({ drafts: { 2: 'host change' } });
  await expect(write(2)).rejects.toThrow('another device');
  expect(useUi.getState().drafts[2]).toBe('host change');
  off();
});

it('only reads and saves files for a shared session, never as a generic host write', async () => {
  const { send, off } = paired();
  const path = 'C:\\project\\src\\app.ts';
  const args = { bay: 2, path, revision: 'original', text: 'next' };
  const write = { kind: 'query', name: 'save_session_file', args } as const;
  await send({ kind: 'query', name: 'read_session_file', args: { bay: 2, path } });
  expect(readSessionFile).toHaveBeenCalledExactlyOnceWith(2, path);
  await send(write);
  expect(saveSessionFile).toHaveBeenCalledExactlyOnceWith(2, path, 'original', 'next');
  for (const bad of [{ bay: 3 }, { path: 'C:\\project-old\\app.ts' }, { revision: null }, { text: 'a'.repeat(1024 * 1024 + 1) }]) {
    await expect(send({ ...write, args: { ...args, ...bad } })).rejects.toThrow();
  }
  useUi.setState({ bays: [{ ...chat, cwd: 'C:\\other' }] });
  await expect(send(write)).rejects.toThrow();
  expect(saveSessionFile).toHaveBeenCalledTimes(1);
  off();
});

it('runs a command from a shared session, never in a private one', async () => {
  const { send, off } = paired();
  const run = (bay: number) => send({ kind: 'query', name: 'run_command', args: { bay, command: 'npm test', lang: 'powershell' } });
  await run(2);
  await expect(run(3)).rejects.toThrow();
  expect(runCommand).toHaveBeenCalledExactlyOnceWith(2, 'npm test', 'powershell');
  off();
});

it('shows what a shared session\'s subagents did, never a private one\'s, and can stop only its own', async () => {
  const { peer, send, off, view } = paired();
  const sub = (name: string) => ({ id: 'a', name, state: 'running', step: 'Read', target: 'a.ts' }) as SubagentDto;
  const said = (text: string) => ({ ready: true, items: [{ type: 'reasoning', text: 'secret', done: true }, { type: 'assistant', text, done: true }] as ItemDto[] });
  const row = (state: SubagentDto['state']): ItemDto => ({ type: 'subagent', ...sub('review'), state });
  useUi.setState({
    subagents: { 2: [sub('review')], 3: [sub('secret')] }, threads: { '2:a': said('No bugs.'), '3:a': said('secret') },
    transcripts: { 2: [row('running'), row('done'), row('failed')], 3: [{ type: 'assistant', text: 'secret', done: true }] },
  });
  const screen = peer.screen();
  if (screen.kind !== 'app' || !screen.state) throw new Error('Expected shared state');
  expect(JSON.stringify(screen)).not.toContain('secret');
  expect(screen.state.threads!['2:a'].items).toEqual([{ type: 'assistant', text: 'No bugs.', done: true }]);
  // A page opened before 0.17 reads how they're going its own way.
  expect(screen.state.transcripts[0].items.map(([, item]) => item)).toMatchObject([{ state: 'running', done: null, current: 'Read a.ts' }, { done: true }, { done: false }]);
  for (const type of ['subagentShow', 'subagentStop'] as const) {
    await send({ kind: 'action', action: { type, bay: 2, agent: 'a' } });
    expect(tryAct).toHaveBeenLastCalledWith({ type, bay: 2, agent: 'a' });
    await expect(send({ kind: 'action', action: { type, bay: 3, agent: 'a' } })).rejects.toThrow();
  }
  // The browser shows them as the desktop does; a host that doesn't have them yet leaves none.
  const link = browserBackend({ send: vi.fn(), close: vi.fn() }, view.epoch, vi.fn());
  link.update(screen.state);
  expect(useUi.getState()).toMatchObject({ subagents: { 2: [{ name: 'review' }] }, threads: { '2:a': { ready: true } } });
  link.close();
  const { subagents: _s, threads: _t, ...older } = screen.state;
  const old = browserBackend({ send: vi.fn(), close: vi.fn() }, view.epoch, vi.fn());
  old.update(older);
  expect(useUi.getState()).toMatchObject({ subagents: {}, threads: {} });
  old.close();
  off();
});

it('uses the read-only preview on hosts without the file editor', async () => {
  const { view, off } = paired();
  if (!view.state) throw new Error('Expected shared state');
  const send = vi.fn().mockResolvedValue('only the start');
  const link = browserBackend({ send, close: vi.fn() }, view.epoch, vi.fn());
  link.update({ ...view.state, fileEditor: undefined });
  const path = 'C:\\project\\notes.txt';
  await expect(link.backend.invoke('read_session_file', { bay: 2, path })).resolves.toMatchObject({ text: 'only the start', revision: null });
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ call: { kind: 'query', name: 'read_text', args: { path } } }));
  link.close();
  off();
});

it('rechecks visibility when the same history is shared before and after a chat becomes private', () => {
  const { peer, off } = paired();
  const items = [{ id: 'chat', title: 'Example', modified: '', modifiedTs: 1, pinned: false, external: false, folder: null, openBay: 2 }];
  const sessions = { loaded: true, items };
  const read = () => {
    const screen = peer.screen();
    if (screen.kind !== 'app') throw new Error('Expected app');
    return screen.state?.sessions;
  };
  useUi.setState({ sessions });
  expect(read()).toBe(sessions);
  useUi.setState({ drafts: { 2: 'typing' } });
  expect(read()).toBe(sessions);
  useUi.setState({ app: { ...app, focused: null }, bays: [{ ...chat, agent: { ...chat.agent!, incognito: true } }] });
  expect(read()?.items).toEqual([]);
  off();
});

it('keeps small edits exact across long unchanged prefixes, suffixes and emoji', () => {
  const { view, off } = paired();
  if (!view.state) throw new Error('Expected shared state');
  const writer = new AppWriter();
  const reader = new AppReader();
  let revision = 0;
  const left = 'abc'.repeat(3000);
  const right = 'xyz'.repeat(3000);
  for (const text of ['', 'a', 'longer\n"quoted"', '🙂', '🙃', '', '']) {
    const drafts = { 2: left + text + right };
    const delta = writer.encode({ ...view, state: { ...view.state, drafts } });
    if (revision > 0) expect(JSON.stringify(delta).length).toBeLessThan(200);
    const received = reader.decode(JSON.parse(JSON.stringify(delta)), ++revision);
    expect(received.state?.drafts).toEqual(drafts);
  }
  off();
});

it('transfers a device file in order, saves once at the size limit and never sends the draft', async () => {
  const { peer, view, off } = paired();
  if (!view.state) throw new Error('Expected shared state');
  const link = browserBackend({ send: (input) => peer.input(input), close: vi.fn() }, view.epoch, vi.fn());
  link.update(view.state);
  const path = 'C:\\test\\remote-attachments\\copy\\Résumé.txt';
  save.mockResolvedValueOnce(path);
  const bytes = new Uint8Array(UPLOAD_LIMIT);
  bytes.set([1, 2, 3], UPLOAD_PART - 1);
  bytes[bytes.length - 1] = 4;
  const file = new File([bytes], 'Résumé.txt');
  const progress = vi.fn();
  const signal = new AbortController().signal;
  try {
    await expect(link.backend.upload(2, file, signal, progress)).resolves.toBe(path);
    expect(save).toHaveBeenCalledTimes(1);
    const [command, data, options] = save.mock.calls[0];
    expect(command).toBe('save_remote_attachment');
    expect(Buffer.from(data).equals(Buffer.from(bytes))).toBe(true);
    expect(Buffer.from(options.headers['x-graysense-name'], 'base64').toString()).toBe(file.name);
    expect(progress).toHaveBeenLastCalledWith(bytes.length);
    await expect(link.backend.upload(2, new File([bytes, 'x'], 'large.bin'), signal, progress)).rejects.toThrow('10 MB');
    const cancel = new AbortController();
    await expect(link.backend.upload(2, file, cancel.signal, () => cancel.abort())).rejects.toThrow();
    expect(save).toHaveBeenCalledTimes(1);
    expect(tryAct).not.toHaveBeenCalled();
    expect(useUi.getState().drafts[2]).toBe('draft');
  } finally {
    link.close();
    off();
  }
}, 15_000);

it('rejects private, oversized, out-of-order and cross-device upload parts and drops them on pause', async () => {
  const { send, off } = paired();
  const part = { kind: 'upload', id: 'a'.repeat(32), bay: 2, sessionId: 'chat', name: 'data.txt', size: 1, offset: 0, bytes: 'YQ==' } as const;
  await expect(send({ ...part, bay: 3, sessionId: 'private' })).rejects.toThrow();
  await expect(send({ ...part, sessionId: 'old' })).rejects.toThrow();
  await expect(send({ ...part, size: UPLOAD_LIMIT + 1 })).rejects.toThrow();
  await expect(send({ ...part, name: '..\\data.txt' })).rejects.toThrow();
  await expect(send({ kind: 'query', name: 'save_remote_attachment', args: {} })).rejects.toThrow();
  const source = appSource();
  const stop = source.watch(vi.fn(), vi.fn());
  const first = source.open(), second = source.open();
  const start = { ...part, size: UPLOAD_PART + 1, bytes: base64(new Uint8Array(UPLOAD_PART)) };
  const last = { ...part, size: start.size, offset: UPLOAD_PART };
  const put = (peer: typeof first, call: AppCall) => {
    const view = peer.screen();
    if (view.kind !== 'app') throw new Error('Expected app');
    return peer.input({ type: 'app', epoch: view.epoch, call });
  };
  await expect(put(first, last)).rejects.toThrow();
  await put(first, start);
  await expect(put(second, last)).rejects.toThrow();
  await expect(put(first, { ...last, name: 'other.txt' })).rejects.toThrow();
  useUi.setState({ overlay: { kind: 'remote' } });
  useUi.setState({ overlay: null });
  await expect(put(first, last)).rejects.toThrow();
  expect(save).not.toHaveBeenCalled();
  stop();
  off();
});

it('uses the existing image channel on older hosts but never opens their native file picker', async () => {
  const { view, off } = paired();
  if (!view.state) throw new Error('Expected shared state');
  const send = vi.fn().mockResolvedValue('image.png');
  const link = browserBackend({ send, close: vi.fn() }, view.epoch, vi.fn());
  link.update({ ...view.state, uploadLimit: undefined });
  const signal = new AbortController().signal;
  await expect(link.backend.upload(2, new File(['spec'], 'spec.md'), signal, vi.fn())).rejects.toThrow('Update Graysense');
  await link.backend.upload(2, new File(['data'], 'shot.png', { type: 'image/png' }), signal, vi.fn());
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ call: { kind: 'query', name: 'save_pasted_image', args: { bytes: 'ZGF0YQ==' } } }));
  link.close();
  off();
});
