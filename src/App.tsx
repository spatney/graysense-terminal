import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { Suspense, useEffect, useRef, useState } from 'react';
import { MissionDragGhost, preloadRest } from './components/lazy';
import { Overlays } from './components/Overlays';
import { Sidebar, SIDEBAR_WIDTH } from './components/Sidebar';
import { Toasts } from './components/Toasts';
import { Boundary, MenuHost, Tooltips } from './components/ui';
import { Workspace } from './components/Workspace';
import { NARROW_WINDOW } from './lib/bays';
import { useDrag } from './lib/drag';
import { useFileDrop } from './lib/drop';
import { useShortcuts } from './lib/shortcuts';
import { useUi } from './lib/store';
import { applyTheme, cssVar } from './lib/theme';

function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const change = () => setOn(m.matches);
    m.addEventListener('change', change);
    return () => m.removeEventListener('change', change);
  }, [query]);
  return on;
}

export function App() {
  const ready = useUi((s) => s.ready);
  const theme = useUi((s) => s.settings?.theme);
  const zoom = useUi((s) => s.settings?.zoom);
  const chatText = useUi((s) => s.settings?.chat_text);
  const collapsed = useUi((s) => s.settings?.sidebar_collapsed ?? false);
  const width = useUi((s) => s.settings?.sidebar_width ?? SIDEBAR_WIDTH);
  const narrow = useMedia(NARROW_WINDOW);
  const peek = useUi((s) => s.sidebarPeek && narrow);
  const where = useUi((s) => `${s.app?.focused}:${s.settings?.side_panel}`);
  // A mission being dragged onto an agent (the drag starts in the missions panel, so it's loaded).
  const draggingMission = useDrag((s) => s.mission != null);
  const revealed = useRef(false);
  const unpeek = () => useUi.setState({ sidebarPeek: false });

  useEffect(() => {
    if (!theme) return;
    applyTheme(theme);
    localStorage.setItem('gs-theme', theme);
  }, [theme]);

  useEffect(() => {
    if (zoom) void getCurrentWebview().setZoom(zoom).catch(() => {});
  }, [zoom]);

  // Going somewhere, or the window growing, puts the peeking sidebar away.
  useEffect(() => unpeek(), [where, narrow]);

  useEffect(() => {
    if (!ready || revealed.current) return;
    revealed.current = true;
    // Show the window once the first real frame is on screen, then load the rest of the app.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        void invoke('window_reveal', { background: cssVar('--bg') }).catch(() => {});
        preloadRest();
      }),
    );
  }, [ready]);

  useShortcuts();
  useFileDrop();

  if (!ready) {
    return (
      <div className="app boot">
        <div className="spinner" />
      </div>
    );
  }
  const rail = collapsed || narrow;
  return (
    <div className={`app${rail ? ' rail' : ''}`} data-chat-text={chatText} style={{ '--sb-w': rail ? '56px' : `${width}px` } as React.CSSProperties}>
      <Sidebar rail={rail} onExpand={narrow ? () => useUi.setState({ sidebarPeek: true }) : undefined} />
      <main className="main">
        <Workspace />
      </main>
      {peek && (
        <div
          className="sb-peek"
          onPointerDown={(e) => e.target === e.currentTarget && unpeek()}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.defaultPrevented) {
              e.stopPropagation();
              unpeek();
            }
          }}
        >
          <Sidebar rail={false} />
        </div>
      )}
      <Boundary label="This window">
        <Overlays />
      </Boundary>
      <Toasts />
      <Tooltips />
      <MenuHost />
      {draggingMission && (
        <Suspense fallback={null}>
          <MissionDragGhost />
        </Suspense>
      )}
    </div>
  );
}
