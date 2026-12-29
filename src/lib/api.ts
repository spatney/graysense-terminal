import { invoke, native, openUrl } from './platform';
import { applyUpdate, focusComposer, focusTerminal, holdApp, type MemoryTab, moveDraft, openOverlay, patchAgent, releaseApp, setDrawer, setMemoryTab, type SettingsCat, toast, useUi } from './store';
import { closePaneSplit, type CustomizeTab, isCustomizeTab, openBesideSplit, ownedShell, type PageId, pageOf } from './bays';
import { stopsText } from './closing';
import { inFolder, plural, shortPath } from './format';
import { chipName, type Lines, withLines } from './lines';
import { movingAsync } from './motion';
import { tellPainted } from './pace';
import { applied } from './perf';
import type { Action, AppDto, AtStake, BayDto, BayId, CopyDetails, DirEntry, LayoutId, ManagedCopy, ModeId, PanelId, SearchHit, SessionFile, Settings, UiUpdate, WorktreeReview, WorktreeSetup } from './types';

/** Run a core action. Errors are shown as a toast and resolve to `undefined`. */
export async function act<T = unknown>(action: Action): Promise<T | undefined> {
  try {
    return (await invoke('act', { action })) as T;
  } catch (e) {
    toast('error', String(e));
    return undefined;
  }
}

/** Run a core action, throwing its error (for callers that show it themselves). */
export function tryAct<T = unknown>(action: Action): Promise<T> {
  return invoke('act', { action }) as Promise<T>;
}

/** Subscribe to the core's updates, then load the whole state. */
export async function connect() {
  if (!native) throw new Error('Only the desktop connects directly to the core.');
  const early: UiUpdate[] = [];
  let synced = false;
  await native.listen<UiUpdate>('ui', (e) => {
    if (!synced) early.push(e.payload);
    else if (e.payload.seq > useUi.getState().seq) {
      const t = performance.now();
      try {
        applyUpdate(e.payload);
      } finally {
        tellPainted(e.payload.seq);
      }
      applied(performance.now() - t);
    }
  });
  const snap = await invoke<UiUpdate>('snapshot');
  applyUpdate(snap);
  for (const u of early) if (u.seq > snap.seq) applyUpdate(u);
  synced = true;
  tellPainted(useUi.getState().seq);
}

export const search = (query: string, limit = 40) => invoke<SearchHit[]>('search', { query, limit });
export const listDir = (path: string) => invoke<DirEntry[]>('list_dir', { path });
export const completePath = (directory: string, prefix: string) => invoke<DirEntry[]>('complete_path', { directory, prefix });
/** Keep a pasted image's bytes where Graysense saves pasted images; resolves to its path. */
export const savePastedImage = (bytes: Uint8Array) => invoke<string>('save_pasted_image', bytes);
export const readText = (path: string) => invoke<string | null>('read_text', { path });
export const readSessionFile = (bay: BayId, path: string) => invoke<SessionFile>('read_session_file', { bay, path });
export async function saveSessionFile(bay: BayId, path: string, revision: string, text: string) {
  const next = await invoke<string>('save_session_file', { bay, path, revision, text });
  window.dispatchEvent(new CustomEvent('gs-file-saved', { detail: path }));
  return next;
}
/** An image file's bytes, for a preview (the core only reads image files). */
export const readImage = (path: string) => invoke<ArrayBuffer>('read_image', { path });
/** What was done in a session's worktree (and the diff, if `diff`). */
export const worktreeReview = (path: string, diff: boolean) => invoke<WorktreeReview>('worktree_review', { path, diff });
export const worktreeSetup = (bay: BayId, path: string) => invoke<WorktreeSetup>('worktree_setup', { bay, path });
export const applyWorktreeSetup = (bay: BayId, path: string, configs: string[], command: string) => invoke<void>('worktree_apply_setup', { bay, path, configs, command });
export const worktreeList = (project: string | null) => invoke<ManagedCopy[]>('worktree_list', { project });
export const worktreeDetails = (path: string) => invoke<CopyDetails>('worktree_details', { path });
export const cleanupWorktree = (path: string, id: string) => invoke<void>('worktree_cleanup', { path, id });

/** Whether a worktree has anything in it worth keeping (Graysense removes it otherwise). */
export const hasWork = (r: WorktreeReview) => r.files.length > 0 || r.ahead > 0 || r.dirty;

