//! Everything the UI can ask the core to do, as one serializable [`Action`] (sent by the `act`
//! command). Each returns a small JSON result (a new bay's id, …) or an error to show.

use std::path::PathBuf;
use std::time::Instant;

use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::{BayKind, Core, ShellCommand, panes};
use crate::agent::backend::{AppCmd, Change, Cmd, McpCmd, PluginCmd};
use crate::agent::{BayId, Item, Level, Mode, PermDecision};
use crate::memory::{Origin, Scope, State as MemoryState};
use crate::missions::Status as MissionStatus;
use crate::sessions;
use crate::settings;
use crate::util::{open_in_vscode, open_path, reveal_path};

#[derive(Deserialize, Debug)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Action {
    // bays
    NewSession { prompt: Option<String>, #[serde(default)] incognito: bool },
    /// `worktree`: the session gets a worktree of its own, made from `dir`'s repository.
    NewAgent { dir: String, prompt: Option<String>, #[serde(default)] worktree: bool },
    /// `command`: run it once the shell is ready, as if typed. `owner`: the session it's the
    /// terminal of (shown in that session's drawer; it opens in the session's folder).
    NewShell { dir: Option<String>, shell: Option<String>, #[serde(default)] command: Option<String>, #[serde(default)] owner: Option<BayId> },
    /// Make the copy before the first message, or pop out a drawer that moved outside it.
    WorktreeTerminal { bay: BayId, replace: Option<BayId>, #[serde(default)] standalone: bool },
    /// A session's own terminal becomes a terminal of its own, in front.
    ShellDetach { bay: BayId },
    FocusBay { bay: BayId },
    /// Show `bay` beside the session in front (it's then in front).
    SplitOpen { bay: BayId },
    /// Take `bay` out of the side-by-side view (it stays open).
    SplitClose { bay: BayId },
    /// Try Copilot again (the setup card's Retry).
    ClientRetry,
    ClientLogin,
    /// `worktree`: what to do with the session's worktree: "keep" it, "discard" it (and its
    /// branch), or (left out) remove it only if nothing was done in it.
    CloseBay { bay: BayId, #[serde(default)] worktree: Option<String> },
    MaximizeBay { bay: BayId },
    MoveBay { bay: BayId, to: usize },
    ShellTitle { bay: BayId, title: String },
    /// The folder a terminal's shell is in now (from shell integration).
    ShellCwd { bay: BayId, dir: String },
    /// Send a transcript from item `from` on (earlier messages, or all of them to find in), or
    /// (left out) go back to its latest items.
    TranscriptWindow { bay: BayId, #[serde(default)] from: Option<usize> },
    // agents
    /// `queue`: if the agent is mid-turn, wait for the turn to end instead of steering it.
    Send { bay: BayId, text: String, #[serde(default)] queue: bool },
    /// No path from the client: an open chat's folder, or the host's default.
    RemoteNewSession { folder: Option<BayId> },
    RemoteSend { bay: BayId, text: String },
    RemoteReply { bay: BayId, request_id: String, reply: Reply },
    Abort { bay: BayId },
    /// Send what a subagent (`agent`: its id) said and did, and keep it up to date.
    SubagentShow { bay: BayId, agent: String },
    /// Stop a subagent; the session goes on.
    SubagentStop { bay: BayId, agent: String },
    /// Switch model, thinking effort and/or context window (one left out keeps the current one when the model offers it).
    SetModel {
        bay: BayId,
        model: String,
        #[serde(default)]
        effort: Option<String>,
        /// "default" or "long_context"; "auto" for the model's usual window.
        #[serde(default)]
        context: Option<String>,
    },
    SetMode { bay: BayId, mode: String },
    /// Move an agent to another folder (a session that hasn't started yet starts there).
    ChangeFolder { bay: BayId, dir: String },
    Rename { bay: BayId, name: String },
    Attach { bay: BayId, paths: Vec<String> },
    Detach { bay: BayId, path: String },
    SetAutoApprove { bay: BayId, on: bool },
    /// Work as one of the session's custom agents (`agent`: its id; left out: none).
    SelectAgent { bay: BayId, #[serde(default)] agent: Option<String> },
    /// Keep a prompt to send again, or (`id`) change one.
    PromptSave { #[serde(default)] id: Option<u64>, name: String, text: String },
    PromptDelete { id: u64 },
    /// Keep the open sessions and terminals as a named workspace.
    WorkspaceSave { name: String },
    /// Open a saved workspace beside what's open, or (`replace`) instead of it (`confirmed`: even with agents working).
    WorkspaceOpen { name: String, #[serde(default)] replace: bool, #[serde(default)] confirmed: bool },
    WorkspaceRename { name: String, to: String },
    WorkspaceDelete { name: String },
    /// Send a message to several models at once, each in a copy of the session (in worktrees of
    /// their own with `worktrees`), to compare.
    Compare { bay: BayId, text: String, models: Vec<String>, #[serde(default)] worktrees: bool },
    /// Keep one copy of a comparison, closing the rest.
    CompareKeep { bay: BayId },
    /// Stop comparing, keeping every copy open.
    CompareEnd { bay: BayId },
    /// Whether a folder is in a Git repository.
    InRepo { path: String },
    /// Take back a message waiting for the agent (`key` from `QueuedDto`) before it reads it.
    QueueRemove { bay: BayId, key: u64 },
    /// Take back a waiting message and put it in the message box, to write it again.
    QueueEdit { bay: BayId, key: u64 },
    /// Have the agent read a message queued for after the turn at its next step instead.
    QueueSendNow { bay: BayId, key: u64 },
    ClearTranscript { bay: BayId },
    /// Rewind the conversation to the message at `index` and then `then` it: "undo" (back in the
    /// message box), "edit" (send it changed) or "retry" (send it again, on `model` if given).
    /// The user confirms with `RewindConfirm`.
    RewindStart { bay: BayId, index: usize, then: String, #[serde(default)] model: Option<String>, event_id: Option<String> },
    /// `text`: the changed message, when editing.
    RewindConfirm { bay: BayId, restore_files: bool, #[serde(default)] text: Option<String>, request_id: Option<String> },
    RewindCancel { bay: BayId, request_id: Option<String> },
    /// Copy the session into a new one: up to the message at `index` (put in the copy's message
    /// box), or all of it. `worktree`: the copy works in a worktree of its own.
    Fork { bay: BayId, #[serde(default)] index: Option<usize>, #[serde(default)] worktree: bool },
    /// Merge the session's worktree branch into the branch it came from, committing what isn't
    /// yet with `message` (the session's title if empty). `close`: then close the session and
    /// remove the worktree.
    WorktreeMerge { bay: BayId, #[serde(default)] message: String, #[serde(default)] close: bool },
    /// Push the session's worktree branch and open the page for a pull request.
    WorktreePublish { bay: BayId, #[serde(default)] message: String },
    /// Start a session that hasn't had a message over in a worktree of its own (a new session in
    /// its place, whose bay is returned), when other agents are changing files where it is.
    StartInWorktree { bay: BayId },
    OpenWorktree { path: String, id: String },
    /// Put away the card. Only an explicit completion clears the saved next step.
    HandoffDismiss { bay: BayId, #[serde(default)] complete: bool },
    Reply { bay: BayId, index: usize, reply: Reply },
    ForgetMemories { bay: BayId, index: usize },
    CloseCanvas { bay: BayId, instance: String },
    CanvasCheck { bay: BayId, instance: String, index: usize, done: bool },
    CanvasDraft { bay: BayId, instance: String },
    CloseApp { bay: BayId, view: u64 },
    AppCallTool { view: u64, req_id: Value, tool: String, args: Option<Value> },
    AppReadResource { view: u64, req_id: Value, uri: String },
    AppMessage { view: u64, text: String },
    LearnNow { bay: BayId },
    // files and folders
    OpenPath { path: String },
    RevealPath { path: String },
    /// `line`: open the file at that line.
    OpenInVsCode { path: String, #[serde(default)] line: Option<u32> },
    // sessions
    ResumeSession { id: String, #[serde(default)] handoff: bool },
    RenameSession { id: String, name: String },
    PinSession { id: String, pinned: bool },
    DeleteSession { id: String },
    RefreshSessions,
    // missions
    MissionAdd { text: String },
    /// `over`: what it's written over. Answers `false`, and changes nothing, if that isn't what it says
    /// anymore. (A page of a version before 0.22 doesn't say.)
    MissionEdit { id: u64, title: String, notes: String, #[serde(default)] over: Option<crate::missions::Over> },
    MissionStatus { id: u64, status: String },
    /// Put it right before another (or after them all), in the column of `status` if that's another.
    MissionMove { id: u64, #[serde(default)] status: Option<String>, before: Option<u64> },
    MissionRemove { id: u64 },
    MissionUndoRemove,
    MissionSetDir { id: u64, dir: Option<String> },
    MissionSetTags { id: u64, tags: Vec<String> },
    /// Put a tag on, or take it off.
    MissionTag { id: u64, tag: String, on: bool },
    /// Have Copilot file and tag missions, and find the ones that are the same work.
    MissionsOrganize,
    /// Take back what organizing, combining or an agent did.
    MissionsUndo { id: u64 },
    /// What organizing did has been read.
    MissionsSeen { id: u64 },
    /// `same`: the suggestion this answers, if it's one of Copilot's.
    MissionsCombine { ids: Vec<u64>, title: String, #[serde(default)] same: Option<u64> },
    /// The missions of a suggestion are different work.
    MissionsKeepApart { same: u64 },
    /// `worktree`: in a session with a worktree of its own, made from the mission's folder.
    MissionLaunch { id: u64, #[serde(default)] worktree: bool },
    /// Open a session for it with its brief still to send. Returns the session's bay and the brief.
    MissionDraft { id: u64 },
    MissionDelegate { id: u64, bay: BayId },
    // memory
    MemoryAdd { text: String, kind: String, project: Option<String> },
    MemoryEdit { id: u64, text: String, kind: String, project: Option<String> },
    MemoryPin { id: u64, pinned: bool },
    MemoryArchive { id: u64 },
    /// The user says a memory an agent was given is wrong or outdated.
    MemoryFlag { id: u64 },
    MemoryRestore { id: u64 },
    MemoryPurge { id: u64 },
    MemoryAccept { id: u64 },
    MemoryDismiss { id: u64 },
    MemoryAcceptAll { ids: Vec<u64> },
    MemoryClearAll,
    MemoryExport { path: String, markdown: bool },
    MemoryImport { path: String },
    /// Merge memories that say the same thing, now.
    MemoryTidy,
    // GitHub sync
    /// Connect to a repository (`owner/name` or its address), or with `create` make a new private one.
    SyncConnect { repo: String, create: bool },
    /// The answer to what sync is waiting on: `merge`, `replace`, `public`, `keep`, `remove` or `cancel`.
    SyncAnswer { choice: String },
    SyncNow,
    SyncDisconnect,
    SyncOptions { auto: Option<bool>, files: Option<bool>, settings: Option<bool>, missions: Option<bool> },
    // notes (the user's saved context: memories of kind Note)
    NoteAdd {
        text: String,
        #[serde(default)]
        files: Vec<String>,
        #[serde(default)]
        links: Vec<String>,
        project: Option<String>,
        session: Option<String>,
        title: Option<String>,
    },
    NoteAttach {
        id: u64,
        #[serde(default)]
        files: Vec<String>,
        #[serde(default)]
        links: Vec<String>,
    },
    NoteDetach { id: u64, index: usize },
    NoteVote { id: u64, delta: i32 },
    NoteOpen { id: u64, index: usize },
    NoteReveal { id: u64, index: usize },
    NoteTouched { id: u64 },
    NoteAsk { question: String, ids: Vec<u64> },
    // settings and panels
    SetSettings { changes: Map<String, Value> },
    SetSide { panel: Option<String> },
    /// The window was minimized or covered (`visible: false`), or shown again: updates come less
    /// often while nobody sees them.
    WindowVisible { visible: bool },
    // MCP servers and plugins
    McpRefresh,
    McpSave { name: String, config: Value, update: bool },
    McpRemove { name: String },
    McpSetEnabled { name: String, enabled: bool },
    McpTools { server: String },
    McpRestart { server: String },
    McpStop { server: String },
    McpStart { server: String },
    PluginsRefresh,
    PluginInstall { source: String },
    PluginUninstall { name: String },
    PluginSetEnabled { name: String, enabled: bool },
    PluginUpdate { name: String },
    PluginUpdateAll,
    MarketAdd { source: String },
    MarketRemove { name: String },
    MarketBrowse { market: String },
    // updates and search
    UpdateCheck,
    UpdateDownload,
    UpdateRestart { confirmed: bool },
    SearchRefresh,
}

/// An answer to a prompt in a transcript.
#[derive(Deserialize, Debug)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Reply {
    /// `once`, `session` or `reject`.
    Permission { decision: String, feedback: Option<String> },
    Ask { answer: String, freeform: bool },
    /// `accept` (with `content` for forms), `decline` or `cancel`.
    Elicit { action: String, content: Option<Value> },
    Plan { approved: bool, action: Option<String>, feedback: Option<String> },
    /// `yes`, `always` or `no`.
    Switch { choice: String },
}

const READ_ALREADY: &str = "Copilot has read that message already.";

// The transcript can be cleared or rewound between showing a remote prompt and
// answering it. Bind the answer to the original one-shot sender, never a slot.
fn remote_request(items: &[Item], id: &str, reply: &Reply) -> Result<usize, String> {
    items
        .iter()
        .position(|item| match (item, reply) {
            (Item::Permission(p), Reply::Permission { decision, .. }) => p.reply.is_some() && p.request_id == id && matches!(decision.as_str(), "once" | "reject"),
            (Item::Ask(a), Reply::Ask { answer, freeform }) => a.reply.is_some() && a.request_id == id && if *freeform { a.freeform } else { a.choices.contains(answer) },
            (Item::Elicit(e), Reply::Elicit { action, content }) => {
                e.reply.is_some() && e.request_id == id && e.url.is_none() && (action == "decline" || (action == "accept" && content.as_ref().is_some_and(Value::is_object)))
            }
            (Item::Plan(p), Reply::Plan { .. }) => p.reply.is_some() && p.request_id == id,
            (Item::Switch(s), Reply::Switch { choice }) => s.reply.is_some() && s.request_id == id && matches!(choice.as_str(), "yes" | "no" | "always"),
            _ => false,
        })
        .ok_or_else(|| "That request is no longer waiting or can't be answered this way.".into())
}

fn mode_of(s: &str) -> Result<Mode, String> {
    Mode::parse(if s.eq_ignore_ascii_case("ask") { "interactive" } else { s }).ok_or_else(|| format!("Unknown mode “{s}”. Use ask, plan or autopilot."))
}

fn mission_status(s: &str) -> Result<MissionStatus, String> {
    match s {
        "idea" => Ok(MissionStatus::Idea),
        "active" => Ok(MissionStatus::Active),
        "review" => Ok(MissionStatus::Review),
        "done" => Ok(MissionStatus::Done),
        other => Err(format!("Unknown mission status “{other}”.")),
    }
}

fn scope_of(project: Option<String>) -> Scope {
    match project.filter(|p| !p.trim().is_empty()) {
        Some(key) => Scope::Project(key),
        None => Scope::Global,
    }
}

impl Core {
    pub fn act(&mut self, action: Action) -> Result<Value, String> {
        let ok = Ok(Value::Null);
        match action {
            Action::NewSession { prompt, incognito } => {
                let prompt = prompt.filter(|p| !p.trim().is_empty());
                let bay = self.new_session(prompt, incognito);
                Ok(json!(bay))
            }
            Action::NewAgent { dir, prompt, worktree } => {
                let dir = PathBuf::from(dir);
                if !dir.is_dir() {
                    self.forget_dir(&dir);
                    return Err(format!("{} isn't a folder.", dir.display()));
                }
                let prompt = prompt.filter(|p| !p.trim().is_empty());
                if worktree {
                    return Ok(json!(self.new_agent_in_worktree(dir, prompt)?));
                }
                Ok(json!(self.new_agent(dir, prompt, None, None, false)))
            }
            Action::NewShell { dir, shell, command, owner } => {
                let dir = if let Some(id) = owner {
                    self.terminal_folder(id)?
                } else if let Some(dir) = dir {
                    PathBuf::from(dir)
                } else if let Some(id) = self.focused.filter(|&id| self.agent(id).is_some_and(|v| v.worktree_from.is_some() || v.worktree.is_some())) {
                    self.terminal_folder(id)?
                } else {
                    self.live_focused_dir().unwrap_or_else(|| self.settings.default_dir())
                };
                if !dir.is_dir() {
                    self.forget_dir(&dir);
                    return Err(format!("Can't open a terminal: {} isn't a folder.", dir.display()));
                }
                let command = command.filter(|c| !c.trim().is_empty()).map(ShellCommand::Type);
                Ok(json!(self.new_shell(dir, shell, command, owner)))
            }
            Action::WorktreeTerminal { bay, replace, standalone } => self.worktree_terminal(bay, replace, standalone).map(|id| json!(id)),
            Action::ShellDetach { bay } => {
                if self.shell_owner(bay).is_some() {
                    self.set_shell_owner(bay, None);
                    self.focus(bay);
                    self.maximized = false;
                }
                ok
            }
            Action::SplitOpen { bay } => {
                // A session's own terminal shows in its drawer, not beside it.
                if self.bay_index(bay).is_some() && self.shell_owner(bay).is_none() {
                    let front = self.focused.map(|f| self.shell_owner(f).unwrap_or(f));
                    panes::open_beside(&mut self.split, front, bay);
                    self.focus(bay);
                    self.maximized = false;
                }
                ok
            }
            Action::SplitClose { bay } => {
                let was = self.split.clone();
                panes::close_pane(&mut self.split, bay);
                // The others show side by side again; if the pane closed was in front, one of them takes its place.
                self.maximized = false;
                if self.focused == Some(bay)
                    && let Some(&next) = was.iter().find(|&&b| b != bay)
                {
                    self.focus(next);
                }
                ok
            }
            Action::ClientRetry => {
                self.retry_setup();
                ok
            }
            Action::ClientLogin => {
                let dir = dirs::home_dir().unwrap_or_else(|| self.settings.default_dir());
                Ok(json!(self.new_shell(dir, None, Some(ShellCommand::CopilotLogin), None)))
            }
            Action::FocusBay { bay } => {
                self.focus(bay);
                // The UI shows it already; if that bay has gone, the focus it keeps must reach it.
                self.sent.app = 0;
                ok
            }
            Action::WindowVisible { visible } => {
                self.window_visible.store(visible, std::sync::atomic::Ordering::Relaxed);
                ok
            }
            Action::ShellCwd { bay, dir } => {
                let dir = crate::util::tidy_path(&PathBuf::from(dir.trim()));
                if dir.is_dir()
                    && let Some(BayKind::Shell(s)) = self.bays.iter_mut().find(|b| b.id == bay).map(|b| &mut b.kind)
                {
                    s.copy_branch = crate::worktree::detect(&dir).map(|w| w.branch);
                    s.cwd = dir;
                }
                ok
            }
            Action::TranscriptWindow { bay, from } => {
                let sent = self.sent.items.entry(bay).or_default();
                match from {
                    Some(from) => sent.show_from(from),
                    None => sent.show_latest(),
                }
                ok
            }
            Action::CloseBay { bay, worktree } => {
                if worktree.as_deref() == Some("discard") {
                    let v = self.agent(bay).ok_or("That agent is closed.")?;
                    if v.worktree.is_none() || v.worktree_busy.is_some() || v.status.is_busy() || v.status.needs_attention() {
                        return Err("The session changed or is still working. Nothing was discarded.".into());
                    }
                }
                self.close_with_worktree(bay, worktree.as_deref());
                if worktree.as_deref() == Some("keep") {
                    self.toast(Level::Info, "Kept the separate copy. Reopen it from Project copies in the sidebar.");
                }
                ok
            }
            Action::MaximizeBay { bay } => {
                // Only a pane of the side-by-side view can be shown alone for a while.
                let bay = self.shell_owner(bay).unwrap_or(bay);
                let zoom = !self.maximized && self.split.contains(&bay);
                self.focus(bay);
                self.maximized = zoom;
                self.sent.app = 0;
                ok
            }
            Action::MoveBay { bay, to } => {
                if let Some(from) = self.bay_index(bay) {
                    let b = self.bays.remove(from);
                    let to = to.min(self.bays.len());
                    self.bays.insert(to, b);
                }
                ok
            }
            Action::ShellTitle { bay, title } => {
                if let Some(BayKind::Shell(s)) = self.bays.iter_mut().find(|b| b.id == bay).map(|b| &mut b.kind) {
                    s.title = Some(crate::terminal::shells::friendly_title(&title));
                }
                ok
            }
            Action::Send { bay, text, queue } => self.send(bay, text, !queue).map(|_| Value::Null),
            Action::RemoteNewSession { folder } => {
                let dir = match folder {
                    Some(id) if self.agent(id).is_some_and(|v| !v.incognito && !v.deferred && v.worktree_busy.is_none()) => self.terminal_folder(id)?,
                    Some(_) => return Err("That session folder is no longer available.".into()),
                    None => self.settings.default_dir(),
                };
                if !dir.is_dir() {
                    return Err("That folder is no longer available.".into());
                }
                // A phone starting a chat mustn't move the keyboard on the host.
                let front = (self.focused, self.maximized);
                let bay = self.open_agent(dir, None, None, None, false, |v| v.auto_approve.store(false, std::sync::atomic::Ordering::Relaxed));
                if front.0.is_some() {
                    (self.focused, self.maximized) = front;
                }
                self.note_overlap(bay);
                Ok(json!(bay))
            }
            Action::RemoteSend { bay, text } => {
                let v = self.agent(bay).filter(|v| !v.incognito).ok_or("That session is not available.")?;
                if !v.attachments.is_empty() {
                    return Err("Send or remove the attachments on the host first.".into());
                }
                self.send(bay, text, true)?;
                ok
            }
            Action::RemoteReply { bay, request_id, reply } => {
                let v = self.agent(bay).filter(|v| !v.incognito).ok_or("That session is not available.")?;
                let index = remote_request(&v.items, &request_id, &reply)?;
                self.reply(bay, index, reply)?;
                ok
            }
            Action::Abort { bay } => {
                if self.agent(bay).is_some_and(|v| !v.deferred) {
                    self.backend.send(Cmd::Abort { bay });
                }
                ok
            }
            Action::SubagentShow { bay, agent } => {
                self.agent_mut(bay).ok_or("That agent is closed.")?.open_subagent(&agent)?;
                self.sent.show_thread(bay, agent);
                ok
            }
            Action::SubagentStop { bay, agent } => {
                if self.agent(bay).and_then(|v| v.subagent(&agent)).is_some_and(|x| x.running()) {
                    self.backend.send(Cmd::StopSubagent { bay, agent });
                }
                ok
            }
            Action::SetModel { bay, model, effort, context } => {
                let v = self.agent(bay).ok_or("That agent is closed.")?;
                // "auto" (or "") asks for the model's own default; leaving it out keeps the current one.
                let auto = |x: &Option<String>| matches!(x.as_deref().map(str::trim), Some("auto" | ""));
                let (clear, clear_tier) = (auto(&effort), auto(&context));
                let wanted = if clear { None } else { effort.or_else(|| v.effort.clone()) };
                let wanted_tier = if clear_tier { None } else { context.or_else(|| v.context_tier.clone()) };
                let resolved = self.effort_for(Some(&model), wanted.clone());
                let tier = self.tier_for(Some(&model), wanted_tier.clone());
                // A setting the new model doesn't offer mustn't linger either.
                let change = |got: &Option<String>, clear: bool, wanted: bool| match got {
                    Some(x) => Change::Set(x.clone()),
                    None if clear || wanted => Change::Clear,
                    None => Change::Keep,
                };
                let (effort, tier_change) = (change(&resolved, clear, wanted.is_some()), change(&tier, clear_tier, wanted_tier.is_some()));
                let v = self.agent_mut(bay).ok_or("That agent is closed.")?;
                v.model = Some(model.clone());
                v.effort = resolved;
                v.context_tier = tier;
                if !v.deferred {
                    self.backend.send(Cmd::SetModel { bay, model, effort, tier: tier_change });
                }
                ok
            }
            Action::SetMode { bay, mode } => {
                let mode = mode_of(&mode)?;
                let v = self.agent_mut(bay).ok_or("That agent is closed.")?;
                v.mode = mode;
                if !v.deferred {
                    self.backend.send(Cmd::SetMode { bay, mode });
                }
                self.sent.bays.forget(bay);
                ok
            }
            Action::ChangeFolder { bay, dir } => {
                let dir = crate::util::tidy_path(&PathBuf::from(dir.trim()));
                if !dir.is_dir() {
                    self.forget_dir(&dir);
                    return Err(format!("{} isn't a folder.", dir.display()));
                }
                self.change_folder(bay, dir)?;
                ok
            }
            Action::Rename { bay, name } => {
                self.rename_bay(bay, name);
                ok
            }
            Action::Attach { bay, paths } => {
                let v = self.agent_mut(bay).ok_or("That agent is closed.")?;
                let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
                // A file can come with some of its lines (`app.ts:12-30`).
                let missing = |p: &PathBuf| match crate::util::split_lines(p) {
                    (file, Some(_)) => !file.is_file(),
                    (file, None) => !file.exists(),
                };
                if let Some(p) = paths.iter().find(|p| missing(p)) {
                    return Err(format!("Couldn't attach {}: the path doesn't exist or isn't accessible.", p.display()));
                }
                for p in paths {
                    if !v.attachments.contains(&p) {
                        v.attachments.push(p);
                    }
                }
                ok
            }
            Action::Detach { bay, path } => {
                if let Some(v) = self.agent_mut(bay) {
                    v.attachments.retain(|p| p.display().to_string() != path);
                }
                ok
            }
            Action::SetAutoApprove { bay, on } => {
                if let Some(v) = self.agent_mut(bay) {
                    v.auto_approve.store(on, std::sync::atomic::Ordering::Relaxed);
                }
                self.sent.bays.forget(bay);
                ok
            }
            Action::SelectAgent { bay, agent } => {
                let v = self.agent_mut(bay).ok_or("That agent is closed.")?;
                if v.deferred || v.session_id.is_none() {
                    return Err("Send the first message, then choose an agent.".into());
                }
                v.agent = agent.clone();
                self.backend.send(Cmd::SelectAgent { bay, agent });
                ok
            }
            Action::PromptSave { id, name, text } => self.prompts.put(id, &name, &text).map(|id| json!(id)),
            Action::WorkspaceSave { name } => self.workspace_save(&name),
            Action::WorkspaceOpen { name, replace, confirmed } => self.workspace_open(&name, replace, confirmed),
            Action::WorkspaceRename { name, to } => self.workspaces.rename(&name, &to).map(|_| Value::Null),
            Action::WorkspaceDelete { name } => self.workspaces.delete(&name).map(|_| Value::Null),
            Action::Compare { bay, text, models, worktrees } => self.compare(bay, text, models, worktrees).map(|_| Value::Null),
            Action::CompareKeep { bay } => self.compare_keep(bay).map(|_| Value::Null),
            Action::CompareEnd { bay } => self.compare_end(bay).map(|_| Value::Null),
            Action::InRepo { path } => Ok(Value::Bool(crate::worktree::in_repo(std::path::Path::new(path.trim())))),
            Action::PromptDelete { id } => {
                self.prompts.remove(id);
                ok
            }
            Action::QueueRemove { bay, key } => self.take_back(bay, key, false),
            Action::QueueEdit { bay, key } => self.take_back(bay, key, true),
            Action::QueueSendNow { bay, key } => {
                let (message_id, ..) = self.agent(bay).and_then(|v| v.queued_message(key)).ok_or(READ_ALREADY)?;
                self.backend.send(Cmd::SendNow { bay, message_id });
                ok
            }
            Action::ClearTranscript { bay } => {
                let waiting = self.agent_mut(bay).and_then(|v| {
                    v.clear_transcript();
                    v.title.clone()
                });
                if let Some(text) = waiting {
                    self.name_after(bay, &text);
                }
                ok
            }
            Action::RewindStart { bay, index, then, model, event_id } => {
                if let Some(expected) = event_id {
                    let v = self.agent(bay).filter(|v| !v.incognito && v.rewind.is_none()).ok_or("That session is not available.")?;
                    if v.rewind_point(index)?.0 != expected || (then == "retry" && v.last_user_event() != Some(&expected)) {
                        return Err("The conversation changed. Try again.".into());
                    }
                }
                self.rewind_start(bay, index, &then, model)?;
                ok
            }
            Action::RewindConfirm { bay, restore_files, text, request_id } => {
                self.check_rewind(bay, request_id)?;
                self.rewind_confirm(bay, restore_files, text)?;
                ok
            }
            Action::RewindCancel { bay, request_id } => {
                self.check_rewind(bay, request_id)?;
                self.rewind_cancel(bay);
                ok
            }
            Action::Fork { bay, index, worktree: false } => self.fork(bay, index).map(|_| Value::Null),
            Action::Fork { bay, index, worktree: true } => self.fork_into_worktree(bay, index).map(|_| Value::Null),
            Action::WorktreeMerge { bay, message, close } => self.merge_worktree(bay, message, close).map(|_| Value::Null),
            Action::WorktreePublish { bay, message } => self.publish_worktree(bay, message).map(|_| Value::Null),
            Action::StartInWorktree { bay } => self.restart_in_worktree(bay).map(|b| json!(b)),
            Action::OpenWorktree { path, id } => self.open_worktree(PathBuf::from(path), id).map(|b| json!(b)),
            Action::HandoffDismiss { bay, complete } => {
                if complete {
                    let v = self.agent(bay).ok_or("That session is closed.")?;
                    let (session, shown) = v.session_id.as_deref().zip(v.handoff.as_ref()).ok_or("That next step is no longer available.")?;
                    self.memory.lock().complete_handoff(session, shown)?;
                    self.toast(Level::Ok, "Next step cleared. The summary stays in Past work.");
                }
                if let Some(v) = self.agent_mut(bay) {
                    v.handoff = None;
                }
                ok
            }
            Action::Reply { bay, index, reply } => self.reply(bay, index, reply).map(|_| Value::Null),
            Action::ForgetMemories { bay, index } => {
                let ids = match self.agent_mut(bay).and_then(|v| v.items.get_mut(index)) {
                    Some(Item::Memory { ids, undone, .. }) if !*undone => {
                        *undone = true;
                        ids.clone()
                    }
                    _ => return ok,
                };
                let mut store = self.memory.lock();
                for id in ids {
                    store.archive(id, "undone");
                }
                drop(store);
                self.toast(Level::Ok, "Forgotten");
                ok
            }
            Action::CloseCanvas { bay, instance } => {
                if let Some(v) = self.agent_mut(bay) {
                    v.canvases.retain(|c| c.instance_id != instance);
                }
                ok
            }
            Action::CanvasCheck { bay, instance, index, done } => {
                let c = self.agent_mut(bay).and_then(|v| v.canvases.iter_mut().find(|c| c.instance_id == instance)).ok_or("That canvas is closed.")?;
                c.check(index, done)?;
                ok
            }
            Action::CanvasDraft { bay, instance } => {
                let c = self.agent_mut(bay).and_then(|v| v.canvases.iter_mut().find(|c| c.instance_id == instance)).ok_or("That canvas is closed.")?;
                c.take_update().map(Value::String)
            }
            Action::CloseApp { bay, view } => {
                self.apps.retain(|a| a.id != view);
                if let Some(v) = self.agent_mut(bay) {
                    v.apps.retain(|a| a.view != view);
                }
                ok
            }
            Action::AppCallTool { view, req_id, tool, args } => {
                let app = self.app_view(view).ok_or("That app is closed.")?;
                let (bay, server) = (app.bay, app.server.clone());
                self.backend.send(Cmd::App(AppCmd::CallTool { bay, view, req_id, server, tool, args }));
                ok
            }
            Action::AppReadResource { view, req_id, uri } => {
                let app = self.app_view(view).ok_or("That app is closed.")?;
                let (bay, server) = (app.bay, app.server.clone());
                self.backend.send(Cmd::App(AppCmd::ReadResource { bay, view, req_id, server, uri }));
                ok
            }
            Action::AppMessage { view, text } => {
                let bay = self.app_view(view).map(|a| a.bay).ok_or("That app is closed.")?;
                self.send(bay, text, false).map(|_| Value::Null)
            }
            Action::LearnNow { bay } => {
                if !self.settings.memory.learning() {
                    return Err("Learning is off. Turn it on in Settings › Memory.".into());
                }
                if let Some(v) = self.agent(bay).filter(|v| !self.settings.memory.learns_in(&v.project.key)) {
                    return Err(format!("Learning is off in {}. Turn it back on from the folder menu.", v.project.name));
                }
                self.start_learning(bay);
                self.toast(Level::Info, "Reading this conversation for things to remember…");
                ok
            }
            Action::OpenPath { path } => {
                open_path(std::path::Path::new(&path));
                ok
            }
            Action::RevealPath { path } => {
                let p = PathBuf::from(&path);
                // The sessions folder is made with the first session; showing it makes it too.
                if !p.exists() && p == self.settings.sessions_root() {
                    let _ = std::fs::create_dir_all(&p);
                }
                reveal_path(&p);
                ok
            }
            Action::OpenInVsCode { path, line } => open_in_vscode(std::path::Path::new(&path), line).map(|_| Value::Null),
            Action::ResumeSession { id, handoff } => {
                let bay = self.resume_session(id);
                if handoff && self.agent(bay).is_some_and(|v| !v.status.is_busy()) {
                    self.offer_handoff(bay, 0);
                }
                Ok(json!(bay))
            }
            Action::RenameSession { id, name } => {
                match self.bays.iter().find(|b| matches!(&b.kind, BayKind::Agent(v) if v.session_id.as_deref() == Some(id.as_str()))).map(|b| b.id) {
                    Some(bay) => self.rename_bay(bay, name),
                    None => {
                        let name = name.trim().chars().take(100).collect::<String>();
                        self.session_index.entry(&id).name = (!name.is_empty()).then_some(name);
                    }
                }
                self.dirty.sessions = true;
                ok
            }
            Action::PinSession { id, pinned } => {
                self.session_index.entry(&id).pinned = pinned;
                self.dirty.sessions = true;
                ok
            }
            Action::DeleteSession { id } => {
                if let Some(bay) = self.bays.iter().find(|b| matches!(&b.kind, BayKind::Agent(v) if v.session_id.as_deref() == Some(id.as_str()))).map(|b| b.id) {
                    self.close_with_worktree(bay, None);
                }
                self.sessions.retain(|s| s.id != id);
                self.session_index.remove(&id);
                self.backend.send(Cmd::DeleteSession { id });
                self.dirty.sessions = true;
                self.toast(Level::Ok, "Session deleted. Its files are still in its folder.");
                ok
            }
            Action::RefreshSessions => {
                self.backend.send(Cmd::ListSessions);
                ok
            }
            Action::MissionAdd { text } => {
                let (title, notes) = crate::missions::split_capture(&text);
                if title.is_empty() {
                    return Err("Write the idea first.".into());
                }
                Ok(json!(self.missions.add(&title, &notes, false)))
            }
            Action::MissionEdit { id, title, notes, over } => {
                self.missions_written.insert(id, Instant::now());
                match over {
                    Some(over) if !self.missions.edit_over(id, &title, &notes, &over) => return Ok(json!(false)),
                    Some(_) => {}
                    None => self.missions.edit(id, &title, &notes),
                }
                ok
            }
            Action::MissionStatus { id, status } => {
                if self.missions.get(id).is_none() {
                    return Err("That mission no longer exists.".into());
                }
                self.missions.set_status(id, mission_status(&status)?);
                ok
            }
            Action::MissionMove { id, status, before } => {
                if self.missions.get(id).is_none() {
                    return Err("That mission no longer exists.".into());
                }
                if let Some(status) = status {
                    self.missions.set_status(id, mission_status(&status)?);
                }
                self.missions.place(id, before);
                ok
            }
            Action::MissionRemove { id } => {
                let index = self.missions.missions.iter().position(|m| m.id == id);
                if let (Some(index), Some(m)) = (index, self.missions.remove(id)) {
                    let (title, private) = (m.title.clone(), m.private);
                    self.removed_mission = Some((m, index));
                    self.toast_about(private, Level::Ok, format!("Deleted “{title}”"), Some(("Undo".into(), json!({ "type": "missionUndoRemove" }))));
                }
                ok
            }
            Action::MissionUndoRemove => {
                if let Some((m, index)) = self.removed_mission.take() {
                    self.missions.restore(m, index);
                }
                ok
            }
            Action::MissionSetDir { id, dir } => {
                // It can be one that isn't there now: on a drive that's unplugged, it's still what the mission is for.
                self.missions.set_dir(id, dir.map(PathBuf::from).filter(|d| d.is_absolute()));
                ok
            }
            Action::MissionSetTags { id, tags } => {
                self.missions.set_tags(id, &tags);
                ok
            }
            Action::MissionTag { id, tag, on } => self.missions.set_tag(id, &tag, on).map(|_| Value::Null),
            Action::MissionsOrganize => self.organize_now().map(|_| Value::Null),
            Action::MissionsUndo { id } => self.undo_missions(id).map(|_| Value::Null),
            Action::MissionsSeen { id } => {
                self.organizer_seen(id);
                ok
            }
            Action::MissionsCombine { ids, title, same } => self.combine_missions(&ids, &title, same).map(|id| json!(id)),
            Action::MissionsKeepApart { same } => {
                if let Some(set) = self.missions.take_same(same) {
                    self.missions.keep_apart(&set.missions);
                }
                ok
            }
            Action::MissionLaunch { id, worktree } => {
                if worktree {
                    self.launch_mission_in_worktree(id)?;
                } else {
                    self.launch_mission(id)?;
                }
                ok
            }
            Action::MissionDraft { id } => self.draft_mission(id).map(|(bay, text)| json!({ "bay": bay, "text": text })),
            Action::MissionDelegate { id, bay } => self.send_mission_to(bay, id).map(|_| Value::Null),
            Action::MemoryAdd { text, kind, project } => {
                let kind = crate::engine::dto::parse_kind(&kind).ok_or("Unknown memory kind.")?;
                let text = text.trim();
                if text.chars().count() < 4 {
                    return Err("Write a little more: a memory needs a few words.".into());
                }
                if crate::memory::looks_secret(text) {
                    return Err("That looks like a secret (a key, token or password). Graysense doesn't store those.".into());
                }
                let id = self.memory.lock().insert(kind, scope_of(project), text, Origin::User, MemoryState::Active, 1.0, None);
                id.map(|id| json!(id)).ok_or_else(|| "That's already remembered.".into())
            }
            Action::MemoryEdit { id, text, kind, project } => {
                let kind = crate::engine::dto::parse_kind(&kind).ok_or("Unknown memory kind.")?;
                if crate::memory::looks_secret(&text) {
                    return Err("That looks like a secret (a key, token or password). Graysense doesn't store those.".into());
                }
                self.memory.lock().edit(id, text.trim(), kind, scope_of(project));
                ok
            }
            Action::MemoryPin { id, pinned } => {
                self.memory.lock().set_pinned(id, pinned);
                ok
            }
            Action::MemoryArchive { id } => {
                self.memory.lock().archive(id, "deleted");
                self.toast_with(Level::Ok, "Memory deleted", Some(("Undo".into(), json!({ "type": "memoryRestore", "id": id }))));
                ok
            }
            Action::MemoryFlag { id } => {
                let mut store = self.memory.lock();
                if !store.get(id).is_some_and(|m| m.state != MemoryState::Archived) {
                    return Err("That memory is no longer saved.".into());
                }
                // Agents that were given it hear so with the next message (MemoryHooks).
                store.archive(id, "flagged");
                drop(store);
                self.toast_with(
                    Level::Ok,
                    "Forgotten, and learning won't save it again. Agents that used it are told with your next message.",
                    Some(("Undo".into(), json!({ "type": "memoryRestore", "id": id }))),
                );
                ok
            }
            Action::MemoryRestore { id } => {
                self.memory.lock().restore(id);
                ok
            }
            Action::MemoryPurge { id } => {
                self.memory.lock().purge(id);
                ok
            }
            Action::MemoryAccept { id } => {
                self.memory.lock().accept(id);
                ok
            }
            Action::MemoryDismiss { id } => {
                self.memory.lock().dismiss(id);
                ok
            }
            Action::MemoryAcceptAll { ids } => {
                let n = self.memory.lock().accept_many(&ids);
                if n == 0 {
                    return Err("Those suggestions changed. Review what's still waiting.".into());
                }
                self.toast(Level::Ok, format!("Accepted {n} suggestion{}", if n == 1 { "" } else { "s" }));
                ok
            }
            Action::MemoryClearAll => {
                self.memory.lock().clear_all();
                self.toast(Level::Ok, "Forgot everything learned. Your notes are kept.");
                ok
            }
            Action::MemoryExport { path, markdown } => {
                let text = {
                    let store = self.memory.lock();
                    if markdown {
                        store.export_markdown(&|key: &str| std::path::Path::new(key).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| key.to_owned()))
                    } else {
                        serde_json::to_string_pretty(&store.export_json()).unwrap_or_default()
                    }
                };
                std::fs::write(&path, text).map_err(|e| format!("Couldn't export: {e}"))?;
                self.toast(Level::Ok, format!("Exported memory to {}", settings::short_path(std::path::Path::new(&path))));
                ok
            }
            Action::MemoryImport { path } => {
                let parsed = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).ok_or("That file isn't a Graysense memory export.")?;
                let n = self.memory.lock().import_json(&parsed);
                self.toast(Level::Ok, format!("Imported {n} memor{} for review", if n == 1 { "y" } else { "ies" }));
                Ok(json!(n))
            }
            Action::MemoryTidy => self.tidy_start(true).map(|_| Value::Null),
            Action::SyncConnect { repo, create } => {
                if repo.trim().is_empty() {
                    return Err("Enter the repository's name.".into());
                }
                self.sync_connect(repo, create, false).map(|_| Value::Null)
            }
            Action::SyncAnswer { choice } => self.sync_answer(&choice).map(|_| Value::Null),
            Action::SyncNow => self.sync_now().map(|_| Value::Null),
            Action::SyncDisconnect => self.sync_disconnect().map(|_| Value::Null),
            Action::SyncOptions { auto, files, settings, missions } => {
                self.sync_options(auto, files, settings, missions);
                ok
            }
            Action::NoteAdd { text, files, links, project, session, title } => {
                let files: Vec<PathBuf> = files.into_iter().map(PathBuf::from).filter(|p| p.exists()).collect();
                let source = (session.is_some() || title.is_some()).then(|| crate::memory::Source { session, title, quote: None, at: crate::memory::now() });
                let id = self.memory.lock().add_note(&text, &files, &links, scope_of(project), source)?;
                self.toast_with(Level::Ok, "Saved to notes", Some(("Show".into(), json!({ "type": "revealMemory", "id": id }))));
                Ok(json!(id))
            }
            Action::NoteAttach { id, files, links } => {
                let files: Vec<PathBuf> = files.into_iter().map(PathBuf::from).filter(|p| p.exists()).collect();
                self.memory.lock().attach_to_note(id, &files, &links);
                ok
            }
            Action::NoteDetach { id, index } => {
                self.memory.lock().detach_from_note(id, index);
                ok
            }
            Action::NoteVote { id, delta } => {
                self.memory.lock().vote(id, delta);
                ok
            }
            Action::NoteOpen { id, index } | Action::NoteReveal { id, index } if self.note_attachment(id, index).is_none() => {
                let _ = (id, index);
                Err("That file or link is gone.".into())
            }
            Action::NoteOpen { id, index } => {
                let a = self.note_attachment(id, index).unwrap_or_else(|| unreachable!());
                self.memory.lock().note_opened(id);
                if a.kind == crate::memory::AttachKind::Link {
                    return Ok(json!({ "url": a.target }));
                }
                let path = a.open_path().ok_or_else(|| format!("{} isn't there anymore.", a.target))?;
                open_path(&path);
                ok
            }
            Action::NoteReveal { id, index } => {
                let a = self.note_attachment(id, index).unwrap_or_else(|| unreachable!());
                let path = a.open_path().ok_or_else(|| format!("{} isn't there anymore.", a.target))?;
                self.memory.lock().note_opened(id);
                reveal_path(&path);
                ok
            }
            Action::NoteTouched { id } => {
                self.memory.lock().note_opened(id);
                ok
            }
            Action::NoteAsk { question, ids } => self.ask_notes(question, ids).map(|bay| json!(bay)),
            Action::SetSettings { changes } => {
                let models: Vec<String> = self.models.iter().map(|m| m.id.clone()).collect();
                let before = self.settings.clone();
                let done = self.settings.apply_patch(&changes, &models)?;
                self.settings_changed(&before);
                // The UI may show the change already (as asked, not as stored): send what's kept.
                self.sent.settings = 0;
                Ok(json!(done))
            }
            Action::SetSide { panel } => {
                let mut changes = Map::new();
                changes.insert("side_panel".into(), panel.map(Value::String).unwrap_or(Value::Null));
                let before = self.settings.clone();
                self.settings.apply_patch(&changes, &[])?;
                self.settings_changed(&before);
                self.sent.settings = 0;
                ok
            }
            Action::McpRefresh => {
                self.refresh_mcp();
                ok
            }
            Action::McpSave { name, config, update } => {
                self.backend.send(Cmd::Mcp(McpCmd::Add { name, config, update }));
                ok
            }
            Action::McpRemove { name } => {
                self.backend.send(Cmd::Mcp(McpCmd::Remove { name }));
                ok
            }
            Action::McpSetEnabled { name, enabled } => {
                self.backend.send(Cmd::Mcp(McpCmd::SetEnabled { name, enabled }));
                ok
            }
            Action::McpTools { server } | Action::McpRestart { server } | Action::McpStop { server } | Action::McpStart { server } if self.focused_agent_bay().is_none() => {
                let _ = server;
                Err("Open an agent first: MCP servers run inside agent sessions.".into())
            }
            Action::McpTools { server } => {
                let bay = self.focused_agent_bay().unwrap_or_default();
                self.mcp.tools.retain(|(s, _)| *s != server);
                self.dirty.mcp = true;
                self.backend.send(Cmd::Mcp(McpCmd::Tools { bay, server }));
                ok
            }
            Action::McpRestart { server } => {
                let bay = self.focused_agent_bay().unwrap_or_default();
                self.backend.send(Cmd::Mcp(McpCmd::Restart { bay, server }));
                ok
            }
            Action::McpStop { server } => {
                let bay = self.focused_agent_bay().unwrap_or_default();
                self.backend.send(Cmd::Mcp(McpCmd::Stop { bay, server }));
                ok
            }
            Action::McpStart { server } => {
                let bay = self.focused_agent_bay().unwrap_or_default();
                self.backend.send(Cmd::Mcp(McpCmd::Start { bay, server }));
                ok
            }
            Action::PluginsRefresh => self.plugin(PluginCmd::Refresh),
            Action::PluginInstall { source } => self.plugin(PluginCmd::Install { source }),
            Action::PluginUninstall { name } => self.plugin(PluginCmd::Uninstall { name }),
            Action::PluginSetEnabled { name, enabled } => self.plugin(PluginCmd::SetEnabled { name, enabled }),
            Action::PluginUpdate { name } => self.plugin(PluginCmd::Update { name }),
            Action::PluginUpdateAll => self.plugin(PluginCmd::UpdateAll),
            Action::MarketAdd { source } => self.plugin(PluginCmd::MarketAdd { source }),
            Action::MarketRemove { name } => self.plugin(PluginCmd::MarketRemove { name }),
            Action::MarketBrowse { market } => {
                self.plugins.browse.retain(|(m, _)| *m != market);
                self.dirty.plugins = true;
                self.plugin(PluginCmd::Browse { market })
            }
            Action::UpdateCheck => {
                self.updater.check();
                ok
            }
            Action::UpdateDownload => {
                self.updater.download();
                ok
            }
            Action::UpdateRestart { confirmed } => {
                let stops = self.restart_to_update(confirmed)?;
                Ok(json!(stops))
            }
            Action::SearchRefresh => {
                self.backend.send(Cmd::ListSessions);
                self.refresh_search_index(true);
                ok
            }
        }
    }

    fn check_rewind(&self, bay: BayId, request_id: Option<String>) -> Result<(), String> {
        if let Some(id) = request_id
            && !self.agent(bay).and_then(|v| v.rewind.as_ref()).is_some_and(|r| r.request_id == id) {
            return Err("That review is no longer active.".into());
        }
        Ok(())
    }

    fn plugin(&mut self, cmd: PluginCmd) -> Result<Value, String> {
        self.backend.send(Cmd::Plugin(cmd));
        Ok(Value::Null)
    }

    /// The focused bay's folder, unless it's a session that hasn't got one yet.
    fn live_focused_dir(&self) -> Option<PathBuf> {
        let b = self.focused.and_then(|id| self.bays.iter().find(|b| b.id == id))?;
        match &b.kind {
            BayKind::Agent(v) if v.deferred => None,
            _ => Some(b.cwd().to_path_buf()).filter(|d| d.is_dir()),
        }
    }

    /// Send a message (with the attached files) to an agent. Mid-turn, `steer` has the agent read
    /// it at its next step; otherwise it waits for the turn to end.
    pub fn send(&mut self, bay: BayId, text: String, steer: bool) -> Result<(), String> {
        self.send_as(bay, text.clone(), text, steer)
    }

    /// One of a note's attachments.
    fn note_attachment(&self, id: u64, index: usize) -> Option<crate::memory::Attachment> {
        self.memory.lock().get(id).and_then(|m| m.attachments.get(index).cloned())
    }

    /// Ask Copilot a question about saved notes: a new session gets the question, the notes
    /// (as context the bubble doesn't show) and their files.
    fn ask_notes(&mut self, question: String, ids: Vec<u64>) -> Result<BayId, String> {
        use crate::memory::Kind;
        let question = question.trim().to_owned();
        if question.is_empty() {
            return Err("Ask a question first.".into());
        }
        let (sent, files, entries) = {
            let mut store = self.memory.lock();
            let notes: Vec<crate::memory::Memory> = ids.iter().filter_map(|id| store.get(*id)).filter(|m| m.kind == Kind::Note && m.state == MemoryState::Active).cloned().collect();
            if notes.len() != ids.len() {
                return Err("A selected note is no longer available. Choose your notes again.".into());
            }
            store.mark_used(&ids);
            let sent = crate::memory::ask_with_notes(&question, &notes.iter().collect::<Vec<_>>());
            let files: Vec<PathBuf> = notes.iter().flat_map(|m| m.attachments.iter().filter_map(|a| a.trusted_path())).filter(|p| p.is_file()).take(8).collect();
            (sent, files, notes.iter().map(|m| m.recalled("Included with your question")).collect::<Vec<_>>())
        };
        let bay = self.new_session(None, false);
        if let Some(v) = self.agent_mut(bay) {
            v.attachments = files;
        }
        self.send_as(bay, question, sent, false)?;
        if let Some(v) = self.agent_mut(bay).filter(|_| !entries.is_empty()) {
            v.recalled(entries);
        }
        Ok(bay)
    }

    /// Send `sent` to an agent while its transcript shows `shown` (they differ when Graysense adds
    /// context the user doesn't need to see again).
    pub fn send_as(&mut self, bay: BayId, shown: String, sent: String, steer: bool) -> Result<(), String> {
        let text = shown.trim_end().to_owned();
        let sent = sent.trim_end().to_owned();
        let v = self.agent(bay).ok_or("That agent is closed.")?;
        if text.trim().is_empty() || sent.trim().is_empty() {
            return Err("Write a message first.".into());
        }
        if v.rewind.as_ref().is_some_and(|r| r.running) {
            return Err("Wait for the conversation to finish rewinding.".into());
        }
        if let Some(busy) = v.worktree_busy {
            return Err(format!("{busy} Send your message when it's done."));
        }
        self.start_due_mission(bay);
        if self.agent(bay).is_some_and(|v| v.deferred) {
            self.start_deferred_as(bay, text, sent);
            return Ok(());
        }
        let v = self.agent(bay).ok_or("That agent is closed.")?;
        // The first message names the session, as does the first after it's cleared.
        if v.title.is_none() {
            self.name_after(bay, &text);
        }
        let (enabled, memory) = (self.settings.memory.enabled, self.memory.clone());
        let v = self.agent_mut(bay).ok_or("That agent is closed.")?;
        let files = std::mem::take(&mut v.attachments);
        v.granted.lock().extend(files.iter().cloned());
        let shown_files = files.iter().map(|p| p.display().to_string()).collect();
        v.echo_user_shown(&text, &sent, shown_files, steer);
        v.learn_due = None;
        super::capture_explicit_memory(&memory, enabled, v, &text);
        self.backend.send(Cmd::Send { bay, text: sent, files, steer });
        Ok(())
    }

    /// Title the session in `bay` after `message` (what the user named it still shows instead).
    fn name_after(&mut self, bay: BayId, message: &str) {
        let Some(v) = self.agent_mut(bay) else { return };
        v.title = Some(message.to_owned());
        let name = sessions::short_title(message);
        let (session, named) = (v.session_id.clone(), v.name.is_some());
        if let Some(id) = session {
            self.session_index.entry(&id).auto_name = Some(name.clone());
            self.dirty.sessions = true;
        }
        if !named {
            self.backend.send(Cmd::NameSession { bay, name, user: false });
        }
    }

    /// Take a message waiting for the agent back before it reads it; `edit` puts it back in the
    /// message box, to write it again.
    fn take_back(&mut self, bay: BayId, key: u64, edit: bool) -> Result<Value, String> {
        let (message_id, prompt, message) = self.agent(bay).and_then(|v| v.queued_message(key)).ok_or(READ_ALREADY)?;
        self.backend.send(Cmd::Withdraw { bay, message_id, prompt, edit: edit.then_some(message) });
        Ok(Value::Null)
    }

    /// Name a session (empty = back to its automatic name).
    fn rename_bay(&mut self, bay: BayId, name: String) {
        let name = name.trim().chars().take(100).collect::<String>();
        let Some(v) = self.agent_mut(bay) else { return };
        v.name = (!name.is_empty()).then(|| name.clone());
        let auto = v.title.as_deref().map(sessions::short_title);
        let (session, deferred, user_name) = (v.session_id.clone(), v.deferred, v.name.clone());
        if let Some(sid) = &session {
            self.session_index.entry(sid).name = user_name;
            self.dirty.sessions = true;
        }
        if !deferred && session.is_some() {
            match (name.is_empty(), auto) {
                (false, _) => self.backend.send(Cmd::NameSession { bay, name, user: true }),
                (true, Some(auto)) => self.backend.send(Cmd::NameSession { bay, name: auto, user: true }),
                (true, None) => {}
            }
        }
    }

    /// Answer a prompt (approval, question, form, plan review, model switch) in a transcript.
    fn reply(&mut self, bay: BayId, index: usize, reply: Reply) -> Result<(), String> {
        let v = self.agent_mut(bay).ok_or("That agent is closed.")?;
        let mut approval = None;
        match (v.items.get_mut(index), reply) {
            (Some(Item::Permission(p)), Reply::Permission { decision, feedback }) => {
                let tx = p.reply.take().ok_or("That was already answered.")?;
                let pr = p.raw.get("promptRequest").or_else(|| p.raw.get("permissionRequest")).cloned().unwrap_or(Value::Null);
                let commands: Vec<String> = if pr.get("kind").and_then(Value::as_str) == Some("commands") {
                    pr.get("commandIdentifiers").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect()).unwrap_or_default()
                } else {
                    Vec::new()
                };
                let feedback = feedback.filter(|f| !f.trim().is_empty());
                let (answer, outcome, allowed) = match decision.as_str() {
                    "once" => (PermDecision::Once, "allowed", true),
                    "session" => (PermDecision::Session, "allowed for this session", true),
                    _ => (PermDecision::Reject(feedback.clone()), "denied", false),
                };
                let _ = tx.send(answer);
                p.outcome = Some(outcome.into());
                p.feedback = feedback.unwrap_or_default();
                if !commands.is_empty() {
                    approval = Some((commands, allowed));
                }
            }
            (Some(Item::Ask(a)), Reply::Ask { answer, freeform }) => {
                let tx = a.reply.take().ok_or("That was already answered.")?;
                if answer.trim().is_empty() {
                    a.reply = Some(tx);
                    return Err("Write an answer first.".into());
                }
                let _ = tx.send(Some((answer.clone(), freeform)));
                a.outcome = Some(answer);
            }
            (Some(Item::Elicit(e)), Reply::Elicit { action, content }) => {
                let tx = e.reply.take().ok_or("That was already answered.")?;
                let outcome = match (action.as_str(), &content) {
                    ("accept", Some(c)) => e.form.summary(c),
                    ("accept", None) => "completed".into(),
                    ("decline", _) => "declined".into(),
                    _ => "cancelled".into(),
                };
                let _ = tx.send(github_copilot_sdk::ElicitationResult { action: if matches!(action.as_str(), "accept" | "decline") { action } else { "cancel".into() }, content });
                e.outcome = Some(outcome);
            }
            (Some(Item::Plan(p)), Reply::Plan { approved, action, feedback }) => {
                let tx = p.reply.take().ok_or("That was already answered.")?;
                let feedback = feedback.filter(|f| !f.trim().is_empty());
                let _ = tx.send(github_copilot_sdk::handler::ExitPlanModeResult { approved, selected_action: action.clone(), feedback });
                p.outcome = Some(if approved { format!("approved ({})", action.unwrap_or_default()) } else { "revising".into() });
            }
            (Some(Item::Switch(s)), Reply::Switch { choice }) => {
                use github_copilot_sdk::handler::AutoModeSwitchResponse as R;
                let tx = s.reply.take().ok_or("That was already answered.")?;
                let (r, label) = match choice.as_str() {
                    "yes" => (R::Yes, "switched"),
                    "always" => (R::YesAlways, "always switch"),
                    _ => (R::No, "declined"),
                };
                let _ = tx.send(r);
                s.outcome = Some(label.into());
            }
            _ => return Err("That prompt is gone.".into()),
        }
        if let Some(a) = approval {
            v.approval_log.push(a);
        }
        v.refresh_waiting();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::{AskPrompt, PermissionPrompt};
    use tokio::sync::oneshot;

    #[test]
    fn remote_replies_bind_to_a_live_request_and_never_grant_a_session() {
        let mut items = vec![
            Item::Permission(PermissionPrompt { request_id: "current".into(), raw: json!({}), agent: None, reply: Some(oneshot::channel().0), outcome: None, feedback: String::new(), about: None }),
            Item::Ask(AskPrompt { request_id: "question".into(), question: "Pick".into(), choices: vec!["A".into()], freeform: false, reply: Some(oneshot::channel().0), outcome: None }),
        ];
        let decide = |s: &str| Reply::Permission { decision: s.into(), feedback: None };
        assert_eq!(remote_request(&items, "current", &decide("once")), Ok(0));
        assert_eq!(remote_request(&items, "current", &decide("reject")), Ok(0));
        assert!(remote_request(&items, "replaced", &decide("once")).is_err());
        assert!(remote_request(&items, "current", &decide("session")).is_err());
        assert!(remote_request(&items, "question", &decide("once")).is_err());
        assert!(remote_request(&items, "question", &Reply::Ask { answer: "B".into(), freeform: true }).is_err());
        assert_eq!(remote_request(&items, "question", &Reply::Ask { answer: "A".into(), freeform: false }), Ok(1));
        if let Item::Permission(p) = &mut items[0] {
            p.reply.take();
        }
        assert!(remote_request(&items, "current", &decide("once")).is_err());
    }
}
