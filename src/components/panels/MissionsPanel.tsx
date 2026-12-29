import { type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { act, goTo, openSession, pickFolder } from '../../lib/api';
import { startMissionDrag, useDrag } from '../../lib/drag';
import { ago, baseName } from '../../lib/format';
import { toast, useUi } from '../../lib/store';
import type { BayDto, BayId, MissionDto, MissionStatus } from '../../lib/types';
import { appPoint } from '../../remote/viewport';
import { PageHead, usePageNarrow } from '../PageHead';
import { Shimmer } from '../Shimmer';
import { Icon, type MenuItem, showMenu, useAutosize } from '../ui';

const LABELS: Record<MissionStatus, string> = { idea: 'Ideas', active: 'In progress', review: 'Ready for review', done: 'Done' };

/** A narrow page's list, top to bottom: what's under way first. */
const SECTIONS: MissionStatus[] = ['active', 'review', 'idea', 'done'];

/** The board's columns, left to right: the way a mission goes. */
const COLUMNS: MissionStatus[] = ['idea', 'active', 'review', 'done'];

/** Done shows this many (the latest) until you ask for all of them. */
const DONE_SHOWN = 5;

const MARKS: { status: MissionStatus; label: string; icon: string }[] = [
  { status: 'idea', label: 'Mark as idea', icon: 'lightbulb' },
  { status: 'active', label: 'Mark as in progress', icon: 'play-circle' },
  { status: 'review', label: 'Mark as ready for review', icon: 'eye' },
  { status: 'done', label: 'Mark as done', icon: 'pass' },
];

/** Dismissed with "Got it" or by handing an idea over (the board's hint, which also says cards move between columns). */
const HINT_KEY = 'gs-missions-board-hint';
const COLLAPSED_KEY = 'gs-missions-collapsed';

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

function dotClass(b: BayDto): string {
  const s = b.agent?.status;
  if (!s) return 'idle';
  if (s.attention) return 'attention';
  if (s.kind === 'error') return 'error';
  if (s.kind === 'offline' || s.kind === 'booting') return s.kind;
  return s.busy ? 'busy' : 'idle';
}

/** Whether a bay's title just repeats the mission's (sessions are named after their first prompt). */
function sameTitle(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').replace(/[\s.…]+$/u, '').trim();
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  return short.length >= 16 && long.startsWith(short);
}

/** Re-render now and then so relative times stay fresh. */
function useTick(ms: number) {
  const [, setN] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setN((n) => n + 1), ms);
    return () => window.clearInterval(t);
  }, [ms]);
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

function goToBay(bay: BayId) {
  goTo(bay);
}

async function chooseFolder(m: MissionDto) {
  const dir = await pickFolder('Choose a folder for this mission', m.dir ?? useUi.getState().app?.defaultDir);
  if (dir) void act({ type: 'missionSetDir', id: m.id, dir });
}

function setStatus(m: MissionDto, status: MissionStatus) {
  if (m.status === status) return;
  follow = { id: m.id, status };
  void act({ type: 'missionStatus', id: m.id, status });
}

const cardsIn = (root: Element | null) => Array.from(root?.querySelectorAll<HTMLElement>('[data-msn-card][tabindex]') ?? []);

/** The card to focus once this one is gone: the next in its column (or list), else the one before. */
function neighbour(el: HTMLElement): HTMLElement | null {
  const cards = cardsIn(el.closest('.msn-col, .msn-stack'));
  const i = cards.indexOf(el);
  return cards[i + 1] ?? cards[i - 1] ?? null;
}

/**
 * Missions marked done while the page is open, the latest first. Done shows them at its top: the
 * list is in the order missions were made, which could leave one just finished out of its five.
 */
function useJustDone(missions: MissionDto[]): number[] {
  const [seen, setSeen] = useState(missions);
  const [ids, setIds] = useState<number[]>([]);
  if (missions !== seen) {
    const was = new Map(seen.map((m) => [m.id, m.status]));
    const now = missions.filter((m) => m.status === 'done' && was.has(m.id) && was.get(m.id) !== 'done').map((m) => m.id);
    setSeen(missions);
    if (now.length) setIds((d) => [...now, ...d.filter((id) => !now.includes(id))]);
  }
  return ids;
}

