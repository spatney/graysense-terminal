import {
  applyWorktreeSetup, cleanupWorktree, completePath, listDir, pickFiles, pickFolder, pickSave,
  readImage, readSessionFile, readText, runCommand, savePastedImage, saveSessionFile, search, tryAct, worktreeDetails, worktreeList, worktreeReview, worktreeSetup,
} from '../../lib/api';
import { inFolder } from '../../lib/format';
import { invoke, native } from '../../lib/platform';
import { openOverlay, SETTINGS_CATS, setDock, setDraft, setDrawer, setMemoryTab, useUi } from '../../lib/store';
import type { Action, BayDto, ItemDto, McpDto, TranscriptPatch } from '../../lib/types';
import { randomId } from '../pairing';
import { type PeerView, record, type Source } from '../relay';
import { asBefore, shareable } from '../source';
import { base64, fromBase64, isSharedOverlay, type AppCall, type SharedUi, type Ui, type UiChange, UPLOAD_LIMIT, UPLOAD_PART } from './protocol';
import { hostTerminals } from './terminals';

const unavailable = 'That view has changed or is private. Check the host.';
const localOnly = 'This action is available on the host only.';

/** A full-app pairing is not a general Tauri command channel. New actions must opt in. */
const actions = new Set<Action['type']>([
  'newSession', 'newAgent', 'newShell', 'worktreeTerminal', 'shellDetach', 'focusBay', 'splitOpen', 'splitClose',
  'closeBay', 'maximizeBay', 'moveBay', 'transcriptWindow', 'send', 'abort', 'subagentShow', 'subagentStop', 'setModel', 'setMode', 'changeFolder',
  'rename', 'attach', 'detach', 'selectAgent', 'promptSave', 'promptDelete', 'workspaceSave', 'workspaceOpen',
  'workspaceRename', 'workspaceDelete', 'compare', 'compareKeep', 'compareEnd', 'inRepo', 'queueRemove', 'queueEdit',
  'queueSendNow', 'clearTranscript', 'rewindStart', 'rewindConfirm', 'rewindCancel', 'fork', 'worktreeMerge',
  'worktreePublish', 'startInWorktree', 'openWorktree', 'handoffDismiss', 'reply', 'forgetMemories', 'closeCanvas',
  'canvasCheck', 'canvasDraft', 'learnNow', 'openPath', 'revealPath', 'openInVsCode', 'resumeSession', 'renameSession',
  'pinSession', 'deleteSession', 'refreshSessions', 'missionAdd', 'missionEdit', 'missionStatus', 'missionRemove',
  'missionUndoRemove', 'missionMove', 'missionSetDir', 'missionSetTags', 'missionTag', 'missionsOrganize', 'missionsUndo', 'missionsSeen',
  'missionsCombine', 'missionsKeepApart', 'missionLaunch', 'missionDraft', 'missionDelegate', 'memoryAdd', 'memoryEdit', 'memoryPin',
  'memoryArchive', 'memoryRestore', 'memoryFlag', 'memoryPurge', 'memoryAccept', 'memoryDismiss', 'memoryAcceptAll',
  'memoryClearAll', 'memoryExport', 'memoryImport', 'memoryTidy', 'noteAdd', 'noteAttach', 'noteDetach', 'noteVote',
  'noteOpen', 'noteReveal', 'noteTouched', 'noteAsk', 'setSettings', 'setSide', 'mcpRefresh', 'mcpTools', 'mcpRestart',
  'mcpStop', 'mcpStart', 'mcpSetEnabled', 'pluginsRefresh', 'marketBrowse', 'pluginSetEnabled', 'updateCheck',
  'searchRefresh', 'syncNow', 'syncOptions',
]);

function publicBay(bay: number, s = useUi.getState()) {
  const b = s.bays.find((b) => b.id === bay);
  if (!b || !shareable(b, s.bays)) throw new Error(unavailable);
  return b;
}

function paused(s: Ui) {
  if (!s.ready || !s.app || !s.settings || s.overlay?.kind === 'remote' || s.overlay?.kind === 'setup') return true;
  const front = s.bays.find((b) => b.id === s.app?.focused);
  if (s.app.setup?.kind === 'signedOut' && (!front || front.agent?.deferred)) return true;
  const split = s.app.focused != null && s.app.split.includes(s.app.focused) && !s.app.maximized;
  const compare = front?.agent?.compare;
  return s.bays.some((b) => {
    const visible = b.id === front?.id || (split && s.app!.split.includes(b.id)) ||
      (compare != null && b.agent?.compare === compare) || (b.owner === front?.id && b.owner != null && s.drawer[b.owner]);
    if (!visible) return false;
    return !shareable(b, s.bays) || !!s.transcripts[b.id]?.some((i) => i?.type === 'elicit' && i.pending && i.url);
  });
}

