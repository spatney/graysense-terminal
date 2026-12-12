import { describe, expect, it } from 'vitest';
import { closePaneSplit, openBesideSplit } from '../lib/bays';
import type { BayDto } from '../lib/types';
import { shownBays } from './Workspace';

const bay = (id: number, more: { compare?: number; owner?: number } = {}) => ({ id, kind: more.owner != null ? 'shell' : 'agent', owner: more.owner ?? null, agent: more.owner != null ? null : { compare: more.compare } }) as unknown as BayDto;

describe('what the main area shows', () => {
  it('shows the session in front, or the side-by-side view it is in, unless maximized', () => {
    const bays = [bay(1), bay(2), bay(3), bay(4, { owner: 1 })];
    expect(shownBays(bays, bays[0], [], false)).toEqual({ visible: [bays[0]], comparing: false });
    // In the split's order, whichever of them is in front.
    expect(shownBays(bays, bays[2], [3, 1], false)).toEqual({ visible: [bays[2], bays[0]], comparing: false });
    expect(shownBays(bays, bays[0], [3, 1], false).visible).toEqual([bays[2], bays[0]]);
    // A session outside the split shows alone; maximized, so does one in it.
    expect(shownBays(bays, bays[1], [3, 1], false).visible).toEqual([bays[1]]);
    expect(shownBays(bays, bays[0], [3, 1], true).visible).toEqual([bays[0]]);
    // A session's own terminal is in its drawer, never a pane; a split left with one pane is none.
    expect(shownBays(bays, bays[0], [1, 4], false).visible).toEqual([bays[0]]);
  });

  it('shows the copies of a comparison side by side while one of them is in front', () => {
    const bays = [bay(1), bay(2, { compare: 1 }), bay(3), bay(4, { compare: 1 })];
    expect(shownBays(bays, bays[1], [], false)).toEqual({ visible: [bays[1], bays[3]], comparing: true });
    expect(shownBays(bays, bays[0], [], false)).toEqual({ visible: [bays[0]], comparing: false });
    // A pane maximized elsewhere doesn't hide them; one of them maximized in a split shows alone.
    expect(shownBays(bays, bays[1], [], true)).toEqual({ visible: [bays[1], bays[3]], comparing: true });
    expect(shownBays(bays, bays[1], [2, 3], true)).toEqual({ visible: [bays[1]], comparing: false });
    // The last copy left is a session like any other.
    expect(shownBays([bays[0], bays[1]], bays[1], [], false)).toEqual({ visible: [bays[1]], comparing: false });
  });

  it('opens and closes panes as the core does', () => {
    expect(openBesideSplit([], 1, 2)).toEqual([1, 2]);
    // From a session outside it, a new split starts; at four, the earliest other than the one in front gives way.
    expect(openBesideSplit([1, 2], 3, 4)).toEqual([3, 4]);
    expect(openBesideSplit([3, 4, 5, 6], 4, 7)).toEqual([4, 5, 6, 7]);
    expect(openBesideSplit([1, 2], 2, 2)).toEqual([1, 2]);
    expect(closePaneSplit([1, 2, 3], 2)).toEqual([1, 3]);
    expect(closePaneSplit([1, 2], 2)).toEqual([]);
  });
});