// ------------------------------------------------------------------ capture

/** The capture box's idea, kept while the page switches between the board and the list (each has a box of its own). */
interface Draft {
  text: string;
  dir: string | null;
  /** The box had the keyboard when it went. */
  focused: boolean;
}

function Capture({ draft, onAdded }: { draft: RefObject<Draft>; onAdded: (id: number) => void }) {
  const [text, setText] = useState(draft.current.text);
  const [dir, setDir] = useState(draft.current.dir);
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
    if (tick === seenCaptureTick) return;
    seenCaptureTick = tick;
    ref.current?.focus();
  }, [tick]);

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
    onAdded(id);
  };

  const pick = async () => {
    const d = await pickFolder('Choose a folder for new ideas', dir ?? useUi.getState().app?.defaultDir);
    if (d) setDir(d);
    ref.current?.focus();
  };

  const keys = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Escape') {
      e.currentTarget.blur();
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
        data-autofocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={keys}
      />
      <div className="msn-capture-foot">
        <span className={`msn-folder${dir ? ' on' : ''}`}>
          <button type="button" className="msn-folder-pick" data-tip={dir ?? 'Pick a folder for new ideas (optional)'} onClick={() => void pick()}>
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

function ActionButton({ icon, tip, onClick }: { icon: string; tip: string; onClick: () => void }) {
  return (
    <button type="button" className="icon-btn sm" aria-label={tip} data-tip={tip} onClick={onClick}>
      <Icon name={icon} />
    </button>
  );
}

function BayChip({ bay, mission }: { bay: BayDto; mission: string }) {
  const s = bay.agent?.status;
  const named = !s || !sameTitle(bay.title, mission);
  return (
    <button type="button" className="msn-chip msn-bay" data-tip={`Go to ${bay.title}`} onClick={() => goToBay(bay.id)}>
      <span className={`dot ${dotClass(bay)}`} />
      {named && <span className="msn-chip-label">{bay.title}</span>}
      {s && (s.busy ? <Shimmer className="msn-chip-status" text={s.label} /> : <span className={`msn-chip-status${s.attention ? ' attention' : ''}`}>{s.label}</span>)}
    </button>
  );
}

interface CardProps {
  m: MissionDto;
  /** The open agent bay working on it. */
  bay: BayDto | null;
  /** The focused agent, when the mission can be sent there. */
  sendTo: BayDto | null;
  fresh: boolean;
  onDelegated: () => void;
}

