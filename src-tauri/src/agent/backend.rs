//! Copilot SDK backend: owns the client and sessions on the tokio runtime and
//! bridges every interactive callback (permissions, forms, plans, canvases) to the UI.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use async_trait::async_trait;
use github_copilot_sdk::canvas::{CanvasError, CanvasHandler, CanvasResult};
use github_copilot_sdk::handler::{
    AutoModeSwitchHandler, AutoModeSwitchResponse, ElicitationHandler, ExitPlanModeHandler, ExitPlanModeResult,
    PermissionHandler, PermissionResult, UserInputHandler, UserInputResponse,
};
use github_copilot_sdk::rpc::{
    CanvasProviderCloseRequest, CanvasProviderInvokeActionRequest, CanvasProviderOpenRequest, CanvasProviderOpenResult,
    EventLogReadRequest, HistoryFileRestoreSkipReason, HistoryPreviewRewindRequest, HistoryPreviewRewindResult, HistoryRewindChangeType,
    HistoryRewindMode, HistoryRewindOutcome, HistoryRewindRequest, HistoryRewindResult, HistoryRewindUnavailableReason,
    McpAppsCallToolRequest, McpAppsReadResourceRequest, McpConfigAddRequest, McpConfigDisableRequest,
    McpConfigEnableRequest, McpConfigRemoveRequest, McpConfigUpdateRequest, McpDiscoverRequest, McpListToolsRequest,
    McpRestartServerRequest, McpStartServerRequest, McpStopServerRequest, MetadataSetWorkingDirectoryRequest, ModeSetRequest, ModelSwitchToRequest,
    PermissionDecision, PluginsDisableRequest, PluginsEnableRequest, PluginsInstallRequest,
    PluginsMarketplacesAddRequest, PluginsMarketplacesBrowseRequest, PluginsMarketplacesRemoveRequest,
    AgentSelectRequest, PluginsUninstallRequest, PluginsUpdateRequest, QueueSendNowRequest, QueueWithdrawMessageRequest, SessionsForkRequest,
    AgentInfoSource, TasksCancelRequest,
};
use github_copilot_sdk::session::Session;
use github_copilot_sdk::session_events::{ContextTier, SessionMode, SkillSource};
use github_copilot_sdk::subscription::RecvErrorKind;
use github_copilot_sdk::tool::ToolHandler;
use github_copilot_sdk::{
    AskUserVariant, Client, ClientInfo, ClientOptions, ElicitationMode, ElicitationRequest, ElicitationResult,
    ExitPlanModeData, PermissionRequestData, RequestId, ResumeSessionConfig, SessionConfig, SessionEvent, SessionId,
    Tool, ToolInvocation, ToolResult, WorkingDirectoryTrust,
};
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};

use super::{AskPrompt, BayId, ElicitPrompt, Mode, PermDecision, PermissionPrompt, PlanPrompt, SwitchPrompt, forms};

// ------------------------------------------------------------------ public API

#[derive(Clone)]
pub struct UiTx {
    tx: std::sync::mpsc::Sender<Evt>,
}

impl UiTx {
    pub fn new(tx: std::sync::mpsc::Sender<Evt>) -> Self {
        Self { tx }
    }
    pub fn send(&self, e: Evt) {
        let _ = self.tx.send(e);
    }
}

/// Copying a session into a new one.
#[derive(Clone, Debug, Default)]
pub struct ForkJob {
    /// The bay it was asked from.
    pub bay: BayId,
    pub session_id: String,
    /// Copy only what came before this `user.message` event (None: the whole session).
    pub before_event: Option<String>,
    /// The new session's name.
    pub name: String,
    /// It comes from a name the user gave, so it's one too (a title from a message is only a title).
    pub named: bool,
    /// The message it was forked before (and its attached files), for the new session's message box.
    pub text: Option<String>,
    pub files: Vec<String>,
    /// The folder the new session works in (None: the original's), like a worktree of its own.
    pub cwd: Option<PathBuf>,
    /// The copy is one of a comparison: what it runs and the message it gets.
    pub compare: Option<CompareJob>,
}

/// One model of a comparison (see `engine::compare`).
#[derive(Clone, Debug)]
pub struct CompareJob {
    /// The session compared from.
    pub group: BayId,
    pub model: String,
    pub text: String,
    pub files: Vec<PathBuf>,
}

pub struct AgentSpec {
    pub cwd: PathBuf,
    pub model: Option<String>,
    /// Reasoning effort for a new session (None: the model's default).
    pub effort: Option<String>,
    /// Context window tier for a new session ("default" or "long_context"; None: the model's usual one).
    pub context_tier: Option<String>,
    pub mode: Mode,
    pub prompt: Option<String>,
    /// Files attached to `prompt`.
    pub files: Vec<PathBuf>,
    pub auto_approve: Arc<AtomicBool>,
    pub resume: Option<String>,
    /// Files/folders the user attached; reading them never needs another approval.
    pub granted: Arc<parking_lot::Mutex<Vec<PathBuf>>>,
    /// Memory for this agent; `None` when memory is off or the agent is incognito.
    pub memory: Option<AgentMemory>,
    /// Record the files the agent changes (for rewinding a turn along with its files).
    pub track_files: bool,
    /// Added to the agent's system message (about the worktree it works in, say), for new and
    /// resumed sessions alike.
    pub instructions: Option<String>,
}

/// What a model switch does to one of the session's settings (thinking effort, context window).
#[derive(Clone, Debug, PartialEq)]
pub enum Change {
    /// Leave it as it is.
    Keep,
    /// Drop the override: the model's own default.
    Clear,
    Set(String),
}

/// What an agent can do with Graysense memory.
#[derive(Clone)]
pub struct AgentMemory {
    pub store: Arc<parking_lot::Mutex<crate::memory::MemoryStore>>,
    /// The project the agent works in; it changes when the session moves to another folder.
    pub project: Arc<parking_lot::RwLock<crate::memory::Project>>,
    history: Arc<parking_lot::Mutex<RecallHistory>>,
}

impl AgentMemory {
    pub fn new(store: Arc<parking_lot::Mutex<crate::memory::MemoryStore>>, project: crate::memory::Project) -> Self {
        Self { store, project: Arc::new(parking_lot::RwLock::new(project)), history: Default::default() }
    }

    fn project(&self) -> crate::memory::Project {
        self.project.read().clone()
    }
}

/// Shared by the prompt hook and agent lookups. Lock after the memory store.
#[derive(Default)]
struct RecallHistory {
    last_project: Option<String>,
    shown: HashSet<crate::memory::MemoryId>,
    corrected: HashSet<crate::memory::MemoryId>,
}

impl RecallHistory {
    fn record(&mut self, store: &mut crate::memory::MemoryStore, entries: &[crate::memory::Recall]) {
        let ids: Vec<_> = entries.iter().map(|e| e.id).collect();
        store.mark_used(&ids);
        self.shown.extend(ids);
    }
}

pub enum Cmd {
    Connect,
    /// Start Copilot again (so it reads a sign-in made since), when no session is open; else ask
    /// who's signed in.
    Reconnect,
    /// Ask who Copilot is signed in as (answered with [`Evt::Account`]).
    CheckAccount,
    Create { bay: BayId, spec: AgentSpec },
    /// `steer`: if the agent is mid-turn, it reads the message at its next step instead of after the turn.
    Send { bay: BayId, text: String, files: Vec<PathBuf>, steer: bool },
    /// Take back message `message_id` (sent as `prompt`) before the agent reads it; `edit` is the
    /// message to put back in the message box, to write it again.
    Withdraw { bay: BayId, message_id: String, prompt: String, edit: Option<super::QueuedMessage> },
    /// Work as one of the session's custom agents (`None`: none, Copilot itself).
    SelectAgent { bay: BayId, agent: Option<String> },
    /// Have the agent read queued message `message_id` at its next step instead of after the turn.
    SendNow { bay: BayId, message_id: String },
    /// Ask an agent whose work Graysense closing interrupted to pick up where it left off.
    CarryOn { bay: BayId },
    Abort { bay: BayId },
    /// Read what a subagent said and did from the session's history: answered with [`Evt::SubagentRead`].
    ReadSubagent { bay: BayId, agent: String },
    /// Stop one subagent; the session goes on.
    StopSubagent { bay: BayId, agent: String },
    SetModel { bay: BayId, model: String, effort: Change, tier: Change },
    SetMode { bay: BayId, mode: Mode },
    /// Move a session to another folder; memory follows it to `project` once the runtime agrees.
    SetCwd { bay: BayId, dir: PathBuf, project: crate::memory::Project },
    Close { bay: BayId },
    ListModels,
    ListSessions,
    /// Ask how much of the user's premium allowance is left.
    Quota,
    /// Ask what a session has cost so far, in premium requests.
    SessionCost { bay: BayId },
    /// Read a session's whole history again (its events were missed): answered with [`Evt::Resynced`].
    Resync { bay: BayId },
    /// Name an open session: `user` names stick; otherwise only applied until the user names it.
    NameSession { bay: BayId, name: String, user: bool },
    /// Delete a session's history (its folder is left alone).
    DeleteSession { id: String },
    /// Run the memory curator over a conversation excerpt (already formatted).
    Learn { bay: BayId, model: Option<String>, message: String },
    /// Ask what rewinding the conversation to a `user.message` event would do to files.
    RewindPreview { bay: BayId, event_id: String, request_id: String },
    /// Rewind the conversation to a `user.message` event (dropping it and everything after it),
    /// putting the files the dropped turns changed back as they were too when `restore_files`.
    Rewind { bay: BayId, event_id: String, restore_files: bool },
    /// Copy a session into a new one (up to, not including, `to_event_id` when given).
    Fork { job: ForkJob },
    /// Ask a model to compare memories from two PCs (sync's merge). `job` names the request.
    Reconcile { job: u64, model: Option<String>, message: String },
    /// Ask a model which of this PC's memories say the same thing (tidying). `job` names the request.
    Tidy { job: u64, model: Option<String>, message: String },
    /// Ask a model to put missions in order.
    Organize { job: u64, model: Option<String>, ask: crate::engine::organize::Ask },
    Mcp(McpCmd),
    Plugin(PluginCmd),
    App(AppCmd),
    Shutdown(oneshot::Sender<()>),
    Registered { bay: BayId, session: Arc<Session>, prompt: Option<String>, files: Vec<PathBuf>, mode: Mode, resumed: bool },
    StartFailed { bay: BayId, error: String },
}

pub enum McpCmd {
    Refresh { bay: Option<BayId>, cwd: Option<String> },
    Add { name: String, config: Value, update: bool },
    Remove { name: String },
    SetEnabled { name: String, enabled: bool },
    Tools { bay: BayId, server: String },
    Restart { bay: BayId, server: String },
    Stop { bay: BayId, server: String },
    Start { bay: BayId, server: String },
}

pub enum PluginCmd {
    Refresh,
    Install { source: String },
    Uninstall { name: String },
    SetEnabled { name: String, enabled: bool },
    Update { name: String },
    UpdateAll,
    MarketAdd { source: String },
    MarketRemove { name: String },
    Browse { market: String },
}

pub enum AppCmd {
    CallTool { bay: BayId, view: u64, req_id: Value, server: String, tool: String, args: Option<Value> },
    ReadResource { bay: BayId, view: u64, req_id: Value, server: String, uri: String },
}

#[derive(Clone, Debug)]
pub enum ClientState {
    Idle,
    Connecting,
    Ready,
    Failed(String),
}

/// What stands between the user and Copilot, for the setup card.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    /// "missing" (runtime not found or couldn't be unpacked), "signedOut", or "failed" (anything else).
    pub kind: &'static str,
    /// What Copilot said, for the details.
    pub detail: String,
}

impl Setup {
    /// Why the Copilot runtime couldn't start.
    pub fn from_error(e: &github_copilot_sdk::Error) -> Setup {
        let kind = if matches!(e.kind(), github_copilot_sdk::ErrorKind::BinaryNotFound { .. }) { "missing" } else { "failed" };
        Setup { kind, detail: e.to_string() }
    }
}

/// The GitHub account Copilot works as.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub login: String,
    /// The GitHub host ("https://github.com", or an enterprise one).
    pub host: String,
}

/// A custom agent a session can work as.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentChoice {
    /// What selects it.
    pub id: String,
    pub name: String,
    pub description: String,
    /// Where it comes from, in a word or two (`agent_from`).
    pub source: Option<String>,
}

/// A skill the user can ask for.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillChoice {
    pub name: String,
    pub description: String,
    /// What it takes, from its `argument-hint`.
    pub hint: Option<String>,
    /// Where it comes from, in a word or two (`skill_from`).
    pub source: Option<String>,
}

/// Where a custom agent comes from, as Customize shows it: its plugin's name (`plugin`), or the
/// kind of place it's defined in.
fn agent_from(source: Option<&AgentInfoSource>, plugin: Option<String>) -> Option<String> {
    let label = match source {
        Some(AgentInfoSource::Plugin) => return Some(plugin.unwrap_or_else(|| "plugin".into())),
        Some(AgentInfoSource::Project) => "repository",
        Some(AgentInfoSource::Inherited) => "parent folder",
        Some(AgentInfoSource::User) => "your config",
        Some(AgentInfoSource::Remote) => "remote",
        Some(AgentInfoSource::Builtin) => "built in",
        Some(AgentInfoSource::Unknown) | None => return plugin,
    };
    Some(label.into())
}

/// Where a skill comes from, as Customize shows it: its plugin's (or MCP server's) name, or the
/// kind of place it's defined in.
fn skill_from(source: &SkillSource, plugin: Option<String>, server: Option<&str>) -> Option<String> {
    let label = match source {
        SkillSource::Plugin => return Some(plugin.unwrap_or_else(|| "plugin".into())),
        SkillSource::Mcp => server.unwrap_or("MCP server"),
        SkillSource::Project => "repository",
        SkillSource::Inherited => "parent folder",
        SkillSource::PersonalCopilot | SkillSource::PersonalAgents | SkillSource::Custom => "your config",
        SkillSource::Builtin => "built in",
        SkillSource::Sdk => "Graysense",
        SkillSource::Unknown => return plugin,
    };
    Some(label.into())
}

