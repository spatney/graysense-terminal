import { memo, type ReactNode, type RefObject, useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { act, changeSettings, goTo, openSession, pickFolder } from '../../lib/api';
import { type MissionDrop, startMissionDrag, useDrag } from '../../lib/drag';
import { isEditable, useKeepKeys } from '../../lib/focus';
import { ago, agoLong, baseName, shortPath } from '../../lib/format';
import { folderKey, foldersOf, type Grouping, GROUPINGS, groupsOf, type MissionFolder, type MissionGroup, opening, progress, reportText, says, searchTag, snippet, STATUSES, tagsOf, wordsOf } from '../../lib/missions';
import { saveMissions, useMissions } from '../../lib/missionText';
import { rangesOf } from '../../lib/notes';
import { toast, useUi } from '../../lib/store';
import type { BayDto, MissionDto, MissionStatus, OrganizerDto } from '../../lib/types';
import { appPoint } from '../../remote/viewport';
import { recentFolderItems } from '../folders';
import { MarkdownLine } from '../Markdown';
import { PageHead, usePageNarrow } from '../PageHead';
import { Shimmer } from '../Shimmer';
import { Icon, Marked, type MenuItem, showMenu, useAutosize } from '../ui';
import { MissionReader } from './MissionReader';
import { agentOf, checkMissions, FolderChip, fromOlder, launch, missionItems, type Place, sendTo, TagChips, WorkChip, WRITTEN } from './missionParts';

const CHECK_TIP = 'An agent in the project finds out which missions are done or outdated. You see what it’s asked before it starts.';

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
/** With more ideas than this, they get twice the room the other columns do. */
const MANY = 6;

/** Dismissed with "Got it" or by handing an idea over (the board's hint, which also says cards move between columns). */
const HINT_KEY = 'gs-missions-board-hint';
const COLLAPSED_KEY = 'gs-missions-collapsed';
/** What ideas are put together by, and the groups that are folded away. */
const GROUP_KEY = 'gs-missions-group';
const SHUT_KEY = 'gs-missions-groups-shut';
/** When the latest mission was added that was here on your last visit (Unix seconds). */
const SEEN_KEY = 'gs-missions-seen';
/** A card shows this many tags. */
const TAGS_SHOWN = 3;

/** The mission being read and the folder shown, while you're away from the page. */
const kept: { open: number | null; folder: string | null } = { open: null, folder: null };

/** The capture request last handled. Module-level: Ctrl+Shift+I asks before this panel has mounted
 * (or loaded: one asked for before then is handled when it mounts). */
let seenCaptureTick = 0;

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

function readList(key: string): unknown[] | null {
  try {
    const v: unknown = JSON.parse(readPref(key) ?? 'null');
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function loadCollapsed(): Set<MissionStatus> {
  const v = readList(COLLAPSED_KEY);
  return new Set<MissionStatus>(v ? SECTIONS.filter((s) => v.includes(s)) : ['done']);
}

function loadGrouping(): Grouping {
  const v = readPref(GROUP_KEY);
  return v && v in GROUPINGS ? (v as Grouping) : 'folder';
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
  if (m.status !== status) void act({ type: 'missionStatus', id: m.id, status });
}

/** Put a mission in another group: that changes its folder, or the tag it was in the other one for. */
function regroup(m: MissionDto, by: Grouping, from: string | undefined, to: MissionGroup) {
  const name = to.key ? to.name : by === 'folder' ? 'no folder' : 'no tags';
  if (by === 'folder') {
    void act({ type: 'missionSetDir', id: m.id, dir: to.dir });
    toast('ok', `“${m.title}” is now for ${name}`, ['Undo', () => void act({ type: 'missionSetDir', id: m.id, dir: m.dir })]);
  } else {
    const had = m.tags ?? [];
    const setTags = (tags: string[]) => void act({ type: 'missionSetTags', id: m.id, tags });
    setTags(to.key ? [to.key, ...had.filter((t) => t !== to.key && t !== from)] : []);
    toast('ok', `“${m.title}” now has ${name}`, ['Undo', () => setTags(had)]);
  }
}

const cardsIn = (root: Element | null) => Array.from(root?.querySelectorAll<HTMLElement>('[data-msn-card]') ?? []);

/** The card an arrow key goes to from `el`: up and down by line, across when they're side by side. */
function cardToward(cards: HTMLElement[], el: HTMLElement, key: string): HTMLElement | undefined {
  const at = cards.map((c) => ({ c, ...(({ left, top }) => ({ left, top }))(c.getBoundingClientRect()) }));
  const i = cards.indexOf(el);
  const from = at[i];
  const step = key === 'ArrowDown' || key === 'ArrowRight' ? 1 : -1;
  const inLine = (y: number) => at.filter((x) => Math.abs(x.top - y) < 2);
  if (key === 'ArrowLeft' || key === 'ArrowRight') return inLine(from.top).length < 2 ? undefined : inLine(from.top).find((x) => x.c === cards[i + step])?.c;
  // One below the other.
  if (at.every((x) => x.left === from.left)) return cards[i + step];
  const beyond = at.filter((x) => (x.top - from.top) * step > 2);
  const line = inLine(step > 0 ? Math.min(...beyond.map((x) => x.top)) : Math.max(...beyond.map((x) => x.top)));
  return line.sort((a, b) => Math.abs(a.left - from.left) - Math.abs(b.left - from.left))[0]?.c;
}

/** How wide each column is: the ones with nothing in them make room, for the ideas above all when there are many. */
function widths(missions: MissionDto[]): string {
  return STATUSES.map((s) => {
    const n = missions.filter((m) => m.status === s).length;
    return !n && s !== 'idea' ? 'var(--msn-empty)' : `minmax(220px, ${s === 'idea' && n > MANY ? 2 : 1}fr)`;
  }).join(' ');
}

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

/**
 * `folder`: only its missions are shown, so a new idea is for it too. `into`: one is asked for in a
 * folder (`n` counts the times). `hidden`: a mission is being read in its place.
 */
function Capture({ draft, folder, into, hidden, onAdded }: { draft: RefObject<Draft>; folder: string | null; into: { dir: string | null; n: number }; hidden: boolean; onAdded: (id: number, dir: string | null) => void }) {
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
  const [wanted, setWanted] = useState(into.n);
  if (wanted !== into.n) {
    setWanted(into.n);
    setDir(into.dir);
  }
  useEffect(() => {
    if (into.n) ref.current?.focus();
  }, [into.n]);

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
  /** Read one that may be out of sight. */
  show: (id: number) => void;
  find: (tag: string) => void;
  remove: (m: MissionDto, from: HTMLElement | null) => void;
  drop: (m: MissionDto, to: MissionDrop) => void;
}

interface CardProps {
  m: MissionDto;
  /** The open agent bay working on it. */
  bay: BayDto | null;
  /** What's searched for. */
  words: string[];
  /** It's among others for its folder, or with this tag: that's said once, above them. */
  inFolder: boolean;
  underTag?: string;
  /** It's the one being read. */
  open: boolean;
  /** An agent added it since your last visit. */
  isNew: boolean;
  /** Copilot thinks another one is the same work. */
  alike: boolean;
  fresh: boolean;
  /** Goes up as time passes (`useTick`). */
  tick: number;
  on: CardActions;
}

const MissionCard = memo(function MissionCard({ m, bay, words, inFolder, underTag, open, isNew, alike, fresh, on }: CardProps) {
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
  const items = (at: Place) => missionItems(m, at, { read: () => on.read(m.id, { keyboard: true }), edit: () => on.read(m.id, { edit: true }), move: (status) => setStatus(m, status), remove: () => on.remove(m, ref.current), show: on.show });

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
        {isNew && <span className="msn-new" role="img" aria-label="New" data-tip="An agent added it since you were last here" />}
        {m.status === 'done' && <Icon name="pass-filled" className="msn-check" />}
        <span className="msn-title-text">
          <Marked text={m.title} ranges={rangesOf(m.title, words)} />
        </span>
      </div>
      {m.notes && <div className="msn-notes">{found != null ? <Marked text={found} ranges={rangesOf(found, words)} /> : <MarkdownLine text={opening(m.notes)} />}</div>}
      <div className="msn-meta">
        <div className="msn-tags">
          <WorkChip m={m} bay={bay} />
          {!inFolder && <FolderChip m={m} />}
          <TagChips tags={(m.tags ?? []).filter((t) => t !== underTag).slice(0, TAGS_SHOWN)} words={words} onFind={on.find} />
          {alike && (
            <span className="msn-alike" role="img" aria-label="Looks like the same work as another one" data-tip="Looks like the same work as another one">
              <Icon name="combine" />
            </span>
          )}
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

/** Where a mission dragged past the last in a column (or a `group` in it) would go. */
function DropEnd({ status, group }: { status: MissionStatus; group?: string }) {
  const here = useDrag((s) => status !== 'done' && s.mission?.spot?.status === status && s.mission.spot.before === null && s.mission.spot.group === group);
  return here ? <div className="msn-end" /> : null;
}

/** Ideas for one project, or with one tag. One that's dragged here from elsewhere becomes one of them. */
function Group({ g, shut, news, onToggle, onMenu, children }: { g: MissionGroup; shut: boolean; news: boolean; onToggle: () => void; onMenu: (at: Element) => void; children: ReactNode }) {
  const drop = useDrag((s) => s.mission?.spot?.group === g.key && !g.missions.some((m) => m.id === s.mission?.id));
  return (
    <div className={`msn-grp${drop ? ' drop' : ''}`} data-msn-group={g.key}>
      <div className="msn-grp-head">
        <h3>
          <button type="button" className="msn-grp-name" aria-expanded={!shut} data-tip={g.dir ?? undefined} onClick={onToggle}>
            <Icon name="chevron-right" className={`msn-sec-chev${shut ? '' : ' open'}`} />
            <span className="ellipsis">{g.name}</span>
            <span className="msn-sec-count">{g.missions.length}</span>
            {shut && news && <span className="msn-new" role="img" aria-label="Has new ones" />}
          </button>
        </h3>
        <button type="button" className="icon-btn sm" aria-label={`More for ${g.name}`} data-tip="More" aria-haspopup="menu" onClick={(e) => onMenu(e.currentTarget)}>
          <Icon name="kebab-vertical" />
        </button>
      </div>
      <div className="msn-cards">
        {!shut && children}
        <DropEnd status="idea" group={g.key} />
      </div>
    </div>
  );
}

/** What Copilot is doing to the board, or did. */
function Organized({ organizer: { reading, report, same }, onReview }: { organizer: OrganizerDto; onReview: () => void }) {
  if (reading != null) {
    return (
      <div className="pg-note msn-note" role="status">
        <Icon name="wand" className="msn-live" />
        <Shimmer className="ellipsis" text={`Copilot is reading ${reading} missions: which project they’re for, what they’re about, which are the same work…`} />
      </div>
    );
  }
  return (
    <div className="msn-notes-row">
      {report && (
        <div className="pg-note msn-note" role="status">
          <Icon name="wand" />
          <span>{reportText(report)}</span>
          <button type="button" className="link-btn" onClick={() => void act({ type: 'missionsUndo', id: report.id })}>
            Undo
          </button>
          <button type="button" className="icon-btn sm" aria-label="Dismiss" data-tip="Dismiss" onClick={() => void act({ type: 'missionsSeen', id: report.id })}>
            <Icon name="close" />
          </button>
        </div>
      )}
      {same.length > 0 && (
        <div className="pg-note msn-note" role="status">
          <Icon name="combine" />
          <span>{same.length > 1 ? `Copilot found ${same.length} sets of ideas that look like the same work.` : `${same[0].missions.length} ideas look like the same work.`}</span>
          <button type="button" className="link-btn" onClick={onReview}>
            Review
          </button>
        </div>
      )}
    </div>
  );
}

/** Search the missions, show one folder's or what has a tag, and choose what ideas are together by. */
function Find({ query, onQuery, folders, folder, loose, onFolder, tags, words, onTag, by, onBy, onFirst, input }: {
  query: string;
  onQuery: (q: string) => void;
  folders: MissionFolder[];
  /** The one shown (its key; '': those without one). */
  folder: string | null;
  /** How many have none. */
  loose: number;
  onFolder: (key: string | null) => void;
  tags: { tag: string; open: number }[];
  words: string[];
  onTag: (tag: string) => void;
  by: Grouping;
  onBy: (by: Grouping) => void;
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
      { sep: true },
      ...(tags.length ? [{ label: 'Tagged', icon: 'tag', submenu: tags.map(({ tag, open }) => ({ label: `#${tag}`, icon: 'blank', hint: open ? String(open) : undefined, checked: words.includes(`#${tag}`), onSelect: () => onTag(tag) })) }] : []),
      {
        label: 'Group ideas by', icon: 'list-tree',
        submenu: (Object.keys(GROUPINGS) as Grouping[]).filter((g) => g !== 'tag' || tags.length > 0).map((g) => ({ label: GROUPINGS[g], icon: 'blank', checked: by === g, onSelect: () => onBy(g) })),
      },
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
      {(folder !== null || folders.length > 1 || (folders.length > 0 && loose > 0) || tags.length > 0) && (
        <button type="button" className={`btn msn-filter${folder === null ? '' : ' on'}`} aria-haspopup="menu" aria-label={`Show missions of: ${shown}`} data-tip="What to show, and how ideas are grouped" onClick={(e) => menu(e.currentTarget)}>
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
  const organizer = useUi((s) => s.organizer);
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
  const [grouping, setGrouping] = useState(loadGrouping);
  const [shut, setShut] = useState(() => new Set(readList(SHUT_KEY)));
  const [into, setInto] = useState<{ dir: string | null; n: number }>({ dir: null, n: 0 });
  /** What an agent added after this is new, until it's read. */
  const [lastSeen] = useState(() => Number(readPref(SEEN_KEY)) || Infinity);
  const [readNow, setReadNow] = useState<Set<number>>(new Set());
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
  const tags = useMemo(() => tagsOf(missions), [missions]);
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
      if (says(m, words) && (folder === null || folderKey(m.dir) === folder)) ((g[m.status] as MissionDto[] | undefined) ?? g.idea).push(m);
    }
    const when = (m: MissionDto) => m.finished ?? m.created;
    g.done.sort((a, b) => when(b) - when(a));
    return g;
  }, [missions, words, folder]);

  // Without tags there's nothing to group by them.
  const by = grouping === 'tag' && !tags.length ? 'folder' : grouping;
  const ideas = useMemo(() => groupsOf(groups.idea, by), [groups, by]);
  const isShut = (key: string) => !words.length && shut.has(`${by}:${key}`);

  const open = missions.find((m) => m.id === openId) ?? null;
  const column = !open ? [] : open.status === 'idea' && ideas ? ideas.flatMap((g) => (isShut(g.key) ? [] : g.missions)) : (groups[open.status] ?? []);
  const at = open ? column.indexOf(open) : -1;
  const [before, after] = at < 0 ? [undefined, undefined] : [column[at - 1]?.id, column[at + 1]?.id];

  useEffect(() => writePref(COLLAPSED_KEY, JSON.stringify([...collapsed])), [collapsed]);
  useEffect(() => writePref(SHUT_KEY, JSON.stringify([...shut])), [shut]);
  useEffect(() => writePref(GROUP_KEY, grouping), [grouping]);
  useEffect(() => {
    if (missions.length) writePref(SEEN_KEY, String(Math.max(...missions.map((m) => m.created))));
  }, [missions]);
  useEffect(() => {
    kept.open = open?.id ?? null;
    kept.folder = folder;
  }, [open?.id, folder]);

  /** How things are, for what's called later. */
  const place = useRef<{ openId: number | null; before?: number; after?: number; narrow: boolean; missions: MissionDto[]; groups: typeof groups; ideas: MissionGroup[] | null; by: Grouping; read: CardActions['read']; show: CardActions['show']; close: () => void }>(null!);

  const card = useCallback((id: number) => rootRef.current?.querySelector<HTMLElement>(`[data-msn-card="${id}"]`) ?? null, []);

  const hold = useCallback((id: number) => {
    const el = card(id);
    held.current = el && { id, top: el.getBoundingClientRect().top };
  }, [card]);

  const read = useCallback((id: number, { edit = false, keyboard = false }: { edit?: boolean; keyboard?: boolean } = {}) => {
    takeKeys.current = keyboard || narrow;
    if (place.current.openId == null) hold(id);
    setOpenId(id);
    setReadNow((r) => (r.has(id) ? r : new Set([...r, id])));
    setEditId(edit ? id : null);
    // It can be the one that's open already.
    again();
  }, [narrow, hold]);

  /** Whatever is shown, it's among it. */
  const show = (id: number) => {
    const m = missions.find((x) => x.id === id);
    if (!m) return toast('info', 'That mission is no longer on the board.');
    if (!says(m, words)) setQuery('');
    if (folder !== null && folderKey(m.dir) !== folder) setWanted(null);
    setCollapsed((c) => without(c, m.status));
    const all = groupsOf(missions.filter((x) => x.status === 'idea'), by);
    setShut((c) => without(c, `${by}:${all?.find((g) => g.missions.includes(m))?.key}`));
    read(m.id, { keyboard: true });
  };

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
    place.current = { openId: open && openId, before, after, narrow, missions, groups, ideas, by, read, show, close };
  });
  const on = useMemo<CardActions>(() => ({
    read: (id, how) => place.current.read(id, how),
    show: (id) => place.current.show(id),
    find: (tag) => setQuery((q) => searchTag(q, tag)),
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
      const { missions, groups, ideas, by } = place.current;
      const group = to.group == null ? undefined : ideas?.find((g) => g.key === to.group);
      if (group && !group.missions.some((x) => x.id === m.id)) regroup(m, by, ideas?.find((g) => g.missions.some((x) => x.id === m.id))?.key, group);
      // At the end is after the last one that's shown there, not after those that aren't.
      const last = (group?.missions ?? groups[to.status]).findLast((x) => x.id !== m.id);
      const next = last && missions.slice(missions.indexOf(last) + 1).find((x) => x.id !== m.id);
      void act({ type: 'missionMove', id: m.id, before: to.before ?? next?.id ?? null, ...(to.status !== m.status ? { status: to.status } : {}) });
    },
  }), [seeHint]);

  useEffect(() => {
    if (reveal == null) return;
    useUi.setState({ revealMission: null });
    show(reveal);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal]);

  // Esc in its editor would take back what the agent is told.
  useEffect(() => {
    const over = (e: Event) => setEditId((id) => (id === (e as CustomEvent).detail ? null : id));
    window.addEventListener(WRITTEN, over);
    return () => window.removeEventListener(WRITTEN, over);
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

  // A card that goes to another column or group is a new element there: the keyboard follows it.
  // Otherwise it stays with the mission being read, or the page.
  const keyboard = useKeepKeys(rootRef, (had) => {
    const id = had.closest<HTMLElement>('[data-msn-card]')?.dataset.msnCard;
    const el = id ? card(Number(id)) : null;
    (el ?? rootRef.current?.querySelector<HTMLElement>('.msn-read') ?? rootRef.current)?.focus({ preventScroll: !el });
  });

  const added = (id: number, dir: string | null) => {
    setQuery('');
    if (folder !== null && folderKey(dir) !== folder) setWanted(null);
    setFresh(id);
    setCollapsed((c) => without(c, 'idea'));
    setShut((c) => without(c, `${by}:${by === 'folder' ? folderKey(dir) : ''}`));
  };

  const toggle = (status: MissionStatus) => setCollapsed((c) => (c.has(status) ? without(c, status) : new Set([...c, status])));

  const groupMenu = (g: MissionGroup, at: Element) => {
    const { dir, key } = g;
    const keys = (ideas ?? []).map((x) => `${by}:${x.key}`);
    showMenu(at, [
      ...(by === 'folder' ? [{ label: 'Show only these', icon: 'filter', onSelect: () => setWanted(key) }] : key ? [{ label: 'Show only these', icon: 'filter', onSelect: () => setQuery((q) => (wordsOf(q).includes(`#${key}`) ? q : searchTag(q, key))) }] : []),
      ...(by === 'folder' ? [{ label: 'New idea here', icon: 'add', onSelect: () => setInto((i) => ({ dir, n: i.n + 1 })) }] : []),
      ...(dir && organizer ? [{ label: 'Check what’s still needed…', icon: 'tasklist', tip: CHECK_TIP, onSelect: () => void checkMissions(dir) }] : []),
      ...(dir ? [{ label: 'Reveal in File Explorer', icon: 'folder', onSelect: () => void act({ type: 'revealPath', path: dir }) }] : []),
      { sep: true },
      { label: 'Collapse all', icon: 'collapse-all', onSelect: () => setShut((s) => new Set([...s, ...keys])) },
      { label: 'Expand all', icon: 'expand-all', onSelect: () => setShut((s) => new Set([...s].filter((k) => !keys.includes(String(k))))) },
    ], { alignRight: true });
  };

  // Up and down go through a column's cards (or the list's); left and right, to the one beside it or
  // the next column that has any. The mission being read beside them follows.
  const navigate = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    if (e.altKey || e.ctrlKey || e.metaKey || !el.matches('[data-msn-card]')) return;
    if (!/^Arrow(Up|Down|Left|Right)$/.test(e.key)) return;
    let next = cardToward(cardsIn(el.closest('.msn-board') ? el.closest('.msn-col') : el.closest('.msn-stack')), el, e.key);
    if (!next && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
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

  const organizeMenu = (at: Element) => {
    const auto = useUi.getState().settings?.organize_missions;
    const [one, ...more] = folders.filter((f) => f.open > 0);
    const check = { icon: 'tasklist', tip: CHECK_TIP };
    showMenu(at, [
      ...(more.length
        ? [{ ...check, label: 'Check what’s still needed in', submenu: [one, ...more].map((f) => ({ label: f.name, tip: f.dir, icon: 'folder', hint: String(f.open), onSelect: () => void checkMissions(f.dir) })) }]
        : one ? [{ ...check, label: `Check what’s still needed in ${one.name}…`, onSelect: () => void checkMissions(one.dir) }] : []),
      ...(one && auto !== undefined ? [{ sep: true as const }] : []),
      ...(auto === undefined ? [] : [{ label: 'Organize what agents add', icon: 'blank', checked: auto, tip: 'By itself, a little after they add missions', onSelect: () => void changeSettings({ organize_missions: !auto }) }]),
    ], { alignRight: true });
  };

  const isNew = (m: MissionDto) => m.fromAgent && m.created > lastSeen && !readNow.has(m.id);
  const alike = new Set(organizer?.same.flatMap((s) => s.missions));
  const cards = (list: MissionDto[], group?: MissionGroup) =>
    list.map((m) => <MissionCard key={m.id} m={m} bay={agentOf(m, bays)} words={words} inFolder={!!group && by === 'folder'} underTag={group && by === 'tag' ? group.key : undefined} open={m.id === openId} isNew={isNew(m)} alike={alike.has(m.id)} fresh={fresh === m.id} tick={tick} on={on} />);
  const ideaCards = ideas
    ? ideas.map((g) => (
        <Group
          key={`${by}:${g.key}`}
          g={g}
          shut={isShut(g.key)}
          news={g.missions.some(isNew)}
          onToggle={() => setShut((s) => (s.has(`${by}:${g.key}`) ? without(s, `${by}:${g.key}`) : new Set([...s, `${by}:${g.key}`])))}
          onMenu={(at) => groupMenu(g, at)}
        >
          {cards(g.missions, g)}
        </Group>
      ))
    : <div className="msn-cards">{cards(groups.idea)}</div>;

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
      tags={tags}
      words={words}
      onTag={on.find}
      by={by}
      onBy={setGrouping}
      onFirst={() => {
        const first = STATUSES.map((s) => (s === 'idea' && ideas ? ideas[0].missions[0] : groups[s][0])).find(Boolean);
        if (first) read(first.id, { keyboard: true });
      }}
      input={searchRef}
    />
  );
  const head = (
    <PageHead title="Missions" sub={all > 0 ? `${all} open${review > 0 ? ` · ${review} ready for review` : ''}` : undefined}>
      {!narrow && find}
      {organizer && all > 1 && (
        <span className="msn-split">
          <button
            type="button"
            className="btn split msn-organize"
            aria-disabled={organizer.reading != null}
            data-tip="Copilot files missions under their project, tags them, and finds the ones that are the same work"
            onClick={() => {
              if (organizer.reading == null) void act({ type: 'missionsOrganize' });
            }}
          >
            <Icon name="wand" /> Organize
          </button>
          <button type="button" className="btn split-more" aria-label="More ways to organize" data-tip="More ways to organize" aria-haspopup="menu" onClick={(e) => organizeMenu(e.currentTarget)}>
            <Icon name="chevron-down" />
          </button>
        </span>
      )}
    </PageHead>
  );
  const organized = organizer && (organizer.reading != null || organizer.report || organizer.same.length > 0) && (
    <Organized organizer={organizer} onReview={() => show(organizer.same[0].missions[0])} />
  );
  const hint = !organized && groups.idea.length > 0 && !hintSeen && (
    <p className="pg-note msn-note">
      <Icon name="info" />
      <span>{narrow ? 'Drag an idea onto a session in the sidebar to hand it over.' : 'Drag an idea onto a session in the sidebar to hand it over, or between columns to move it along.'}</span>
      <button type="button" className="link-btn" onClick={seeHint}>
        Got it
      </button>
    </p>
  );
  const capture = <Capture draft={draft} folder={folderDir} into={into} hidden={narrow && !!open} onAdded={added} />;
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
      onShow={on.show}
      onFind={(tag) => {
        on.find(tag);
        if (narrow) close();
      }}
      onMove={setStatus}
      onRemove={(m) => on.remove(m, null)}
      onClose={close}
    />
  );

  if (narrow) {
    return (
      <div ref={rootRef} className="pg pg-missions" tabIndex={-1} onKeyDown={keys} {...keyboard}>
        <div className="msn-all" hidden={!!open}>
          {head}
          <div className="pg-body" data-drag-scroll>
            <div className="msn-stack" onKeyDown={navigate}>
              {capture}
              {find}
              {organized}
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
                    {!shut && (status === 'idea' ? ideaCards : cards(groups[status]))}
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
    <div ref={rootRef} className="pg pg-missions" tabIndex={-1} onKeyDown={keys} {...keyboard}>
      {head}
      {organized}
      {hint}
      <div className="msn-main">
        <div className="msn-board" style={{ gridTemplateColumns: widths(missions) }} onKeyDown={navigate}>
          {STATUSES.map((status) => (
            <Column key={status} status={status} count={groups[status].length} empty={missions.length > 0 && !finding && !groups[status].length}>
              {status === 'idea' && capture}
              {status === 'idea' && notice}
              {status === 'idea' ? ideaCards : cards(status === 'done' ? done : groups[status])}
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
