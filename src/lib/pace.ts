import { native } from './platform';

/** Frames stop while the window is covered, sometimes without the page being told it's hidden. */
const NO_FRAME_MS = 250;

/** Run `then` once what just changed is on screen (at once while the page is hidden: nothing is painted). */
export function afterPaint(then: () => void) {
  if (document.hidden) return then();
  let ran = false;
  const once = () => {
    if (ran) return;
    ran = true;
    window.clearTimeout(timer);
    then();
  };
  const timer = window.setTimeout(once, NO_FRAME_MS);
  // The frame is painted right after its callbacks: a task queued in one runs once it is.
  requestAnimationFrame(() => window.setTimeout(once));
}

let latest = 0;
let telling = false;

/**
 * Tell the core when update `seq` is on screen: it holds the next one until then. Sent regardless,
 * they'd pile up in front of clicks and keys whenever showing one takes longer than the time to the next.
 */
export function tellPainted(seq: number) {
  latest = Math.max(latest, seq);
  if (telling) return;
  telling = true;
  afterPaint(() => {
    telling = false;
    void native?.invoke('painted', { seq: latest }).catch(() => {});
  });
}
