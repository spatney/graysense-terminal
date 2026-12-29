//! The core of Graysense, independent of the UI: agent and terminal bays, sessions, missions,
//! memory, MCP servers, plugins, search and updates. The UI drives it with actions
//! (`actions.rs`) and sees it through `UiUpdate`s (`dto.rs`), sent as the state changes.

pub mod actions;
pub mod board;
pub mod dto;
mod fork;
mod learn;
pub mod organize;
mod overlap;
pub mod pace;
mod panes;
pub mod perf;
mod rewind;
mod syncer;
mod tidy;
mod compare;
mod workspaces;
mod worktrees;

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::agent::backend::{Account, AgentSpec, Backend, Change, ClientState, Cmd, Evt, Setup, MarketInfo, MarketPlugin, McpCmd, McpServerInfo, McpToolInfo, ModelInfo, PluginCmd, PluginInfo, SessionInfo, UiTx};
use crate::agent::{AgentView, AppTab, BayId, CarryOn, Effect, Item, Level, Mode, PermDecision, Since, Status, Unread};
use crate::canvas::CanvasInstance;
use crate::memory::{MemoryStore, Origin, Project, Scope, Source, State as MemoryState};
use crate::missions::{Mission, MissionBoard};
use crate::sessions::{self, SessionIndex};
use crate::settings::{self, Settings, SidePanel};
use crate::sysmon::{self, SysStats};
use crate::terminal::Terminals;
use crate::update::Updater;
use dto::*;

pub use learn::LearnJob;

pub enum BayKind {
    Agent(Box<AgentView>),
    Shell(ShellBay),
}

/// A terminal's one-time startup request, never saved in a workspace.
pub enum ShellCommand {
    Type(String),
    CopilotLogin,
}

pub struct ShellBay {
    pub cwd: PathBuf,
    pub private: bool,
    /// The managed copy at the shell's last reported folder, including standalone terminals.
    pub copy_branch: Option<String>,
    /// The shell it runs (an id from `terminal_shells`), or the default.
    pub shell: Option<String>,
    /// The title the shell set (OSC 0/2), if any.
    pub title: Option<String>,
    pub command: Option<ShellCommand>,
    /// The session it belongs to: it shows under that session and closes with it. None: a terminal of its own.
    pub owner: Option<BayId>,
    /// The session it was opened to run commands from, when it isn't that session's own: more can run in it.
    pub runs_for: Option<BayId>,
}

pub struct Bay {
    pub id: BayId,
    pub kind: BayKind,
}

impl Bay {
    pub fn title(&self) -> String {
        match &self.kind {
            BayKind::Agent(v) => v.display_title(),
            BayKind::Shell(s) => s.title.clone().filter(|t| !t.trim().is_empty()).unwrap_or_else(|| settings::dir_name(&s.cwd)),
        }
    }

    pub fn cwd(&self) -> &Path {
        match &self.kind {
            BayKind::Agent(v) => &v.cwd,
            BayKind::Shell(s) => &s.cwd,
        }
    }
}

