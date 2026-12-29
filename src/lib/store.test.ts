import { beforeEach, describe, expect, it } from 'vitest';
import { applyUpdate, useUi } from './store';
import type { AgentDto, BayDto, ItemDto, SubagentDto, UiUpdate } from './types';

const user = { type: 'user', text: 'Explain', files: [], took: null, eventId: 'e1' } as ItemDto;
const answer = (text: string, done = false) => ({ type: 'assistant', text, done }) as ItemDto;

beforeEach(() => useUi.setState({ seq: -1, transcripts: {}, transcriptFrom: {}, bays: [], subagents: {}, threads: {} }));

describe('transcript updates', () => {
  it('add streamed text to the end of an item and leave the others as they were', () => {
    applyUpdate({ seq: 1, full: true, transcripts: [{ bay: 1, len: 2, from: 0, items: [[0, user], [1, answer('The build')]] }] } as UiUpdate);
    const before = useUi.getState().transcripts[1];
    applyUpdate({ seq: 2, full: false, transcripts: [{ bay: 1, len: 2, from: 0, items: [], appends: [{ i: 1, field: 'text', text: ' runs in three stages.' }] }] } as UiUpdate);
    const after = useUi.getState().transcripts[1];
    expect(after[1]).toEqual(answer('The build runs in three stages.'));
    // The message before it is the same object, so what shows it needn't render again.
    expect(after[0]).toBe(before[0]);
    expect(before[1]).toEqual(answer('The build'));
  });

  it('hold a long conversation from its window, adding earlier items when they come and dropping them when it moves on', () => {
    applyUpdate({ seq: 1, full: true, transcripts: [{ bay: 1, len: 4, from: 2, items: [[2, user], [3, answer('Latest')]] }] } as UiUpdate);
    let items = useUi.getState().transcripts[1];
    expect(items.length).toBe(4);
    expect(0 in items).toBe(false);
    const seen: number[] = [];
    items.forEach((_, i) => seen.push(i));
    expect(seen).toEqual([2, 3]);
    // Earlier items asked for.
    applyUpdate({ seq: 2, full: false, transcripts: [{ bay: 1, len: 4, from: 0, items: [[0, user], [1, answer('First')]] }] } as UiUpdate);
    items = useUi.getState().transcripts[1];
    expect(items.map((it) => (it.type === 'assistant' ? it.text : it.type))).toEqual(['user', 'First', 'user', 'Latest']);
    // The window moves on.
    applyUpdate({ seq: 3, full: false, transcripts: [{ bay: 1, len: 4, from: 2, items: [] }] } as UiUpdate);
    items = useUi.getState().transcripts[1];
    expect([0 in items, 1 in items, 2 in items]).toEqual([false, false, true]);
    expect(useUi.getState().transcriptFrom[1]).toBe(2);
  });
});

describe('bay updates', () => {
  const bay = (id: number, title: string) => ({ id, kind: 'shell', title, cwd: 'C:\\app', folder: 'app', agent: null, shell: null, owner: null }) as BayDto;

  it('change only the bays that changed, in place', () => {
    applyUpdate({ seq: 1, full: true, bays: [bay(1, 'one'), bay(2, 'two')] } as UiUpdate);
    const [one] = useUi.getState().bays;
    applyUpdate({ seq: 2, full: false, bayChanges: [bay(2, 'two, renamed')] } as UiUpdate);
    const bays = useUi.getState().bays;
    expect(bays.map((b) => b.title)).toEqual(['one', 'two, renamed']);
    expect(bays[0]).toBe(one);
  });

  it('change only the fields that came, so lists that did not change are the same ones', () => {
    const agent = { status: { kind: 'idle' }, changedFiles: ['a.ts'], canvases: [] } as unknown as AgentDto;
    applyUpdate({ seq: 1, full: true, bays: [{ ...bay(1, 'one'), copyBranch: 'fix', agent }] } as UiUpdate);
    applyUpdate({ seq: 2, full: false, bayChanges: [{ id: 1, copyBranch: null, agent: { status: { kind: 'thinking' } } }] } as unknown as UiUpdate);
    const [b] = useUi.getState().bays;
    expect(b).toMatchObject({ title: 'one', copyBranch: null, agent: { status: { kind: 'thinking' } } });
    expect(b.agent!.changedFiles).toBe(agent.changedFiles);
    expect(b.agent!.canvases).toBe(agent.canvases);
  });
});

