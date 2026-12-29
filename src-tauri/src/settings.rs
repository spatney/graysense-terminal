use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

/// The saved preference. Each display resolves System to one of the two palettes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ThemeId {
    System,
    #[serde(alias = "Carbon", alias = "Slate")]
    Graphite,
    Paper,
}

impl ThemeId {
    pub const ALL: [Self; 3] = [Self::System, Self::Graphite, Self::Paper];
}

/// `%APPDATA%\Graysense` (created on first use). `GRAYSENSE_CONFIG_DIR` points Graysense at
/// another profile (e.g. for tests), leaving the user's own untouched.
pub fn config_dir() -> PathBuf {
    let dir = std::env::var_os("GRAYSENSE_CONFIG_DIR")
        .filter(|d| !d.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| dirs::config_dir().unwrap_or_else(std::env::temp_dir).join("Graysense"));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// `~\Graysense\Sessions`: where new sessions get their own folders unless the user picks another.
pub fn default_sessions_root() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")).join("Graysense").join("Sessions")
}

/// Pages that show in the main area in place of the sessions (Sessions: the sidebar's list). Mcp,
/// Plugins, Prompts and Skills are the tabs of one page, Customize.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum SidePanel {
    Missions,
    Sessions,
    Memory,
    Mcp,
    Plugins,
    Prompts,
    Skills,
    Settings,
}

impl SidePanel {
    /// One of Customize's tabs.
    pub fn customize(self) -> bool {
        matches!(self, SidePanel::Mcp | SidePanel::Plugins | SidePanel::Prompts | SidePanel::Skills)
    }

    /// The page it shows: Customize's tabs are one page.
    pub fn page(p: Option<SidePanel>) -> Option<SidePanel> {
        p.map(|p| if p.customize() { SidePanel::Mcp } else { p })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum LayoutMode {
    Auto,
    Focus,
    Columns,
    Rows,
}


#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub theme: ThemeId,
    pub term_font_size: f32,
    /// The page open in the main area (settings, memory…), if any. Not kept: the app opens to the
    /// sessions.
    #[serde(skip)]
    pub side_panel: Option<SidePanel>,
    /// The sidebar shows as a narrow rail of icons.
    pub sidebar_collapsed: bool,
    pub sidebar_width: f32,
    pub show_cli_sessions: bool,
    pub layout: LayoutMode,
    pub recent_dirs: Vec<String>,
    pub default_model: Option<String>,
    /// Thinking effort new agents start with (None: each model's own default).
    pub default_effort: Option<String>,
    /// Context window tier new agents start with on models that offer it (None: each model's usual window).
    pub default_context: Option<String>,
    /// New sessions approve all tool calls unless the user switches it off for that session.
    pub default_auto_approve: bool,
    /// Record the files agents change, so undoing a turn can restore them too.
    pub track_file_changes: bool,
    /// Custom shell program for terminal bays (defaults to pwsh, then powershell).
    pub shell: Option<String>,
    pub show_reasoning: bool,
    /// Reveal streaming answers smoothly instead of a chunk at a time.
    pub smooth_streaming: bool,
    /// Size of the text in conversations: one of [`CHAT_TEXT`].
    pub chat_text: String,
    /// Now and then, a tip under the message box about something not used yet.
    pub show_tips: bool,
    /// The terminal cursor blinks.
    pub cursor_blink: bool,
    /// PowerShell and Command Prompt say their folder and mark each command (and its exit code).
    pub shell_integration: bool,
    /// CPU and memory use at the foot of the sidebar.
    pub perf_hud: bool,
    /// Windows notifications when an agent finishes or needs the user while Graysense is in the background.
    pub desktop_notifications: bool,
    /// Interface zoom (1 = 100%).
    pub zoom: f32,
    /// A key that brings Graysense to the front from any app ("Ctrl+Alt+Space"), if any.
    pub summon_key: Option<String>,
    pub memory: MemorySettings,
    /// Copilot files and tags the missions agents add, and finds the ones that are the same work.
    pub organize_missions: bool,
    /// Folder that holds each session's own folder (`None` = `~\Graysense\Sessions`).
    pub sessions_root: Option<String>,
    /// New sessions get their own folder under the sessions folder (otherwise the last folder used).
    pub session_folders: bool,
    /// Installed copies download new versions in the background and install them on restart.
    pub auto_update: bool,
    /// The installed version that last ran, to tell the user when it has been updated.
    pub last_version: Option<String>,
}

/// Memory controls. `enabled = false` stops both learning and using memories.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct MemorySettings {
    pub enabled: bool,
    /// Learn from conversations in the background.
    pub learn: bool,
    /// Give new agents the relevant memories.
    pub inject: bool,
    /// Put every learned memory in the inbox instead of auto-saving confident ones.
    pub review_all: bool,
    /// Model for the background curator (`None` = the cheapest available).
    pub model: Option<String>,
    /// Merge memories that say the same thing, about once a week.
    pub tidy: bool,
    /// Projects (memory keys) Graysense doesn't learn from. Their memories are still shared.
    pub no_learn: Vec<String>,
}

impl Default for MemorySettings {
    fn default() -> Self {
        Self { enabled: true, learn: true, inject: true, review_all: false, model: None, tidy: true, no_learn: Vec::new() }
    }
}

impl MemorySettings {
    pub fn learning(&self) -> bool {
        self.enabled && self.learn
    }

    /// Whether conversations in a project (its memory key) may be learned from.
    pub fn learns_in(&self, project: &str) -> bool {
        !self.no_learn.iter().any(|k| k == project)
    }

    /// Confidence at which learned memories are saved without review.
    pub fn auto_accept(&self) -> Option<f32> {
        (!self.review_all).then_some(0.85)
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: ThemeId::System,
            term_font_size: 13.5,
            side_panel: None,
            sidebar_collapsed: false,
            sidebar_width: 264.0,
            show_cli_sessions: false,
            layout: LayoutMode::Auto,
            recent_dirs: Vec::new(),
            default_model: None,
            default_effort: None,
            default_context: None,
            default_auto_approve: false,
            track_file_changes: true,
            shell: None,
            show_reasoning: true,
            smooth_streaming: true,
            chat_text: "default".into(),
            show_tips: true,
            cursor_blink: true,
            shell_integration: true,
            perf_hud: true,
            desktop_notifications: true,
            zoom: 1.0,
            summon_key: None,
            memory: MemorySettings::default(),
            organize_missions: true,
            sessions_root: None,
            session_folders: true,
            auto_update: true,
            last_version: None,
        }
    }
}

