import { Suspense, useMemo, useRef, useState } from 'react';
import { changeSettings, goTo, newAgent, newAgentIn, newAgentInWorktreeOf, newSession, newShell, newShellIn, openWorkspace, togglePage } from '../lib/api';
import { type PageId, pageOf, statusClass, topBays } from '../lib/bays';
import { useDrag } from '../lib/drag';
import { useFileDrag } from '../lib/drop';
import { plural } from '../lib/format';
import { needsReview } from '../lib/notes';
import { openOverlay, useUi } from '../lib/store';
import { disconnectRemote, web } from '../lib/platform';
import type { BayDto } from '../lib/types';
import { nextWaiting } from '../lib/waiting';
import { appDistance } from '../remote/viewport';
import { AccountButton, PerfLine } from './AccountMenu';
import { folderSubmenu } from './folders';
import { ProjectCopies } from './lazy';
import { SessionList } from './SessionList';
import { BrandMark, Icon, type MenuItem, showMenu } from './ui';

export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 420;
export const SIDEBAR_WIDTH = 264;

/** The other ways to start: incognito, in a folder or a worktree, a terminal, a saved workspace. */
export function newMenu(anchor: Element) {
  const items: MenuItem[] = [
    { label: 'New session', icon: 'comment-discussion', hint: 'Ctrl+Shift+N', onSelect: () => void newSession() },
    ...(!web ? [{ label: 'New incognito session', icon: 'eye-closed', onSelect: () => void newSession(undefined, true) }] : []),
    folderSubmenu('New agent in folder', 'folder-opened', (dir) => void newAgent(dir), () => void newAgentIn()),
    folderSubmenu('New agent in a separate copy', 'git-branch', (dir) => void newAgent(dir, true), () => void newAgentInWorktreeOf()),
    { sep: true },
    { label: 'New terminal', icon: 'terminal', hint: 'Ctrl+Shift+T', onSelect: () => void newShell() },
    folderSubmenu('New terminal in folder', 'folder', (dir) => void newShell(dir), () => void newShellIn()),
    { sep: true },
    workspacesSubmenu(),
  ];
  showMenu(anchor, items);
}

/** Workspaces ›: save what's open as one, open one beside it, or manage them. */
function workspacesSubmenu(): MenuItem {
  const s = useUi.getState();
  const list = s.app?.workspaces ?? [];
  return {
    label: 'Workspaces',
    icon: 'multiple-windows',
    submenu: [
      { label: 'Save the open sessions as a workspace…', icon: 'save', disabled: !s.bays.length, onSelect: () => openOverlay({ kind: 'workspaces', save: true }) },
      ...(list.length ? [{ section: 'Open beside these' } as const] : []),
      ...list.map((w): MenuItem => ({ label: w.name, icon: 'multiple-windows', detail: plural(w.bays, 'session'), onSelect: () => void openWorkspace(w.name) })),
      { sep: true },
      { label: 'Manage workspaces…', icon: 'settings', onSelect: () => openOverlay({ kind: 'workspaces' }) },
    ],
  };
}

const PAGES: { id: PageId; icon: string; label: string; tip?: string; keys?: string }[] = [
  { id: 'missions', icon: 'rocket', label: 'Missions' },
  { id: 'memory', icon: 'lightbulb-sparkle', label: 'Memory', keys: 'Ctrl+Shift+M' },
  { id: 'customize', icon: 'extensions', label: 'Customize', tip: 'MCP servers, plugins, prompts, agents and skills' },
];

function TerminalButton({ rail = false }: { rail?: boolean }) {
  return (
    <button type="button" className={rail ? 'sb-icon' : 'icon-btn sb-terminal'} aria-label="New terminal" data-tip="New terminal" data-keys="Ctrl+Shift+T" onClick={() => void newShell()}>
      <Icon name="terminal" />
    </button>
  );
}

