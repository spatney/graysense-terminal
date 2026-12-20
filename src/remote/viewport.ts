import { createContext } from 'react';

export const MOBILE = '(max-width: 760px), (pointer: coarse)';
export const ComposerKeyboard = createContext(false);

/** Safari can pan a shorter visual viewport; resizes-content browsers shrink the page itself. */
export function watchRemoteViewport(setComposing: (open: boolean) => void) {
  const root = document.documentElement;
  const viewport = window.visualViewport;
  const mobile = window.matchMedia(MOBILE);
  let width = window.innerWidth;
  let restingHeight = window.innerHeight;

  const size = () => {
    if (viewport && (viewport.scale !== 1 || !viewport.height)) return;
    const height = viewport?.height ?? window.innerHeight;
    const active = document.activeElement;
    const editing = mobile.matches && active?.matches(':read-write');
    if (!editing || width !== window.innerWidth || window.innerHeight > restingHeight) {
      width = window.innerWidth;
      restingHeight = window.innerHeight;
    }
    // Focus alone includes hardware keyboards. Ignore smaller changes from the browser bars.
    const keyboard = !!editing && restingHeight - height > 120;
    root.style.setProperty('--remote-height', `${height}px`);
    root.style.setProperty('--remote-top', `${viewport?.offsetTop ?? 0}px`);
    root.toggleAttribute('data-keyboard', keyboard);
    setComposing(keyboard && !!active?.matches('.composer textarea'));
  };
  // Switching from a draft to model search need not resize the keyboard.
  const focus = () => {
    if (document.activeElement?.matches(':read-write')) size();
  };
  size();
  document.addEventListener('focusin', focus);
  viewport?.addEventListener('resize', size);
  viewport?.addEventListener('scroll', size);
  window.addEventListener('resize', size);
  window.addEventListener('pageshow', size);
  return () => {
    document.removeEventListener('focusin', focus);
    viewport?.removeEventListener('resize', size);
    viewport?.removeEventListener('scroll', size);
    window.removeEventListener('resize', size);
    window.removeEventListener('pageshow', size);
    root.style.removeProperty('--remote-height');
    root.style.removeProperty('--remote-top');
    root.removeAttribute('data-keyboard');
  };
}