/// The custom agents and skills a session offers, and the agent it works as. These are new in the
/// runtime: when it can't say, there are none.
async fn abilities(s: &Session, bay: BayId, ui: &UiTx) {
    let agents = match s.rpc().agent().list().await {
        Ok(list) => list.agents,
        Err(e) => {
            tracing::debug!("custom agents unavailable: {e}");
            Vec::new()
        }
    };
    let agents: Vec<_> = agents.into_iter().filter(|a| a.user_invocable != Some(false)).collect();
    // An agent names its plugin by an id: the session's plugins say what it's called.
    let plugins: HashMap<String, String> = if agents.iter().any(|a| a.plugin_id.is_some()) {
        s.rpc().plugins().list().await.map(|l| l.plugins.into_iter().filter_map(|p| Some((p.id?, p.name))).collect()).unwrap_or_default()
    } else {
        HashMap::new()
    };
    let agents = agents
        .into_iter()
        .map(|a| {
            let source = agent_from(a.source.as_ref(), a.plugin_id.as_ref().and_then(|id| plugins.get(id).cloned()));
            AgentChoice { name: if a.display_name.trim().is_empty() { a.name } else { a.display_name }, id: a.id, description: a.description, source }
        })
        .collect();
    let agent = s.rpc().agent().get_current().await.ok().and_then(|c| c.agent).map(|a| a.id);
    let skills = s.rpc().skills().list().await.map(|l| l.skills).unwrap_or_default();
    let skills = skills
        .into_iter()
        .filter(|k| k.enabled && k.user_invocable)
        .map(|k| {
            let source = skill_from(&k.source, k.plugin_name, k.mcp_origin.as_ref().map(|o| o.server_name.as_str()));
            SkillChoice { name: k.command_name.unwrap_or(k.name), description: k.description, hint: k.argument_hint, source }
        })
        .collect();
    ui.send(Evt::Abilities { bay, agents, agent, skills });
}

/// Say who Copilot is signed in as, or that no one is.
async fn check_account(client: &Client, ui: &UiTx) {
    match client.get_auth_status().await {
        Ok(s) if s.is_authenticated => ui.send(Evt::Account(Ok(Account { login: s.login.unwrap_or_default(), host: s.host.unwrap_or_else(|| "https://github.com".into()) }))),
        Ok(s) => ui.send(Evt::Account(Err(s.status_message.filter(|m| !m.trim().is_empty()).unwrap_or_else(|| "Not signed in.".into())))),
        Err(e) => tracing::warn!("couldn't ask Copilot who's signed in: {e}"),
    }
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    pub multiplier: Option<f64>,
    /// "powerful", "versatile" or "lightweight", for grouping in the picker.
    pub category: Option<String>,
    /// Reasoning effort levels the model offers (none when it has no setting).
    pub efforts: Vec<String>,
    pub default_effort: Option<String>,
    /// Context window sizes the model offers, standard first (none when it has one size).
    pub contexts: Vec<ContextSize>,
}

/// A context window size a model offers.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextSize {
    /// "default" or "long_context".
    pub tier: String,
    /// Prompt tokens it holds, when the runtime says.
    pub tokens: Option<i64>,
    /// Tokens cost more than in the standard window.
    pub pricier: bool,
}

/// The context sizes a listed model offers: the standard and long windows when it has a long one.
fn context_sizes(m: &github_copilot_sdk::rpc::Model) -> Vec<ContextSize> {
    let prices = m.billing.as_ref().and_then(|b| b.token_prices.as_ref());
    let long = prices.and_then(|p| p.long_context.as_ref());
    let listed = m.supported_context_tiers.as_ref().is_some_and(|t| t.iter().any(|t| t == "long_context"));
    if long.is_none() && !listed {
        return Vec::new();
    }
    let more = |a: Option<f64>, b: Option<f64>| matches!((a, b), (Some(long), Some(std)) if long > std);
    let pricier = long.is_some_and(|l| more(l.input_price, prices.and_then(|p| p.input_price)) || more(l.output_price, prices.and_then(|p| p.output_price)));
    vec![
        ContextSize { tier: "default".into(), tokens: prices.and_then(|p| p.max_prompt_tokens), pricier: false },
        ContextSize { tier: "long_context".into(), tokens: long.and_then(|l| l.max_prompt_tokens), pricier },
    ]
}

/// How much of the user's premium request allowance is left this period.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaInfo {
    /// Requests included this period (meaningless when unlimited).
    pub entitlement: i64,
    pub used: i64,
    /// 0 to 100.
    pub remaining_percent: f64,
    pub unlimited: bool,
    /// Requests made beyond the allowance this period.
    pub overage: f64,
    /// When the allowance resets (ISO 8601).
    pub reset_date: Option<String>,
}

/// The premium allowance from the runtime's quota snapshots (None when it has none).
pub fn premium_quota(snapshots: &HashMap<String, github_copilot_sdk::rpc::AccountQuotaSnapshot>) -> Option<QuotaInfo> {
    let q = snapshots.get("premium_interactions")?;
    Some(QuotaInfo {
        entitlement: q.entitlement_requests,
        used: q.used_requests,
        remaining_percent: q.remaining_percentage.clamp(0.0, 100.0),
        unlimited: q.is_unlimited_entitlement || q.entitlement_requests < 0,
        overage: q.overage,
        reset_date: q.reset_date.clone().filter(|d| !d.is_empty()),
    })
}