function cleanMcp(mcp: McpDto | null, visible: Set<number>): McpDto | null {
  if (!mcp || (mcp.liveBay != null && !visible.has(mcp.liveBay))) return null;
  const servers = mcp.servers;
  if (!servers || !('Ok' in servers)) return mcp;
  return { ...mcp, servers: { Ok: servers.Ok.map((s) => ({ ...s, config: null })) } };
}

const shows = (item: ItemDto | undefined, s: Ui) => !!item && (item.type !== 'reasoning' || !!s.settings?.show_reasoning) && !(item.type === 'elicit' && item.url);

function transcript(bay: number, s: Ui): TranscriptPatch {
  const items = s.transcripts[bay] ?? [];
  const patch: TranscriptPatch = { bay, from: s.transcriptFrom[bay] ?? 0, len: items.length, items: [] };
  items.forEach((item, index) => {
    if (!shows(item, s)) return;
    if (item.type === 'permission') item = { ...item, canSession: false };
    else if (item.type === 'subagent') item = Object.assign({ ...item }, asBefore(item));
    patch.items.push([index, item]);
  });
  return patch;
}

/** What the subagents being looked at said and did, in the sessions that are shared. */
function threads(s: Ui, ids: number[]): Ui['threads'] {
  const shared = new Set(ids.map(String));
  return Object.fromEntries(
    Object.entries(s.threads).filter(([key]) => shared.has(key.slice(0, key.indexOf(':')))).map(([key, t]) => [key, { ...t, items: t.items.filter((item) => shows(item, s)) }]),
  );
}

// Always check visibility, but let AppWriter skip unchanged lists when nothing was hidden.
function visibleRows<T>(items: T[], include: (item: T) => boolean): T[] {
  return items.every(include) ? items : items.filter(include);
}

/** Select the mirrored domains explicitly. Never serialize the Zustand store, callbacks,
 * sharing controls, account sign-in, or a hidden private session's drafts and transcript. */
function project(s: Ui, privateIds: Set<string>, terminals: ReturnType<typeof hostTerminals>, transcripts: TranscriptPatch[], said: Ui['threads']): SharedUi {
  const visible = new Set<number>();
  const frames: SharedUi['terminals'] = {};
  const bays: BayDto[] = [];
  for (const b of s.bays) {
    if (!shareable(b, s.bays)) continue;
    visible.add(b.id);
    if (b.kind === 'shell') {
      const frame = terminals.frame(b.id);
      if (frame) frames[b.id] = frame;
    }
    bays.push(b.agent ? { ...b, agent: { ...b.agent, apps: [], overlap: null } } : b);
  }
  const byBay = <T,>(values: Record<number, T>, home = false) => Object.fromEntries(
    Object.entries(values).filter(([k]) => visible.has(+k) || (home && k === '0')),
  );
  const privateSession = (id: string | null) => id != null && privateIds.has(id);
  const sessions = visibleRows(s.sessions.items, (p) => !privateSession(p.id) && (p.openBay == null || visible.has(p.openBay)));
  const missions = visibleRows(s.missions, (m) => !m.private && !privateSession(m.sessionId) && (m.bay == null || visible.has(m.bay)));
  const same = s.organizer && visibleRows(s.organizer.same, (x) => x.missions.every((id) => missions.some((m) => m.id === id)));
  return {
    app: { ...s.app!, split: s.app!.split.filter((id) => visible.has(id)), setup: null, clientError: null },
    settings: s.settings, bays, terminals: frames, transcripts, subagents: byBay(s.subagents), threads: said, uploadLimit: UPLOAD_LIMIT, fileEditor: true,
    sessions: sessions === s.sessions.items ? s.sessions : { ...s.sessions, items: sessions },
    missions, organizer: s.organizer && same && (same === s.organizer.same ? s.organizer : { ...s.organizer, same }),
    memory: s.memory, plugins: s.plugins, mcp: cleanMcp(s.mcp, visible), sync: s.sync, update: s.update,
    stats: s.stats, cpuHistory: s.cpuHistory, activity: visibleRows(s.activity, (l) => visible.has(l.bay)),
    toasts: bays.length === s.bays.length ? s.toasts.filter((t) => t.id > 0 && !t.private) : [],
    savedDraftSessions: visibleRows(s.savedDraftSessions, (id) => !privateIds.has(id)),
    drafts: byBay(s.drafts, true), dock: byBay(s.dock), drawer: byBay(s.drawer), drawerHeight: s.drawerHeight,
    reviewDraft: s.reviewDraft && visible.has(s.reviewDraft.bay) ? s.reviewDraft : null,
    overlay: isSharedOverlay(s.overlay) && (!('bay' in s.overlay) || visible.has(s.overlay.bay)) ? s.overlay : null,
    settingsCat: s.settingsCat, memoryTab: s.memoryTab, revealMission: s.revealMission, revealMemory: s.revealMemory,
    revealEdit: s.revealEdit, captureTick: s.captureTick, settingsLink: s.settingsLink,
  };
}