/// `settings.json`. A version before 0.17 would take one that names System for damaged, and start
/// afresh: it's said beside a theme they know.
#[derive(Serialize, Deserialize)]
struct Saved {
    #[serde(flatten)]
    settings: Settings,
    /// None: one of those versions saved it.
    #[serde(default)]
    theme_system: Option<bool>,
}

impl Saved {
    fn new(settings: &Settings) -> Self {
        let mut settings = settings.clone();
        let system = settings.theme == ThemeId::System;
        if system {
            settings.theme = ThemeId::Graphite;
        }
        Self { settings, theme_system: Some(system) }
    }

    /// Graphite was the default before 0.17, saved as if it were a choice: it becomes the new one,
    /// once. Paper was always a choice.
    fn open(self) -> Settings {
        let mut settings = self.settings;
        if self.theme_system.unwrap_or(settings.theme == ThemeId::Graphite) {
            settings.theme = ThemeId::System;
        }
        settings
    }
}

impl Settings {
    fn path() -> PathBuf {
        config_dir().join("settings.json")
    }

    pub fn load() -> Self {
        read_json_backed(&Self::path()).map(Saved::open).unwrap_or_default()
    }

    pub fn save(&self) -> bool {
        write_json_backed(&Self::path(), &Saved::new(self)).is_ok()
    }

    pub fn push_recent_dir(&mut self, dir: &Path) {
        let s = dir.display().to_string();
        self.recent_dirs.retain(|d| !d.eq_ignore_ascii_case(&s));
        self.recent_dirs.insert(0, s);
        self.recent_dirs.truncate(12);
    }

    /// Drop `dir` from the recent folders. Returns whether it was there.
    pub fn forget_recent_dir(&mut self, dir: &Path) -> bool {
        let s = dir.display().to_string();
        let before = self.recent_dirs.len();
        self.recent_dirs.retain(|d| !d.eq_ignore_ascii_case(&s));
        self.recent_dirs.len() != before
    }

    pub fn default_dir(&self) -> PathBuf {
        self.recent_dirs
            .iter()
            .map(PathBuf::from)
            .find(|p| crate::sight::at(p).is_dir)
            .or_else(dirs::home_dir)
            .unwrap_or_else(|| PathBuf::from("."))
    }

    pub fn sessions_root(&self) -> PathBuf {
        self.sessions_root.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(PathBuf::from).unwrap_or_else(default_sessions_root)
    }

    /// Every setting an agent can change, with its current value and what it accepts
    /// (the `graysense_settings` tool's `get`).
    pub fn describe(&self, models: &[String]) -> Value {
        let mut out = Map::new();
        let mut add = |key: &str, value: Value, accepts: Value, about: &str| {
            out.insert(key.to_owned(), json!({ "value": value, "accepts": accepts, "description": about, "asks_user": !SAFE_KEYS.contains(&key) }));
        };
        let model_choice = json!({ "one_of": models, "or": "null for the default" });
        add("theme", json!(theme_key(self.theme)), json!(ThemeId::ALL.map(theme_key)), "Color theme: System (follow the device), Graphite (dark) or Paper (light).");
        add("terminal_font_size", json!(self.term_font_size), json!("number from 9 to 28"), "Font size of terminals, in points.");
        add("layout", json!(layout_key(self.layout)), json!(["grid", "focus", "columns", "rows"]), "How sessions shown side by side are arranged.");
        add("side_panel", json!(self.side_panel.map(panel_key).unwrap_or("hidden")), json!(PANELS), "Which page shows in the main area in place of the sessions (hidden: none). mcp, plugins, prompts and skills (custom agents and skills) are the tabs of the Customize page; customize opens it. sessions shows the sessions list in the sidebar.");
        add("sidebar_collapsed", json!(self.sidebar_collapsed), json!("boolean"), "Shrink the sidebar (the sessions list) to a narrow rail of icons.");
        add("sidebar_width", json!(self.sidebar_width), json!("number from 200 to 420"), "Sidebar width, in points.");
        add("show_cli_sessions", json!(self.show_cli_sessions), json!("boolean"), "Include Copilot CLI sessions in the sidebar history. Open and pinned sessions always appear.");
        add("show_reasoning", json!(self.show_reasoning), json!("boolean"), "Show agents' reasoning in transcripts.");
        add("smooth_streaming", json!(self.smooth_streaming), json!("boolean"), "Reveal agents' answers smoothly as they stream in, instead of a chunk at a time.");
        add("chat_text", json!(self.chat_text), json!(CHAT_TEXT), "Size of the text in conversations (answers, the user's messages and the message box): compact is 14px, default 15px, large 16px.");
        add("show_tips", json!(self.show_tips), json!("boolean"), "Now and then, show a tip under the message box about a feature the user hasn't used yet.");
        add("cursor_blink", json!(self.cursor_blink), json!("boolean"), "Blink the terminal cursor.");
        add("shell_integration", json!(self.shell_integration), json!("boolean"), "New terminals running PowerShell or Command Prompt tell Graysense their folder and mark each command with its exit code (for jumping between commands, sending output to agents and fixing failures).");
        add("performance_hud", json!(self.perf_hud), json!("boolean"), "Show CPU and memory use, and how quickly Graysense keeps up with its agents, at the foot of the sidebar.");
        add("desktop_notifications", json!(self.desktop_notifications), json!("boolean"), "Show a Windows notification when an agent finishes or needs the user while Graysense is in the background.");
        add("zoom", json!(self.zoom), json!("number from 0.7 to 1.6"), "Interface zoom (1 = 100%).");
        add("summon_key", json!(self.summon_key), json!("a key with a modifier, like Ctrl+Alt+Space, or null for none"), "A key that brings Graysense to the front from any app (and sends it back when pressed again).");
        add("default_model", json!(self.default_model), model_choice.clone(), "Model new agents start with.");
        add("default_effort", json!(self.default_effort), json!({ "one_of": EFFORTS, "or": "null for each model's default" }), "How hard new agents think (reasoning effort). Models that don't offer the level use their default.");
        add("default_context", json!(self.default_context), json!({ "one_of": CONTEXT_TIERS, "or": "null for each model's usual window" }), "Context window new agents start with: \"default\" (standard) or \"long_context\" (larger, e.g. 1M tokens; can cost more per token). Models with one size ignore it.");
        add("default_auto_approve", json!(self.default_auto_approve), json!("boolean"), "Approve all tool calls in new sessions without asking, including commands and file changes. Existing and resumed sessions are unchanged; each new session can override this.");
        add("track_file_changes", json!(self.track_file_changes), json!("boolean"), "Record the files agents change, so undoing a turn can restore them too. Applies to sessions started or resumed after the change.");
        add("shell", json!(self.shell), json!("a shell id (pwsh, powershell, cmd, git-bash, wsl), a program or command line, or null for the default"), "Shell that new terminals run.");
        add("sessions_folder", json!(self.sessions_root().display().to_string()), json!("absolute folder path, or null for ~\\Graysense\\Sessions"), "Where new sessions get their own folders.");
        add("session_folders", json!(self.session_folders), json!("boolean"), "Give every new session its own folder inside sessions_folder.");
        add("auto_update", json!(self.auto_update), json!("boolean"), "Download Graysense updates in the background; they install on restart or when Graysense closes.");
        add("organize_missions", json!(self.organize_missions), json!("boolean"), "After agents add missions, Copilot (memory.learning_model) files them under their project, tags them and suggests combining the ones that are the same work.");
        add("memory.enabled", json!(self.memory.enabled), json!("boolean"), "Master switch for Graysense memory.");
        add("memory.learn", json!(self.memory.learn), json!("boolean"), "Learn from conversations in the background.");
        add("memory.share", json!(self.memory.inject), json!("boolean"), "Share relevant memories with agents.");
        add("memory.review_all", json!(self.memory.review_all), json!("boolean"), "Ask the user before saving anything learned.");
        add("memory.learning_model", json!(self.memory.model), model_choice, "Model the memory curator uses (null = lowest cost).");
        add("memory.tidy", json!(self.memory.tidy), json!("boolean"), "Merge memories that say the same thing, about once a week (while learning is on).");
        add(
            "memory.no_learn_projects",
            json!(self.memory.no_learn),
            json!("list of project folders (git roots); [] for none"),
            "Projects Graysense doesn't learn from: nothing said there is learned or saved as a memory, and no approval rules are learned. Memories are still shared there.",
        );
        Value::Object(out)
    }

