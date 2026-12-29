import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { act, goTo, openSession } from '../../lib/api';
import { agoLong } from '../../lib/format';
import { STATUS_NAMES, toggleTask } from '../../lib/missions';
import { saveMissions, useMissions, writeMission } from '../../lib/missionText';
import { setDock, toast, useUi } from '../../lib/store';
import type { BayDto, MissionDto, MissionStatus, SameWork } from '../../lib/types';
import { Markdown } from '../Markdown';
import { PanelResize } from '../PanelResize';
import { Icon, showMenu, useAutosize } from '../ui';
import { combine, FolderChip, fromOlder, launch, launchItems, missionItems, setTag, statusItems, TagChips, tagItems, WorkChip } from './missionParts';

const MIN_WIDTH = 380;
/** What the board keeps beside it (missions.css says the same). */
const BOARD_KEEPS = 400;
const WIDTH_KEY = 'gs-mission-width';

/** Until you drag its edge: two fifths of the page, within what reads well. */
const usualWidth = () => Math.round(Math.max(460, Math.min(740, 0.4 * (document.querySelector('.page')?.clientWidth ?? 0))));

function savedWidth(): number {
  const n = Number(localStorage.getItem(WIDTH_KEY));
  return n >= MIN_WIDTH ? n : usualWidth();
}

const fullDate = (ts: number) => new Date(ts * 1000).toLocaleString();

/** Where a mission came from and when, and when it was done. */
function Origin({ m }: { m: MissionDto }) {
  const source = m.source;
  // The session's name now; one that's gone is only named.
  const title = useUi((s) => (source ? (s.bays.find((b) => b.agent?.sessionId === source.session)?.title ?? s.sessions.items.find((x) => x.id === source.session)?.title) : undefined));
  return (
    <span className="msn-origin">
      <span data-tip={fullDate(m.created)}>
        {m.fromAgent ? 'Suggested' : 'Added'} {agoLong(m.created)}
      </span>
      {source ? (
        <>
          {' in '}
          {title ? (
            <button type="button" className="link-btn" data-tip="Open the session it came from" onClick={() => void openSession(source.session)}>
              {title}
            </button>
          ) : (
            source.title
          )}
        </>
      ) : (
        m.fromAgent && ' by an agent'
      )}
      {m.finished != null && (
        <span data-tip={fullDate(m.finished)}> · Done {agoLong(m.finished)}</span>
      )}
    </span>
  );
}

