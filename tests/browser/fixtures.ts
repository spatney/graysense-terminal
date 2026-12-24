import type { AgentDto, AppDto, BayDto, ItemDto, ModelDto, Settings, StatusDto, SubagentDto, UiUpdate } from '../../src/lib/types';

// What the core would tell the page.

const HOME = 'C:\\Users\\me';
/** A fixed "now", so times read the same in every run. */
export const NOW = Date.UTC(2026, 11, 1, 9);

const models: ModelDto[] = [
  { id: 'opus', name: 'Claude Opus 5.6', multiplier: 5, category: 'powerful', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', contexts: [] },
  { id: 'haiku', name: 'Claude Haiku 4.5', multiplier: 0.33, category: 'lightweight', efforts: [], defaultEffort: null, contexts: [] },
];

const app: AppDto = {
  runtimeModel: 'opus', client: 'ready', clientError: null, setup: null, account: { login: 'octocat', host: 'https://github.com' }, prompts: [], workspaces: [], models,
  focused: 1, maximized: false, split: [], version: '1.0.0', sessionsRoot: `${HOME}\\Sessions`, defaultDir: HOME, home: HOME, configDir: `${HOME}\\Graysense`,
  search: { building: false, built: true, sessions: 0, files: 0 }, quota: null,
};

const settings: Settings = {
  theme: 'graphite', terminal_font_size: 13.5, layout: 'grid', side_panel: 'hidden', sidebar_collapsed: false, sidebar_width: 263, show_cli_sessions: false, show_reasoning: true,
  smooth_streaming: true, chat_text: 'default', show_tips: true, cursor_blink: true, shell_integration: true, performance_hud: false, desktop_notifications: true, zoom: 1,
  summon_key: null, default_model: null, default_effort: null, default_context: null, default_auto_approve: false, track_file_changes: true, shell: null, sessions_folder: `${HOME}\\Sessions`,
  session_folders: true, auto_update: true, 'memory.enabled': true, 'memory.learn': true, 'memory.share': true, 'memory.review_all': false, 'memory.learning_model': null, 'memory.tidy': true,
  'memory.no_learn_projects': [], recent_dirs: [],
};

const status = (kind: StatusDto['kind'], label: string, busy: boolean): StatusDto => ({ kind, label, detail: null, busy, attention: false });
export const idle = status('idle', 'Ready', false);
export const booting = status('booting', 'Starting', true);
export const writing = status('streaming', 'Writing', true);

const agent: AgentDto = {
  sessionId: null, agents: [], agent: null, skills: [], usage: [], compare: null, model: 'opus', effort: null, contextTier: null, mode: 'interactive', status: idle, intent: null, name: null,
  deferred: false, incognito: false, tokensIn: 0, tokensOut: 0, context: null, toolCount: 0, turns: 0, changedFiles: [], busySince: null, mission: null, canvases: [], apps: [], attachments: [],
  autoApprove: false, pending: 0, memoryUsed: 0, subagentsActive: 0, project: 'shop', projectKey: 'c:\\code\\shop', sentHistory: [], queued: [], canRewind: false, rewind: null, handoff: null,
  resumable: false, premiumCost: null, worktree: null, inRepo: null, overlap: null,
};

/** An agent session in `C:\code\shop`. */
export const session = (id: number, over: Partial<AgentDto> = {}): BayDto => ({
  id, kind: 'agent', title: `Session ${id}`, cwd: 'C:\\code\\shop', folder: 'shop', shell: null, owner: null, agent: { ...agent, ...over },
});
/** One that has been going: it can be opened again. */
export const going = (id: number, over: Partial<AgentDto> = {}) => session(id, { sessionId: `s${id}`, resumable: true, turns: 1, inRepo: true, ...over });
export const terminal = (id: number): BayDto => ({ id, kind: 'shell', title: 'PowerShell', cwd: 'C:\\code\\shop', folder: 'shop', shell: 'pwsh', owner: null, agent: null });

export const user = (text: string): ItemDto => ({ type: 'user', text, files: [] });
export const said = (text: string, done = true): ItemDto => ({ type: 'assistant', text, done });

export const subagent = (id: string, over: Partial<SubagentDto> = {}): SubagentDto => ({
  id, parent: null, name: id, kind: 'explore', description: `Look into ${id}`, model: 'haiku', effort: null, state: 'done', error: null, asking: false, tools: 3, step: null, target: null,
  tokens: 1200, started: NOW, since: null, took: 65_000, ...over,
});

const sentence = 'The parser reads each line once, keeps the offsets it needs and hands the rest to the writer. ';
const paragraph = (n: number) => `Paragraph ${n}. ${sentence.repeat(1 + (n % 3)).trim()}`;
/** `n` paragraphs of different lengths. */
export const prose = (n: number, from = 1) => Array.from({ length: n }, (_, i) => paragraph(from + i)).join('\n\n');

export interface State {
  bays?: BayDto[];
  app?: Partial<AppDto>;
  settings?: Partial<Settings>;
  transcripts?: Record<number, ItemDto[]>;
  subagents?: Record<number, SubagentDto[]>;
}

/** Everything, for a page that starts. */
export const snapshot = (s: State): UiUpdate => ({
  seq: 1, full: true, app: { ...app, ...s.app }, settings: { ...settings, ...s.settings }, bays: s.bays ?? [], missions: [], sessions: { loaded: true, items: [] },
  transcripts: Object.entries(s.transcripts ?? {}).map(([bay, items]) => ({ bay: +bay, len: items.length, from: 0, items: items.map((x, i) => [i, x] as [number, ItemDto]) })),
  subagents: Object.entries(s.subagents ?? {}).map(([bay, list]) => ({ bay: +bay, all: true, list })),
  memory: { memories: [], lastRun: null, learning: 0, tidying: false, lastTidy: null },
  mcp: { loading: false, servers: { Ok: [] }, liveBay: null, tools: [] }, plugins: { installed: { Ok: [] }, markets: { Ok: [] }, browse: [] },
  sync: {
    git: true, repo: null, url: null, account: null, device: 'PC', phase: 'idle', busy: false, lastSync: null, lastError: null, report: null, pending: null, auto: true, files: true,
    settings: true, missions: true, changes: false,
  },
  update: { version: '1.0.0', phase: 'upToDate', progress: null, error: null, nextVersion: null, nextNotes: null, checked: NOW / 1000, via: null, notesUrl: 'https://example.com/notes' },
  activity: [], toasts: [],
});
