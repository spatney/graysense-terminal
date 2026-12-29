// Mirrors of the Rust DTOs (src-tauri/src/engine/dto.rs). Keep in step with them.

export type BayId = number;
export type Level = 'info' | 'ok' | 'warn' | 'error';
export type ModeId = 'interactive' | 'plan' | 'autopilot';

export interface StatusDto {
  kind: 'booting' | 'idle' | 'thinking' | 'streaming' | 'tool' | 'delegating' | 'waiting' | 'compacting' | 'error' | 'offline';
  label: string;
  detail: string | null;
  busy: boolean;
  attention: boolean;
}

export interface CanvasDto {
  instanceId: string;
  canvasId: string;
  title: string;
  state: any;
  hasEdits: boolean;
}

export interface AttachmentDto {
  path: string;
  name: string;
  isDir: boolean;
}

/** A custom agent a session can work as. */
export interface AgentChoice {
  id: string;
  name: string;
  description: string;
  /** Where it comes from, in a word or two (its plugin, "repository", "your config"…). */
  source?: string | null;
}

/** A skill you can ask for. */
export interface SkillChoice {
  name: string;
  description: string;
  /** What it takes. */
  hint: string | null;
  /** Where it comes from, in a word or two (its plugin, "repository", "your config"…). */
  source?: string | null;
}

