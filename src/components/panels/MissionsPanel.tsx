import { memo, type ReactNode, type RefObject, useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { act, goTo, openSession, pickFolder } from '../../lib/api';
import { type MissionDrop, startMissionDrag, useDrag } from '../../lib/drag';
import { isEditable } from '../../lib/focus';
import { ago, agoLong, baseName, pathKey, shortPath } from '../../lib/format';
import { foldersOf, type MissionFolder, opening, progress, says, snippet, STATUSES, wordsOf } from '../../lib/missions';
import { saveMissions, useMissions } from '../../lib/missionText';
import { rangesOf } from '../../lib/notes';
import { toast, useUi } from '../../lib/store';
import type { BayDto, MissionDto, MissionStatus } from '../../lib/types';
import { appPoint } from '../../remote/viewport';
import { recentFolderItems } from '../folders';
import { MarkdownLine } from '../Markdown';
import { PageHead, usePageNarrow } from '../PageHead';
import { Icon, Marked, type MenuItem, showMenu, useAutosize } from '../ui';
import { MissionReader } from './MissionReader';
import { agentOf, FolderChip, fromOlder, launch, missionItems, type Place, sendTo, STARTING, WorkChip } from './missionParts';

const LABELS: Record<MissionStatus, string> = { idea: 'Ideas', active: 'In progress', review: 'Ready for review', done: 'Done' };

/** A narrow page's list, top to bottom: what's under way first. */
const SECTIONS: MissionStatus[] = ['active', 'review', 'idea', 'done'];

/** What a column with nothing in it is for. */
const EMPTY: Record<MissionStatus, string> = {
  idea: '',
  active: 'Launch an idea, or drag one here.',
  review: 'Missions come here when their agent finishes.',
  done: 'What’s finished ends up here.',
};

/** Done shows this many (the latest) until you ask for all of them. */
const DONE_SHOWN = 5;
/** With more than this many there's something to search. */
const FEW = 5;

/** Dismissed with "Got it" or by handing an idea over (the board's hint, which also says cards move between columns). */
const HINT_KEY = 'gs-missions-board-hint';
const COLLAPSED_KEY = 'gs-missions-collapsed';

/** The mission being read and the folder shown, while you're away from the page. */
const kept: { open: number | null; folder: string | null } = { open: null, folder: null };

/** The capture request last handled. Module-level: Ctrl+Shift+I asks before this panel has mounted
 * (or loaded: one asked for before then is handled when it mounts). */
let seenCaptureTick = 0;

/** A card on its way to another column: there it's a new element, so the keyboard follows it. */
let follow: { id: number; status: MissionStatus } | null = null;

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage unavailable: the preference just isn't kept.
  }
}

function loadCollapsed(): Set<MissionStatus> {
  try {
    const v: unknown = JSON.parse(readPref(COLLAPSED_KEY) ?? 'null');
    if (Array.isArray(v)) return new Set(SECTIONS.filter((s) => v.includes(s)));
  } catch {
    // A malformed value falls back to the default.
  }
  return new Set<MissionStatus>(['done']);
}

/** Counts now and then, so relative times stay fresh. */
function useTick(ms: number): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setN((n) => n + 1), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return n;
}

/**
 * Keeps a card highlighted while its menu is open. Menus don't report closing, so the next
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

function setStatus(m: MissionDto, status: MissionStatus) {
  if (m.status === status) return;
  follow = { id: m.id, status };
  void act({ type: 'missionStatus', id: m.id, status });
}

const cardsIn = (root: Element | null) => Array.from(root?.querySelectorAll<HTMLElement>('[data-msn-card]') ?? []);

function without<T>(set: Set<T>, x: T): Set<T> {
  if (!set.has(x)) return set;
  const next = new Set(set);
  next.delete(x);
  return next;
}

/** The card to focus once this one is gone: the next in its column (or list), else the one before. */
function neighbour(el: HTMLElement): HTMLElement | null {
  const cards = cardsIn(el.closest('.msn-col, .msn-stack'));
  const i = cards.indexOf(el);
  return cards[i + 1] ?? cards[i - 1] ?? null;
}

// ------------------------------------------------------------------ capture

/** The capture box's idea, kept while the page switches between the board and the list (each has a box of its own). */
interface Draft {
  text: string;
  dir: string | null;
  /** The box had the keyboard when it went. */
  focused: boolean;
}