function applyUi(change: UiChange) {
  if (!record(change)) throw new Error(unavailable);
  const s = useUi.getState();
  const { key, value } = change;
  if (change.key === 'drafts' || change.key === 'drawer' || change.key === 'dock') {
    if (!(change.key === 'drafts' && change.bay === 0) && !publicBay(change.bay, s).agent) throw new Error(unavailable);
  }
  switch (change.key) {
    case 'overlay': {
      const overlay = change.value;
      if (s.overlay && !isSharedOverlay(s.overlay)) throw new Error('Finish the dialog on the host first.');
      if (overlay !== null) {
        if (!record(overlay) || !isSharedOverlay(overlay)) throw new Error(localOnly);
        if ('bay' in overlay) publicBay(overlay.bay, s);
        if (overlay.kind === 'search' && overlay.query != null && typeof overlay.query !== 'string') throw new Error(unavailable);
      }
      return openOverlay(overlay);
    }
    case 'reviewDraft': {
      const draft = change.value;
      if (!draft || !draft.requestId || typeof draft.restore !== 'boolean' || typeof draft.text !== 'string') throw new Error(unavailable);
      const review = publicBay(draft.bay, s).agent?.rewind;
      if (review?.requestId !== draft.requestId || review.running) throw new Error(unavailable);
      return useUi.setState({ reviewDraft: { bay: draft.bay, requestId: draft.requestId, text: draft.text, restore: draft.restore } });
    }
    case 'drafts':
      if (typeof change.value !== 'string' || (s.drafts[change.bay] ?? '') !== change.before) {
        throw new Error('This draft changed on another device. Review the latest text before sending.');
      }
      return setDraft(change.bay, change.value);
    case 'drawer':
      if (typeof change.value === 'boolean') return setDrawer(change.bay, change.value);
      break;
    case 'dock': {
      const d = change.value;
      if (d && typeof d.open === 'boolean' && typeof d.tab === 'string' && Number.isFinite(d.width)) {
        return setDock(change.bay, { open: d.open, tab: d.tab, width: d.width });
      }
      break;
    }
    case 'memoryTab':
      if (value === 'notes' || value === 'learned' || value === 'review') return setMemoryTab(value);
      break;
    case 'settingsCat': {
      const cat = SETTINGS_CATS.find((c) => c === value);
      if (cat) return useUi.setState({ settingsCat: cat });
      break;
    }
    case 'revealEdit':
      if (typeof value === 'boolean') return useUi.setState({ revealEdit: value });
      break;
    case 'revealMemory':
    case 'revealMission':
      if (value === null || typeof value === 'number') return useUi.setState({ [key]: value });
      break;
    case 'settingsLink':
    case 'captureTick':
    case 'drawerHeight':
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return useUi.setState({ [key]: value });
      break;
  }
  throw new Error('Unsupported desktop change.');
}