function MissionCard({ m, bay, sendTo, fresh, onDelegated }: CardProps) {
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useMenuOwner<true>();
  const dragging = useDrag((s) => s.mission?.id === m.id);
  const ref = useRef<HTMLDivElement>(null);

  if (editing) {
    return (
      <MissionEditor
        m={m}
        onClose={() => {
          setEditing(false);
          requestAnimationFrame(() => ref.current?.focus({ preventScroll: true }));
        }}
      />
    );
  }

  const launch = () => void act({ type: 'missionLaunch', id: m.id });
  const remove = () => void act({ type: 'missionRemove', id: m.id });
  const clearDir = () => void act({ type: 'missionSetDir', id: m.id, dir: null });

  const openMenu = (at: Element | { clientX: number; clientY: number }, items: MenuItem[], alignRight = false) => {
    setMenu(true);
    showMenu(at, items, { alignRight });
  };

  const items = (): MenuItem[] => {
    const list: MenuItem[] = [];
    if (bay) list.push({ label: 'Go to agent', icon: 'arrow-right', onSelect: () => goToBay(bay.id) });
    else if (m.sessionId) {
      const id = m.sessionId;
      list.push({ label: 'Open session', icon: 'history', onSelect: () => void openSession(id) });
    }
    list.push({ label: 'Launch in new session', icon: 'play', onSelect: launch });
    if (m.dir) list.push({ label: 'Launch in a separate copy', icon: 'git-branch', tip: 'Start from the last commit in a new Git worktree', onSelect: () => void act({ type: 'missionLaunch', id: m.id, worktree: true }) });
    if (sendTo) list.push({ label: `Send to ${sendTo.title}`, icon: 'send', onSelect: () => void act({ type: 'missionDelegate', id: m.id, bay: sendTo.id }) });
    list.push({ sep: true });
    if (m.dir) {
      list.push({ label: 'Change folder…', icon: 'folder', onSelect: () => void chooseFolder(m) });
      list.push({ label: 'Clear folder', icon: 'close', onSelect: clearDir });
    } else {
      list.push({ label: 'Set folder…', icon: 'folder', onSelect: () => void chooseFolder(m) });
    }
    list.push({ sep: true });
    for (const k of MARKS) list.push({ label: k.label, icon: k.icon, checked: m.status === k.status, onSelect: () => setStatus(m, k.status) });
    list.push({ sep: true });
    list.push({ label: 'Edit', icon: 'edit', hint: 'Enter', onSelect: () => setEditing(true) });
    list.push({ label: 'Delete', icon: 'trash', hint: 'Del', danger: true, onSelect: remove });
    return list;
  };

  const folderMenu = (el: Element, dir: string) =>
    openMenu(el, [
      { label: 'Reveal in File Explorer', icon: 'folder-opened', onSelect: () => void act({ type: 'revealPath', path: dir }) },
      { label: 'Change folder…', icon: 'folder', onSelect: () => void chooseFolder(m) },
      { label: 'Clear folder', icon: 'close', onSelect: clearDir },
    ]);

  let primary: ReactNode;
  if (m.status === 'review') primary = <ActionButton icon="check" tip="Mark done" onClick={() => setStatus(m, 'done')} />;
  else if (m.status === 'done') primary = <ActionButton icon="issue-reopened" tip="Reopen as an idea" onClick={() => setStatus(m, 'idea')} />;
  else if (bay) primary = <ActionButton icon="arrow-right" tip="Go to agent" onClick={() => goToBay(bay.id)} />;
  else if (m.status === 'active' && m.sessionId) {
    const id = m.sessionId;
    primary = <ActionButton icon="history" tip="Open session" onClick={() => void openSession(id)} />;
  } else primary = <ActionButton icon="play" tip="Launch in a new session" onClick={launch} />;

  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest('button, a, input, textarea')) return;
    startMissionDrag(e, m, (to) => {
      if ('status' in to) return setStatus(m, to.status);
      onDelegated();
      void act({ type: 'missionDelegate', id: m.id, bay: to.bay });
    });
  };

  const keys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault();
      setEditing(true);
    } else if (e.key === 'Delete') {
      e.preventDefault();
      const next = neighbour(e.currentTarget);
      remove();
      next?.focus();
    }
  };

  const working = !!bay?.agent?.status.busy;
  const cls = ['msn-card', m.status, working && 'working', fresh && 'fresh', dragging && 'dragging', menu && 'menu'].filter(Boolean).join(' ');

  return (
    <div
      ref={ref}
      className={cls}
      tabIndex={0}
      role="group"
      aria-label={m.title}
      data-msn-card={m.id}
      onPointerDown={down}
      onDoubleClick={(e) => {
        if (!(e.target as Element).closest('button')) setEditing(true);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e.clientX || e.clientY ? e : e.currentTarget, items());
      }}
      onKeyDown={keys}
    >
      <Icon name="gripper" className="msn-grip" />
      <div className="msn-title">
        {m.status === 'done' && <Icon name="pass-filled" className="msn-check" />}
        <span className="msn-title-text">{m.title}</span>
      </div>
      {m.notes && <div className="msn-notes">{m.notes}</div>}
      <div className="msn-meta">
        <div className="msn-tags">
          {bay ? (
            <BayChip bay={bay} mission={m.title} />
          ) : (
            m.sessionId && (
              <button type="button" className="msn-chip" data-tip="Open the session that worked on this" onClick={() => void openSession(m.sessionId!)}>
                <Icon name="history" />
                <span className="msn-chip-label">Session</span>
              </button>
            )
          )}
          {m.dir && (
            <button type="button" className="msn-chip" data-tip={m.dir} onClick={(e) => folderMenu(e.currentTarget, m.dir!)}>
              <Icon name="folder" />
              <span className="msn-chip-label">{baseName(m.dir)}</span>
            </button>
          )}
          {m.fromAgent && (
            <span className="badge msn-badge" data-tip="An agent suggested this">
              From agent
            </span>
          )}
        </div>
        <span className="msn-time">{ago(m.created)}</span>
        <div className="msn-actions">
          {primary}
          <button type="button" className="icon-btn sm" aria-label="More actions" data-tip="More" onClick={(e) => openMenu(e.currentTarget, items(), true)}>
            <Icon name="kebab-vertical" />
          </button>
        </div>
      </div>
    </div>
  );
}