/// The SDK's name for a context tier Graysense offers.
fn sdk_tier(tier: &str) -> Option<ContextTier> {
    match tier {
        "default" => Some(ContextTier::Default),
        "long_context" => Some(ContextTier::LongContext),
        _ => None,
    }
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: String,
    pub summary: Option<String>,
    pub modified: String,
    pub client: Option<String>,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerInfo {
    pub name: String,
    pub enabled: bool,
    pub source: String,
    pub plugin: Option<String>,
    pub config: Option<Value>,
    pub status: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub name: String,
    pub description: Option<String>,
    pub has_ui: bool,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    pub name: String,
    pub marketplace: String,
    pub version: Option<String>,
    pub description: Option<String>,
    pub enabled: bool,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketInfo {
    pub name: String,
    pub source: String,
    pub is_default: bool,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketPlugin {
    pub name: String,
    pub description: Option<String>,
}

pub enum Evt {
    Client(ClientState),
    /// What has to be set up before Copilot can be used (None: nothing).
    Setup(Option<Setup>),
    /// Who Copilot is signed in as, or (Err) that no one is, and why.
    Account(Result<Account, String>),
    SessionReady { bay: BayId, session_id: String },
    SessionFailed { bay: BayId, error: String },
    SessionClosed { bay: BayId },
    /// The session now works in `dir` (after [`Cmd::SetCwd`]).
    CwdChanged { bay: BayId, dir: PathBuf },
    Event { bay: BayId, ev: Box<SessionEvent> },
    History { bay: BayId, events: Vec<SessionEvent> },
    /// Graysense fell behind a session's events and skipped `missed` of them.
    EventsLagged { bay: BayId, missed: u64 },
    /// A session's whole history, read again after events were missed.
    Resynced { bay: BayId, events: Vec<SessionEvent> },
    Notice { bay: BayId, error: bool, text: String },
    /// A message (`text`, as sent) didn't reach the agent.
    SendFailed { bay: BayId, text: String, error: String },
    /// The runtime took a message (`text`, as sent) as `message_id`.
    Sent { bay: BayId, text: String, message_id: String },
    /// Whether the runtime lets queued messages be taken back or sent at once.
    QueueEdits(bool),
    /// What the history has of a subagent.
    SubagentRead { bay: BayId, agent: String, result: Result<Vec<SessionEvent>, String> },
    /// The custom agents and skills a session offers, and the agent it works as.
    Abilities { bay: BayId, agents: Vec<AgentChoice>, agent: Option<String>, skills: Vec<SkillChoice> },
    /// Message `message_id` was taken back (`Ok(true)`), or the agent had read it already (`Ok(false)`).
    /// `interrupted`: it had started its turn, which the runtime stopped and took out of the history.
    Withdrawn { bay: BayId, message_id: String, edit: Option<super::QueuedMessage>, interrupted: bool, result: Result<bool, String> },
    /// Queued message `message_id` goes to the agent at its next step (`Ok(true)`), or no turn was
    /// running to take it (`Ok(false)`).
    SentNow { bay: BayId, message_id: String, result: Result<bool, String> },
    Toast { error: bool, text: String },
    Permission { bay: BayId, prompt: PermissionPrompt },
    Elicit { bay: BayId, prompt: Box<ElicitPrompt> },
    Ask { bay: BayId, prompt: AskPrompt },
    Plan { bay: BayId, prompt: PlanPrompt },
    Switch { bay: BayId, prompt: SwitchPrompt },
    CanvasOpen { bay: BayId, instance_id: String, canvas_id: String, input: Value },
    CanvasAction { bay: BayId, instance_id: String, action: String, input: Value, reply: oneshot::Sender<Result<Value, String>> },
    CanvasClosed { bay: BayId, instance_id: String },
    Models(Vec<ModelInfo>),
    /// The user's premium allowance (None: the runtime couldn't say).
    Quota(Option<QuotaInfo>),
    /// What a session has cost so far, in premium requests.
    SessionCost { bay: BayId, cost: f64 },
    Sessions(Vec<SessionInfo>),
    McpServers { servers: Result<Vec<McpServerInfo>, String>, live_bay: Option<BayId> },
    McpTools { server: String, tools: Result<Vec<McpToolInfo>, String> },
    Plugins(Result<Vec<PluginInfo>, String>),
    Markets(Result<Vec<MarketInfo>, String>),
    MarketPlugins { market: String, plugins: Result<Vec<MarketPlugin>, String> },
    AppReply { view: u64, req_id: Value, result: Result<Value, String> },
    /// `folder`: the project it's about, when the agent says it's another than its session's.
    /// The reply is what the agent is told.
    AddMission { bay: BayId, mission: crate::engine::organize::NewMission, reply: oneshot::Sender<String> },
    /// An agent reads the mission board, or changes it (which the user has approved).
    Board { bay: BayId, ask: crate::engine::board::BoardAsk, reply: oneshot::Sender<Result<Value, String>> },
    /// An agent reads (`changes: None`) or changes Graysense settings; the app replies.
    Config { changes: Option<serde_json::Map<String, Value>>, reply: oneshot::Sender<Result<Value, String>> },
    Notify { bay: BayId, title: String, message: String, level: String },
    /// An agent saved a memory through the runtime's `store_memory` tool.
    Remembered { bay: BayId, id: crate::memory::MemoryId, text: String },
    Recalled { bay: BayId, entries: Vec<crate::memory::Recall> },
    /// The curator finished reading a conversation excerpt (raw JSON text, or an error).
    Learned { bay: BayId, result: Result<String, String> },
    /// The model finished comparing memories for a sync (raw JSON text, or an error).
    Reconciled { job: u64, result: Result<String, String> },
    /// The model finished comparing memories for tidying (raw JSON text, or an error).
    Tidied { job: u64, result: Result<String, String> },
    /// The model has read the missions.
    Organized { job: u64, result: Result<crate::engine::organize::Answer, String> },
    /// What rewinding the conversation to `event_id` would do to files.
    RewindPreview { bay: BayId, request_id: String, result: Result<super::RewindPreview, String> },
    /// The runtime rewound the conversation to `event_id` (or didn't: see the report).
    Rewound { bay: BayId, event_id: String, result: Result<super::RewindReport, String> },
    /// A session was copied into a new one (its id), or couldn't be.
    Forked { job: ForkJob, result: Result<String, String> },
    /// MCP servers were added, removed or switched on or off: the core refreshes their status.
    McpChanged,
}

pub struct Backend {
    tx: mpsc::UnboundedSender<Cmd>,
}

impl Backend {
    pub fn spawn(rt: &tokio::runtime::Runtime, ui: UiTx) -> Backend {
        let (tx, rx) = mpsc::unbounded_channel();
        rt.spawn(run(rx, tx.clone(), ui));
        Backend { tx }
    }

    pub fn send(&self, cmd: Cmd) {
        let _ = self.tx.send(cmd);
    }

    /// Gracefully stop the runtime (bounded wait).
    pub fn shutdown(&self, rt: &tokio::runtime::Runtime) {
        let (tx, rx) = oneshot::channel();
        if self.tx.send(Cmd::Shutdown(tx)).is_ok() {
            let _ = rt.block_on(async { tokio::time::timeout(std::time::Duration::from_secs(3), rx).await });
        }
    }
}

// ------------------------------------------------------------------ actor

async fn connect(ui: &UiTx) -> Option<Client> {
    ui.send(Evt::Client(ClientState::Connecting));
    let info = ClientInfo::new().with_application_name("graysense").with_application_version(env!("CARGO_PKG_VERSION"));
    // MCP Apps (SEP-1865) is gated in the runtime; Graysense ships a renderer, so turn it on.
    let options = ClientOptions::default().with_client_info(info).with_env([("COPILOT_MCP_APPS", "true")]);
    match Client::start(options).await {
        Ok(client) => {
            tracing::info!("copilot runtime connected");
            ui.send(Evt::Setup(None));
            ui.send(Evt::Client(ClientState::Ready));
            check_account(&client, ui).await;
            Some(client)
        }
        Err(err) => {
            tracing::error!("copilot runtime failed to start: {err}");
            ui.send(Evt::Setup(Some(Setup::from_error(&err))));
            ui.send(Evt::Client(ClientState::Failed(err.to_string())));
            None
        }
    }
}

fn needs_client(cmd: &Cmd) -> bool {
    !matches!(cmd, Cmd::Shutdown(_) | Cmd::Registered { .. } | Cmd::StartFailed { .. } | Cmd::Reconnect)
}

fn bay_of(cmd: &Cmd) -> Option<BayId> {
    match cmd {
        Cmd::Send { bay, .. } | Cmd::Withdraw { bay, .. } | Cmd::SendNow { bay, .. } | Cmd::SelectAgent { bay, .. } | Cmd::CarryOn { bay } | Cmd::Abort { bay } | Cmd::SetModel { bay, .. } | Cmd::SetMode { bay, .. } | Cmd::SetCwd { bay, .. } | Cmd::Close { bay } | Cmd::NameSession { bay, .. } => Some(*bay),
        Cmd::RewindPreview { bay, .. } | Cmd::Rewind { bay, .. } | Cmd::SessionCost { bay } | Cmd::Resync { bay } | Cmd::ReadSubagent { bay, .. } | Cmd::StopSubagent { bay, .. } => Some(*bay),
        Cmd::App(AppCmd::CallTool { bay, .. }) | Cmd::App(AppCmd::ReadResource { bay, .. }) => Some(*bay),
        Cmd::Mcp(McpCmd::Tools { bay, .. }) | Cmd::Mcp(McpCmd::Restart { bay, .. }) | Cmd::Mcp(McpCmd::Stop { bay, .. }) | Cmd::Mcp(McpCmd::Start { bay, .. }) => Some(*bay),
        _ => None,
    }
}

async fn run(mut rx: mpsc::UnboundedReceiver<Cmd>, self_tx: mpsc::UnboundedSender<Cmd>, ui: UiTx) {
    let mut client: Option<Client> = None;
    let mut sessions: HashMap<BayId, Arc<Session>> = HashMap::new();
    // Each agent's memory handle, so its project can follow the session to another folder.
    let mut memories: HashMap<BayId, AgentMemory> = HashMap::new();
    let mut starting: HashSet<BayId> = HashSet::new();
    let mut parked: HashMap<BayId, Vec<Cmd>> = HashMap::new();
    let mut backlog: VecDeque<Cmd> = VecDeque::new();
    // Each agent's latest send: the next waits for it, so messages sent together arrive in order.
    let mut sends: HashMap<BayId, tokio::task::JoinHandle<()>> = HashMap::new();
    let mut queue_probed = false;

    loop {
        let cmd = match backlog.pop_front() {
            Some(c) => c,
            None => match rx.recv().await {
                Some(c) => c,
                None => break,
            },
        };

        if client.is_none() && needs_client(&cmd) {
            client = connect(&ui).await;
            if client.is_none() {
                if let Cmd::Create { bay, .. } = cmd {
                    ui.send(Evt::SessionFailed { bay, error: "Copilot runtime unavailable".into() });
                }
                continue;
            }
        }

        // Session-scoped commands wait for their session to finish starting.
        if let Some(bay) = bay_of(&cmd)
            && !sessions.contains_key(&bay) {
                const OFFLINE: &str = "This agent session is not connected.";
                if starting.contains(&bay) {
                    parked.entry(bay).or_default().push(cmd);
                } else if let Cmd::RewindPreview { request_id, .. } = cmd {
                    ui.send(Evt::RewindPreview { bay, request_id, result: Err(OFFLINE.into()) });
                } else if let Cmd::Rewind { event_id, .. } = cmd {
                    ui.send(Evt::Rewound { bay, event_id, result: Err(OFFLINE.into()) });
                } else if let Cmd::ReadSubagent { agent, .. } = cmd {
                    ui.send(Evt::SubagentRead { bay, agent, result: Err(OFFLINE.into()) });
                } else if !matches!(cmd, Cmd::Close { .. } | Cmd::SessionCost { .. } | Cmd::Resync { .. }) {
                    ui.send(Evt::Notice { bay, error: true, text: OFFLINE.into() });
                }
                continue;
            }

        match cmd {
            Cmd::Connect => {}
            Cmd::Reconnect => {
                if sessions.is_empty() && starting.is_empty() {
                    if let Some(c) = client.take() {
                        let _ = c.stop().await;
                    }
                    client = connect(&ui).await;
                } else if let Some(c) = client.clone() {
                    let ui = ui.clone();
                    tokio::spawn(async move { check_account(&c, &ui).await });
                }
            }
            Cmd::CheckAccount => {
                if let Some(c) = client.clone() {
                    let ui = ui.clone();
                    tokio::spawn(async move { check_account(&c, &ui).await });
                }
            }
            Cmd::Shutdown(done) => {
                for (_, s) in sessions.drain() {
                    let _ = s.disconnect().await;
                }
                if let Some(c) = client.take() {
                    let _ = c.stop().await;
                }
                let _ = done.send(());
                break;
            }
            Cmd::Create { bay, spec } => {
                let Some(c) = client.clone() else { continue };
                starting.insert(bay);
                match &spec.memory {
                    Some(m) => memories.insert(bay, m.clone()),
                    None => memories.remove(&bay),
                };
                let ui = ui.clone();
                let self_tx = self_tx.clone();
                tokio::spawn(async move {
                    let prompt = spec.prompt.clone();
                    let files = spec.files.clone();
                    let mode = spec.mode;
                    let resumed = spec.resume.is_some();
                    match start_session(&c, bay, spec, ui.clone(), self_tx.clone()).await {
                        Ok(session) => {
                            let _ = self_tx.send(Cmd::Registered { bay, session: Arc::new(session), prompt, files, mode, resumed });
                        }
                        Err(error) => {
                            let _ = self_tx.send(Cmd::StartFailed { bay, error });
                        }
                    }
                });
            }
            Cmd::StartFailed { bay, error } => {
                starting.remove(&bay);
                parked.remove(&bay);
                memories.remove(&bay);
                ui.send(Evt::SessionFailed { bay, error });
            }
            Cmd::Registered { bay, session, prompt, files, mode, resumed } => {
                starting.remove(&bay);
                ui.send(Evt::SessionReady { bay, session_id: session.id().to_string() });
                {
                    let s = session.clone();
                    let ui = ui.clone();
                    tokio::spawn(async move { abilities(&s, bay, &ui).await });
                }
                // Taking queued messages back is new in the runtime: see once whether this one can.
                if !queue_probed {
                    queue_probed = true;
                    let s = session.clone();
                    let ui = ui.clone();
                    tokio::spawn(async move {
                        let can = s.rpc().queue().pending_items().await;
                        if let Err(e) = &can {
                            tracing::info!("queued messages can't be edited with this Copilot CLI: {e}");
                        }
                        ui.send(Evt::QueueEdits(can.is_ok()));
                    });
                }
                if resumed {
                    let s = session.clone();
                    let ui = ui.clone();
                    tokio::spawn(async move {
                        // Even without the history, the bay stops "resuming" (and carries on).
                        let events = match s.get_events().await {
                            Ok(events) => events,
                            Err(e) => {
                                ui.send(Evt::Notice { bay, error: true, text: format!("Couldn't load the earlier conversation: {e}") });
                                Vec::new()
                            }
                        };
                        ui.send(Evt::History { bay, events });
                    });
                }
                if mode != Mode::Interactive && !resumed {
                    let s = session.clone();
                    tokio::spawn(async move {
                        let _ = s.rpc().mode().set(ModeSetRequest { mode: to_session_mode(mode), ..Default::default() }).await;
                    });
                }
                if let Some(p) = prompt {
                    backlog.push_back(Cmd::Send { bay, text: p, files, steer: false });
                }
                sessions.insert(bay, session);
                if let Some(cmds) = parked.remove(&bay) {
                    backlog.extend(cmds);
                }
            }
            Cmd::Send { bay, text, files, steer } => {
                let s = sessions[&bay].clone();
                let ui = ui.clone();
                let before = sends.remove(&bay);
                let send = tokio::spawn(async move {
                    if let Some(before) = before {
                        let _ = before.await;
                    }
                    let mut opts = github_copilot_sdk::MessageOptions::new(text.clone());
                    if steer {
                        // An idle session runs it as usual.
                        opts = opts.with_mode(github_copilot_sdk::DeliveryMode::Immediate);
                    }
                    if !files.is_empty() {
                        let attachments = files
                            .into_iter()
                            .map(|path| {
                                // A file can come with some of its lines (`app.ts:12-30`).
                                let (path, lines) = crate::util::split_lines(&path);
                                let display_name = path.file_name().map(|n| n.to_string_lossy().into_owned());
                                if path.is_dir() {
                                    github_copilot_sdk::Attachment::Directory { path, display_name }
                                } else {
                                    let line_range = lines.map(|(start, end)| github_copilot_sdk::AttachmentLineRange { start, end });
                                    github_copilot_sdk::Attachment::File { path, display_name, line_range }
                                }
                            })
                            .collect();
                        opts = opts.with_attachments(attachments);
                    }
                    match s.send(opts).await {
                        Ok(message_id) => ui.send(Evt::Sent { bay, text, message_id }),
                        Err(e) => ui.send(Evt::SendFailed { bay, text, error: e.to_string() }),
                    }
                });
                sends.insert(bay, send);
            }
            Cmd::Withdraw { bay, message_id, prompt, edit } => {
                let s = sessions[&bay].clone();
                let ui = ui.clone();
                tokio::spawn(async move {
                    let req = QueueWithdrawMessageRequest { message_id: message_id.clone(), expected_prompt: prompt };
                    let (interrupted, result) = match s.rpc().queue().withdraw_message(req).await {
                        Ok(r) => (r.interrupted, Ok(r.removed)),
                        Err(e) => (false, Err(e.to_string())),
                    };
                    ui.send(Evt::Withdrawn { bay, message_id, edit, interrupted, result });
                });
            }
            Cmd::SelectAgent { bay, agent } => {
                let s = sessions[&bay].clone();
                let ui = ui.clone();
                tokio::spawn(async move {
                    let done = match &agent {
                        Some(name) => s.rpc().agent().select(AgentSelectRequest { name: name.clone() }).await.map(|_| ()),
                        None => s.rpc().agent().deselect().await,
                    };
                    if let Err(e) = done {
                        ui.send(Evt::Notice { bay, error: true, text: format!("Couldn't switch agents: {e}") });
                    }
                    abilities(&s, bay, &ui).await;
                });
            }
            Cmd::SendNow { bay, message_id } => {
                let s = sessions[&bay].clone();
                let ui = ui.clone();
                tokio::spawn(async move {
                    let result = async {
                        // The queue names its items apart from the messages in them.
                        let items = s.rpc().queue().pending_items().await.map_err(|e| e.to_string())?.items;
                        let Some(item) = items.into_iter().find(|i| i.message_id.as_deref() == Some(message_id.as_str())) else {
                            return Ok(false);
                        };
                        s.rpc().queue().send_now(QueueSendNowRequest { id: item.id }).await.map(|r| r.steered).map_err(|e| e.to_string())
                    }
                    .await;
                    ui.send(Evt::SentNow { bay, message_id, result });
                });
            }
            Cmd::CarryOn { bay } => {
                let s = sessions[&bay].clone();
                let ui = ui.clone();
                let before = sends.remove(&bay);
                let send = tokio::spawn(async move {
                    if let Some(before) = before {
                        let _ = before.await;
                    }
                    // The app's message, not the user's (the transcript shows it as a notice).
                    let opts = github_copilot_sdk::MessageOptions::new(super::CARRY_ON_PROMPT).with_source(github_copilot_sdk::MessageSource::System);
                    if let Err(e) = s.send(opts).await {
                        ui.send(Evt::SendFailed { bay, text: super::CARRY_ON_PROMPT.to_owned(), error: e.to_string() });
                    }
                });
                sends.insert(bay, send);
            }
            Cmd::Abort { bay } => {
                let s = sessions[&bay].clone();
                tokio::spawn(async move {
                    let _ = s.abort().await;
                });
            }
            Cmd::ReadSubagent { bay, agent } => {
                let s = sessions[&bay].clone();
                let ui = ui.clone();
                tokio::spawn(async move {
                    let result = subagent_events(&s, &agent).await;
                    ui.send(Evt::SubagentRead { bay, agent, result });
                });
            }
            Cmd::StopSubagent { bay, agent } => {
                let s = sessions[&bay].clone();
                let ui = ui.clone();
                tokio::spawn(async move {
                    if let Err(e) = s.rpc().tasks().cancel(TasksCancelRequest { id: agent }).await {
                        ui.send(Evt::Toast { error: true, text: format!("Couldn't stop the subagent: {e}") });
                    }
                });
            }
            Cmd::SetModel { bay, model, effort, tier } => {
                let s = sessions[&bay].clone();
                let c = client.clone().unwrap();
                let ui = ui.clone();
                // Messages sent after it go to the new model.
                let before = sends.remove(&bay);
                let switch = tokio::spawn(async move {
                    if let Some(before) = before {
                        let _ = before.await;
                    }
                    let reasoning_effort = if let Change::Set(e) = &effort { Some(e.clone()) } else { None };
                    let context_tier = if let Change::Set(t) = &tier { sdk_tier(t) } else { None };
                    let req = ModelSwitchToRequest { model_id: model.clone(), reasoning_effort, context_tier, ..Default::default() };
                    let r = if effort == Change::Clear || tier == Change::Clear {
                        // The typed request leaves out empty fields ("keep it"); clearing needs an explicit null.
                        let mut params = serde_json::to_value(&req).unwrap_or_else(|_| json!({}));
                        params["sessionId"] = json!(s.id().to_string());
                        if effort == Change::Clear {
                            params["reasoningEffort"] = Value::Null;
                        }
                        if tier == Change::Clear {
                            params["contextTier"] = Value::Null;
                        }
                        c.call("session.model.switchTo", Some(params)).await.map(|_| ())
                    } else {
                        s.rpc().model().switch_to(req).await.map(|_| ())
                    };
                    if let Err(e) = r {
                        ui.send(Evt::Notice { bay, error: true, text: format!("Couldn't switch to {model}: {e}") });
                    }
                });
                sends.insert(bay, switch);
            }
            Cmd::SetMode { bay, mode } => {
                let s = sessions[&bay].clone();
                let ui = ui.clone();
                tokio::spawn(async move {
                    if let Err(e) = s.rpc().mode().set(ModeSetRequest { mode: to_session_mode(mode), ..Default::default() }).await {
                        ui.send(Evt::Notice { bay, error: true, text: format!("Couldn't change mode: {e}") });
                    }
                });
            }
            Cmd::SetCwd { bay, dir, project } => {
                let s = sessions[&bay].clone();
                let memory = memories.get(&bay).cloned();
                let ui = ui.clone();
                tokio::spawn(async move {
                    let req = MetadataSetWorkingDirectoryRequest { working_directory: dir.display().to_string() };
                    match s.rpc().metadata().set_working_directory(req).await {
                        Ok(r) => {
                            if let Some(m) = memory {
                                *m.project.write() = project;
                            }
                            let dir = if r.working_directory.is_empty() { dir } else { PathBuf::from(r.working_directory) };
                            ui.send(Evt::CwdChanged { bay, dir });
                        }
                        Err(e) => ui.send(Evt::Notice { bay, error: true, text: format!("Couldn't move to {}: {e}", dir.display()) }),
                    }
                });
            }
            Cmd::Close { bay } => {
                memories.remove(&bay);
                sends.remove(&bay);
                if let Some(s) = sessions.remove(&bay) {
                    tokio::spawn(async move {
                        let _ = s.disconnect().await;
                    });
                }
            }
            Cmd::NameSession { bay, name, user } => {
                let s = sessions[&bay].clone();
                tokio::spawn(async move {
                    let r = if user {
                        s.rpc().name().set(github_copilot_sdk::rpc::NameSetRequest { name }).await
                    } else {
                        s.rpc().name().set_auto(github_copilot_sdk::rpc::NameSetAutoRequest { summary: name }).await.map(|_| ())
                    };
                    if let Err(e) = r {
                        tracing::debug!("session name not stored by the runtime: {e}");
                    }
                });
            }
            Cmd::DeleteSession { id } => {
                let c = client.clone().unwrap();
                let ui = ui.clone();
                let self_tx = self_tx.clone();
                tokio::spawn(async move {
                    if let Err(e) = c.delete_session(&SessionId::from(id)).await {
                        ui.send(Evt::Toast { error: true, text: format!("Couldn't delete the session: {e}") });
                    }
                    let _ = self_tx.send(Cmd::ListSessions);
                });
            }
            Cmd::Quota => {
                let c = client.clone().unwrap();
                let ui = ui.clone();
                tokio::spawn(async move {
                    match c.rpc().account().get_quota().await {
                        Ok(r) => ui.send(Evt::Quota(premium_quota(&r.quota_snapshots))),
                        Err(e) => {
                            tracing::warn!("account.getQuota failed: {e}");
                            ui.send(Evt::Quota(None));
                        }
                    }
                });
            }
            Cmd::SessionCost { bay } => {
                let Some(s) = sessions.get(&bay).cloned() else { continue };
                let ui = ui.clone();
                tokio::spawn(async move {
                    match s.rpc().usage().get_metrics().await {
                        Ok(m) => ui.send(Evt::SessionCost { bay, cost: m.total_premium_request_cost }),
                        Err(e) => tracing::debug!("session.usage.getMetrics failed: {e}"),
                    }
                });
            }
            Cmd::Resync { bay } => {
                let Some(s) = sessions.get(&bay).cloned() else { continue };
                let ui = ui.clone();
                tokio::spawn(async move {
                    match s.get_events().await {
                        Ok(events) => ui.send(Evt::Resynced { bay, events }),
                        Err(e) => tracing::warn!("couldn't read the conversation again: {e}"),
                    }
                });
            }
            Cmd::ListModels => {
                let c = client.clone().unwrap();
                let ui = ui.clone();
                tokio::spawn(async move {
                    match c.rpc().models().list().await {
                        Ok(list) => {
                            use github_copilot_sdk::rpc::{ModelPickerCategory, ModelPolicyState};
                            let models = list
                                .models
                                .into_iter()
                                // Models the user's plan or organization turned off can't be picked.
                                .filter(|m| !m.policy.as_ref().is_some_and(|p| matches!(p.state, ModelPolicyState::Disabled)))
                                .map(|m| ModelInfo {
                                    multiplier: m.billing.as_ref().and_then(|b| b.multiplier),
                                    category: match m.model_picker_category {
                                        Some(ModelPickerCategory::Powerful) => Some("powerful".into()),
                                        Some(ModelPickerCategory::Versatile) => Some("versatile".into()),
                                        Some(ModelPickerCategory::Lightweight) => Some("lightweight".into()),
                                        _ => None,
                                    },
                                    contexts: context_sizes(&m),
                                    efforts: m.supported_reasoning_efforts.unwrap_or_default(),
                                    default_effort: m.default_reasoning_effort,
                                    id: m.id,
                                    name: m.name,
                                })
                                .collect();
                            ui.send(Evt::Models(models));
                        }
                        Err(e) => tracing::warn!("models.list failed: {e}"),
                    }
                });
            }
            Cmd::ListSessions => {
                let c = client.clone().unwrap();
                let ui = ui.clone();
                tokio::spawn(async move {
                    match c.list_sessions(None).await {
                        Ok(list) => {
                            let mut out: Vec<SessionInfo> = list
                                .into_iter()
                                .filter(|m| m.client_name.as_deref() != Some(CURATOR_CLIENT))
                                .map(|m| SessionInfo { id: m.session_id.to_string(), summary: m.summary, modified: m.modified_time, client: m.last_client_name.or(m.client_name) })
                                .collect();
                            out.sort_by(|a, b| b.modified.cmp(&a.modified));
                            ui.send(Evt::Sessions(out));
                        }
                        Err(e) => ui.send(Evt::Toast { error: true, text: format!("Couldn't list sessions: {e}") }),
                    }
                });
            }
            Cmd::Learn { bay, model, message } => {
                let c = client.clone().unwrap();
                let ui = ui.clone();
                tokio::spawn(async move {
                    let result = curate(&c, model, message).await;
                    if let Err(e) = &result {
                        tracing::warn!("memory curator failed: {e}");
                    }
                    ui.send(Evt::Learned { bay, result });
                });
            }
            Cmd::Reconcile { job, model, message } => {
                let c = client.clone().unwrap();
                let ui = ui.clone();
                tokio::spawn(async move {
                    let result = one_shot(&c, model, crate::sync::reconcile::RECONCILE_PROMPT, crate::sync::reconcile::schema(), message).await;
                    if let Err(e) = &result {
                        tracing::warn!("sync reconcile failed: {e}");
                    }
                    ui.send(Evt::Reconciled { job, result });
                });
            }
            Cmd::Tidy { job, model, message } => {
                let c = client.clone().unwrap();
                let ui = ui.clone();
                tokio::spawn(async move {
                    let result = one_shot(&c, model, crate::sync::reconcile::TIDY_PROMPT, crate::sync::reconcile::schema(), message).await;
                    if let Err(e) = &result {
                        tracing::warn!("memory tidy failed: {e}");
                    }
                    ui.send(Evt::Tidied { job, result });
                });
            }
            Cmd::Organize { job, model, ask } => {
                let c = client.clone().unwrap();
                let ui = ui.clone();
                tokio::spawn(async move {
                    let result = organize(&c, model, ask).await;
                    ui.send(Evt::Organized { job, result });
                });
            }
            Cmd::RewindPreview { bay, event_id, request_id } => {
                let s = sessions[&bay].clone();
                let ui = ui.clone();
                tokio::spawn(async move {
                    let req = HistoryPreviewRewindRequest { event_id };
                    let result = s.rpc().history().preview_rewind(req).await.map(rewind_preview).map_err(|e| e.to_string());
                    ui.send(Evt::RewindPreview { bay, request_id, result });
                });
            }
            Cmd::Rewind { bay, event_id, restore_files } => {
                let s = sessions[&bay].clone();
                let ui = ui.clone();
                // Messages sent after it go to the rewound conversation.
                let before = sends.remove(&bay);
                let rewind = tokio::spawn(async move {
                    if let Some(before) = before {
                        let _ = before.await;
                    }
                    let mode = if restore_files { HistoryRewindMode::ConversationAndFiles } else { HistoryRewindMode::Conversation };
                    let req = HistoryRewindRequest { event_id: event_id.clone(), mode };
                    let result = s.rpc().history().rewind(req).await.map(rewind_report).map_err(|e| e.to_string());
                    ui.send(Evt::Rewound { bay, event_id, result });
                });
                sends.insert(bay, rewind);
            }
            Cmd::Fork { job } => {
                let c = client.clone().unwrap();
                let ui = ui.clone();
                tokio::spawn(async move {
                    let req = SessionsForkRequest { session_id: SessionId::from(job.session_id.clone()), to_event_id: job.before_event.clone(), name: Some(job.name.clone()) };
                    let result = c.rpc().sessions().fork(req).await.map(|r| r.session_id.to_string()).map_err(|e| e.to_string());
                    ui.send(Evt::Forked { job, result });
                });
            }
            Cmd::Mcp(m) => mcp(client.clone().unwrap(), &sessions, m, ui.clone(), self_tx.clone()),
            Cmd::Plugin(p) => plugins(client.clone().unwrap(), p, ui.clone(), self_tx.clone()),
            Cmd::App(a) => apps(&sessions, a, ui.clone()),
        }
    }
}

fn to_session_mode(mode: Mode) -> SessionMode {
    match mode {
        Mode::Interactive => SessionMode::Interactive,
        Mode::Plan => SessionMode::Plan,
        Mode::Autopilot => SessionMode::Autopilot,
    }
}

fn rewind_unavailable(reason: &HistoryRewindUnavailableReason) -> &'static str {
    match reason {
        HistoryRewindUnavailableReason::FileChangeTrackingDisabled => "This session didn't track the agent's file changes.",
        HistoryRewindUnavailableReason::SessionBusy => "The agent is still working.",
        HistoryRewindUnavailableReason::UnsupportedRemoteSession => "Files can't be put back in a remote session.",
        HistoryRewindUnavailableReason::Unknown => "Copilot can't put files back here.",
    }
}

fn rewind_preview(r: HistoryPreviewRewindResult) -> super::RewindPreview {
    super::RewindPreview {
        files: r
            .files
            .into_iter()
            .map(|f| super::RewindFile {
                path: f.path,
                change: match f.change_type {
                    HistoryRewindChangeType::Created => "created",
                    HistoryRewindChangeType::Deleted => "deleted",
                    HistoryRewindChangeType::Modified => "modified",
                    HistoryRewindChangeType::Unknown => "changed",
                },
                added: f.lines_added,
                removed: f.lines_removed,
            })
            .collect(),
        can_restore: r.available,
        reason: if r.available { None } else { Some(r.reason.as_ref().map_or("Copilot can't put files back here.", rewind_unavailable).to_owned()) },
    }
}

fn rewind_report(r: HistoryRewindResult) -> super::RewindReport {
    let detail = |text: &str| match &r.error {
        Some(e) if !e.trim().is_empty() => format!("{text} ({})", e.trim()),
        _ => text.to_owned(),
    };
    let (rewound, problem) = match r.outcome {
        HistoryRewindOutcome::Success => (true, None),
        // Housekeeping after the rewind failed; the conversation and files are as asked.
        HistoryRewindOutcome::CheckpointCleanupFailed | HistoryRewindOutcome::SnapshotPruneFailed => {
            tracing::warn!("rewind housekeeping failed: {:?} {:?}", r.outcome, r.error);
            (true, None)
        }
        HistoryRewindOutcome::SessionBusy => (false, Some(detail("The agent is still working. Try again once it stops."))),
        HistoryRewindOutcome::FileChangeTrackingDisabled => (false, Some(detail("This session didn't track the agent's file changes, so they can't be put back."))),
        HistoryRewindOutcome::UnsupportedRemoteSession => (false, Some(detail("A remote session can't be rewound."))),
        HistoryRewindOutcome::FilesRolledBack => (false, Some(detail("Copilot couldn't put the files back, so it left everything as it was."))),
        HistoryRewindOutcome::RollbackIncomplete => (false, Some(detail("Copilot couldn't put the files back, and some may be left half-restored."))),
        HistoryRewindOutcome::TruncationFailed => (false, Some(detail("Copilot couldn't rewind the conversation."))),
        HistoryRewindOutcome::Unknown => (false, Some(detail("Copilot couldn't rewind the conversation."))),
    };
    super::RewindReport {
        rewound,
        restored: r.restored_files,
        skipped: r
            .skipped_files
            .into_iter()
            .map(|f| {
                let why = match f.reason {
                    HistoryFileRestoreSkipReason::UserModified => "changed since",
                    HistoryFileRestoreSkipReason::SkippedCapture => "not captured",
                    HistoryFileRestoreSkipReason::Unknown => "skipped",
                };
                (f.path, why)
            })
            .collect(),
        problem,
    }
}

const CANVAS_PROVIDER_ID: &str = "graysense.canvases";

fn canvas_identity() -> github_copilot_sdk::CanvasProviderIdentity {
    let mut id = github_copilot_sdk::CanvasProviderIdentity::new(CANVAS_PROVIDER_ID);
    id.name = Some("Graysense".into());
    id
}

/// The events a subagent's conversation is built from.
const SUBAGENT_EVENTS: [&str; 8] = [
    "user.message",
    "assistant.message",
    "assistant.turn_end",
    "tool.execution_start",
    "tool.execution_complete",
    "session.compaction_complete",
    "session.warning",
    "session.error",
];

/// What a session's history has of one subagent (`agent`: its id, or the call that started it in
/// older sessions), oldest first.
async fn subagent_events(s: &Session, agent: &str) -> Result<Vec<SessionEvent>, String> {
    let mut events = Vec::new();
    let mut cursor = None;
    loop {
        let page = EventLogReadRequest { agent_ids: Some(vec![agent.to_owned()]), include_ephemeral: Some(false), max: Some(1000), types: Some(json!(SUBAGENT_EVENTS)), cursor: cursor.clone(), ..Default::default() };
        match s.rpc().event_log().read(page).await {
            Ok(page) => {
                events.extend(page.events);
                // An empty page isn't always the last, but one that leads nowhere is.
                if !page.has_more || cursor.as_ref() == Some(&page.cursor) {
                    break;
                }
                cursor = Some(page.cursor);
            }
            // A runtime that can't read just these: take them from the whole history.
            Err(e) if events.is_empty() => {
                tracing::info!("session.eventLog.read failed, reading the whole history: {e}");
                events = s.get_events().await.map_err(|e| e.to_string())?;
                break;
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    let its = |ev: &SessionEvent| ev.agent_id.as_deref().or_else(|| ev.data.get("parentToolCallId")?.as_str()) == Some(agent);
    events.retain(its);
    Ok(events)
}

/// How many of a session's events wait for Graysense to read them (the SDK's default is 512): a
/// burst of streamed output while the core is busy must never skip any.
const EVENT_BUFFER: usize = 4096;

async fn start_session(client: &Client, bay: BayId, spec: AgentSpec, ui: UiTx, self_tx: mpsc::UnboundedSender<Cmd>) -> Result<Session, String> {
    let bridge = Arc::new(Bridge {
        bay,
        ui: ui.clone(),
        auto: spec.auto_approve.clone(),
        canvases: Default::default(),
        granted: spec.granted.clone(),
        memory: spec.memory.clone(),
    });
    // Graysense memory backs the runtime's own `store_memory` tool. The runtime stops retrieving
    // on its own while a host store is set; relevant notes ride along with each user prompt via a
    // hook instead (user-message authority, never the system prompt).
    let memory_config = if spec.memory.is_some() { github_copilot_sdk::MemoryConfiguration::enabled() } else { github_copilot_sdk::MemoryConfiguration::disabled() };
    let memory_store: Option<Arc<dyn github_copilot_sdk::MemoryStore>> =
        spec.memory.clone().map(|m| Arc::new(LocalMemory { bay, ui: ui.clone(), memory: m }) as Arc<dyn github_copilot_sdk::MemoryStore>);
    let hooks: Option<Arc<dyn github_copilot_sdk::hooks::SessionHooks>> = spec
        .memory
        .clone()
        .map(|m| Arc::new(MemoryHooks { bay, ui: ui.clone(), memory: m }) as Arc<dyn github_copilot_sdk::hooks::SessionHooks>);
    let tools = graysense_tools(bay, ui.clone(), spec.memory.clone(), client.clone(), self_tx);
    let prepared = if let Some(id) = spec.resume.clone() {
        let mut config = ResumeSessionConfig::new(SessionId::from(id))
            .with_client_name("graysense")
            .with_streaming(true)
            .with_event_buffer_capacity(EVENT_BUFFER)
            .with_permission_handler(bridge.clone())
            .with_elicitation_handler(bridge.clone())
            .with_ask_user_variant(AskUserVariant::Elicitation)
            .with_user_input_handler(bridge.clone())
            .with_exit_plan_mode_handler(bridge.clone())
            .with_auto_mode_switch_handler(bridge.clone())
            .with_canvas_handler(bridge.clone())
            .with_canvas_provider(canvas_identity())
            .with_request_canvas_renderer(true)
            .with_enable_mcp_apps(true)
            .with_interactive_user(true)
            .with_include_sub_agent_streaming_events(true)
            .with_enable_file_change_tracking(spec.track_files)
            .with_memory(memory_config);
        if let Some(store) = memory_store {
            config = config.with_memory_store(store);
        }
        if let Some(hooks) = hooks {
            config = config.with_hooks(hooks);
        }
        if let Some(text) = spec.instructions.clone() {
            config = config.with_system_message(github_copilot_sdk::SystemMessageConfig::new().with_mode("append").with_content(text));
        }
        config.tools = Some(tools);
        config.canvases = Some(crate::canvas::declarations());
        client.prepare_resume_session(config).map_err(|e| e.to_string())?
    } else {
        let mut config = SessionConfig::default()
            .with_client_name("graysense")
            .with_working_directory(spec.cwd.clone())
            .with_trust_working_directory(WorkingDirectoryTrust::Session)
            .with_enable_config_discovery(true)
            .with_streaming(true)
            .with_event_buffer_capacity(EVENT_BUFFER)
            .with_permission_handler(bridge.clone())
            .with_elicitation_handler(bridge.clone())
            .with_ask_user_variant(AskUserVariant::Elicitation)
            .with_user_input_handler(bridge.clone())
            .with_exit_plan_mode_handler(bridge.clone())
            .with_auto_mode_switch_handler(bridge.clone())
            .with_canvases(crate::canvas::declarations())
            .with_canvas_handler(bridge.clone())
            .with_canvas_provider(canvas_identity())
            .with_request_canvas_renderer(true)
            .with_enable_mcp_apps(true)
            .with_tools(tools)
            .with_interactive_user(true)
            .with_include_sub_agent_streaming_events(true)
            .with_enable_file_change_tracking(spec.track_files)
            .with_memory(memory_config);
        if let Some(store) = memory_store {
            config = config.with_memory_store(store);
        }
        if let Some(hooks) = hooks {
            config = config.with_hooks(hooks);
        }
        if let Some(model) = spec.model.clone() {
            config = config.with_model(model);
        }
        if let Some(effort) = spec.effort.clone() {
            config = config.with_reasoning_effort(effort);
        }
        if let Some(tier) = spec.context_tier.clone() {
            config = config.with_context_tier(tier);
        }
        if let Some(text) = spec.instructions.clone() {
            config = config.with_system_message(github_copilot_sdk::SystemMessageConfig::new().with_mode("append").with_content(text));
        }
        client.prepare_session(config).map_err(|e| e.to_string())?
    };

    let mut sub = prepared.subscribe();
    let pump = ui.clone();
    // A session that never started must not report "closed": the bay may already be running a
    // replacement (e.g. a fresh session after a failed resume).
    let live = Arc::new(AtomicBool::new(false));
    let pump_live = live.clone();
    tokio::spawn(async move {
        loop {
            match sub.recv().await {
                Ok(ev) => pump.send(Evt::Event { bay, ev: Box::new(ev) }),
                Err(err) => match err.kind() {
                    // Events were skipped: the transcript is read again from the history once the
                    // turn is over.
                    RecvErrorKind::Lagged(lag) => {
                        tracing::warn!(bay, missed = lag.skipped(), "fell behind the session's events");
                        pump.send(Evt::EventsLagged { bay, missed: lag.skipped() });
                    }
                    _ => break,
                },
            }
        }
        if pump_live.load(Ordering::SeqCst) {
            pump.send(Evt::SessionClosed { bay });
        }
    });
    let session = prepared.start().await.map_err(|e| e.to_string())?;
    live.store(true, Ordering::SeqCst);
    tracing::info!(capabilities = ?session.capabilities(), "session started");
    Ok(session)
}

// ------------------------------------------------------------------ MCP / plugins / apps

fn status_str<T: serde::Serialize>(v: &T) -> String {
    serde_json::to_value(v).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_else(|| "unknown".into())
}

fn mcp(client: Client, sessions: &HashMap<BayId, Arc<Session>>, cmd: McpCmd, ui: UiTx, self_tx: mpsc::UnboundedSender<Cmd>) {
    let session_for = |bay: BayId| sessions.get(&bay).cloned();
    match cmd {
        McpCmd::Refresh { bay, cwd } => {
            let live = bay.and_then(session_for).map(|s| (bay.unwrap(), s));
            tokio::spawn(async move {
                let result: Result<Vec<McpServerInfo>, String> = async {
                    let configs = client.rpc().mcp().config().list().await.map_err(|e| e.to_string())?.servers;
                    let discovered = client
                        .rpc()
                        .mcp()
                        .discover(McpDiscoverRequest { working_directory: cwd, ..Default::default() })
                        .await
                        .map_err(|e| e.to_string())?
                        .servers;
                    let mut out: Vec<McpServerInfo> = discovered
                        .into_iter()
                        .map(|d| McpServerInfo {
                            config: configs.get(&d.name).cloned(),
                            name: d.name,
                            enabled: d.enabled,
                            source: status_str(&d.source),
                            plugin: d.source_plugin,
                            status: None,
                            error: None,
                        })
                        .collect();
                    for (name, cfg) in &configs {
                        if !out.iter().any(|s| &s.name == name) {
                            out.push(McpServerInfo { name: name.clone(), enabled: true, source: "user".into(), plugin: None, config: Some(cfg.clone()), status: None, error: None });
                        }
                    }
                    if let Some((_, s)) = &live
                        && let Ok(list) = s.rpc().mcp().list().await {
                            for srv in list.servers {
                                let status = status_str(&srv.status);
                                match out.iter_mut().find(|o| o.name == srv.name) {
                                    Some(o) => {
                                        o.status = Some(status);
                                        o.error = srv.error;
                                    }
                                    None => out.push(McpServerInfo {
                                        name: srv.name,
                                        enabled: true,
                                        source: srv.source.as_ref().map(status_str).unwrap_or_else(|| "session".into()),
                                        plugin: srv.source_plugin,
                                        config: None,
                                        status: Some(status),
                                        error: srv.error,
                                    }),
                                }
                            }
                        }
                    out.sort_by(|a, b| a.source.cmp(&b.source).then(a.name.cmp(&b.name)));
                    Ok(out)
                }
                .await;
                ui.send(Evt::McpServers { servers: result, live_bay: live.map(|(b, _)| b) });
            });
        }
        McpCmd::Add { name, config, update } => {
            tokio::spawn(async move {
                tracing::info!(%name, update, config = %config, "mcp.config add/update");
                let r = if update {
                    client.rpc().mcp().config().update(McpConfigUpdateRequest { name: name.clone(), config }).await
                } else {
                    client.rpc().mcp().config().add(McpConfigAddRequest { name: name.clone(), config }).await
                };
                tracing::info!(%name, ok = r.is_ok(), "mcp.config add/update returned");
                let _ = client.rpc().mcp().config().reload().await;
                report(&ui, r.map_err(|e| e.to_string()), &format!("{} MCP server “{name}”", if update { "Updated" } else { "Added" }));
                ui.send(Evt::McpChanged);
            });
        }
        McpCmd::Remove { name } => {
            tokio::spawn(async move {
                let r = client.rpc().mcp().config().remove(McpConfigRemoveRequest { name: name.clone(), ..Default::default() }).await;
                let _ = client.rpc().mcp().config().reload().await;
                report(&ui, r.map_err(|e| e.to_string()), &format!("Removed MCP server “{name}”"));
                ui.send(Evt::McpChanged);
            });
        }
        McpCmd::SetEnabled { name, enabled } => {
            tokio::spawn(async move {
                let names = vec![name.clone()];
                let r = if enabled {
                    client.rpc().mcp().config().enable(McpConfigEnableRequest { names }).await
                } else {
                    client.rpc().mcp().config().disable(McpConfigDisableRequest { names }).await
                };
                report(&ui, r.map_err(|e| e.to_string()), &format!("{} “{name}”", if enabled { "Enabled" } else { "Disabled" }));
                ui.send(Evt::McpChanged);
            });
        }
        McpCmd::Tools { bay, server } => {
            let s = sessions[&bay].clone();
            tokio::spawn(async move {
                let r = s
                    .rpc()
                    .mcp()
                    .list_tools(McpListToolsRequest { server_name: server.clone() })
                    .await
                    .map(|res| {
                        res.tools
                            .into_iter()
                            .map(|t| McpToolInfo { has_ui: t.ui.as_ref().and_then(|u| u.resource_uri.as_ref()).is_some(), name: t.name, description: t.description })
                            .collect()
                    })
                    .map_err(|e| e.to_string());
                ui.send(Evt::McpTools { server, tools: r });
            });
        }
        McpCmd::Restart { bay, server } => {
            let s = sessions[&bay].clone();
            tokio::spawn(async move {
                let r = s.rpc().mcp().restart_server(McpRestartServerRequest { server_name: server.clone(), ..Default::default() }).await;
                report(&ui, r.map_err(|e| e.to_string()), &format!("Restarted “{server}”"));
                let _ = self_tx.send(Cmd::Mcp(McpCmd::Refresh { bay: Some(bay), cwd: None }));
            });
        }
        McpCmd::Stop { bay, server } => {
            let s = sessions[&bay].clone();
            tokio::spawn(async move {
                let r = s.rpc().mcp().stop_server(McpStopServerRequest { server_name: server.clone() }).await;
                report(&ui, r.map_err(|e| e.to_string()), &format!("Stopped “{server}”"));
                let _ = self_tx.send(Cmd::Mcp(McpCmd::Refresh { bay: Some(bay), cwd: None }));
            });
        }
        McpCmd::Start { bay, server } => {
            let s = sessions[&bay].clone();
            tokio::spawn(async move {
                let r = s.rpc().mcp().start_server(McpStartServerRequest { server_name: server.clone(), ..Default::default() }).await;
                report(&ui, r.map_err(|e| e.to_string()), &format!("Started “{server}”"));
                let _ = self_tx.send(Cmd::Mcp(McpCmd::Refresh { bay: Some(bay), cwd: None }));
            });
        }
    }
}

fn report(ui: &UiTx, r: Result<(), String>, ok_text: &str) {
    match r {
        Ok(()) => ui.send(Evt::Toast { error: false, text: ok_text.to_owned() }),
        Err(e) => {
            tracing::warn!("{ok_text} failed: {e}");
            ui.send(Evt::Toast { error: true, text: e })
        }
    }
}

fn plugins(client: Client, cmd: PluginCmd, ui: UiTx, self_tx: mpsc::UnboundedSender<Cmd>) {
    tokio::spawn(async move {
        let p = client.rpc().plugins();
        match cmd {
            PluginCmd::Refresh => {
                let installed = p.list().await.map_err(|e| e.to_string()).map(|r| {
                    r.plugins
                        .into_iter()
                        .map(|i| PluginInfo { name: i.name, marketplace: i.marketplace, version: i.version, description: i.description, enabled: i.enabled })
                        .collect()
                });
                ui.send(Evt::Plugins(installed));
                let markets = p.marketplaces().list().await.map_err(|e| e.to_string()).map(|r| {
                    r.marketplaces.into_iter().map(|m| MarketInfo { name: m.name, source: m.source, is_default: m.is_default.unwrap_or(false) }).collect()
                });
                ui.send(Evt::Markets(markets));
            }
            PluginCmd::Install { source } => {
                let r = p.install(PluginsInstallRequest { source: source.clone(), ..Default::default() }).await;
                match r {
                    Ok(res) => {
                        let mut text = format!("Installed {}", res.plugin.name);
                        if let Some(msg) = res.post_install_message {
                            text.push_str(&format!(" — {msg}"));
                        }
                        ui.send(Evt::Toast { error: false, text });
                    }
                    Err(e) => ui.send(Evt::Toast { error: true, text: format!("Install failed: {e}") }),
                }
                let _ = self_tx.send(Cmd::Plugin(PluginCmd::Refresh));
            }
            PluginCmd::Uninstall { name } => {
                let r = p.uninstall(PluginsUninstallRequest { name: name.clone(), ..Default::default() }).await;
                report(&ui, r.map_err(|e| e.to_string()), &format!("Uninstalled {name}"));
                let _ = self_tx.send(Cmd::Plugin(PluginCmd::Refresh));
            }
            PluginCmd::SetEnabled { name, enabled } => {
                let names = vec![name.clone()];
                let r = if enabled {
                    p.enable(PluginsEnableRequest { names, ..Default::default() }).await
                } else {
                    p.disable(PluginsDisableRequest { names, ..Default::default() }).await
                };
                report(&ui, r.map_err(|e| e.to_string()), &format!("{} {name}", if enabled { "Enabled" } else { "Disabled" }));
                let _ = self_tx.send(Cmd::Plugin(PluginCmd::Refresh));
            }
            PluginCmd::Update { name } => {
                match p.update(PluginsUpdateRequest { name: name.clone() }).await {
                    Ok(r) => ui.send(Evt::Toast { error: false, text: format!("Updated {name} to {}", r.new_version.unwrap_or_else(|| "latest".into())) }),
                    Err(e) => ui.send(Evt::Toast { error: true, text: format!("Update failed: {e}") }),
                }
                let _ = self_tx.send(Cmd::Plugin(PluginCmd::Refresh));
            }
            PluginCmd::UpdateAll => {
                match p.update_all().await {
                    Ok(r) => {
                        let ok = r.results.iter().filter(|e| e.success).count();
                        ui.send(Evt::Toast { error: false, text: format!("Updated {ok}/{} plugins", r.results.len()) });
                    }
                    Err(e) => ui.send(Evt::Toast { error: true, text: format!("Update failed: {e}") }),
                }
                let _ = self_tx.send(Cmd::Plugin(PluginCmd::Refresh));
            }
            PluginCmd::MarketAdd { source } => {
                match p.marketplaces().add(PluginsMarketplacesAddRequest { source, ..Default::default() }).await {
                    Ok(r) => ui.send(Evt::Toast { error: false, text: format!("Added marketplace {}", r.name) }),
                    Err(e) => ui.send(Evt::Toast { error: true, text: format!("Couldn't add marketplace: {e}") }),
                }
                let _ = self_tx.send(Cmd::Plugin(PluginCmd::Refresh));
            }
            PluginCmd::MarketRemove { name } => {
                let r = p.marketplaces().remove(PluginsMarketplacesRemoveRequest { name: name.clone(), ..Default::default() }).await.map(|_| ());
                report(&ui, r.map_err(|e| e.to_string()), &format!("Removed marketplace {name}"));
                let _ = self_tx.send(Cmd::Plugin(PluginCmd::Refresh));
            }
            PluginCmd::Browse { market } => {
                let r = p
                    .marketplaces()
                    .browse(PluginsMarketplacesBrowseRequest { name: market.clone() })
                    .await
                    .map(|r| r.plugins.into_iter().map(|m| MarketPlugin { name: m.name, description: m.description }).collect())
                    .map_err(|e| e.to_string());
                ui.send(Evt::MarketPlugins { market, plugins: r });
            }
        }
    });
}

fn apps(sessions: &HashMap<BayId, Arc<Session>>, cmd: AppCmd, ui: UiTx) {
    match cmd {
        AppCmd::CallTool { bay, view, req_id, server, tool, args } => {
            let s = sessions[&bay].clone();
            tokio::spawn(async move {
                let arguments = args.and_then(|a| serde_json::from_value::<HashMap<String, Value>>(a).ok());
                let req = McpAppsCallToolRequest { arguments, origin_server_name: server.clone(), server_name: server, tool_name: tool };
                let result = s.rpc().mcp().apps().call_tool(req).await.map(|m| serde_json::to_value(m).unwrap_or(Value::Null)).map_err(|e| e.to_string());
                ui.send(Evt::AppReply { view, req_id, result });
            });
        }
        AppCmd::ReadResource { bay, view, req_id, server, uri } => {
            let s = sessions[&bay].clone();
            tokio::spawn(async move {
                let result = s
                    .rpc()
                    .mcp()
                    .apps()
                    .read_resource(McpAppsReadResourceRequest { server_name: server, uri })
                    .await
                    .map(|r| json!({ "contents": serde_json::to_value(r.contents).unwrap_or(Value::Null) }))
                    .map_err(|e| e.to_string());
                ui.send(Evt::AppReply { view, req_id, result });
            });
        }
    }
}

// ------------------------------------------------------------------ handler bridge

struct Bridge {
    bay: BayId,
    ui: UiTx,
    auto: Arc<AtomicBool>,
    /// Canvas instances this session opened through Graysense's own provider.
    canvases: parking_lot::Mutex<std::collections::HashSet<String>>,
    granted: Arc<parking_lot::Mutex<Vec<PathBuf>>>,
    memory: Option<AgentMemory>,
}

impl Bridge {
    /// Saving to Graysense memory needs no extra prompt: it lands in the user's own,
    /// reviewable store with an Undo chip in the transcript. Commands covered by an
    /// approval rule the user accepted run without asking.
    fn covered_by_memory(&self, raw: &Value) -> bool {
        let Some(mem) = &self.memory else { return false };
        if !crate::memory::enabled() {
            return false;
        }
        let Some(pr) = raw.get("promptRequest") else { return false };
        match pr.get("kind").and_then(Value::as_str) {
            Some("memory") => true,
            Some("commands") if pr.get("warning").is_none() => {
                let cmds: Vec<String> = pr.get("commandIdentifiers").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect()).unwrap_or_default();
                mem.store.lock().rule_allows(&mem.project().key, &cmds)
            }
            _ => false,
        }
    }
    /// Read/path requests limited to files the user explicitly attached are pre-approved.
    fn covers_attachments(&self, raw: &Value) -> bool {
        let Some(pr) = raw.get("promptRequest") else { return false };
        let paths: Vec<String> = match pr.get("kind").and_then(Value::as_str) {
            Some("read") => pr.get("path").and_then(Value::as_str).map(|p| vec![p.to_owned()]).unwrap_or_default(),
            Some("path") => pr.get("paths").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect()).unwrap_or_default(),
            _ => return false,
        };
        let granted = self.granted.lock();
        if paths.is_empty() || granted.is_empty() {
            return false;
        }
        let norm = |p: &str| p.replace('/', "\\").trim_end_matches('\\').to_lowercase();
        let granted: Vec<String> = granted.iter().map(|g| norm(&g.to_string_lossy())).collect();
        paths.iter().all(|p| {
            let p = norm(p);
            granted.iter().any(|g| p == *g || p.starts_with(&format!("{g}\\")))
        })
    }
    /// Canvas tools that only drive Graysense's own native canvases have no side
    /// effects outside the app, so they never need a human in the loop.
    fn is_own_canvas_call(&self, raw: &Value) -> bool {
        let Some(pr) = raw.get("promptRequest").or_else(|| raw.get("permissionRequest")) else { return false };
        if pr.get("kind").and_then(Value::as_str) != Some("custom-tool") {
            return false;
        }
        let args = pr.get("args").cloned().unwrap_or(Value::Null);
        let arg = |k: &str| args.get(k).and_then(Value::as_str);
        let ours = matches!(arg("extensionId"), None | Some(CANVAS_PROVIDER_ID));
        match pr.get("toolName").and_then(Value::as_str) {
            Some("list_canvas_capabilities") => ours,
            Some("open_canvas") => ours && arg("canvasId").is_some_and(crate::canvas::is_declared),
            Some("invoke_canvas_action") => arg("instanceId").is_some_and(|id| self.canvases.lock().contains(id)),
            _ => false,
        }
    }
}

/// Anything that reaches into Graysense's own memory or settings files always asks a human,
/// even in auto-approve mode, so an agent can't quietly rewrite what future agents believe.
fn touches_graysense_state(raw: &Value) -> bool {
    let s = raw.to_string().to_lowercase().replace("\\\\", "\\").replace('/', "\\");
    ["\\graysense\\memory.json", "\\graysense\\settings.json", "\\graysense\\workspace.json"].iter().any(|p| s.contains(p))
}

fn approved_once() -> PermissionResult {
    serde_json::from_value::<PermissionDecision>(json!({ "kind": "approve-once", "approvedInteractively": true }))
        .map(PermissionResult::from)
        .unwrap_or_else(|_| PermissionResult::approve_once())
}

/// Build an "approve for session" decision from the derived prompt metadata.
fn session_decision(raw: &Value) -> Option<PermissionResult> {
    let pr = raw.get("promptRequest")?;
    if pr.get("canOfferSessionApproval").and_then(|v| v.as_bool()) == Some(false) {
        return None;
    }
    let kind = pr.get("kind")?.as_str()?;
    let decision = match kind {
        "commands" => json!({ "kind": "approve-for-session", "approval": { "kind": "commands", "commandIdentifiers": pr.get("commandIdentifiers").cloned().unwrap_or(json!([])) } }),
        "write" => json!({ "kind": "approve-for-session", "approval": { "kind": "write" } }),
        "read" => json!({ "kind": "approve-for-session", "approval": { "kind": "read" } }),
        "mcp" => json!({ "kind": "approve-for-session", "approval": { "kind": "mcp", "serverName": pr.get("serverName")?, "toolName": pr.get("toolName").cloned().unwrap_or(Value::Null) } }),
        "custom-tool" => json!({ "kind": "approve-for-session", "approval": { "kind": "custom-tool", "toolName": pr.get("toolName")? } }),
        "url" => {
            let url = pr.get("url")?.as_str()?;
            let host = url.split("://").nth(1)?.split(['/', '?', '#']).next()?.to_owned();
            json!({ "kind": "approve-for-session", "domain": host })
        }
        _ => return None,
    };
    serde_json::from_value::<PermissionDecision>(decision).ok().map(PermissionResult::from)
}

pub fn can_offer_session(raw: &Value) -> bool {
    session_decision(raw).is_some()
}

#[async_trait]
impl PermissionHandler for Bridge {
    async fn handle(&self, _sid: SessionId, _rid: RequestId, data: PermissionRequestData) -> PermissionResult {
        let raw = data.extra.clone();
        // Memory switched off while this agent was running: decline saves instead of asking.
        if self.memory.is_some() && !crate::memory::enabled() && raw.pointer("/promptRequest/kind").and_then(Value::as_str) == Some("memory") {
            return PermissionResult::reject(Some("Memory is turned off in Graysense, so nothing was saved.".to_owned()));
        }
        if data.managed_approval_required != Some(true)
            && !touches_graysense_state(&raw)
            && (self.auto.load(Ordering::Relaxed) || self.is_own_canvas_call(&raw) || self.covers_attachments(&raw) || self.covered_by_memory(&raw) || is_safe_config_call(&raw))
        {
            return PermissionResult::approve_once();
        }
        let (tx, rx) = oneshot::channel();
        let prompt = PermissionPrompt { request_id: uuid::Uuid::new_v4().to_string(), raw: raw.clone(), agent: None, reply: Some(tx), outcome: None, feedback: String::new(), about: None };
        self.ui.send(Evt::Permission { bay: self.bay, prompt });
        match rx.await {
            Ok(PermDecision::Once) => approved_once(),
            Ok(PermDecision::Session) => session_decision(&raw).unwrap_or_else(approved_once),
            Ok(PermDecision::Reject(feedback)) => PermissionResult::reject(feedback),
            Err(_) => PermissionResult::reject(Some("The user dismissed this request.".to_owned())),
        }
    }
}

#[async_trait]
impl ElicitationHandler for Bridge {
    async fn handle(&self, _sid: SessionId, _rid: RequestId, request: ElicitationRequest) -> ElicitationResult {
        let (tx, rx) = oneshot::channel();
        let url = if request.mode == Some(ElicitationMode::Url) { request.url.clone() } else { None };
        let prompt = ElicitPrompt {
            request_id: uuid::Uuid::new_v4().to_string(),
            form: forms::FormState::new(request.requested_schema.as_ref()),
            message: request.message,
            url,
            source: request.elicitation_source,
            reply: Some(tx),
            outcome: None,
        };
        self.ui.send(Evt::Elicit { bay: self.bay, prompt: Box::new(prompt) });
        rx.await.unwrap_or(ElicitationResult { action: "cancel".into(), content: None })
    }
}

#[async_trait]
impl UserInputHandler for Bridge {
    async fn handle(&self, _sid: SessionId, _rid: Option<RequestId>, question: String, choices: Option<Vec<String>>, allow_freeform: Option<bool>) -> Option<UserInputResponse> {
        let (tx, rx) = oneshot::channel();
        let prompt = AskPrompt { request_id: uuid::Uuid::new_v4().to_string(), question, choices: choices.unwrap_or_default(), freeform: allow_freeform.unwrap_or(true), reply: Some(tx), outcome: None };
        self.ui.send(Evt::Ask { bay: self.bay, prompt });
        rx.await.ok().flatten().map(|(answer, was_freeform)| UserInputResponse { answer, was_freeform })
    }
}

#[async_trait]
impl ExitPlanModeHandler for Bridge {
    async fn handle(&self, _sid: SessionId, _rid: Option<RequestId>, data: ExitPlanModeData) -> ExitPlanModeResult {
        let (tx, rx) = oneshot::channel();
        let prompt = PlanPrompt { request_id: uuid::Uuid::new_v4().to_string(), summary: data.summary, plan: data.plan_content, actions: data.actions, recommended: data.recommended_action, reply: Some(tx), outcome: None };
        self.ui.send(Evt::Plan { bay: self.bay, prompt });
        rx.await.unwrap_or(ExitPlanModeResult { approved: false, selected_action: None, feedback: Some("Dismissed".into()) })
    }
}

#[async_trait]
impl AutoModeSwitchHandler for Bridge {
    async fn handle(&self, _sid: SessionId, error_code: Option<String>, retry_after_seconds: Option<f64>) -> AutoModeSwitchResponse {
        let (tx, rx) = oneshot::channel();
        let mut text = "The current model is rate limited".to_owned();
        if let Some(code) = error_code {
            text.push_str(&format!(" ({code})"));
        }
        if let Some(secs) = retry_after_seconds {
            text.push_str(&format!(", retry in {:.0}s", secs));
        }
        text.push_str(". Switch to Auto so the agent can keep working?");
        self.ui.send(Evt::Switch { bay: self.bay, prompt: SwitchPrompt { request_id: uuid::Uuid::new_v4().to_string(), text, reply: Some(tx), outcome: None } });
        rx.await.unwrap_or(AutoModeSwitchResponse::No)
    }
}

#[async_trait]
impl CanvasHandler for Bridge {
    async fn on_open(&self, ctx: CanvasProviderOpenRequest) -> CanvasResult<CanvasProviderOpenResult> {
        let input = ctx.input.clone().unwrap_or(Value::Null);
        let title = crate::canvas::validate_open(&ctx.canvas_id, &input).map_err(|e| CanvasError::new("invalid_input", e))?;
        self.canvases.lock().insert(ctx.instance_id.clone());
        self.ui.send(Evt::CanvasOpen { bay: self.bay, instance_id: ctx.instance_id, canvas_id: ctx.canvas_id, input });
        Ok(CanvasProviderOpenResult { status: Some("Available in the conversation's side panel".into()), title: Some(title), url: None })
    }

    async fn on_action(&self, ctx: CanvasProviderInvokeActionRequest) -> CanvasResult<Value> {
        let (tx, rx) = oneshot::channel();
        self.ui.send(Evt::CanvasAction { bay: self.bay, instance_id: ctx.instance_id, action: ctx.action_name, input: ctx.input.unwrap_or(Value::Null), reply: tx });
        match rx.await {
            Ok(Ok(v)) => Ok(v),
            Ok(Err(e)) => Err(CanvasError::new("action_failed", e)),
            Err(_) => Err(CanvasError::new("canvas_closed", "The canvas was closed")),
        }
    }

    async fn on_close(&self, ctx: CanvasProviderCloseRequest) -> CanvasResult<()> {
        self.canvases.lock().remove(&ctx.instance_id);
        self.ui.send(Evt::CanvasClosed { bay: self.bay, instance_id: ctx.instance_id });
        Ok(())
    }
}

// ------------------------------------------------------------------ Graysense tools for agents

struct AddMissionTool {
    bay: BayId,
    ui: UiTx,
}

#[async_trait]
impl ToolHandler for AddMissionTool {
    async fn call(&self, inv: ToolInvocation) -> Result<ToolResult, github_copilot_sdk::Error> {
        let Some(title) = arg(&inv, "title") else { return Ok(ToolResult::Text("Pass `title`.".into())) };
        let tags = inv.arguments.get("tags").and_then(Value::as_array).into_iter().flatten().filter_map(|t| t.as_str().map(str::to_owned)).collect();
        let mission = crate::engine::organize::NewMission { title, notes: arg(&inv, "notes").unwrap_or_default(), folder: arg(&inv, "folder"), tags };
        let (tx, rx) = oneshot::channel();
        self.ui.send(Evt::AddMission { bay: self.bay, mission, reply: tx });
        let text = tokio::time::timeout(std::time::Duration::from_secs(15), rx).await;
        Ok(ToolResult::Text(text.ok().and_then(Result::ok).unwrap_or_else(|| "Graysense didn't respond.".into())))
    }
}

/// Reads the mission board, or changes it once the user has approved.
struct MissionsTool {
    bay: BayId,
    ui: UiTx,
}

#[async_trait]
impl ToolHandler for MissionsTool {
    async fn call(&self, inv: ToolInvocation) -> Result<ToolResult, github_copilot_sdk::Error> {
        let ask = match crate::engine::board::BoardAsk::from_args(&inv.arguments) {
            Ok(ask) => ask,
            Err(why) => return Ok(ToolResult::Text(why)),
        };
        let (tx, rx) = oneshot::channel();
        self.ui.send(Evt::Board { bay: self.bay, ask, reply: tx });
        let text = match tokio::time::timeout(std::time::Duration::from_secs(15), rx).await {
            Ok(Ok(Ok(v))) => serde_json::to_string_pretty(&v).unwrap_or_default(),
            Ok(Ok(Err(e))) => e,
            _ => "Graysense didn't respond.".into(),
        };
        Ok(ToolResult::Text(text))
    }
}

struct NotifyTool {
    bay: BayId,
    ui: UiTx,
}

#[async_trait]
impl ToolHandler for NotifyTool {
    async fn call(&self, inv: ToolInvocation) -> Result<ToolResult, github_copilot_sdk::Error> {
        let get = |k: &str| inv.arguments.get(k).and_then(|v| v.as_str()).unwrap_or("").to_owned();
        self.ui.send(Evt::Notify { bay: self.bay, title: get("title"), message: get("message"), level: get("level") });
        Ok(ToolResult::Text("Notification shown to the user.".into()))
    }
}

fn graysense_tools(bay: BayId, ui: UiTx, memory: Option<AgentMemory>, client: Client, self_tx: mpsc::UnboundedSender<Cmd>) -> Vec<Tool> {
    let note_ui = ui.clone();
    let mut tools = vec![
        Tool::new("graysense_add_mission")
            .with_description(
                "Add an idea or follow-up task to the user's Graysense mission board, a scratchpad of ideas the user can later \
                 delegate to a Copilot agent. Use it for worthwhile follow-ups you discover but should not do now. \
                 One mission per piece of work: put small things that belong together in one. graysense_missions lists what's there already.",
            )
            .with_parameters(json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "Short imperative title, e.g. 'Add retry to the uploader'" },
                    "notes": { "type": "string", "description": "Context, links, acceptance criteria (markdown)" },
                    "folder": { "type": "string", "description": "Absolute path of the project it's for, if that isn't the one this session works in" },
                    "tags": { "type": "array", "items": { "type": "string" }, "description": "One to three short tags, the most telling first: the part of the project, the kind of work (e.g. [\"uploader\", \"tests\"])" }
                },
                "required": ["title"]
            }))
            .with_skip_permission(true)
            .with_handler(Arc::new(AddMissionTool { bay, ui: ui.clone() })),
        Tool::new("graysense_missions")
            .with_description(
                "Read the user's Graysense mission board, or help put it in order. Action \"list\" gives the open missions with their ids: \
                 those of a project with `folder`, whole ones with `ids`, finished ones too with `done`. Action \"update\" changes them once the user \
                 approves: `changes` sets the title, notes, tags, folder or status of missions (\"done\" for work the code already has), and `combine` \
                 makes one mission of several that are the same work, keeping all their notes. Put everything in one update. New notes take the place of the ones it has, so list a mission \
                 right before you change what it says. Nothing can be deleted.",
            )
            .with_parameters(json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "update"] },
                    "folder": { "type": "string", "description": "list: absolute path of a project" },
                    "ids": { "type": "array", "items": { "type": "integer" }, "description": "list: only these missions" },
                    "done": { "type": "boolean", "description": "list: finished missions too" },
                    "changes": {
                        "type": "array",
                        "description": "update: only what should change of each mission",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "integer" },
                                "title": { "type": "string" },
                                "notes": { "type": "string", "description": "All of the new notes (markdown): they replace the ones it has" },
                                "tags": { "type": "array", "items": { "type": "string" } },
                                "folder": { "type": "string", "description": "Absolute path of the project it's for, or \"\" for none" },
                                "status": { "type": "string", "enum": ["idea", "done"] }
                            },
                            "required": ["id"]
                        }
                    },
                    "combine": {
                        "type": "array",
                        "description": "update: ideas to make one of. The first one stays, with the notes of the others after its own; the others are gone then, so don't change those too",
                        "items": {
                            "type": "object",
                            "properties": { "ids": { "type": "array", "items": { "type": "integer" } }, "title": { "type": "string", "description": "What the whole is called" } },
                            "required": ["ids"]
                        }
                    }
                },
                "required": ["action"]
            }))
            .with_handler(Arc::new(MissionsTool { bay, ui: ui.clone() })),
        Tool::new("graysense_notify")
            .with_description("Show a desktop notification to the user in Graysense. Use sparingly, for milestones or when you need their attention.")
            .with_parameters(json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "message": { "type": "string" },
                    "level": { "type": "string", "enum": ["info", "success", "warning", "error"] }
                },
                "required": ["title", "message"]
            }))
            .with_skip_permission(true)
            .with_handler(Arc::new(NotifyTool { bay, ui: ui.clone() })),
        // Everything configurable in Graysense is also configurable by agents. These tools go
        // through the normal approval flow; appearance changes and reads are approved automatically.
        Tool::new("graysense_settings")
            .with_description(
                "Read or change the settings of Graysense, the app you are running in: theme, terminal font size, layout, the page shown \
                 (Missions, Memory, Customize or Settings), default model, terminal shell, the folder new sessions are created in, memory switches and more. \
                 Call with action \"get\" first to see every setting, its current value and what it accepts, then action \"set\" with \
                 `changes`, e.g. {\"theme\": \"paper\", \"terminal_font_size\": 15}. Appearance changes apply at once; others ask the user.",
            )
            .with_parameters(json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["get", "set"] },
                    "changes": { "type": "object", "description": "For \"set\": setting keys (from \"get\") and their new values; null restores a default." }
                },
                "required": ["action"]
            }))
            .with_handler(Arc::new(SettingsTool { ui: ui.clone() })),
        Tool::new("graysense_mcp_servers")
            .with_description(
                "List, add, update, remove, enable or disable the MCP servers configured for Copilot (shared with the Copilot CLI). \
                 For add/update, `config` is the server's JSON, e.g. {\"type\": \"local\", \"command\": \"npx\", \"args\": [\"-y\", \"some-mcp-server\"], \"tools\": [\"*\"]} \
                 or {\"type\": \"http\", \"url\": \"https://example.com/mcp\", \"headers\": {}, \"tools\": [\"*\"]}. New agents load the change.",
            )
            .with_parameters(json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "add", "update", "remove", "enable", "disable"] },
                    "name": { "type": "string", "description": "Server name (all actions except list)" },
                    "config": { "type": "object", "description": "Server config (add, update)" }
                },
                "required": ["action"]
            }))
            .with_handler(Arc::new(McpTool { client: client.clone(), ui: ui.clone() })),
        Tool::new("graysense_plugins")
            .with_description(
                "List, install, uninstall, enable, disable or update Copilot plugins. \"install\" takes `source` (e.g. plugin@marketplace, \
                 a GitHub owner/repo or a URL); the other actions take the plugin's `name`.",
            )
            .with_parameters(json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "install", "uninstall", "enable", "disable", "update"] },
                    "name": { "type": "string" },
                    "source": { "type": "string" }
                },
                "required": ["action"]
            }))
            .with_handler(Arc::new(PluginsTool { client, ui, self_tx })),
    ];
    if let Some(memory) = memory {
        tools.push(
            Tool::new("graysense_recall")
                .with_description(
                    "Search Graysense memory: notes the user saved (things they did, sent or decided, with the files and links that go with them) \
                     plus preferences, project facts and how-tos learned from earlier sessions. The most relevant ones are already attached to \
                     the user's messages; use this to look up anything else, e.g. \"what did I send Charles\" or \"Rayfin logo\". Notes list their files' paths.",
                )
                .with_parameters(json!({
                    "type": "object",
                    "properties": { "query": { "type": "string", "description": "What you want to know, in a few words" } },
                    "required": ["query"]
                }))
                .with_skip_permission(true)
                .with_handler(Arc::new(RecallTool { bay, ui: note_ui.clone(), memory: memory.clone() })),
        );
        tools.push(
            Tool::new("graysense_save_note")
                .with_description(
                    "Save something to the user's Graysense notes when they ask you to keep it for later (\"save this for next time\", \"note that I sent \
                     Charles the logo\"). Write the note as the user would want to find it later: who, what, when and why. Attach the files (absolute \
                     paths; Graysense keeps a copy) and links that go with it. Not for preferences or project facts: use store_memory for those.",
                )
                .with_parameters(json!({
                    "type": "object",
                    "properties": {
                        "text": { "type": "string", "description": "The note, e.g. \"Sent Charles the Rayfin logo (dark version) for the partner deck.\"" },
                        "files": { "type": "array", "items": { "type": "string" }, "description": "Absolute paths of files or folders to keep with the note" },
                        "links": { "type": "array", "items": { "type": "string" }, "description": "URLs to keep with the note" }
                    },
                    "required": ["text"]
                }))
                .with_skip_permission(true)
                .with_handler(Arc::new(SaveNoteTool { bay, ui: note_ui, memory })),
        );
    }
    tools
}