    /// Every setting's current value, under the keys `apply_patch` takes (what the UI shows).
    pub fn values(&self) -> Value {
        let described = self.describe(&[]);
        let mut out = Map::new();
        if let Some(all) = described.as_object() {
            for (key, d) in all {
                out.insert(key.clone(), d.get("value").cloned().unwrap_or(Value::Null));
            }
        }
        Value::Object(out)
    }

    /// The preferences sync carries, under the keys `apply_patch` takes.
    pub fn synced_values(&self) -> BTreeMap<String, Value> {
        let all = self.values();
        let mut synced: BTreeMap<String, Value> = SYNCED_KEYS.iter().filter_map(|k| all.get(*k).map(|v| ((*k).to_owned(), v.clone()))).collect();
        // Versions before 0.17 don't know System. The theme there stays theirs to pick.
        let system = self.theme == ThemeId::System;
        if system {
            synced.remove("theme");
        }
        synced.insert(FOLLOW_DEVICE.into(), json!(system));
        synced
    }

    /// Apply preferences that came from another PC, one by one: a model this account doesn't
    /// offer must not stop the theme from changing. Returns what changed.
    pub fn apply_synced(&mut self, changes: &BTreeMap<String, Value>, models: &[String]) -> Vec<String> {
        let mut done = Vec::new();
        let mut changes = changes.clone();
        match changes.remove(FOLLOW_DEVICE).and_then(|v| v.as_bool()) {
            Some(true) => {
                changes.insert("theme".into(), json!(theme_key(ThemeId::System)));
            }
            Some(false) if self.theme == ThemeId::System => {
                changes.entry("theme".into()).or_insert_with(|| json!(theme_key(ThemeId::Graphite)));
            }
            _ => {}
        }
        for (key, value) in changes.iter().filter(|(k, _)| SYNCED_KEYS.contains(&k.as_str())) {
            let mut one = Map::new();
            one.insert(key.clone(), value.clone());
            if let Ok(mut applied) = self.apply_patch(&one, models) {
                done.append(&mut applied);
            }
        }
        done
    }

