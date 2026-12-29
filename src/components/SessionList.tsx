import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { act, closeBay, closePane, focusBay, goTo, newShell, openBeside, openSession } from '../lib/api';
import { statusClass, topBays } from '../lib/bays';
import { useDrag, useRowDrag } from '../lib/drag';
import { useFileDrag } from '../lib/drop';
import { ago, agoLong, baseName, dateGroup, shortPath } from '../lib/format';
import { focusComposer, openOverlay, useUi } from '../lib/store';
import type { BayDto, BayId, PastSessionDto } from '../lib/types';
import { Shimmer } from './Shimmer';
import { copyText, Icon, type MenuItem, showMenu } from './ui';

/** Refetch when the window comes back (sessions started in the Copilot CLI appear), at most this often. */
const FOCUS_REFRESH_MS = 20_000;
/** Session rows drawn at first, and added each time the list is scrolled near its end. */
const PAGE_ROWS = 150;

export type Entry =
  | { kind: 'head'; key: string; label: string }
  | { kind: 'open'; key: string; index: number; session: PastSessionDto | null }
  | { kind: 'past'; key: string; session: PastSessionDto };

type MenuAt = Element | { clientX: number; clientY: number };

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** A number that goes up every `ms`, so relative times stay fresh. */
function useTick(ms: number): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setN((x) => x + 1), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return n;
}

/**
 * Keeps a row highlighted while its menu is open. Menus don't report closing, so the next
 * click anywhere, Escape/Enter/Tab, or the window losing focus ends it.
 */
function useMenuOwner<T>(): [T | null, (owner: T) => void] {
  const [owner, setOwner] = useState<T | null>(null);
  useEffect(() => {
    if (owner === null) return;
    const end = () => setOwner(null);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === 'Tab') end();
    };
    window.addEventListener('pointerdown', end, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', end);
    window.addEventListener('resize', end);
    return () => {
      window.removeEventListener('pointerdown', end, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', end);
      window.removeEventListener('resize', end);
    };
  }, [owner]);
  return [owner, setOwner];
}

/** Reopen a past session beside the one in front (with none in front, on its own). */
async function resumeBeside(id: string) {
  const front = useUi.getState().app?.focused ?? null;
  const bay = await act<BayId>({ type: 'resumeSession', id });
  if (typeof bay !== 'number') return;
  if (front == null || front === bay || !useUi.getState().bays.some((b) => b.id === front)) return goTo(bay);
  await focusBay(front);
  await openBeside(bay);
  focusComposer(bay);
}

function confirmDelete(id: string, title: string) {
  openOverlay({
    kind: 'confirm',
    title: `Delete “${clip(title, 60)}”?`,
    body: 'Its conversation is deleted; files in its folder are kept.',
    confirm: 'Delete',
    danger: true,
    onConfirm: () => void act({ type: 'deleteSession', id }),
  });
}

/** Open sessions and terminals first, then pinned sessions, then the rest by date. Each session shows up once. */
export function buildEntries(items: PastSessionDto[], open: BayDto[], now: Date, showCliSessions = false): Entry[] {
  const byId = new Map<string, PastSessionDto>();
  const byBay = new Map<BayId, PastSessionDto>();
  for (const s of items) {
    byId.set(s.id, s);
    if (s.openBay != null && !byBay.has(s.openBay)) byBay.set(s.openBay, s);
  }
  const openBays = new Set(open.map((b) => b.id));
  const openIds = new Set<string>();
  for (const b of open) if (b.agent?.sessionId) openIds.add(b.agent.sessionId);
  const out: Entry[] = [];
  if (open.length) {
    out.push({ kind: 'head', key: 'h:open', label: 'Open' });
    for (const [index, bay] of open.entries()) {
      const sid = bay.agent?.sessionId;
      const session = bay.kind === 'agent' ? ((sid ? byId.get(sid) : undefined) ?? byBay.get(bay.id) ?? null) : null;
      out.push({ kind: 'open', key: `b:${bay.id}`, index, session });
    }
  }
  const past = items
    .filter((s) => {
      if (s.external && !s.pinned && !showCliSessions) return false;
      return !openIds.has(s.id) && (s.openBay == null || !openBays.has(s.openBay));
    })
    .sort((a, b) => b.modifiedTs - a.modifiedTs);
  const pinned = past.filter((s) => s.pinned);
  if (pinned.length) {
    out.push({ kind: 'head', key: 'h:pinned', label: 'Pinned' });
    for (const s of pinned) out.push({ kind: 'past', key: `s:${s.id}`, session: s });
  }
  let group = '';
  for (const s of past) {
    if (s.pinned) continue;
    const g = dateGroup(s.modifiedTs, now);
    if (g !== group) {
      group = g;
      out.push({ kind: 'head', key: `h:${g}`, label: g });
    }
    out.push({ kind: 'past', key: `s:${s.id}`, session: s });
  }
  return out;
}