function MissionEditor({ m, onClose }: { m: MissionDto; onClose: () => void }) {
  const [title, setTitle] = useState(m.title);
  const [notes, setNotes] = useState(m.notes);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  useAutosize(titleRef, title, 120);
  useAutosize(notesRef, notes, 260);

  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const save = () => {
    const t = title.replace(/\s+/g, ' ').trim();
    if (!t) return;
    const n = notes.trim();
    if (t !== m.title || n !== m.notes) void act({ type: 'missionEdit', id: m.id, title: t, notes: n });
    onClose();
  };

  return (
    <div
      className="msn-card editing"
      data-msn-card={m.id}
      onKeyDown={(e) => {
        if (e.isDefaultPrevented()) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          save();
        }
      }}
    >
      <textarea
        ref={titleRef}
        className="msn-edit-title"
        value={title}
        rows={1}
        placeholder="Title"
        aria-label="Title"
        onChange={(e) => setTitle(e.target.value.replace(/\r?\n/g, ' '))}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.ctrlKey || e.metaKey) return;
          e.preventDefault();
          // Shift+Enter moves on to the notes, as it does when capturing.
          if (e.shiftKey) notesRef.current?.focus();
          else save();
        }}
      />
      <textarea
        ref={notesRef}
        className="msn-edit-notes"
        value={notes}
        rows={2}
        placeholder="Notes, context, acceptance criteria…"
        aria-label="Notes"
        onChange={(e) => setNotes(e.target.value)}
      />
      <div className="msn-edit-foot">
        <span className="msn-edit-hint">Ctrl+Enter to save</span>
        <button type="button" className="btn ghost sm" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary sm" disabled={!title.trim()} onClick={save}>
          Save
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ page

/** A column of the board. A card dragged over it from another column shows it's where it would land. */
function Column({ status, count, children }: { status: MissionStatus; count: number; children: ReactNode }) {
  const id = useId();
  const drop = useDrag((s) => s.mission?.overCol === status);
  return (
    <section className={`msn-col${drop ? ' drop' : ''}`} data-msn-col={status} aria-labelledby={id}>
      <header className="msn-col-head">
        <span className={`msn-sec-dot ${status}`} />
        <h2 id={id}>{LABELS[status]}</h2>
        {count > 0 && <span className="msn-sec-count">{count}</span>}
      </header>
      <div className="msn-col-body">{children}</div>
    </section>
  );
}

/**
 * The Missions page: a board of four columns that cards move along by drag, or on a narrow page the
 * list by status. A card dragged onto a session in the sidebar goes to that session.
 */
