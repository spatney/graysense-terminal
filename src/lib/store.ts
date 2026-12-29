import { create } from 'zustand';
import type {
  AgentDto,
  AppDto, AtStake,
  BayDto,
  BayId,
  ItemDto,
  LogLineDto,
  McpDto,
  MemoryStateDto,
  MissionDto,
  OrganizerDto,
  PluginsDto,
  SessionsDto,
  Settings,
  StatsDto,
  SubagentDto,
  SyncDto,
  ToastDto,
  TranscriptPatch,
  UiUpdate,
  UpdateStatus,
} from './types';

export type Overlay =
  | { kind: 'search'; query?: string }
  | { kind: 'palette'; mode?: 'commands' | 'folders-agent' | 'folders-shell' | 'sessions' | 'tabs' }
  | { kind: 'shortcuts' }
  | { kind: 'setup' }
  | { kind: 'remote'; bay?: BayId }
  | { kind: 'agents' }
  /** A version's notes (this one's when left out). */
  | { kind: 'whatsNew'; version?: string }
  /** Keep a message as a prompt (or, with id, change one). */
  | { kind: 'savePrompt'; id?: number; name?: string; text: string }
  /** What a session's model calls used, by model. */
  | { kind: 'usage'; bay: BayId }
  /** Saved workspaces (`save`: to save what's open as one). */
  | { kind: 'workspaces'; save?: boolean }
  /** Send a message to several models at once, from a session. */
  | { kind: 'compare'; bay: BayId; text: string }
  | { kind: 'note'; text?: string; files?: string[]; session?: string | null; title?: string | null }
  | { kind: 'image'; path: string }
  | { kind: 'file'; bay: BayId; path: string; line?: number | null }
  /** Merge a session's worktree, open a pull request from it, or delete it. */
  | { kind: 'worktree'; bay: BayId }
  | { kind: 'worktreeSetup'; bay: BayId }
  /** `other`: a third choice, between Cancel and `confirm`. */
  | { kind: 'confirm'; title: string; body: string; confirm: string; danger?: boolean; onConfirm: () => void; other?: { label: string; danger?: boolean; run: () => void } };

export interface LocalToast extends ToastDto {
  born: number;
}

export type ShareScope = { kind: 'single'; bay: BayId } | { kind: 'workspace'; terminal: BayId | null } | { kind: 'app' };

export interface Sharing {
  scope: ShareScope;
  devices: number | null;
  reconnecting: boolean;
  paused: boolean;
  stop: () => void;
}

export interface ReviewDraft {
  bay: BayId;
  requestId: string;
  text: string;
  restore: boolean;
}

export interface DockState {
  open: boolean;
  /** `canvas:<instanceId>`, `app:<view>`, `files`, `changes`, `agents` or `agent:<id>` (a subagent). */
  tab: string;
  width: number;
}

/** What a subagent said and did. */
export interface Thread {
  items: ItemDto[];
  /** All of it is here (a long one comes in pieces). */
  ready: boolean;
}

export const threadKey = (bay: BayId, agent: string) => `${bay}:${agent}`;

export interface Sending {
  text: string;
  files: string[];
}

interface UiState {
  ready: boolean;
  seq: number;
  app: AppDto | null;
  settings: Settings | null;
  bays: BayDto[];
  transcripts: Record<BayId, ItemDto[]>;
  /** Where each transcript the store holds starts: items before it are still in the core (holes here). */
  transcriptFrom: Record<BayId, number>;
  /** The subagents each session started, oldest first. */
  subagents: Record<BayId, SubagentDto[]>;
  /** What the ones being looked at said and did, by `threadKey`. */
  threads: Record<string, Thread>;
  missions: MissionDto[];
  /** Null until the core says (one before 0.22 never does). */
  organizer: OrganizerDto | null;
  sessions: SessionsDto;
  memory: MemoryStateDto;
  /** GitHub sync; null until the core says. */
  sync: SyncDto | null;
  mcp: McpDto | null;
  plugins: PluginsDto | null;
  update: UpdateStatus | null;
  stats: StatsDto | null;
  cpuHistory: number[];
  activity: LogLineDto[];
  toasts: LocalToast[];