/// An MCP App (an interactive UI an MCP tool returned), docked in an agent bay.
pub struct AppView {
    pub id: u64,
    pub bay: BayId,
    pub title: String,
    pub server: String,
    pub tool: String,
    pub tool_call_id: String,
    pub html: String,
    /// The resource's `_meta` (its CSP domains, preferred size…).
    pub meta: Value,
    pub args: Value,
    pub result: Value,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Workspace {
    bays: Vec<SavedBay>,
    focused: usize,
    /// The model the runtime starts sessions with when none is chosen (learned from one that did).
    runtime_model: Option<String>,
    /// The sessions shown side by side, as positions in `bays`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    split: Vec<usize>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind")]
enum SavedBay {
    Agent {
        cwd: String,
        session_id: Option<String>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        incognito: bool,
        /// A new session that hasn't started (it gets its folder with the first message).
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        fresh: bool,
        /// The session's own approval choice (absent in workspaces saved before it was kept).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        auto_approve: Option<bool>,
        /// Copilot was working (or waiting on the user) when Graysense closed: it carries on.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        working: bool,
        /// Messages it hadn't read yet, sent again when the session is back.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        unread: Vec<Unread>,
        /// A new session to get a worktree of its own, made from this repository folder.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        worktree_from: Option<String>,
        /// The mission its first message starts.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mission_due: Option<u64>,
    },
    Shell {
        cwd: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        shell: Option<String>,
        /// The session it belongs to, as its position among the saved bays.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        owner: Option<usize>,
    },
}

/// What Graysense was started (or, with one already running, asked) to open.
pub struct Startup {
    pub restore: bool,
    pub agent: Option<Option<String>>,
    pub shell: bool,
    pub cwd: Option<PathBuf>,
}

impl Startup {
    /// `graysense [DIR] [--agent [PROMPT]] [--shell] [--no-restore]`; relative folders are read
    /// from `cwd`.
    pub fn parse(args: impl IntoIterator<Item = String>, cwd: Option<&Path>) -> Self {
        let mut s = Startup { restore: true, agent: None, shell: false, cwd: None };
        let mut args = args.into_iter().peekable();
        while let Some(a) = args.next() {
            match a.as_str() {
                "--agent" | "-a" => s.agent = Some(args.next_if(|p| !p.starts_with("--"))),
                "--shell" | "-s" => s.shell = true,
                "--no-restore" => s.restore = false,
                other if other.starts_with("--") => {}
                other => {
                    let p = PathBuf::from(other);
                    let p = match (p.is_absolute(), cwd) {
                        (false, Some(base)) => base.join(p),
                        _ => p,
                    };
                    if p.is_dir() {
                        s.cwd = Some(p);
                    }
                }
            }
        }
        s
    }
}

struct McpState {
    loading: bool,
    servers: Option<Result<Vec<McpServerInfo>, String>>,
    live_bay: Option<BayId>,
    tools: Vec<(String, Result<Vec<McpToolInfo>, String>)>,
}

#[derive(Default)]
struct PluginState {
    installed: Option<Result<Vec<PluginInfo>, String>>,
    markets: Option<Result<Vec<MarketInfo>, String>>,
    browse: Vec<(String, Result<Vec<MarketPlugin>, String>)>,
}

struct SearchState {
    index: Arc<crate::search::Index>,
    rx: Option<Receiver<crate::search::Index>>,
    built: Option<Instant>,
}

/// What the last update told the UI, to send only what changed.
#[derive(Default)]
struct Sent {
    app: u64,
    settings: u64,
    bays: SentBays,
    missions: u64,
    organizer: u64,
    sync: u64,
    memory: Option<u64>,
    update: Option<crate::update::UpdateStatus>,
    items: HashMap<BayId, SentItems>,
    subagents: HashMap<BayId, SentSubagents>,
    /// Subagents' conversations that are shown, or were lately (the last asked for at the end).
    threads: Vec<ShownThread>,
    /// The ones since then that the UI can let go of.
    gone: Vec<(BayId, String)>,
    title: String,
}

/// What the UI has of a subagent's conversation.
struct ShownThread {
    bay: BayId,
    agent: String,
    items: SentItems,
    /// The [`crate::agent::Subagent::rev`] it's up to; None until it has all of it.
    rev: Option<u64>,
}

/// How many subagents' conversations the UI holds of each session.
const MAX_THREADS: usize = 12;
/// About how much of a subagent's conversation goes to the UI at a time (bytes): taking in a long
/// one at once would hold up the window.
const THREAD_CHUNK: usize = 384 * 1024;

impl Sent {
    /// The UI wants a subagent's conversation.
    fn show_thread(&mut self, bay: BayId, agent: String) {
        self.gone.retain(|(b, a)| (*b, a) != (bay, &agent));
        let shown = match self.threads.iter().position(|t| t.bay == bay && t.agent == agent) {
            Some(i) => self.threads.remove(i),
            None => {
                let mut items = SentItems::default();
                items.show_from(0);
                ShownThread { bay, agent, items, rev: None }
            }
        };
        self.threads.push(shown);
        if self.threads.iter().filter(|t| t.bay == bay).count() > MAX_THREADS
            && let Some(i) = self.threads.iter().position(|t| t.bay == bay)
        {
            self.gone.push((bay, self.threads.remove(i).agent));
        }
    }

    fn close_bay(&mut self, bay: BayId) {
        self.items.remove(&bay);
        self.subagents.remove(&bay);
        self.threads.retain(|t| t.bay != bay);
        self.gone.retain(|(b, _)| *b != bay);
    }

    /// More of a long conversation is waiting to go out.
    fn has_more(&self) -> bool {
        self.threads.iter().any(|t| t.rev.is_none() && t.items.started())
    }
}

/// Domains that changed without a cheap way to tell.
#[derive(Default)]
struct Dirty {
    sessions: bool,
    memory: bool,
    mcp: bool,
    plugins: bool,
}

/// What a flush hands to the window: the update, replies for MCP Apps, window chores.
#[derive(Default)]
pub struct Outbox {
    pub update: Option<UiUpdate>,
    pub app_replies: Vec<Value>,
    pub title: Option<String>,
    pub attention: bool,
    pub note: Option<crate::notify::Note>,
    pub quit: bool,
}

impl Outbox {
    fn is_empty(&self) -> bool {
        self.update.is_none() && self.app_replies.is_empty() && self.title.is_none() && !self.attention && self.note.is_none() && !self.quit
    }
}

/// Takes flushes to the window one at a time, in the order they were made. Window calls wait
/// for the main thread, so they can't be made under the core's lock; but callers delivering on
/// their own once they let go of it could swap two updates, and the UI drops an update older
/// than one it has applied (and with it whatever only that update carried).
#[derive(Clone)]
pub struct Courier(std::sync::mpsc::Sender<(Outbox, std::sync::mpsc::Sender<()>)>);

impl Courier {
    pub fn start(app: AppHandle) -> Self {
        let (tx, rx) = channel::<(Outbox, std::sync::mpsc::Sender<()>)>();
        let spawned = std::thread::Builder::new().name("graysense-deliver".into()).spawn(move || {
            for (out, done) in rx {
                deliver(&app, out);
                let _ = done.send(());
            }
        });
        if let Err(e) = spawned {
            tracing::error!("couldn't start the delivery thread: {e}");
        }
        Self(tx)
    }

    fn send(&self, out: Outbox) -> Delivery {
        if out.is_empty() {
            return Delivery(None);
        }
        let (done, delivered) = channel();
        let _ = self.0.send((out, done));
        Delivery(Some(delivered))
    }
}

/// A flush on its way to the window.
#[must_use = "wait for it (without the core's lock) or drop it"]
pub struct Delivery(Option<Receiver<()>>);

impl Delivery {
    /// Block until the window has it. Never call this while holding the core's lock.
    pub fn wait(self) {
        if let Some(rx) = self.0 {
            let _ = rx.recv_timeout(Duration::from_secs(5));
        }
    }
}

pub struct Core {
    rt: Arc<tokio::runtime::Runtime>,
    backend: Backend,
    pub settings: Settings,
    settings_dirty: bool,
    bays: Vec<Bay>,
    focused: Option<BayId>,
    maximized: bool,
    /// The sessions shown side by side (none, or two or more; see [`panes`]).
    split: Vec<BayId>,
    next_bay: BayId,
    missions: MissionBoard,
    /// The last mission deleted, and where it was (for Undo).
    removed_mission: Option<(Mission, usize)>,
    /// Keeping the board in order.
    organizer: organize::Organizer,
    /// What each agent has read of the missions, and when the user last wrote in one.
    missions_read: HashMap<BayId, board::Read>,
    missions_written: HashMap<u64, Instant>,
    memory: Arc<Mutex<MemoryStore>>,
    memory_last_run: Option<(i64, Option<String>)>,
    learn_jobs: HashMap<BayId, LearnJob>,
    learn_backlog: VecDeque<LearnJob>,
    /// GitHub sync: the repository, what the last sync did, and the one in progress.
    sync: syncer::Syncer,
    /// Merging memories that say the same thing.
    tidy: tidy::Tidy,
    session_index: SessionIndex,
    sessions: Vec<SessionInfo>,
    sessions_loaded: bool,
    models: Vec<ModelInfo>,
    client: ClientState,
    mcp: McpState,
    plugins: PluginState,
    apps: Vec<AppView>,
    next_view: u64,
    updater: Updater,
    search: SearchState,
    activity: VecDeque<LogLineDto>,
    activity_new: Vec<LogLineDto>,
    toasts_new: Vec<ToastDto>,
    /// Text for message boxes (a message taken back to change), sent once.
    fills_new: Vec<FillDto>,
    next_toast: u64,
    /// The window has loaded the state: until then toasts wait (and go out with the snapshot).
    ui_connected: bool,
    app_replies: Vec<Value>,
    attention: bool,
    quit: bool,
    /// The window has keyboard focus (set from window events without taking the core's lock).
    pub window_focused: Arc<AtomicBool>,
    /// The window can be seen (not minimized or covered): while it can't, updates come less often.
    pub window_visible: Arc<AtomicBool>,
    /// How the window keeps up with its updates (it says so without taking the core's lock).
    pub pace: Arc<pace::Pace>,
    /// How many sessions' agents haven't finished, for closing the window to ask about.
    pub unfinished: Arc<AtomicUsize>,
    /// The runtime lets queued messages be taken back or sent at once.
    queue_edits: bool,
    /// What has to be set up before Copilot can be used, if anything.
    setup: Option<Setup>,
    /// Copilot is being tried again (see [`Self::retry_setup`]).
    setup_checking: bool,
    /// When setup was last tried again.
    setup_tried: Instant,
    /// Who Copilot works as.
    account: Option<Account>,
    /// The window had keyboard focus at the last tick.
    was_focused: bool,
    /// Messages kept to send again.
    pub prompts: crate::prompts::Prompts,
    /// Named sets of sessions and terminals to open again.
    workspaces: workspaces::Workspaces,
    /// Bays whose conversation is read again because a message was taken back with its turn (said
    /// already, so reading it again says nothing more).
    quiet_resync: HashSet<BayId>,
    dirty: Dirty,
    seq: u64,
    sent: Sent,
    last_ws: String,
    /// Graysense is closing: the workspace was saved as it was, before its sessions shut down.
    exiting: bool,
    last_save: Instant,
    mcp_refresh_at: Option<Instant>,
    sys: Arc<Mutex<SysStats>>,
    last_stats: Instant,
    /// The updates sent to the window, for the performance HUD.
    meter: perf::Meter,
    pub terminals: Terminals,
    courier: Courier,
    /// See [`Workspace::runtime_model`].
    runtime_model: Option<String>,
    /// The user's premium allowance, when the runtime says.
    quota: Option<crate::agent::backend::QuotaInfo>,
    /// When the allowance was last asked for.
    quota_at: Option<Instant>,
    /// A turn ended since: ask again soon.
    quota_stale: bool,
    /// Windows notifications waiting for the next flush.
    os_notes: Vec<crate::notify::Note>,
    /// Git at work on sessions' worktrees.
    worktrees: worktrees::Worktrees,
    /// When the user was last told that an event couldn't be handled.
    stumbled: Option<Instant>,
}

/// How long nothing may change before a flush stops waiting to batch more changes.
const FLUSH_GAP: Duration = Duration::from_millis(40);
/// The same while the window is minimized or covered: nobody sees the updates, so fewer, bigger ones.
const HIDDEN_FLUSH_GAP: Duration = Duration::from_millis(250);
const TICK: Duration = Duration::from_millis(100);
/// How often the performance HUD's numbers go to the window (only while it shows them).
const STATS_EVERY: Duration = Duration::from_secs(2);
/// How long a flood of events can hold the core's lock at a time: the window's actions wait for it.
const EVENTS_AT_ONCE: Duration = Duration::from_millis(15);

impl Core {
    pub fn new(rt: Arc<tokio::runtime::Runtime>, startup: Startup, terminals: Terminals, courier: Courier) -> (Self, Receiver<Evt>) {
        let mut settings = Settings::load();
        // A page (settings, memory…) isn't reopened: the window opens on the sessions.
        settings.side_panel = None;
        crate::memory::set_no_learn(&settings.memory.no_learn);
        let (tx, rx) = channel();
        let backend = Backend::spawn(&rt, UiTx::new(tx));
        backend.send(Cmd::Connect);
        let updater = Updater::new(Arc::new(|| {}), settings.auto_update);
        let missions = MissionBoard::load();
        let mut core = Core {
            rt,
            backend,
            settings,
            settings_dirty: false,
            bays: Vec::new(),
            focused: None,
            maximized: false,
            split: Vec::new(),
            next_bay: 1,
            organizer: organize::Organizer::new(&missions),
            missions_read: HashMap::new(),
            missions_written: HashMap::new(),
            missions,
            removed_mission: None,
            memory: Arc::new(Mutex::new(MemoryStore::load())),
            memory_last_run: None,
            learn_jobs: HashMap::new(),
            learn_backlog: VecDeque::new(),
            sync: syncer::Syncer::new(),
            tidy: tidy::Tidy::new(),
            session_index: SessionIndex::load(),
            sessions: Vec::new(),
            sessions_loaded: false,
            models: Vec::new(),
            client: ClientState::Idle,
            mcp: McpState { loading: false, servers: None, live_bay: None, tools: Vec::new() },
            plugins: PluginState::default(),
            apps: Vec::new(),
            next_view: 1,
            updater,
            search: SearchState { index: Arc::new(crate::search::Index::empty()), rx: None, built: None },
            activity: VecDeque::new(),
            activity_new: Vec::new(),
            toasts_new: Vec::new(),
            fills_new: Vec::new(),
            next_toast: 1,
            ui_connected: false,
            app_replies: Vec::new(),
            attention: false,
            quit: false,
            window_focused: Arc::new(AtomicBool::new(true)),
            window_visible: Arc::new(AtomicBool::new(true)),
            pace: Default::default(),
            unfinished: Default::default(),
            queue_edits: false,
            setup: None,
            setup_checking: false,
            setup_tried: Instant::now(),
            account: None,
            was_focused: true,
            prompts: crate::prompts::Prompts::load(),
            workspaces: workspaces::Workspaces::load(),
            quiet_resync: HashSet::new(),
            dirty: Dirty { sessions: true, memory: true, mcp: true, plugins: true },
            seq: 0,
            sent: Sent::default(),
            last_ws: String::new(),
            exiting: false,
            last_save: Instant::now(),
            mcp_refresh_at: None,
            sys: sysmon::spawn(),
            last_stats: Instant::now() - Duration::from_secs(10),
            meter: perf::Meter::default(),
            terminals,
            courier,
            runtime_model: settings::read_json::<Workspace>(&Self::workspace_path()).and_then(|w| w.runtime_model),
            quota: None,
            quota_at: None,
            quota_stale: false,
            os_notes: Vec::new(),
            worktrees: worktrees::Worktrees::new(),
            stumbled: None,
        };
        crate::memory::set_switches(core.settings.memory.enabled, core.settings.memory.inject);
        core.note_new_version();
        if startup.restore {
            core.restore_workspace();
        }
        core.open_startup(startup);
        core.refresh_side();
        (core, rx)
    }

    /// Open what the command line asked for (also for a second launch handing it over).
    pub fn open_startup(&mut self, startup: Startup) {
        let cwd = startup.cwd.clone();
        if startup.shell {
            let dir = cwd.clone().unwrap_or_else(|| self.settings.default_dir());
            self.new_shell(dir, None, None, None);
        }
        match startup.agent {
            Some(prompt) => match cwd {
                Some(dir) => {
                    self.new_agent(dir, prompt, None, None, false);
                }
                None => {
                    self.new_session(prompt, false);
                }
            },
            None if !startup.shell && startup.cwd.is_some() => {
                self.new_agent(startup.cwd.unwrap(), None, None, None, false);
            }
            None => {}
        }
    }

    // ------------------------------------------------------------------ workspace

    fn workspace_path() -> PathBuf {
        settings::config_dir().join("workspace.json")
    }

    fn restore_workspace(&mut self) {
        let Some(ws) = settings::read_json::<Workspace>(&Self::workspace_path()) else { return };
        let opened = self.open_saved_bays(ws.bays, true);
        self.split = panes::reopened(&ws.split, &opened);
        self.focused = opened.get(ws.focused).copied().flatten().or_else(|| self.bays.get(ws.focused.min(self.bays.len().saturating_sub(1))).map(|b| b.id));
        // A session's own terminal isn't what's in front: its session is.
        if let Some(owner) = self.focused.and_then(|id| self.shell_owner(id)) {
            self.focused = Some(owner);
        }
    }

    /// Open saved sessions and terminals (those whose folders are still there). With `carry_on`,
    /// sessions that were working when Graysense closed pick up where they left off. Returns what
    /// each saved bay opened as, in order (None for one that didn't open).
    fn open_saved_bays(&mut self, bays: Vec<SavedBay>, carry_on: bool) -> Vec<Option<BayId>> {
        let mut opened = Vec::new();
        // Terminals that belong to a session, and where in `bays` that session is.
        let mut owned = Vec::new();
        for b in bays {
            match b {
                SavedBay::Agent { cwd, session_id, incognito, fresh, auto_approve, working, unread, worktree_from, mission_due } => {
                    // A session open already isn't opened twice.
                    if let Some(open) = session_id.as_deref().and_then(|id| self.bay_with_session(id)) {
                        opened.push(Some(open));
                        continue;
                    }
                    let cwd = PathBuf::from(cwd);
                    let resumes = session_id.is_some();
                    let bay = if fresh {
                        match worktree_from.map(PathBuf::from).filter(|d| d.is_dir()) {
                            Some(from) => self.fresh_worktree_session(from, incognito),
                            // Each had a message of its own being written.
                            None if carry_on => self.blank_session(incognito),
                            None => self.new_session(None, incognito),
                        }
                    } else if cwd.is_dir() {
                        self.open_agent(cwd, None, session_id, None, incognito, |_| {})
                    } else {
                        opened.push(None);
                        continue;
                    };
                    opened.push(Some(bay));
                    if let Some(v) = self.agent_mut(bay) {
                        if let Some(on) = auto_approve {
                            v.auto_approve.store(on, Ordering::Relaxed);
                        }
                        v.mission_due = mission_due.filter(|_| carry_on);
                        if carry_on && resumes && (working || !unread.is_empty()) {
                            v.carry_on = Some(CarryOn { working, unread });
                        }
                    }
                    // Only a session left a while ago needs reminding where it was.
                    if resumes {
                        self.offer_handoff(bay, 12 * 3600);
                    }
                }
                SavedBay::Shell { cwd, shell, owner } => {
                    let cwd = PathBuf::from(cwd);
                    if cwd.is_dir() {
                        let bay = self.new_shell(cwd, shell, None, None);
                        if let Some(at) = owner {
                            owned.push((bay, at));
                        }
                        opened.push(Some(bay));
                    } else {
                        opened.push(None);
                    }
                }
            }
        }
        // A session's own terminal goes back under it (or stands alone when the session didn't open).
        for (shell, at) in owned {
            let owner = opened.get(at).copied().flatten().filter(|&id| self.agent(id).is_some_and(|v| v.worktree_from.is_none()));
            self.set_shell_owner(shell, owner);
        }
        opened
    }

    /// The bay with session `id` open, if any.
    fn bay_with_session(&self, id: &str) -> Option<BayId> {
        self.bays.iter().find(|b| matches!(&b.kind, BayKind::Agent(v) if v.session_id.as_deref() == Some(id))).map(|b| b.id)
    }

    fn workspace(&self) -> Workspace {
        let order: Vec<BayId> = self.bays.iter().map(|b| b.id).collect();
        let bays = self
            .bays
            .iter()
            .map(|b| match &b.kind {
                BayKind::Agent(v) => {
                    // Sessions that never got a message aren't saved by the runtime; reopen those fresh.
                    let session_id = v.session_id.clone().filter(|_| v.has_history);
                    let (working, unread) = if session_id.is_some() { v.unfinished() } else { (false, Vec::new()) };
                    SavedBay::Agent {
                        cwd: v.cwd.display().to_string(),
                        session_id,
                        incognito: v.incognito,
                        fresh: v.deferred,
                        auto_approve: Some(v.auto_approve.load(Ordering::Relaxed)),
                        working,
                        unread,
                        worktree_from: v.worktree_from.as_ref().filter(|_| v.deferred).map(|d| d.display().to_string()),
                        mission_due: v.mission_due,
                    }
                }
                BayKind::Shell(s) => SavedBay::Shell { cwd: s.cwd.display().to_string(), shell: s.shell.clone(), owner: s.owner.and_then(|o| order.iter().position(|&id| id == o)) },
            })
            .collect();
        Workspace { bays, focused: self.focused_index().unwrap_or(0), runtime_model: self.runtime_model.clone(), split: panes::indexes(&order, &self.split) }
    }

    /// Persist the open bays whenever they change, so a crash never loses the layout.
    fn save_workspace_if_changed(&mut self) {
        // Sessions shutting down as Graysense closes would read as no longer working.
        if self.exiting {
            return;
        }
        let ws = self.workspace();
        let sig = serde_json::to_string(&ws).unwrap_or_default();
        if sig != self.last_ws && settings::write_json(&Self::workspace_path(), &ws).is_ok() {
            self.last_ws = sig;
        }
    }

    // ------------------------------------------------------------------ bays

    fn alloc_bay(&mut self) -> BayId {
        let id = self.next_bay;
        self.next_bay += 1;
        id
    }

    pub fn bay_index(&self, id: BayId) -> Option<usize> {
        self.bays.iter().position(|b| b.id == id)
    }

    fn focused_index(&self) -> Option<usize> {
        self.focused.and_then(|id| self.bay_index(id))
    }

    pub fn agent_mut(&mut self, id: BayId) -> Option<&mut AgentView> {
        self.bays.iter_mut().find(|b| b.id == id).and_then(|b| match &mut b.kind {
            BayKind::Agent(v) => Some(v.as_mut()),
            _ => None,
        })
    }

    pub fn agent(&self, id: BayId) -> Option<&AgentView> {
        self.bays.iter().find(|b| b.id == id).and_then(|b| match &b.kind {
            BayKind::Agent(v) => Some(v.as_ref()),
            _ => None,
        })
    }

    /// Bring bay `id` to the front. A session's own terminal is part of its session: the session
    /// comes to the front. Maximized is one pane of the side-by-side view, so going anywhere else ends it.
    pub fn focus(&mut self, id: BayId) {
        let id = self.shell_owner(id).unwrap_or(id);
        if self.bay_index(id).is_some() {
            self.focused = Some(id);
            if !self.split.contains(&id) {
                self.maximized = false;
            }
        }
    }

    /// A terminal bay's folder and shell.
    pub fn shell_bay(&self, id: BayId) -> Option<(PathBuf, Option<String>)> {
        self.bays.iter().find(|b| b.id == id).and_then(|b| match &b.kind {
            BayKind::Shell(s) => Some((s.cwd.clone(), s.shell.clone())),
            BayKind::Agent(_) => None,
        })
    }

    /// The command a terminal bay was opened to run, the first time its shell starts.
    pub fn take_shell_command(&mut self, id: BayId) -> Option<ShellCommand> {
        self.bays.iter_mut().find(|b| b.id == id).and_then(|b| match &mut b.kind {
            BayKind::Shell(s) => s.command.take(),
            BayKind::Agent(_) => None,
        })
    }

    /// A new bay, in front (a new one is never in the side-by-side view, so a maximized pane isn't anymore).
    fn push_bay(&mut self, bay: Bay) {
        let id = bay.id;
        self.bays.push(bay);
        self.focused = Some(id);
        self.maximized = false;
        self.dirty.sessions = true;
    }

    /// A new agent working in `cwd` (or a past session reopened, `resume`). A new one says when
    /// other agents are changing files there.
    pub fn new_agent(&mut self, cwd: PathBuf, prompt: Option<String>, resume: Option<String>, mission: Option<u64>, incognito: bool) -> BayId {
        let new = resume.is_none();
        let bay = self.open_agent(cwd, prompt, resume, mission, incognito, |_| {});
        if new {
            self.note_overlap(bay);
        }
        bay
    }

    /// [`Core::new_agent`], with `setup` choosing more for the session before it starts.
    fn open_agent(&mut self, cwd: PathBuf, prompt: Option<String>, resume: Option<String>, mission: Option<u64>, incognito: bool, setup: impl FnOnce(&mut AgentView)) -> BayId {
        let id = self.alloc_bay();
        let mut view = AgentView::new(id, cwd.clone(), Mode::Interactive);
        view.auto_approve.store(resume.is_none() && self.settings.default_auto_approve, Ordering::Relaxed);
        view.project = self.project_for(&cwd);
        view.mission = mission;
        view.session_id = resume.clone();
        view.incognito = incognito;
        if resume.is_none() {
            view.context_tier = self.settings.default_context.clone();
        }
        if let Some(meta) = resume.as_deref().and_then(|r| self.session_index.get(r)) {
            view.name = meta.name.clone();
            view.title = meta.auto_name.clone();
        }
        if resume.is_some() {
            view.has_history = true;
            view.notice(Level::Info, "Resuming session…");
            // Resumed history was already read when it happened.
            view.learn_cursor = usize::MAX;
        }
        if let Some(p) = &prompt {
            view.title = Some(p.clone());
            view.echo_user(p);
            capture_explicit_memory(&self.memory, self.settings.memory.enabled, &mut view, p);
        }
        setup(&mut view);
        let first = prompt.as_deref().map(sessions::short_title);
        let spec = self.agent_spec(&view, prompt, Vec::new(), resume);
        self.backend.send(Cmd::Create { bay: id, spec });
        if let Some(name) = first {
            self.backend.send(Cmd::NameSession { bay: id, name, user: false });
        }
        self.push_bay(Bay { id, kind: BayKind::Agent(Box::new(view)) });
        self.remember_dir(&cwd);
        if self.models.is_empty() {
            self.backend.send(Cmd::ListModels);
        }
        id
    }

    /// Offer `dir` among the recent folders (session folders and worktrees aren't: there are too
    /// many of them).
    fn remember_dir(&mut self, dir: &Path) {
        if !sessions::is_under(dir, &self.settings.sessions_root()) && crate::worktree::detect(dir).is_none() {
            self.settings.push_recent_dir(dir);
            self.settings_dirty = true;
        }
    }

    /// Drop a folder that's gone from the recent ones.
    fn forget_dir(&mut self, dir: &Path) {
        if self.settings.forget_recent_dir(dir) {
            self.settings_dirty = true;
        }
    }

    /// Move an agent to another folder. A session that hasn't started yet starts there instead of
    /// in a new session folder; a running one moves once the runtime agrees ([`Evt::CwdChanged`]),
    /// which re-anchors its tools, permissions and instructions to the folder.
    pub fn change_folder(&mut self, bay: BayId, dir: PathBuf) -> Result<(), String> {
        let project = self.project_for(&dir);
        let v = self.agent(bay).ok_or("That agent is closed.")?;
        if v.worktree_busy.is_some() {
            return Err("Wait for what's being done to the session's worktree to finish first.".into());
        }
        if v.deferred {
            let v = self.agent_mut(bay).ok_or("That agent is closed.")?;
            v.deferred = false;
            v.worktree_from = None;
            v.worktree = crate::worktree::detect(&dir);
            v.cwd = dir.clone();
            v.project = project;
            v.status = Status::Booting;
            let v = self.agent(bay).ok_or("That agent is closed.")?;
            let spec = self.agent_spec(v, None, Vec::new(), None);
            self.backend.send(Cmd::Create { bay, spec });
            self.remember_dir(&dir);
            if self.models.is_empty() {
                self.backend.send(Cmd::ListModels);
            }
            self.note_overlap(bay);
            return Ok(());
        }
        if crate::memory::project_key(&v.cwd) == crate::memory::project_key(&dir) {
            return Ok(());
        }
        // A session that's still starting moves before any work, unless a first message is
        // already on its way (it would run first, in the old folder).
        let idle_start = v.status == Status::Booting && !v.items.iter().any(|i| matches!(i, Item::User { .. }));
        if !idle_start && (v.status.is_busy() || v.status.needs_attention()) {
            return Err("Wait for the agent to finish (or stop it) before moving it to another folder.".into());
        }
        self.backend.send(Cmd::SetCwd { bay, dir, project });
        Ok(())
    }

    /// A new session the way the user set it up: in its own folder under the sessions folder
    /// (named after its first message), or in the last folder used.
    pub fn new_session(&mut self, prompt: Option<String>, incognito: bool) -> BayId {
        if !self.settings.session_folders {
            let dir = self.settings.default_dir();
            return self.new_agent(dir, prompt, None, None, incognito);
        }
        if let Some(p) = prompt {
            let dir = self.create_session_folder(&p);
            return self.new_agent(dir, Some(p), None, None, incognito);
        }
        // An empty new session is already open: go to it rather than adding another.
        let blank = self.bays.iter().find_map(|b| match &b.kind {
            BayKind::Agent(v) if v.deferred && v.worktree_from.is_none() && v.items.is_empty() && v.attachments.is_empty() && v.mission_due.is_none() && v.incognito == incognito => Some(b.id),
            _ => None,
        });
        if let Some(id) = blank {
            self.focus(id);
            return id;
        }
        self.blank_session(incognito)
    }

    /// A new session without a message, whether or not there's an empty one open.
    fn blank_session(&mut self, incognito: bool) -> BayId {
        if !self.settings.session_folders {
            let dir = self.settings.default_dir();
            return self.new_agent(dir, None, None, None, incognito);
        }
        // Nothing to name it after yet: the folder and Copilot session start with the first message.
        let id = self.alloc_bay();
        let root = self.settings.sessions_root();
        let mut view = AgentView::new(id, root.clone(), Mode::Interactive);
        view.auto_approve.store(self.settings.default_auto_approve, Ordering::Relaxed);
        view.project = self.project_for(&root);
        view.deferred = true;
        view.incognito = incognito;
        view.status = Status::Idle;
        view.model = self.settings.default_model.clone();
        view.effort = self.settings.default_effort.clone();
        view.context_tier = self.settings.default_context.clone();
        self.push_bay(Bay { id, kind: BayKind::Agent(Box::new(view)) });
        if self.models.is_empty() {
            self.backend.send(Cmd::ListModels);
        }
        id
    }

    fn create_session_folder(&mut self, first_message: &str) -> PathBuf {
        let root = self.settings.sessions_root();
        match sessions::create_folder(&root, &sessions::short_title(first_message)) {
            Ok(dir) => dir,
            Err(e) => {
                self.toast(Level::Error, format!("Couldn't create a folder in {}: {e}", settings::short_path(&root)));
                self.settings.default_dir()
            }
        }
    }

    /// The first message of a deferred session: create its folder, then start it with the message.
    fn start_deferred(&mut self, bay: BayId, text: String) {
        self.start_deferred_as(bay, text.clone(), text);
    }

    /// Like [`Self::start_deferred`], showing `shown` while sending `sent` (which can carry more context).
    fn start_deferred_as(&mut self, bay: BayId, shown: String, sent: String) {
        if self.agent(bay).is_some_and(|v| v.worktree_from.is_some()) {
            self.start_in_worktree(bay, shown, sent);
            return;
        }
        let text = shown;
        let dir = self.create_session_folder(&text);
        let project = self.project_for(&dir);
        let enabled = self.settings.memory.enabled;
        let memory = self.memory.clone();
        let Some(view) = self.agent_mut(bay) else { return };
        let files = std::mem::take(&mut view.attachments);
        view.granted.lock().extend(files.iter().cloned());
        view.cwd = dir;
        view.project = project;
        view.deferred = false;
        view.status = Status::Booting;
        view.title = Some(text.clone());
        let shown = files.iter().map(|p| p.display().to_string()).collect();
        view.echo_user_shown(&text, &sent, shown, false);
        capture_explicit_memory(&memory, enabled, view, &text);
        let (name, user) = (view.name.clone().unwrap_or_else(|| sessions::short_title(&text)), view.name.is_some());
        let Some(view) = self.agent(bay) else { return };
        let spec = self.agent_spec(view, Some(sent), files, None);
        self.backend.send(Cmd::Create { bay, spec });
        self.backend.send(Cmd::NameSession { bay, name, user });
    }

    /// Memory scope for a folder: every session folder shares the sessions folder's scope. A
    /// folder that's a clone of a repository claims the memories synced from that repository.
    fn project_for(&self, dir: &Path) -> Project {
        let root = self.settings.sessions_root();
        let project = Project::for_dir(if sessions::is_under(dir, &root) { &root } else { dir });
        if let Some(remote) = crate::sync::projects::git_remote(&project.root) {
            self.memory.lock().adopt_project(&remote, &project.key);
        }
        project
    }

    fn agent_spec(&self, view: &AgentView, prompt: Option<String>, files: Vec<PathBuf>, resume: Option<String>) -> AgentSpec {
        let memory = (self.settings.memory.enabled && !view.incognito).then(|| crate::agent::backend::AgentMemory::new(self.memory.clone(), view.project.clone()));
        // Choices made before the session existed (a deferred one) carry over.
        let model = view.model.clone().or_else(|| self.settings.default_model.clone());
        let effort = self.effort_for(model.as_deref().or(self.runtime_model.as_deref()), view.effort.clone().or_else(|| self.settings.default_effort.clone()));
        // New views start with the default window, so "Auto" chosen for this one session stays Auto.
        let context_tier = self.tier_for(model.as_deref().or(self.runtime_model.as_deref()), view.context_tier.clone());
        AgentSpec {
            cwd: view.cwd.clone(),
            model,
            effort,
            context_tier,
            mode: view.mode,
            prompt,
            files,
            auto_approve: view.auto_approve.clone(),
            resume,
            granted: view.granted.clone(),
            memory,
            track_files: self.settings.track_file_changes,
            instructions: view.worktree.as_ref().map(crate::worktree::instructions),
        }
    }

    /// The reasoning effort to ask model for: the one wanted when the model offers it, else the
    /// model's default. None (the runtime decides) for models without the setting, or unknown ones.
    pub fn effort_for(&self, model: Option<&str>, wanted: Option<String>) -> Option<String> {
        effort_for(&self.models, model, wanted)
    }

    /// The context window tier to ask model for: the one wanted when the model offers it, else
    /// None (the model's usual window).
    pub fn tier_for(&self, model: Option<&str>, wanted: Option<String>) -> Option<String> {
        tier_for(&self.models, model, wanted)
    }

    /// A restored session that no longer exists continues as a fresh agent in the same folder.
    fn restart_fresh(&mut self, bay: BayId) -> bool {
        let tier = self.settings.default_context.clone();
        let Some(v) = self.agent_mut(bay) else { return false };
        if v.session_id.is_none() {
            return false;
        }
        v.items.retain(|i| !matches!(i, Item::Notice { text, .. } if text == "Resuming session…"));
        v.session_id = None;
        v.has_history = false;
        v.carry_on = None;
        v.context_tier = tier;
        v.learn_cursor = 0;
        v.notice(Level::Info, "That session is no longer available, so this is a new one.");
        let Some(v) = self.agent(bay) else { return false };
        let spec = self.agent_spec(v, None, Vec::new(), None);
        self.backend.send(Cmd::Create { bay, spec });
        true
    }

    /// Pick up work that Graysense closing interrupted: Copilot is asked to finish what it was
    /// doing, then the messages it hadn't read are sent again (the runtime doesn't keep those).
    fn carry_on(&mut self, bay: BayId, carry: CarryOn) {
        if carry.working {
            let Some(v) = self.agent_mut(bay) else { return };
            v.status = Status::Thinking;
            v.busy_since = Some(Since::now());
            self.backend.send(Cmd::CarryOn { bay });
        }
        for m in carry.unread {
            let files: Vec<PathBuf> = m.files.iter().map(PathBuf::from).filter(|p| p.exists()).collect();
            let sent = m.sent.unwrap_or_else(|| m.text.clone());
            let Some(v) = self.agent_mut(bay) else { return };
            v.granted.lock().extend(files.iter().cloned());
            v.echo_user_shown(&m.text, &sent, m.files, m.steer);
            self.backend.send(Cmd::Send { bay, text: sent, files, steer: m.steer });
        }
    }

    /// A new terminal in `cwd`, running `command` once its shell is ready. With `owner`, it's that
    /// session's own terminal (one each: the one it has already is returned), and the session stays in front.
    pub fn new_shell(&mut self, cwd: PathBuf, shell: Option<String>, command: Option<ShellCommand>, owner: Option<BayId>) -> BayId {
        let owner = owner.filter(|&o| self.agent(o).is_some());
        if let Some(have) = owner.and_then(|o| self.owned_shell(o)) {
            return have;
        }
        let id = self.alloc_bay();
        self.remember_dir(&cwd);
        let (front, zoomed) = (self.focused, self.maximized);
        let copy_branch = crate::worktree::detect(&cwd).map(|w| w.branch);
        let private = matches!(command, Some(ShellCommand::CopilotLogin)) || owner.is_some_and(|id| self.agent(id).is_some_and(|v| v.incognito));
        self.push_bay(Bay { id, kind: BayKind::Shell(ShellBay { cwd, private, copy_branch, shell, title: None, command, owner, runs_for: None }) });
        if owner.is_some() {
            self.focused = front;
            self.maximized = zoomed;
        }
        id
    }

    /// A new terminal running `command`, shown in session `bay`: the session's own if it has none
    /// and the usual shell will do (`shell`: None), otherwise a terminal of its own, in front.
    pub fn run_in_new_shell(&mut self, bay: BayId, cwd: PathBuf, shell: Option<String>, command: String) -> BayId {
        let own = shell.is_none() && self.owned_shell(bay).is_none();
        let id = self.new_shell(cwd, shell, Some(ShellCommand::Type(command)), own.then_some(bay));
        let private = self.agent(bay).is_some_and(|v| v.incognito);
        if !own && let Some(BayKind::Shell(s)) = self.bays.iter_mut().find(|b| b.id == id).map(|b| &mut b.kind) {
            s.runs_for = Some(bay);
            s.private = private;
        }
        id
    }

    /// The terminals session `bay`'s commands run in, its own first, each with its folder.
    pub fn shells_for(&self, bay: BayId) -> Vec<(BayId, PathBuf)> {
        let others = self.bays.iter().filter(|b| matches!(&b.kind, BayKind::Shell(s) if s.runs_for == Some(bay))).map(|b| b.id);
        self.owned_shell(bay).into_iter().chain(others).filter_map(|id| Some((id, self.shell_bay(id)?.0))).collect()
    }

    /// The terminal session `owner` has of its own, if any.
    fn owned_shell(&self, owner: BayId) -> Option<BayId> {
        self.bays.iter().find(|b| matches!(&b.kind, BayKind::Shell(s) if s.owner == Some(owner))).map(|b| b.id)
    }

    /// The session terminal `id` belongs to, if it's one's own.
    pub fn shell_owner(&self, id: BayId) -> Option<BayId> {
        self.bays.iter().find(|b| b.id == id).and_then(|b| match &b.kind {
            BayKind::Shell(s) => s.owner,
            BayKind::Agent(_) => None,
        })
    }

    /// Make terminal `shell` session `owner`'s own (unless it has one), or (None) a terminal of its own.
    fn set_shell_owner(&mut self, shell: BayId, owner: Option<BayId>) {
        if owner.is_some_and(|o| self.owned_shell(o).is_some_and(|have| have != shell)) {
            return;
        }
        if let Some(BayKind::Shell(s)) = self.bays.iter_mut().find(|b| b.id == shell).map(|b| &mut b.kind) {
            s.owner = owner;
        }
    }

    pub fn close_bay(&mut self, id: BayId) {
        let Some(index) = self.bay_index(id) else { return };
        if self.settings.memory.learning() {
            self.start_learning(id);
        }
        let bay = self.bays.remove(index);
        match bay.kind {
            BayKind::Agent(v) => {
                // A session started here may not have appeared in the last runtime listing.
                // Keep it reachable from history and Next up until the next refresh.
                if v.has_history && !v.incognito && let Some(id) = &v.session_id && !self.sessions.iter().any(|s| &s.id == id) {
                    self.sessions.insert(0, SessionInfo {
                        id: id.clone(),
                        summary: Some(v.display_title()),
                        modified: chrono::Utc::now().to_rfc3339(),
                        client: Some("graysense".into()),
                    });
                }
                self.backend.send(Cmd::Close { bay: bay.id });
                self.apps.retain(|a| a.bay != bay.id);
                let on = v.mission.filter(|&id| v.compare.is_some() && self.missions.get(id).is_some_and(|m| m.bay == Some(bay.id)));
                self.missions.on_bay_closed(bay.id);
                // One of a comparison: its mission goes on with another of them.
                let next = self.bays.iter().find_map(|b| match &b.kind {
                    BayKind::Agent(x) if on.is_some() && x.compare == v.compare && x.mission == on => Some((b.id, x.session_id.clone(), x.status == Status::Idle)),
                    _ => None,
                });
                if let (Some(id), Some((bay, session, finished))) = (on, next) {
                    self.missions.hand_over(id, bay, session, finished);
                }
            }
            BayKind::Shell(_) => self.terminals.kill(&terminal_id(bay.id)),
        }
        self.sent.close_bay(bay.id);
        self.missions_read.remove(&bay.id);
        let was_pane = self.split.contains(&bay.id);
        let panes = self.split.clone();
        panes::close_pane(&mut self.split, bay.id);
        if self.focused == Some(bay.id) {
            // Another pane it was beside, or the bay after it (or before), never a session's own terminal.
            let near = |at: usize| self.bays.get(at).filter(|b| !matches!(&b.kind, BayKind::Shell(s) if s.owner.is_some())).map(|b| b.id);
            let start = index.min(self.bays.len().saturating_sub(1));
            let beside = panes.iter().copied().find(|&b| was_pane && b != bay.id && self.bay_index(b).is_some());
            self.focused = beside.or_else(|| (start..self.bays.len()).find_map(near)).or_else(|| (0..start).rev().find_map(near));
            // The pane that was maximized is gone: the others show side by side again.
            self.maximized = false;
        }
        // A session's own terminal closes with it.
        if let Some(shell) = self.owned_shell(bay.id) {
            self.close_bay(shell);
        }
        if self.bays.len() <= 1 || self.split.is_empty() {
            self.maximized = false;
        }
        self.dirty.sessions = true;
    }

    /// Resume a past session in the folder it was created in (or focus it if it's open).
    pub fn resume_session(&mut self, id: String) -> BayId {
        if let Some(b) = self.bays.iter().find(|b| matches!(&b.kind, BayKind::Agent(v) if v.session_id.as_deref() == Some(id.as_str()))) {
            let bay = b.id;
            self.focus(bay);
            return bay;
        }
        let meta = self.session_index.get(&id);
        let folder = meta.and_then(|m| m.folder.as_ref()).map(PathBuf::from);
        let copy = meta.and_then(|m| m.copy_id.as_deref());
        // A new copy can have the same name as one the user already discarded.
        let live = folder.clone().filter(|d| d.is_dir()).or_else(|| session_cwd(&id).filter(|d| d.is_dir()))
            .filter(|d| copy.is_none_or(|expected| crate::worktree::detect(d).is_some_and(|w| w.id == expected)));
        // A session whose worktree was removed carries on in the repository.
        let repo = if live.is_none() { folder.as_deref().and_then(crate::worktree::repo_of_removed) } else { None };
        let dir = live.or_else(|| repo.clone()).unwrap_or_else(|| self.settings.default_dir());
        let bay = self.new_agent(dir, None, Some(id), None, false);
        if let Some(repo) = repo {
            self.toast(Level::Warn, format!("This session's separate copy is gone. Changes now go directly into {}.", settings::short_path(&repo)));
            let project = self.project_for(&repo);
            self.backend.send(Cmd::SetCwd { bay, dir: repo, project });
        }
        self.offer_handoff(bay, 0);
        bay
    }

    /// Show where a resumed session left off (the summary learning wrote last time), when there's
    /// one from at least `min_age` seconds ago.
    fn offer_handoff(&mut self, bay: BayId, min_age: i64) {
        if !self.settings.memory.enabled {
            return;
        }
        let Some(v) = self.agent(bay) else { return };
        // An agent carrying on by itself already knows where it was.
        if v.incognito || v.carry_on.is_some() {
            return;
        }
        let Some(session) = v.session_id.clone() else { return };
        let Some(handoff) = self.memory.lock().handoff_for(&session) else { return };
        if chrono::Utc::now().timestamp() - handoff.at < min_age {
            return;
        }
        if let Some(v) = self.agent_mut(bay) {
            v.handoff = Some(handoff);
        }
    }

    /// The project a mission suggested in `bay` is for: the folder its agent names, or else the
    /// session's own. One it names that isn't there leaves the mission without a folder, to be asked
    /// for when it's launched: it isn't about the session's.
    fn mission_folder(&self, bay: BayId, named: Option<String>) -> Option<PathBuf> {
        if let Some(named) = named {
            return named_folder(&named);
        }
        let v = self.agent(bay)?;
        crate::missions::project_folder(&v.cwd, v.worktree.as_ref().map(|w| w.repo.as_path()), &self.settings.sessions_root(), dirs::home_dir().as_deref())
    }

    /// A session for a mission with its brief to put in the message box, to look over or change
    /// before it's sent. The first message sent there is the mission's.
    pub fn draft_mission(&mut self, id: u64) -> Result<(BayId, String), String> {
        let m = self.missions.get(id).cloned().ok_or("That mission no longer exists.")?;
        let bay = match m.start_dir()? {
            Some(dir) => self.new_agent(dir, None, None, None, false),
            // An empty one that's open can have another message being written in it.
            None => self.blank_session(false),
        };
        if let Some(v) = self.agent_mut(bay) {
            v.mission_due = Some(id);
        }
        Ok((bay, m.brief()))
    }

    /// The session in `bay` starts on the mission it was opened for, if it was for one.
    fn start_due_mission(&mut self, bay: BayId) {
        let Some(id) = self.agent_mut(bay).and_then(|v| v.mission_due.take()).filter(|&id| self.missions.get(id).is_some()) else { return };
        self.missions.link(id, bay);
        let Some(v) = self.agent_mut(bay) else { return };
        v.mission = Some(id);
        // One already running won't say again which session it is.
        if let Some(session) = v.session_id.clone() {
            self.missions.on_session(bay, &session);
        }
    }

    pub fn launch_mission(&mut self, id: u64) -> Result<(), String> {
        let m = self.missions.get(id).cloned().ok_or("That mission no longer exists.")?;
        let bay = match m.start_dir()? {
            Some(dir) => self.new_agent(dir, Some(m.brief()), None, Some(id), false),
            None => {
                let bay = self.new_session(Some(m.brief()), false);
                if let Some(v) = self.agent_mut(bay) {
                    v.mission = Some(id);
                }
                bay
            }
        };
        self.missions.link(id, bay);
        self.toast_about(m.private, Level::Ok, format!("Launched “{}”", m.title), None);
        Ok(())
    }

    /// Hand a mission to an open bay: an agent works on it, a terminal gets its text pasted.
    pub fn send_mission_to(&mut self, bay: BayId, id: u64) -> Result<(), String> {
        let Some(m) = self.missions.get(id).cloned() else { return Err("That mission no longer exists.".into()) };
        let Some(index) = self.bay_index(bay) else { return Err("That tab is closed.".into()) };
        match &mut self.bays[index].kind {
            BayKind::Agent(v) if v.worktree_busy.is_some() => {
                return Err(format!("{} Send the mission when it's done.", v.worktree_busy.unwrap_or_default()));
            }
            BayKind::Agent(v) if v.deferred => {
                v.mission = Some(id);
                v.mission_due = None;
                self.start_deferred(bay, m.brief());
            }
            BayKind::Agent(v) => {
                if v.status.is_busy() {
                    return Err(format!("{} is busy. Wait for it to finish, or launch the mission in a new session.", v.display_title()));
                }
                v.echo_user(&m.brief());
                v.mission = Some(id);
                v.mission_due = None;
                v.learn_due = None;
                self.backend.send(Cmd::Send { bay, text: m.brief(), files: Vec::new(), steer: false });
            }
            BayKind::Shell(_) => return Err("Missions go to agents. Drop it on an agent, or launch it in a new session.".into()),
        }
        self.missions.link(id, bay);
        // An agent already running won't send another SessionReady for this delegation.
        if let Some(session) = self.agent(bay).and_then(|v| v.session_id.clone()) {
            self.missions.on_session(bay, &session);
        }
        self.focus(bay);
        self.toast_about(m.private, Level::Ok, format!("Delegated “{}”", m.title), None);
        Ok(())
    }

    pub fn toast(&mut self, level: Level, text: impl Into<String>) {
        self.toast_with(level, text, None);
    }

    pub fn toast_with(&mut self, level: Level, text: impl Into<String>, action: Option<(String, Value)>) {
        self.toast_about(false, level, text, action);
    }

    /// `private`: it's about something an incognito session came up with, which only this PC shows.
    fn toast_about(&mut self, private: bool, level: Level, text: impl Into<String>, action: Option<(String, Value)>) {
        let id = self.next_toast;
        self.next_toast += 1;
        self.put_toast(ToastDto { id, level: level_str(level), text: text.into(), action, private });
    }

    /// Show a toast, or have one that was shown before say something else.
    fn put_toast(&mut self, toast: ToastDto) {
        self.toasts_new.retain(|t| t.id != toast.id);
        self.toasts_new.push(toast);
    }

    fn log(&mut self, line: crate::agent::LogLine) {
        let dto = LogLineDto { bay: line.bay, level: level_str(line.level), text: line.text, at: chrono::Utc::now().timestamp_millis() };
        self.activity.push_front(dto.clone());
        self.activity.truncate(300);
        self.activity_new.push(dto);
    }

    fn focused_agent_bay(&self) -> Option<BayId> {
        let focused = self.focused.and_then(|id| self.agent(id)).map(|v| v.bay);
        focused.or_else(|| self.bays.iter().find(|b| matches!(b.kind, BayKind::Agent(_))).map(|b| b.id))
    }

    /// Reload what the open page shows. Customize's tabs show counts of servers and plugins, so it
    /// loads both.
    pub fn refresh_side(&mut self) {
        match self.settings.side_panel {
            Some(p) if p.customize() => {
                self.refresh_mcp();
                self.backend.send(Cmd::Plugin(PluginCmd::Refresh));
            }
            Some(SidePanel::Sessions) => self.backend.send(Cmd::ListSessions),
            _ => {}
        }
    }

    fn refresh_mcp(&mut self) {
        let cwd = self.focused.and_then(|id| self.bays.iter().find(|b| b.id == id)).map(|b| b.cwd().display().to_string());
        self.mcp.loading = true;
        self.dirty.mcp = true;
        self.backend.send(Cmd::Mcp(McpCmd::Refresh { bay: self.focused_agent_bay(), cwd }));
    }

    /// The best name for a past session: the user's, then Graysense's short title, then Copilot's.
    fn session_title(s: &SessionInfo, meta: Option<&sessions::SessionMeta>) -> String {
        if let Some(name) = meta.and_then(|m| m.name.as_deref()) {
            return name.to_owned();
        }
        meta.and_then(|m| m.auto_name.as_deref())
            .or(s.summary.as_deref())
            .filter(|x| !x.trim().is_empty())
            .map(sessions::short_title)
            .unwrap_or_else(|| format!("Session {}", &s.id[..8.min(s.id.len())]))
    }

    /// Rebuild the search index in the background (unless one is fresh or already building).
    pub fn refresh_search_index(&mut self, force: bool) {
        if self.search.rx.is_some() || (!force && self.search.built.is_some_and(|t| t.elapsed() < Duration::from_secs(30))) {
            return;
        }
        let root = self.settings.sessions_root();
        let mut transcripts = 0;
        let by_id = self.session_index.by_id();
        let sources: Vec<crate::search::SessionSource> = self
            .sessions
            .iter()
            .map(|s| {
                let meta = by_id.get(s.id.as_str()).copied();
                let folder = meta.and_then(|m| m.folder.as_ref()).map(PathBuf::from);
                let ours = s.client.as_deref().is_some_and(|c| c.starts_with("graysense")) || folder.as_deref().is_some_and(|f| sessions::is_under(f, &root));
                // Conversations are indexed for Graysense's own recent sessions; others by name.
                let transcript = ours && {
                    transcripts += 1;
                    transcripts <= 300
                };
                let modified = chrono::DateTime::parse_from_rfc3339(&s.modified).map(|d| d.timestamp()).unwrap_or(0);
                crate::search::SessionSource { id: s.id.clone(), title: Self::session_title(s, meta), folder, modified, transcript }
            })
            .collect();
        let state_dir = dirs::home_dir().unwrap_or_default().join(".copilot").join("session-state");
        let cache_dir = settings::config_dir().join("search");
        let _ = std::fs::create_dir_all(&cache_dir);
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            let index = crate::search::Index::build(&root, &sources, &state_dir, &cache_dir);
            let _ = tx.send(index);
        });
        self.search.rx = Some(rx);
    }