/** What a session's calls to one model used. */
export interface ModelUsage {
  model: string;
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** A message kept to send again, with {{placeholders}}. */
export interface SavedPrompt {
  id: number;
  name: string;
  text: string;
}

export interface AgentDto {
  sessionId: string | null;
  /** The custom agents it can work as, and the one it does (by id). */
  agents?: AgentChoice[];
  agent?: string | null;
  /** The skills you can ask for. */
  skills?: SkillChoice[];
  /** Tokens by model. */
  usage?: ModelUsage[];
  /** The session this one is a copy of, while models are compared (the copies show side by side). */
  compare?: BayId | null;
  model: string | null;
  /** Thinking effort chosen for the session (null: the model's default). */
  effort: string | null;
  /** Context window tier chosen for the session (null: the model's usual window). */
  contextTier: string | null;
  mode: ModeId;
  status: StatusDto;
  intent: string | null;
  name: string | null;
  deferred: boolean;
  incognito: boolean;
  tokensIn: number;
  tokensOut: number;
  context: [number, number] | null;
  toolCount: number;
  turns: number;
  changedFiles: string[];
  busySince: number | null;
  mission: number | null;
  canvases: CanvasDto[];
  apps: { view: number; title: string }[];
  attachments: AttachmentDto[];
  autoApprove: boolean;
  pending: number;
  memoryUsed: number;
  subagentsActive: number;
  project: string;
  /** Memory scope key of the agent's project (matches MemoryDto.project). */
  projectKey: string;
  sentHistory: string[];
  /** Messages sent mid-turn that the agent hasn't read yet, oldest first. */
  queued: QueuedMessage[];
  /** The conversation can be rewound to one of its messages now (nothing is running). */
  canRewind: boolean;
  /** Rewinding the conversation, while the user confirms it and Copilot does it. */
  rewind: RewindDto | null;
  /** Where a resumed session left off, until the user moves on. */
  handoff: HandoffDto | null;
  /** The session is reopened after a restart (it has a message; empty ones start afresh). */
  resumable: boolean;
  /** Premium requests the session has used, once the runtime says. */
  premiumCost: number | null;
  /** The worktree of its own the session works in (or will, once its first message is sent). */
  worktree?: WorktreeDto | null;
  /** Whether the working folder is in a Git repository, if checked at session start or on move. */
  inRepo?: boolean | null;
  /** Other agents are changing files where this empty session works. */
  overlap?: OverlapDto | null;
}

export interface OverlapDto {
  /** Who's changing files there ("“Fix login” is changing files in this repository too…"). */
  text: string;
  /** The session can start over in a worktree of its own instead. */
  worktree: boolean;
}

export interface WorktreeDto {
  id?: string;
  path: string;
  branch: string;
  /** The branch it was made from, which merging goes into. */
  base: string | null;
  /** The repository folder it was made from. */
  repo: string;
  /** Not made yet: it's made when the first message is sent. */
  pending: boolean;
  /** What's being done to it ("Making a worktree…", "Merging…"…). */
  busy: string | null;
}

export interface WorktreeSetup {
  command: string | null;
  dependenciesPresent: boolean | null;
  configs: string[];
}

export interface ManagedCopy {
  id: string;
  path: string;
  repo: string;
  branch: string;
  baseBranch: string | null;
}

export interface CopyDetails {
  bytes: number;
  partial: boolean;
  modified: number;
  files: number;
  ahead: number;
  ignored: boolean;
  unused: boolean;
}

export interface WorktreeFileStat {
  path: string;
  /** Lines added and removed (null for a binary file). */
  added: number | null;
  removed: number | null;
}

/** What a worktree's branch changes since it left its base, uncommitted changes included. */
export interface WorktreeReview {
  branch: string;
  base: string | null;
  files: WorktreeFileStat[];
  added: number;
  removed: number;
  /** Commits on the branch the base doesn't have. */
  ahead: number;
  /** Commits on the base since the branch left it. */
  behind: number;
  /** Some changes aren't committed yet. */
  dirty: boolean;
  /** Local-only files in the copy, excluded from commits. */
  ignored: boolean;
  /** Paths changed in both the copy and the target, when reviewing the diff. */
  overlap: string[];
  diff: string | null;
  /** The diff was cut short. */
  truncated: boolean;
}

export interface HandoffDto {
  /** What was done. */
  summary: string;
  /** The next step, when the work wasn't finished. */
  next: string | null;
  /** When it was learned (Unix ms). */
  at: number;
}

export interface RewindFileDto {
  path: string;
  change: 'created' | 'deleted' | 'modified' | 'changed';
  added: number;
  removed: number;
}

export interface RewindDto {
  requestId: string;
  /** The message's place in the transcript. */
  index: number;
  /** Undo: back in the message box. Edit: sent changed. Retry: sent again (on `model` if set). */
  then: 'undo' | 'edit' | 'retry';
  model: string | null;
  text: string;
  /** Messages after it that go too. */
  later: number;
  /** Asking Copilot which files it would put back. */
  loading: boolean;
  running: boolean;
  /** Files the undone turns changed. */
  files: RewindFileDto[];
  /** The files can be put back as they were. */
  canRestore: boolean;
  /** Why they can't, when they can't. */
  reason: string | null;
}

export interface QueuedMessage {
  text: string;
  /** Attached files' full paths. */
  files: string[];
  /** Read at the agent's next step rather than after its turn. */
  steer: boolean;
  /** Takes it back or sends it at once (queueEdit, queueRemove, queueSendNow), while the runtime can. */
  key: number | null;
}

export interface BayDto {
  id: BayId;
  privateShell?: boolean;
  kind: 'agent' | 'shell';
  title: string;
  cwd: string;
  folder: string;
  agent: AgentDto | null;
  shell: string | null;
  /** A managed copy at a terminal's last reported location. */
  copyBranch?: string | null;
  /** A session's own terminal (shown in its drawer): the session. */
  owner: BayId | null;
}

export interface FormChoice {
  value: any;
  label: string;
}

export type FormKind =
  | { type: 'text'; multiline: boolean }
  | { type: 'number'; integer: boolean; min: number | null; max: number | null }
  | { type: 'bool' }
  | { type: 'choice'; options: FormChoice[] }
  | { type: 'multi'; options: FormChoice[] };

export interface FormField {
  key: string;
  title: string;
  description: string | null;
  required: boolean;
  kind: FormKind;
  default: any;
}

export type ToolFamily = 'read' | 'edit' | 'create' | 'shell' | 'search' | 'web' | 'task' | 'canvas' | 'memory' | 'skill' | 'sql' | 'graysense' | 'other';

export interface ToolDto {
  type: 'tool';
  name: string;
  label: string;
  verb: string;
  target: string | null;
  family: ToolFamily;
  state: 'running' | 'ok' | 'failed';
  progress: string | null;
  output: string;
  result: string | null;
  error: string | null;
  /** The files it wrote, as the CLI reports them. */
  files: FileEdit[];
  elapsed: number | null;
  started: number;
  mcpServer: string | null;
  hasApp: boolean;
  args: any;
  /** What a finished edit or new file changed (its result, which is then null). */
  diff: ToolDiff | null;
}

export interface FileEdit {
  path: string;
  kind: 'edit' | 'create' | 'delete';
}

export interface ToolDiff {
  /** A unified diff, cut at the end of a line when it's long. */
  text: string;
  /** `text` isn't the whole diff: it was long, or the CLI cut it short. */
  truncated: boolean;
  /** Lines the whole diff adds and removes. */
  added: number;
  removed: number;
}

export interface PermissionDto {
  type: 'permission';
  requestId?: string;
  kind: string;
  what: string;
  summary: string;
  headline: string | null;
  intention: string | null;
  command: string | null;
  warning: string | null;
  fileName: string | null;
  diff: string | null;
  /** `diff` was long, and is cut at the end of a line. */
  diffTruncated: boolean;
  paths: string[];
  url: string | null;
  server: string | null;
  tool: string | null;
  toolDescription: string | null;
  args: string | null;
  canSession: boolean;
  pending: boolean;
  outcome: string | null;
  /** The subagent asking (its id); null: the session's own agent. */
  agent?: string | null;
}

export interface UserItem {
  type: 'user';
  text: string;
  /** Attached files' full paths (just a name for attachments that have no path). */
  files: string[];
  /** How long the agent worked on it (ms), once a turn of its has ended. */
  took?: number | null;
  /** Its event in the session, once Copilot has it (the conversation can be rewound to it). */
  eventId?: string | null;
  /** The tokens the agent's model calls for it used, in and out. */
  tokens?: number;
}
export interface AssistantItem {
  type: 'assistant';
  text: string;
  done: boolean;
}
export interface ReasoningItem {
  type: 'reasoning';
  text: string;
  done: boolean;
}
export interface ElicitItem {
  type: 'elicit';
  requestId?: string;
  message: string;
  url: string | null;
  source: string | null;
  fields: FormField[];
  pending: boolean;
  outcome: string | null;
}
export interface AskItem {
  type: 'ask';
  requestId?: string;
  question: string;
  choices: string[];
  freeform: boolean;
  pending: boolean;
  outcome: string | null;
}
export interface PlanItem {
  type: 'plan';
  requestId?: string;
  summary: string;
  plan: string | null;
  actions: string[];
  recommended: string;
  pending: boolean;
  outcome: string | null;
}
export interface SwitchItem {
  type: 'switch';
  requestId?: string;
  text: string;
  pending: boolean;
  outcome: string | null;
}
export interface NoticeItem {
  type: 'notice';
  level: Level;
  text: string;
}
export type SubagentState = 'running' | 'done' | 'failed' | 'stopped';

/** What a subagent was asked to do and how it's going. */
export interface SubagentDto {
  id: string;
  /** The subagent that started it (null: the session's own agent). */
  parent: string | null;
  name: string;
  /** The kind of agent it is ("explore", "code-review"…). */
  kind: string;
  /** What it was asked to do, in a few words. */
  description: string;
  model: string | null;
  effort: string | null;
  state: SubagentState;
  /** What went wrong, when it failed. */
  error: string | null;
  /** It wants to do something that needs your approval. */
  asking: boolean;
  /** The steps it took, and the latest while it works: what it does, and to what. */
  tools: number;
  step: string | null;
  target: string | null;
  /** Tokens its model calls used, in and out. */
  tokens: number;
  /** When it was started, and when what it's working on now was asked of it (Unix ms). */
  started: number;
  since: number | null;
  /** How long it worked before that, in all (ms). */
  took: number;
}

/** Its row in the conversation that started it. */
export interface SubagentItem extends SubagentDto {
  type: 'subagent';
}
export interface MemoryItem {
  type: 'memory';
  ids: number[];
  text: string;
  learned: boolean;
  undone: boolean;
}
export interface RecallItem {
  type: 'recall';
  entries: { id: number; kind: MemoryKind; text: string; next?: string; reason: string }[];
}

export type ItemDto =
  | UserItem
  | AssistantItem
  | ReasoningItem
  | ToolDto
  | PermissionDto
  | ElicitItem
  | AskItem
  | PlanItem
  | SwitchItem
  | NoticeItem
  | SubagentItem
  | MemoryItem
  | RecallItem;

export interface TranscriptPatch {
  bay: BayId;
  /** The subagent whose conversation it is (its id); left out for the session's own. */
  agent?: string;
  /** Let go of it: it's sent again when it's asked for. */
  gone?: boolean;
  /** It's long, and the rest follows. */
  more?: boolean;
  len: number;
  /** The first item the store holds: a long conversation's earlier items load when asked for. */
  from: number;
  items: [number, ItemDto][];
  /** Text added to the end of items the store has, as they stream in. */
  appends?: { i: number; field: 'text' | 'output'; text: string }[];
}

export type MissionStatus = 'idea' | 'active' | 'review' | 'done';

export interface MissionDto {
  id: number;
  title: string;
  notes: string;
  dir: string | null;
  status: MissionStatus;
  created: number;
  sessionId: string | null;
  fromAgent: boolean;
  // A PC that shares its Graysense can be on a version before 0.21, which doesn't say these.
  /** The session whose agent suggested it. */
  source?: { session: string; title: string } | null;
  /** An incognito session's agent did. */
  private?: boolean;
  /** When it was marked done (Unix seconds), while it is. */
  finished?: number | null;
  /** The part of the project or the kind of work it is, the most telling first. A version before 0.22 doesn't say. */
  tags?: string[];
  bay: BayId | null;
}

/** Ideas that look like the same work. */
export interface SameWork {
  id: number;
  /** The one the others would go into comes first. */
  missions: number[];
  /** What they'd be called as one. */
  title: string;
  why: string;
}

/** What Copilot does to keep the board in order. */
export interface OrganizerDto {
  /** It's reading this many missions, because you asked it to. */
  reading: number | null;
  /** What it did, until you've seen it. */
  report: OrganizerReport | null;
  same: SameWork[];
}

export interface OrganizerReport {
  /** Takes it back (`missionsUndo`). */
  id: number;
  /** Missions it put under their project, and tagged. */
  filed: number;
  tagged: number;
  /** Missions there was no room for this time. */
  left: number;
  /** You asked for it. */
  asked: boolean;
}

export interface PastSessionDto {
  id: string;
  title: string;
  modified: string;
  modifiedTs: number;
  pinned: boolean;
  external: boolean;
  folder: string | null;
  openBay: BayId | null;
}

export interface SessionsDto {
  loaded: boolean;
  items: PastSessionDto[];
}

export type MemoryKind = 'preference' | 'fact' | 'procedure' | 'episode' | 'rule' | 'note';

export interface NoteAttachmentDto {
  kind: 'file' | 'folder' | 'link';
  name: string;
  /** The original path, or the URL. */
  target: string;
  /** Graysense's own copy of a file. */
  stored: string | null;
  size: number | null;
  /** The file (or Graysense's copy) is still there. */
  exists: boolean;
}

export interface MemoryDto {
  id: number;
  kind: MemoryKind;
  kindLabel: string;
  project: string | null;
  projectName: string | null;
  text: string;
  /** Unfinished work, only on the current session summary or one awaiting review. */
  next?: string;
  state: 'active' | 'pending' | 'archived';
  origin: 'user' | 'learned' | 'agent';
  confidence: number;
  pinned: boolean;
  /** A change learning proposes: the new text, or "" to delete the memory. */
  proposal: string | null;
  created: number;
  updated: number;
  lastUsed: number | null;
  uses: number;
  reinforced: number;
  sources: { session: string | null; title: string | null; quote: string | null; at: number }[];
  history: { text: string; at: number; why: string }[];
  commands: string[];
  stale: boolean;
  userOwned: boolean;
  archivedReason: string | null;
  /** Notes: files, folders and links kept with them. */
  attachments: NoteAttachmentDto[];
  votes: number;
  opens: number;
  lastOpened: number | null;
  /** Notes: 0..1, how useful lately (votes, opens and recalls, fading over time). */
  relevance: number;
}

export interface MemoryStateDto {
  memories: MemoryDto[];
  lastRun: [number, string | null] | null;
  learning: number;
  /** Memories that say the same thing are being merged right now. */
  tidying: boolean;
  /** When memory was last tidied on this PC (Unix seconds). */
  lastTidy: number | null;
}

export interface SyncCounts {
  memories: number;
  notes: number;
  missions: number;
}

/** What the last sync did. */
export interface SyncReport {
  /** Unix seconds. */
  at: number;
  /** Memories, notes and missions added or changed on this PC. */
  pulled: number;
  /** Removed on this PC (removed elsewhere, or combined). */
  removed: number;
  /** Files added, changed or removed in the repository. */
  pushed: number;
  /** Duplicates found by comparing text. */
  combined: number;
  /** Things both PCs changed, settled by rules. */
  conflicts: number;
  /** Memories the AI combined or retired. */
  tidied: number;
  /** Changes the AI left in the Memory review inbox. */
  review: number;
  /** Anything the user should know: files left out, items skipped, an AI step that didn't run. */
  notes: string[];
}

/** Something sync is waiting on the user for (answer it with `syncAnswer`). */
export type SyncPending =
  /** The repository is public: `public` goes ahead anyway, `cancel` gives up. */
  | { kind: 'public'; repo: string }
  /** The repository and this PC both hold data: `merge` (with AI), `replace` (take the repository's), or `cancel`. */
  | { kind: 'merge'; repo: string; remote: SyncCounts; local: SyncCounts; from: string | null; at: number | null }
  /**
   * Most of what was synced is gone from one side: `here` of it from the repository (this PC would
   * remove it too), `there` of it from this PC (the repository would lose it), out of `known`.
   * `keep` puts it back, `remove` goes ahead, `cancel` leaves it for now.
   */
  | { kind: 'removals'; repo: string; here: number; there: number; known: number };

/** GitHub sync (Rust `SyncDto`). */
export interface SyncDto {
  /** Git is installed (sync runs it). */
  git: boolean;
  /** `owner/name`, once a repository is chosen. */
  repo: string | null;
  url: string | null;
  /** Who Graysense signs in to GitHub as, like "GitHub CLI (octocat)". */
  account: string | null;
  /** This PC's name as it appears in commits. */
  device: string;
  phase: 'idle' | 'connecting' | 'fetching' | 'merging' | 'reconciling' | 'pushing';
  busy: boolean;
  /** Unix seconds. */
  lastSync: number | null;
  lastError: string | null;
  report: SyncReport | null;
  pending: SyncPending | null;
  /** Sync in the background. */
  auto: boolean;
  /** Keep the files attached to notes in the repository too. */
  files: boolean;
  settings: boolean;
  missions: boolean;
  /** This PC has changes the repository doesn't have yet. */
  changes: boolean;
}

/** A Rust `Result` as serde writes it. */
export type Result<T> = { Ok: T } | { Err: string };

export interface McpServerDto {
  name: string;
  enabled: boolean;
  source: string;
  plugin: string | null;
  config: any;
  status: string | null;
  error: string | null;
}

export interface McpToolDto {
  name: string;
  description: string | null;
  hasUi: boolean;
}

export interface McpDto {
  loading: boolean;
  servers: Result<McpServerDto[]> | null;
  liveBay: BayId | null;
  tools: [string, Result<McpToolDto[]>][];
}

export interface PluginDto {
  name: string;
  marketplace: string;
  version: string | null;
  description: string | null;
  enabled: boolean;
}

export interface MarketDto {
  name: string;
  source: string;
  isDefault: boolean;
}

export interface MarketPluginDto {
  name: string;
  description: string | null;
}

export interface PluginsDto {
  installed: Result<PluginDto[]> | null;
  markets: Result<MarketDto[]> | null;
  browse: [string, Result<MarketPluginDto[]>][];
}

export type ModelCategory = 'powerful' | 'versatile' | 'lightweight';

export interface ModelDto {
  id: string;
  name: string;
  multiplier: number | null;
  category: ModelCategory | null;
  /** Thinking effort levels the model offers, least to most (empty: no setting). */
  efforts: string[];
  defaultEffort: string | null;
  /** Context window sizes the model offers, standard first (empty: it has one size). */
  contexts: ContextSize[];
}

export interface ContextSize {
  /** "default" or "long_context". */
  tier: string;
  /** Prompt tokens it holds, when known. */
  tokens: number | null;
  /** Tokens cost more than in the standard window. */
  pricier: boolean;
}

/** What stands between you and Copilot. */
export interface SetupDto {
  /** missing: the Copilot runtime isn't on this PC; signedOut; failed: anything else. */
  kind: 'missing' | 'signedOut' | 'failed';
  /** What Copilot said, for the details. */
  detail: string;
  /** Trying again now. */
  checking: boolean;
}

export interface AccountDto {
  login: string;
  /** The GitHub host (https://github.com, or an enterprise one). */
  host: string;
}

export interface AppDto {
  /** The model sessions start with when none is chosen, once known. */
  runtimeModel: string | null;
  client: 'idle' | 'connecting' | 'ready' | 'failed';
  clientError: string | null;
  /** What has to be set up before Copilot can be used (the setup card); null when nothing. */
  setup: SetupDto | null;
  /** Who Copilot works as, once it says. */
  account: AccountDto | null;
  /** Messages kept to send again. */
  prompts?: SavedPrompt[];
  /** Named sets of sessions and terminals to open again. */
  workspaces?: { name: string; bays: number }[];
  copyRevision?: number;
  models: ModelDto[];
  focused: BayId | null;
  maximized: boolean;
  /** The sessions shown side by side, in order (empty: one at a time). */
  split: BayId[];
  version: string;
  sessionsRoot: string;
  defaultDir: string;
  home: string;
  configDir: string;
  search: { building: boolean; built: boolean; sessions: number; files: number };
  /** The user's premium allowance; null when the runtime can't say. */
  quota: QuotaDto | null;
}

export interface QuotaDto {
  entitlement: number;
  used: number;
  remainingPercent: number;
  unlimited: boolean;
  overage: number;
  resetDate: string | null;
}

export interface UpdateStatus {
  version: string;
  phase: 'unsupported' | 'idle' | 'checking' | 'upToDate' | 'available' | 'downloading' | 'ready' | 'applying' | 'failed';
  progress: number | null;
  error: string | null;
  nextVersion: string | null;
  nextNotes: string | null;
  checked: number | null;
  via: string | null;
  notesUrl: string;
}

export interface StatsDto {
  cpu: number;
  memUsed: number;
  memTotal: number;
  appMem: number;
  /** How long the numbers below cover (ms). */
  windowMs: number;
  /** Updates the core sent the window (counted while the performance HUD is on). */
  updates: number;
  /** Their size as JSON. */
  uiBytes: number;
  /** The slowest flush (ms). */
  flushMaxMs: number;
  /** The longest the core's lock was held (ms): actions wait that long. */
  lockMaxMs: number;
  /** The longest the window took to paint an update (ms). An older host (Remote) doesn't say. */
  paintMaxMs?: number;
}

export interface LogLineDto {
  bay: BayId;
  level: Level;
  text: string;
  at: number;
}

export interface ToastDto {
  id: number;
  level: Level;
  text: string;
  /** Its button: what it says, and the action it's for (or, for a toast of the page's own, what it does). */
  action: [string, any] | null;
  /** It's about something private: devices this PC is shared with aren't shown it. */
  private?: boolean;
}

export type ThemeId = 'system' | 'graphite' | 'paper';
export type PanelId = 'missions' | 'sessions' | 'memory' | 'mcp' | 'plugins' | 'prompts' | 'skills' | 'settings';
export type LayoutId = 'grid' | 'focus' | 'columns' | 'rows';
export type ChatText = 'compact' | 'default' | 'large';

/** Settings, under the keys `setSettings` takes (the same keys agents use in `graysense_settings`). */
export interface Settings {
  theme: ThemeId;
  terminal_font_size: number;
  layout: LayoutId;
  /** The page open in the main area in place of the sessions. */
  side_panel: PanelId | 'hidden';
  /** The sidebar shows as a narrow rail of icons. */
  sidebar_collapsed: boolean;
  sidebar_width: number;
  show_cli_sessions: boolean;
  show_reasoning: boolean;
  smooth_streaming: boolean;
  /** Size of the text in conversations. */
  chat_text: ChatText;
  show_tips: boolean;
  cursor_blink: boolean;
  shell_integration: boolean;
  performance_hud: boolean;
  desktop_notifications: boolean;
  zoom: number;
  /** A key that brings Graysense to the front from any app; null: none. */
  summon_key: string | null;
  default_model: string | null;
  default_effort: string | null;
  default_context: string | null;
  default_auto_approve: boolean;
  track_file_changes: boolean;
  shell: string | null;
  sessions_folder: string;
  session_folders: boolean;
  auto_update: boolean;
  /** Copilot files and tags what agents add to the mission board. A PC on a version before 0.22 doesn't say. */
  organize_missions?: boolean;
  'memory.enabled': boolean;
  'memory.learn': boolean;
  'memory.share': boolean;
  'memory.review_all': boolean;
  'memory.learning_model': string | null;
  'memory.tidy': boolean;
  /** Projects (memory keys) Graysense doesn't learn from. */
  'memory.no_learn_projects': string[];
  recent_dirs: string[];
}

/** The fields of a bay (and of its agent) that changed. */
export type BayPatch = Partial<Omit<BayDto, 'agent'>> & { id: BayId; agent?: Partial<AgentDto> | null };

/** A session's subagents that came or changed (all of them when `all`), oldest first. */
export interface SubagentsPatch {
  bay: BayId;
  all: boolean;
  list: SubagentDto[];
}

export interface UiUpdate {
  seq: number;
  full: boolean;
  app?: AppDto;
  settings?: Settings;
  bays?: BayDto[];
  /** What changed of the bays that did, when the set of bays didn't (`bays` is then left out). */
  bayChanges?: BayPatch[];
  transcripts?: TranscriptPatch[];
  subagents?: SubagentsPatch[];
  missions?: MissionDto[];
  organizer?: OrganizerDto;
  sessions?: SessionsDto;
  memory?: MemoryStateDto;
  sync?: SyncDto;
  mcp?: McpDto;
  plugins?: PluginsDto;
  update?: UpdateStatus;
  stats?: StatsDto;
  activity?: LogLineDto[];
  toasts?: ToastDto[];
  /** Text for message boxes (a message taken back to change). */
  fills?: { bay: BayId; text: string }[];
}

export interface SearchHit {
  kind: 'session' | 'file';
  sessionId: string | null;
  path: string | null;
  title: string;
  location: string;
  modified: number;
  snippet: string;
  snippetRanges: [number, number][];
  titleRanges: [number, number][];
  line: number | null;
}

export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modified: number;
}