/** What a worktree's branch has, in words ("3 files changed, 2 commits"). */
export function workSummary(r: WorktreeReview): string {
  const parts = [r.files.length > 0 && `${plural(r.files.length, 'file')} changed`, r.ahead > 0 && plural(r.ahead, 'commit'), r.dirty && r.ahead > 0 && 'some not committed yet'];
  return parts.filter(Boolean).join(', ') || 'nothing changed';
}

/**
 * Close a bay. A session whose worktree has work in it asks first whether to keep the worktree
 * (to merge it later) or delete it; otherwise the core removes an unused one by itself.
 */
export async function closeBay(bay: BayId) {
  const s = useUi.getState();
  const b = s.bays.find((x) => x.id === bay);
  const w = b?.agent?.worktree;
  if (!w || w.pending || w.busy) return act({ type: 'closeBay', bay });
  let review: WorktreeReview;
  try {
    review = await worktreeReview(w.path, false);
  } catch (e) {
    toast('warn', `Kept the separate copy because it couldn't be checked: ${e}`);
    return act({ type: 'closeBay', bay, worktree: 'keep' });
  }
  if (!hasWork(review) && !review.ignored) return act({ type: 'closeBay', bay });
  const status = b!.agent!.status;
  const what = [hasWork(review) && workSummary(review), review.ignored && 'local files ignored by Git'].filter(Boolean).join(' and ');
  openOverlay({
    kind: 'confirm',
    title: `Close “${b!.title}”?`,
    body: `The separate copy at ${shortPath(w.path, s.app?.home)} contains ${what}. Keep it to reopen from Project copies. Discarding permanently deletes this folder and its local branch ${w.branch}.`,
    confirm: 'Keep for later',
    onConfirm: () => void act({ type: 'closeBay', bay, worktree: 'keep' }),
    other: status.busy || status.attention ? undefined : { label: 'Discard copy', danger: true, run: () => void act({ type: 'closeBay', bay, worktree: 'discard' }) },
  });
}

/** Run what a toast's button asks for (an action, or a link). */
export function runToastAction(action: any) {
  if (!action) return;
  if (typeof action === 'function') action();
  else if (action.type === 'openUrl') void openUrl(action.url);
  else if (action.type === 'focusBay') {
    void focusBay(action.bay);
    focusComposer(action.bay);
  } else if (action.type === 'updateRestart') void restartToUpdate();
  else if (action.type === 'revealMemory') revealMemory(action.id);
  else if (action.type === 'revealMission') revealMission(action.id);
  else if (action.type === 'reviewMemory') void showMemory('review');
  else if (action.type === 'whatsNew') openOverlay({ kind: 'whatsNew', version: action.version });
  else if (action.type === 'worktreeDialog') openOverlay({ kind: 'worktree', bay: action.bay });
  else void act(action as Action);
}

export async function restartToUpdate() {
  const stops = await act<AtStake>({ type: 'updateRestart', confirmed: false });
  if (!stops?.agents && !stops?.commands) return;
  openOverlay({
    kind: 'confirm',
    title: `Restart to install Graysense ${useUi.getState().update?.nextVersion ?? ''}?`,
    body: stopsText(stops),
    confirm: 'Restart now',
    danger: stops.commands > 0,
    onConfirm: () => void act({ type: 'updateRestart', confirmed: true }),
  });
}

/** Attach a file (or some of its `lines`) to the message being written in `bay`, and go to it. */
export async function attachTo(bay: BayId, path: string, lines?: Lines | null) {
  const p = lines ? withLines(path, lines) : path;
  if ((await act({ type: 'attach', bay, paths: [p] })) === undefined) return;
  focusComposer(bay);
  toast('ok', `Attached ${chipName(p)}`);
}

/** A diff or search hit may refer to a file outside the session. Keep the system opener for those. */
export function openSessionFile(bay: BayId | null, path: string, line?: number | null) {
  const session = useUi.getState().bays.find((b) => b.id === bay);
  if (!session?.agent || !inFolder(path, session.cwd)) return void act({ type: 'openPath', path });
  openOverlay({ kind: 'file', bay: session.id, path, line });
}

