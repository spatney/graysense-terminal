import { createContext, type RefObject, useEffect, useRef } from 'react';

export const MOBILE = '(max-width: 760px), (pointer: coarse)';
export const ComposerKeyboard = createContext(false);

export function isStandalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches || ('standalone' in navigator && navigator.standalone === true);
}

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

// WebKit 322083: a Home Screen app can retain the portrait status strip in
// landscape, even with zero safe-area padding. Recompute layout and hit testing
// together rather than translating the content. https://bugs.webkit.org/show_bug.cgi?id=322083#c3
function watchRotation(mobile: MediaQueryList, measure: () => void) {
  if (!isStandalone()) return;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!meta) return;
  const original = meta.content;
  const inset = original.replace('viewport-fit=cover', 'viewport-fit=contain');
  if (inset === original) return;

  const root = document.documentElement;
  let checks: number[] = [];
  let restoreTimer = 0;
  const cancelChecks = () => checks.forEach((id) => window.clearTimeout(id));
  const restore = () => {
    if (meta.content === inset) meta.content = original;
    restoreTimer = 0;
  };
  const check = () => {
    const v = window.visualViewport;
    if (document.hidden || !mobile.matches || window.innerWidth <= window.innerHeight ||
        (v && Math.abs(v.scale - 1) > 0.01) || meta.content !== original) return;
    // A mid-rotation resize can look like a keyboard until the new width settles.
    measure();
    if (root.hasAttribute('data-keyboard')) return;
    const short = root.clientHeight > 0 && root.clientHeight < window.innerHeight - 1;
    const shifted = Math.min(window.scrollY, v?.pageTop ?? 0, v?.offsetTop ?? 0) < -1;
    if (!short && !shifted) return;
    meta.content = inset;
    restoreTimer = window.setTimeout(() => {
      restore();
      measure();
    }, 50);
  };
  const rotated = () => {
    cancelChecks();
    // The final window dimensions can arrive a second after the resize event.
    checks = [200, 1250].map((delay) => window.setTimeout(check, delay));
  };
  const landscape = window.matchMedia('(orientation: landscape)');
  landscape.addEventListener('change', rotated);
  window.addEventListener('orientationchange', rotated);
  window.addEventListener('pageshow', rotated);
  window.addEventListener('scroll', measure);
  rotated();
  return () => {
    landscape.removeEventListener('change', rotated);
    window.removeEventListener('orientationchange', rotated);
    window.removeEventListener('pageshow', rotated);
    window.removeEventListener('scroll', measure);
    cancelChecks();
    window.clearTimeout(restoreTimer);
    if (restoreTimer) restore();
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
  const stopRotation = watchRotation(mobile, size);
  window.addEventListener('pointerdown', endResize, true);
  window.addEventListener('wheel', endResize, { capture: true, passive: true });
  document.addEventListener('focusin', focus);
  viewport?.addEventListener('resize', size);
  viewport?.addEventListener('scroll', size);
  window.addEventListener('resize', size);
  window.addEventListener('pageshow', size);
  return () => {
    stopRotation?.();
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