// ------------------------------------------------------------------ rows

/** What every row shares: the list's state setters, which keep their identity. */
interface RowCtx {
  setRenaming: (key: string | null) => void;
  setMenuFor: (key: string) => void;
  setCurrent: (key: string) => void;
  focusKey: (key: string) => void;
  startDrag: (e: React.PointerEvent, bay: BayId) => void;
}

function RenameInput({ initial, onDone }: { initial: string; onDone: (name: string | null, byKeyboard: boolean) => void }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (name: string | null, byKeyboard: boolean) => {
    if (done.current) return;
    done.current = true;
    onDone(name, byKeyboard);
  };
  return (
    <input
      ref={ref}
      className="input ses-rename"
      value={value}
      placeholder="Automatic name"
      aria-label="Session name"
      spellCheck={false}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(value, true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(null, true);
        }
      }}
      onBlur={() => finish(value, false)}
    />
  );
}

/** Finish an inline rename: an empty name goes back to the automatic one. */
function renamed(ctx: RowCtx, key: string, title: string, target: { id: string } | { bay: BayId }) {
  return (name: string | null, byKeyboard: boolean) => {
    ctx.setRenaming(null);
    if (byKeyboard) requestAnimationFrame(() => ctx.focusKey(key));
    if (name == null) return;
    const next = name.trim();
    if (next === title.trim()) return;
    if ('id' in target) void act({ type: 'renameSession', id: target.id, name: next });
    else void act({ type: 'rename', bay: target.bay, name: next });
  };
}

interface RowProps {
  rowKey: string;
  title: string;
  tip?: string;
  tabStop: boolean;
  className: string;
  lead?: ReactNode;
  after?: ReactNode;
  meta?: ReactNode;
  actions: ReactNode;
  menuOpen: boolean;
  renaming: boolean;
  /** `beside`: Ctrl+click, to open it beside the session in front. */
  onOpen: (beside: boolean) => void;
  onMenu: (at: MenuAt, alignRight: boolean) => void;
  onRename?: () => void;
  onRenamed: (name: string | null, byKeyboard: boolean) => void;
  onDelete?: () => void;
  onClose?: () => void;
  ctx: RowCtx;
  extra?: React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>;
}

function Row(p: RowProps) {
  if (p.renaming) {
    return (
      <div className="sb-row renaming" data-ses-key={p.rowKey}>
        <RenameInput initial={p.title} onDone={p.onRenamed} />
      </div>
    );
  }
  return (
    <div
      role="button"
      tabIndex={p.tabStop ? 0 : -1}
      data-ses-row=""
      data-ses-key={p.rowKey}
      className={`sb-row ${p.className}${p.menuOpen ? ' menu' : ''}`}
      onClick={(e) => p.onOpen(e.ctrlKey || e.metaKey)}
      onAuxClick={(e) => {
        if (e.button === 1 && p.onClose) {
          e.preventDefault();
          p.onClose();
        }
      }}
      onFocus={() => p.ctx.setCurrent(p.rowKey)}
      onContextMenu={(e) => {
        e.preventDefault();
        p.onMenu(e.clientX || e.clientY ? e : e.currentTarget, false);
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          p.onOpen(e.ctrlKey);
        } else if (e.key === 'F2' && p.onRename) {
          e.preventDefault();
          p.onRename();
        } else if (e.key === 'Delete' && p.onDelete) {
          e.preventDefault();
          p.onDelete();
        } else if ((e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
          e.preventDefault();
          p.onMenu(e.currentTarget, false);
        }
      }}
      {...p.extra}
    >
      {p.lead}
      <span className="sb-title" data-tip={p.tip}>
        {p.title}
      </span>
      {p.after}
      {p.meta}
      <span className="sb-actions">{p.actions}</span>
    </div>
  );
}