/** `folder`: only its missions are shown, so a new idea is for it too. `hidden`: a mission is being read in its place. */
function Capture({ draft, folder, hidden, onAdded }: { draft: RefObject<Draft>; folder: string | null; hidden: boolean; onAdded: (id: number, dir: string | null) => void }) {
  const [text, setText] = useState(draft.current.text);
  const [dir, setDir] = useState(draft.current.dir);
  const [inFolder, setInFolder] = useState(folder);
  if (inFolder !== folder) {
    setInFolder(folder);
    setDir(folder);
  }
  const ref = useRef<HTMLTextAreaElement>(null);
  const tick = useUi((s) => s.captureTick);
  useAutosize(ref, text, 220);

  useEffect(() => {
    draft.current.text = text;
    draft.current.dir = dir;
  }, [draft, text, dir]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (draft.current.focused) el?.focus({ preventScroll: true });
    return () => {
      // Still on the page here (a layout effect's cleanup runs before its element goes).
      draft.current.focused = !!el && document.activeElement === el;
    };
  }, [draft]);

  useEffect(() => {
    if (hidden || tick === seenCaptureTick) return;
    seenCaptureTick = tick;
    ref.current?.focus();
  }, [tick, hidden]);

  const submit = async () => {
    const value = text.trim();
    if (!value) return;
    setText('');
    const id = await act<number>({ type: 'missionAdd', text: value });
    if (typeof id !== 'number') {
      // The error is toasted; give the idea back.
      setText((t) => t || value);
      return;
    }
    if (dir) void act({ type: 'missionSetDir', id, dir });
    onAdded(id, dir);
  };

  const choose = (d: string | null) => {
    if (d) setDir(d);
    ref.current?.focus();
  };
  const folders = (at: Element) => {
    const { settings, app } = useUi.getState();
    showMenu(at, [
      ...recentFolderItems(settings?.recent_dirs ?? [], app?.home, choose, dir),
      { label: 'Choose a folder…', icon: 'folder-opened', onSelect: () => void pickFolder('Choose a folder for new ideas', dir ?? app?.defaultDir).then(choose) },
    ]);
  };

  const keys = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Escape') {
      e.currentTarget.closest<HTMLElement>('.pg')?.focus({ preventScroll: true });
    }
  };

  return (
    <div
      className="msn-capture"
      onMouseDown={(e) => {
        // Clicks on the card's padding land in the text box.
        if (!(e.target as Element).closest('button, textarea')) {
          e.preventDefault();
          ref.current?.focus();
        }
      }}
    >
      <textarea
        ref={ref}
        className="msn-capture-input"
        value={text}
        rows={2}
        placeholder="Capture an idea…"
        aria-label="Capture an idea"
        data-autofocus={hidden ? undefined : true}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={keys}
      />
      <div className="msn-capture-foot">
        <span className={`msn-folder${dir ? ' on' : ''}`}>
          <button type="button" className="msn-folder-pick" aria-haspopup="menu" aria-label={dir ? `Folder for new ideas: ${baseName(dir)}` : 'Folder for new ideas'} data-tip={dir ?? 'Pick a folder for new ideas (optional)'} onClick={(e) => folders(e.currentTarget)}>
            <Icon name="folder" />
            <span className="ellipsis">{dir ? baseName(dir) : 'Folder'}</span>
          </button>
          {dir && (
            <button type="button" className="msn-folder-clear" aria-label="Clear folder" data-tip="Clear folder" onClick={() => setDir(null)}>
              <Icon name="close" />
            </button>
          )}
        </span>
        {text.trim() && <span className="msn-keyhint">Shift+Enter adds notes</span>}
        <button type="button" className="msn-add" aria-label="Add idea" data-tip="Add idea" data-keys="Enter" disabled={!text.trim()} onClick={() => void submit()}>
          <Icon name="arrow-up" />
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ cards

function ActionButton({ icon, tip, onClick }: { icon: string; tip: string; onClick: (at: Element) => void }) {
  return (
    <button type="button" className="icon-btn sm" aria-label={tip} data-tip={tip} onClick={(e) => onClick(e.currentTarget)}>
      <Icon name={icon} />
    </button>
  );
}

/** What the page does for its cards. It stays the same, so a card renders again only when its mission does. */
interface CardActions {
  read: (id: number, how?: { edit?: boolean; keyboard?: boolean }) => void;
  remove: (m: MissionDto, from: HTMLElement | null) => void;
  drop: (m: MissionDto, to: MissionDrop) => void;
}

interface CardProps {
  m: MissionDto;
  /** The open agent bay working on it. */
  bay: BayDto | null;
  /** What's searched for. */
  words: string[];
  /** It's the one being read. */
  open: boolean;
  fresh: boolean;
  /** Goes up as time passes (`useTick`). */
  tick: number;
  on: CardActions;
}

const MissionCard = memo(function MissionCard({ m, bay, words, open, fresh, on }: CardProps) {
  const [menu, setMenu] = useMenuOwner<true>();
  const dragging = useDrag((s) => s.mission?.id === m.id);
  const slot = useDrag((s) => s.mission?.spot?.before === m.id);
  const ref = useRef<HTMLDivElement>(null);
  const tasks = useMemo(() => progress(m.notes), [m.notes]);
  const found = useMemo(() => (words.length && m.notes ? snippet(m.notes, words) : null), [m.notes, words]);

  const openMenu = (at: Place, items: MenuItem[], alignRight = false) => {
    setMenu(true);
    showMenu(at, items, { alignRight });
  };
  const items = (at: Place) => missionItems(m, at, { read: () => on.read(m.id, { keyboard: true }), edit: () => on.read(m.id, { edit: true }), move: (status) => setStatus(m, status), remove: () => on.remove(m, ref.current) });

  let primary: ReactNode;
  const session = m.sessionId;
  if (m.status === 'review') primary = <ActionButton icon="check" tip="Mark done" onClick={() => setStatus(m, 'done')} />;
  else if (m.status === 'done') primary = <ActionButton icon="issue-reopened" tip="Reopen as an idea" onClick={() => setStatus(m, 'idea')} />;
  else if (bay) primary = <ActionButton icon="arrow-right" tip="Go to agent" onClick={() => goTo(bay.id)} />;
  else if (m.status === 'active' && session) primary = <ActionButton icon="history" tip="Open session" onClick={() => void openSession(session)} />;
  else primary = <ActionButton icon="play" tip="Launch in a new session" onClick={(at) => launch(m, at)} />;

  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest('button, a')) return;
    startMissionDrag(e, m, (to) => on.drop(m, to));
  };

  const keys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') on.read(m.id, { keyboard: true });
    else if (e.key === 'F2') on.read(m.id, { edit: true });
    else if (e.key === 'Delete') on.remove(m, e.currentTarget);
    else return;
    e.preventDefault();
  };

  const working = !!bay?.agent?.status.busy;
  const cls = ['msn-card', m.status, working && 'working', open && 'sel', fresh && 'fresh', dragging && 'dragging', slot && 'slot', menu && 'menu'].filter(Boolean).join(' ');

  return (
    <div
      ref={ref}
      className={cls}
      tabIndex={0}
      role="group"
      aria-label={m.title}
      aria-current={open || undefined}
      data-msn-card={m.id}
      onPointerDown={down}
      onClick={(e) => {
        if (!(e.target as Element).closest('button, a')) on.read(m.id);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        const at = e.clientX || e.clientY ? { clientX: e.clientX, clientY: e.clientY } : e.currentTarget;
        openMenu(at, items(at));
      }}
      onKeyDown={keys}
    >
      <div className="msn-title">
        {m.status === 'done' && <Icon name="pass-filled" className="msn-check" />}
        <span className="msn-title-text">
          <Marked text={m.title} ranges={rangesOf(m.title, words)} />
        </span>
      </div>
      {m.notes && <div className="msn-notes">{found != null ? <Marked text={found} ranges={rangesOf(found, words)} /> : <MarkdownLine text={opening(m.notes)} />}</div>}
      <div className="msn-meta">
        <div className="msn-tags">
          <WorkChip m={m} bay={bay} />
          <FolderChip m={m} />
          {tasks && (
            <span className={`msn-tasks${tasks.done === tasks.all ? ' all' : ''}`} data-tip={`${tasks.done} of ${tasks.all} on its checklist done`}>
              <Icon name="checklist" /> {tasks.done}/{tasks.all}
            </span>
          )}
          <span className="msn-time" data-tip={m.finished != null ? `Done ${agoLong(m.finished)}` : `${m.fromAgent ? 'Suggested by an agent' : 'Added'} ${agoLong(m.created)}`}>
            {ago(m.finished ?? m.created)}
          </span>
        </div>
        <div className="msn-actions">
          {primary}
          <button type="button" className="icon-btn sm" aria-label="More actions" data-tip="More" aria-haspopup="menu" onClick={(e) => openMenu(e.currentTarget, items(e.currentTarget), true)}>
            <Icon name="kebab-vertical" />
          </button>
        </div>
      </div>
    </div>
  );
});

