import type { BayDto, BayId, PanelId } from './types';

/** At most this many sessions show side by side (engine/panes.rs). */
export const MAX_PANES = 4;

/** Below this window width the sidebar shows as a rail of icons, and opens over the sessions. */
export const NARROW_WINDOW = '(max-width: 860px)';

/** A bay's status dot: attention, error, offline, booting, busy or idle. */
export function statusClass(b: BayDto): string {
  const s = b.agent?.status;
  if (!s) return 'idle';
  if (s.attention) return 'attention';
  if (s.kind === 'error') return 'error';
  if (s.kind === 'offline' || s.kind === 'booting') return s.kind;
  return s.busy ? 'busy' : 'idle';
}

/** The sessions and terminals of their own, in order: not a session's own terminal (that's in its drawer). */
export function topBays(bays: BayDto[]): BayDto[] {
  return bays.filter((b) => b.owner == null);
}

/** Session `owner`'s own terminal, if it has one. */
export function ownedShell(bays: BayDto[], owner: BayId): BayDto | null {
  return bays.find((b) => b.owner === owner) ?? null;
}

/** Customize's tabs: each is its own `side_panel` value, so an agent can open one. */
export const CUSTOMIZE_TABS = ['mcp', 'plugins', 'prompts', 'skills'] as const;
export type CustomizeTab = (typeof CUSTOMIZE_TABS)[number];
export type PageId = 'missions' | 'memory' | 'customize' | 'settings';

export const isCustomizeTab = (p: string | null | undefined): p is CustomizeTab => CUSTOMIZE_TABS.includes(p as CustomizeTab);

/** The page shown in the main area in place of the sessions, if any (the sessions are the sidebar's list). */
export function pageOf(panel: PanelId | 'hidden' | null | undefined): PageId | null {
  if (!panel || panel === 'hidden' || panel === 'sessions') return null;
  return isCustomizeTab(panel) ? 'customize' : panel;
}

/** The split after `bay` opens beside the one in front, as the core does it (engine/panes.rs `open_beside`). */
export function openBesideSplit(split: BayId[], front: BayId | null, bay: BayId): BayId[] {
  if (front == null || front === bay) return split;
  const next = split.includes(front) ? [...split] : [front];
  if (next.includes(bay)) return next;
  if (next.length >= MAX_PANES) {
    const i = next.findIndex((b) => b !== front);
    if (i >= 0) next.splice(i, 1);
  }
  return [...next, bay];
}

/** The split after `bay` leaves it (engine/panes.rs `close_pane`): one pane left is no split. */
export function closePaneSplit(split: BayId[], bay: BayId): BayId[] {
  const next = split.filter((b) => b !== bay);
  return next.length < 2 ? [] : next;
}
