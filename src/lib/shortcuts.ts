import { useEffect } from 'react';
import { captureIdea, toggleSidebar, zoomBy } from '../components/Overlays';
import { captureNote, changeSettings, closeBay, closePage, goTo, maximizeBay, newSession, newShell, setLayout, setSide, toggleDrawer, togglePage } from './api';
import { pageOf, topBays } from './bays';
import { goThroughMessages } from './nav';
import { openOverlay, useUi } from './store';
import { goToWaiting } from './waiting';
import type { LayoutId } from './types';

/** How sessions side by side are arranged, in the order Ctrl+Shift+L goes through them. */
const ARRANGEMENTS: LayoutId[] = ['grid', 'columns', 'rows'];

/** Go to the session or terminal at `index` in the sidebar's Open list. */
function goToAt(index: number) {
  const b = topBays(useUi.getState().bays)[index];
  if (b) goTo(b.id);
}

/** App-wide keyboard shortcuts (see the shortcut sheet in Overlays). */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useUi.getState();
      if (s.overlay || s.closing || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const inTerminal = !!target?.closest?.('.xterm');
      const k = e.key.toLowerCase();
      const ctrl = e.ctrlKey && !e.metaKey;
      const top = topBays(s.bays);
      const at = top.findIndex((b) => b.id === s.app?.focused);
      const focused = top[at];
      const page = pageOf(s.settings?.side_panel);
      const split = s.app?.split ?? [];
      // In front, one of two or more sessions side by side.
      const paned = !!focused && split.length > 1 && split.includes(focused.id);
      let handled = true;
      if (ctrl && !e.shiftKey && !e.altKey && k === 'k' && !inTerminal) openOverlay({ kind: 'search' });
      else if (ctrl && !e.shiftKey && !e.altKey && k === 'f' && !inTerminal && !page && focused?.kind === 'agent' && s.transcripts[focused.id]?.length && !target?.closest?.('.sidebar'))
        window.dispatchEvent(new CustomEvent('gs-chat-find', { detail: focused.id }));
      else if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && (k === 'arrowup' || k === 'arrowdown') && !inTerminal && !page && focused?.kind === 'agent' && !target?.closest?.('select'))
        goThroughMessages(focused.id, k === 'arrowup' ? -1 : 1);
      else if (ctrl && !e.shiftKey && !e.altKey && k === 'j' && !page && focused?.kind === 'agent') void toggleDrawer(focused.id);
      else if (ctrl && e.shiftKey && k === 'p') openOverlay({ kind: 'palette' });
      else if (ctrl && !e.shiftKey && (k === '/' || e.code === 'Slash')) openOverlay({ kind: 'shortcuts' });
      else if (ctrl && !e.shiftKey && k === ',') void setSide('settings');
      else if (ctrl && e.shiftKey && k === 'b') toggleSidebar();
      else if (ctrl && e.shiftKey && k === 'h') openOverlay({ kind: 'palette', mode: 'tabs' });
      else if (ctrl && e.shiftKey && k === 'm') void togglePage('memory');
      else if (ctrl && e.shiftKey && k === 'i') captureIdea();
      else if (ctrl && e.shiftKey && k === 's') captureNote();
      else if (ctrl && e.shiftKey && k === 'a') goToWaiting();
      else if (ctrl && e.shiftKey && k === 'o') openOverlay({ kind: 'agents' });
      else if (ctrl && e.shiftKey && k === 'n') void newSession();
      else if (ctrl && e.shiftKey && k === 't') void newShell(focused && !focused.agent?.deferred && !focused.agent?.worktree?.pending ? focused.cwd : null);
      else if (ctrl && e.shiftKey && k === 'w' && page) closePage();
      else if (ctrl && e.shiftKey && k === 'w' && focused) void closeBay(focused.id);
      else if (ctrl && e.shiftKey && k === 'enter' && focused && paned && !page) void maximizeBay(focused.id);
      else if (ctrl && e.shiftKey && k === 'l' && paned && !page) {
        const now = s.settings?.layout === 'focus' ? 'grid' : (s.settings?.layout ?? 'grid');
        void setLayout(ARRANGEMENTS[(ARRANGEMENTS.indexOf(now) + 1) % ARRANGEMENTS.length]);
      } else if (ctrl && k === 'tab' && top.length > 1) goToAt((at + (e.shiftKey ? -1 : 1) + top.length) % top.length);
      else if (ctrl && e.altKey && /^[1-9]$/.test(e.key)) goToAt(Number(e.key) - 1);
      else if (ctrl && !e.altKey && (k === '=' || k === '+')) {
        if (inTerminal && s.settings) void changeSettings({ terminal_font_size: Math.min(28, s.settings.terminal_font_size + 1) });
        else zoomBy(0.1);
      } else if (ctrl && !e.altKey && k === '-') {
        if (inTerminal && s.settings) void changeSettings({ terminal_font_size: Math.max(9, s.settings.terminal_font_size - 1) });
        else zoomBy(-0.1);
      } else if (ctrl && !e.altKey && k === '0') {
        if (inTerminal) void changeSettings({ terminal_font_size: 13.5 });
        else void changeSettings({ zoom: 1 });
      } else if (e.key === 'Escape' && page && (!target || target === document.body)) {
        // The keyboard fell out of the page (what had it went away): Esc still goes back to the session.
        closePage();
      } else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