/** Open a saved workspace beside what's open, or (`replace`) instead of it, asking first if agents are working. */
export async function openWorkspace(name: string, replace = false) {
  const r = await act<{ working: number } | null>({ type: 'workspaceOpen', name, replace });
  if (r && r.working > 0) {
    const n = r.working;
    openOverlay({
      kind: 'confirm',
      title: `Switch to ${name}?`,
      body:
        n === 1
          ? 'An agent is still working. Switching closes its tab, which stops it. Its session is kept, and so is any worktree.'
          : `${n} agents are still working. Switching closes their tabs, which stops them. Their sessions are kept, and so are any worktrees.`,
      confirm: 'Stop and switch',
      danger: true,
      onConfirm: () => void act({ type: 'workspaceOpen', name, replace: true, confirmed: true }),
    });
  }
}

/** Open Memory on one memory or note, scrolled to it and highlighted (and opened for editing). */
export function revealMemory(id: number, edit = false) {
  void setSide('memory');
  useUi.setState({ revealMemory: id, revealEdit: edit });
}

/** Open the Missions page at one of them. */
export function revealMission(id: number) {
  useUi.setState({ revealMission: id });
  void setSide('missions').then((r) => {
    if (r === undefined && useUi.getState().revealMission === id) useUi.setState({ revealMission: null });
  });
}

/** Save something to notes from anywhere: a small capture window, prefilled. */
export function captureNote(prefill: { text?: string; files?: string[]; session?: string | null; title?: string | null } = {}) {
  openOverlay({ kind: 'note', ...prefill });
}

/** Open a page (settings, memory…) in the main area, or (`hidden`) go back to the sessions. */
export function setSide(panel: PanelId | 'hidden') {
  if ((useUi.getState().settings?.side_panel ?? 'hidden') === panel) return act({ type: 'setSide', panel });
  return movingAsync(() => shownSettings({ side_panel: panel }, { type: 'setSide', panel }));
}

// Changes shown right away, before the core confirms them (put back if it says no), so a busy core
// never makes switching or toggling wait.

/**
 * Go to a bay (a page open in its place closes). A session's own terminal is part of its session:
 * the session comes to the front with its terminal open, and the terminal gets the keyboard.
 */
export function focusBay(bay: BayId) {
  const s = useUi.getState();
  const owner = s.bays.find((b) => b.id === bay)?.owner;
  closePage();
  if (owner != null) {
    setDrawer(owner, true);
    focusTerminal(bay);
    bay = owner;
  }
  // Maximized is one pane of the side-by-side view: going anywhere else ends it (as the core does).
  const patch: Partial<AppDto> = s.app?.maximized && !s.app.split.includes(bay) ? { focused: bay, maximized: false } : { focused: bay };
  return shown(patch, { type: 'focusBay', bay });
}

/** Back to the sessions from a page, if one is open. */
export function closePage() {
  if (pageOf(useUi.getState().settings?.side_panel)) void setSide('hidden');
}

/** Go to a bay with the keyboard in it: a session's message box, or the terminal. */
export function goTo(bay: BayId) {
  const b = useUi.getState().bays.find((x) => x.id === bay);
  void focusBay(bay);
  if (b?.kind === 'shell') focusTerminal(bay);
  else focusComposer(bay);
}

/** Open a past session (or go to it, if it's open), with the keyboard in its message box. */
export async function openSession(id: string, handoff = false) {
  const bay = await act<BayId>({ type: 'resumeSession', id, ...(handoff ? { handoff } : {}) });
  if (typeof bay === 'number') {
    goTo(bay);
    if (handoff) requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('gs-chat-latest', { detail: bay })));
  }
  return bay;
}

/** Show a pane of the side-by-side view alone, or all of them again. */
export function maximizeBay(bay: BayId) {
  const app = useUi.getState().app;
  return movingAsync(() => shown({ focused: bay, maximized: !app?.maximized && !!app?.split.includes(bay) }, { type: 'maximizeBay', bay }));
}

/** Show `bay` beside the session in front (it's then in front); a split starts or grows. */
export function openBeside(bay: BayId) {
  const s = useUi.getState();
  if (!s.app) return;
  closePage();
  const split = openBesideSplit(s.app.split, s.app.focused, bay);
  return movingAsync(() => shown({ split, focused: bay, maximized: false }, { type: 'splitOpen', bay }));
}

/** Take `bay` out of the side-by-side view (it stays open); with one pane left, the split ends. */
export function closePane(bay: BayId) {
  const app = useUi.getState().app;
  if (!app) return;
  const focused = app.focused === bay ? (app.split.find((b) => b !== bay) ?? bay) : app.focused;
  return movingAsync(() => shown({ split: closePaneSplit(app.split, bay), focused, maximized: false }, { type: 'splitClose', bay }));
}