// ------------------------------------------------------------------ agent-configurable settings

/// Reads and patches Graysense settings on the UI thread, which owns them.
struct SettingsTool {
    ui: UiTx,
}

#[async_trait]
impl ToolHandler for SettingsTool {
    async fn call(&self, inv: ToolInvocation) -> Result<ToolResult, github_copilot_sdk::Error> {
        let changes = match inv.arguments.get("action").and_then(Value::as_str).unwrap_or("get") {
            "get" => None,
            "set" => match inv.arguments.get("changes").and_then(Value::as_object) {
                Some(c) if !c.is_empty() => Some(c.clone()),
                _ => return Ok(ToolResult::Text("Pass `changes`: an object of setting keys and their new values.".into())),
            },
            other => return Ok(ToolResult::Text(format!("Unknown action “{other}”: use get or set."))),
        };
        let (tx, rx) = oneshot::channel();
        self.ui.send(Evt::Config { changes, reply: tx });
        let text = match tokio::time::timeout(std::time::Duration::from_secs(15), rx).await {
            Ok(Ok(Ok(v))) => serde_json::to_string_pretty(&v).unwrap_or_default(),
            Ok(Ok(Err(e))) => e,
            _ => "Graysense didn't respond.".into(),
        };
        Ok(ToolResult::Text(text))
    }
}