// ------------------------------------------------------------------ page

/** A column of the board. A mission dragged over it shows where in it it would go. */
function Column({ status, count, empty, children }: { status: MissionStatus; count: number; empty: boolean; children: ReactNode }) {
  const id = useId();
  const drop = useDrag((s) => s.mission?.spot?.status === status && s.mission.from !== status);
  return (
    <section className={`msn-col${drop ? ' drop' : ''}`} data-msn-col={status} aria-labelledby={id}>
      <header className="msn-col-head">
        <span className={`msn-sec-dot ${status}`} />
        <h2 id={id}>{LABELS[status]}</h2>
        {count > 0 && <span className="msn-sec-count">{count}</span>}
      </header>
      <div className="msn-col-body" data-drag-scroll>
        {children}
        {empty && EMPTY[status] && <p className="msn-col-empty">{EMPTY[status]}</p>}
        <DropEnd status={status} />
      </div>
    </section>
  );
}

/** Where a mission dragged past the last in a column would go. */
function DropEnd({ status }: { status: MissionStatus }) {
  const here = useDrag((s) => status !== 'done' && s.mission?.spot?.status === status && s.mission.spot.before === null);
  return here ? <div className="msn-end" /> : null;
}

/** Search the missions, and show one folder's. */
function Find({ query, onQuery, folders, folder, loose, onFolder, onFirst, input }: {
  query: string;
  onQuery: (q: string) => void;
  folders: MissionFolder[];
  /** The one shown (its key; '': those without one). */
  folder: string | null;
  /** How many have none. */
  loose: number;
  onFolder: (key: string | null) => void;
  /** Read the first that's found. */
  onFirst: () => void;
  input: RefObject<HTMLInputElement | null>;
}) {
  const shown = folder === null ? 'All folders' : (folders.find((f) => f.key === folder)?.name ?? 'No folder');
  const menu = (at: Element) => {
    const home = useUi.getState().app?.home;
    const twice = (name: string) => folders.filter((f) => f.name === name).length > 1;
    showMenu(at, [
      { label: 'All folders', icon: 'blank', checked: folder === null, onSelect: () => onFolder(null) },
      { sep: true },
      ...folders.map((f) => ({ label: f.name, detail: twice(f.name) ? shortPath(f.dir, home) : undefined, tip: f.dir, icon: 'folder', hint: f.open ? String(f.open) : undefined, checked: folder === f.key, onSelect: () => onFolder(f.key) })),
      ...(loose ? [{ label: 'No folder', icon: 'blank', hint: String(loose), checked: folder === '', onSelect: () => onFolder('') }] : []),
    ], { alignRight: true });
  };
  return (
    <div className="msn-find">
      <div className="search-field">
        <Icon name="search" />
        <input
          ref={input}
          className="input"
          type="search"
          placeholder="Search missions"
          aria-label="Search missions"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && query.trim()) onFirst();
            else if (e.key === 'Escape' && query) onQuery('');
            else if (e.key === 'Escape') e.currentTarget.closest<HTMLElement>('.pg')?.focus({ preventScroll: true });
            else return;
            e.preventDefault();
          }}
        />
      </div>
      {(folder !== null || folders.length > 1 || (folders.length > 0 && loose > 0)) && (
        <button type="button" className={`btn msn-filter${folder === null ? '' : ' on'}`} aria-haspopup="menu" aria-label={`Show missions of: ${shown}`} data-tip="Show one folder’s missions" onClick={(e) => menu(e.currentTarget)}>
          <Icon name="folder" />
          <span className="ellipsis">{shown}</span>
          <Icon name="chevron-down" />
        </button>
      )}
    </div>
  );
}

