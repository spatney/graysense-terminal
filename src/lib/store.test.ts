import { beforeEach, describe, expect, it } from 'vitest';
import { applyUpdate, useUi } from './store';
import type { ItemDto, UiUpdate } from './types';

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
