import { beforeEach, describe, expect, it } from 'vitest';
import { applyUpdate, useUi } from './store';
import type { BayDto, ItemDto, UiUpdate } from './types';

const user = { type: 'user', text: 'Explain', files: [], took: null, eventId: 'e1' } as ItemDto;
const answer = (text: string, done = false) => ({ type: 'assistant', text, done }) as ItemDto;

beforeEach(() => useUi.setState({ seq: -1, transcripts: {}, transcriptFrom: {}, bays: [] }));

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
});
