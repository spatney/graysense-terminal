import { describe, expect, it } from 'vitest';
import { notesIn } from './changelog';
import { TIPS, pickTip } from './tips';

const tip = (id: string) => TIPS.find((t) => t.id === id)!;

describe('tips', () => {
  it('show one that would help, keep it until it is dismissed or done, and start at most one a day', () => {
    const fresh = { usage: { sent: 9 }, shown: {}, gone: [] as string[] };
    expect(pickTip(fresh, 1, 'Mon')).toEqual({ tip: tip('mention'), fresh: true });
    const showing = { ...fresh, shown: { mention: 'Mon' } };
    expect(pickTip(showing, 1, 'Tue')).toEqual({ tip: tip('mention'), fresh: false });
    // Dismissed: nothing new until tomorrow, then the next one.
    const dismissed = { ...showing, gone: ['mention'] };
    expect(pickTip(dismissed, 1, 'Mon')).toBeNull();
    expect(pickTip(dismissed, 1, 'Tue')).toEqual({ tip: tip('bar'), fresh: true });
    // Done what it says: it goes.
    expect(pickTip({ ...showing, usage: { sent: 9, mention: 1, bar: 1 } }, 1, 'Tue')).toBeNull();
    // Only when it would help.
    expect(pickTip({ usage: {}, shown: {}, gone: [] }, 3, 'Mon')).toEqual({ tip: tip('overview'), fresh: true });
  });
});

describe("what's new", () => {
  const log = '# Changelog\n\nIntro.\n\n## 0.5.0 — 2026-12-12\n\n### Faster\n\n- Streams.\n\n## 0.4.0 — 2026-11-15\n\n- Undo.\n';

  it("reads a version's notes, or the latest", () => {
    expect(notesIn(log, '0.4.0')).toEqual({ version: '0.4.0', notes: '- Undo.' });
    expect(notesIn(log)).toEqual({ version: '0.5.0', notes: '### Faster\n\n- Streams.' });
    expect(notesIn(log, '9.9.9')).toBeNull();
  });
});
