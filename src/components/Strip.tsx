import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { act, closeBay, focusBay, maximizeBay, newAgent, newAgentIn, newAgentInWorktreeOf, newSession, newShell, newShellIn, openWorkspace, setLayout } from '../lib/api';
import { focusComposer, openOverlay, useUi } from '../lib/store';
import { plural } from '../lib/format';
import type { BayDto, LayoutId } from '../lib/types';
import { folderSubmenu } from './folders';
import { Icon, Kbd, type MenuItem, showMenu } from './ui';

const LAYOUTS: { id: LayoutId; label: string; icon: string }[] = [
  { id: 'grid', label: 'Grid', icon: 'layout' },
  { id: 'focus', label: 'One at a time', icon: 'screen-full' },
  { id: 'columns', label: 'Columns', icon: 'split-horizontal' },
  { id: 'rows', label: 'Rows', icon: 'split-vertical' },
];

export function statusClass(b: BayDto): string {
  const s = b.agent?.status;
  if (!s) return 'idle';
  if (s.attention) return 'attention';
  if (s.kind === 'error') return 'error';
  if (s.kind === 'offline' || s.kind === 'booting') return s.kind;
  return s.busy ? 'busy' : 'idle';
}

export function newMenu(anchor: Element) {
  const items: MenuItem[] = [
    { label: 'New session', icon: 'comment-discussion', hint: 'Ctrl+Shift+N', onSelect: () => void newSession() },
    { label: 'New incognito session', icon: 'eye-closed', onSelect: () => void newSession(undefined, true) },
    folderSubmenu('New agent in folder', 'folder-opened', (dir) => void newAgent(dir), () => void newAgentIn()),
    folderSubmenu('New agent in a worktree', 'git-branch', (dir) => void newAgent(dir, true), () => void newAgentInWorktreeOf()),
    { sep: true },
    { label: 'New terminal', icon: 'terminal', hint: 'Ctrl+Shift+T', onSelect: () => void newShell() },
    folderSubmenu('New terminal in folder', 'folder', (dir) => void newShell(dir), () => void newShellIn()),
    { sep: true },
    workspacesSubmenu(),
  ];
  showMenu(anchor, items);
}

/** Workspaces ›: save the open tabs as one, open one beside them, or manage them. */
function workspacesSubmenu(): MenuItem {
  const s = useUi.getState();
  const list = s.app?.workspaces ?? [];
  return {
    label: 'Workspaces',
    icon: 'multiple-windows',
    submenu: [
      { label: 'Save the open tabs as a workspace…', icon: 'save', disabled: !s.bays.length, onSelect: () => openOverlay({ kind: 'workspaces', save: true }) },
      ...(list.length ? [{ section: 'Open beside these tabs' } as const] : []),
      ...list.map((w): MenuItem => ({ label: w.name, icon: 'multiple-windows', detail: plural(w.bays, 'tab'), onSelect: () => void openWorkspace(w.name) })),
      { sep: true },
      { label: 'Manage workspaces…', icon: 'settings', onSelect: () => openOverlay({ kind: 'workspaces' }) },
    ],
  };
}

/** A bay's tab. Renders again only when its bay, or how it shows, changes. */
const Tab = memo(function Tab({ b, on, index, fresh, onDragStart, dropSide }: { b: BayDto; on: boolean; index: number; fresh: boolean; onDragStart: (e: React.PointerEvent, b: BayDto) => void; dropSide: 'before' | 'after' | null }) {
  const icon = b.kind === 'shell' ? 'terminal' : b.agent?.incognito ? 'eye-closed' : null;
  const branch = b.agent?.worktree && !b.agent.worktree.pending ? ` · ${b.agent.worktree.branch}` : '';
  // A copy in a comparison says which model it is.
  const compared = useUi((s) => (b.agent?.compare != null ? (s.app?.models.find((m) => m.id === b.agent!.model)?.name ?? b.agent.model ?? null) : null));
  const tip = b.kind === 'shell' ? `${b.title} · ${b.folder}` : `${b.title}${compared ? ` · ${compared}` : ''}${b.agent ? ` · ${b.agent.status.label}` : ''}${branch}`;
  const menu = (e: React.MouseEvent) => {
    e.preventDefault();
    const items: MenuItem[] = [
      { label: 'Close', icon: 'close', hint: 'Ctrl+Shift+W', onSelect: () => void closeBay(b.id) },
      { label: 'Close others', icon: 'close-all', onSelect: () => useUi.getState().bays.filter((x) => x.id !== b.id).forEach((x) => void act({ type: 'closeBay', bay: x.id })) },
      { sep: true },
      { label: 'Maximize', icon: 'screen-full', hint: 'Ctrl+Shift+Enter', onSelect: () => void maximizeBay(b.id) },
      { label: 'Reveal folder', icon: 'folder-opened', onSelect: () => void act({ type: 'revealPath', path: b.cwd }) },
      { label: 'New terminal here', icon: 'terminal', onSelect: () => void newShell(b.cwd) },
    ];
    showMenu(e, items);
  };
  return (
    <div
      role="tab"
      aria-selected={on}
      tabIndex={0}
      className={`tab ${on ? 'on' : ''} ${fresh ? 'tab--new' : ''} ${dropSide ? `drop-${dropSide}` : ''}`}
      data-tab-index={index}
      data-tip={tip}
      onPointerDown={(e) => onDragStart(e, b)}
      onClick={() => {
        void focusBay(b.id);
        if (b.kind === 'agent') focusComposer(b.id);
      }}
      onAuxClick={(e) => e.button === 1 && void closeBay(b.id)}
      onContextMenu={menu}
    >
      {icon ? <Icon name={icon} /> : <span className={`dot ${statusClass(b)}`} />}
      <span className="tab-title">{b.title}</span>
      {compared && <span className="tab-model">{compared}</span>}
      {b.agent && b.agent.pending > 0 && <span className="count">{b.agent.pending}</span>}
      <button
        type="button"
        className="icon-btn sm tab-close"
        aria-label="Close"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          void closeBay(b.id);
        }}
      >
        <Icon name="close" />
      </button>
    </div>
  );
});