/** Preserve the old terminal as a standalone one. For a pending session Git creates
 * the folder first and the drawer appears with its new shell in a later update. */
export async function openWorktreeTerminal(bay: BayId, replace?: BayId, standalone = false) {
  const id = await act<BayId | null>({ type: 'worktreeTerminal', bay, replace, ...(standalone ? { standalone } : {}) });
  if (id === undefined) return;
  closePage();
  if (!standalone) setDrawer(bay, true);
  if (id != null) focusTerminal(id);
}

function offerCopyTerminal(b: BayDto, standalone: boolean) {
  const w = b.agent?.worktree;
  if (!w?.pending) return false;
  if (w.busy) toast('info', `${w.busy} Open the terminal when it's ready.`);
  else openOverlay({
    kind: 'confirm',
    title: 'Create the separate copy first?',
    body: `The terminal will open in a new Git worktree, not in ${shortPath(w.repo, useUi.getState().app?.home)}. It starts from the last commit. Your draft won’t be sent.`,
    confirm: 'Create copy and open terminal',
    onConfirm: () => void openWorktreeTerminal(b.id, undefined, standalone),
  });
  return true;
}

/** Ctrl+J: show or hide a session's terminal, starting one in its folder the first time. */
export async function toggleDrawer(bay: BayId) {
  const s = useUi.getState();
  const b = s.bays.find((b) => b.id === bay);
  if (b?.kind !== 'agent') return;
  if (offerCopyTerminal(b, false)) return;
  const shell = ownedShell(s.bays, bay);
  if (shell && s.drawer[bay]) {
    setDrawer(bay, false);
    focusComposer(bay);
    return;
  }
  setDrawer(bay, true);
  const id = shell?.id ?? (await act<BayId>({ type: 'newShell', owner: bay }));
  if (id == null) setDrawer(bay, false);
  else focusTerminal(id);
}

export const runCommand = (bay: BayId, command: string, lang: string | null) => invoke<{ bay: BayId; own: boolean }>('run_command', { bay, command, lang });

/**
 * Run a command shown in session `bay` (`lang`: what it's written for), and go to it: in the
 * session's terminal, or in another one while that's in use.
 */
export async function runInTerminal(bay: BayId, command: string, lang?: string) {
  // The session's first terminal starts at the size it's shown at, so the drawer opens before it.
  const first = !ownedShell(useUi.getState().bays, bay);
  if (first) setDrawer(bay, true);
  const ran = await runCommand(bay, command, lang ?? null).catch((e) => void toast('error', String(e)));
  if (ran?.own) setDrawer(bay, true);
  else if (first) setDrawer(bay, false);
  if (ran) focusTerminal(ran.bay);
}

/**
 * A session's own terminal becomes one of its own, in front. It shows as one of its own at once
 * (not for a moment as nothing, before the core says so), and goes back if the core can't.
 */
export function detachShell(bay: BayId) {
  const owner = useUi.getState().bays.find((b) => b.id === bay)?.owner;
  if (owner == null) return Promise.resolve(undefined);
  const setOwner = (o: BayId | null) => useUi.setState((s) => ({ bays: s.bays.map((b) => (b.id === bay ? { ...b, owner: o } : b)) }));
  setDrawer(owner, false);
  setOwner(null);
  return shown({ focused: bay, maximized: false }, { type: 'shellDetach', bay }).then((r) => {
    if (r === undefined) {
      setOwner(owner);
      setDrawer(owner, true);
    } else focusTerminal(bay);
    return r;
  });
}

/** Run `action`, showing what it does to the app (`patch`) before the core confirms it. */
async function shown(patch: Partial<AppDto>, action: Action) {
  const n = holdApp(patch);
  const r = await act(action);
  releaseApp(n, r === undefined);
  return r;
}

const MODE_IDS: ModeId[] = ['interactive', 'plan', 'autopilot'];

/** How much an agent does alone ("ask" is Interactive). */
export async function setMode(bay: BayId, mode: string) {
  const want = (mode === 'ask' ? 'interactive' : mode) as ModeId;
  const before = useUi.getState().bays.find((b) => b.id === bay)?.agent?.mode;
  if (MODE_IDS.includes(want)) patchAgent(bay, { mode: want });
  const r = await act({ type: 'setMode', bay, mode });
  if (r === undefined && before) patchAgent(bay, { mode: before });
  return r;
}