  overlay: Overlay | null;
  /** The window is being closed, and this would stop: asked about above everything else. */
  closing: AtStake | null;
  sharing: Sharing | null;
  reviewDraft: ReviewDraft | null;
  /** Unsent text per bay (kept when switching bays). */
  drafts: Record<BayId, string>;
  /** Local previews only. The core owns all transcript indices, including queued messages. */
  sending: Record<BayId, Sending>;
  /** Session ids only, newest first; the draft itself stays in local storage until reopened. */
  savedDraftSessions: string[];
  dock: Record<BayId, DockState>;
  /** How wide a side panel opens that hasn't been open before (px). */
  dockWidth: number;
  /** Memory to scroll to and highlight in the Memory panel. */
  revealMemory: number | null;
  /** Open the revealed memory for editing too. */
  revealEdit: boolean;
  /** Ask the missions panel to focus its capture box. */
  captureTick: number;
  /** Open the mission board at a particular card. */
  revealMission: number | null;
  /** Focus a bay's composer (bumped to re-trigger). */
  focusTick: Record<BayId, number>;
  /** A waiting prompt to scroll to and give the keyboard (Ctrl+Shift+A, the sidebar). */
  promptTick: { bay: BayId; index: number; n: number } | null;
  /** Each session's terminal drawer (Ctrl+J): shown or not. */
  drawer: Record<BayId, boolean>;
  /** How tall the terminal drawers are (px). */
  drawerHeight: number;
  /** A terminal to give the keyboard once it's on screen (bumped to re-trigger). */
  termFocus: { bay: BayId; n: number } | null;
  /** A narrow window's sidebar, opened over the sessions for a moment. */
  sidebarPeek: boolean;
  /** The Settings page's category. */
  settingsCat: SettingsCat;
  /** Bumped by each link into Settings (`showSettings`): the page shows its category, not a search. */
  settingsLink: number;
  /** The Memory page's tab (remembered between runs). */
  memoryTab: MemoryTab;
}

/** Settings' categories, in the order its list shows them. */
export const SETTINGS_CATS = ['appearance', 'agents', 'terminal', 'memory', 'sync', 'updates', 'advanced'] as const;
export type SettingsCat = (typeof SETTINGS_CATS)[number];
export type MemoryTab = 'notes' | 'learned' | 'review';

const MEMORY_TAB_KEY = 'gs-memory-tab';

function savedMemoryTab(): MemoryTab {
  const t = typeof localStorage === 'undefined' ? null : localStorage.getItem(MEMORY_TAB_KEY);
  return t === 'learned' || t === 'review' ? t : 'notes';
}

/** Switch the Memory page's tab, and remember it. */
export function setMemoryTab(tab: MemoryTab) {
  useUi.setState({ memoryTab: tab });
  try {
    localStorage.setItem(MEMORY_TAB_KEY, tab);
  } catch {
    /* storage unavailable: the tab just isn't remembered */
  }
}

const empty = {
  sessions: { loaded: false, items: [] } as SessionsDto,
  memory: { memories: [], lastRun: null, learning: 0, tidying: false, lastTidy: null } as MemoryStateDto,
};

/** The drawers' height can't go below this (px). */
export const DRAWER_MIN = 120;
export const DRAWER_HEIGHT = 260;
export const DOCK_WIDTH = 420;

/** The drawers' height as the user left it. */
function savedDrawerHeight(): number {
  const h = Number(typeof localStorage === 'undefined' ? NaN : localStorage.getItem('gs-drawer-h'));
  return Number.isFinite(h) && h >= DRAWER_MIN ? h : DRAWER_HEIGHT;
}

export const useUi = create<UiState>(() => ({
  ready: false,
  seq: -1,
  app: null,
  settings: null,
  bays: [],
  transcripts: {},
  transcriptFrom: {},
  subagents: {},
  threads: {},
  missions: [],
  organizer: null,
  sessions: empty.sessions,
  memory: empty.memory,
  sync: null,
  mcp: null,
  plugins: null,
  update: null,
  stats: null,
  cpuHistory: [],
  activity: [],
  toasts: [],
  overlay: null,
  closing: null,
  sharing: null,
  reviewDraft: null,
  drafts: {},
  sending: {},
  savedDraftSessions: [],
  dock: {},
  dockWidth: DOCK_WIDTH,
  revealMemory: null,
  revealEdit: false,
  captureTick: 0,
  revealMission: null,
  focusTick: {},
  promptTick: null,
  drawer: {},
  drawerHeight: savedDrawerHeight(),
  termFocus: null,
  sidebarPeek: false,
  settingsCat: 'appearance',
  settingsLink: 0,
  memoryTab: savedMemoryTab(),
}));