    fn poll_search_index(&mut self) -> bool {
        let Some(rx) = &self.search.rx else { return false };
        match rx.try_recv() {
            Ok(index) => {
                tracing::info!(sessions = index.stats.sessions, transcripts = index.stats.transcripts, files = index.stats.files, kb = index.stats.bytes / 1024, ms = index.stats.millis as u64, "search index built");
                self.search.index = Arc::new(index);
                self.search.built = Some(Instant::now());
                self.search.rx = None;
                true
            }
            Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                self.search.rx = None;
                true
            }
            Err(std::sync::mpsc::TryRecvError::Empty) => false,
        }
    }

    pub fn search_index(&self) -> Arc<crate::search::Index> {
        self.search.index.clone()
    }

    // ------------------------------------------------------------------ updates

    /// Tell the user when an installed copy starts on a new version.
    fn note_new_version(&mut self) {
        if !self.updater.installed() {
            return;
        }
        let now = self.updater.version.clone();
        if self.settings.last_version.as_deref() == Some(now.as_str()) {
            return;
        }
        if self.settings.last_version.is_some() {
            self.toast_with(Level::Ok, format!("Graysense updated to {now}."), Some(("What's new".into(), json!({ "type": "whatsNew", "version": now }))));
        }
        self.settings.last_version = Some(now);
        self.settings_dirty = true;
    }

    /// The last run didn't get to close: say so, with where to look.
    pub fn note_unexpected_end(&mut self) {
        let log = crate::crash::last_log().display().to_string();
        self.toast_with(Level::Warn, "Graysense didn't close properly last time. Your sessions are back where they were.", Some(("Show log".into(), json!({ "type": "revealPath", "path": log }))));
    }

    /// The window stopped painting: only the log can tell afterwards what it had to show.
    fn log_stall(&self, stalled: Duration) {
        let sessions = self.bays.iter().filter_map(|b| if let BayKind::Agent(v) = &b.kind { Some(v) } else { None });
        let (open, busy, items) = sessions.fold((0, 0, 0), |(open, busy, items), v| (open + 1, busy + usize::from(v.status.is_busy()), items + v.items.len()));
        tracing::warn!(seconds = stalled.as_secs(), update = self.seq, open, busy, items, visible = self.window_visible.load(Ordering::Relaxed), "the window hasn't painted the last update");
    }

    /// Sessions whose agent hasn't finished (its subagents, or it waits for the user): closing
    /// Graysense interrupts them, and they carry on when it's back.
    fn count_unfinished(&self) -> usize {
        self.bays.iter().filter(|b| matches!(&b.kind, BayKind::Agent(v) if v.unfinished().0 || v.subagents_running() > 0)).count()
    }

    /// Install the downloaded update and reopen Graysense with the same bays. Returns what that
    /// would stop when it needs the user to confirm first.
    pub fn restart_to_update(&mut self, confirmed: bool) -> Result<crate::window::AtStake, String> {
        let stake = if confirmed { Default::default() } else { crate::window::AtStake { agents: self.count_unfinished(), commands: self.terminals.busy() } };
        if stake == Default::default() {
            self.updater.restart()?;
            self.quit = true;
        }
        Ok(stake)
    }

    /// Apply settings that changed (from the UI or an agent).
    pub fn settings_changed(&mut self, before: &Settings) {
        // Moving between Customize's tabs isn't opening a page.
        if SidePanel::page(self.settings.side_panel) != SidePanel::page(before.side_panel) {
            self.refresh_side();
            if before.side_panel == Some(SidePanel::Missions) {
                self.organizer.left_page();
            }
        }
        if self.settings.layout != before.layout {
            self.maximized = false;
        }
        if self.settings.auto_update != before.auto_update {
            self.updater.set_auto(self.settings.auto_update);
        }
        if self.settings.sessions_root() != before.sessions_root() {
            self.refresh_search_index(true);
            self.dirty.sessions = true;
        }
        if self.settings.summon_key != before.summon_key
            && let Err(e) = crate::summon::set(self.settings.summon_key.as_deref())
        {
            // Keep the key that worked.
            self.settings.summon_key = before.summon_key.clone();
            let _ = crate::summon::set(before.summon_key.as_deref());
            self.toast(Level::Error, e);
        }
        crate::memory::set_switches(self.settings.memory.enabled, self.settings.memory.inject);
        crate::memory::set_no_learn(&self.settings.memory.no_learn);
        if self.settings.memory.learning() != before.memory.learning() || self.settings.memory.no_learn != before.memory.no_learn {
            self.discard_excluded_learning();
        }
        if !self.settings.memory.enabled && before.memory.enabled {
            for b in &mut self.bays {
                if let BayKind::Agent(v) = &mut b.kind {
                    v.handoff = None;
                }
            }
        }
        self.settings_dirty = true;
    }

    // ------------------------------------------------------------------ events

    /// Do `work`, going on without it if it panics: a bug in one session must not stop the others.
    /// (What panicked is in the log.)
    fn survive<T: Default>(&mut self, work: impl FnOnce(&mut Self) -> T) -> T {
        let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| work(self)));
        if done.is_err() && self.stumbled.is_none_or(|t| t.elapsed() > Duration::from_secs(60)) {
            self.stumbled = Some(Instant::now());
            let log = crate::crash::log().display().to_string();
            self.toast_with(Level::Error, "Something went wrong inside Graysense. If a session looks stuck, close it and open it again.", Some(("Show log".into(), json!({ "type": "revealPath", "path": log }))));
        }
        done.unwrap_or_default()
    }

    pub fn handle_event(&mut self, evt: Evt) {
        match evt {
            Evt::Client(state) => {
                // The setup card says what's wrong, when there is one.
                if let ClientState::Failed(e) = &state
                    && self.setup.is_none()
                {
                    self.toast(Level::Error, format!("The Copilot runtime couldn't start: {e}"));
                }
                if matches!(state, ClientState::Ready) {
                    self.backend.send(Cmd::ListModels);
                    self.backend.send(Cmd::ListSessions);
                    self.backend.send(Cmd::Quota);
                    self.quota_at = Some(Instant::now());
                }
                self.client = state;
            }
            Evt::Setup(setup) => {
                self.setup = setup;
                self.setup_checking = false;
            }
            Evt::Account(Ok(account)) => {
                if self.setup.as_ref().is_some_and(|s| s.kind == "signedOut") {
                    self.setup = None;
                    // What Copilot couldn't say while signed out.
                    self.backend.send(Cmd::ListModels);
                    self.backend.send(Cmd::Quota);
                }
                self.account = Some(account);
                self.setup_checking = false;
            }
            Evt::Account(Err(why)) => {
                self.account = None;
                self.setup = Some(Setup { kind: "signedOut", detail: why });
                self.setup_checking = false;
            }
            Evt::Config { changes, reply } => {
                let models: Vec<String> = self.models.iter().map(|m| m.id.clone()).collect();
                let result = match changes {
                    None => Ok(json!({ "settings": self.settings.describe(&models), "to_change": "Call again with action \"set\" and `changes`." })),
                    Some(changes) => {
                        let before = self.settings.clone();
                        self.settings.apply_patch(&changes, &models).map(|done| {
                            self.settings_changed(&before);
                            self.toast(Level::Ok, format!("Copilot changed {}", done.join(", ")));
                            json!({ "changed": done })
                        })
                    }
                };
                let _ = reply.send(result);
            }
            Evt::SessionReady { bay, session_id } => {
                self.missions.on_session(bay, &session_id);
                let mut known = None;
                if let Some(v) = self.agent_mut(bay) {
                    v.session_id = Some(session_id.clone());
                    if v.status == Status::Booting {
                        v.status = Status::Idle;
                    }
                    known = Some((v.cwd.display().to_string(), v.worktree.as_ref().map(|w| w.id.clone()), v.title.as_deref().map(sessions::short_title), v.name.clone()));
                }
                if let Some((folder, copy_id, auto_name, name)) = known {
                    let e = self.session_index.entry(&session_id);
                    e.folder = Some(folder);
                    e.copy_id = copy_id;
                    if e.auto_name.is_none() {
                        e.auto_name = auto_name;
                    }
                    if name.is_some() {
                        e.name = name;
                    }
                }
                self.dirty.sessions = true;
                if self.settings.side_panel.is_some_and(SidePanel::customize) {
                    self.refresh_mcp();
                }
            }
            Evt::SessionFailed { bay, error } => {
                if error.contains("not found") && self.restart_fresh(bay) {
                    return;
                }
                if let Some(v) = self.agent_mut(bay) {
                    let hint = if error.contains("unavailable") { " Check Copilot setup in Settings > Agents, then open a new session." } else { "" };
                    v.notice(Level::Error, format!("Couldn't start the agent: {error}.{hint}"));
                    v.status = Status::Error(error);
                    v.rewind = None;
                }
            }
            Evt::SessionClosed { bay } => {
                if let Some(v) = self.agent_mut(bay) {
                    v.show_queued();
                    v.settle();
                    v.status = Status::Offline;
                    v.rewind = None;
                }
            }
            Evt::CwdChanged { bay, dir } => {
                let project = self.project_for(&dir);
                let shown = sessions::display_path(&dir, &self.settings.sessions_root());
                let Some(v) = self.agent_mut(bay) else { return };
                let moved = crate::memory::project_key(&v.cwd) != crate::memory::project_key(&dir);
                v.cwd = dir.clone();
                v.project = project;
                v.worktree = crate::worktree::detect(&dir);
                // An empty session shows its folder on its home screen; a conversation says where it went on.
                if moved && !v.items.is_empty() {
                    v.notice(Level::Info, format!("Now working in {shown}"));
                }
                if let Some(id) = v.session_id.clone() {
                    let copy_id = v.worktree.as_ref().map(|w| w.id.clone());
                    let entry = self.session_index.entry(&id);
                    entry.folder = Some(dir.display().to_string());
                    entry.copy_id = copy_id;
                }
                self.remember_dir(&dir);
                self.dirty.sessions = true;
                if moved {
                    self.note_overlap(bay);
                }
            }
            Evt::Event { bay, ev } => {
                // A new session started without a model says which one the runtime picks (a resumed
                // one doesn't report a startup model).
                if ev.event_type == "session.model_change"
                    && ev.data.get("source").and_then(Value::as_str) == Some("startup")
                    && self.agent(bay).is_some_and(|v| v.model.is_none())
                    && let Some(m) = ev.data.get("newModel").and_then(Value::as_str)
                {
                    self.runtime_model = Some(m.to_owned());
                    // It couldn't be given its thinking level or context window before the model was known.
                    let unset = |key: &str| ev.data.get(key).is_none_or(Value::is_null);
                    let v = self.agent(bay);
                    let effort = if unset("reasoningEffort") { self.effort_for(Some(m), v.and_then(|v| v.effort.clone())) } else { None };
                    let tier = if unset("contextTier") { self.tier_for(Some(m), v.and_then(|v| v.context_tier.clone())) } else { None };
                    if effort.is_some() || tier.is_some() {
                        let set = |x: Option<String>| x.map_or(Change::Keep, Change::Set);
                        self.backend.send(Cmd::SetModel { bay, model: m.to_owned(), effort: set(effort), tier: set(tier) });
                    }
                }
                let effects = match self.agent_mut(bay) {
                    Some(v) => v.apply(&ev),
                    None => return,
                };
                self.apply_effects(bay, effects);
            }
            Evt::History { bay, events } => {
                let started = Instant::now();
                let Some(v) = self.agent_mut(bay) else { return };
                // A message sent before the history came back may have started a turn that's still going.
                let live = v.status.clone();
                v.items.retain(|i| !matches!(i, Item::Notice { text, .. } if text == "Resuming session…"));
                v.replay(&events);
                tracing::info!(bay, events = events.len(), items = v.items.len(), ms = started.elapsed().as_millis() as u64, "replayed the conversation");
                // Learning picks up from here: the history was read when it happened.
                if v.learn_cursor == usize::MAX {
                    v.learn_cursor = v.items.len();
                }
                if matches!(live, Status::Booting | Status::Idle) {
                    // A replayed turn's end (session.idle) isn't kept in the history, and nothing
                    // runs in a session that was just resumed.
                    v.settle();
                    v.status = Status::Idle;
                } else {
                    v.status = live;
                }
                if let Some(carry) = v.carry_on.take() {
                    self.carry_on(bay, carry);
                }
                // What the session cost before it was closed.
                self.backend.send(Cmd::SessionCost { bay });
            }
            Evt::Notice { bay, error, text } => {
                if let Some(v) = self.agent_mut(bay) {
                    v.notice(if error { Level::Error } else { Level::Info }, text);
                }
            }
            Evt::SendFailed { bay, text, error } => {
                if let Some(v) = self.agent_mut(bay) {
                    v.send_failed(&text);
                    let what = if text == crate::agent::CARRY_ON_PROMPT { "Couldn't pick up where it left off" } else { "Send failed" };
                    v.notice(Level::Error, format!("{what}: {error}"));
                }
            }
            Evt::Toast { error, text } => self.toast(if error { Level::Error } else { Level::Ok }, text),
            Evt::Permission { bay, mut prompt } => {
                if let Some(why) = self.board_refuses(bay, &prompt.raw) {
                    if let Some(reply) = prompt.reply.take() {
                        let _ = reply.send(PermDecision::Reject(Some(why)));
                    }
                    return;
                }
                prompt.agent = self.agent(bay).and_then(|v| v.asker(prompt.call()));
                prompt.about = self.explain_board(&prompt.raw);
                self.push_prompt(bay, Item::Permission(prompt), "approval");
            }
            Evt::Elicit { bay, prompt } => self.push_prompt(bay, Item::Elicit(prompt), "input"),
            Evt::Ask { bay, prompt } => self.push_prompt(bay, Item::Ask(prompt), "an answer"),
            Evt::Plan { bay, prompt } => self.push_prompt(bay, Item::Plan(prompt), "plan review"),
            Evt::Switch { bay, prompt } => self.push_prompt(bay, Item::Switch(prompt), "a decision"),
            Evt::CanvasOpen { bay, instance_id, canvas_id, input } => {
                if let Some(v) = self.agent_mut(bay)
                    && let Some(c) = CanvasInstance::new(instance_id.clone(), canvas_id, &input)
                {
                    v.canvases.retain(|x| x.instance_id != instance_id);
                    v.canvases.push(c);
                }
            }
            Evt::CanvasAction { bay, instance_id, action, input, reply } => {
                let result = match self.agent_mut(bay).and_then(|v| v.canvases.iter_mut().find(|c| c.instance_id == instance_id)) {
                    Some(c) => c.apply(&action, &input),
                    None => Err("canvas is not open".into()),
                };
                let _ = reply.send(result);
            }
            Evt::CanvasClosed { bay, instance_id } => {
                if let Some(v) = self.agent_mut(bay) {
                    v.canvases.retain(|c| c.instance_id != instance_id);
                }
            }
            Evt::Models(m) => {
                let first = self.models.is_empty();
                self.models = m;
                if first {
                    self.resume_learn_queue();
                }
            }
            Evt::Quota(q) => self.quota = q,
            Evt::SessionCost { bay, cost } => {
                if let Some(v) = self.agent_mut(bay) {
                    v.premium_cost = Some(cost);
                }
            }
            Evt::EventsLagged { bay, missed } => {
                if let Some(v) = self.agent_mut(bay) {
                    v.resync_due = true;
                }
                tracing::warn!(bay, missed, "missed session events; the conversation is read again once nothing is going on in it");
            }
            Evt::Resynced { bay, events } => {
                let quiet = self.quiet_resync.remove(&bay);
                let Some(v) = self.agent_mut(bay) else { return };
                v.rebuild(&events);
                if !v.status.is_busy() {
                    v.settle();
                }
                if !quiet {
                    v.notice(Level::Info, "Read this conversation again: Graysense had fallen behind Copilot's updates.");
                }
            }
            Evt::Sent { bay, text, message_id } => {
                if let Some(v) = self.agent_mut(bay) {
                    v.sent_as(&text, message_id);
                }
            }
            Evt::QueueEdits(on) => self.queue_edits = on,
            Evt::SubagentRead { bay, agent, result } => {
                if let Some(v) = self.agent_mut(bay) {
                    v.subagent_read(&agent, result);
                }
            }
            Evt::Abilities { bay, agents, agent, skills } => {
                if let Some(v) = self.agent_mut(bay) {
                    v.agents = agents;
                    v.agent = agent;
                    v.skills = skills;
                }
            }
            Evt::Withdrawn { bay, message_id, edit, interrupted, result } => {
                if interrupted {
                    // It had started its turn: the runtime took that back too.
                    self.quiet_resync.insert(bay);
                    self.backend.send(Cmd::Resync { bay });
                }
                match result {
                    Ok(true) => {
                        let Some(v) = self.agent_mut(bay) else { return };
                        v.withdrawn(&message_id);
                        if let Some(m) = edit {
                            v.attachments.extend(m.files.iter().map(PathBuf::from));
                            self.fills_new.push(FillDto { bay, text: m.text });
                        }
                    }
                    Ok(false) => self.toast(Level::Info, "Copilot has read that message already."),
                    Err(e) => self.toast(Level::Error, format!("Couldn't take the message back: {e}")),
                }
            }
            Evt::SentNow { bay, message_id, result } => match result {
                Ok(true) => {
                    if let Some(v) = self.agent_mut(bay) {
                        v.steered_now(&message_id);
                    }
                }
                Ok(false) => self.toast(Level::Info, "Copilot isn't working on a turn: it reads the message next anyway."),
                Err(e) => self.toast(Level::Error, format!("Couldn't send the message now: {e}")),
            },
            Evt::Sessions(s) => {
                self.sessions = s;
                self.sessions_loaded = true;
                self.dirty.sessions = true;
                if self.search.built.is_none() {
                    self.refresh_search_index(true);
                }
            }
            Evt::McpServers { servers, live_bay } => {
                self.mcp.servers = Some(servers);
                self.mcp.live_bay = live_bay;
                self.mcp.loading = false;
                self.dirty.mcp = true;
            }
            Evt::McpTools { server, tools } => {
                self.mcp.tools.retain(|(s, _)| *s != server);
                self.mcp.tools.push((server, tools));
                self.dirty.mcp = true;
            }
            Evt::Plugins(p) => {
                self.plugins.installed = Some(p);
                self.dirty.plugins = true;
            }
            Evt::Markets(m) => {
                self.plugins.markets = Some(m);
                self.dirty.plugins = true;
            }
            Evt::MarketPlugins { market, plugins } => {
                self.plugins.browse.retain(|(m, _)| *m != market);
                self.plugins.browse.push((market, plugins));
                self.dirty.plugins = true;
            }
            Evt::AppReply { view, req_id, result } => {
                let msg = match result {
                    Ok(r) => json!({ "view": view, "message": { "jsonrpc": "2.0", "id": req_id, "result": r } }),
                    Err(e) => json!({ "view": view, "message": { "jsonrpc": "2.0", "id": req_id, "error": { "code": -32000, "message": e } } }),
                };
                self.app_replies.push(msg);
            }
            Evt::AddMission { bay, mission, reply } => {
                let _ = reply.send(self.agent_adds_mission(bay, mission));
            }
            Evt::Board { bay, ask, reply } => {
                let _ = reply.send(self.board_asked(bay, &ask));
            }
            Evt::Notify { bay, title, message, level } => {
                let lvl = match level.as_str() {
                    "success" => Level::Ok,
                    "warning" => Level::Warn,
                    "error" => Level::Error,
                    _ => Level::Info,
                };
                let who = self.agent(bay).map(|v| v.display_title()).unwrap_or_default();
                self.toast_with(lvl, format!("{who} · {title}: {message}"), Some(("Show".into(), json!({ "type": "focusBay", "bay": bay }))));
                self.attention = true;
                self.notify_os(bay, &title, Some(message), false);
            }
            Evt::Remembered { bay, id, text } => {
                if let Some(v) = self.agent_mut(bay) {
                    // The prompt itself may already have saved it ("remember that …").
                    let shown = v.items.iter().any(|i| matches!(i, Item::Memory { ids, .. } if ids.contains(&id)));
                    if !shown {
                        v.push(Item::Memory { ids: vec![id], text, learned: false, undone: false });
                    }
                }
                self.dirty.memory = true;
            }
            Evt::Recalled { bay, entries } => {
                if let Some(v) = self.agent_mut(bay) {
                    v.recalled(entries);
                }
            }
            Evt::Learned { bay, result } => self.finish_learning(bay, result),
            Evt::Reconciled { job, result } => self.sync_reconciled(job, result),
            Evt::Tidied { job, result } => self.tidied(job, result),
            Evt::Organized { job, result } => self.organized(job, result),
            Evt::RewindPreview { bay, request_id, result } => self.rewind_previewed(bay, request_id, result),
            Evt::Rewound { bay, event_id, result } => self.rewound(bay, event_id, result),
            Evt::Forked { job, result } => self.forked(job, result),
            Evt::McpChanged => self.refresh_mcp(),
        }
    }

    fn push_prompt(&mut self, bay: BayId, item: Item, what: &str) {
        let focused = self.focused == Some(bay) && self.window_focused.load(Ordering::Relaxed);
        let question = match &item {
            Item::Ask(p) => Some(crate::notify::gist(&p.question)),
            _ => None,
        };
        let Some(v) = self.agent_mut(bay) else { return };
        let subagent = if let Item::Permission(p) = &item { p.agent.as_deref().and_then(|id| v.subagent(id)).map(|x| x.card.name.clone()) } else { None };
        v.push(item);
        v.status = Status::Waiting(what.to_owned());
        v.refresh_waiting();
        let title = v.display_title();
        let (who, needs) = match &subagent {
            Some(name) => (format!("{title} · {name}"), format!("{name} needs {what}")),
            None => (title, format!("Needs {what}")),
        };
        if !focused {
            self.toast_with(Level::Warn, format!("{who} needs {what}"), Some(("Show".into(), json!({ "type": "focusBay", "bay": bay }))));
        }
        self.attention = true;
        self.notify_os(bay, &needs, question, true);
    }

    /// A Windows notification, while Graysense is in the background (and they're on). The
    /// detail (what was said) is left out for incognito sessions.
    fn notify_os(&mut self, bay: BayId, what: &str, detail: Option<String>, urgent: bool) {
        if !self.settings.desktop_notifications || self.window_focused.load(Ordering::Relaxed) {
            return;
        }
        let Some(v) = self.agent(bay) else { return };
        let body = match detail.filter(|d| !d.is_empty() && !v.incognito) {
            Some(d) => format!("{what}: {d}"),
            None => what.to_owned(),
        };
        self.os_notes.push(crate::notify::Note { bay, title: v.display_title(), body, urgent });
    }

    fn apply_effects(&mut self, bay: BayId, effects: Vec<Effect>) {
        for e in effects {
            match e {
                Effect::Log(line) => self.log(line),
                Effect::OpenApp(req) => self.open_app(bay, req),
                Effect::ReadSubagent(agent) => self.backend.send(Cmd::ReadSubagent { bay, agent }),
                Effect::Finished => {
                    self.missions.on_agent_finished(bay);
                    if let Some(v) = self.agent_mut(bay) {
                        v.learn_due = Some(Instant::now() + learn::LEARN_DELAY);
                    }
                    self.backend.send(Cmd::SessionCost { bay });
                    self.quota_stale = true;
                    let focused = self.focused == Some(bay) && self.window_focused.load(Ordering::Relaxed);
                    if !focused {
                        let title = self.agent(bay).map(|v| v.display_title()).unwrap_or_default();
                        self.toast_with(Level::Ok, format!("{title} finished"), Some(("Show".into(), json!({ "type": "focusBay", "bay": bay }))));
                        self.attention = true;
                    }
                    let reply = self.agent(bay).and_then(|v| {
                        v.items.iter().rev().take_while(|i| !matches!(i, Item::User { .. })).find_map(|i| match i {
                            Item::Assistant { text, .. } => Some(crate::notify::gist(text)).filter(|g| !g.is_empty()),
                            _ => None,
                        })
                    });
                    self.notify_os(bay, "Finished", reply, false);
                }
                Effect::McpChanged => {
                    if self.settings.side_panel.is_some_and(SidePanel::customize) && self.mcp_refresh_at.is_none() {
                        self.mcp_refresh_at = Some(Instant::now() + Duration::from_millis(400));
                    }
                }
            }
        }
    }

    /// Register an MCP App a tool returned and dock it in its agent's bay.
    fn open_app(&mut self, bay: BayId, req: crate::agent::AppRequest) {
        use base64::Engine;
        let res = &req.resource;
        let html = match res.get("text").and_then(|t| t.as_str()) {
            Some(text) => text.to_owned(),
            None => {
                let decoded = res.get("blob").and_then(|b| b.as_str()).and_then(|b| base64::engine::general_purpose::STANDARD.decode(b).ok()).and_then(|b| String::from_utf8(b).ok());
                match decoded {
                    Some(html) => html,
                    None => return,
                }
            }
        };
        let id = self.next_view;
        self.next_view += 1;
        let server = req.server.clone().unwrap_or_default();
        let label = req.label.clone().unwrap_or_else(|| req.tool.strip_prefix(&format!("{server}-")).unwrap_or(&req.tool).to_owned());
        let title = if server.is_empty() { label } else { format!("{label} · {server}") };
        self.apps.push(AppView {
            id,
            bay,
            title: title.clone(),
            server,
            tool: req.tool,
            tool_call_id: req.tool_call_id,
            html,
            meta: res.get("_meta").cloned().unwrap_or(Value::Null),
            args: req.args,
            result: req.result,
        });
        if let Some(v) = self.agent_mut(bay) {
            v.apps.push(AppTab { view: id, title });
        }
    }

    pub fn app_view(&self, id: u64) -> Option<&AppView> {
        self.apps.iter().find(|a| a.id == id)
    }

    // ------------------------------------------------------------------ housekeeping

    /// Periodic work: finished background jobs, learning, saving. Returns whether the window may
    /// need an update (an idle tick sends nothing).
    pub fn tick(&mut self) -> bool {
        if let Some(v) = self.updater.tick(self.settings.auto_update) {
            self.toast_with(Level::Info, format!("Graysense {v} is ready. Restart to update, or it installs when you close Graysense."), Some(("Restart".into(), json!({ "type": "updateRestart", "confirmed": false }))));
        }
        let mut changed = self.sent.update.as_ref() != Some(&self.updater.status());
        // A drive or a server that took its time: the default folder and notes' files may be there after all.
        if crate::sight::news() {
            self.dirty.memory = true;
        }
        changed |= self.poll_search_index();
        if self.mcp_refresh_at.is_some_and(|t| Instant::now() >= t) {
            self.mcp_refresh_at = None;
            self.refresh_mcp();
            changed = true;
        }
        changed |= self.memory_tick();
        changed |= self.sync_tick();
        changed |= self.tidy_tick();
        changed |= self.organize_tick();
        changed |= self.worktree_tick();
        self.quota_tick();
        self.resync_tick();
        changed |= self.setup_tick();
        if self.last_save.elapsed() > Duration::from_secs(3) {
            self.save();
            self.let_go_of_subagents();
            self.last_save = Instant::now();
        }
        changed || self.has_news() || self.sent.memory != Some(self.memory.lock().revision) || (self.settings.perf_hud && self.last_stats.elapsed() >= STATS_EVERY)
    }

    /// Something is waiting to go to the window: messages, activity, replies, or a domain marked changed.
    fn has_news(&self) -> bool {
        !self.toasts_new.is_empty()
            || !self.activity_new.is_empty()
            || !self.fills_new.is_empty()
            || !self.os_notes.is_empty()
            || !self.app_replies.is_empty()
            || self.attention
            || self.quit
            || self.dirty.sessions
            || self.dirty.memory
            || self.dirty.mcp
            || self.dirty.plugins
            || self.sent.has_more()
            || settings::has_file_problems()
    }

    /// What subagents said and did stays in the history once they're done, unless it's shown.
    fn let_go_of_subagents(&mut self) {
        let now = chrono::Utc::now().timestamp_millis();
        let threads = &self.sent.threads;
        for b in &mut self.bays {
            if let BayKind::Agent(v) = &mut b.kind {
                v.let_go_of_subagents(now, |id| threads.iter().any(|t| t.bay == b.id && t.agent == id));
            }
        }
    }

    /// Read conversations that missed events again, once nothing is going on in them.
    fn resync_tick(&mut self) {
        let due: Vec<BayId> = self
            .bays
            .iter_mut()
            .filter_map(|b| match &mut b.kind {
                BayKind::Agent(v) if v.resync_due && v.can_rebuild() => {
                    v.resync_due = false;
                    Some(b.id)
                }
                _ => None,
            })
            .collect();
        for bay in due {
            self.backend.send(Cmd::Resync { bay });
        }
    }

    /// Try Copilot again: start it (again, so it reads a sign-in made since) and ask who's signed in.
    pub fn retry_setup(&mut self) {
        self.setup_checking = true;
        self.setup_tried = Instant::now();
        self.backend.send(if matches!(self.client, ClientState::Ready) { Cmd::Reconnect } else { Cmd::Connect });
    }

    /// While Copilot needs setting up, try again when the window comes back (after installing or
    /// signing in elsewhere) and, while signed out, ask who's signed in every 30 seconds. Returns
    /// whether the setup card changed.
    fn setup_tick(&mut self) -> bool {
        let focused = self.window_focused.load(Ordering::Relaxed);
        let back = focused && !self.was_focused;
        self.was_focused = focused;
        let Some(kind) = self.setup.as_ref().map(|s| s.kind) else { return false };
        let since = self.setup_tried.elapsed();
        if self.setup_checking {
            // An answer that never came.
            if since >= Duration::from_secs(30) {
                self.setup_checking = false;
                return true;
            }
            return false;
        }
        if back && since >= Duration::from_secs(5) {
            self.retry_setup();
            return true;
        }
        if kind == "signedOut" && since >= Duration::from_secs(30) {
            self.setup_tried = Instant::now();
            self.backend.send(Cmd::CheckAccount);
        }
        false
    }

    /// Ask for the premium allowance every 10 minutes, and a minute after turns end.
    fn quota_tick(&mut self) {
        if !matches!(self.client, ClientState::Ready) {
            return;
        }
        let since = self.quota_at.map_or(Duration::MAX, |t| t.elapsed());
        if since >= Duration::from_secs(600) || (self.quota_stale && since >= Duration::from_secs(60)) {
            self.quota_at = Some(Instant::now());
            self.quota_stale = false;
            self.backend.send(Cmd::Quota);
        }
    }

    fn save(&mut self) {
        self.missions.save_if_dirty();
        self.prompts.save_if_dirty();
        self.memory.lock().save_if_dirty();
        self.session_index.save_if_dirty();
        self.save_workspace_if_changed();
        if self.settings_dirty && self.settings.save() {
            self.settings_dirty = false;
        }
        self.sync_save_if_due();
    }

    /// Graysense is closing: save everything, queue unread conversations, stop the runtime.
    pub fn on_exit(&mut self) {
        self.save_workspace_if_changed();
        self.exiting = true;
        self.missions.save_if_dirty();
        self.queue_unread_conversations();
        self.memory.lock().save_if_dirty();
        self.session_index.save_if_dirty();
        self.settings.save();
        self.sync_save_if_due();
        self.terminals.kill_all();
        self.backend.shutdown(&self.rt);
        // Last, so the installer (which waits for this process to exit) starts after cleanup.
        self.updater.on_exit();
    }

    // ------------------------------------------------------------------ the UI's view

    fn app_dto(&self) -> AppDto {
        let (client, client_error) = match &self.client {
            ClientState::Idle => ("idle", None),
            ClientState::Connecting => ("connecting", None),
            ClientState::Ready => ("ready", None),
            ClientState::Failed(e) => ("failed", Some(e.clone())),
        };
        let stats = &self.search.index.stats;
        AppDto {
            client,
            client_error,
            setup: self.setup.as_ref().map(|s| SetupDto { kind: s.kind, detail: s.detail.clone(), checking: self.setup_checking }),
            account: self.account.clone(),
            prompts: self.prompts.list.clone(),
            workspaces: self.workspaces.dtos(),
            copy_revision: self.worktrees.revision,
            models: self.models.iter().map(ModelDto::from).collect(),
            runtime_model: self.runtime_model.clone(),
            focused: self.focused,
            maximized: self.maximized,
            split: self.split.clone(),
            version: self.updater.version.clone(),
            sessions_root: self.settings.sessions_root().display().to_string(),
            default_dir: self.settings.default_dir().display().to_string(),
            home: dirs::home_dir().map(|h| h.display().to_string()).unwrap_or_default(),
            config_dir: settings::config_dir().display().to_string(),
            search: SearchStatusDto { building: self.search.rx.is_some(), built: self.search.built.is_some(), sessions: stats.sessions, files: stats.files },
            quota: self.quota.clone(),
        }
    }

    fn settings_value(&self) -> Value {
        let mut v = self.settings.values();
        if let Some(o) = v.as_object_mut() {
            o.insert("recent_dirs".into(), json!(self.settings.recent_dirs));
        }
        v
    }

    fn bay_dtos(&self) -> Vec<BayDto> {
        let root = self.settings.sessions_root();
        self.bays
            .iter()
            .map(|b| BayDto {
                id: b.id,
                kind: match b.kind {
                    BayKind::Agent(_) => "agent",
                    BayKind::Shell(_) => "shell",
                },
                title: b.title(),
                private_shell: matches!(&b.kind, BayKind::Shell(s) if s.private),
                cwd: b.cwd().display().to_string(),
                folder: sessions::display_path(b.cwd(), &root),
                agent: match &b.kind {
                    BayKind::Agent(v) => Some(AgentDto { overlap: self.overlap_dto(v), ..agent_dto(v, self.queue_edits) }),
                    BayKind::Shell(_) => None,
                },
                shell: match &b.kind {
                    BayKind::Shell(s) => s.shell.clone(),
                    BayKind::Agent(_) => None,
                },
                copy_branch: match &b.kind {
                    BayKind::Shell(s) => s.copy_branch.clone(),
                    BayKind::Agent(_) => None,
                },
                owner: match &b.kind {
                    BayKind::Shell(s) => s.owner,
                    BayKind::Agent(_) => None,
                },
            })
            .collect()
    }

    fn sessions_dto(&self) -> SessionsDto {
        let open: HashMap<&str, BayId> = self.bays.iter().filter_map(|b| if let BayKind::Agent(v) = &b.kind { v.session_id.as_deref().map(|s| (s, b.id)) } else { None }).collect();
        let by_id = self.session_index.by_id();
        let items = self
            .sessions
            .iter()
            .map(|s| {
                let meta = by_id.get(s.id.as_str()).copied();
                PastSessionDto {
                    id: s.id.clone(),
                    title: Self::session_title(s, meta),
                    modified: s.modified.clone(),
                    modified_ts: chrono::DateTime::parse_from_rfc3339(&s.modified).map(|d| d.timestamp()).unwrap_or(0),
                    pinned: meta.is_some_and(|m| m.pinned),
                    external: s.client.as_deref().is_some_and(|c| !c.starts_with("graysense")),
                    folder: meta.and_then(|m| m.folder.clone()),
                    open_bay: open.get(s.id.as_str()).copied(),
                }
            })
            .collect();
        SessionsDto { loaded: self.sessions_loaded, items }
    }

    fn memory_dto(&self) -> MemoryStateDto {
        let now = crate::memory::now();
        let store = self.memory.lock();
        let current = store.latest_episode_ids();
        MemoryStateDto {
            memories: store.memories.iter().map(|m| memory_dto(m, now, current.contains(&m.id))).collect(),
            last_run: self.memory_last_run.clone(),
            learning: self.learn_jobs.len() + self.learn_backlog.len(),
            tidying: self.tidy.running(),
            last_tidy: store.last_tidy,
        }
    }

    fn mcp_dto(&self) -> McpDto {
        McpDto {
            loading: self.mcp.loading,
            servers: self.mcp.servers.as_ref().map(|r| r.as_ref().map(|list| list.iter().map(McpServerDto::from).collect()).map_err(Clone::clone)),
            live_bay: self.mcp.live_bay,
            tools: self.mcp.tools.iter().map(|(s, r)| (s.clone(), r.as_ref().map(|t| t.iter().map(McpToolDto::from).collect()).map_err(Clone::clone))).collect(),
        }
    }

    fn plugins_dto(&self) -> PluginsDto {
        PluginsDto {
            installed: self.plugins.installed.as_ref().map(|r| r.as_ref().map(|l| l.iter().map(PluginDto::from).collect()).map_err(Clone::clone)),
            markets: self.plugins.markets.as_ref().map(|r| r.as_ref().map(|l| l.iter().map(MarketDto::from).collect()).map_err(Clone::clone)),
            browse: self.plugins.browse.iter().map(|(m, r)| (m.clone(), r.as_ref().map(|l| l.iter().map(MarketPluginDto::from).collect()).map_err(Clone::clone))).collect(),
        }
    }

    fn stats_dto(&mut self) -> StatsDto {
        let r = self.meter.take();
        let s = self.sys.lock();
        StatsDto {
            cpu: s.cpu,
            mem_used: s.mem_used,
            mem_total: s.mem_total,
            app_mem: s.app_mem,
            window_ms: r.window.as_millis() as u64,
            updates: r.updates,
            ui_bytes: r.bytes,
            flush_max_ms: r.flush_max.as_secs_f32() * 1000.0,
            lock_max_ms: r.lock_max.as_secs_f32() * 1000.0,
            paint_max_ms: self.pace.take_longest().as_secs_f32() * 1000.0,
        }
    }

    /// New and changed transcript items, per agent bay (all of them when `full`).
    fn transcript_patches(&mut self, full: bool) -> Vec<TranscriptPatch> {
        let mut out = Vec::new();
        for b in &self.bays {
            let BayKind::Agent(v) = &b.kind else { continue };
            out.extend(self.sent.items.entry(b.id).or_default().patch(b.id, &v.items, full));
        }
        if full {
            // A UI starting over asks again for the ones it shows.
            self.sent.threads.clear();
            self.sent.gone.clear();
            return out;
        }
        let gone = |(bay, agent)| TranscriptPatch { bay, agent: Some(agent), gone: true, more: false, len: 0, from: 0, items: Vec::new(), appends: Vec::new() };
        out.extend(std::mem::take(&mut self.sent.gone).into_iter().map(gone));
        // Rewinding a conversation can take subagents back.
        let bays = &self.bays;
        self.sent.threads.retain(|t| bays.iter().any(|b| b.id == t.bay && matches!(&b.kind, BayKind::Agent(v) if v.subagent(&t.agent).is_some())));
        for shown in &mut self.sent.threads {
            let Some(BayKind::Agent(v)) = self.bays.iter_mut().find(|b| b.id == shown.bay).map(|b| &mut b.kind) else { continue };
            if v.read_subagent(&shown.agent) {
                self.backend.send(Cmd::ReadSubagent { bay: shown.bay, agent: shown.agent.clone() });
                continue;
            }
            let Some((rev, thread)) = v.subagent(&shown.agent).and_then(|x| Some((x.rev, x.thread()?))) else { continue };
            if shown.rev == Some(rev) {
                continue;
            }
            // One that has said nothing yet is news too: the UI stops waiting for it.
            let first = !shown.items.started();
            let patch = shown.items.patch_up_to(shown.bay, &thread.items, false, THREAD_CHUNK);
            let patch = patch.or_else(|| first.then(|| TranscriptPatch { bay: shown.bay, agent: None, gone: false, more: false, len: 0, from: 0, items: Vec::new(), appends: Vec::new() }));
            shown.items.start();
            shown.rev = (!patch.as_ref().is_some_and(|p| p.more)).then_some(rev);
            out.extend(patch.map(|p| TranscriptPatch { agent: Some(shown.agent.clone()), ..p }));
        }
        out
    }

    /// The subagents that came or changed, per agent bay (all of them when `full`).
    fn subagent_patches(&mut self, full: bool) -> Vec<SubagentsPatch> {
        let mut out = Vec::new();
        for b in &self.bays {
            let BayKind::Agent(v) = &b.kind else { continue };
            if !v.subagents.is_empty() || self.sent.subagents.contains_key(&b.id) {
                out.extend(self.sent.subagents.entry(b.id).or_default().patch(b.id, &v.subagents, full));
            }
        }
        out
    }

    /// Flush, and send what changed on its way to the window (in order with every other flush).
    pub fn send_out(&mut self) -> Delivery {
        let out = self.flush();
        self.courier.send(out)
    }

    /// Everything that changed since the last flush.
    fn flush(&mut self) -> Outbox {
        let started = Instant::now();
        self.unfinished.store(self.count_unfinished(), Ordering::Relaxed);
        for p in settings::take_file_problems() {
            self.toast_with(Level::Warn, p.text, Some(("Show file".into(), json!({ "type": "revealPath", "path": p.path.display().to_string() }))));
        }
        let mut u = UiUpdate::default();
        let app = self.app_dto();
        let s = sig(&app);
        if s != self.sent.app {
            self.sent.app = s;
            u.app = Some(app);
        }
        let settings = self.settings_value();
        let s = sig(&settings);
        if s != self.sent.settings {
            self.sent.settings = s;
            u.settings = Some(settings);
        }
        let (bays, changed) = self.sent.bays.diff(self.bay_dtos(), false);
        u.bays = bays;
        u.bay_changes = changed;
        u.transcripts = self.transcript_patches(false);
        u.subagents = self.subagent_patches(false);
        let missions: Vec<MissionDto> = self.missions.missions.iter().map(mission_dto).collect();
        let s = sig(&missions);
        if s != self.sent.missions {
            self.sent.missions = s;
            u.missions = Some(missions);
        }
        let organizer = self.organizer_dto();
        let s = sig(&organizer);
        if s != self.sent.organizer {
            self.sent.organizer = s;
            u.organizer = Some(organizer);
        }
        if std::mem::take(&mut self.dirty.sessions) {
            u.sessions = Some(self.sessions_dto());
        }
        let rev = self.memory.lock().revision;
        if std::mem::take(&mut self.dirty.memory) || self.sent.memory != Some(rev) {
            self.sent.memory = Some(rev);
            u.memory = Some(self.memory_dto());
        }
        let sync = self.sync_dto();
        let s = sig(&sync);
        if s != self.sent.sync {
            self.sent.sync = s;
            u.sync = Some(sync);
        }
        if std::mem::take(&mut self.dirty.mcp) {
            u.mcp = Some(self.mcp_dto());
        }
        if std::mem::take(&mut self.dirty.plugins) {
            u.plugins = Some(self.plugins_dto());
        }
        let status = self.updater.status();
        if self.sent.update.as_ref() != Some(&status) {
            self.sent.update = Some(status.clone());
            u.update = Some(status);
        }
        if self.settings.perf_hud && self.last_stats.elapsed() >= STATS_EVERY {
            self.last_stats = Instant::now();
            u.stats = Some(self.stats_dto());
        }
        u.activity = std::mem::take(&mut self.activity_new);
        if self.ui_connected {
            u.toasts = std::mem::take(&mut self.toasts_new);
        }
        u.fills = std::mem::take(&mut self.fills_new);

        let mut out = Outbox {
            app_replies: std::mem::take(&mut self.app_replies),
            attention: std::mem::take(&mut self.attention) && !self.window_focused.load(Ordering::Relaxed),
            note: crate::notify::combine(std::mem::take(&mut self.os_notes)),
            quit: self.quit,
            ..Default::default()
        };
        let title = match self.focused.and_then(|id| self.bays.iter().find(|b| b.id == id)) {
            Some(b) => format!("{} — Graysense", b.title()),
            None => "Graysense".to_owned(),
        };
        if title != self.sent.title {
            self.sent.title = title.clone();
            out.title = Some(title);
        }
        if !u.is_empty() {
            self.seq += 1;
            u.seq = self.seq;
            // Until its page is up, nobody says they're painted.
            if self.ui_connected {
                self.pace.sent(self.seq);
            }
            if self.settings.perf_hud {
                self.meter.flushed(perf::json_size(&u), started.elapsed());
            }
            out.update = Some(u);
        }
        out
    }

    /// The whole state, for a UI that's (re)starting. Pending changes go out first, so the
    /// snapshot is exactly the state after update `seq`.
    pub fn snapshot(&mut self) -> (Delivery, UiUpdate) {
        let pending = self.send_out();
        let u = UiUpdate {
            seq: self.seq,
            full: true,
            app: Some(self.app_dto()),
            settings: Some(self.settings_value()),
            bays: self.sent.bays.diff(self.bay_dtos(), true).0,
            bay_changes: Vec::new(),
            transcripts: self.transcript_patches(true),
            subagents: self.subagent_patches(true),
            missions: Some(self.missions.missions.iter().map(mission_dto).collect()),
            organizer: Some(self.organizer_dto()),
            sessions: Some(self.sessions_dto()),
            memory: Some(self.memory_dto()),
            sync: Some(self.sync_dto()),
            mcp: Some(self.mcp_dto()),
            plugins: Some(self.plugins_dto()),
            update: Some(self.updater.status()),
            stats: Some(self.stats_dto()),
            activity: self.activity.iter().rev().cloned().collect(),
            // Toasts raised before the window was listening (a file that couldn't be read…).
            toasts: std::mem::take(&mut self.toasts_new),
            fills: Vec::new(),
        };
        self.ui_connected = true;
        self.pace.restart(self.seq);
        (pending, u)
    }
}