describe('subagents', () => {
  const sub = (id: string, tools = 0) => ({ id, tools }) as SubagentDto;
  const ids = (bay: number) => useUi.getState().subagents[bay]?.map((x) => `${x.id}:${x.tools}`);
  const said = (agent: string, over = {}) => ({ bay: 1, agent, len: 1, from: 0, items: [[0, user]], ...over });
  const update = (u: object) => applyUpdate({ seq: 2, full: false, ...u } as UiUpdate);

  it('come and change one by one, until some are taken back', () => {
    update({ full: true, subagents: [{ bay: 1, all: true, list: [sub('a'), sub('b')] }] });
    const [a] = useUi.getState().subagents[1];
    update({ subagents: [{ bay: 1, all: false, list: [sub('b', 3), sub('c')] }] });
    expect(ids(1)).toEqual(['a:0', 'b:3', 'c:0']);
    expect(useUi.getState().subagents[1][0]).toBe(a);
    // What one that's gone said goes with it.
    update({ transcripts: [said('a'), said('c')] });
    update({ subagents: [{ bay: 1, all: true, list: [sub('a')] }] });
    expect(ids(1)).toEqual(['a:0']);
    expect(Object.keys(useUi.getState().threads)).toEqual(['1:a']);
    // So does all of it when the session closes.
    update({ bays: [] });
    expect(useUi.getState()).toMatchObject({ subagents: {}, threads: {} });
  });

  it('say things apart from the session, a long conversation in pieces', () => {
    update({ full: true, subagents: [{ bay: 1, all: true, list: [sub('a')] }], transcripts: [{ bay: 1, len: 1, from: 0, items: [[0, user]] }] });
    const chat = useUi.getState().transcripts;
    update({ transcripts: [said('a', { len: 2, more: true })] });
    expect(useUi.getState().threads['1:a'].ready).toBe(false);
    update({ transcripts: [said('a', { len: 2, items: [[1, answer('Done.')]] })] });
    const thread = useUi.getState().threads['1:a'];
    expect(thread).toEqual({ ready: true, items: [user, answer('Done.')] });
    expect(useUi.getState().transcripts).toBe(chat);
    update({ transcripts: [said('a', { gone: true, len: 0, items: [] })] });
    expect(useUi.getState().threads).toEqual({});
  });
});

it('lets a toast say something else instead of showing another', () => {
  useUi.setState({ toasts: [] });
  const toast = (id: number, text: string) => ({ id, level: 'info' as const, text, action: null });
  applyUpdate({ seq: 1, full: false, toasts: [toast(1, 'Added a mission'), toast(2, 'Saved')] });
  applyUpdate({ seq: 2, full: false, toasts: [toast(1, 'Added 2 missions')] });
  expect(useUi.getState().toasts.map((t) => t.text)).toEqual(['Saved', 'Added 2 missions']);
});

it('keeps what is said while an incognito session is open private', () => {
  const toast = (id: number, over = {}) => ({ id, level: 'info' as const, text: `t${id}`, action: null, ...over });
  const bay = (incognito: boolean) => ({ id: 1, agent: { incognito } }) as BayDto;
  useUi.setState({ toasts: [], bays: [bay(false)] });
  applyUpdate({ seq: 1, full: false, toasts: [toast(1), toast(2, { private: true })] });
  applyUpdate({ seq: 2, full: false, bays: [bay(true)], toasts: [toast(3)] });
  applyUpdate({ seq: 3, full: false, bays: [], toasts: [toast(4)] });
  expect(useUi.getState().toasts.filter((t) => t.private).map((t) => t.id)).toEqual([2, 3]);
});