function RowButton({ icon, tip, onClick }: { icon: string; tip: string; onClick: (el: HTMLElement) => void }) {
  return (
    <button
      type="button"
      className="icon-btn sm"
      aria-label={tip}
      data-tip={tip}
      tabIndex={-1}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onClick(e.currentTarget);
      }}
    >
      <Icon name={icon} />
    </button>
  );
}

/** What an open session is doing, when it's worth a glance: working, waiting on you, failed. */
function openMeta(b: BayDto): ReactNode {
  if (b.kind === 'shell') return <span className="sb-meta">{baseName(b.cwd)}</span>;
  const st = b.agent?.status;
  if (!st || b.agent?.deferred) return null;
  if (st.attention) return <span className="sb-meta warn">{st.label}</span>;
  if (st.kind === 'error') return <span className="sb-meta error">Error</span>;
  if (st.busy) return <Shimmer className="sb-meta" text={st.label} />;
  return null;
}

interface OpenRowProps {
  bay: BayDto;
  session: PastSessionDto | null;
  rowKey: string;
  on: boolean;
  /** On screen beside the one in front (split view). */
  shown: boolean;
  focused: boolean;
  tabStop: boolean;
  menuOpen: boolean;
  renaming: boolean;
  dropSide: 'before' | 'after' | null;
  index: number;
  home: string | null;
  ctx: RowCtx;
}

/** An open session or terminal. Renders again only when its bay, or how it shows, changes. */
const OpenRow = memo(function OpenRow({ bay: b, session: s, rowKey, on, shown, focused, tabStop, menuOpen, renaming, dropSide, index, home, ctx }: OpenRowProps) {
  const a = b.agent;
  const shell = b.kind === 'shell';
  // A mission or files dragged over it go to this session.
  const filesOver = useFileDrag((x) => !shell && x.over === b.id);
  const missionOver = useDrag((x) => !shell && x.mission?.overBay === b.id);
  const target = filesOver || missionOver;
  const compared = useUi((x) => (a?.compare != null ? (x.app?.models.find((m) => m.id === a.model)?.name ?? a.model ?? null) : null));
  const sid = s?.id ?? a?.sessionId ?? null;
  const pinned = !!s?.pinned;
  const open = (beside: boolean) => {
    if (beside && !focused) void openBeside(b.id);
    else goTo(b.id);
  };
  const items = (): MenuItem[] => {
    const list: MenuItem[] = [];
    if (shown) list.push({ label: 'Close this pane', icon: 'close', tip: 'It stays open in the list', onSelect: () => void closePane(b.id) });
    else if (!focused) list.push({ label: 'Open to the side', icon: 'split-horizontal', hint: 'Ctrl+Click', onSelect: () => void openBeside(b.id) });
    if (list.length) list.push({ sep: true });
    if (!shell) list.push({ label: 'Rename', icon: 'edit', hint: 'F2', onSelect: () => ctx.setRenaming(rowKey) });
    if (sid) list.push({ label: pinned ? 'Unpin' : 'Pin', icon: pinned ? 'pinned' : 'pin', onSelect: () => void act({ type: 'pinSession', id: sid, pinned: !pinned }) });
    if (!a?.deferred && !a?.worktree?.pending) list.push({ label: 'Reveal folder', icon: 'folder-opened', onSelect: () => void act({ type: 'revealPath', path: b.cwd }) });
    if (a?.worktree && !a.worktree.pending) list.push({ label: 'Review changes in this copy…', icon: 'git-branch', onSelect: () => openOverlay({ kind: 'worktree', bay: b.id }) });
    if (shell) list.push({ label: 'New terminal here', icon: 'terminal', onSelect: () => void newShell(b.cwd) });
    if (sid) list.push({ label: 'Copy session id', icon: 'copy', onSelect: () => void copyText(sid, 'Session id copied') });
    list.push({ sep: true }, { label: 'Close', icon: 'close', hint: focused ? 'Ctrl+Shift+W' : undefined, onSelect: () => void closeBay(b.id) });
    if (sid) list.push({ label: 'Delete…', icon: 'trash', hint: 'Del', danger: true, onSelect: () => confirmDelete(sid, b.title) });
    return list;
  };
  const tip = shell ? `${b.title} · ${shortPath(b.cwd, home)}` : [b.title, compared, a?.status.label, !a?.deferred && shortPath(b.cwd, home), a?.worktree && !a.worktree.pending ? a.worktree.branch : null].filter(Boolean).join(' · ');
  const cls = ['sb-open', on && 'on', shown && 'shown', target && 'drop', dropSide && `drop-${dropSide}`].filter(Boolean).join(' ');
  return (
    <Row
      rowKey={rowKey}
      title={b.title}
      tip={tip}
      tabStop={tabStop}
      className={cls}
      lead={shell ? <Icon name="terminal" /> : a?.incognito ? <Icon name="eye-closed" /> : <span className={`dot ${statusClass(b)}`} />}
      after={
        <>
          {compared && <span className="sb-model">{compared}</span>}
          {(a?.worktree || b.copyBranch) && (
            <span className="ses-mark copy-mark" data-tip={`Separate copy · ${a?.worktree?.branch || b.copyBranch || 'Not created yet'}`} aria-label="Separate copy">
              <Icon name="git-branch" />
            </span>
          )}
          {pinned && (
            <span className="ses-mark" data-tip="Pinned">
              <Icon name="pinned" />
            </span>
          )}
          {a && a.pending > 1 && <span className="count" data-tip={`${a.pending} requests waiting`}>{a.pending}</span>}
        </>
      }
      meta={openMeta(b)}
      actions={
        <>
          {!focused && !shown && <RowButton icon="split-horizontal" tip="Open to the side" onClick={() => void openBeside(b.id)} />}
          <RowButton icon="close" tip="Close" onClick={() => void closeBay(b.id)} />
        </>
      }
      menuOpen={menuOpen}
      renaming={renaming}
      onOpen={open}
      onMenu={(at, right) => {
        ctx.setMenuFor(rowKey);
        showMenu(at, items(), { alignRight: right });
      }}
      onRename={shell ? undefined : () => ctx.setRenaming(rowKey)}
      onRenamed={renamed(ctx, rowKey, b.title, sid ? { id: sid } : { bay: b.id })}
      onDelete={sid ? () => confirmDelete(sid, b.title) : undefined}
      onClose={() => void closeBay(b.id)}
      ctx={ctx}
      extra={{
        'data-open-index': index,
        'aria-current': on || undefined,
        ...(shell ? {} : { 'data-bay-drop-row': b.id }),
        onPointerDown: (e: React.PointerEvent) => ctx.startDrag(e, b.id),
      }}
    />
  );
});

