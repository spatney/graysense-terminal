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
}

const fresh = (): PagePerf => ({ updates: 0, applyMax: 0, longTasks: 0, longMs: 0, slowFrames: 0 });
let page = fresh();

/** An update from the core was folded into the store in `ms`. */
export function applied(ms: number) {
  page.updates++;
  page.applyMax = Math.max(page.applyMax, ms);
}

/** What happened since the last reading, starting over. */
export function readPage(): PagePerf {
  const out = page;
  page = fresh();
  return out;
}

let watchers = 0;
let stop: (() => void) | null = null;

/** Count long tasks and late frames while something shows them. Returns the function that stops. */
export function watchPage(): () => void {
  if (watchers++ === 0) {
    let observer: PerformanceObserver | null = null;
    try {
      observer = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          page.longTasks++;
          page.longMs += e.duration;
        }
      });
      observer.observe({ type: 'longtask' });
    } catch {
      observer = null;
    }
    let last = performance.now();
    let raf = 0;
    const frame = (t: number) => {
      // Over 50 ms: at least two frames went by without a paint.
      if (t - last > 50 && document.visibilityState === 'visible') page.slowFrames++;
      last = t;
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    stop = () => {
      observer?.disconnect();
      cancelAnimationFrame(raf);
    };
  }
  return () => {
    if (--watchers === 0) {
      stop?.();
      stop = null;
    }
  };
}