/** Whether an agent runs tools without asking. */
export async function setAutoApprove(bay: BayId, on: boolean) {
  const before = useUi.getState().bays.find((b) => b.id === bay)?.agent?.autoApprove;
  patchAgent(bay, { autoApprove: on });
  const r = await act({ type: 'setAutoApprove', bay, on });
  if (r === undefined && before !== undefined) patchAgent(bay, { autoApprove: before });
  return r;
}

/** Change settings that show at once (layout, theme, zoom…). */
export function changeSettings(changes: Partial<Settings>) {
  return shownSettings(changes, { type: 'setSettings', changes });
}

/** How sessions shown side by side are arranged, gliding from one arrangement to the next. */
export function setLayout(layout: LayoutId) {
  return movingAsync(() => changeSettings({ layout }));
}

/** Run ction, showing the settings it changes (changes) before the core confirms them. */
async function shownSettings(changes: Partial<Settings>, action: Action) {
  const before = useUi.getState().settings;
  if (before) useUi.setState({ settings: { ...before, ...changes } });
  const r = await act(action);
  if (r === undefined && before) {
    const back = Object.fromEntries(Object.keys(changes).map((k) => [k, before[k as keyof Settings]]));
    useUi.setState((s) => (s.settings ? { settings: { ...s.settings, ...back } } : {}));
  }
  return r;
}

/** Whether Graysense learns from conversations in a project (by its memory key). */
export function learnsIn(settings: Settings | null | undefined, project: string | null | undefined): boolean {
  return !project || !(settings?.['memory.no_learn_projects'] ?? []).includes(project);
}

/** Turn learning from conversations in one project (by its memory key) on or off. With `name`, say so in a toast. */
export async function setProjectLearning(project: string, on: boolean, name?: string) {
  const before = useUi.getState().settings?.['memory.no_learn_projects'] ?? [];
  const next = on ? before.filter((k) => k !== project) : before.includes(project) ? before : [...before, project];
  const done = await act({ type: 'setSettings', changes: { 'memory.no_learn_projects': next } });
  if (done === undefined || name == null) return;
  if (on) toast('info', `Graysense learns from ${name} again.`);
  else toast('info', `Graysense won't learn from ${name}. Agents there still get your memories.`, ['Undo', { type: 'setSettings', changes: { 'memory.no_learn_projects': before } }]);
}

/** Save the memories to a file you pick: JSON to import again, or Markdown to read. */
export async function exportMemory(markdown: boolean) {
  try {
    const path = await pickSave('Export memories', markdown ? 'graysense-memory.md' : 'graysense-memory.json');
    if (path) await act({ type: 'memoryExport', path, markdown });
  } catch (e) {
    toast('error', String(e));
  }
}

/** Add memories from a Graysense export; they wait for review. Resolves to how many. */
export async function importMemory(): Promise<number> {
  try {
    const [path] = await pickFiles('Import memories');
    if (!path) return 0;
    return (await act<number>({ type: 'memoryImport', path })) ?? 0;
  } catch (e) {
    toast('error', String(e));
    return 0;
  }
}

/** Ask, then delete everything learned (notes are kept). */
export function forgetLearned() {
  openOverlay({
    kind: 'confirm',
    title: 'Forget everything learned?',
    body: 'This permanently deletes everything Graysense has learned, including suggestions and approval rules. Your notes are kept. Export first if you might want any of it back.',
    confirm: 'Forget everything',
    danger: true,
    onConfirm: () => void act({ type: 'memoryClearAll' }),
  });
}

const CUSTOMIZE_TAB_KEY = 'gs-customize-tab';

/** The Customize tab you were on last: the page opens there. */
export function lastCustomizeTab(): CustomizeTab {
  try {
    const t = localStorage.getItem(CUSTOMIZE_TAB_KEY);
    return isCustomizeTab(t) ? t : 'mcp';
  } catch {
    return 'mcp';
  }
}

/** Go to one of Customize's tabs (and open there next time). */
export function showCustomize(tab: CustomizeTab = lastCustomizeTab()) {
  try {
    localStorage.setItem(CUSTOMIZE_TAB_KEY, tab);
  } catch {
    /* storage unavailable: the tab just isn't remembered */
  }
  return setSide(tab);
}

/** Open Settings at one of its categories (even one open with a search typed). */
export function showSettings(cat: SettingsCat) {
  useUi.setState((s) => ({ settingsCat: cat, settingsLink: s.settingsLink + 1 }));
  return setSide('settings');
}