/** App fields shown ahead of the core (the latest change asked for), and the core's own latest app. */
let held: { patch: Partial<AppDto>; n: number } | null = null;
let heldN = 0;
let coreApp: AppDto | null = null;

/** Show `patch` in the app now; returns the request's number for `releaseApp`. */
export function holdApp(patch: Partial<AppDto>): number {
  held = { patch, n: ++heldN };
  useUi.setState((s) => (s.app ? { app: { ...s.app, ...patch } } : {}));
  return heldN;
}

/** The core answered request `n` (when it's still the latest); if it `failed`, show the core's app again. */
export function releaseApp(n: number, failed: boolean) {
  if (held?.n !== n) return;
  held = null;
  if (failed && coreApp) useUi.setState({ app: coreApp });
}

/** A transcript after `p`, the store holding it from `from` on. */
function patched(items: ItemDto[] | undefined, p: TranscriptPatch, from: number): ItemDto[] {
  const arr = (items ?? []).slice(0, p.len);
  if (arr.length < p.len) arr.length = p.len;
  // The window moved on: what's before it goes (it's still in the core).
  for (let i = from; i < Math.min(p.from ?? 0, arr.length); i++) delete arr[i];
  for (const [i, item] of p.items) arr[i] = item;
  for (const a of p.appends ?? []) if (arr[a.i]) arr[a.i] = appended(arr[a.i], a.field, a.text);
  return arr;
}

/** Fold in what's new about sessions' subagents, and of the ones being looked at, what they say and do. */
function foldSubagents(s: UiState, u: UiUpdate, next: Partial<UiState>) {
  const closed = u.bays ? (bay: BayId) => !u.bays!.some((b) => b.id === bay) : () => false;
  if (u.full || u.subagents?.length || (u.bays && Object.keys(s.subagents).some((k) => closed(Number(k))))) {
    const all: Record<BayId, SubagentDto[]> = u.full ? {} : { ...s.subagents };
    for (const p of u.subagents ?? []) {
      const now = p.all ? [] : [...(all[p.bay] ?? [])];
      for (const x of p.list) {
        const i = now.findIndex((y) => y.id === x.id);
        if (i < 0) now.push(x);
        else now[i] = x;
      }
      all[p.bay] = now;
    }
    for (const k of Object.keys(all)) if (closed(Number(k))) delete all[Number(k)];
    next.subagents = all;
  }
  const said = u.transcripts?.filter((p) => p.agent) ?? [];
  const list = next.subagents ?? s.subagents;
  const lost = Object.keys(s.threads).filter((k) => {
    const [bay, agent] = [Number(k.slice(0, k.indexOf(':'))), k.slice(k.indexOf(':') + 1)];
    return u.full || (next.subagents && !list[bay]?.some((x) => x.id === agent));
  });
  if (!said.length && !lost.length) return;
  const threads = { ...s.threads };
  for (const k of lost) delete threads[k];
  for (const p of said) {
    const key = threadKey(p.bay, p.agent!);
    if (p.gone) delete threads[key];
    else threads[key] = { items: patched(threads[key]?.items, p, 0), ready: !p.more };
  }
  next.threads = threads;
}