function SettingsButton({ active, rail = false }: { active: boolean; rail?: boolean }) {
  return (
    <button type="button" className={`${rail ? 'sb-icon' : 'icon-btn'}${active ? ' active' : ''}`} aria-label="Settings" aria-current={active ? 'page' : undefined} data-tip="Settings" data-keys="Ctrl+," onClick={() => void togglePage('settings')}>
      <Icon name="settings-gear" />
    </button>
  );
}

/** What a page's item says at its end: missions to review, memories to look at, learning. */
function usePageBadges() {
  const board = useUi((s) => s.missions);
  const memories = useUi((s) => s.memory.memories);
  const missions = useMemo(() => board.filter((m) => m.status === 'review').length, [board]);
  const review = useMemo(() => memories.filter(needsReview).length, [memories]);
  const learning = useUi((s) => s.memory.learning > 0);
  return { missions, review, learning };
}

/** Sessions that need you (an approval, an answer). */
function useWaiting(): number {
  return useUi((s) => s.bays.filter((b) => b.agent?.status.attention).length);
}

function goToWaiting() {
  if (nextWaiting()) return;
  const b = useUi.getState().bays.find((x) => x.agent?.status.attention);
  if (b) goTo(b.id);
}

export function Sidebar({ rail, onExpand }: { rail: boolean; onExpand?: () => void }) {
  return rail ? <SidebarRail onExpand={onExpand} /> : <SidebarFull />;
}

function Sharing({ rail = false }: { rail?: boolean }) {
  const share = useUi((s) => s.sharing);
  const bay = share?.scope.kind === 'single' ? share.scope.bay : null;
  const title = useUi((s) => bay == null ? (share?.scope.kind === 'app' ? 'Full app' : 'Workspace') : s.bays.find((b) => b.id === bay)?.title);
  if (web) return (
    <button type="button" className={rail ? 'sb-icon' : 'sb-alert'} aria-label="Disconnect" data-tip="Disconnect from the host" onClick={disconnectRemote}>
      <Icon name="debug-disconnect" className="warn" />{!rail && 'Disconnect'}
    </button>
  );
  if (!share) return null;
  const label = share.devices == null ? share.reconnecting ? 'Reconnecting…' : 'Preparing link…'
    : share.paused ? `Paused · ${plural(share.devices, 'device')}` : share.devices ? `${plural(share.devices, 'device')} connected` : 'Link ready · 0 devices';
  const tip = `Sharing ${title ?? 'one session'} · ${label}`;
  const show = () => openOverlay({ kind: 'remote' });
  const stop = <button type="button" className={rail ? 'sb-icon sb-sharing-stop' : 'icon-btn'} aria-label="Stop sharing" data-tip="Stop sharing and revoke the link" onClick={share.stop}><Icon name="debug-stop" /></button>;
  return rail ? (
    <>
      <button type="button" className="sb-icon" aria-label={tip} data-tip={tip} onClick={show}>
        <Icon name={share.paused ? 'debug-pause' : 'broadcast'} className="warn" />
      </button>
      {stop}
    </>
  ) : (
    <div className="sb-sharing">
      <button type="button" className="sb-alert" data-tip={`${tip} · Manage sharing`} onClick={show}>
        <Icon name={share.paused ? 'debug-pause' : 'broadcast'} />
        <span className="ellipsis">Sharing · {title}<small role="status" className="ellipsis">{label}</small></span>
      </button>
      {stop}
    </div>
  );
}