    /// Apply `{key: value}` changes from an agent, all or nothing. Returns what changed.
    pub fn apply_patch(&mut self, changes: &Map<String, Value>, models: &[String]) -> Result<Vec<String>, String> {
        let mut next = self.clone();
        let mut done = Vec::new();
        for (key, v) in changes {
            let bad = || format!("Invalid value for {key}: {v}. Call graysense_settings with action \"get\" to see what it accepts.");
            let text = || v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned).ok_or_else(bad);
            let flag = || v.as_bool().ok_or_else(bad);
            let number = |lo: f64, hi: f64| v.as_f64().filter(|n| (lo..=hi).contains(n)).map(|n| n as f32).ok_or_else(bad);
            let model = || -> Result<Option<String>, String> {
                if v.is_null() {
                    return Ok(None);
                }
                let m = text()?;
                if !models.is_empty() && !models.contains(&m) {
                    return Err(format!("Unknown model {m}. Available: {}", models.join(", ")));
                }
                Ok(Some(m))
            };
            match key.as_str() {
                "theme" => next.theme = v.as_str().and_then(parse_theme).ok_or_else(bad)?,
                "terminal_font_size" => next.term_font_size = number(9.0, 28.0)?,
                "layout" => next.layout = v.as_str().and_then(parse_layout).ok_or_else(bad)?,
                "side_panel" => match if v.is_null() { None } else { parse_panel(&text()?).ok_or_else(bad)? } {
                    // The sessions are the sidebar's list: showing them shows it.
                    Some(SidePanel::Sessions) => {
                        next.side_panel = None;
                        next.sidebar_collapsed = false;
                    }
                    page => next.side_panel = page,
                },
                "sidebar_collapsed" => next.sidebar_collapsed = flag()?,
                "sidebar_width" => next.sidebar_width = number(200.0, 420.0)?,
                "show_cli_sessions" => next.show_cli_sessions = flag()?,
                "show_reasoning" => next.show_reasoning = flag()?,
                "smooth_streaming" => next.smooth_streaming = flag()?,
                "chat_text" => next.chat_text = Some(text()?.to_ascii_lowercase()).filter(|t| CHAT_TEXT.contains(&t.as_str())).ok_or_else(bad)?,
                "show_tips" => next.show_tips = flag()?,
                "cursor_blink" => next.cursor_blink = flag()?,
                "shell_integration" => next.shell_integration = flag()?,
                "zoom" => next.zoom = number(0.7, 1.6)?,
                "summon_key" => next.summon_key = if v.is_null() { None } else { Some(text().ok().filter(|k| crate::summon::valid(k)).ok_or_else(bad)?) },
                "performance_hud" => next.perf_hud = flag()?,
                "desktop_notifications" => next.desktop_notifications = flag()?,
                "default_model" => next.default_model = model()?,
                "default_auto_approve" => next.default_auto_approve = flag()?,
                "track_file_changes" => next.track_file_changes = flag()?,
                "default_effort" => {
                    next.default_effort = if v.is_null() {
                        None
                    } else {
                        let e = text()?.to_ascii_lowercase();
                        Some(EFFORTS.contains(&e.as_str()).then_some(e).ok_or_else(bad)?)
                    }
                }
                "default_context" => {
                    next.default_context = if v.is_null() {
                        None
                    } else {
                        let t = text()?.to_ascii_lowercase();
                        Some(CONTEXT_TIERS.contains(&t.as_str()).then_some(t).ok_or_else(bad)?)
                    }
                }
                "shell" => next.shell = if v.is_null() { None } else { Some(text()?) },
                "sessions_folder" => {
                    next.sessions_root = if v.is_null() {
                        None
                    } else {
                        let p = text()?;
                        if !Path::new(&p).is_absolute() || Path::new(&p).is_file() {
                            return Err("sessions_folder must be an absolute path to a folder".into());
                        }
                        Some(p)
                    }
                }
                "session_folders" => next.session_folders = flag()?,
                "auto_update" => next.auto_update = flag()?,
                "organize_missions" => next.organize_missions = flag()?,
                "memory.enabled" => next.memory.enabled = flag()?,
                "memory.learn" => next.memory.learn = flag()?,
                "memory.share" => next.memory.inject = flag()?,
                "memory.review_all" => next.memory.review_all = flag()?,
                "memory.learning_model" => next.memory.model = model()?,
                "memory.tidy" => next.memory.tidy = flag()?,
                "memory.no_learn_projects" => {
                    let items = if v.is_null() { &[][..] } else { v.as_array().ok_or_else(bad)?.as_slice() };
                    let mut keys: Vec<String> = Vec::new();
                    for item in items {
                        let dir = item.as_str().map(str::trim).filter(|s| !s.is_empty()).ok_or_else(bad)?;
                        let key = crate::memory::project_key(Path::new(dir));
                        if !keys.contains(&key) {
                            keys.push(key);
                        }
                    }
                    next.memory.no_learn = keys;
                }
                other => return Err(format!("Unknown setting “{other}”. Call graysense_settings with action \"get\" to list them.")),
            }
            done.push(format!("{key} → {}", if v.is_null() { "default".to_owned() } else { v.to_string().trim_matches('"').to_owned() }));
        }
        *self = next;
        Ok(done)
    }
}

/// Reasoning effort levels, least to most (models offer some of them).
pub const EFFORTS: [&str; 6] = ["minimal", "low", "medium", "high", "xhigh", "max"];

/// Context window tiers: the standard window and the long one some models offer.
pub const CONTEXT_TIERS: [&str; 2] = ["default", "long_context"];

/// Sizes of the text in conversations (14, 15 and 16px).
pub const CHAT_TEXT: [&str; 3] = ["compact", "default", "large"];

/// Settings an agent may change without asking: appearance and layout only.
pub const SAFE_KEYS: &[&str] = &["theme", "terminal_font_size", "layout", "side_panel", "sidebar_collapsed", "sidebar_width", "show_cli_sessions", "show_reasoning", "smooth_streaming", "chat_text", "show_tips", "cursor_blink", "shell_integration", "performance_hud", "desktop_notifications", "zoom"];

/// How sync says the theme is System (see [`Settings::synced_values`]).
pub const FOLLOW_DEVICE: &str = "theme_system";

/// Preferences that make sense on any PC, which sync carries. Not what's about one PC (folders,
/// shell, window, zoom, updates), and nothing that changes what agents may do without asking
/// (`default_auto_approve`) or what program runs (`shell`): a repository must never be able to
/// switch those on.
pub const SYNCED_KEYS: &[&str] = &[
    "theme",
    FOLLOW_DEVICE,
    "layout",
    "show_reasoning",
    "smooth_streaming",
    "show_tips",
    "cursor_blink",
    "shell_integration",
    "desktop_notifications",
    "default_model",
    "default_effort",
    "default_context",
    "organize_missions",
    "memory.learn",
    "memory.share",
    "memory.review_all",
    "memory.learning_model",
    "memory.tidy",
];

const PANELS: [&str; 10] = ["missions", "sessions", "memory", "customize", "mcp", "plugins", "prompts", "skills", "settings", "hidden"];

fn theme_key(t: ThemeId) -> &'static str {
    match t {
        ThemeId::System => "system",
        ThemeId::Graphite => "graphite",
        ThemeId::Paper => "paper",
    }
}

fn parse_theme(s: &str) -> Option<ThemeId> {
    match s.trim().to_ascii_lowercase().as_str() {
        // Synced preferences from older versions can still name either retired dark theme.
        "dark" | "carbon" | "slate" => Some(ThemeId::Graphite),
        "light" => Some(ThemeId::Paper),
        key => ThemeId::ALL.into_iter().find(|t| theme_key(*t) == key),
    }
}

pub fn layout_key(l: LayoutMode) -> &'static str {
    match l {
        LayoutMode::Auto => "grid",
        LayoutMode::Focus => "focus",
        LayoutMode::Columns => "columns",
        LayoutMode::Rows => "rows",
    }
}

pub fn parse_layout(s: &str) -> Option<LayoutMode> {
    [LayoutMode::Auto, LayoutMode::Focus, LayoutMode::Columns, LayoutMode::Rows].into_iter().find(|l| layout_key(*l).eq_ignore_ascii_case(s.trim()))
}

