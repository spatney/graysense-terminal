import { createContext, type RefObject, useEffect, useRef } from 'react';

export const MOBILE = '(max-width: 760px), (pointer: coarse)';
export const ComposerKeyboard = createContext(false);

// The browser can carry a magnified, panned view across a fold. Fit the whole app,
// including its portals, without changing browser zoom or the PC's zoom setting.
let fit: { scale: number; left: number; top: number; height: number } | null = null;

export function appPoint(x: number, y: number) {
  return fit ? { x: (x - fit.left) * fit.scale, y: (y - fit.top) * fit.scale } : { x, y };
}

export function appDistance(pixels: number) {
  return fit ? pixels * fit.scale : pixels;
}

export function appRect(element: Element | Range) {
  const r = element.getBoundingClientRect();
  if (!fit) return r;
  const { x, y } = appPoint(r.left, r.top);
  return new DOMRect(x, y, r.width * fit.scale, r.height * fit.scale);
}

export function popupViewport() {
  if (fit) return { top: 0, bottom: fit.height };
  const v = window.visualViewport;
  if (v?.scale === 1 && (!v.offsetTop || document.documentElement.hasAttribute('data-keyboard'))) {
    return { top: v.offsetTop, bottom: v.offsetTop + v.height };
  }
  return { top: 0, bottom: window.innerHeight };
}

/** WebKit may scroll to an anchor before reporting the new chat size. That isn't a user scrolling up. */
export function useChatResize(scroller: RefObject<HTMLElement | null>, following: RefObject<boolean>, enabled = true) {
  const measured = useRef<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!enabled || !el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      measured.current = { width: el.clientWidth, height: el.clientHeight };
      if (following.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [scroller, following, enabled]);
  return (el: HTMLElement) => {
    const last = measured.current;
    return following.current && !!last && (last.width !== el.clientWidth || last.height !== el.clientHeight);
  };
}

/** Safari can pan a shorter visual viewport; resizes-content browsers shrink the page itself. */
export function watchRemoteViewport(setComposing: (open: boolean) => void) {
  const root = document.documentElement;
  const viewport = window.visualViewport;
  const mobile = window.matchMedia(MOBILE);
  let width = root.clientWidth || window.innerWidth;
  let restingHeight = window.innerHeight;
  let resizing = false;
  const endResize = () => { resizing = false; };

  const size = () => {
    const layoutWidth = root.clientWidth || window.innerWidth;
    if (layoutWidth !== width) {
      width = layoutWidth;
      restingHeight = window.innerHeight;
      // Layout and visual viewport changes may arrive in either order. The next
      // gesture ends the transition; a pinch on the same display stays a pinch.
      resizing = mobile.matches;
    }
    if (viewport && (!viewport.height || !viewport.scale)) return;
    let height = viewport?.height ?? window.innerHeight;
    let top = viewport?.offsetTop ?? 0;
    if (viewport && Math.abs(viewport.scale - 1) > 0.01) {
      const { scale, offsetLeft: left } = viewport;
      if (!resizing && scale !== fit?.scale) return;
      height *= scale;
      fit = { scale, left, top, height };
      root.style.setProperty('--remote-fit', `translate(${left}px, ${top}px) scale(${1 / scale})`);
      top = 0;
    } else if (fit) {
      fit = null;
      root.style.removeProperty('--remote-fit');
    }
    const active = document.activeElement;
    const editing = mobile.matches && active?.matches(':read-write');
    if (!editing || window.innerHeight > restingHeight) restingHeight = window.innerHeight;
    // Focus alone includes hardware keyboards. Ignore smaller changes from the browser bars.
    const keyboard = !!editing && restingHeight - height > 120;
    // A stale keyboard pan can survive a display change in a Home Screen app.
    root.style.setProperty('--remote-height', !keyboard && top ? '100dvh' : `${height}px`);
    root.style.setProperty('--remote-top', `${keyboard ? top : 0}px`);
    root.toggleAttribute('data-keyboard', keyboard);
    setComposing(keyboard && !!active?.matches('.composer textarea'));
  };
  // Switching from a draft to model search need not resize the keyboard.
  const focus = () => {
    if (document.activeElement?.matches(':read-write')) size();
  };
  size();
  window.addEventListener('pointerdown', endResize, true);
  window.addEventListener('wheel', endResize, { capture: true, passive: true });
  document.addEventListener('focusin', focus);
  viewport?.addEventListener('resize', size);
  viewport?.addEventListener('scroll', size);
  window.addEventListener('resize', size);
  window.addEventListener('pageshow', size);
  return () => {
    window.removeEventListener('pointerdown', endResize, true);
    window.removeEventListener('wheel', endResize, true);
    document.removeEventListener('focusin', focus);
    viewport?.removeEventListener('resize', size);
    viewport?.removeEventListener('scroll', size);
    window.removeEventListener('resize', size);
    window.removeEventListener('pageshow', size);
    fit = null;
    root.style.removeProperty('--remote-fit');
    root.style.removeProperty('--remote-height');
    root.style.removeProperty('--remote-top');
    root.removeAttribute('data-keyboard');
  };
}
