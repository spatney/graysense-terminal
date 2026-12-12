import { create } from 'zustand';

/**
 * Tips: now and then, a line under the message box about something you haven't used yet. What
 * you do is counted on this PC (`used`); a tip shows while it would help, until you dismiss it or
 * do what it says, and a new one shows at most once a day.
 */

/** How often you've done each thing tips are about. */
export type Usage = Record<string, number>;

export interface Tip {
  id: string;
  /** Keys it's about, said first. */
  keys?: string[];
  text: string;
  /** It would help now. */
  due: (u: Usage, agents: number) => boolean;
}

export const TIPS: Tip[] = [
  { id: 'mention', text: 'Type @ in the message box to attach a file by its name.', due: (u) => (u.sent ?? 0) >= 5 && !u.mention },
  { id: 'jump', keys: ['Ctrl', 'Shift', 'A'], text: 'goes to the next approval or question waiting for you, in any session.', due: (u) => (u.answered ?? 0) >= 3 && !u.jump },
  { id: 'bar', keys: ['Ctrl', 'K'], text: 'finds sessions, files and notes; type > for commands.', due: (u) => (u.sent ?? 0) >= 8 && !u.bar },
  { id: 'overview', keys: ['Ctrl', 'Shift', 'O'], text: 'shows every agent at a glance.', due: (u, agents) => agents >= 3 && !u.overview },
];

interface TipState {
  usage: Usage;
  /** The day each tip first showed. */
  shown: Record<string, string>;
  /** Tips dismissed. */
  gone: string[];
}

const KEY = 'gs-tips';

function load(): TipState {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<TipState>;
    return { usage: v.usage ?? {}, shown: v.shown ?? {}, gone: v.gone ?? [] };
  } catch {
    return { usage: {}, shown: {}, gone: [] };
  }
}

export const useTips = create<TipState>(load);

useTips.subscribe((s) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Tips aren't worth an error.
  }
});

/** Count something you did (`what`), so tips about it stop. */
export function used(what: string) {
  useTips.setState((s) => ({ usage: { ...s.usage, [what]: (s.usage[what] ?? 0) + 1 } }));
}

export function dismissTip(id: string) {
  useTips.setState((s) => ({ gone: [...s.gone, id] }));
}

/**
 * The tip for now: one already showing that would still help, or else (if none started today) the
 * next that would. Returns it and whether it starts showing today.
 */
export function pickTip(s: TipState, agents: number, today: string): { tip: Tip; fresh: boolean } | null {
  const live = TIPS.filter((t) => !s.gone.includes(t.id) && t.due(s.usage, agents));
  const showing = live.find((t) => s.shown[t.id]);
  if (showing) return { tip: showing, fresh: false };
  if (Object.values(s.shown).includes(today)) return null;
  const next = live[0];
  return next ? { tip: next, fresh: true } : null;
}

/** Mark `id` as showing from `today`. */
export function showingTip(id: string, today: string) {
  useTips.setState((s) => (s.shown[id] ? {} : { shown: { ...s.shown, [id]: today } }));
}
