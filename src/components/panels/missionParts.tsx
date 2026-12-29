import { act, closePage, goTo, newAgent, openSession, pickFolder } from '../../lib/api';
import { baseName, pathKey } from '../../lib/format';
import { likelyFirst, STATUS_NAMES, STATUSES, tagsOf } from '../../lib/missions';
import { changeMissions, saveMissions } from '../../lib/missionText';
import { fillDraft, useUi } from '../../lib/store';
import type { BayDto, BayId, MissionDto, MissionStatus } from '../../lib/types';
import { recentFolderItems } from '../folders';
import { Shimmer } from '../Shimmer';
import { copyText, Icon, type MenuItem, showMenu } from '../ui';

// What the missions page and the mission being read have in common: what can be done with one, and
// the chips that say where it is.

const ICONS: Record<MissionStatus, string> = { idea: 'lightbulb', active: 'play-circle', review: 'eye', done: 'pass' };

/** Where a menu opens: under an element, or at the pointer. */
export type Place = Element | { clientX: number; clientY: number };

/** From a PC on a version before 0.21, sharing its Graysense: it can't order missions or open drafts. */
export const fromOlder = (m: MissionDto) => m.finished === undefined;

/** The open agent working on a mission. */
export const agentOf = (m: MissionDto, bays: BayDto[]) => bays.find((b) => b.id === m.bay && b.kind === 'agent') ?? null;

/** Choose one of the recent folders (the ones the mission mentions first), or any other. */
function chooseItems(m: MissionDto, choose: (dir: string) => void): MenuItem[] {
  const { settings, app } = useUi.getState();
  return [
    ...recentFolderItems(likelyFirst(settings?.recent_dirs ?? [], m), app?.home, choose, m.dir),
    { label: 'Choose a folder…', icon: 'folder-opened', onSelect: () => void pickFolder('Choose a folder for this mission', m.dir ?? app?.defaultDir).then((dir) => dir && choose(dir)) },
  ];
}

export function folderItems(m: MissionDto): MenuItem[] {
  const set = (dir: string | null) => void act({ type: 'missionSetDir', id: m.id, dir });
  const dir = m.dir;
  return [
    ...chooseItems(m, set),
    ...(dir
      ? [
          { sep: true as const },
          { label: 'Reveal in File Explorer', icon: 'folder', onSelect: () => void act({ type: 'revealPath', path: dir }) },
          { label: 'Clear folder', icon: 'close', onSelect: () => set(null) },
        ]
      : []),
  ];
}

export const statusItems = (m: MissionDto, move: (status: MissionStatus) => void): MenuItem[] =>
  STATUSES.map((status) => ({ label: STATUS_NAMES[status], icon: ICONS[status], checked: m.status === status, onSelect: () => move(status) }));

/** Writing in a mission is over (the detail is its id): an agent is put on it, or it's combined with others. */
export const WRITTEN = 'gs-mission-written';
const endWriting = (id: number) => window.dispatchEvent(new CustomEvent(WRITTEN, { detail: id }));

/** The most tags a mission has. */
const MAX_TAGS = 6;

/** Put a tag on a mission, or take it off. One at a time: on a phone, the last one may not show yet. */
export const setTag = (m: MissionDto, tag: string, on: boolean) => void act({ type: 'missionTag', id: m.id, tag, on });

/** Tags to put on a mission or take off: its own, then those of the project's others, then the rest. */
export function tagItems(m: MissionDto, onNew?: () => void): MenuItem[] {
  const { missions } = useUi.getState();
  const has = m.tags ?? [];
  const used = [missions.filter((x) => x.dir === m.dir), missions].flatMap((list) => tagsOf(list).map((t) => t.tag));
  const tags = [...new Set([...has, ...used])].slice(0, 24).map((tag) => {
    const on = has.includes(tag);
    return { label: `#${tag}`, icon: 'blank', checked: on, disabled: !on && has.length >= MAX_TAGS, onSelect: () => setTag(m, tag, !on) };
  });
  if (!onNew) return tags;
  return [{ label: 'New tag…', icon: 'add', disabled: has.length >= MAX_TAGS, onSelect: onNew }, ...(tags.length ? [{ sep: true as const }, ...tags] : [])];
}

/** Nobody has started on it. */
const isIdea = (m: MissionDto) => m.status === 'idea' && m.bay == null;

