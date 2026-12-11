import { beforeEach, describe, expect, it } from 'vitest';
import { applyUpdate, useUi } from './store';
import type { BayDto, ItemDto, UiUpdate } from './types';

const user = { type: 'user', text: 'Explain', files: [], took: null, eventId: 'e1' } as ItemDto;
const answer = (text: string, done = false) => ({ type: 'assistant', text, done }) as ItemDto;

beforeEach(() => useUi.setState({ seq: -1, transcripts: {}, bays: [] }));

describe('transcript updates', () => {
  it('add streamed text to the end of an item and leave the others as they were', () => {
    applyUpdate({ seq: 1, full: true, transcripts: [{ bay: 1, len: 2, items: [[0, user], [1, answer('The build')]] }] } as UiUpdate);
    const before = useUi.getState().transcripts[1];
    applyUpdate({ seq: 2, full: false, transcripts: [{ bay: 1, len: 2, items: [], appends: [{ i: 1, field: 'text', text: ' runs in three stages.' }] }] } as UiUpdate);
    const after = useUi.getState().transcripts[1];
    expect(after[1]).toEqual(answer('The build runs in three stages.'));
    // The message before it is the same object, so what shows it needn't render again.
    expect(after[0]).toBe(before[0]);
    expect(before[1]).toEqual(answer('The build'));
  });
});

describe('bay updates', () => {
  const bay = (id: number, title: string) => ({ id, kind: 'shell', title, cwd: 'C:\\app', folder: 'app', agent: null, shell: null }) as BayDto;

  it('change only the bays that changed, in place', () => {
    applyUpdate({ seq: 1, full: true, bays: [bay(1, 'one'), bay(2, 'two')] } as UiUpdate);
    const [one] = useUi.getState().bays;
    applyUpdate({ seq: 2, full: false, bayChanges: [bay(2, 'two, renamed')] } as UiUpdate);
    const bays = useUi.getState().bays;
    expect(bays.map((b) => b.title)).toEqual(['one', 'two, renamed']);
    expect(bays[0]).toBe(one);
  });
});