export interface SessionFile {
  text: string;
  revision: string | null;
  readOnly: string | null;
}

export interface TerminalShell {
  id: string;
  name: string;
  path: string;
  default: boolean;
}

export interface TerminalInfo {
  id: string;
  shellId: string;
  shellName: string;
  cwd: string;
  pid: number | null;
  windowsBuild: number | null;
}

/** `entered`: a command was entered by the core (Run in terminal), not typed here. */
export type TerminalEvent = { kind: 'output'; data: string } | { kind: 'entered' } | { kind: 'exit'; code: number | null };

/** An answer to a prompt in a transcript (Rust `Reply`). */
export type Reply =
  | { kind: 'permission'; decision: 'once' | 'session' | 'reject'; feedback?: string | null }
  | { kind: 'ask'; answer: string; freeform: boolean }
  | { kind: 'elicit'; action: 'accept' | 'decline' | 'cancel'; content?: any }
  | { kind: 'plan'; approved: boolean; action?: string | null; feedback?: string | null }
  | { kind: 'switch'; choice: 'yes' | 'always' | 'no' };

export type RemoteReply =
  | { kind: 'permission'; decision: 'once' | 'reject'; feedback?: string }
  | Extract<Reply, { kind: 'ask' }>
  | { kind: 'elicit'; action: 'accept' | 'decline'; content?: Record<string, unknown> };