/** Make one mission of several, with all that they said: the first one's notes, then those of the others. Returns its id. */
export function combine(ids: number[], title: string, same?: number) {
  ids.forEach(endWriting);
  const others = ids.slice(1);
  return changeMissions(
    ids,
    () => act<number>({ type: 'missionsCombine', ids, title, ...(same != null && { same }) }),
    () => !useUi.getState().missions.some((m) => others.includes(m.id)),
  );
}

/** The ideas a mission could be combined with, its project's first. `show`: the one they become. */
function combineItems(m: MissionDto, show: (id: number) => void): MenuItem[] {
  if (!m.tags || !isIdea(m)) return [];
  const near = (x: MissionDto) => (x.dir ? pathKey(x.dir) : '') === (m.dir ? pathKey(m.dir) : '');
  // What an incognito session came up with stays out of the ones that sync.
  const others = useUi.getState().missions.filter((x) => x.id !== m.id && isIdea(x) && !x.private === !m.private);
  const list = [...others.filter(near), ...others.filter((x) => !near(x))].slice(0, 15);
  return list.length ? [{ label: 'Combine with', icon: 'combine', tip: 'Makes one mission of the two, with the notes of both', submenu: list.map((x) => ({ label: x.title, icon: near(x) ? 'lightbulb' : 'folder', onSelect: () => void combine([m.id, x.id], m.title).then((id) => id != null && show(id)) })) }] : [];
}

const checkText = (dir: string) => `Check the open missions of this project on my Graysense mission board against the code. List them with graysense_missions (folder: ${dir}), then find out for each whether it is:

- done already
- no longer needed, or overtaken by how the code works now
- the same work as another one
- still worth doing

Don't change any code. Tell me what you found and what shows it, then put the board in order with one graysense_missions update: mark as done only what the code has already, combine what's the same work, and correct titles and notes that are out of date.`;

/** Open a session in a project to check which of its missions are still needed. What it's asked is still to send. */
export async function checkMissions(dir: string) {
  await saveMissions();
  const bay = await newAgent(dir);
  if (bay != null) fillDraft(bay, checkText(dir));
}

/** Do what puts an agent on a mission, once the core has all that was written about it. */
function begin(m: MissionDto, start: () => void) {
  endWriting(m.id);
  void saveMissions(m.id).then((saved) => saved && start());
}

export const sendTo = (m: MissionDto, bay: BayId) => begin(m, () => void act({ type: 'missionDelegate', id: m.id, bay }));

/**
 * Start on a mission where it belongs. What an agent suggested is about some project, so one that
 * doesn't say which asks first: anywhere else, the work would start without its files.
 */
function beginInFolder(m: MissionDto, at: Place, run: () => void) {
  const start = () => begin(m, run);
  if (m.dir || !m.fromAgent) return start();
  const choose = async (dir: string) => {
    if ((await act({ type: 'missionSetDir', id: m.id, dir })) !== undefined) start();
  };
  const items: MenuItem[] = [{ section: 'Where does it start?' }, ...chooseItems(m, (dir) => void choose(dir)), { sep: true }, { label: 'In a new folder', icon: 'new-folder', onSelect: start }];
  // From the foot of the mission being read, there's only room above.
  showMenu(at, items, { above: at instanceof Element && !!at.closest('.msn-read-foot') });
}

export const launch = (m: MissionDto, at: Place) => beginInFolder(m, at, () => void act({ type: 'missionLaunch', id: m.id }));

/** Open a session for a mission with its text in the message box, still to send. */
async function draft(id: number) {
  const to = await act<{ bay: BayId; text: string }>({ type: 'missionDraft', id });
  if (!to) return;
  closePage();
  fillDraft(to.bay, to.text);
}

/** The ways to start on a mission other than in a new session right away. */
export function launchItems(m: MissionDto, at: Place): MenuItem[] {
  const { bays, app } = useUi.getState();
  const free = bays.find((b) => b.id === app?.focused && b.kind === 'agent' && b.id !== m.bay && !b.agent?.status.busy);
  return [
    ...(fromOlder(m) ? [] : [{ label: 'Open as a draft', icon: 'comment-draft', tip: 'Puts it in a new session’s message box, to change it or pick a model before you send it', onSelect: () => beginInFolder(m, at, () => void draft(m.id)) }]),
    ...(m.dir ? [{ label: 'Launch in a separate copy', icon: 'git-branch', tip: 'Start from the last commit in a new Git worktree', onSelect: () => begin(m, () => void act({ type: 'missionLaunch', id: m.id, worktree: true })) }] : []),
    ...(free ? [{ label: `Send to ${free.title}`, icon: 'send', onSelect: () => sendTo(m, free.id) }] : []),
  ];
}