/**
 * The Missions page: a board of four columns that cards move along by drag, or on a narrow page the
 * list by status. The one you open is read beside the board (or in place of the list). A card
 * dragged onto a session in the sidebar goes to that session.
 */
export function MissionsPanel() {
  const tick = useTick(30_000);
  const narrow = usePageNarrow();
  const missions = useMissions();
  const bays = useUi((s) => s.bays);
  const reveal = useUi((s) => s.revealMission);
  const captureTick = useUi((s) => s.captureTick);
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const [hintSeen, setHintSeen] = useState(() => readPref(HINT_KEY) === '1');
  const [fresh, setFresh] = useState<number | null>(null);
  const [allDone, setAllDone] = useState(false);
  const [openId, setOpenId] = useState(kept.open);
  const [editId, setEditId] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [wanted, setWanted] = useState(kept.folder);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrolledTo = useRef<number | null>(null);
  /** The mission being read takes the keyboard when it renders next. */
  const takeKeys = useRef(narrow && kept.open != null);
  const [, again] = useReducer((n: number) => n + 1, 0);
  /** The card that gets it back once its mission is closed. */
  const backTo = useRef<number | null>(null);
  /** Where a card is as its mission opens or closes. */
  const held = useRef<{ id: number; top: number } | null>(null);

  const folders = useMemo(() => foldersOf(missions), [missions]);
  const loose = useMemo(() => missions.filter((m) => !m.dir && m.status !== 'done').length, [missions]);
  // The last mission of the folder shown can go, or move to another.
  const folder = wanted === null || (wanted === '' ? folders.length > 0 && loose > 0 : folders.some((f) => f.key === wanted)) ? wanted : null;
  const folderDir = folders.find((f) => f.key === folder)?.dir ?? null;
  const draft = useRef<Draft>({ text: '', dir: folderDir, focused: false });
  const words = useMemo(() => wordsOf(query), [query]);
  const finding = words.length > 0 || folder !== null;

  const groups = useMemo(() => {
    const g: Record<MissionStatus, MissionDto[]> = { active: [], review: [], idea: [], done: [] };
    for (const m of missions) {
      if (says(m, words) && (folder === null || (m.dir ? pathKey(m.dir) : '') === folder)) ((g[m.status] as MissionDto[] | undefined) ?? g.idea).push(m);
    }
    const when = (m: MissionDto) => m.finished ?? m.created;
    g.done.sort((a, b) => when(b) - when(a));
    return g;
  }, [missions, words, folder]);

  const open = missions.find((m) => m.id === openId) ?? null;
  const column = (open && groups[open.status]) ?? [];
  const at = open ? column.indexOf(open) : -1;
  const [before, after] = at < 0 ? [undefined, undefined] : [column[at - 1]?.id, column[at + 1]?.id];

  useEffect(() => writePref(COLLAPSED_KEY, JSON.stringify([...collapsed])), [collapsed]);
  useEffect(() => {
    kept.open = open?.id ?? null;
    kept.folder = folder;
  }, [open?.id, folder]);

  /** How things are, for what's called later. */
  const place = useRef<{ openId: number | null; before?: number; after?: number; narrow: boolean; missions: MissionDto[]; groups: typeof groups; read: CardActions['read']; close: () => void }>(null!);

  const card = useCallback((id: number) => rootRef.current?.querySelector<HTMLElement>(`[data-msn-card="${id}"]`) ?? null, []);

  const hold = useCallback((id: number) => {
    const el = card(id);
    held.current = el && { id, top: el.getBoundingClientRect().top };
  }, [card]);

  const read = useCallback((id: number, { edit = false, keyboard = false }: { edit?: boolean; keyboard?: boolean } = {}) => {
    takeKeys.current = keyboard || narrow;
    if (place.current.openId == null) hold(id);
    setOpenId(id);
    setEditId(edit ? id : null);
    // It can be the one that's open already.
    again();
  }, [narrow, hold]);

  const close = useCallback(() => {
    const reader = rootRef.current?.querySelector('.msn-read');
    const now = document.activeElement;
    if (narrow || !now || now === document.body || reader?.contains(now)) backTo.current = openId;
    if (openId != null) hold(openId);
    setOpenId(null);
    setEditId(null);
  }, [narrow, openId, hold]);

  const seeHint = useCallback(() => {
    setHintSeen(true);
    writePref(HINT_KEY, '1');
  }, []);

  useLayoutEffect(() => {
    place.current = { openId: open && openId, before, after, narrow, missions, groups, read, close };
  });
  const on = useMemo<CardActions>(() => ({
    read: (id, how) => place.current.read(id, how),
    remove(m, from) {
      const p = place.current;
      const next = from && neighbour(from);
      // Undo brings back all that was written.
      void saveMissions(m.id).then(() => act({ type: 'missionRemove', id: m.id }));
      if (p.openId === m.id) {
        const to = p.after ?? p.before;
        if (to == null) p.close();
        else p.read(to, { keyboard: !from });
      }
      next?.focus();
    },
    drop(m, to) {
      if ('bay' in to) {
        seeHint();
        return sendTo(m, to.bay);
      }
      // What's done is in the order it was, and keeps its place for when it's reopened.
      if (to.status === 'done' || fromOlder(m)) return setStatus(m, to.status);
      if (to.status !== m.status) follow = { id: m.id, status: to.status };
      const { missions, groups } = place.current;
      // At the end is after the last one that's shown, not after those that aren't.
      const last = groups[to.status].findLast((x) => x.id !== m.id);
      const next = last && missions.slice(missions.indexOf(last) + 1).find((x) => x.id !== m.id);
      void act({ type: 'missionMove', id: m.id, before: to.before ?? next?.id ?? null, ...(to.status !== m.status ? { status: to.status } : {}) });
    },
  }), [seeHint]);

  useEffect(() => {
    if (reveal == null) return;
    useUi.setState({ revealMission: null });
    const m = missions.find((x) => x.id === reveal);
    if (!m) return toast('info', 'That mission is no longer on the board.');
    // Whatever is shown, it's among it.
    if (!says(m, words)) setQuery('');
    if (folder !== null && (m.dir ? pathKey(m.dir) : '') !== folder) setWanted(null);
    setCollapsed((c) => without(c, m.status));
    read(m.id, { keyboard: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal]);

  // Esc in its editor would take back what the agent is told.
  useEffect(() => {
    const starting = (e: Event) => setEditId((id) => (id === (e as CustomEvent).detail ? null : id));
    window.addEventListener(STARTING, starting);
    return () => window.removeEventListener(STARTING, starting);
  }, []);

  // The board makes room for the mission being read, so its cards wrap elsewhere: the one you're at
  // stays where it is.
  useLayoutEffect(() => {
    const was = held.current;
    held.current = null;
    const el = was && card(was.id);
    const list = el?.closest('.msn-col-body');
    if (was && el && list) list.scrollTop += el.getBoundingClientRect().top - was.top;
  }, [openId, card]);

  // The one being read is in sight on the board, wherever it moves.
  const status = open?.status;
  useEffect(() => {
    if (openId != null && !narrow) card(openId)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [openId, status, narrow, card]);

  // Capturing an idea needs the box the mission being read is in place of.
  useEffect(() => {
    if (narrow && captureTick !== seenCaptureTick) setOpenId(null);
  }, [captureTick, narrow]);

  useLayoutEffect(() => {
    const id = backTo.current;
    if (openId != null || id == null) return;
    backTo.current = null;
    (card(id) ?? rootRef.current)?.focus({ preventScroll: !narrow });
  }, [openId, narrow, card]);

  useEffect(() => {
    const find = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.key.toLowerCase() !== 'f' || useUi.getState().overlay || !searchRef.current) return;
      e.preventDefault();
      if (place.current.narrow) place.current.close();
      requestAnimationFrame(() => {
        searchRef.current?.focus();
        searchRef.current?.select();
      });
    };
    window.addEventListener('keydown', find);
    return () => window.removeEventListener('keydown', find);
  }, []);

  useEffect(() => {
    if (fresh == null) return;
    const t = window.setTimeout(() => setFresh(null), 1600);
    return () => window.clearTimeout(t);
  }, [fresh]);

  // Bring a just-captured idea into view once it arrives from the core.
  useEffect(() => {
    if (fresh == null || scrolledTo.current === fresh) return;
    const el = card(fresh);
    if (!el) return;
    scrolledTo.current = fresh;
    el.scrollIntoView({ block: 'nearest' });
  }, [fresh, missions, card]);

  // A card that moved column once the core says so: the keyboard follows it, unless it went elsewhere meanwhile.
  useLayoutEffect(() => {
    const f = follow;
    if (!f) return;
    const m = missions.find((x) => x.id === f.id);
    if (m && m.status !== f.status) return;
    follow = null;
    const el = m ? card(m.id) : null;
    const now = document.activeElement;
    if (el && (!now || now === document.body)) el.focus();
  }, [missions, card]);

  const added = (id: number, dir: string | null) => {
    setQuery('');
    if (folder !== null && (dir ? pathKey(dir) : '') !== folder) setWanted(null);
    setFresh(id);
    setCollapsed((c) => without(c, 'idea'));
  };

  const toggle = (status: MissionStatus) => setCollapsed((c) => (c.has(status) ? without(c, status) : new Set([...c, status])));

  // Up and down go through a column's cards (or the list's); left and right, to the next column that
  // has any. The mission being read beside them follows.
  const navigate = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    if (e.altKey || e.ctrlKey || e.metaKey || !el.matches('[data-msn-card]')) return;
    let next: HTMLElement | undefined;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const cards = cardsIn(el.closest('.msn-board') ? el.closest('.msn-col') : el.closest('.msn-stack'));
      next = cards[cards.indexOf(el) + (e.key === 'ArrowDown' ? 1 : -1)];
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const from = el.closest('.msn-board .msn-col');
      if (!from) return;
      const cols = Array.from(e.currentTarget.querySelectorAll('.msn-col'));
      const index = cardsIn(from).indexOf(el);
      const step = e.key === 'ArrowRight' ? 1 : -1;
      for (let i = cols.indexOf(from) + step; !next && i >= 0 && i < cols.length; i += step) {
        const cards = cardsIn(cols[i]);
        next = cards[Math.min(index, cards.length - 1)];
      }
    }
    if (next) {
      e.preventDefault();
      next.focus();
      if (open && !narrow) read(Number(next.dataset.msnCard));
    }
  };

  const keys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || !open) return;
    if (e.key === 'Escape' && !isEditable(e.target as Element)) close();
    else if (editId == null && e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      const to = e.key === 'ArrowUp' ? before : after;
      const reading = !!(e.target as Element).closest('.msn-read');
      if (to != null) read(to, { keyboard: reading });
      if (to != null && !reading) card(to)?.focus();
    } else return;
    e.preventDefault();
    // Alt+Up and Alt+Down mean something in the conversation too.
    e.stopPropagation();
  };

  const cards = (list: MissionDto[]) => list.map((m) => <MissionCard key={m.id} m={m} bay={agentOf(m, bays)} words={words} open={m.id === openId} fresh={fresh === m.id} tick={tick} on={on} />);

  const all = STATUSES.reduce((n, s) => n + (s === 'done' ? 0 : missions.filter((m) => m.status === s).length), 0);
  const review = missions.filter((m) => m.status === 'review').length;
  const found = STATUSES.some((s) => groups[s].length);
  const find = (missions.length > FEW || finding) && (
    <Find
      query={query}
      onQuery={setQuery}
      folders={folders}
      folder={folder}
      loose={loose}
      onFolder={setWanted}
      onFirst={() => {
        const first = STATUSES.map((s) => groups[s][0]).find(Boolean);
        if (first) read(first.id, { keyboard: true });
      }}
      input={searchRef}
    />
  );
  const head = (
    <PageHead title="Missions" sub={all > 0 ? `${all} open${review > 0 ? ` · ${review} ready for review` : ''}` : undefined}>
      {!narrow && find}
    </PageHead>
  );
  const hint = groups.idea.length > 0 && !hintSeen && (
    <p className="pg-note msn-note">
      <Icon name="info" />
      <span>{narrow ? 'Drag an idea onto a session in the sidebar to hand it over.' : 'Drag an idea onto a session in the sidebar to hand it over, or between columns to move it along.'}</span>
      <button type="button" className="link-btn" onClick={seeHint}>
        Got it
      </button>
    </p>
  );
  const capture = <Capture draft={draft} folder={folderDir} hidden={narrow && !!open} onAdded={added} />;
  const notice =
    missions.length === 0 ? (
      <div className="empty msn-empty">
        <span className="msn-empty-icon">
          <Icon name="rocket" />
        </span>
        <h4>Your idea board is empty</h4>
        <p>Capture ideas as they come. Launch one in a new session, or drag it onto a session in the sidebar to hand it over.</p>
      </div>
    ) : finding && !found ? (
      <div className="msn-clear">
        <span>Nothing matches.</span>
        <button
          type="button"
          className="link-btn"
          onClick={() => {
            setQuery('');
            setWanted(null);
          }}
        >
          Show all missions
        </button>
      </div>
    ) : (
      all === 0 && (
        <div className="msn-clear">
          <Icon name="pass" />
          <span>All caught up. Capture the next idea above.</span>
        </div>
      )
    );
  const done = allDone || finding || (open?.status === 'done' && at >= DONE_SHOWN) ? groups.done : groups.done.slice(0, DONE_SHOWN);
  const reader = open && (
    <MissionReader
      m={open}
      bay={agentOf(open, bays)}
      at={at + 1}
      of={column.length}
      before={before}
      after={after}
      alone={narrow}
      editing={editId === open.id}
      takeKeys={takeKeys}
      onEdit={(edit) => {
        takeKeys.current = !edit;
        setEditId(edit ? open.id : null);
      }}
      onGo={(id) => read(id, { keyboard: true })}
      onMove={setStatus}
      onRemove={(m) => on.remove(m, null)}
      onClose={close}
    />
  );

  if (narrow) {
    return (
      <div ref={rootRef} className="pg pg-missions" tabIndex={-1} onKeyDown={keys}>
        <div className="msn-all" hidden={!!open}>
          {head}
          <div className="pg-body" data-drag-scroll>
            <div className="msn-stack" onKeyDown={navigate}>
              {capture}
              {find}
              {hint}
              {notice}
              {SECTIONS.filter((s) => groups[s].length).map((status) => {
                const shut = collapsed.has(status) && !finding;
                return (
                  <div key={status} className="msn-group" data-msn-col={status}>
                    <button type="button" className="panel-section msn-sec" aria-expanded={!shut} onClick={() => toggle(status)}>
                      <Icon name="chevron-right" className={`msn-sec-chev${shut ? '' : ' open'}`} />
                      <span className={`msn-sec-dot ${status}`} />
                      <span className="section-label">{LABELS[status]}</span>
                      <span className="msn-sec-count">{groups[status].length}</span>
                    </button>
                    {!shut && cards(groups[status])}
                    {!shut && <DropEnd status={status} />}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        {reader}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="pg pg-missions" tabIndex={-1} onKeyDown={keys}>
      {head}
      {hint}
      <div className="msn-main">
        <div className="msn-board" onKeyDown={navigate}>
          {STATUSES.map((status) => (
            <Column key={status} status={status} count={groups[status].length} empty={missions.length > 0 && !finding && !groups[status].length}>
              {status === 'idea' && capture}
              {status === 'idea' && notice}
              {cards(status === 'done' ? done : groups[status])}
              {status === 'done' && !finding && groups.done.length > DONE_SHOWN && (
                <button type="button" className="msn-col-more" aria-expanded={allDone} onClick={() => setAllDone((v) => !v)}>
                  {allDone ? 'Show fewer' : `Show all ${groups.done.length}`}
                </button>
              )}
            </Column>
          ))}
        </div>
        {reader}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ drag ghost

/** The chip that follows the pointer while a mission is dragged, onto a bay or along the board (mounted once, app-wide). */
export function MissionDragGhost() {
  const drag = useDrag((s) => s.mission);
  const over = useUi((s) => (drag?.overBay != null ? (s.bays.find((b) => b.id === drag.overBay) ?? null) : null));
  if (!drag) return null;
  const agent = over?.kind === 'agent' ? over.agent : null;
  const busy = !!agent && agent.status.busy && !agent.deferred;
  const { x, y } = appPoint(drag.x, drag.y);
  const flipX = x > window.innerWidth - 320;
  const flipY = y > window.innerHeight - 56;
  return createPortal(
    <div
      className={`msn-ghost${agent ? (busy ? ' busy' : ' over') : ''}`}
      style={{
        left: flipX ? x - 12 : x + 14,
        top: flipY ? y - 10 : y + 16,
        translate: `${flipX ? '-100%' : '0'} ${flipY ? '-100%' : '0'}`,
      }}
      aria-hidden
    >
      <Icon name={busy ? 'watch' : agent ? 'send' : 'rocket'} />
      <span className="ellipsis">{drag.title}</span>
      {busy && <span className="msn-ghost-note">Busy</span>}
    </div>,
    document.body,
  );
}