/// Reads and safe appearance changes need no approval; everything else asks the user.
fn is_safe_config_call(raw: &Value) -> bool {
    let Some(pr) = raw.get("promptRequest").or_else(|| raw.get("permissionRequest")) else { return false };
    if pr.get("kind").and_then(Value::as_str) != Some("custom-tool") {
        return false;
    }
    let args = pr.get("args").cloned().unwrap_or(Value::Null);
    let action = args.get("action").and_then(Value::as_str).unwrap_or("");
    match pr.get("toolName").and_then(Value::as_str) {
        Some("graysense_settings") => {
            action == "get" || action == "set" && args.get("changes").and_then(Value::as_object).is_some_and(|c| c.keys().all(|k| crate::settings::SAFE_KEYS.contains(&k.as_str())))
        }
        Some("graysense_mcp_servers" | "graysense_plugins" | "graysense_missions") => action == "list",
        _ => false,
    }
}

fn arg(inv: &ToolInvocation, key: &str) -> Option<String> {
    inv.arguments.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned)
}

struct McpTool {
    client: Client,
    ui: UiTx,
}

#[async_trait]
impl ToolHandler for McpTool {
    async fn call(&self, inv: ToolInvocation) -> Result<ToolResult, github_copilot_sdk::Error> {
        let action = arg(&inv, "action").unwrap_or_else(|| "list".into());
        let c = &self.client;
        let result: Result<String, String> = async {
            if action == "list" {
                let configured = c.rpc().mcp().config().list().await.map_err(|e| e.to_string())?.servers;
                let found = c.rpc().mcp().discover(McpDiscoverRequest::default()).await.map(|d| d.servers).unwrap_or_default();
                let servers: Vec<Value> = found
                    .into_iter()
                    .map(|d| json!({ "name": d.name, "enabled": d.enabled, "source": status_str(&d.source), "config": configured.get(&d.name) }))
                    .collect();
                return Ok(serde_json::to_string_pretty(&json!({ "servers": servers })).unwrap_or_default());
            }
            let name = arg(&inv, "name").ok_or("Pass `name`.")?;
            match action.as_str() {
                "add" | "update" => {
                    let config = inv.arguments.get("config").cloned().filter(Value::is_object).ok_or("Pass `config`, the server's JSON config.")?;
                    let r = if action == "add" {
                        c.rpc().mcp().config().add(McpConfigAddRequest { name: name.clone(), config }).await
                    } else {
                        c.rpc().mcp().config().update(McpConfigUpdateRequest { name: name.clone(), config }).await
                    };
                    r.map_err(|e| e.to_string())?;
                    let _ = c.rpc().mcp().config().reload().await;
                    Ok(format!("{} MCP server “{name}”. New agents will load it.", if action == "add" { "Added" } else { "Updated" }))
                }
                "remove" => {
                    c.rpc().mcp().config().remove(McpConfigRemoveRequest { name: name.clone(), ..Default::default() }).await.map_err(|e| e.to_string())?;
                    let _ = c.rpc().mcp().config().reload().await;
                    Ok(format!("Removed MCP server “{name}”."))
                }
                "enable" => c.rpc().mcp().config().enable(McpConfigEnableRequest { names: vec![name.clone()] }).await.map(|_| format!("Enabled “{name}”.")).map_err(|e| e.to_string()),
                "disable" => c.rpc().mcp().config().disable(McpConfigDisableRequest { names: vec![name.clone()] }).await.map(|_| format!("Disabled “{name}”.")).map_err(|e| e.to_string()),
                other => Err(format!("Unknown action “{other}”.")),
            }
        }
        .await;
        finish_config_call(&self.ui, &action, result, || self.ui.send(Evt::McpChanged))
    }
}

