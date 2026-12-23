/**
 * What the performance HUD shows about the page: the core's updates applied (and how long folding
 * one into the store took), long tasks, and frames that came late.
 */
export interface PagePerf {
  updates: number;
  applyMax: number;
  longTasks: number;
  longMs: number;
  slowFrames: number;
  inputMax: number | null;
  shifts: number | null;
  shiftScore: number;
  cadence: { hz: number; missed: number; onTime: number } | null;
}

const fresh = (): PagePerf => ({
  updates: 0, applyMax: 0, longTasks: 0, longMs: 0, slowFrames: 0,
  inputMax: null, shifts: null, shiftScore: 0, cadence: null,
});
let page = fresh();
const intervals: number[] = [];

/** Estimate the display interval from the faster frames, so a hitch doesn't lower its own target. */
export function cadence(samples: number[]): PagePerf['cadence'] {
  if (samples.length < 8) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const budget = sorted[Math.floor(samples.length / 5)];
  const missed = samples.reduce((count, ms) => count + Math.max(0, Math.round(ms / budget) - 1), 0);
  return { hz: Math.round(1000 / budget), missed, onTime: Math.round(100 * samples.length / (samples.length + missed)) };
}

/** An update from the core was folded into the store in `ms`. */
export function applied(ms: number) {
  page.updates++;
  page.applyMax = Math.max(page.applyMax, ms);
}

/** What happened since the last reading, starting over. */
export function readPage(): PagePerf {
  const out = page;
  out.cadence = cadence(intervals);
  intervals.length = 0;
  page = fresh();
  if (out.shifts !== null) page.shifts = 0;
  return out;
}

let watchers = 0;
let stop: (() => void) | null = null;

/** Count long tasks and late frames while something shows them. Returns the function that stops. */
export function watchPage(): () => void {
  if (watchers++ === 0) {
    const supported = typeof PerformanceObserver === 'undefined' ? [] : PerformanceObserver.supportedEntryTypes ?? [];
    const types = ['longtask', 'layout-shift'].filter((type) => supported.includes(type));
    if (types.includes('layout-shift')) page.shifts = 0;
    const observer = types.length ? new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.entryType === 'longtask') {
          page.longTasks++;
          page.longMs += e.duration;
        } else if ('hadRecentInput' in e && !e.hadRecentInput && 'value' in e && typeof e.value === 'number') {
          page.shifts = (page.shifts ?? 0) + 1;
          page.shiftScore += e.value;
        }
      }
    }) : null;
    observer?.observe({ entryTypes: types });
    // Timing only: never record the keys, targets or contents of an interaction.
    let input: number | null = null;
    let last: number | null = null;
    const pressed = (e: Event) => {
      if (input == null && !document.hidden) input = e.timeStamp;
    };
    const reset = () => {
      last = input = null;
    };
    window.addEventListener('keydown', pressed, true);
    window.addEventListener('pointerdown', pressed, true);
    document.addEventListener('visibilitychange', reset);
    let raf = 0;
    const frame = (t: number) => {
      if (!document.hidden) {
        if (last != null && t > last) {
          intervals.push(t - last);
          if (t - last > 50) page.slowFrames++;
        }
        if (input != null) {
          page.inputMax = Math.max(page.inputMax ?? 0, performance.now() - input);
          input = null;
        }
        last = t;
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    stop = () => {
      observer?.disconnect();
      window.removeEventListener('keydown', pressed, true);
      window.removeEventListener('pointerdown', pressed, true);
      document.removeEventListener('visibilitychange', reset);
      cancelAnimationFrame(raf);
      intervals.length = 0;
      page = fresh();
    };
  }
  return () => {
    if (--watchers === 0) {
      stop?.();
      stop = null;
    }
  };
}