function SidebarFull() {
  const page = useUi((s) => pageOf(s.settings?.side_panel));
  const [copies, setCopies] = useState(false);
  const badges = usePageBadges();
  const waiting = useWaiting();
  const end = (id: PageId) => {
    if (id === 'missions' && badges.missions > 0) return <span className="count">{badges.missions}</span>;
    if (id === 'memory' && badges.learning) return <span className="shimmer">Learning…</span>;
    if (id === 'memory' && badges.review > 0) return <span className="count">{badges.review}</span>;
    return null;
  };
  return (
    <aside className="sidebar" aria-label="Sidebar">
      <div className="sb-top">
        <div className="sb-brand">
          <BrandMark />
          <span>Graysense</span>
        </div>
        <button type="button" className="icon-btn" aria-label="Hide the sidebar" data-tip="Hide the sidebar" data-keys="Ctrl+Shift+B" onClick={() => void changeSettings({ sidebar_collapsed: true })}>
          <Icon name="layout-sidebar-left" />
        </button>
      </div>
      <nav className="sb-nav" aria-label="Go to">
        <div className="sb-start">
          <div className="sb-new">
            <button type="button" className="sb-new-main" data-tip="New session" data-keys="Ctrl+Shift+N" onClick={() => void newSession()}>
              <Icon name="add" />
              <span className="ellipsis">New session</span>
            </button>
            <button type="button" className="sb-new-more" aria-label="More ways to start" aria-haspopup="menu" data-tip="More ways to start" onClick={(e) => newMenu(e.currentTarget)}>
              <Icon name="chevron-down" />
            </button>
          </div>
          <TerminalButton />
        </div>
        <button type="button" className="sb-item" data-tip="See what's next or search sessions, notes, files and commands" data-keys="Ctrl+K" onClick={() => openOverlay({ kind: 'search' })}>
          <Icon name="search" />
          <span>Search</span>
        </button>
        {PAGES.map((p) => (
          <button key={p.id} type="button" className={`sb-item${page === p.id ? ' on' : ''}`} aria-current={page === p.id ? 'page' : undefined} data-tip={p.keys ? p.label : p.tip} data-keys={p.keys} onClick={() => void togglePage(p.id)}>
            <Icon name={p.icon} />
            <span>{p.label}</span>
            <span className="sb-end">{end(p.id)}</span>
          </button>
        ))}
      </nav>
      <Sharing />
      {waiting > 0 && (
        <button type="button" className="sb-alert" data-tip="Go to what needs you" data-keys="Ctrl+Shift+A" onClick={goToWaiting}>
          <Icon name="bell-dot" />
          <span className="ellipsis">{waiting === 1 ? '1 session needs you' : `${waiting} sessions need you`}</span>
          <Icon name="arrow-right" />
        </button>
      )}
      <section className="project-copies">
        <button type="button" className="sb-sec copies-toggle" aria-expanded={copies} data-tip="Separate copies of your projects (Git worktrees)" onClick={() => setCopies(!copies)}>
          <Icon name="git-branch" /> Project copies <Icon name={copies ? 'chevron-down' : 'chevron-right'} />
        </button>
        {copies && (
          <Suspense fallback={<span className="spinner sm" />}>
            <ProjectCopies />
          </Suspense>
        )}
      </section>
      <SessionList />
      <div className="sb-foot">
        <PerfLine />
        <div className="sb-account-row">
          <AccountButton />
          <button type="button" className="icon-btn" aria-label="Remote access" data-tip={web ? 'Remote connection' : 'Remote access · Share this PC or connect'} onClick={() => openOverlay({ kind: 'remote' })}>
            <Icon name="remote" />
          </button>
          <SettingsButton active={page === 'settings'} />
        </div>
      </div>
      <ResizeHandle />
    </aside>
  );
}

/** The sidebar's right edge: drag to resize, double-click for the usual width. */
function ResizeHandle() {
  const start = useRef<{ x: number; w: number } | null>(null);
  const width = useRef(0);
  const app = () => document.querySelector<HTMLElement>('.app');
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.classList.add('dragging');
    const w = useUi.getState().settings?.sidebar_width ?? SIDEBAR_WIDTH;
    start.current = { x: e.clientX, w };
    width.current = w;
  };
  const move = (e: React.PointerEvent) => {
    if (!start.current) return;
    width.current = Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, start.current.w + appDistance(e.clientX - start.current.x))));
    // Straight on the page while dragging; saved when it ends.
    app()?.style.setProperty('--sb-w', `${width.current}px`);
  };
  const up = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    e.currentTarget.classList.remove('dragging');
    const moved = width.current !== start.current.w;
    start.current = null;
    if (moved) void changeSettings({ sidebar_width: width.current });
  };
  return (
    <div
      className="sb-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the sidebar"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={() => {
        app()?.style.setProperty('--sb-w', `${SIDEBAR_WIDTH}px`);
        void changeSettings({ sidebar_width: SIDEBAR_WIDTH });
      }}
    />
  );
}

