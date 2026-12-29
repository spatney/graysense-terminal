import { create } from 'zustand';
import type { BayId, MissionDto, MissionStatus } from './types';

/**
 * A mission being dragged onto a bay, or along the missions board (pointer events: native
 * drag-and-drop is taken by file drops).
 */
export interface MissionDrag {
  id: number;
  title: string;
  x: number;
  y: number;
  from: MissionStatus;
  /** The agent bay under the pointer, if any. */
  overBay: BayId | null;
  /** Where on the board it would go, if that isn't where it is. */
  spot: MissionSpot | null;
}

/** A place on the missions board: in a column, right before a mission (null: at its end). */
export interface MissionSpot {
  status: MissionStatus;
  before: number | null;
  /** The group of it that's under the pointer, if it has any: it would be in that one, or at its end. */
  group?: string;
}

/** Where a dragged mission can land: on a bay (it goes to that session), or elsewhere on the board. */
export type MissionDrop = { bay: BayId } | MissionSpot;

export const useDrag = create<{ mission: MissionDrag | null }>(() => ({ mission: null }));

/** A sidebar row being dragged over the main area, to open it beside the session in front. */
export const useRowDrag = create<{ beside: BayId | null }>(() => ({ beside: null }));

function bayOf(el: Element | null | undefined): BayId | null {
  const zone = el?.closest('[data-bay-drop], [data-bay-drop-row]');
  const id = zone?.getAttribute('data-bay-drop') ?? zone?.getAttribute('data-bay-drop-row');
  return id ? Number(id) : null;
}

/**
 * The bay under a screen point: bays mark their drop zone with `data-bay-drop`, and the sidebar's
 * session rows with `data-bay-drop-row` (a mission or files dropped on one go to that session).
 */
export function bayAt(x: number, y: number): BayId | null {
  return bayOf(document.elementFromPoint(x, y));
}

/**
 * Where a mission lands at a screen point: a bay (as `bayAt`), or a place on the missions board
 * (columns mark themselves with `data-msn-col`, their status, groups in them with `data-msn-group`,
 * their key, and cards with `data-msn-card`, their id). Null where it would stay as it is. What's done
 * is in the order it was, so a mission has no place of its own there.
 */
export function missionDropAt(x: number, y: number, m: Pick<MissionDto, 'id' | 'status'>): MissionDrop | null {
  const el = document.elementFromPoint(x, y);
  const bay = bayOf(el);
  if (bay != null) return { bay };
  const col = el?.closest<HTMLElement>('[data-msn-col]');
  const status = col?.dataset.msnCol as MissionStatus | undefined;
  if (!col || !status) return null;
  if (status === 'done') return m.status === 'done' ? null : { status, before: null };
  const list = el?.closest<HTMLElement>('[data-msn-group]');
  if (!list && col.querySelector('[data-msn-group]')) return m.status === status ? null : { status, before: null };
  const group = list ? { group: list.dataset.msnGroup } : {};
  const cards = Array.from((list ?? col).querySelectorAll<HTMLElement>('[data-msn-card]'));
  const own = cards.findIndex((c) => Number(c.dataset.msnCard) === m.id);
  const at = cards.map((c) => c.getBoundingClientRect());
  // Side by side, they go line by line.
  const across = at.some((r, i) => i > 0 && r.left > at[i - 1].left);
  const next = at.findIndex((r, i) => i !== own && (across ? y < r.top || (y < r.bottom && x < r.left + r.width / 2) : y < r.top + r.height / 2));
  if (own >= 0 && (next < 0 ? own === cards.length - 1 : next === own + 1)) return null;
  return { status, before: next < 0 ? null : Number(cards[next].dataset.msnCard), ...group };
}

/** This near the top or bottom of a list (`data-drag-scroll`), a drag scrolls it, up to this fast (px/s). */
const EDGE = 56;
const EDGE_SPEED = 900;

/** Scroll the list a drag is near the edge of, `ms` after the last time. Says whether it did. */
function scrollEdge(x: number, y: number, ms: number): boolean {
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drag-scroll]');
  if (!el) return false;
  const { top, bottom } = el.getBoundingClientRect();
  const over = y < top + EDGE ? y - top - EDGE : y > bottom - EDGE ? y - bottom + EDGE : 0;
  if (over) el.scrollTop += (Math.max(-EDGE, Math.min(EDGE, over)) / EDGE) * EDGE_SPEED * (Math.min(ms, 50) / 1000);
  return over !== 0;
}

/**
 * Start dragging a mission from a pointerdown. The drag begins once the pointer moves a few
 * pixels (so clicks still click); `onDrop` gets where it was released, if it can land there.
 */
export function startMissionDrag(e: React.PointerEvent, m: Pick<MissionDto, 'id' | 'title' | 'status'>, onDrop: (to: MissionDrop) => void) {
  if (e.button !== 0) return;
  const sx = e.clientX;
  const sy = e.clientY;
  let dragging = false;
  let [x, y] = [sx, sy];
  let frame = 0;
  let last = 0;
  const show = () => {
    const to = missionDropAt(x, y, m);
    useDrag.setState({ mission: { id: m.id, title: m.title, x, y, from: m.status, overBay: to && 'bay' in to ? to.bay : null, spot: to && 'status' in to ? to : null } });
  };
  // The list goes on scrolling under a pointer that's still.
  const scroll = (now: number) => {
    if (scrollEdge(x, y, now - last)) show();
    last = now;
    frame = requestAnimationFrame(scroll);
  };
  const move = (ev: PointerEvent) => {
    if (!dragging && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
    [x, y] = [ev.clientX, ev.clientY];
    if (!dragging) {
      dragging = true;
      document.body.classList.add('dragging-mission');
      last = performance.now();
      frame = requestAnimationFrame(scroll);
    }
    show();
  };
  const stop = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', cancel);
    cancelAnimationFrame(frame);
    document.body.classList.remove('dragging-mission');
  };
  const end = (ev: PointerEvent) => {
    stop();
    const to = dragging ? missionDropAt(ev.clientX, ev.clientY, m) : null;
    useDrag.setState({ mission: null });
    if (dragging) {
      // Swallow the click that follows a drag (if any: none fires when released elsewhere).
      const swallow = (c: MouseEvent) => {
        c.stopPropagation();
        c.preventDefault();
      };
      window.addEventListener('click', swallow, true);
      window.setTimeout(() => window.removeEventListener('click', swallow, true), 0);
    }
    if (to) onDrop(to);
  };
  const cancel = () => {
    stop();
    useDrag.setState({ mission: null });
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', cancel);
}