/** Fold one update from the core into the store. */
export function applyUpdate(u: UiUpdate) {
  useUi.setState((s) => {
    const next: Partial<UiState> = { seq: u.seq, ready: true };
    if (u.app) {
      coreApp = u.app;
      // A change shown before the core confirms it isn't taken back by an update made before it.
      next.app = held ? { ...u.app, ...held.patch } : u.app;
    }
    if (u.settings) next.settings = u.settings;
    if (u.bays) next.bays = u.bays;
    else if (u.bayChanges?.length) {
      // The others, and what didn't change of these, stay the same objects: what shows them needn't render again.
      const changed = new Map(u.bayChanges.map((b) => [b.id, b]));
      next.bays = s.bays.map((b) => {
        const patch = changed.get(b.id);
        if (!patch) return b;
        const agent = patch.agent && b.agent ? { ...b.agent, ...patch.agent } : b.agent;
        return { ...b, ...patch, agent } as BayDto;
      });
    }
    if (u.missions) {
      // As with bays: one that's being written comes several times a second, with all the others.
      const were = new Map(s.missions.map((m) => [m.id, m]));
      next.missions = u.missions.map((m) => {
        const was = were.get(m.id);
        return was && JSON.stringify(was) === JSON.stringify(m) ? was : m;
      });
    }
    if (u.organizer) next.organizer = u.organizer;
    if (next.bays && s.reviewDraft && !next.bays.some((b) => b.id === s.reviewDraft?.bay && b.agent?.rewind?.requestId === s.reviewDraft.requestId)) {
      next.reviewDraft = null;
    }
    if (u.sessions) next.sessions = u.sessions;
    if (u.memory) next.memory = u.memory;
    if (u.sync) next.sync = u.sync;
    if (u.mcp) next.mcp = u.mcp;
    if (u.plugins) next.plugins = u.plugins;
    if (u.update) next.update = u.update;
    if (u.stats) {
      next.stats = u.stats;
      next.cpuHistory = [...s.cpuHistory, u.stats.cpu].slice(-40);
    }
    const chats = u.transcripts?.filter((p) => !p.agent) ?? [];
    if (chats.length || u.full || (u.bays && Object.keys(s.transcripts).some((k) => !u.bays!.some((b) => b.id === Number(k))))) {
      const t: Record<BayId, ItemDto[]> = u.full ? {} : { ...s.transcripts };
      const from: Record<BayId, number> = u.full ? {} : { ...s.transcriptFrom };
      for (const p of chats) {
        t[p.bay] = patched(t[p.bay], p, from[p.bay] ?? 0);
        from[p.bay] = p.from ?? 0;
      }
      if (u.bays) {
        const open = new Set(u.bays.map((b) => b.id));
        for (const k of Object.keys(t)) {
          if (open.has(Number(k))) continue;
          delete t[Number(k)];
          delete from[Number(k)];
        }
      }
      next.transcripts = t;
      next.transcriptFrom = from;
    }
    foldSubagents(s, u, next);
    if (u.full) next.activity = (u.activity ?? []).slice().reverse();
    else if (u.activity?.length) next.activity = [...u.activity.slice().reverse(), ...s.activity].slice(0, 300);
    if (u.toasts?.length) {
      const now = Date.now();
      // While an incognito session is open they can be about it, also once it's closed.
      const hidden = (next.bays ?? s.bays).some((b) => b.agent?.incognito);
      next.toasts = withToasts(s.toasts, u.toasts.map((t) => ({ ...t, private: t.private || hidden || undefined, born: now })));
    }
    if (u.fills?.length) {
      const drafts = { ...s.drafts };
      const focusTick = { ...s.focusTick };
      for (const f of u.fills) {
        drafts[f.bay] = mergeDraft(f.text, drafts[f.bay]);
        focusTick[f.bay] = (focusTick[f.bay] ?? 0) + 1;
      }
      next.drafts = drafts;
      next.focusTick = focusTick;
    }
    return next;
  });
}

/** A message taken back goes in the message box, above anything being written there. */
function mergeDraft(text: string, draft: string | undefined): string {
  if (!draft?.trim() || draft.trim() === text.trim()) return text;
  return `${text}\n\n${draft}`;
}

/** Change an agent's fields in the store, ahead of the core. */
export function patchAgent(bay: BayId, patch: Partial<AgentDto>) {
  useUi.setState((s) => ({ bays: s.bays.map((b) => (b.id === bay && b.agent ? { ...b, agent: { ...b.agent, ...patch } } : b)) }));
}

/** `item` with `text` added to the end of its `field` (an answer or a command's output streaming in). */
function appended(item: ItemDto, field: string, text: string): ItemDto {
  const fields = item as unknown as Record<string, unknown>;
  return typeof fields[field] === 'string' ? ({ ...fields, [field]: fields[field] + text } as unknown as ItemDto) : item;
}

/** `toasts` with these added. One with the id of one that's there says something else by now, and takes its place. */
export function withToasts(toasts: LocalToast[], added: LocalToast[]): LocalToast[] {
  return [...toasts.filter((t) => !added.some((a) => a.id === t.id)), ...added].slice(-5);
}

let localToast = -1;

export function toast(level: ToastDto['level'], text: string, action: ToastDto['action'] = null) {
  useUi.setState((s) => ({ toasts: [...s.toasts, { id: localToast--, level, text, action, born: Date.now() }].slice(-5) }));
}

