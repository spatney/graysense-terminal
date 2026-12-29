import { Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { setSide } from '../lib/api';
import { type PageId, pageOf } from '../lib/bays';
import { isEditable } from '../lib/focus';
import { focusComposer, useUi } from '../lib/store';
import { CustomizePage, MemoryPanel, MissionsPanel, SettingsPanel } from './lazy';
import { PageNarrow } from './PageHead';
import { Boundary } from './ui';

const TITLES: Record<PageId, string> = { missions: 'Missions', memory: 'Memory', customize: 'Customize', settings: 'Settings' };

/** At this width and under, a page lays out as in a narrow window (pages.css says the same). */
const NARROW_PAGE = 860;
/** Under this width the missions board's four columns don't fit (missions.css: 4 × 220px, gaps and padding), so it shows its list. */
const BOARD_MIN = 970;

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
  const [narrow, setNarrow] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => setNarrow(page === 'missions' ? el.clientWidth < BOARD_MIN : el.clientWidth <= NARROW_PAGE);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [page]);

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
    if (page === 'missions' && useUi.getState().revealMission != null) return;
    // The page may still be loading: look again over the next frames, unless the keyboard goes
    // somewhere else meanwhile (to the mission it was opened at, say).
    const from = document.activeElement;
    let tries = 0;
    let frame = requestAnimationFrame(function look() {
      const box = ref.current?.querySelector<HTMLElement>('[data-autofocus]');
      const now = document.activeElement;
      if (now !== from && now !== document.body) return;
      if (box) box.focus({ preventScroll: true });
      else if (++tries < 120) frame = requestAnimationFrame(look);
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
      <PageNarrow.Provider value={narrow}>
        <Boundary key={page} label="This page">
          <Suspense fallback={<div className="empty" style={{ flex: 1 }}><span className="spinner" /></div>}>
            {page === 'missions' && <MissionsPanel />}
            {page === 'memory' && <MemoryPanel />}
            {page === 'customize' && <CustomizePage />}
            {page === 'settings' && <SettingsPanel />}
          </Suspense>
        </Boundary>
      </PageNarrow.Provider>
    </section>
  );
}
