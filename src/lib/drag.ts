import { create } from 'zustand';
import type { BayId, MissionDto, MissionStatus } from './types';

/**
 * A mission being dragged onto a bay, or to another column of the missions board (pointer events:
 * native drag-and-drop is taken by file drops).
 */
export interface MissionDrag {
  id: number;
  title: string;
  x: number;
  y: number;
  /** The agent bay under the pointer, if any. */
  overBay: BayId | null;
  /** The board's column under the pointer, if it's not the mission's own. */
  overCol: MissionStatus | null;
}

/** Where a dragged mission can land: on a bay (it goes to that session), or in another column of the board. */
export type MissionDrop = { bay: BayId } | { status: MissionStatus };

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
 * Where a mission from column `from` lands at a screen point: a bay (as `bayAt`), or another column
 * of the missions board (columns mark themselves with `data-msn-col`, their status). Its own column
 * is nowhere: dropped there, it stays as it was.
 */
export function missionDropAt(x: number, y: number, from: MissionStatus): MissionDrop | null {
  const el = document.elementFromPoint(x, y);
  const bay = bayOf(el);
  if (bay != null) return { bay };
  const status = el?.closest('[data-msn-col]')?.getAttribute('data-msn-col') as MissionStatus | null | undefined;
  return status && status !== from ? { status } : null;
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
  const move = (ev: PointerEvent) => {
    if (!dragging && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
    dragging = true;
    document.body.classList.add('dragging-mission');
    const to = missionDropAt(ev.clientX, ev.clientY, m.status);
    useDrag.setState({ mission: { id: m.id, title: m.title, x: ev.clientX, y: ev.clientY, overBay: to && 'bay' in to ? to.bay : null, overCol: to && 'status' in to ? to.status : null } });
  };
  const end = (ev: PointerEvent) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', cancel);
    document.body.classList.remove('dragging-mission');
    const to = dragging ? missionDropAt(ev.clientX, ev.clientY, m.status) : null;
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
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', cancel);
    document.body.classList.remove('dragging-mission');
    useDrag.setState({ mission: null });
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', cancel);
}