/** Open Memory at one of its tabs. */
export function showMemory(tab: MemoryTab) {
  setMemoryTab(tab);
  return setSide('memory');
}

/** Open a page (Customize at the tab you were on last), or (it's open) go back to the sessions. */
export function togglePage(page: PageId) {
  if (pageOf(useUi.getState().settings?.side_panel) === page) return setSide('hidden');
  return page === 'customize' ? showCustomize() : setSide(page);
}

export async function pickFolder(title = 'Choose a folder', defaultPath?: string): Promise<string | null> {
  if (!native) return invoke<string | null>('pick_folder', { title, defaultPath });
  const r = await native.open({ directory: true, multiple: false, title, defaultPath });
  return typeof r === 'string' ? r : null;
}

export async function pickFiles(title = 'Attach files', defaultPath?: string): Promise<string[]> {
  if (!native) return invoke<string[]>('pick_files', { title, defaultPath });
  const r = await native.open({ multiple: true, title, defaultPath });
  return Array.isArray(r) ? r : r ? [r] : [];
}

export async function pickSave(title: string, defaultPath: string): Promise<string | null> {
  if (!native) return invoke<string | null>('pick_save', { title, defaultPath });
  return (await native.save({ title, defaultPath })) ?? null;
}

/** New session (deferred: its folder is made with the first message). */
export async function newSession(prompt?: string, incognito = false) {
  const bay = await act<BayId>({ type: 'newSession', prompt: prompt ?? null, incognito });
  if (bay != null) {
    closePage();
    focusComposer(bay);
  }
  return bay;
}

export async function newAgentIn() {
  const dir = await pickFolder('Open an agent in a folder', useUi.getState().app?.defaultDir);
  if (dir) return newAgent(dir);
}

/** A new agent working in `dir` (`worktree`: in a worktree of its own, made from `dir`'s repository), ready to type to. */
export async function newAgent(dir: string, worktree = false) {
  const bay = await act<BayId>({ type: 'newAgent', dir, worktree });
  if (bay != null) {
    closePage();
    focusComposer(bay);
  }
  return bay;
}

/** A new agent in a worktree of its own, made from a repository the user picks. */
export async function newAgentInWorktreeOf() {
  const dir = await pickFolder('Choose a Git project to work on in a separate copy', useUi.getState().app?.defaultDir);
  if (dir) await newAgent(dir, true);
}

/**
 * Start a session that hasn't had a message over in a worktree of its own (when other agents are
 * changing files where it is): a new session takes its place, with the message being written.
 */
export async function startInWorktree(bay: BayId) {
  const next = await act<BayId>({ type: 'startInWorktree', bay });
  if (next == null) return;
  moveDraft(bay, next);
  focusComposer(next);
}

/** Move an agent to another folder, or start one there from the home screen. */
export async function changeFolder(bay: BayId | null, dir?: string) {
  if (bay == null) {
    const next = await (dir ? newAgent(dir) : newAgentIn());
    if (next != null) moveDraft(0, next);
    return;
  }
  const s = useUi.getState();
  const b = s.bays.find((x) => x.id === bay);
  const target = dir ?? (await pickFolder('Move this session to a folder', b && !b.agent?.deferred ? b.cwd : s.app?.defaultDir));
  if (!target) return;
  if ((await act({ type: 'changeFolder', bay, dir: target })) !== undefined) focusComposer(bay);
}

/** A new terminal in `dir` (the focused session's folder by default), running `command` once its shell is ready. */
export async function newShell(dir?: string | null, command?: string) {
  if (!dir && !command) {
    const s = useUi.getState();
    const focused = s.bays.find((b) => b.id === s.app?.focused);
    if (focused && offerCopyTerminal(focused, true)) return;
  }
  const bay = await act<BayId>({ type: 'newShell', dir: dir ?? null, ...(command ? { command } : {}) });
  if (bay != null) closePage();
  return bay;
}

export const writeTerminal = (bay: BayId, data: string) => invoke<void>('terminal_write', { bay, data });

export async function newShellIn() {
  const dir = await pickFolder('Open a terminal in a folder', useUi.getState().app?.defaultDir);
  if (dir) await newShell(dir);
}

export async function signInToCopilot() {
  const bay = await act<BayId>({ type: 'clientLogin' });
  if (bay == null) return;
  if (useUi.getState().overlay?.kind === 'setup') openOverlay(null);
  closePage();
}

export function openLink(url: string) {
  if (/^https?:\/\//i.test(url)) void openUrl(url);
}