fn panel_key(p: SidePanel) -> &'static str {
    match p {
        SidePanel::Missions => "missions",
        SidePanel::Sessions => "sessions",
        SidePanel::Memory => "memory",
        SidePanel::Mcp => "mcp",
        SidePanel::Plugins => "plugins",
        SidePanel::Prompts => "prompts",
        SidePanel::Skills => "skills",
        SidePanel::Settings => "settings",
    }
}

/// `Some(None)` = hide the panel. `customize` opens Customize at its first tab.
fn parse_panel(s: &str) -> Option<Option<SidePanel>> {
    let s = s.to_ascii_lowercase();
    if s == "hidden" || s == "none" {
        return Some(None);
    }
    if s == "customize" {
        return Some(Some(SidePanel::Mcp));
    }
    [SidePanel::Missions, SidePanel::Sessions, SidePanel::Memory, SidePanel::Mcp, SidePanel::Plugins, SidePanel::Prompts, SidePanel::Skills, SidePanel::Settings].into_iter().find(|p| panel_key(*p) == s).map(Some)
}

// ------------------------------------------------------------------ state files

/// A state file that couldn't be loaded or saved, for the user to hear about.
pub struct FileProblem {
    pub text: String,
    /// The file to show (a damaged one is shown where it was moved aside).
    pub path: PathBuf,
}

static FILE_PROBLEMS: std::sync::Mutex<Vec<FileProblem>> = std::sync::Mutex::new(Vec::new());
/// Files that are there but couldn't be read (nor moved aside): never written over this run.
static PROTECTED: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());
/// Files whose last save failed (so a failure that persists is reported once).
static FAILING: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());

/// A backup is refreshed when it's older than this, so a damaged file loses little.
const BACKUP_EVERY: std::time::Duration = std::time::Duration::from_secs(15 * 60);

fn locked<T>(m: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Problems found reading or saving state files since the last call.
pub fn take_file_problems() -> Vec<FileProblem> {
    std::mem::take(&mut *locked(&FILE_PROBLEMS))
}

/// Problems with files wait to be shown.
pub fn has_file_problems() -> bool {
    !locked(&FILE_PROBLEMS).is_empty()
}

fn report(text: String, path: PathBuf) {
    tracing::warn!("{text}");
    locked(&FILE_PROBLEMS).push(FileProblem { text, path });
}

fn is_protected(path: &Path) -> bool {
    locked(&PROTECTED).iter().any(|p| p == path)
}

/// What a state file holds, for messages ("Your memories and notes couldn't be read").
fn file_label(path: &Path) -> String {
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    match name.as_str() {
        "settings.json" => "Your settings".into(),
        "memory.json" => "Your memories and notes".into(),
        "missions.json" => "Your missions".into(),
        "sessions.json" => "The list of sessions".into(),
        "workspace.json" => "The sessions and terminals that were open".into(),
        "sync.json" => "The sync setup".into(),
        "memory-queue.json" => "Conversations waiting to be read for memories".into(),
        _ => name,
    }
}

fn backup_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".bak");
    path.with_file_name(name)
}

/// Another program (an antivirus, a sync client) can hold a file for a moment: try a few times.
fn retrying<T>(mut op: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    let mut tries = 0;
    loop {
        match op() {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound && tries < 3 => {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(25 * tries));
            }
            r => return r,
        }
    }
}

fn parse<T: for<'de> Deserialize<'de>>(bytes: &[u8]) -> serde_json::Result<T> {
    // Notepad and other editors can save a byte order mark, which JSON doesn't allow.
    serde_json::from_slice(bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes))
}

/// Read a JSON state file; a missing one is `None`. One that's there but can't be used is never
/// lost: a damaged file is moved aside (`memory.corrupt-<time>.json`), one that can't be read is
/// never written over this run, and the user hears about it (see [`take_file_problems`]).
pub fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    load_json(path, false)
}

/// [`read_json`] for a file saved with [`write_json_backed`]: a damaged file falls back on its backup.
pub fn read_json_backed<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    load_json(path, true)
}

fn load_json<T: for<'de> Deserialize<'de>>(path: &Path, backed: bool) -> Option<T> {
    let label = file_label(path);
    let backup = || if backed { std::fs::read(backup_path(path)).ok().and_then(|b| parse::<T>(&b).ok()) } else { None };
    let bytes = match retrying(|| std::fs::read(path)) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => {
            locked(&PROTECTED).push(path.to_owned());
            let restored = backup();
            let then = if restored.is_some() { "Graysense is using its backup for now, and" } else { "Graysense" };
            report(format!("{label} couldn't be read ({e}). {then} won't save over the file until it restarts."), path.to_owned());
            return restored;
        }
    };
    let err = match parse(&bytes) {
        Ok(v) => return Some(v),
        Err(e) => e,
    };
    tracing::warn!("failed to parse {}: {err}", path.display());
    let restored = backup();
    let stem = path.file_stem().unwrap_or_default().to_string_lossy().to_string();
    let aside = path.with_file_name(format!("{stem}.corrupt-{}.json", chrono::Local::now().format("%Y%m%d-%H%M%S")));
    let start = if restored.is_some() { "Graysense restored its last backup" } else { "Graysense started fresh" };
    if std::fs::rename(path, &aside).is_ok() {
        let kept = aside.file_name().unwrap_or_default().to_string_lossy().to_string();
        report(format!("{label} couldn't be read: the file is damaged. {start} and kept the damaged file as {kept}."), aside);
    } else {
        locked(&PROTECTED).push(path.to_owned());
        report(format!("{label} couldn't be read: the file is damaged. {start} and won't save over the file until it restarts."), path.to_owned());
    }
    restored
}

/// Save a state file so it's never half-written: write a temp file, flush it to the disk, then
/// replace the old one. A failure is reported once (until a save works again).
pub fn write_json<T: Serialize>(path: &Path, value: &T) -> std::io::Result<()> {
    if is_protected(path) {
        return Err(std::io::Error::other(format!("{} couldn't be read, so it's left as it is", path.display())));
    }
    let result = write_now(path, value);
    let mut failing = locked(&FAILING);
    let known = failing.iter().position(|p| p == path);
    match (&result, known) {
        (Ok(()), Some(i)) => {
            failing.swap_remove(i);
        }
        (Err(e), None) => {
            failing.push(path.to_owned());
            drop(failing);
            report(format!("{} couldn't be saved ({e}). Graysense keeps trying.", file_label(path)), path.to_owned());
        }
        _ => {}
    }
    result
}