export function MissionsPanel() {
  useTick(30_000);
  const narrow = usePageNarrow();
  const missions = useUi((s) => s.missions);
  const bays = useUi((s) => s.bays);
  const focusedId = useUi((s) => s.app?.focused ?? null);
  const reveal = useUi((s) => s.revealMission);
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const [hintSeen, setHintSeen] = useState(() => readPref(HINT_KEY) === '1');
  const [fresh, setFresh] = useState<number | null>(null);
  const [allDone, setAllDone] = useState(false);
  const justDone = useJustDone(missions);
  const draft = useRef<Draft>({ text: '', dir: null, focused: false });
  const rootRef = useRef<HTMLDivElement>(null);
  const scrolledTo = useRef<number | null>(null);

  const groups = useMemo(() => {
    const g: Record<MissionStatus, MissionDto[]> = { active: [], review: [], idea: [], done: [] };
    for (const m of missions) ((g[m.status] as MissionDto[] | undefined) ?? g.idea).push(m);
    if (justDone.length) {
      const rank = new Map(justDone.map((id, i) => [id, i]));
      g.done.sort((a, b) => (rank.get(a.id) ?? justDone.length) - (rank.get(b.id) ?? justDone.length));
    }
    return g;
  }, [missions, justDone]);
  const bayMap = useMemo(() => new Map(bays.map((b) => [b.id, b])), [bays]);
  const focusedAgent = bays.find((b) => b.id === focusedId && b.kind === 'agent' && !b.agent?.status.busy) ?? null;

  useEffect(() => writePref(COLLAPSED_KEY, JSON.stringify([...collapsed])), [collapsed]);

  useEffect(() => {
    if (reveal == null) return;
    const m = missions.find((m) => m.id === reveal);
    if (!m) {
      useUi.setState({ revealMission: null });
      return toast('info', 'That mission is no longer on the board.');
    }
    if (narrow && collapsed.has(m.status)) {
      const next = new Set(collapsed);
      next.delete(m.status);
      setCollapsed(next);
      return;
    }
    if (!narrow && m.status === 'done' && !allDone) {
      setAllDone(true);
      return;
    }
    const frame = requestAnimationFrame(() => {
      rootRef.current?.querySelector<HTMLElement>(`[data-msn-card="${reveal}"]`)?.focus();
      setFresh(reveal);
      useUi.setState({ revealMission: null });
    });
    return () => cancelAnimationFrame(frame);
  }, [reveal, missions, narrow, collapsed, allDone]);

  useEffect(() => {
    if (fresh == null) return;
    const t = window.setTimeout(() => setFresh(null), 1600);
    return () => window.clearTimeout(t);
  }, [fresh]);

  // Bring a just-captured idea into view once it arrives from the core.
  useEffect(() => {
    if (fresh == null || scrolledTo.current === fresh) return;
    const el = rootRef.current?.querySelector(`[data-msn-card="${fresh}"]`);
    if (!el) return;
    scrolledTo.current = fresh;
    el.scrollIntoView({ block: 'nearest' });
  }, [fresh, missions]);

  // A card that moved column once the core says so: the keyboard follows it, unless it went elsewhere meanwhile.
  useLayoutEffect(() => {
    const f = follow;
    if (!f) return;
    const m = missions.find((x) => x.id === f.id);
    if (m && m.status !== f.status) return;
    follow = null;
    const el = m ? rootRef.current?.querySelector<HTMLElement>(`[data-msn-card="${m.id}"][tabindex]`) : null;
    const now = document.activeElement;
    if (el && (!now || now === document.body)) el.focus();
  }, [missions]);

  const added = (id: number) => {
    setFresh(id);
    setCollapsed((c) => {
      if (!c.has('idea')) return c;
      const n = new Set(c);
      n.delete('idea');
      return n;
    });
  };

  const toggle = (status: MissionStatus) =>
    setCollapsed((c) => {
      const n = new Set(c);
      if (n.has(status)) n.delete(status);
      else n.add(status);
      return n;
    });

  const seeHint = () => {
    setHintSeen(true);
    writePref(HINT_KEY, '1');
  };

  // Up and down go through a column's cards (or the list's); left and right, to the next column that has any.
  const navigate = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    if (!el.matches('[data-msn-card][tabindex]')) return;
    let next: HTMLElement | undefined;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const cards = cardsIn(el.closest('.msn-col, .msn-stack'));
      next = cards[cards.indexOf(el) + (e.key === 'ArrowDown' ? 1 : -1)];
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const from = el.closest('.msn-col');
      if (!from) return;
      const cols = Array.from(e.currentTarget.querySelectorAll('.msn-col'));
      const at = cardsIn(from).indexOf(el);
      const step = e.key === 'ArrowRight' ? 1 : -1;
      for (let i = cols.indexOf(from) + step; !next && i >= 0 && i < cols.length; i += step) {
        const cards = cardsIn(cols[i]);
        next = cards[Math.min(at, cards.length - 1)];
      }
    }
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };

  const card = (m: MissionDto) => {
    const linked = m.bay != null ? bayMap.get(m.bay) : undefined;
    return <MissionCard key={m.id} m={m} bay={linked?.kind === 'agent' ? linked : null} sendTo={focusedAgent && focusedAgent.id !== m.bay ? focusedAgent : null} fresh={fresh === m.id} onDelegated={seeHint} />;
  };

  const open = missions.length - groups.done.length;
  const review = groups.review.length;
  const head = <PageHead title="Missions" sub={open > 0 ? `${open} open${review > 0 ? ` · ${review} ready for review` : ''}` : undefined} />;
  const hint = groups.idea.length > 0 && !hintSeen && (
    <p className="pg-note msn-note">
      <Icon name="info" />
      <span>{narrow ? 'Drag an idea onto a session in the sidebar to hand it over.' : 'Drag an idea onto a session in the sidebar to hand it over, or between columns to move it along.'}</span>
      <button type="button" className="link-btn" onClick={seeHint}>
        Got it
      </button>
    </p>
  );
  const capture = <Capture draft={draft} onAdded={added} />;
  const notice =
    missions.length === 0 ? (
      <div className="empty msn-empty">
        <span className="msn-empty-icon">
          <Icon name="rocket" />
        </span>
        <h4>Your idea board is empty</h4>
        <p>Capture ideas as they come. Launch one in a new session, or drag it onto a session in the sidebar to hand it over.</p>
      </div>
    ) : (
      open === 0 && (
        <div className="msn-clear">
          <Icon name="pass" />
          <span>All caught up. Capture the next idea above.</span>
        </div>
      )
    );

  if (narrow) {
    const rows: ReactNode[] = [];
    for (const status of SECTIONS) {
      const list = groups[status];
      if (!list.length) continue;
      const shut = collapsed.has(status);
      rows.push(
        <button key={`sec-${status}`} type="button" className="panel-section msn-sec" aria-expanded={!shut} onClick={() => toggle(status)}>
          <Icon name="chevron-right" className={`msn-sec-chev${shut ? '' : ' open'}`} />
          <span className={`msn-sec-dot ${status}`} />
          <span className="section-label">{LABELS[status]}</span>
          <span className="msn-sec-count">{list.length}</span>
        </button>,
      );
      if (!shut) rows.push(...list.map(card));
    }
    return (
      <div ref={rootRef} className="pg pg-missions">
        {head}
        <div className="pg-body">
          <div className="msn-stack" onKeyDown={navigate}>
            {capture}
            {hint}
            {notice}
            {rows}
          </div>
        </div>
      </div>
    );
  }

  const done = allDone ? groups.done : groups.done.slice(0, DONE_SHOWN);
  return (
    <div ref={rootRef} className="pg pg-missions">
      {head}
      {hint}
      <div className="msn-board" onKeyDown={navigate}>
        {COLUMNS.map((status) => (
          <Column key={status} status={status} count={groups[status].length}>
            {status === 'idea' && capture}
            {status === 'idea' && notice}
            {(status === 'done' ? done : groups[status]).map(card)}
            {status === 'done' && groups.done.length > DONE_SHOWN && (
              <button type="button" className="msn-col-more" aria-expanded={allDone} onClick={() => setAllDone((v) => !v)}>
                {allDone ? 'Show fewer' : `Show all ${groups.done.length}`}
              </button>
            )}
          </Column>
        ))}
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