export function Strip() {
  const bays = useUi((s) => s.bays);
  const focused = useUi((s) => s.app?.focused);
  const layout = useUi((s) => s.settings?.layout ?? 'grid');
  const [drag, setDrag] = useState<{ id: number; over: number; side: 'before' | 'after' } | null>(null);
  // Tabs there when the window opened show as they are; ones opened later grow in.
  const [first] = useState(() => new Set(useUi.getState().bays.map((b) => b.id)));
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const tabs = useRef<HTMLDivElement>(null);
  // More tabs than fit: they scroll, and All tabs lists them.
  const [over, setOver] = useState(false);
  const fits = useCallback(() => {
    const el = tabs.current;
    if (el) setOver(el.scrollWidth > el.clientWidth + 1);
  }, []);
  useLayoutEffect(() => {
    fits();
    const el = tabs.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fits);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fits, bays.length]);
  // The tab you're in stays in sight.
  const at = bays.findIndex((b) => b.id === focused);
  useEffect(() => {
    const row = tabs.current;
    const tab = row?.querySelector<HTMLElement>(`[data-tab-index="${at}"]`);
    if (!row || !tab) return;
    const [r, t] = [row.getBoundingClientRect(), tab.getBoundingClientRect()];
    if (t.left < r.left) row.scrollLeft -= r.left - t.left;
    else if (t.right > r.right) row.scrollLeft += t.right - r.right;
  }, [at, over]);

  // The same function every render, so tabs that didn't change don't render again.
  const startDrag = useCallback((e: React.PointerEvent, b: BayDto) => {
    if (e.button !== 0) return;
    const sx = e.clientX;
    let moving = false;
    const move = (ev: PointerEvent) => {
      if (!moving && Math.abs(ev.clientX - sx) < 6) return;
      moving = true;
      const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-tab-index]') as HTMLElement | null;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setDrag({ id: b.id, over: Number(el.dataset.tabIndex), side: ev.clientX < r.left + r.width / 2 ? 'before' : 'after' });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const d = dragRef.current;
      setDrag(null);
      if (!moving || !d) return;
      const from = useUi.getState().bays.findIndex((x) => x.id === d.id);
      let to = d.side === 'before' ? d.over : d.over + 1;
      if (from < to) to -= 1;
      if (to !== from) void act({ type: 'moveBay', bay: d.id, to });
      const swallow = (c: MouseEvent) => c.stopPropagation();
      window.addEventListener('click', swallow, true);
      window.setTimeout(() => window.removeEventListener('click', swallow, true), 0);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, []);

  const layoutMenu = (anchor: Element) =>
    showMenu(
      anchor,
      [
        { section: 'Layout' },
        ...LAYOUTS.map((l) => ({ label: l.label, icon: l.icon, checked: layout === l.id, onSelect: () => void setLayout(l.id) })),
      ],
      { alignRight: true },
    );

  return (
    <header className="strip">
      <div
        ref={tabs}
        className="tabs"
        role="tablist"
        // The wheel scrolls the tabs sideways.
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
        }}
        onAnimationEnd={fits}
      >
        {bays.map((b, i) => (
          <Tab key={b.id} b={b} index={i} on={b.id === focused} fresh={!first.has(b.id)} onDragStart={startDrag} dropSide={drag && drag.over === i && drag.id !== b.id ? drag.side : null} />
        ))}
      </div>
      {over && (
        <button type="button" className="icon-btn sm strip-all" data-tip="All tabs" aria-label="All tabs" onClick={() => openOverlay({ kind: 'palette', mode: 'tabs' })}>
          <Icon name="list-flat" />
          <span className="count">{bays.length}</span>
        </button>
      )}
      <div className="strip-actions">
        <button type="button" className="icon-btn" data-tip="New session" data-keys="Ctrl+Shift+N" onClick={() => void newSession()}>
          <Icon name="add" />
        </button>
        <button type="button" className="icon-btn sm" data-tip="More ways to start" onClick={(e) => newMenu(e.currentTarget)}>
          <Icon name="chevron-down" />
        </button>
      </div>
      <button type="button" className="strip-search" onClick={() => openOverlay({ kind: 'search' })}>
        <Icon name="search" />
        <span>Search or run a command</span>
        <Kbd keys={['Ctrl', 'K']} />
      </button>
      {bays.length > 1 && (
        <button type="button" className="icon-btn" data-tip="Layout" data-keys="Ctrl+Shift+L" onClick={(e) => layoutMenu(e.currentTarget)}>
          <Icon name={LAYOUTS.find((l) => l.id === layout)?.icon ?? 'layout'} />
        </button>
      )}
    </header>
  );
}
