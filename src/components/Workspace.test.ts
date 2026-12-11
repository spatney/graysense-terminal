import { describe, expect, it } from 'vitest';
import type { BayDto } from '../lib/types';
import { shownBays } from './Workspace';

const bay = (id: number, compare?: number) => ({ id, kind: 'agent', agent: { compare } }) as unknown as BayDto;

describe('comparing models', () => {
  it('shows the copies side by side while one of them is in front, and the layout otherwise', () => {
    const bays = [bay(1), bay(2, 1), bay(3), bay(4, 1)];
    expect(shownBays(bays, bays[1], 'focus', false)).toEqual({ visible: [bays[1], bays[3]], comparing: true });
    expect(shownBays(bays, bays[0], 'focus', false)).toEqual({ visible: [bays[0]], comparing: false });
    // Maximized, it's just the one.
    expect(shownBays(bays, bays[1], 'grid', true)).toEqual({ visible: [bays[1]], comparing: false });
    // The last copy left is a tab like any other.
    expect(shownBays([bays[0], bays[1]], bays[1], 'grid', false)).toEqual({ visible: [bays[0], bays[1]], comparing: false });
  });
});