struct PluginsTool {
    client: Client,
    ui: UiTx,
    self_tx: mpsc::UnboundedSender<Cmd>,
}

#[async_trait]
impl ToolHandler for PluginsTool {
    async fn call(&self, inv: ToolInvocation) -> Result<ToolResult, github_copilot_sdk::Error> {
        let action = arg(&inv, "action").unwrap_or_else(|| "list".into());
        let p = self.client.rpc().plugins();
        let result: Result<String, String> = async {
            match action.as_str() {
                "list" => {
                    let plugins: Vec<Value> = p
                        .list()
                        .await
                        .map_err(|e| e.to_string())?
                        .plugins
                        .into_iter()
                        .map(|i| json!({ "name": i.name, "marketplace": i.marketplace, "version": i.version, "enabled": i.enabled, "description": i.description }))
                        .collect();
                    Ok(serde_json::to_string_pretty(&json!({ "plugins": plugins })).unwrap_or_default())
                }
                "install" => {
                    let source = arg(&inv, "source").or_else(|| arg(&inv, "name")).ok_or("Pass `source`.")?;
                    let r = p.install(PluginsInstallRequest { source, ..Default::default() }).await.map_err(|e| e.to_string())?;
                    Ok(format!("Installed {}{}", r.plugin.name, r.post_install_message.map(|m| format!(" — {m}")).unwrap_or_default()))
                }
                _ => {
                    let name = arg(&inv, "name").ok_or("Pass `name`.")?;
                    let names = vec![name.clone()];
                    match action.as_str() {
                        "uninstall" => p.uninstall(PluginsUninstallRequest { name: name.clone(), ..Default::default() }).await.map(|_| format!("Uninstalled {name}.")),
                        "enable" => p.enable(PluginsEnableRequest { names, ..Default::default() }).await.map(|_| format!("Enabled {name}.")),
                        "disable" => p.disable(PluginsDisableRequest { names, ..Default::default() }).await.map(|_| format!("Disabled {name}.")),
                        "update" => p.update(PluginsUpdateRequest { name: name.clone() }).await.map(|r| format!("Updated {name} to {}.", r.new_version.unwrap_or_else(|| "the latest version".into()))),
                        other => return Err(format!("Unknown action “{other}”.")),
                    }
                    .map_err(|e| e.to_string())
                }
            }
        }
        .await;
        finish_config_call(&self.ui, &action, result, || {
            let _ = self.self_tx.send(Cmd::Plugin(PluginCmd::Refresh));
        })
    }
}