export function dismissToast(id: number) {
  useUi.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

export function openOverlay(overlay: Overlay | null) {
  useUi.setState({ overlay });
}

export function setDraft(bay: BayId, text: string) {
  useUi.setState((s) => ({ drafts: { ...s.drafts, [bay]: text } }));
}

/** Show a submission until its new user item or queue entry arrives, in either order with the action result. */
export function previewSend(bay: BayId, draft: string, files: string[]) {
  const before = useUi.getState();
  const text = draft.trim();
  const from = before.transcripts[bay]?.length ?? 0;
  const agent = before.bays.find((b) => b.id === bay)?.agent;
  const queued = agent?.queued.length ?? 0;
  const sent = agent?.sentHistory.length ?? 0;
  const preview = { text, files };
  useUi.setState({
    sending: { ...before.sending, [bay]: preview },
    drafts: before.drafts[bay] === draft ? { ...before.drafts, [bay]: '' } : before.drafts,
  });
  let timeout: number | undefined;
  const clear = () => {
    off();
    window.clearTimeout(timeout);
    useUi.setState((s) => {
      if (s.sending[bay] !== preview) return s;
      const sending = { ...s.sending };
      delete sending[bay];
      return { sending };
    });
  };
  const off = useUi.subscribe((s, prev) => {
    if (s.sending[bay] !== preview) return clear();
    if (s.bays === prev.bays && s.transcripts[bay] === prev.transcripts[bay]) return;
    const current = s.bays.find((b) => b.id === bay)?.agent;
    if (!current || current.sentHistory.slice(sent).includes(text) || current.queued.slice(queued).some((m) => m.text === text) ||
      s.transcripts[bay]?.slice(from).some((m) => m.type === 'user' && m.text === text)) clear();
  });
  return (ok: boolean) => {
    const s = useUi.getState();
    if (s.sending[bay] !== preview) return;
    if (!ok) {
      clear();
      setDraft(bay, mergeDraft(draft, s.drafts[bay]));
    } else if (!bay || !agent) clear();
    // A remote acknowledgement can outrun the next view. Never replay an acknowledged send.
    else timeout = window.setTimeout(clear, 10_000);
  };
}

/** Carry the message being written into the session that replaces this one. */
export function moveDraft(from: BayId, to: BayId) {
  useUi.setState((s) => {
    const text = s.drafts[from];
    if (from === to || !text?.trim()) return s;
    const drafts = { ...s.drafts, [to]: mergeDraft(text, s.drafts[to]) };
    delete drafts[from];
    return { drafts };
  });
}

export function focusComposer(bay: BayId) {
  useUi.setState((s) => ({ focusTick: { ...s.focusTick, [bay]: (s.focusTick[bay] ?? 0) + 1 } }));
}

/** Scroll to the prompt at `index` in `bay` and give it the keyboard. */
export function revealPrompt(bay: BayId, index: number) {
  useUi.setState((s) => ({ promptTick: { bay, index, n: (s.promptTick?.n ?? 0) + 1 } }));
}

/** Put `text` in a bay's message box, above anything being written there, and focus it. */
export function fillDraft(bay: BayId, text: string) {
  useUi.setState((s) => ({ drafts: { ...s.drafts, [bay]: mergeDraft(text, s.drafts[bay]) }, focusTick: { ...s.focusTick, [bay]: (s.focusTick[bay] ?? 0) + 1 } }));
}

export function dockOf(bay: BayId): DockState {
  const s = useUi.getState();
  return s.dock[bay] ?? { open: false, tab: 'files', width: s.dockWidth };
}

export function setDock(bay: BayId, patch: Partial<DockState>) {
  useUi.setState((s) => ({ dock: { ...s.dock, [bay]: { ...dockOf(bay), ...patch } } }));
}

/** Show what a session's subagent said and did, in the side panel. */
export function openSubagent(bay: BayId, agent: string) {
  setDock(bay, { open: true, tab: `agent:${agent}` });
}

/** Show or hide session `bay`'s terminal drawer. */
export function setDrawer(bay: BayId, open: boolean) {
  useUi.setState((s) => ({ drawer: { ...s.drawer, [bay]: open } }));
}

/** Give terminal `bay` the keyboard (once it's on screen). */
export function focusTerminal(bay: BayId) {
  useUi.setState((s) => ({ termFocus: { bay, n: (s.termFocus?.n ?? 0) + 1 } }));
}

export const bayById = (id: BayId | null | undefined) => useUi.getState().bays.find((b) => b.id === id) ?? null;