/** Collapsed: icons, and the open sessions as initials with their status. */
function SidebarRail({ onExpand }: { onExpand?: () => void }) {
  const page = useUi((s) => pageOf(s.settings?.side_panel));
  const bays = useUi((s) => s.bays);
  const focused = useUi((s) => s.app?.focused ?? null);
  const badges = usePageBadges();
  const waiting = useWaiting();
  const open = topBays(bays);
  return (
    <aside className="sidebar rail" aria-label="Sidebar">
      <div className="sb-logo">
        <BrandMark />
      </div>
      <button type="button" className="sb-icon" aria-label="Show the sidebar" data-tip="Show the sidebar" data-keys="Ctrl+Shift+B" onClick={() => (onExpand ? onExpand() : void changeSettings({ sidebar_collapsed: false }))}>
        <Icon name="layout-sidebar-left" />
      </button>
      <hr />
      <button
        type="button"
        className="sb-icon sb-create"
        aria-label="New session"
        data-tip="New session (right-click for more)"
        data-keys="Ctrl+Shift+N"
        onClick={() => void newSession()}
        onContextMenu={(e) => {
          e.preventDefault();
          newMenu(e.currentTarget);
        }}
      >
        <Icon name="add" />
      </button>
      <TerminalButton rail />
      <button type="button" className="sb-icon" aria-label="Search" data-tip="Search" data-keys="Ctrl+K" onClick={() => openOverlay({ kind: 'search' })}>
        <Icon name="search" />
      </button>
      {PAGES.map((p) => {
        const count = p.id === 'missions' ? badges.missions : p.id === 'memory' ? badges.review : 0;
        return (
          <button key={p.id} type="button" className={`sb-icon${page === p.id ? ' on' : ''}`} aria-label={p.label} aria-current={page === p.id ? 'page' : undefined} data-tip={p.label} data-keys={p.keys} onClick={() => void togglePage(p.id)}>
            <Icon name={p.icon} />
            {count > 0 && <span className="count">{count}</span>}
          </button>
        );
      })}
      <Sharing rail />
      {waiting > 0 && (
        <button type="button" className="sb-icon" aria-label="Go to what needs you" data-tip={waiting === 1 ? '1 session needs you' : `${waiting} sessions need you`} data-keys="Ctrl+Shift+A" onClick={goToWaiting}>
          <Icon name="bell-dot" className="warn" />
        </button>
      )}
      <hr />
      <div className="sb-initials">
        {open.map((b) => (
          <RailInitial key={b.id} bay={b} on={b.id === focused && !page} />
        ))}
      </div>
      <span className="sb-spacer" />
      <SettingsButton active={page === 'settings'} rail />
      <AccountButton compact />
    </aside>
  );
}

/** An open session in the rail. As on its sidebar row, a mission or files dropped on it go to that session. */
function RailInitial({ bay: b, on }: { bay: BayDto; on: boolean }) {
  const agent = b.kind === 'agent';
  const missionOver = useDrag((x) => agent && x.mission?.overBay === b.id);
  const filesOver = useFileDrag((x) => agent && x.over === b.id);
  return (
    <button
      type="button"
      className={`sb-initial${on ? ' on' : ''}${missionOver || filesOver ? ' drop' : ''}`}
      aria-label={b.title}
      aria-current={on || undefined}
      data-tip={`${b.title} · ${b.agent?.status.label ?? b.folder}${b.agent?.worktree || b.copyBranch ? ' · Separate copy' : ''}`}
      data-bay-drop-row={agent ? b.id : undefined}
      onClick={() => goTo(b.id)}
    >
      {agent ? (b.title.trim()[0] ?? '?').toUpperCase() : <Icon name="terminal" />}
      {agent && <span className={`dot ${statusClass(b)}`} />}
    </button>
  );
}