/// The project folder an agent names: the repository, if that's a separate copy of one. `None`: it
/// isn't there.
fn named_folder(named: &str) -> Option<PathBuf> {
    let dir = PathBuf::from(named);
    // Nobody approved this: just looking at a network path signs in to its server.
    let there = crate::sync::is_local_path(named) && dir.is_absolute() && crate::sight::at(&dir).is_dir;
    there.then(|| crate::worktree::detect(&dir).map_or(dir, |w| w.repo))
}

/// See [`Core::effort_for`].
fn effort_for(models: &[ModelInfo], model: Option<&str>, wanted: Option<String>) -> Option<String> {
    let wanted = wanted?;
    let info = models.iter().find(|m| Some(m.id.as_str()) == model)?;
    if info.efforts.is_empty() {
        return None;
    }
    if info.efforts.contains(&wanted) { Some(wanted) } else { info.default_effort.clone() }
}

/// See [`Core::tier_for`].
fn tier_for(models: &[ModelInfo], model: Option<&str>, wanted: Option<String>) -> Option<String> {
    let wanted = wanted?;
    let info = models.iter().find(|m| Some(m.id.as_str()) == model)?;
    info.contexts.iter().any(|c| c.tier == wanted).then_some(wanted)
}

/// The id of a terminal bay's shell in [`Terminals`].
pub fn terminal_id(bay: BayId) -> String {
    format!("bay-{bay}")
}