/// Report a configuration change to the user (toast) and the agent, and refresh the UI.
fn finish_config_call(ui: &UiTx, action: &str, result: Result<String, String>, refresh: impl FnOnce()) -> Result<ToolResult, github_copilot_sdk::Error> {
    if action != "list" {
        refresh();
        match &result {
            Ok(text) => ui.send(Evt::Toast { error: false, text: format!("Copilot: {text}") }),
            Err(e) => ui.send(Evt::Toast { error: true, text: e.clone() }),
        }
    }
    Ok(ToolResult::Text(result.unwrap_or_else(|e| format!("Failed: {e}"))))
}

// ------------------------------------------------------------------ memory

/// Client name of the background curator sessions (hidden from the session list).
pub const CURATOR_CLIENT: &str = "graysense-memory";

/// Attaches memory to user prompts: the core set on the first prompt of a session, then only
/// newly relevant notes, and reports each recall to the UI.
struct MemoryHooks {
    bay: BayId,
    ui: UiTx,
    memory: AgentMemory,
}

#[async_trait]
impl github_copilot_sdk::hooks::SessionHooks for MemoryHooks {
    async fn on_user_prompt_submitted(
        &self,
        input: github_copilot_sdk::hooks::UserPromptSubmittedInput,
        _ctx: github_copilot_sdk::hooks::HookContext,
    ) -> Option<github_copilot_sdk::hooks::UserPromptSubmittedOutput> {
        if !crate::memory::sharing() {
            return None;
        }
        let current = self.memory.project();
        // Notes the user asked about come attached to the prompt already; don't add them again.
        let (asked, included) = crate::memory::split_included(&input.prompt);
        let (mut block, entries, saved, wrong) = {
            let mut store = self.memory.store.lock();
            let mut history = self.memory.history.lock();
            let RecallHistory { last_project, shown, corrected } = &mut *history;
            let first = last_project.replace(current.key.clone()).as_ref() != Some(&current.key);
            shown.extend(included);
            let saved = store.captured_from(&input.prompt, &current).map(|m| m.text.clone());
            let (block, entries) = if first {
                store.context_for(Some(&current), Some(asked), crate::memory::CONTEXT_BUDGET, shown)
            } else {
                store.followup_for(Some(&current), asked, shown, 3)
            };
            // What it was given that the user has since marked wrong, said once.
            let wrong: Vec<String> = shown
                .iter()
                .filter_map(|id| store.get(*id))
                .filter(|m| m.is_flagged() && crate::memory::MemoryStore::in_scope(m, Some(&current)) && corrected.insert(m.id))
                .map(|m| m.text.clone())
                .collect();
            history.record(&mut store, &entries);
            (block, entries, saved, wrong)
        };
        if !entries.is_empty() {
            self.ui.send(Evt::Recalled { bay: self.bay, entries });
        }
        if !wrong.is_empty() {
            let list: Vec<String> = wrong.iter().map(|t| format!("- {t}")).collect();
            block.push_str(&format!(
                "\n<graysense_memory_correction>\nThe user marked these notes Graysense gave you earlier as wrong or outdated. Don't rely on them:\n{}\n</graysense_memory_correction>",
                list.join("\n")
            ));
        }
        // Graysense saves "remember that …" itself the moment it's sent; keep the agent from
        // storing a second, differently worded copy.
        if let Some(text) = saved {
            block.push_str(&format!(
                "\n<graysense_saved>Graysense already saved this to the user's memory as: \"{text}\". Don't store it again; a short acknowledgement is enough.</graysense_saved>"
            ));
        }
        if block.trim().is_empty() {
            return None;
        }
        Some(github_copilot_sdk::hooks::UserPromptSubmittedOutput { additional_context: Some(block.trim_start().to_owned()), ..Default::default() })
    }
}