/** Everything the core can do (Rust `Action`). */
/** What closing Graysense, or restarting it, would stop. */
export interface AtStake {
  /** Sessions whose agent hasn't finished (they carry on when it's back). */
  agents: number;
  /** Terminals running something. */
  commands: number;
}

export type Action =
  | { type: 'newSession'; prompt?: string | null; incognito?: boolean }
  /** `worktree`: the session gets a worktree of its own, made from `dir`'s repository. */
  | { type: 'newAgent'; dir: string; prompt?: string | null; worktree?: boolean }
  /** `command`: run it once the shell is ready, as if typed. `owner`: the session it's the terminal of (in its drawer). */
  | { type: 'newShell'; dir?: string | null; shell?: string | null; command?: string; owner?: BayId | null }
  | { type: 'worktreeTerminal'; bay: BayId; replace?: BayId; standalone?: boolean }
  /** A session's own terminal becomes a terminal of its own, in front. */
  | { type: 'shellDetach'; bay: BayId }
  | { type: 'focusBay'; bay: BayId }
  /** Show `bay` beside the session in front (it's then in front). */
  | { type: 'splitOpen'; bay: BayId }
  /** Take `bay` out of the side-by-side view (it stays open). */
  | { type: 'splitClose'; bay: BayId }
  /** Try Copilot again (the setup card). */
  | { type: 'clientRetry' }
  | { type: 'clientLogin' }
  /** `worktree`: keep the session's worktree, discard it (and its branch), or (left out) remove it only if nothing was done in it. */
  | { type: 'closeBay'; bay: BayId; worktree?: 'keep' | 'discard' }
  | { type: 'maximizeBay'; bay: BayId }
  | { type: 'moveBay'; bay: BayId; to: number }
  | { type: 'shellTitle'; bay: BayId; title: string }
  /** The folder a terminal's shell is in now (shell integration). */
  | { type: 'shellCwd'; bay: BayId; dir: string }
  /** rom: null goes back to the latest items. */
  | { type: 'transcriptWindow'; bay: BayId; from: number | null }
  /** `queue`: if the agent is mid-turn, wait for the turn to end instead of steering it. */
  | { type: 'send'; bay: BayId; text: string; queue?: boolean }
  | { type: 'remoteNewSession'; folder: BayId | null }
  | { type: 'remoteSend'; bay: BayId; text: string }
  | { type: 'remoteReply'; bay: BayId; requestId: string; reply: Reply }
  | { type: 'abort'; bay: BayId }
  | { type: 'subagentShow'; bay: BayId; agent: string }
  | { type: 'subagentStop'; bay: BayId; agent: string }
  | { type: 'setModel'; bay: BayId; model: string; effort?: string | null; context?: string | null }
  | { type: 'setMode'; bay: BayId; mode: string }
  /** Move an agent to another folder (a session that hasn't started yet starts there). */
  | { type: 'changeFolder'; bay: BayId; dir: string }
  | { type: 'rename'; bay: BayId; name: string }
  | { type: 'attach'; bay: BayId; paths: string[] }
  | { type: 'detach'; bay: BayId; path: string }
  | { type: 'setAutoApprove'; bay: BayId; on: boolean }
  /** Work as one of the session's custom agents (no gent: none). */
  | { type: 'selectAgent'; bay: BayId; agent?: string | null }
  | { type: 'promptSave'; id?: number; name: string; text: string }
  | { type: 'promptDelete'; id: number }
  | { type: 'workspaceSave'; name: string }
  /** `replace`: close what's open first (`confirmed`: even with agents working). */
  | { type: 'workspaceOpen'; name: string; replace?: boolean; confirmed?: boolean }
  | { type: 'workspaceRename'; name: string; to: string }
  | { type: 'workspaceDelete'; name: string }
  /** Send a message to 2–4 models, each in a copy of the session (`worktrees`: each in a worktree of its own). */
  | { type: 'compare'; bay: BayId; text: string; models: string[]; worktrees?: boolean }
  | { type: 'compareKeep'; bay: BayId }
  | { type: 'compareEnd'; bay: BayId }
  | { type: 'inRepo'; path: string }
  | { type: 'queueRemove'; bay: BayId; key: number }
  | { type: 'queueEdit'; bay: BayId; key: number }
  | { type: 'queueSendNow'; bay: BayId; key: number }
  | { type: 'clearTranscript'; bay: BayId }
  /** Rewind the conversation to the message at `index` (confirmed with `rewindConfirm`). */
  | { type: 'rewindStart'; bay: BayId; index: number; then: 'undo' | 'edit' | 'retry'; model?: string | null; eventId?: string }
  | { type: 'rewindConfirm'; bay: BayId; restoreFiles: boolean; text?: string | null; requestId?: string }
  | { type: 'rewindCancel'; bay: BayId; requestId?: string }
  | { type: 'fork'; bay: BayId; index?: number; worktree?: boolean }
  /** Merge the session's worktree branch into the branch it came from; `close`: then close the session and remove the worktree. */
  | { type: 'worktreeMerge'; bay: BayId; message?: string; close?: boolean }
  /** Push the session's worktree branch and open the page for a pull request. */
  | { type: 'worktreePublish'; bay: BayId; message?: string }
  /** Start a session that hasn't had a message over in a worktree of its own; returns the new bay. */
  | { type: 'startInWorktree'; bay: BayId }
  | { type: 'openWorktree'; path: string; id: string }
  | { type: 'handoffDismiss'; bay: BayId; complete?: boolean }
  | { type: 'reply'; bay: BayId; index: number; reply: Reply }
  | { type: 'forgetMemories'; bay: BayId; index: number }
  | { type: 'closeCanvas'; bay: BayId; instance: string }
  | { type: 'canvasCheck'; bay: BayId; instance: string; index: number; done: boolean }
  | { type: 'canvasDraft'; bay: BayId; instance: string }
  | { type: 'closeApp'; bay: BayId; view: number }
  | { type: 'appCallTool'; view: number; reqId: any; tool: string; args?: any }
  | { type: 'appReadResource'; view: number; reqId: any; uri: string }
  | { type: 'appMessage'; view: number; text: string }
  | { type: 'learnNow'; bay: BayId }
  | { type: 'openPath'; path: string }
  | { type: 'revealPath'; path: string }
  | { type: 'openInVsCode'; path: string; line?: number }
  | { type: 'resumeSession'; id: string; handoff?: boolean }
  | { type: 'renameSession'; id: string; name: string }
  | { type: 'pinSession'; id: string; pinned: boolean }
  | { type: 'deleteSession'; id: string }
  | { type: 'refreshSessions' }
  | { type: 'missionAdd'; text: string }
  /** `over`: what it may say now, by the fields that are written in (as `textKey`s). Answers false, and
   * changes nothing, if it says something else. */
  | { type: 'missionEdit'; id: number; title: string; notes: string; over?: { title?: number[]; notes?: number[] } }
  | { type: 'missionStatus'; id: number; status: MissionStatus }
  /** Right before the mission `before` (null: after them all), in the column of `status` if that's another. */
  | { type: 'missionMove'; id: number; status?: MissionStatus; before: number | null }
  | { type: 'missionRemove'; id: number }
  | { type: 'missionUndoRemove' }
  | { type: 'missionSetDir'; id: number; dir: string | null }
  | { type: 'missionSetTags'; id: number; tags: string[] }
  /** Put a tag on, or take it off. */
  | { type: 'missionTag'; id: number; tag: string; on: boolean }
  /** Have Copilot file and tag missions, and find the ones that are the same work. */
  | { type: 'missionsOrganize' }
  /** Take back what organizing, combining or an agent did. */
  | { type: 'missionsUndo'; id: number }
  /** What organizing did has been read. */
  | { type: 'missionsSeen'; id: number }
  /** Make one of several ideas (the first stays). `same`: the suggestion this answers. Answers with its id. */
  | { type: 'missionsCombine'; ids: number[]; title: string; same?: number }
  /** The missions of a suggestion are different work. */
  | { type: 'missionsKeepApart'; same: number }
  | { type: 'missionLaunch'; id: number; worktree?: boolean }
  /** Answers with the session it opened and the text for its message box. */
  | { type: 'missionDraft'; id: number }
  | { type: 'missionDelegate'; id: number; bay: BayId }
  | { type: 'memoryAdd'; text: string; kind: MemoryKind; project: string | null }
  | { type: 'memoryEdit'; id: number; text: string; kind: MemoryKind; project: string | null }
  | { type: 'memoryPin'; id: number; pinned: boolean }
  | { type: 'memoryArchive'; id: number }
  | { type: 'memoryFlag'; id: number }
  | { type: 'memoryRestore'; id: number }
  | { type: 'memoryPurge'; id: number }
  | { type: 'memoryAccept'; id: number }
  | { type: 'memoryDismiss'; id: number }
  | { type: 'memoryAcceptAll'; ids: number[] }
  | { type: 'memoryClearAll' }
  | { type: 'memoryExport'; path: string; markdown: boolean }
  | { type: 'memoryImport'; path: string }
  /** Merge memories that say the same thing, now. */
  | { type: 'memoryTidy' }
  /** Connect to a repository (`owner/name` or its github.com address), or with `create` make a new private one named `repo`. */
  | { type: 'syncConnect'; repo: string; create: boolean }
  /** Answer what sync is waiting on (`SyncDto.pending`). */
  | { type: 'syncAnswer'; choice: 'merge' | 'replace' | 'public' | 'keep' | 'remove' | 'cancel' }
  | { type: 'syncNow' }
  | { type: 'syncDisconnect' }
  | { type: 'syncOptions'; auto?: boolean; files?: boolean; settings?: boolean; missions?: boolean }
  | { type: 'noteAdd'; text: string; files?: string[]; links?: string[]; project?: string | null; session?: string | null; title?: string | null }
  | { type: 'noteAttach'; id: number; files?: string[]; links?: string[] }
  | { type: 'noteDetach'; id: number; index: number }
  | { type: 'noteVote'; id: number; delta: 1 | -1 }
  | { type: 'noteOpen'; id: number; index: number }
  | { type: 'noteReveal'; id: number; index: number }
  | { type: 'noteTouched'; id: number }
  | { type: 'noteAsk'; question: string; ids: number[] }
  | { type: 'setSettings'; changes: Partial<Record<keyof Settings, any>> }
  | { type: 'setSide'; panel: PanelId | 'hidden' | null }
  | { type: 'windowVisible'; visible: boolean }
  | { type: 'mcpRefresh' }
  | { type: 'mcpSave'; name: string; config: any; update: boolean }
  | { type: 'mcpRemove'; name: string }
  | { type: 'mcpSetEnabled'; name: string; enabled: boolean }
  | { type: 'mcpTools'; server: string }
  | { type: 'mcpRestart'; server: string }
  | { type: 'mcpStop'; server: string }
  | { type: 'mcpStart'; server: string }
  | { type: 'pluginsRefresh' }
  | { type: 'pluginInstall'; source: string }
  | { type: 'pluginUninstall'; name: string }
  | { type: 'pluginSetEnabled'; name: string; enabled: boolean }
  | { type: 'pluginUpdate'; name: string }
  | { type: 'pluginUpdateAll' }
  | { type: 'marketAdd'; source: string }
  | { type: 'marketRemove'; name: string }
  | { type: 'marketBrowse'; market: string }
  | { type: 'updateCheck' }
  | { type: 'updateDownload' }
  | { type: 'updateRestart'; confirmed: boolean }
  | { type: 'searchRefresh' };