/// "1 file", "3 files".
fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// Hand a flush's results to the window (on the courier's thread: window calls wait for the
/// main thread).
fn deliver(app: &AppHandle, out: Outbox) {
    if let Some(update) = out.update {
        let _ = app.emit("ui", update);
    }
    for reply in out.app_replies {
        let _ = app.emit("app-reply", reply);
    }
    if let Some(w) = app.get_webview_window("main") {
        if let Some(title) = out.title {
            let _ = w.set_title(&title);
        }
        if out.attention {
            let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
    }
    #[cfg(windows)]
    if let Some(note) = out.note {
        let app = app.clone();
        std::thread::spawn(move || {
            let bay = note.bay;
            crate::notify::show(&note, move || {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
                if let Some(state) = app.try_state::<crate::commands::CoreState>() {
                    let mut c = state.0.lock();
                    c.focus(bay);
                    drop(c.send_out());
                }
            });
        });
    }
    if out.quit {
        if let Some(w) = app.get_webview_window("main") {
            crate::window::save(&w);
        }
        app.exit(0);
    }
}

/// The core's thread: backend events in, UI updates out, housekeeping in between.
pub fn run_loop(core: Arc<Mutex<Core>>, rx: Receiver<Evt>) {
    let spawned = std::thread::Builder::new().name("graysense-core".into()).spawn(move || {
        let mut last_tick = Instant::now();
        let mut last_flush = Instant::now();
        let mut pending = true;
        let mut gap = FLUSH_GAP;
        let pace = core.lock().pace.clone();
        loop {
            let wait = if pending { gap.saturating_sub(last_flush.elapsed()).max(pace.wait()) } else { TICK.saturating_sub(last_tick.elapsed()) };
            let first = match rx.recv_timeout(wait.max(Duration::from_millis(1))) {
                Ok(e) => Some(e),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => break,
            };
            let mut c = core.lock();
            let held = Instant::now();
            gap = if c.window_visible.load(Ordering::Relaxed) { FLUSH_GAP } else { HIDDEN_FLUSH_GAP };
            if let Some(e) = first {
                c.survive(|c| c.handle_event(e));
                while held.elapsed() < EVENTS_AT_ONCE
                    && let Ok(e) = rx.try_recv()
                {
                    c.survive(|c| c.handle_event(e));
                }
                pending = true;
            }
            if last_tick.elapsed() >= TICK {
                pending |= c.survive(Core::tick);
                last_tick = Instant::now();
            }
            if pending && last_flush.elapsed() >= gap && pace.wait().is_zero() {
                last_flush = Instant::now();
                c.survive(|c| drop(c.send_out()));
                pending = c.sent.has_more();
            }
            if let Some(stalled) = pace.take_stall() {
                c.log_stall(stalled);
            }
            perf::held(held);
        }
    });
    if let Err(e) = spawned {
        tracing::error!("couldn't start the core thread: {e}");
    }
}

/// Save a "remember that …" request from a prompt immediately, with an Undo chip. This works
/// even while background learning is paused: the user asked explicitly. Not in a project the
/// user turned learning off in, though: nothing from there is saved.
fn capture_explicit_memory(memory: &Mutex<MemoryStore>, enabled: bool, view: &mut AgentView, prompt: &str) {
    if view.incognito || !enabled {
        return;
    }
    let Some((text, kind, about_project)) = crate::memory::explicit_request(prompt) else { return };
    if !crate::memory::learns_in(&view.project.key) {
        let name = view.project.name.clone();
        view.notice(Level::Info, format!("Not saved to memory: learning is off in {name}. Turn it back on from the folder menu."));
        return;
    }
    let scope = if about_project { view.project.scope() } else { Scope::Global };
    let source = Source { session: view.session_id.clone(), title: None, quote: Some(prompt.trim().to_owned()), at: crate::memory::now() };
    let id = memory.lock().insert(kind, scope, &text, Origin::User, MemoryState::Active, 0.95, Some(source));
    if let Some(id) = id {
        view.push(Item::Memory { ids: vec![id], text, learned: false, undone: false });
    }
}

/// Working directory a Copilot session was started in (from its `workspace.yaml`).
fn session_cwd(id: &str) -> Option<PathBuf> {
    let file = dirs::home_dir()?.join(".copilot").join("session-state").join(id).join("workspace.yaml");
    let text = std::fs::read_to_string(file).ok()?;
    text.lines().find_map(|l| l.strip_prefix("cwd:")).map(|v| PathBuf::from(v.trim().trim_matches('"').trim_matches('\'')))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_arguments() {
        let s = Startup::parse(["--agent".to_owned(), "fix the build".to_owned(), "--no-restore".to_owned()], None);
        assert_eq!(s.agent, Some(Some("fix the build".to_owned())));
        assert!(!s.restore && !s.shell);
        let s = Startup::parse(["--agent".to_owned(), "--shell".to_owned()], None);
        assert_eq!(s.agent, Some(None));
        assert!(s.shell);
        let tmp = std::env::temp_dir();
        let s = Startup::parse([".".to_owned()], Some(&tmp));
        assert_eq!(s.cwd, Some(tmp.join(".")));
    }

    #[test]
    fn the_thinking_level_follows_what_the_model_offers() {
        let model = |id: &str, efforts: &[&str], default: Option<&str>| ModelInfo {
            id: id.into(),
            name: id.into(),
            multiplier: Some(1.0),
            category: None,
            efforts: efforts.iter().map(|e| e.to_string()).collect(),
            default_effort: default.map(str::to_owned),
            contexts: Vec::new(),
        };
        let models = [model("opus", &["low", "medium", "high", "max"], Some("medium")), model("mini", &[], None)];
        let want = |e: &str| Some(e.to_owned());
        assert_eq!(effort_for(&models, Some("opus"), want("max")), want("max"));
        // A level the model doesn't offer falls back to its default; a model without levels gets none.
        assert_eq!(effort_for(&models, Some("opus"), want("xhigh")), want("medium"));
        assert_eq!(effort_for(&models, Some("mini"), want("high")), None);
        // Unknown models, or nothing chosen, leave it to the runtime.
        assert_eq!(effort_for(&models, Some("new-model"), want("high")), None);
        assert_eq!(effort_for(&models, Some("opus"), None), None);
    }

    #[test]
    fn a_long_context_window_is_only_asked_of_models_that_have_one() {
        use crate::agent::backend::ContextSize;
        let size = |tier: &str, tokens: i64| ContextSize { tier: tier.into(), tokens: Some(tokens), pricier: false };
        let model = |id: &str, contexts: Vec<ContextSize>| ModelInfo { id: id.into(), name: id.into(), multiplier: None, category: None, efforts: Vec::new(), default_effort: None, contexts };
        let models = [model("opus", vec![size("default", 200_000), size("long_context", 1_000_000)]), model("haiku", Vec::new())];
        let want = |t: &str| Some(t.to_owned());
        assert_eq!(tier_for(&models, Some("opus"), want("long_context")), want("long_context"));
        assert_eq!(tier_for(&models, Some("opus"), want("default")), want("default"));
        // The runtime would accept a long window for any model, so Graysense mustn't ask for one it lacks.
        assert_eq!(tier_for(&models, Some("haiku"), want("long_context")), None);
        assert_eq!(tier_for(&models, Some("new-model"), want("long_context")), None);
        assert_eq!(tier_for(&models, Some("opus"), None), None);
    }

    #[test]
    fn workspaces_saved_by_earlier_versions_still_reopen() {
        // A field missing from an older file mustn't fail the parse (that would reopen nothing).
        let ws: Workspace = serde_json::from_str(r#"{ "bays": [{ "kind": "Agent", "cwd": "C:\\code", "session_id": "s1" }], "focused": 0 }"#).unwrap();
        let Some(SavedBay::Agent { session_id, auto_approve, working, unread, .. }) = ws.bays.first() else { panic!("expected an agent") };
        assert_eq!((session_id.as_deref(), *auto_approve, *working, unread.len()), (Some("s1"), None, false, 0));
        // Before split view and sessions' own terminals: nothing side by side, every terminal its own.
        let ws: Workspace = serde_json::from_str(r#"{ "bays": [{ "kind": "Shell", "cwd": "C:\\code" }], "focused": 0 }"#).unwrap();
        assert!(ws.split.is_empty());
        assert!(matches!(ws.bays.first(), Some(SavedBay::Shell { owner: None, .. })));
        // Before a session could be opened for a mission it hasn't started on.
        let ws: Workspace = serde_json::from_str(r#"{ "bays": [{ "kind": "Agent", "cwd": "C:\\code", "fresh": true }] }"#).unwrap();
        assert!(matches!(ws.bays.first(), Some(SavedBay::Agent { fresh: true, mission_due: None, .. })));
        // And a file without them is what this version writes when there are none.
        assert!(!serde_json::to_string(&ws).unwrap().contains("split") && !serde_json::to_string(&ws).unwrap().contains("owner"));
    }
}