interface PastRowProps {
  session: PastSessionDto;
  rowKey: string;
  tabStop: boolean;
  menuOpen: boolean;
  renaming: boolean;
  home: string | null;
  /** Bumped now and then so "3h" stays true. */
  tick: number;
  ctx: RowCtx;
}

/** A session that isn't open. */
const PastRow = memo(function PastRow({ session: s, rowKey, tabStop, menuOpen, renaming, home, ctx }: PastRowProps) {
  const title = s.title || 'Untitled session';
  const pin = () => void act({ type: 'pinSession', id: s.id, pinned: !s.pinned });
  const items = (): MenuItem[] => {
    const list: MenuItem[] = [
      { label: 'Open to the side', icon: 'split-horizontal', hint: 'Ctrl+Click', disabled: useUi.getState().app?.focused == null, onSelect: () => void resumeBeside(s.id) },
      { sep: true },
      { label: 'Rename', icon: 'edit', hint: 'F2', onSelect: () => ctx.setRenaming(rowKey) },
      { label: s.pinned ? 'Unpin' : 'Pin', icon: s.pinned ? 'pinned' : 'pin', onSelect: pin },
    ];
    if (s.folder) {
      const folder = s.folder;
      list.push({ label: 'Reveal folder', icon: 'folder-opened', onSelect: () => void act({ type: 'revealPath', path: folder }) });
    }
    list.push({ label: 'Copy session id', icon: 'copy', onSelect: () => void copyText(s.id, 'Session id copied') });
    list.push({ sep: true }, { label: 'Delete…', icon: 'trash', hint: 'Del', danger: true, onSelect: () => confirmDelete(s.id, title) });
    return list;
  };
  const tip = [title, s.folder && shortPath(s.folder, home), agoLong(s.modifiedTs)].filter(Boolean).join(' · ');
  return (
    <Row
      rowKey={rowKey}
      title={title}
      tip={tip}
      tabStop={tabStop}
      className="sb-past"
      after={
        s.external && (
          <span className="badge ses-cli" data-tip="Started in the Copilot CLI">
            CLI
          </span>
        )
      }
      meta={<span className="sb-meta">{ago(s.modifiedTs)}</span>}
      actions={
        <>
          <RowButton icon={s.pinned ? 'pinned' : 'pin'} tip={s.pinned ? 'Unpin' : 'Pin'} onClick={pin} />
          <RowButton
            icon="ellipsis"
            tip="More"
            onClick={(el) => {
              ctx.setMenuFor(rowKey);
              showMenu(el, items(), { alignRight: true });
            }}
          />
        </>
      }
      menuOpen={menuOpen}
      renaming={renaming}
      onOpen={(beside) => void (beside ? resumeBeside(s.id) : openSession(s.id))}
      onMenu={(at, right) => {
        ctx.setMenuFor(rowKey);
        showMenu(at, items(), { alignRight: right });
      }}
      onRename={() => ctx.setRenaming(rowKey)}
      onRenamed={renamed(ctx, rowKey, title, { id: s.id })}
      onDelete={() => confirmDelete(s.id, title)}
      ctx={ctx}
    />
  );
});