/** Everything that can be done with a mission. */
export function missionItems(m: MissionDto, at: Place, on: { read?: () => void; edit: () => void; move: (status: MissionStatus) => void; remove: () => void; show: (id: number) => void }): MenuItem[] {
  const { bays, missions } = useUi.getState();
  const bay = agentOf(m, bays);
  const session = m.sessionId;
  const tags = m.tags ? tagItems(m) : [];
  const top = m.status === 'done' || fromOlder(m) ? undefined : missions.find((x) => x.status === m.status);
  return [
    ...(on.read ? [{ label: 'Read', icon: 'book', hint: 'Enter', onSelect: on.read }] : []),
    ...(bay ? [{ label: 'Go to agent', icon: 'arrow-right', onSelect: () => goTo(bay.id) }] : session ? [{ label: 'Open session', icon: 'history', onSelect: () => void openSession(session) }] : []),
    { label: 'Launch in a new session', icon: 'play', onSelect: () => launch(m, at) },
    ...launchItems(m, at),
    { sep: true },
    { label: 'Folder', icon: 'folder', submenu: folderItems(m) },
    ...(tags.length ? [{ label: 'Tags', icon: 'tag', submenu: tags }] : []),
    { label: 'Status', icon: ICONS[m.status], submenu: statusItems(m, on.move) },
    ...(top && top.id !== m.id ? [{ label: 'Move to top', icon: 'arrow-up', onSelect: () => void act({ type: 'missionMove', id: m.id, before: top.id }) }] : []),
    { sep: true },
    { label: 'Edit', icon: 'edit', hint: 'F2', onSelect: on.edit },
    ...combineItems(m, on.show),
    { label: 'Copy', icon: 'copy', tip: 'Its title and notes, as Markdown', onSelect: () => void copyText(m.notes ? `# ${m.title}\n\n${m.notes}` : m.title, 'Mission copied') },
    { label: 'Delete', icon: 'trash', hint: 'Del', danger: true, onSelect: on.remove },
  ];
}

// ------------------------------------------------------------------ chips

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

/** Where a mission is being worked on: its open agent and what that's doing, or the session it was. */
export function WorkChip({ m, bay }: { m: MissionDto; bay: BayDto | null }) {
  const session = m.sessionId;
  if (!bay) {
    return session ? (
      <button type="button" className="msn-chip" data-tip="Open the session that worked on this" onClick={() => void openSession(session)}>
        <Icon name="history" />
        <span className="msn-chip-label">Session</span>
      </button>
    ) : null;
  }
  const s = bay.agent?.status;
  const named = !s || !sameTitle(bay.title, m.title);
  return (
    <button type="button" className="msn-chip msn-bay" data-tip={`Go to ${bay.title}`} onClick={() => goTo(bay.id)}>
      <span className={`dot ${dotClass(bay)}`} />
      {named && <span className="msn-chip-label">{bay.title}</span>}
      {s && (s.busy ? <Shimmer className="msn-chip-status" text={s.label} /> : <span className={`msn-chip-status${s.attention ? ' attention' : ''}`}>{s.label}</span>)}
    </button>
  );
}

/** What a mission is about. Each finds the others that have it (`words`: what's searched for). */
export function TagChips({ tags, words, onFind }: { tags: string[]; words?: string[]; onFind: (tag: string) => void }) {
  return tags.map((tag) => {
    const on = !!words?.includes(`#${tag}`);
    return (
      <button key={tag} type="button" className={`msn-tag${on ? ' on' : ''}`} aria-pressed={on} data-tip={on ? 'Show all of them again' : `Show what’s tagged ${tag}`} onClick={() => onFind(tag)}>
        #{tag}
      </button>
    );
  });
}

/** The folder a mission is for, and its menu. `ask`: say so when it has none. */
export function FolderChip({ m, ask = false }: { m: MissionDto; ask?: boolean }) {
  if (!m.dir && !ask) return null;
  return (
    <button
      type="button"
      className={`msn-chip${m.dir ? '' : ' unset'}`}
      aria-haspopup="menu"
      aria-label={m.dir ? `Folder: ${baseName(m.dir)}` : undefined}
      data-tip={m.dir ?? 'Where an agent starts on it. Without one, that’s a new folder.'}
      onClick={(e) => showMenu(e.currentTarget, folderItems(m))}
    >
      <Icon name="folder" />
      <span className="msn-chip-label">{m.dir ? baseName(m.dir) : 'Choose a folder'}</span>
    </button>
  );
}
