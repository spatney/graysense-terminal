import { useEffect, useRef } from 'react';
import { useUi } from './store';
import type { BayId } from './types';

let lastKey = 0;
let installed = false;

/** Note when a key is pressed anywhere, so a prompt that appears can tell you're typing. */
export function installKeyClock() {
  if (installed) return;
  installed = true;
  window.addEventListener(
    'keydown',
    () => {
      lastKey = Date.now();
    },
    true,
  );
}

/** A key was pressed in the last `ms`. */
export const typedWithin = (ms: number) => Date.now() - lastKey < ms;

const TEXT_INPUTS = new Set(['text', 'search', 'url', 'email', 'password', 'number', 'tel']);

/** Where typing goes: a text box, a terminal or editable content. */
export function isEditable(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return TEXT_INPUTS.has(el.type);
  if ((el as HTMLElement).isContentEditable) return true;
  return !!el.closest('.xterm');
}

/**
 * Keep the keyboard in `root` when what had it there goes away: `take` gives it to something else
 * (`had`: what had it). Put what this returns on `root`. Without it, keys would go to the window,
 * where Esc means something else.
 */
export function useKeepKeys(root: React.RefObject<HTMLElement | null>, take: (had: Element) => void) {
  const had = useRef<Element | null>(null);
  // After a menu that closed has given it back to what opened it.
  useEffect(() => {
    const now = document.activeElement;
    if (had.current && (!now || now === document.body)) take(had.current);
  });
  return {
    onFocus(e: React.FocusEvent) {
      had.current = e.target;
    },
    // (What goes away doesn't blur, as React sees it.)
    onBlur(e: React.FocusEvent) {
      const to = e.relatedTarget;
      // A menu is part of where it was opened, and a window that's left comes back to where it was.
      if (to ? !root.current?.contains(to) && !to.closest('.menu-host') : document.activeElement !== e.target) had.current = null;
    },
  };
}

/** The element is on screen in its conversation (not scrolled away). */
function inView(el: Element): boolean {
  const r = el.getBoundingClientRect();
  // Not laid out (or a test page): nothing to tell.
  if (!r.height) return true;
  const sc = el.closest('.chat-scroll')?.getBoundingClientRect();
  return !sc || (r.bottom > sc.top && r.top < sc.bottom);
}

/**
 * Whether a prompt that just appeared in `bay` may take the keyboard: its bay is the one you're in,
 * the window has focus, you're not typing, it's on screen, and nothing else has the keyboard
 * (another bay, a panel, a dialog, a text box with something in it). Otherwise it waits to be
 * clicked or jumped to, so a key meant for something else can't answer it.
 */
export function mayClaimFocus(bay: BayId, card: Element | null): boolean {
  const s = useUi.getState();
  if (s.overlay || s.closing || s.app?.focused !== bay || !document.hasFocus() || typedWithin(1500)) return false;
  if (card && !inView(card)) return false;
  const active = document.activeElement;
  if (!active || active === document.body || (card && card.contains(active))) return true;
  if (!active.closest(`[data-bay-drop="${bay}"]`)) return false;
  if (!isEditable(active)) return true;
  // The bay's own message box, while it's empty.
  return active.matches('[data-composer]') && !(active as HTMLTextAreaElement).value.trim();
}

/** How long a prompt ignores clicks and keys after it appears. */
export const ARM_MS = 450;

/** Whether a prompt has been on screen long enough to be answered (see `usePromptFocus`). */
export function useArmed(): () => boolean {
  const born = useRef(Date.now());
  return () => Date.now() - born.current >= ARM_MS;
}

/**
 * Give a prompt's main control the keyboard when it may have it (see `mayClaimFocus`). Returns
 * whether the prompt has been on screen long enough to be answered: a click or key that lands
 * just as it appears (the page shifting under the pointer, Enter meant for the message box) is
 * ignored.
 */
export function usePromptFocus(bay: BayId, index: number, card: React.RefObject<HTMLElement | null>, target: React.RefObject<HTMLElement | null>): () => boolean {
  const armed = useArmed();
  const tried = useRef(false);
  useEffect(() => {
    // Only when the prompt appears, not when its bay is shown again.
    if (tried.current) return;
    tried.current = true;
    if (target.current && mayClaimFocus(bay, card.current)) target.current.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useJumpTarget(bay, index, card, target);
  return armed;
}

/** Scroll to a prompt and give its main control the keyboard when you jump to it (`revealPrompt`). */
export function useJumpTarget(bay: BayId, index: number, card: React.RefObject<HTMLElement | null>, target: React.RefObject<HTMLElement | null>) {
  const jump = useUi((s) => (s.promptTick?.bay === bay && s.promptTick.index === index ? s.promptTick.n : 0));
  useEffect(() => {
    if (!jump) return;
    // After its bay is shown and the conversation has put its scroll back.
    const f = requestAnimationFrame(() => {
      const el = card.current;
      const to = target.current ?? el?.querySelector<HTMLElement>('input, select, textarea, button');
      el?.scrollIntoView?.({ block: 'nearest' });
      // With several prompts waiting, the one you go to may be partly out of sight: its main control comes into it.
      to?.scrollIntoView?.({ block: 'nearest' });
      to?.focus({ preventScroll: true });
      useUi.setState((s) => (s.promptTick?.n === jump ? { promptTick: null } : {}));
    });
    return () => cancelAnimationFrame(f);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump]);
}