function Skeleton() {
  return (
    <div className="ses-skeleton" aria-hidden>
      <span className="ses-skel-head" />
      {[72, 54, 64, 46, 58, 38].map((w, i) => (
        <span key={i} className="ses-skel-row">
          <span style={{ width: `${w}%` }} />
        </span>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ list

/** The sidebar's sessions: what's open (sessions and terminals), pinned ones, then the rest by date. */
export function SessionList() {
  const tick = useTick(30_000);
  const sessions = useUi((s) => s.sessions);
  const showCliSessions = useUi((s) => s.settings?.show_cli_sessions);
  const bays = useUi((s) => s.bays);
  const focused = useUi((s) => s.app?.focused ?? null);
  const split = useUi((s) => s.app?.split);
  const maximized = useUi((s) => s.app?.maximized ?? false);
  const onPage = useUi((s) => (s.settings?.side_panel ?? 'hidden') !== 'hidden');
  const home = useUi((s) => s.app?.home ?? null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useMenuOwner<string>();
  const [current, setCurrent] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: BayId; over: number; side: 'before' | 'after' } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const listRef = useRef<HTMLDivElement>(null);
  const asked = useRef(false);

  const open = useMemo(() => topBays(bays), [bays]);
  // History depends on which sessions are open, not what the agents are doing.
  // Entries keep an index, so a live row always reads the latest bay below.
  const membership = JSON.stringify(open.map((b) => [b.id, b.kind, b.agent?.sessionId]));
  const day = new Date().toDateString();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const entries = useMemo(() => buildEntries(sessions.items, open, new Date(), showCliSessions), [sessions.items, membership, day, showCliSessions]);
  // The sessions on screen beside the one in front.
  const shownIds = useMemo(() => (split && focused != null && split.includes(focused) && !maximized ? new Set(split) : null), [split, focused, maximized]);
  // A long history draws a page at a time, adding more as the list nears its end.
  const [shown, setShown] = useState(PAGE_ROWS);
  const sentinel = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const io = new IntersectionObserver((seen) => seen.some((e) => e.isIntersecting) && setShown((n) => n + PAGE_ROWS), { root: el.parentElement, rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    let last = 0;
    const refresh = () => {
      if (Date.now() - last < FOCUS_REFRESH_MS) return;
      last = Date.now();
      void act({ type: 'refreshSessions' });
    };
    if (!asked.current) {
      asked.current = true;
      refresh();
    } else last = Date.now();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  const focusEl = (el: HTMLElement | null | undefined) => {
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: 'nearest' });
  };
  const focusKey = useCallback((key: string) => focusEl(listRef.current?.querySelector<HTMLElement>(`[data-ses-row][data-ses-key="${CSS.escape(key)}"]`)), []);

  // Drag an open row to reorder it, or onto the main area to open it beside the session in front.
  const startDrag = useCallback((e: React.PointerEvent, bay: BayId) => {
    if (e.button !== 0 || (e.target as Element).closest('button, input')) return;
    const [sx, sy] = [e.clientX, e.clientY];
    let moving = false;
    const move = (ev: PointerEvent) => {
      if (!moving && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
      moving = true;
      document.body.classList.add('dragging-row');
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const row = under?.closest<HTMLElement>('[data-open-index]');
      const beside = !row && under?.closest('[data-split-drop]') && useUi.getState().app?.focused !== bay ? bay : null;
      if (useRowDrag.getState().beside !== beside) useRowDrag.setState({ beside });
      if (!row) return setDrag((d) => (d ? null : d));
      const r = row.getBoundingClientRect();
      setDrag({ id: bay, over: Number(row.dataset.openIndex), side: ev.clientY < r.top + r.height / 2 ? 'before' : 'after' });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      document.body.classList.remove('dragging-row');
      const d = dragRef.current;
      const beside = useRowDrag.getState().beside;
      setDrag(null);
      useRowDrag.setState({ beside: null });
      if (!moving) return;
      // The click that ends a drag isn't one.
      const swallow = (c: MouseEvent) => c.stopPropagation();
      window.addEventListener('click', swallow, true);
      window.setTimeout(() => window.removeEventListener('click', swallow, true), 0);
      if (beside != null) return void openBeside(beside);
      if (!d) return;
      // Rows are the bays of their own; the core's order has the sessions' terminals in it too.
      const all = useUi.getState().bays;
      const rows = topBays(all);
      const onto = rows[d.over];
      if (!onto || onto.id === d.id) return;
      const from = all.findIndex((x) => x.id === d.id);
      let to = all.findIndex((x) => x.id === onto.id) + (d.side === 'after' ? 1 : 0);
      if (from < to) to -= 1;
      if (to !== from) void act({ type: 'moveBay', bay: d.id, to });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }, []);

  const ctx = useMemo<RowCtx>(() => ({ setRenaming, setMenuFor, setCurrent, focusKey, startDrag }), [setMenuFor, focusKey, startDrag]);

  const stops = useMemo(() => entries.filter((e) => e.kind !== 'head').map((e) => e.key), [entries]);
  const tabStop = current && stops.includes(current) ? current : (stops.find((k) => k === `b:${focused}`) ?? stops[0] ?? null);

  const rows = entries.slice(0, shown).map((en) => {
    if (en.kind === 'head') {
      return (
        <div key={en.key} className="sb-sec">
          <span>{en.label}</span>
          {en.key === 'h:open' && (
            <>
              <span className="sb-open-count">{open.length}</span>
              <button type="button" className="icon-btn sm sb-sec-btn" aria-label="All agents" data-tip="All agents" data-keys="Ctrl+Shift+O" onClick={() => openOverlay({ kind: 'agents' })}>
                <Icon name="organization" />
              </button>
            </>
          )}
        </div>
      );
    }
    if (en.kind === 'open') {
      const index = en.index;
      const bay = open[index];
      return (
        <OpenRow
          key={en.key}
          bay={bay}
          session={en.session}
          rowKey={en.key}
          on={bay.id === focused && !onPage}
          shown={!!shownIds?.has(bay.id) && !onPage}
          focused={bay.id === focused}
          tabStop={tabStop === en.key}
          menuOpen={menuFor === en.key}
          renaming={renaming === en.key}
          dropSide={drag && drag.over === index && drag.id !== bay.id ? drag.side : null}
          index={index}
          home={home}
          ctx={ctx}
        />
      );
    }
    return <PastRow key={en.key} session={en.session} rowKey={en.key} tabStop={tabStop === en.key} menuOpen={menuFor === en.key} renaming={renaming === en.key} home={home} tick={tick} ctx={ctx} />;
  });

  const navigate = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea')) return;
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const els = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-ses-row]') ?? []);
    if (!els.length) return;
    e.preventDefault();
    const at = els.indexOf(t.closest<HTMLElement>('[data-ses-row]') as HTMLElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? els.length - 1 : e.key === 'ArrowDown' ? Math.min(els.length - 1, at + 1) : Math.max(0, at - 1);
    focusEl(els[next]);
  };

  const loading = !sessions.loaded;
  const nothing = !loading && entries.length === 0;
  return (
    <div ref={listRef} className="sb-list" role="list" aria-label="Sessions" aria-busy={loading} onKeyDown={navigate}>
      {nothing ? (
        <>
          <div className="sb-sec">Sessions</div>
          <p className="sb-none">Your conversations will appear here.</p>
        </>
      ) : (
        <>
          {rows}
          {entries.length > shown && <div ref={sentinel} className="ses-more" aria-hidden />}
          {loading && <Skeleton />}
        </>
      )}
    </div>
  );
}