/// Host-owned store behind the runtime's `store_memory` tool.
struct LocalMemory {
    bay: BayId,
    ui: UiTx,
    memory: AgentMemory,
}

#[async_trait]
impl github_copilot_sdk::MemoryStore for LocalMemory {
    async fn store(&self, m: github_copilot_sdk::StoredMemory) -> Result<(), github_copilot_sdk::Error> {
        use crate::memory::{Kind, Origin, Scope, Source, State};
        if !crate::memory::enabled() {
            return Err(github_copilot_sdk::Error::with_message(github_copilot_sdk::ErrorKind::InvalidConfig, "Memory is turned off in Graysense, so nothing was saved."));
        }
        let project = self.memory.project();
        if !crate::memory::learns_in(&project.key) {
            return Err(github_copilot_sdk::Error::with_message(
                github_copilot_sdk::ErrorKind::InvalidConfig,
                format!("The user turned off learning in {} in Graysense, so nothing from this project is saved to memory. Nothing was saved.", project.name),
            ));
        }
        let fact = m.fact.trim().to_owned();
        let lower = format!("{} {}", m.subject, fact).to_lowercase();
        let about_user = ["user prefer", "user likes", "user wants", "user's preference", "prefers ", "the user "].iter().any(|k| lower.contains(k)) && !lower.contains("this repo") && !lower.contains("this project");
        let kind = if about_user || lower.contains("prefer") {
            Kind::Preference
        } else if ["run ", "use `", "command", "build", "test", "install", "deploy", "how to"].iter().any(|k| lower.contains(k)) {
            Kind::Procedure
        } else {
            Kind::Fact
        };
        let scope = if about_user { Scope::Global } else { project.scope() };
        let quote = [m.reason.trim(), m.citations.trim()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
        let source = Source { session: Some(m.session_id.to_string()), title: None, quote: (!quote.is_empty()).then_some(quote), at: crate::memory::now() };
        let id = self.memory.store.lock().insert(kind, scope, &fact, Origin::Agent, State::Active, 0.9, Some(source));
        match id {
            Some(id) => {
                self.ui.send(Evt::Remembered { bay: self.bay, id, text: fact });
                Ok(())
            }
            None => Err(github_copilot_sdk::Error::with_message(github_copilot_sdk::ErrorKind::InvalidConfig, "Graysense declined to store this memory (it looked like a secret or was empty).")),
        }
    }
}

struct RecallTool {
    bay: BayId,
    ui: UiTx,
    memory: AgentMemory,
}

#[async_trait]
impl ToolHandler for RecallTool {
    async fn call(&self, inv: ToolInvocation) -> Result<ToolResult, github_copilot_sdk::Error> {
        if !crate::memory::sharing() {
            return Ok(ToolResult::Text("Graysense memory is turned off.".into()));
        }
        let query = inv.arguments.get("query").and_then(|v| v.as_str()).unwrap_or("").to_owned();
        let project = self.memory.project();
        let mut store = self.memory.store.lock();
        let hits = store.search(&query, Some(&project), 8);
        if hits.is_empty() {
            return Ok(ToolResult::Text("No matching notes in Graysense memory.".into()));
        }
        let entries: Vec<_> = hits.iter().map(|m| m.recalled("Looked up by Copilot")).collect();
        let text = hits
            .into_iter()
            .map(|m| if m.kind == crate::memory::Kind::Note { crate::memory::MemoryStore::note_for_agent(m) } else { format!("- ({}) {}", m.kind.label(), m.summary_with_next()) })
            .collect::<Vec<_>>()
            .join("\n");
        self.memory.history.lock().record(&mut store, &entries);
        drop(store);
        self.ui.send(Evt::Recalled { bay: self.bay, entries });
        Ok(ToolResult::Text(text))
    }
}

/// `graysense_save_note`: an agent saves something to the user's notes when asked to.
struct SaveNoteTool {
    bay: BayId,
    ui: UiTx,
    memory: AgentMemory,
}

#[async_trait]
impl ToolHandler for SaveNoteTool {
    async fn call(&self, inv: ToolInvocation) -> Result<ToolResult, github_copilot_sdk::Error> {
        if !crate::memory::enabled() {
            return Ok(ToolResult::Text("Memory is turned off in Graysense, so nothing was saved.".into()));
        }
        let text = inv.arguments.get("text").and_then(|v| v.as_str()).unwrap_or("").to_owned();
        let list = |key: &str| -> Vec<String> { inv.arguments.get(key).and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect()).unwrap_or_default() };
        let files: Vec<PathBuf> = list("files").into_iter().map(PathBuf::from).filter(|p| p.is_absolute() && p.exists()).collect();
        let links = list("links");
        let source = crate::memory::Source { session: Some(inv.session_id.to_string()), title: None, quote: None, at: crate::memory::now() };
        let saved = self.memory.store.lock().add_note(&text, &files, &links, crate::memory::Scope::Global, Some(source));
        match saved {
            Ok(id) => {
                let shown = text.lines().next().unwrap_or("").to_owned();
                self.ui.send(Evt::Remembered { bay: self.bay, id, text: shown });
                Ok(ToolResult::Text(format!("Saved to the user's Graysense notes (with {} attachment{}).", files.len() + links.len(), if files.len() + links.len() == 1 { "" } else { "s" })))
            }
            Err(e) => Ok(ToolResult::Text(format!("Not saved: {e}"))),
        }
    }
}

/// Refuses every permission request: the curator has nothing to run.
struct DenyAll;

#[async_trait]
impl PermissionHandler for DenyAll {
    async fn handle(&self, _sid: SessionId, _rid: RequestId, _data: PermissionRequestData) -> PermissionResult {
        PermissionResult::reject(Some("The Graysense memory curator cannot use tools.".to_owned()))
    }
}

/// Run one curator pass in a throwaway, tool-less session and return its JSON answer.
async fn curate(client: &Client, model: Option<String>, message: String) -> Result<String, String> {
    one_shot(client, model, crate::memory::CURATOR_PROMPT, crate::memory::curator_schema(), message).await
}

/// Look at the user's projects, then have a model sort missions into them.
async fn organize(client: &Client, model: Option<String>, ask: crate::engine::organize::Ask) -> Result<crate::engine::organize::Answer, String> {
    let asked = tokio::task::spawn_blocking(move || ask.look()).await.map_err(|e| e.to_string())?;
    let answer = one_shot(client, model, crate::engine::organize::PROMPT, crate::engine::organize::schema(), asked.message()).await?;
    asked.read(&answer)
}

/// Ask a model one question in a throwaway session that has no tools, and return its answer. The
/// answer follows `schema` (structured output). Used by the memory curator, sync's merge and the
/// mission board.
async fn one_shot(client: &Client, model: Option<String>, system: &str, schema: Value, message: String) -> Result<String, String> {
    // Keep it light and isolated: no MCP servers, skills, instructions or tools.
    let servers: Vec<String> = client.rpc().mcp().config().list().await.ok().map(|l| l.servers.keys().cloned().collect()).unwrap_or_default();
    let mut config = SessionConfig::default()
        .with_client_name(CURATOR_CLIENT)
        .with_working_directory(crate::settings::config_dir())
        .with_enable_config_discovery(false)
        .with_skip_custom_instructions(true)
        .with_enable_skills(false)
        .with_memory(github_copilot_sdk::MemoryConfiguration::disabled())
        .with_disabled_mcp_servers(servers.into_iter().chain(["github-mcp-server".to_owned()]))
        .with_available_tools(["graysense_none"])
        .with_permission_handler(Arc::new(DenyAll))
        .with_system_message(github_copilot_sdk::SystemMessageConfig::new().with_mode("replace").with_content(system));
    if let Some(model) = model {
        config = config.with_model(model);
    }
    let session = client.create_session(config).await.map_err(|e| e.to_string())?;
    let id = session.id().clone();
    let opts = github_copilot_sdk::MessageOptions::new(message).with_response_schema(schema).with_wait_timeout(std::time::Duration::from_secs(120));
    let result = session.send_and_wait(opts).await;
    let _ = session.disconnect().await;
    let _ = client.delete_session(&id).await;
    let event = result.map_err(|e| e.to_string())?.ok_or_else(|| "the model returned nothing".to_owned())?;
    Ok(event.data.get("content").and_then(|v| v.as_str()).unwrap_or_default().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use github_copilot_sdk::rpc::AccountQuotaSnapshot;

    fn snapshots(q: AccountQuotaSnapshot) -> HashMap<String, AccountQuotaSnapshot> {
        HashMap::from([("premium_interactions".to_owned(), q)])
    }

    #[test]
    fn premium_quota_reads_the_premium_snapshot() {
        let q = AccountQuotaSnapshot { entitlement_requests: 300, used_requests: 120, remaining_percentage: 60.0, reset_date: Some(String::new()), ..Default::default() };
        let info = premium_quota(&snapshots(q)).unwrap();
        assert_eq!((info.entitlement, info.used, info.unlimited, info.reset_date), (300, 120, false, None));
        assert!(premium_quota(&HashMap::new()).is_none());
        let chat = HashMap::from([("chat".to_owned(), AccountQuotaSnapshot::default())]);
        assert!(premium_quota(&chat).is_none());
    }

    #[test]
    fn premium_quota_spots_unlimited_plans() {
        let flagged = AccountQuotaSnapshot { is_unlimited_entitlement: true, ..Default::default() };
        let minus_one = AccountQuotaSnapshot { entitlement_requests: -1, remaining_percentage: 140.0, ..Default::default() };
        assert!(premium_quota(&snapshots(flagged)).unwrap().unlimited);
        let info = premium_quota(&snapshots(minus_one)).unwrap();
        assert!(info.unlimited);
        assert_eq!(info.remaining_percent, 100.0);
    }

    #[test]
    fn copilot_that_cannot_start_distinguishes_a_missing_runtime() {
        let missing = github_copilot_sdk::Error::from(github_copilot_sdk::ErrorKind::BinaryNotFound { name: "copilot-runtime.exe".into(), hint: None });
        assert_eq!(Setup::from_error(&missing).kind, "missing");
        let broken = github_copilot_sdk::Error::with_message(github_copilot_sdk::ErrorKind::Io, "pipe closed");
        assert_eq!(Setup::from_error(&broken), Setup { kind: "failed", detail: broken.to_string() });
    }

    #[test]
    fn custom_agents_and_skills_say_where_they_come_from() {
        assert_eq!(agent_from(Some(&AgentInfoSource::Plugin), Some("azure-tools".into())).as_deref(), Some("azure-tools"));
        assert_eq!(agent_from(Some(&AgentInfoSource::Plugin), None).as_deref(), Some("plugin"));
        assert_eq!(agent_from(Some(&AgentInfoSource::Project), None).as_deref(), Some("repository"));
        assert_eq!(agent_from(Some(&AgentInfoSource::User), None).as_deref(), Some("your config"));
        assert_eq!(agent_from(None, None), None);
        assert_eq!(agent_from(Some(&AgentInfoSource::Unknown), Some("figma".into())).as_deref(), Some("figma"));
        assert_eq!(skill_from(&SkillSource::Plugin, Some("release-helper".into()), None).as_deref(), Some("release-helper"));
        assert_eq!(skill_from(&SkillSource::PersonalCopilot, None, None).as_deref(), Some("your config"));
        assert_eq!(skill_from(&SkillSource::Builtin, None, None).as_deref(), Some("built in"));
        assert_eq!(skill_from(&SkillSource::Mcp, None, Some("docs-search")).as_deref(), Some("docs-search"));
        assert_eq!(skill_from(&SkillSource::Unknown, None, None), None);
    }
}