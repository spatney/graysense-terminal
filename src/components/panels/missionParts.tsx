import { act, closePage, goTo, openSession, pickFolder } from '../../lib/api';
import { baseName } from '../../lib/format';
import { likelyFirst, STATUS_NAMES, STATUSES } from '../../lib/missions';
import { saveMissions } from '../../lib/missionText';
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

/** An agent is put on a mission: writing in it is over (the detail is its id). */
export const STARTING = 'gs-mission-starting';

/** Do what puts an agent on a mission, once the core has all that was written about it. */
function begin(m: MissionDto, start: () => void) {
  window.dispatchEvent(new CustomEvent(STARTING, { detail: m.id }));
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
export function missionItems(m: MissionDto, at: Place, on: { read?: () => void; edit: () => void; move: (status: MissionStatus) => void; remove: () => void }): MenuItem[] {
  const { bays, missions } = useUi.getState();
  const bay = agentOf(m, bays);
  const session = m.sessionId;
  const top = m.status === 'done' || fromOlder(m) ? undefined : missions.find((x) => x.status === m.status);
  return [
    ...(on.read ? [{ label: 'Read', icon: 'book', hint: 'Enter', onSelect: on.read }] : []),
    ...(bay ? [{ label: 'Go to agent', icon: 'arrow-right', onSelect: () => goTo(bay.id) }] : session ? [{ label: 'Open session', icon: 'history', onSelect: () => void openSession(session) }] : []),
    { label: 'Launch in a new session', icon: 'play', onSelect: () => launch(m, at) },
    ...launchItems(m, at),
    { sep: true },
    { label: 'Folder', icon: 'folder', submenu: folderItems(m) },
    { label: 'Status', icon: ICONS[m.status], submenu: statusItems(m, on.move) },
    ...(top && top.id !== m.id ? [{ label: 'Move to top', icon: 'arrow-up', onSelect: () => void act({ type: 'missionMove', id: m.id, before: top.id }) }] : []),
    { sep: true },
    { label: 'Edit', icon: 'edit', hint: 'F2', onSelect: on.edit },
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
