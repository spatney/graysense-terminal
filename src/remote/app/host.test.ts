// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { tryAct } from '../../lib/api';
import { useUi } from '../../lib/store';
import type { AppDto, BayDto, Settings } from '../../lib/types';
import { appSource } from './host';
import { type AppCall, AppReader, AppWriter } from './protocol';

vi.mock('../../lib/api', () => ({ tryAct: vi.fn() }));

const app = { focused: 2, split: [], setup: null } as Partial<AppDto> as AppDto;
const chat = { id: 2, kind: 'agent', agent: { sessionId: 'chat', incognito: false, canRewind: true } } as BayDto;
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