function runAction({ action, requestId, eventId }: Extract<AppCall, { kind: 'action' }>, hidden: Set<string>) {
  if (!record(action) || !actions.has(action.type)) throw new Error(localOnly);
  const s = useUi.getState();
  if ('bay' in action) publicBay(action.bay, s);
  if ('owner' in action && action.owner != null) publicBay(action.owner, s);
  if ('replace' in action && typeof action.replace === 'number') publicBay(action.replace, s);
  if ('id' in action && typeof action.id === 'string' && hidden.has(action.id)) throw new Error(unavailable);
  if (action.type === 'newSession' && action.incognito) throw new Error(localOnly);
  if (action.type === 'setSettings' && ('default_auto_approve' in action.changes || 'shell' in action.changes)) throw new Error(localOnly);
  if (action.type === 'reply') {
    const item = s.transcripts[action.bay]?.[action.index];
    if (!requestId || !item || !('requestId' in item) || item.requestId !== requestId || !item.pending ||
        (item.type === 'elicit' && item.url) || action.reply.kind !== item.type) throw new Error(unavailable);
    const reply = action.reply;
    if (reply.kind === 'permission' && reply.decision !== 'once' && reply.decision !== 'reject') throw new Error(localOnly);
    return tryAct({ type: 'remoteReply', bay: action.bay, requestId, reply });
  }
  if (action.type === 'rewindStart') {
    const items = s.transcripts[action.bay] ?? [];
    const item = items[action.index];
    const agent = publicBay(action.bay).agent;
    if (!agent?.canRewind || agent.rewind || !eventId || item?.type !== 'user' || item.eventId !== eventId) throw new Error(unavailable);
    if (action.model && !s.app?.models.some((m) => m.id === action.model)) throw new Error('That model is not available.');
    return tryAct({ ...action, eventId });
  }
  if (action.type === 'rewindConfirm' || action.type === 'rewindCancel') {
    const review = publicBay(action.bay).agent?.rewind;
    if (!action.requestId || action.requestId !== review?.requestId || review.running) throw new Error(unavailable);
  }
  return tryAct(action);
}

async function query({ name, args }: Extract<AppCall, { kind: 'query' }>, hidden: Set<string>) {
  const str = (key: string) => {
    const value = args[key];
    if (typeof value !== 'string') throw new Error('Missing request field.');
    return value;
  };
  const path = () => str('path');
  const start = typeof args.defaultPath === 'string' ? args.defaultPath : undefined;
  switch (name) {
    case 'search': return (await search(str('query'), 50)).filter((h) => !h.sessionId || !hidden.has(h.sessionId));
    case 'list_dir': return listDir(path());
    case 'complete_path': return completePath(str('directory'), str('prefix'));
    case 'read_text': return readText(path());
    case 'read_session_file':
    case 'save_session_file': {
      if (typeof args.bay !== 'number') throw new Error(unavailable);
      const bay = publicBay(args.bay);
      const file = path();
      if (!bay.agent || bay.agent.worktree?.pending || !inFolder(file, bay.cwd)) throw new Error(unavailable);
      if (name === 'read_session_file') return readSessionFile(bay.id, file);
      const text = str('text');
      if (text.length > 1024 * 1024) throw new Error('Keep the file under 1 MB to save it here.');
      return saveSessionFile(bay.id, file, str('revision'), text);
    }
    case 'read_image': return base64(new Uint8Array(await readImage(path())));
    case 'save_pasted_image': return savePastedImage(fromBase64(str('bytes')));
    case 'pick_folder': return pickFolder('Choose a folder for Graysense Remote', start);
    case 'pick_files': return pickFiles('Choose files for Graysense Remote', start);
    case 'pick_save': return pickSave('Save from Graysense Remote', str('defaultPath'));
    case 'terminal_shells': return invoke('terminal_shells');
    case 'path_kinds': return invoke('path_kinds', { paths: args.paths });
    case 'worktree_list': return worktreeList(args.project == null ? null : str('project'));
    case 'worktree_details': return worktreeDetails(path());
    case 'worktree_cleanup': return cleanupWorktree(path(), str('id'));
    case 'worktree_review': return worktreeReview(path(), args.diff === true);
    case 'worktree_setup': return worktreeSetup(publicBay(Number(args.bay)).id, path());
    case 'worktree_apply_setup':
      if (!Array.isArray(args.configs) || !args.configs.every((x) => typeof x === 'string')) throw new Error(unavailable);
      return applyWorktreeSetup(publicBay(Number(args.bay)).id, path(), args.configs, str('command'));
    case 'run_command': return runCommand(publicBay(Number(args.bay)).id, str('command'), args.lang == null ? null : str('lang'));
    default: throw new Error(localOnly);
  }
}

type Upload = Extract<AppCall, { kind: 'upload' }>;
type PartialFile = Omit<Upload, 'kind' | 'bytes'> & { data: Uint8Array };