fn write_now<T: Serialize>(path: &Path, value: &T) -> std::io::Result<()> {
    use std::io::Write;
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let text = serde_json::to_vec_pretty(value).map_err(std::io::Error::other)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{}-{}.tmp", std::process::id(), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    let tmp = path.with_file_name(name);
    let written = (|| {
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(&text)?;
        file.sync_all()?;
        drop(file);
        retrying(|| std::fs::rename(&tmp, path))
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written
}

/// [`write_json`], keeping a backup of the file (refreshed now and then) for
/// [`read_json_backed`] to fall back on.
pub fn write_json_backed<T: Serialize>(path: &Path, value: &T) -> std::io::Result<()> {
    let bak = backup_path(path);
    let stale = std::fs::metadata(&bak).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_none_or(|age| age > BACKUP_EVERY);
    if stale && !is_protected(path) && path.exists() {
        let _ = std::fs::copy(path, &bak);
    }
    write_json(path, value)
}

/// `path` with the home folder shortened to "~" (e.g. "~\code\app").
pub fn short_path(path: &Path) -> String {
    shorten_home(path, dirs::home_dir().as_deref())
}

fn shorten_home(path: &Path, home: Option<&Path>) -> String {
    let path = path.to_string_lossy().replace('/', "\\");
    if let Some(home) = home {
        let home = home.to_string_lossy().replace('/', "\\");
        let home = home.trim_end_matches('\\');
        // Only at a folder boundary ("C:\Users\Meg" isn't inside "C:\Users\Me"), and `get`
        // keeps the cut on a char boundary.
        if !home.is_empty()
            && let Some(rest) = path.get(home.len()..)
            && path[..home.len()].eq_ignore_ascii_case(home)
            && (rest.is_empty() || rest.starts_with('\\'))
        {
            return format!("~{rest}");
        }
    }
    path
}

pub fn dir_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_auto_approve_is_opt_in_and_persists() {
        let mut settings: Settings = serde_json::from_value(json!({})).unwrap();
        assert!(!settings.default_auto_approve);
        assert_eq!(settings.describe(&[])["default_auto_approve"]["asks_user"], true);

        let changes = json!({ "default_auto_approve": true });
        settings.apply_patch(changes.as_object().unwrap(), &[]).unwrap();
        let mut restored: Settings = serde_json::from_str(&serde_json::to_string(&settings).unwrap()).unwrap();
        assert!(restored.default_auto_approve);
        assert_eq!(restored.values()["default_auto_approve"], true);

        let changes = json!({ "default_auto_approve": false });
        restored.apply_patch(changes.as_object().unwrap(), &[]).unwrap();
        assert!(!restored.default_auto_approve);
    }

    #[test]
    fn invalid_default_auto_approve_does_not_apply_other_changes() {
        let mut settings = Settings::default();
        let changes = json!({ "default_auto_approve": "true", "cursor_blink": false });
        assert!(settings.apply_patch(changes.as_object().unwrap(), &[]).is_err());
        assert!(!settings.default_auto_approve);
        assert!(settings.cursor_blink);
    }

    #[test]
    fn the_default_context_window_takes_a_tier_or_null() {
        let mut settings = Settings::default();
        settings.apply_patch(json!({ "default_context": "long_context" }).as_object().unwrap(), &[]).unwrap();
        assert_eq!(settings.values()["default_context"], "long_context");
        // A size isn't a tier: each model's windows have their own sizes.
        assert!(settings.apply_patch(json!({ "default_context": "1M" }).as_object().unwrap(), &[]).is_err());
        settings.apply_patch(json!({ "default_context": null }).as_object().unwrap(), &[]).unwrap();
        assert_eq!(settings.default_context, None);
    }

    #[test]
    fn chat_text_takes_one_of_its_sizes_and_stays_on_this_pc() {
        let mut settings: Settings = serde_json::from_value(json!({})).unwrap();
        assert_eq!(settings.values()["chat_text"], "default");
        settings.apply_patch(json!({ "chat_text": "Large" }).as_object().unwrap(), &[]).unwrap();
        assert_eq!(settings.values()["chat_text"], "large");
        assert!(settings.apply_patch(json!({ "chat_text": "16px" }).as_object().unwrap(), &[]).is_err());
        assert_eq!(settings.describe(&[])["chat_text"]["asks_user"], false);
        // Like zoom, it suits one PC's screen.
        assert!(!settings.synced_values().contains_key("chat_text"));
    }

    #[test]
    fn system_theme_is_the_default_and_syncs_as_a_preference() {
        let mut settings: Settings = serde_json::from_value(json!({ "sidebar_width": 305 })).unwrap();
        assert_eq!(settings.values()["theme"], "system");
        assert_eq!(settings.describe(&[])["theme"]["accepts"], json!(["system", "graphite", "paper"]));
        settings.apply_patch(json!({ "theme": "dark" }).as_object().unwrap(), &[]).unwrap();
        let mut restored: Settings = serde_json::from_value(serde_json::to_value(&settings).unwrap()).unwrap();
        assert_eq!(restored.theme, ThemeId::Graphite);
        settings.apply_patch(json!({ "theme": "system" }).as_object().unwrap(), &[]).unwrap();
        restored.apply_synced(&settings.synced_values(), &[]);
        assert_eq!((restored.theme, restored.sidebar_width), (ThemeId::System, 305.0));
    }

    #[test]
    fn graphite_saved_before_it_was_a_choice_becomes_system_once() {
        let opened = |saved: Value| serde_json::from_value::<Saved>(saved).unwrap().open();
        assert_eq!(opened(json!({ "theme": "Slate" })).theme, ThemeId::System);
        assert_eq!(opened(json!({ "theme": "Paper" })).theme, ThemeId::Paper);
        let mut s = opened(json!({ "theme": "Graphite", "sidebar_width": 305 }));
        assert_eq!((s.theme, s.sidebar_width), (ThemeId::System, 305.0));
        // Versions that don't know System can still read the file.
        let saved = serde_json::to_value(Saved::new(&s)).unwrap();
        assert_eq!((&saved["theme"], &saved["sidebar_width"]), (&json!("Graphite"), &json!(305.0)));
        assert_eq!(opened(saved).theme, ThemeId::System);
        // Picked since, Graphite stays.
        s.apply_patch(json!({ "theme": "graphite" }).as_object().unwrap(), &[]).unwrap();
        assert_eq!(opened(serde_json::to_value(Saved::new(&s)).unwrap()).theme, ThemeId::Graphite);
    }

    /// A PC and what it last synced.
    struct Pc {
        settings: Settings,
        base: BTreeMap<String, String>,
    }

    type Repo = BTreeMap<String, Value>;

    impl Pc {
        fn fresh() -> Self {
            Self { settings: Settings::default(), base: BTreeMap::new() }
        }

        fn pick(&mut self, theme: &str) {
            self.settings.apply_patch(json!({ "theme": theme }).as_object().unwrap(), &[]).unwrap();
        }

        fn sync(&mut self, repo: &mut Repo) {
            use crate::sync::items::{Base, Snapshot};
            use crate::sync::merge::{Inputs, Strategy, merge};
            let of = |settings: Repo| Snapshot { settings, ..Default::default() };
            let options = crate::sync::Options { files: true, settings: true, missions: true };
            let inputs = Inputs {
                base: &Base { settings: self.base.clone(), ..Default::default() },
                local: &of(self.settings.synced_values()),
                remote: &of(repo.clone()),
                unreadable: &Default::default(),
                rejected: &[],
                defaults: &Settings::default().synced_values(),
                options,
                strategy: Strategy::Merge,
            };
            self.settings.apply_synced(&merge(&inputs).setting_changes, &[]);
            let mine = self.settings.synced_values();
            self.base = crate::sync::hash_settings(&mine);
            repo.extend(mine);
        }

        fn theme(&self) -> &'static str {
            theme_key(self.settings.theme)
        }
    }

    /// One on a version before 0.17: it syncs the themes it knows, and leaves what it doesn't alone.
    struct OldPc {
        theme: &'static str,
        base: &'static str,
    }

    impl OldPc {
        fn new(theme: &'static str) -> Self {
            Self { theme, base: theme }
        }

        fn sync(&mut self, repo: &mut Repo) {
            let there = if repo.get("theme").is_some_and(|t| t == "paper") { "paper" } else { "graphite" };
            if self.theme == self.base {
                self.theme = there;
            }
            self.base = self.theme;
            repo.insert("theme".into(), json!(self.theme));
        }

        fn update(self) -> Pc {
            let saved = json!({ "theme": if self.theme == "paper" { "Paper" } else { "Graphite" } });
            let base = Repo::from([("theme".into(), json!(self.base))]);
            Pc { settings: serde_json::from_value::<Saved>(saved).unwrap().open(), base: crate::sync::hash_settings(&base) }
        }
    }

    #[test]
    fn the_theme_syncs_between_versions_that_know_system_and_those_that_do_not() {
        let mut repo = Repo::from([("theme".into(), json!("graphite"))]);
        let (mut new, mut old) = (OldPc::new("graphite").update(), OldPc::new("graphite"));
        new.sync(&mut repo);
        old.sync(&mut repo);
        assert_eq!((new.theme(), old.theme), ("system", "graphite"));
        // The older one picks a theme: it keeps it, and the other goes on following its device.
        old.theme = "paper";
        for _ in 0..3 {
            old.sync(&mut repo);
            new.sync(&mut repo);
            assert_eq!((new.theme(), old.theme), ("system", "paper"));
        }
        // A theme picked on the new one is one the older knows too, and one picked there reaches it.
        new.pick("graphite");
        new.sync(&mut repo);
        old.sync(&mut repo);
        assert_eq!(old.theme, "graphite");
        old.theme = "paper";
        old.sync(&mut repo);
        new.sync(&mut repo);
        assert_eq!(new.theme(), "paper");
    }

    #[test]
    fn a_theme_picked_after_updating_reaches_the_pcs_that_update_later() {
        for (before, pick) in [("paper", "system"), ("graphite", "graphite"), ("graphite", "paper")] {
            let mut repo = Repo::from([("theme".into(), json!(before))]);
            let (mut first, mut later) = (OldPc::new(before).update(), OldPc::new(before));
            first.pick(pick);
            first.sync(&mut repo);
            later.sync(&mut repo);
            let mut later = later.update();
            later.sync(&mut repo);
            first.sync(&mut repo);
            assert_eq!((first.theme(), later.theme()), (pick, pick), "from {before}");
        }
    }

    #[test]
    fn a_fresh_install_takes_the_theme_the_others_share_and_changes_none() {
        for (shared, there) in [("paper", "paper"), ("graphite", "system")] {
            let mut repo = Repo::from([("theme".into(), json!(shared))]);
            let mut fresh = Pc::fresh();
            fresh.sync(&mut repo);
            assert_eq!((fresh.theme(), &repo["theme"]), (there, &json!(shared)));
        }
    }

    #[test]
    fn retired_dark_themes_load_without_resetting_preferences_and_sync_as_graphite() {
        for name in ["Carbon", "Slate"] {
            let mut settings: Settings = serde_json::from_value(json!({ "theme": name, "sidebar_width": 305 })).unwrap();
            assert_eq!((settings.theme, settings.sidebar_width), (ThemeId::Graphite, 305.0));
            settings.apply_patch(json!({ "theme": "light" }).as_object().unwrap(), &[]).unwrap();
            assert_eq!(settings.theme, ThemeId::Paper);
            settings.apply_synced(&BTreeMap::from([("theme".into(), json!(name.to_lowercase()))]), &[]);
            assert_eq!(settings.synced_values()["theme"], "graphite");
        }
    }

    #[test]
    fn cli_history_in_the_sidebar_is_opt_in_and_remembered_on_this_pc() {
        let mut settings: Settings = serde_json::from_value(json!({ "sidebar_width": 300 })).unwrap();
        assert_eq!(settings.values()["show_cli_sessions"], false);
        settings.apply_patch(json!({ "show_cli_sessions": true }).as_object().unwrap(), &[]).unwrap();
        let restored: Settings = serde_json::from_value(serde_json::to_value(settings).unwrap()).unwrap();
        assert_eq!(restored.values()["show_cli_sessions"], true);
        assert!(!restored.synced_values().contains_key("show_cli_sessions"));
    }

    #[test]
    fn showing_the_sessions_page_shows_the_sidebar() {
        let mut settings = Settings { sidebar_collapsed: true, side_panel: Some(SidePanel::Memory), ..Settings::default() };
        settings.apply_patch(json!({ "side_panel": "sessions" }).as_object().unwrap(), &[]).unwrap();
        assert_eq!((settings.side_panel, settings.sidebar_collapsed), (None, false));
        assert_eq!(settings.values()["side_panel"], "hidden");
        settings.apply_patch(json!({ "side_panel": "settings", "sidebar_width": 300 }).as_object().unwrap(), &[]).unwrap();
        assert_eq!((settings.side_panel, settings.sidebar_width), (Some(SidePanel::Settings), 300.0));
        assert!(settings.apply_patch(json!({ "sidebar_width": 900 }).as_object().unwrap(), &[]).is_err());
        assert!(!settings.synced_values().contains_key("sidebar_collapsed"));
    }

    #[test]
    fn customize_opens_at_a_tab_and_no_page_is_kept() {
        let mut settings = Settings::default();
        settings.apply_patch(json!({ "side_panel": "customize" }).as_object().unwrap(), &[]).unwrap();
        assert_eq!(settings.values()["side_panel"], "mcp");
        settings.apply_patch(json!({ "side_panel": "skills" }).as_object().unwrap(), &[]).unwrap();
        assert_eq!(settings.side_panel, Some(SidePanel::Skills));
        assert_eq!(SidePanel::page(settings.side_panel), SidePanel::page(Some(SidePanel::Plugins)));
        assert_ne!(SidePanel::page(settings.side_panel), SidePanel::page(Some(SidePanel::Memory)));
        // The app opens to the sessions, so the page isn't saved, and an older version's file (or an
        // older version reading this one) never meets a page it doesn't know.
        assert!(serde_json::to_value(&settings).unwrap().get("side_panel").is_none());
        let old: Settings = serde_json::from_value(json!({ "side_panel": "Mcp", "term_font_size": 15.0 })).unwrap();
        assert_eq!((old.side_panel, old.term_font_size), (None, 15.0));
    }

    #[test]
    fn projects_not_to_learn_in_are_stored_as_memory_keys() {
        let mut settings = Settings::default();
        assert!(settings.memory.learns_in(r"c:\code\app"));
        let changes = json!({ "memory.no_learn_projects": [r"C:\Code\App\", "c:/code/app", r"D:\client"] });
        settings.apply_patch(changes.as_object().unwrap(), &[]).unwrap();
        assert_eq!(settings.memory.no_learn, [r"c:\code\app", r"d:\client"]);
        assert!(!settings.memory.learns_in(r"c:\code\app") && settings.memory.learns_in(r"c:\code\other"));
        assert_eq!(settings.values()["memory.no_learn_projects"], json!([r"c:\code\app", r"d:\client"]));
        // A list of folders only; a bad entry changes nothing.
        assert!(settings.apply_patch(json!({ "memory.no_learn_projects": r"c:\x" }).as_object().unwrap(), &[]).is_err());
        assert!(settings.apply_patch(json!({ "memory.no_learn_projects": [""] }).as_object().unwrap(), &[]).is_err());
        assert_eq!(settings.memory.no_learn.len(), 2);
        settings.apply_patch(json!({ "memory.no_learn_projects": null }).as_object().unwrap(), &[]).unwrap();
        assert!(settings.memory.no_learn.is_empty());
    }

    #[test]
    fn home_is_shortened_only_at_a_folder_boundary() {
        let home = Some(Path::new(r"C:\Users\Me"));
        assert_eq!(shorten_home(Path::new(r"c:\users\me\Graysense\Sessions\x"), home), r"~\Graysense\Sessions\x");
        assert_eq!(shorten_home(Path::new("C:/Users/Me"), home), "~");
        assert_eq!(shorten_home(Path::new(r"C:\Users\Meg\x"), home), r"C:\Users\Meg\x");
        assert_eq!(shorten_home(Path::new(r"C:\Users\Mé\x"), home), r"C:\Users\Mé\x");
    }

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("gs-state-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn reported(path: &Path) -> bool {
        locked(&FILE_PROBLEMS).iter().any(|p| p.path.parent() == path.parent())
    }

    #[test]
    fn a_damaged_file_is_kept_aside_and_its_backup_restores_it() {
        let dir = scratch("damaged");
        let path = dir.join("memory.json");
        write_json_backed(&path, &json!({ "n": 1 })).unwrap();
        // The first save had nothing to back up; this one keeps the first.
        write_json_backed(&path, &json!({ "n": 2 })).unwrap();
        assert_eq!(read_json_backed::<Value>(&path), Some(json!({ "n": 2 })));
        std::fs::write(&path, "{ \"n\": 2, trunc").unwrap();

        assert_eq!(read_json_backed::<Value>(&path), Some(json!({ "n": 1 })));
        let aside: Vec<_> = std::fs::read_dir(&dir).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.starts_with("memory.corrupt-")).collect();
        assert_eq!(aside.len(), 1, "the damaged file is kept");
        assert_eq!(std::fs::read_to_string(dir.join(&aside[0])).unwrap(), "{ \"n\": 2, trunc");
        assert!(reported(&path));
        // Without a backup it starts fresh, and the damaged file is still kept.
        let other = dir.join("missions.json");
        std::fs::write(&other, "not json").unwrap();
        assert_eq!(read_json::<Value>(&other), None);
        assert!(!other.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_file_is_not_a_problem_and_a_byte_order_mark_is_fine() {
        let dir = scratch("missing");
        assert_eq!(read_json::<Value>(&dir.join("settings.json")), None);
        assert!(!reported(&dir.join("settings.json")));
        let path = dir.join("settings.json");
        std::fs::write(&path, b"\xEF\xBB\xBF{\"zoom\": 1.5}").unwrap();
        assert_eq!(read_json::<Value>(&path), Some(json!({ "zoom": 1.5 })));
        // Saves leave no temp files behind.
        write_json(&path, &json!({ "zoom": 2 })).unwrap();
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_that_cannot_be_read_is_never_written_over() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = scratch("locked");
        let path = dir.join("sessions.json");
        std::fs::write(&path, "[\"precious\"]").unwrap();
        let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
        assert_eq!(read_json::<Value>(&path), None);
        drop(held);
        assert!(reported(&path));
        assert!(write_json(&path, &json!([])).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[\"precious\"]");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
