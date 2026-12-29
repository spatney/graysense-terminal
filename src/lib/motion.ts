import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

/** The system asks for less motion. */
export function reducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Make a change that moves things around (sessions side by side, maximizing a pane, opening a
 * page) as one smooth transition: panes glide from where they were to where they go. Instant
 * under reduced motion, or where the browser can't.
 */
export function moving(change: () => void) {
  if (typeof document === 'undefined' || !document.startViewTransition || reducedMotion()) return change();
  document.startViewTransition(() => flushSync(change));
}

/** `moving` for a change that answers later (a core action), resolving to its answer. */
export function movingAsync<T>(change: () => Promise<T>): Promise<T> {
  // With a transition, the change runs once the old look is captured (a skipped one still runs it).
  return new Promise<T>((resolve) => moving(() => resolve(change())));
}

/** How far behind (ms) the shown text runs, at most, as it catches up. */
const EASE_MS = 90;
/** Past this many characters behind (a burst, the text read back), the rest shows at once. */
const BEHIND_MAX = 1500;
/** The least time (ms) between two reveals: about 60 a second is smooth, and a faster display would only render the same text more often. */
const REVEAL_MS = 15;
/** A long table or code block is read again at each reveal: they come less often, to leave this many times as long for everything else. */
const REST = 3;

/**
 * `text` revealed smoothly while it streams in: what arrives shows over the next few frames
 * instead of a chunk at every update. Shows all of it at once when `on` is false (the answer is
 * done, reduced motion, Settings › Appearance › Smooth streaming off). Text already there when it
 * starts shows at once.
 */
export function useSmoothText(text: string, on: boolean): string {
  const shown = useRef(text.length);
  const [, setFrame] = useState(0);
  const target = useRef(text.length);
  target.current = text.length;
  if (!on || shown.current > text.length) shown.current = text.length;
  // How long the last reveal took to show, all that's in it included.
  const cost = useRef(0);
  const drawn = useRef(-1);
  const began = performance.now();
  useLayoutEffect(() => {
    if (drawn.current === shown.current) return;
    drawn.current = shown.current;
    cost.current = performance.now() - began;
  });
  const last = useRef<number | null>(null);
  useEffect(() => {
    if (!on || shown.current >= target.current) return;
    let f = 0;
    let timer = 0;
    const next = () => {
      const wait = last.current === null ? 0 : last.current + Math.max(REVEAL_MS, cost.current * REST) - performance.now();
      // Asking for a frame makes one, whether or not anything shows in it.
      if (wait > 4) timer = window.setTimeout(next, wait - 4);
      else f = requestAnimationFrame(frame);
    };
    const frame = (now: number) => {
      const behind = target.current - shown.current;
      if (behind <= 0) return;
      const since = last.current === null ? Infinity : Math.max(0, now - last.current);
      // After a pause it starts gently again.
      const dt = since > Math.max(64, cost.current * REST * 2) ? 16 : since;
      last.current = now;
      shown.current += behind > BEHIND_MAX ? behind : Math.min(behind, Math.max(1, Math.ceil((behind * dt) / EASE_MS)));
      setFrame((n) => n + 1);
      if (shown.current < target.current) next();
    };
    next();
    return () => {
      cancelAnimationFrame(f);
      window.clearTimeout(timer);
    };
  }, [text, on]);
  if (!on) return text;
  let n = Math.min(shown.current, text.length);
  // Never split an emoji or another character written as two code units.
  const c = text.charCodeAt(n - 1);
  if (n < text.length && c >= 0xd800 && c <= 0xdbff) n++;
  return n >= text.length ? text : text.slice(0, n);
}