/** At most one bounded, in-memory file per peer. Only complete files reach the disk. */
function receiveFile(pending: WeakMap<PeerView, PartialFile>, peer: PeerView, part: Upload) {
  const { id, bay, sessionId, name, size, offset, bytes } = part;
  const invalid = 'Invalid attachment. Choose a file up to 10 MB.';
  if (!native || typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id) || typeof name !== 'string' || !name.trim() ||
      name.length > 120 || /[/\\:\x00-\x1f]/.test(name) || !Number.isSafeInteger(size) || size <= 0 || size > UPLOAD_LIMIT ||
      !Number.isSafeInteger(offset) || offset < 0 || offset >= size || typeof bytes !== 'string') throw new Error(invalid);
  if (bay === null) {
    if (sessionId !== null || useUi.getState().bays.length) throw new Error(unavailable);
  } else {
    const agent = publicBay(bay).agent;
    if (!agent || agent.sessionId !== sessionId) throw new Error(unavailable);
  }
  const length = Math.min(UPLOAD_PART, size - offset);
  if (bytes.length !== Math.ceil(length / 3) * 4) throw new Error(invalid);
  let chunk: Uint8Array;
  try {
    chunk = fromBase64(bytes);
  } catch {
    throw new Error(invalid);
  }
  if (chunk.length !== length) throw new Error(invalid);
  const file = offset === 0 ? { id, bay, sessionId, name, size, offset, data: new Uint8Array(size) } : pending.get(peer);
  if (!file || file.id !== id || file.bay !== bay || file.sessionId !== sessionId || file.name !== name || file.size !== size || file.offset !== offset) {
    throw new Error('Upload interrupted. Choose the file again.');
  }
  file.data.set(chunk, offset);
  file.offset += length;
  if (file.offset < size) {
    pending.set(peer, file);
    return;
  }
  pending.delete(peer);
  return native.invoke<string>('save_remote_attachment', file.data, { headers: { 'x-graysense-name': base64(new TextEncoder().encode(name)) } });
}

export function appSource(onPause?: (paused: boolean) => void): Source {
  const terminals = hostTerminals();
  let uploads = new WeakMap<PeerView, PartialFile>();
  const hidden = new Set<string>();
  // Keep the same transcript reference between core patches: typing in a
  // composer or terminal shouldn't serialize the whole history every frame.
  let cache: { source: Ui['transcripts']; keys: string; patches: TranscriptPatch[] } | undefined;
  let said: { source: Ui['threads']; keys: string; threads: Ui['threads'] } | undefined;
  function snapshot(s: Ui) {
    const ids = s.bays.filter((b) => b.agent && !b.agent.incognito).map((b) => b.id);
    const keys = `${s.settings?.show_reasoning}:${ids.join(',')}`;
    if (s.transcripts !== cache?.source || cache.keys !== keys) {
      cache = { source: s.transcripts, keys, patches: ids.map((id) => transcript(id, s)) };
    }
    if (s.threads !== said?.source || said.keys !== keys) said = { source: s.threads, keys, threads: threads(s, ids) };
    return project(s, hidden, terminals, cache.patches, said.threads);
  }
  let epoch = randomId();
  let suspended = false;
  const update = (s: Ui) => {
    for (const b of s.bays) if (b.agent?.incognito && b.agent.sessionId) hidden.add(b.agent.sessionId);
    const next = paused(s);
    if (next !== suspended) {
      epoch = randomId();
      cache = undefined;
      said = undefined;
      uploads = new WeakMap();
      suspended = next;
      onPause?.(next);
    }
  };
  update(useUi.getState());
  return {
    watch(changed) {
      const off = useUi.subscribe((s) => {
        update(s);
        changed();
      });
      const stop = terminals.watch(changed);
      return () => { off(); stop(); uploads = new WeakMap(); };
    },
    open: () => ({
      screen() {
        const s = useUi.getState();
        return { kind: 'app', epoch, state: suspended ? null : snapshot(s) };
      },
      async input(input) {
        if (suspended || !record(input) || input.type !== 'app' || input.epoch !== epoch || !record(input.call)) throw new Error(unavailable);
        const call = input.call as AppCall;
        switch (call.kind) {
          case 'upload': return receiveFile(uploads, this, call);
          case 'cancelUpload':
            if (uploads.get(this)?.id === call.id) uploads.delete(this);
            return;
          case 'action': return runAction(call, hidden);
          case 'ui':
            if (!Array.isArray(call.changes)) throw new Error(unavailable);
            for (const change of call.changes) applyUi(change);
            return;
          case 'terminal':
            if (publicBay(call.bay).kind !== 'shell') throw new Error(unavailable);
            return terminals.input(call);
          case 'query': return query(call, hidden);
          default: throw new Error(localOnly);
        }
      },
    }),
  };
}
