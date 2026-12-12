import { Suspense, useEffect, useRef } from 'react';
import { setSide } from '../lib/api';
import { type PageId, pageOf } from '../lib/bays';
import { isEditable } from '../lib/focus';
import { focusComposer, useUi } from '../lib/store';
import { McpPanel, MemoryPanel, MissionsPanel, PluginsPanel, SettingsPanel } from './lazy';
import { Boundary, Icon } from './ui';

const TITLES: Record<PageId, string> = { missions: 'Missions', memory: 'Memory', mcp: 'MCP servers', plugins: 'Plugins', settings: 'Settings' };

/**
 * A page in the main area, in place of the sessions (which stay open behind it). One you open (not
 * one open as the window starts) takes the keyboard in its search box (`data-autofocus`); closing it
 * gives the keyboard back. Esc outside a text box goes back to the session.
 */
export function Page() {
  const page = useUi((s) => pageOf(s.settings?.side_panel));
  const ref = useRef<HTMLElement>(null);
  // What had the keyboard before a page opened, and the page shown last.
  const opener = useRef<Element | null>(null);
  const shown = useRef(page);

  useEffect(() => {
    const was = shown.current;
    shown.current = page;
    if (was === page) return;
    if (!page) {
      const back = opener.current;
      opener.current = null;
      const now = document.activeElement;
      if (now && now !== document.body) return;
      if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
      else {
        const bay = useUi.getState().app?.focused;
        if (bay != null) focusComposer(bay);
      }
      return;
    }
    if (!was) opener.current = document.activeElement;
    // The page may still be loading: look again over the next frames, unless the keyboard goes
    // somewhere else meanwhile.
    const from = document.activeElement;
    let tries = 0;
    let frame = requestAnimationFrame(function look() {
      const box = ref.current?.querySelector<HTMLElement>('[data-autofocus]');
      const now = document.activeElement;
      if (box) box.focus({ preventScroll: true });
      else if (++tries < 120 && (now === from || now === document.body)) frame = requestAnimationFrame(look);
    });
    return () => cancelAnimationFrame(frame);
  }, [page]);

  if (!page) return null;
  const close = () => void setSide('hidden');
  return (
    <section
      ref={ref}
      className={`page page-${page}`}
      aria-label={TITLES[page]}
      onKeyDown={(e) => {
        // Esc in a text box is the box's (clearing a search, ending an edit).
        if (e.key !== 'Escape' || e.defaultPrevented || useUi.getState().overlay || isEditable(e.target as Element)) return;
        e.preventDefault();
        close();
      }}
    >
      <button type="button" className="icon-btn page-close" aria-label="Back to the session" data-tip="Back to the session" data-keys="Esc" onClick={close}>
        <Icon name="close" />
      </button>
      <Boundary key={page} label="This page">
        <Suspense fallback={<div className="empty" style={{ flex: 1 }}><span className="spinner" /></div>}>
          {page === 'missions' && <MissionsPanel />}
          {page === 'memory' && <MemoryPanel />}
          {page === 'mcp' && <McpPanel />}
          {page === 'plugins' && <PluginsPanel />}
          {page === 'settings' && <SettingsPanel />}
        </Suspense>
      </Boundary>
    </section>
  );
}