/** A mission's tags, and a way to change them. */
function Tags({ m, onFind }: { m: MissionDto; onFind: (tag: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const writing = useRef(false);
  const tags = m.tags ?? [];
  const add = () => {
    if (text?.trim()) setTag(m, text, true);
    return !!text?.trim();
  };
  // The keyboard goes back to what opened the box, unless it was put elsewhere.
  useLayoutEffect(() => {
    if (writing.current && text === null && document.activeElement === document.body) button.current?.focus({ preventScroll: true });
    writing.current = text !== null;
  }, [text]);
  return (
    <span className="msn-tagline">
      <TagChips tags={tags} onFind={onFind} />
      {text === null ? (
        <button
          ref={button}
          type="button"
          className={`msn-chip unset${tags.length ? ' bare' : ''}`}
          aria-label="Tags"
          aria-haspopup="menu"
          data-tip={tags.length ? 'Change its tags' : 'What it’s about, to find it with others like it'}
          onClick={(e) => {
            const items = tagItems(m, () => setText(''));
            // None yet, anywhere: there's only writing one.
            if (items.length > 1) showMenu(e.currentTarget, items);
            else setText('');
          }}
        >
          <Icon name="tag" />
          {!tags.length && <span className="msn-chip-label">Add a tag</span>}
        </button>
      ) : (
        <input
          className="msn-tag-input"
          autoFocus
          value={text}
          maxLength={24}
          placeholder="New tag"
          aria-label="New tag"
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            add();
            setText(null);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') setText(null);
            else if (e.key === 'Enter' || e.key === ',') setText(add() ? '' : null);
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        />
      )}
    </span>
  );
}

/** Copilot thinks a mission is the same work as others: make one of them, or say that they aren't. */
function Alike({ m, same, onGo }: { m: MissionDto; same: SameWork; onGo: (id: number) => void }) {
  const missions = useMissions();
  const others = missions.filter((x) => x.id !== m.id && same.missions.includes(x.id));
  if (!others.length) return null;
  return (
    <aside className="msn-same" aria-label="The same work as another mission">
      <Icon name="combine" />
      <div>
        <h3>Looks like the same work as</h3>
        {others.map((x) => (
          <button key={x.id} type="button" className="link-btn" onClick={() => onGo(x.id)}>
            {x.title}
          </button>
        ))}
        <p>{same.why}</p>
        <p className="msn-same-as">
          Combined, it’s “{same.title}”, with {others.length > 1 ? 'all their notes' : 'the notes of both'}.
        </p>
        <div className="msn-same-do">
          <button type="button" className="btn sm primary" onClick={() => void combine(same.missions, same.title, same.id).then((id) => id != null && onGo(id))}>
            Combine
          </button>
          <button type="button" className="btn sm" onClick={() => void act({ type: 'missionsKeepApart', same: same.id })}>
            Keep {others.length > 1 ? 'them apart' : 'both'}
          </button>
        </div>
      </div>
    </aside>
  );
}

/** Write a mission where it's read. It's saved as it's written; Esc puts back what it said before. */
function Editor({ m, onDone }: { m: MissionDto; onDone: () => void }) {
  /** What it said when you began to write, by field: what Esc goes back to. */
  const [first, setFirst] = useState<Pick<MissionDto, 'title' | 'notes'>>(m);
  // Null until written in: it says what the mission does, which can change on another device meanwhile.
  const [title, setTitle] = useState<string | null>(null);
  const [notes, setNotes] = useState<string | null>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  useAutosize(titleRef, title ?? m.title, 160);

  const text = (title: string | null, notes: string | null, before = first) => ({
    ...(title !== null && { title: title.replace(/\s+/g, ' ').trim() || before.title }),
    ...(notes !== null && { notes: notes.trim() }),
  });
  const write = (nextTitle: string | null, nextNotes: string | null) => {
    const before = { title: title === null ? m.title : first.title, notes: notes === null ? m.notes : first.notes };
    setFirst(before);
    setTitle(nextTitle);
    setNotes(nextNotes);
    writeMission(m, text(nextTitle, nextNotes, before));
  };
  // `m` has what's written here. If it says something else, that was written on another device since:
  // it's what there is to go on with.
  const mine = text(title, notes);
  if (mine.title !== undefined && mine.title !== m.title) setTitle(null);
  if (mine.notes !== undefined && mine.notes !== m.notes) setNotes(null);

  useEffect(() => () => void saveMissions(), []);

  useEffect(() => {
    // A mission without notes is most likely opened to write them.
    const el = m.notes ? titleRef.current : notesRef.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cancel = () => {
    const now = text(title, notes);
    const was = text(title === null ? null : first.title, notes === null ? null : first.notes);
    if (now.title !== was.title || now.notes !== was.notes) {
      writeMission(m, was);
      toast('info', 'Your changes weren’t kept', ['Keep them', () => writeMission(m, now)]);
    }
    onDone();
  };

  return (
    <form
      className="msn-edit"
      aria-label="Edit mission"
      onSubmit={(e) => {
        e.preventDefault();
        onDone();
      }}
      onBlur={() => void saveMissions()}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Escape') cancel();
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) onDone();
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <textarea
        ref={titleRef}
        className="msn-edit-title"
        value={title ?? m.title}
        rows={1}
        placeholder="Title"
        aria-label="Title"
        onChange={(e) => write(e.target.value.replace(/\r?\n/g, ' '), notes)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          notesRef.current?.focus();
        }}
      />
      <textarea ref={notesRef} className="msn-edit-notes" value={notes ?? m.notes} placeholder="Context, links, what done looks like…" aria-label="Notes" spellCheck onChange={(e) => write(title, e.target.value)} />
      <footer className="msn-read-foot">
        <button type="submit" className="btn primary" data-keys="Ctrl+Enter" data-tip="Save">
          Save
        </button>
        <button type="button" className="btn ghost" data-keys="Esc" data-tip="Leave it as it was" onClick={cancel}>
          Cancel
        </button>
        <span className="msn-edit-hint">Markdown works: **bold**, `code`, - [ ] checklists</span>
      </footer>
    </form>
  );
}

/** A mission's notes, with checklists to tick. */
function Notes({ m }: { m: MissionDto }) {
  const now = useRef(m);
  useLayoutEffect(() => {
    now.current = m;
  });
  const tick = useCallback((line: number) => {
    writeMission(now.current, ({ notes }) => ({ notes: toggleTask(notes, line) }));
    void saveMissions();
  }, []);
  return <Markdown text={m.notes} onTick={tick} />;
}

interface Props {
  m: MissionDto;
  bay: BayDto | null;
  /** Its place in its column, from 1 (0: it isn't among those shown), and how many are there. */
  at: number;
  of: number;
  before?: number;
  after?: number;
  /** In place of the list, not beside the board. */
  alone: boolean;
  editing: boolean;
  /** Set when it should take the keyboard. */
  takeKeys: RefObject<boolean>;
  onEdit: (on: boolean) => void;
  onGo: (id: number) => void;
  /** Read another one, wherever it is on the board. */
  onShow: (id: number) => void;
  /** Show the missions with a tag. */
  onFind: (tag: string) => void;
  onMove: (m: MissionDto, status: MissionStatus) => void;
  onRemove: (m: MissionDto) => void;
  onClose: () => void;
}

/** One mission to read: its notes as they're meant to look, where it stands and what can be done with it. */
export function MissionReader({ m, bay, at, of, before, after, alone, editing, takeKeys, onEdit, onGo, onShow, onFind, onMove, onRemove, onClose }: Props) {
  const root = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(savedWidth);
  const agent = bay?.agent;
  const same = useUi((s) => s.organizer?.same.find((x) => x.missions.includes(m.id)));


  useLayoutEffect(() => {
    if (!takeKeys.current || editing) return;
    takeKeys.current = false;
    root.current?.focus({ preventScroll: true });
  });

  const edit = () => onEdit(true);
  const move = (status: MissionStatus) => onMove(m, status);
  const session = m.sessionId;
  const visit = bay ? { icon: 'arrow-right', label: 'Go to agent', run: () => goTo(bay.id) } : session ? { icon: 'history', label: 'Open session', run: () => void openSession(session) } : null;
  const start = { icon: 'play', label: 'Launch', run: (e: React.MouseEvent) => launch(m, e.currentTarget) };
  const main =
    m.status === 'review' ? { icon: 'check', label: 'Mark done', run: () => move('done') }
    : m.status === 'done' ? { icon: 'issue-reopened', label: 'Reopen', run: () => move('idea') }
    : ((m.status === 'active' && visit) || start);
  const ways = main === start && (m.dir != null || !fromOlder(m));
  const changes = m.status === 'review' && agent?.changedFiles.length;

  return (
    <article
      ref={root}
      className={`msn-read${alone ? ' alone' : ''}`}
      style={alone ? undefined : { width }}
      tabIndex={-1}
      aria-label={`Mission: ${m.title}`}
      onKeyDown={(e) => {
        if (editing || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
        const onButton = (e.target as Element).closest('button, a, input, [role="separator"]');
        if (e.key === 'F2' || (e.key === 'e' && !onButton)) edit();
        else if (e.key === 'Delete' && !onButton) onRemove(m);
        else return;
        e.preventDefault();
      }}
    >
      {!alone && (
        <PanelResize
          className="dock-resize"
          label="Resize the mission"
          edge="left"
          target=".msn-read"
          property="width"
          size={width}
          min={MIN_WIDTH}
          max={(el) => (el.parentElement?.clientWidth ?? 0) - BOARD_KEEPS}
          reset={usualWidth()}
          save={(w) => {
            setWidth(w);
            localStorage.setItem(WIDTH_KEY, String(w));
          }}
        />
      )}
      <header className="msn-read-head">
        {alone && (
          <button type="button" className="icon-btn" aria-label="All missions" data-tip="All missions" data-keys="Esc" onClick={onClose}>
            <Icon name="arrow-left" />
          </button>
        )}
        <button type="button" className="msn-status" aria-haspopup="menu" aria-label={`Status: ${STATUS_NAMES[m.status]}`} data-tip="Change its status" onClick={(e) => showMenu(e.currentTarget, statusItems(m, move))}>
          <span className={`msn-sec-dot ${m.status}`} />
          {STATUS_NAMES[m.status]}
          <Icon name="chevron-down" />
        </button>
        {at > 0 && of > 1 && (
          <span className="msn-place">
            {at} of {of}
          </span>
        )}
        <span className="grow" />
        <button type="button" className="icon-btn" aria-label="Previous mission" data-tip="Previous" data-keys="Alt+Up" disabled={before == null} onClick={() => before != null && onGo(before)}>
          <Icon name="chevron-up" />
        </button>
        <button type="button" className="icon-btn" aria-label="Next mission" data-tip="Next" data-keys="Alt+Down" disabled={after == null} onClick={() => after != null && onGo(after)}>
          <Icon name="chevron-down" />
        </button>
        <button type="button" className="icon-btn" aria-label="Edit" data-tip="Edit" data-keys="E" aria-pressed={editing} onClick={() => onEdit(!editing)}>
          <Icon name="edit" />
        </button>
        <button type="button" className="icon-btn" aria-label="More actions" data-tip="More" aria-haspopup="menu" onClick={(e) => showMenu(e.currentTarget, missionItems(m, e.currentTarget, { edit, move, remove: () => onRemove(m), show: onShow }), { alignRight: true })}>
          <Icon name="kebab-vertical" />
        </button>
        {!alone && (
          <button type="button" className="icon-btn" aria-label="Close" data-tip="Close" data-keys="Esc" onClick={onClose}>
            <Icon name="close" />
          </button>
        )}
      </header>
      {editing ? (
        <Editor key={m.id} m={m} onDone={() => onEdit(false)} />
      ) : (
        <>
          <div key={m.id} className="msn-read-body">
            <h2 className="selectable">{m.title}</h2>
            <div className="msn-facts">
              <FolderChip m={m} ask />
              <WorkChip m={m} bay={bay} />
              {m.tags && <Tags m={m} onFind={onFind} />}
              {m.private && (
                <span className="msn-chip" data-tip="It came out of an incognito session, so it stays on this PC: it isn’t synced or shared, and Copilot doesn’t read it to organize the board.">
                  <Icon name="eye-closed" />
                  <span className="msn-chip-label">Incognito</span>
                </span>
              )}
              <Origin m={m} />
            </div>
            {same && <Alike m={m} same={same} onGo={onShow} />}
            {m.notes ? (
              <Notes m={m} />
            ) : (
              <button type="button" className="msn-read-none" onClick={edit}>
                <Icon name="edit" /> Add notes: context, links, what done looks like
              </button>
            )}
          </div>
          <footer className="msn-read-foot">
            <button type="button" className={`btn primary${ways ? ' split' : ''}`} onClick={main.run}>
              <Icon name={main.icon} /> {main.label}
            </button>
            {ways && (
              <button type="button" className="btn primary split-more" aria-label="More ways to start" data-tip="More ways to start" aria-haspopup="menu" onClick={(e) => showMenu(e.currentTarget, launchItems(m, e.currentTarget), { above: true })}>
                <Icon name="chevron-down" />
              </button>
            )}
            {visit && main !== visit && (
              <button type="button" className="btn" onClick={visit.run}>
                <Icon name={visit.icon} /> {visit.label}
              </button>
            )}
            {bay && !!changes && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  setDock(bay.id, { open: true, tab: 'changes' });
                  goTo(bay.id);
                }}
              >
                View changes
              </button>
            )}
          </footer>
        </>
      )}
    </article>
  );
}
