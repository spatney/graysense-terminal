//! What the UI sees: serializable views of the core's state. Transcript items are sent as
//! patches (only items whose fingerprint changed), everything else as whole snapshots of the
//! domains that changed.

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};

use serde::Serialize;
use serde_json::{Map, Value};

use crate::agent::backend::{ContextSize, MarketInfo, MarketPlugin, McpServerInfo, McpToolInfo, ModelInfo, PluginInfo};
use crate::agent::forms::Field;
use crate::agent::{self, AgentView, BayId, Item, Level, Mode, Status, ToolState};
use crate::memory::{Kind, Memory, Origin, Proposal, Scope, State as MemState};

/// Longest tool result sent to the UI (its head).
const MAX_OUTPUT: usize = 24 * 1024;
/// Longest stretch of a tool's output the UI holds. Past it, the start is cut away a step at a
/// time, so between cuts the output only grows and goes to the UI as what was added.
const OUTPUT_WINDOW: usize = 32 * 1024;
const OUTPUT_STEP: usize = 16 * 1024;
/// Longest string inside tool arguments or permission requests.
const MAX_ARG: usize = 16 * 1024;

pub fn level_str(l: Level) -> &'static str {
    match l {
        Level::Info => "info",
        Level::Ok => "ok",
        Level::Warn => "warn",
        Level::Error => "error",
    }
}

pub fn mode_str(m: Mode) -> &'static str {
    match m {
        Mode::Interactive => "interactive",
        Mode::Plan => "plan",
        Mode::Autopilot => "autopilot",
    }
}

/// `s` cut to at most `max` bytes (on a character boundary), keeping the start.
pub fn clip_head(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_owned();
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n… ({} more characters)", &s[..end], s.len() - end)
}

/// `s` cut to at most `max` bytes at the end of a line, and whether it was cut.
fn clip_lines(s: &str, max: usize) -> (&str, bool) {
    if s.len() <= max {
        return (s, false);
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    (&s[..s[..end].rfind('\n').unwrap_or(end)], true)
}

/// A tool's result as a transcript diff, when it is a unified diff (as the edit tools report).
/// `counted` is the tool's own count of the lines it added and removed, which stands in for the
/// diff's when the CLI cut the diff short.
fn diff_dto(result: &str, counted: Option<(u32, u32)>) -> Option<DiffDto> {
    // Only newlines are trimmed: a last context line can be a lone space (an empty line).
    let text = result.trim_start_matches(['\r', '\n']).trim_end_matches(['\r', '\n']);
    let (text, cut) = match cli_head(text) {
        Some(head) => (head, true),
        None => (text, false),
    };
    let (added, removed) = diff_stat(text)?;
    let (added, removed) = if cut { counted.unwrap_or((added, removed)) } else { (added, removed) };
    let (text, clipped) = clip_lines(text, MAX_OUTPUT);
    let text = if clipped { without_cut_header(text) } else { text };
    Some(DiffDto { text: text.to_owned(), truncated: cut || clipped, added, removed })
}

/// What's left of a result the CLI cut short (keeping its first few KB and ending it with
/// "[Truncated — full output (27.5 KB) temporarily saved to …]"), without that note, the line the
/// cut went through or a file whose header it went through; None when `text` wasn't cut.
fn cli_head(text: &str) -> Option<&str> {
    let (head, note) = text.rsplit_once('\n')?;
    if !(note.starts_with("[Truncated") && note.trim_end().ends_with(']')) {
        return None;
    }
    let head = head.trim_end_matches(['\r', '\n']).rsplit_once('\n').map_or("", |(whole, _)| whole);
    Some(without_cut_header(head))
}

/// A cut diff without its last file when the cut went through that file's header (it has no hunk),
/// so a cut diff always ends partway through a file it names.
fn without_cut_header(diff: &str) -> &str {
    match diff.rfind("\ndiff --git ") {
        Some(i) if !diff[i..].contains("\n@@ ") => &diff[..i],
        _ => diff,
    }
}

/// The lines a unified diff adds and removes; None when it has no hunks. A hunk's lines are read
/// by its header's counts, so a removed "-- note" line ("--- note") isn't taken for a file header.
fn diff_stat(diff: &str) -> Option<(u32, u32)> {
    let (mut added, mut removed, mut hunks) = (0, 0, 0);
    let (mut old_left, mut new_left) = (0u32, 0u32);
    for line in diff.lines() {
        if old_left > 0 || new_left > 0 {
            match line.bytes().next() {
                Some(b'+') => {
                    added += 1;
                    new_left = new_left.saturating_sub(1);
                    continue;
                }
                Some(b'-') => {
                    removed += 1;
                    old_left = old_left.saturating_sub(1);
                    continue;
                }
                // The tools trim trailing spaces, so an empty context line can come without its space.
                Some(b' ') | None => {
                    old_left = old_left.saturating_sub(1);
                    new_left = new_left.saturating_sub(1);
                    continue;
                }
                Some(b'\\') => continue,
                _ => {}
            }
        }
        if let Some((old, new)) = hunk_counts(line) {
            old_left = old;
            new_left = new;
            hunks += 1;
        }
    }
    (hunks > 0).then_some((added, removed))
}

/// A hunk header's old and new line counts ("@@ -12,6 +12,8 @@ fn main" → (6, 8)).
fn hunk_counts(line: &str) -> Option<(u32, u32)> {
    let (ranges, _) = line.strip_prefix("@@ -")?.split_once(" @@")?;
    let (old, new) = ranges.split_once(" +")?;
    let count = |range: &str| match range.split_once(',') {
        Some((start, n)) => start.parse::<u32>().ok().and(n.parse().ok()),
        None => range.parse::<u32>().ok().map(|_| 1),
    };
    Some((count(old)?, count(new)?))
}

/// The end of a tool's output that the UI shows, `dropped` bytes having been cut from the start of
/// `output` already. The cut is a multiple of a step, so it stays put while the output grows.
pub fn output_view(output: &str, dropped: usize) -> String {
    let total = dropped + output.len();
    if total <= OUTPUT_WINDOW {
        return output.to_owned();
    }
    let cut = ((total - OUTPUT_WINDOW) / OUTPUT_STEP + 1) * OUTPUT_STEP;
    let mut start = cut.saturating_sub(dropped).min(output.len());
    while !output.is_char_boundary(start) {
        start += 1;
    }
    format!("… ({cut} earlier characters)\n{}", &output[start..])
}

/// A copy of `v` with long strings clipped, for showing arguments.
pub fn clip_value(v: &Value, max: usize) -> Value {
    match v {
        Value::String(s) if s.len() > max => Value::String(clip_head(s, max)),
        Value::Array(a) => Value::Array(a.iter().take(200).map(|x| clip_value(x, max)).collect()),
        Value::Object(o) => Value::Object(o.iter().map(|(k, x)| (k.clone(), clip_value(x, max))).collect::<Map<_, _>>()),
        other => other.clone(),
    }
}

#[derive(Serialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StatusDto {
    pub kind: &'static str,
    pub label: String,
    pub detail: Option<String>,
    pub busy: bool,
    pub attention: bool,
}

pub fn status_dto(s: &Status) -> StatusDto {
    let (kind, detail) = match s {
        Status::Booting => ("booting", None),
        Status::Idle => ("idle", None),
        Status::Thinking => ("thinking", None),
        Status::Streaming => ("streaming", None),
        Status::Tool(t) => ("tool", Some(t.clone())),
        Status::Delegating => ("delegating", None),
        Status::Waiting(w) => ("waiting", Some(w.clone())),
        Status::Compacting => ("compacting", None),
        Status::Error(e) => ("error", Some(e.clone())),
        Status::Offline => ("offline", None),
    };
    StatusDto { kind, label: s.label(), detail, busy: s.is_busy(), attention: s.needs_attention() }
}

// ------------------------------------------------------------------ transcript items

#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ItemDto {
    User { text: String, files: Vec<String>, took: Option<u64>, event_id: Option<String>, tokens: u64 },
    Assistant { text: String, done: bool },
    Reasoning { text: String, done: bool },
    Tool(Box<ToolDto>),
    Permission(Box<PermissionDto>),
    Elicit { request_id: String, message: String, url: Option<String>, source: Option<String>, fields: Vec<Field>, pending: bool, outcome: Option<String> },
    Ask { request_id: String, question: String, choices: Vec<String>, freeform: bool, pending: bool, outcome: Option<String> },
    Plan { request_id: String, summary: String, plan: Option<String>, actions: Vec<String>, recommended: String, pending: bool, outcome: Option<String> },
    Switch { request_id: String, text: String, pending: bool, outcome: Option<String> },
    Notice { level: &'static str, text: String },
    Subagent(Box<SubagentDto>),
    Memory { ids: Vec<u64>, text: String, learned: bool, undone: bool },
    Recall { entries: Vec<crate::memory::Recall> },
}

/// What a subagent was asked to do and how it's going.
#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SubagentDto {
    pub id: String,
    /// The subagent that started it (null: the session's own agent).
    pub parent: Option<String>,
    pub name: String,
    pub kind: String,
    pub description: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// "running", "done", "failed" or "stopped".
    pub state: &'static str,
    pub error: Option<String>,
    /// It wants to do something that needs the user's approval.
    pub asking: bool,
    pub tools: u32,
    /// The step it's on: what it does, and to what.
    pub step: Option<String>,
    pub target: Option<String>,
    pub tokens: u64,
    /// When it was started, and when what it's working on now was asked of it (Unix ms).
    pub started: i64,
    pub since: Option<i64>,
    /// How long it worked before that, in all (ms).
    pub took: u64,
}

pub fn subagent_dto(c: &agent::SubagentCard) -> SubagentDto {
    let (step, target) = c.step.clone().map_or((None, None), |(step, target)| (Some(step), target.map(|t| clip_head(&t, 240))));
    SubagentDto {
        id: c.id.clone(),
        parent: c.parent.clone(),
        name: c.name.clone(),
        kind: c.kind.clone(),
        description: c.description.clone(),
        model: c.model.clone(),
        effort: c.effort.clone(),
        state: c.state.label(),
        error: c.error.as_deref().map(|e| clip_head(e, 2_000)),
        asking: c.asking,
        tools: c.tools,
        step,
        target,
        tokens: c.tokens,
        started: c.started,
        since: c.since,
        took: c.took,
    }
}

/// A session's subagents that changed since the UI last heard (all of them when `all`), oldest first.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SubagentsPatch {
    pub bay: BayId,
    pub all: bool,
    pub list: Vec<SubagentDto>,
}

/// What the UI has of a session's subagents: their order, and a signature of each.
#[derive(Default)]
pub struct SentSubagents(Vec<(String, u64)>);

impl SentSubagents {
    /// New ones only ever come at the end: until one goes, only the ones that changed go out.
    pub fn patch(&mut self, bay: BayId, subagents: &[agent::Subagent], full: bool) -> Option<SubagentsPatch> {
        let now: Vec<(String, u64)> = subagents
            .iter()
            .map(|x| {
                let mut h = DefaultHasher::new();
                x.card.hash(&mut h);
                (x.card.id.clone(), h.finish())
            })
            .collect();
        let all = full || now.len() < self.0.len() || self.0.iter().zip(&now).any(|(was, now)| was.0 != now.0);
        let list: Vec<SubagentDto> = subagents.iter().zip(&now).enumerate().filter(|(i, (_, now))| all || self.0.get(*i).is_none_or(|was| was.1 != now.1)).map(|(_, (x, _))| subagent_dto(&x.card)).collect();
        // A UI starting over has none until it's told.
        let news = !list.is_empty() || (all && !full);
        self.0 = now;
        news.then_some(SubagentsPatch { bay, all, list })
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ToolDto {
    pub name: String,
    /// What the step did, as the transcript shows it ("Read", "Run command", or the agent's intent).
    pub label: String,
    pub verb: String,
    pub target: Option<String>,
    /// Rendering family: read, edit, create, shell, search, web, task, canvas, memory, skill, sql, graysense, other.
    pub family: &'static str,
    pub state: &'static str,
    pub progress: Option<String>,
    pub output: String,
    pub result: Option<String>,
    pub error: Option<String>,
    /// The files it wrote, as the CLI reports them.
    pub files: Vec<agent::FileEdit>,
    pub elapsed: Option<f32>,
    pub started: i64,
    pub mcp_server: Option<String>,
    pub has_app: bool,
    pub args: Value,
    /// What a finished edit or new file changed. Its result is this diff, so `result` is then empty.
    pub diff: Option<DiffDto>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DiffDto {
    /// The tool's unified diff, cut at the end of a line when it's long.
    pub text: String,
    /// `text` isn't the whole diff: it was long, or the CLI cut it short.
    pub truncated: bool,
    /// Lines the whole diff adds and removes.
    pub added: u32,
    pub removed: u32,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PermissionDto {
    pub request_id: String,
    pub kind: String,
    /// "Run a command", "Edit a file", …
    pub what: String,
    /// One line for the resolved state ("Run command · npm test").
    pub summary: String,
    pub headline: Option<String>,
    pub intention: Option<String>,
    pub command: Option<String>,
    pub warning: Option<String>,
    pub file_name: Option<String>,
    pub diff: Option<String>,
    /// `diff` was long, and is cut at the end of a line.
    pub diff_truncated: bool,
    pub paths: Vec<String>,
    pub url: Option<String>,
    pub server: Option<String>,
    pub tool: Option<String>,
    pub tool_description: Option<String>,
    /// Arguments as readable text (settings changes as `key → value` lines).
    pub args: Option<String>,
    pub can_session: bool,
    pub pending: bool,
    pub outcome: Option<String>,
    /// The subagent asking (its id); null: the session's own agent.
    pub agent: Option<String>,
}

pub fn tool_family(name: &str) -> &'static str {
    match name {
        "view" | "read_file" | "read_powershell" | "read_bash" => "read",
        "edit" | "apply_patch" | "write_file" => "edit",
        "create" => "create",
        "powershell" | "bash" | "shell" | "write_powershell" | "stop_powershell" | "write_bash" | "stop_bash" => "shell",
        "grep" | "rg" | "glob" | "lexical_code_search" | "semantic_code_search" => "search",
        "web_fetch" | "web_search" => "web",
        "task" | "read_agent" | "write_agent" | "list_agents" => "task",
        "open_canvas" | "invoke_canvas_action" | "list_canvas_capabilities" => "canvas",
        "store_memory" | "graysense_recall" | "graysense_remember" => "memory",
        "skill" => "skill",
        "sql" => "sql",
        n if n.starts_with("graysense_") => "graysense",
        _ => "other",
    }
}

fn json_preview(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::Object(o) if o.is_empty() => String::new(),
        Value::Object(o) => o
            .iter()
            .map(|(k, v)| match v {
                Value::String(s) => format!("{k}: {}", clip_head(s, 2_000)),
                other => format!("{k}: {}", clip_head(&other.to_string(), 2_000)),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        other => clip_head(&serde_json::to_string_pretty(other).unwrap_or_default(), 4_000),
    }
}

fn permission_dto(p: &agent::PermissionPrompt) -> PermissionDto {
    let pr = p.raw.get("promptRequest").or_else(|| p.raw.get("permissionRequest")).cloned().unwrap_or(Value::Null);
    let s = |k: &str| pr.get(k).and_then(|v| v.as_str()).map(str::to_owned);
    let kind = s("kind").unwrap_or_else(|| "tool".into());
    let tool = s("toolName");
    let graysense_tool = kind == "custom-tool" && tool.as_deref().is_some_and(|t| t.starts_with("graysense_"));
    let what = match kind.as_str() {
        _ if graysense_tool => "Change Graysense",
        "commands" => "Run a command",
        "write" => "Edit a file",
        "read" => "Read a file",
        "url" => "Fetch a URL",
        "mcp" => "Use an MCP tool",
        "custom-tool" => "Use a custom tool",
        "path" => "Access a path",
        "memory" => "Save a memory",
        _ => "Use a tool",
    }
    .to_owned();
    let intention = s("intention");
    let args_v = pr.get("args").cloned().unwrap_or(Value::Null);
    let summary = intention.clone().unwrap_or_else(|| match tool.as_deref() {
        Some(t) => {
            let target = agent::tool_target(t, &args_v);
            format!("{}{}", agent::tool_verb(t), target.map(|t| format!(" · {t}")).unwrap_or_default())
        }
        None => s("fullCommandText").map(|c| clip_head(c.lines().next().unwrap_or(""), 120)).unwrap_or_else(|| what.clone()),
    });
    let headline = (kind == "custom-tool").then(|| {
        let t = tool.clone().unwrap_or_default();
        match t.as_str() {
            "open_canvas" => {
                let canvas = args_v.get("canvasId").and_then(Value::as_str).unwrap_or("canvas");
                let title = args_v.get("input").and_then(|i| i.get("title")).and_then(Value::as_str);
                format!("Open {canvas} canvas{}", title.map(|t| format!(" · {t}")).unwrap_or_default())
            }
            "invoke_canvas_action" => format!("Run canvas action · {}", args_v.get("actionName").and_then(Value::as_str).unwrap_or("?")),
            "graysense_settings" => "Change Graysense settings".to_owned(),
            "graysense_missions" => "Change your missions".to_owned(),
            "graysense_mcp_servers" | "graysense_plugins" => {
                let action = args_v.get("action").and_then(Value::as_str).unwrap_or("change");
                let what = if t == "graysense_plugins" { "plugin" } else { "MCP server" };
                let name = args_v.get("name").or_else(|| args_v.get("source")).and_then(Value::as_str).unwrap_or_default();
                format!("{} {what} {name}", agent::tool_verb(action))
            }
            _ => agent::tool_verb(&t),
        }
    });
    let args = match kind.as_str() {
        "mcp" | "custom-tool" => {
            let changes = args_v.get("changes").and_then(Value::as_object).filter(|_| tool.as_deref() == Some("graysense_settings"));
            let text = match changes {
                _ if p.about.is_some() => p.about.clone().unwrap_or_default(),
                Some(ch) => ch.iter().map(|(k, v)| format!("{k}  →  {}", if v.is_null() { "default".to_owned() } else { v.to_string() })).collect::<Vec<_>>().join("\n"),
                None => json_preview(&args_v),
            };
            (!text.is_empty()).then_some(text)
        }
        "commands" | "write" | "read" | "path" | "url" | "memory" => None,
        _ => Some(json_preview(&pr)).filter(|t| !t.is_empty()),
    };
    let paths = s("path")
        .map(|p| vec![p])
        .or_else(|| pr.get("paths").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect()))
        .unwrap_or_default();
    let diff = s("diff").filter(|d| !d.is_empty()).map(|d| {
        let (shown, cut) = clip_lines(&d, 64 * 1024);
        (shown.to_owned(), cut)
    });
    PermissionDto {
        request_id: p.request_id.clone(),
        what,
        summary,
        headline,
        intention,
        command: s("fullCommandText").map(|c| clip_head(&c, MAX_ARG)),
        warning: s("warning"),
        file_name: s("fileName"),
        diff_truncated: diff.as_ref().is_some_and(|(_, cut)| *cut),
        diff: diff.map(|(d, _)| d),
        paths,
        url: s("url"),
        server: s("serverName"),
        tool: s("toolTitle").or(tool),
        tool_description: s("toolDescription").filter(|_| !graysense_tool),
        args,
        can_session: crate::agent::backend::can_offer_session(&p.raw),
        pending: p.reply.is_some(),
        outcome: p.outcome.clone(),
        agent: p.agent.clone(),
        kind,
    }
}

pub fn item_dto(item: &Item) -> ItemDto {
    match item {
        Item::User { text, files, took, event_id, tokens } => ItemDto::User { text: text.clone(), files: files.clone(), took: *took, event_id: event_id.clone(), tokens: *tokens },
        Item::Assistant { text, done } => ItemDto::Assistant { text: text.clone(), done: *done },
        Item::Reasoning { text, done, .. } => ItemDto::Reasoning { text: text.clone(), done: *done },
        Item::Tool(c) => {
            let target = c.target();
            let family = tool_family(&c.name);
            let diff = c.result.as_deref().filter(|_| c.state == ToolState::Ok && matches!(family, "edit" | "create")).and_then(|r| diff_dto(r, c.lines));
            ItemDto::Tool(Box::new(ToolDto {
                label: agent::tool_label(c, target.as_deref()),
                verb: agent::tool_verb(&c.name),
                family,
                target,
                name: c.name.clone(),
                state: match c.state {
                    ToolState::Running => "running",
                    ToolState::Ok => "ok",
                    ToolState::Failed => "failed",
                },
                progress: c.progress.clone(),
                output: output_view(&c.output, c.dropped),
                result: if diff.is_some() { None } else { c.result.as_deref().map(|r| clip_head(r, MAX_OUTPUT)) },
                error: c.error.clone(),
                files: c.files.clone(),
                elapsed: c.elapsed,
                started: c.started,
                mcp_server: c.mcp_server.clone(),
                has_app: c.has_app,
                args: clip_value(&c.args, MAX_ARG),
                diff,
            }))
        }
        Item::Permission(p) => ItemDto::Permission(Box::new(permission_dto(p))),
        Item::Elicit(e) => ItemDto::Elicit {
            request_id: e.request_id.clone(),
            message: e.message.clone(),
            url: e.url.clone(),
            source: e.source.clone(),
            fields: e.form.fields.clone(),
            pending: e.reply.is_some(),
            outcome: e.outcome.clone(),
        },
        Item::Ask(a) => ItemDto::Ask { request_id: a.request_id.clone(), question: a.question.clone(), choices: a.choices.clone(), freeform: a.freeform, pending: a.reply.is_some(), outcome: a.outcome.clone() },
        Item::Plan(p) => ItemDto::Plan {
            request_id: p.request_id.clone(),
            summary: p.summary.clone(),
            plan: p.plan.clone(),
            actions: if p.actions.is_empty() { vec!["interactive".into(), "autopilot".into()] } else { p.actions.clone() },
            recommended: p.recommended.clone(),
            pending: p.reply.is_some(),
            outcome: p.outcome.clone(),
        },
        Item::Switch(s) => ItemDto::Switch { request_id: s.request_id.clone(), text: s.text.clone(), pending: s.reply.is_some(), outcome: s.outcome.clone() },
        Item::Notice { level, text } => ItemDto::Notice { level: level_str(*level), text: text.clone() },
        Item::Subagent(c) => ItemDto::Subagent(Box::new(subagent_dto(c))),
        Item::Memory { ids, text, learned, undone } => ItemDto::Memory { ids: ids.clone(), text: text.clone(), learned: *learned, undone: *undone },
        Item::Recall { entries } => ItemDto::Recall { entries: entries.clone() },
    }
}

/// Hashes a string cheaply: short ones whole, long (streamed, append-only) ones by length and tail.
fn hash_str(h: &mut DefaultHasher, s: &str) {
    s.len().hash(h);
    if s.len() <= 512 {
        s.hash(h);
    } else {
        s.as_bytes()[s.len() - 64..].hash(h);
    }
}

/// Changes whenever the item's DTO would.
pub fn fingerprint(item: &Item) -> u64 {
    let mut h = DefaultHasher::new();
    std::mem::discriminant(item).hash(&mut h);
    match item {
        Item::User { text, files, took, event_id, tokens } => {
            hash_str(&mut h, text);
            files.len().hash(&mut h);
            took.hash(&mut h);
            event_id.hash(&mut h);
            tokens.hash(&mut h);
        }
        Item::Assistant { text, done } | Item::Reasoning { text, done, .. } => {
            hash_str(&mut h, text);
            done.hash(&mut h);
        }
        Item::Tool(c) => {
            (c.state as u8).hash(&mut h);
            hash_str(&mut h, &c.output);
            c.progress.hash(&mut h);
            c.result.as_ref().map(|r| r.len()).hash(&mut h);
            c.error.hash(&mut h);
            c.files.len().hash(&mut h);
            c.lines.hash(&mut h);
            c.elapsed.map(f32::to_bits).hash(&mut h);
            c.has_app.hash(&mut h);
            c.intention.hash(&mut h);
            c.about.hash(&mut h);
        }
        Item::Permission(p) => {
            p.request_id.hash(&mut h);
            p.reply.is_some().hash(&mut h);
            p.outcome.hash(&mut h);
            p.agent.hash(&mut h);
        }
        Item::Elicit(e) => {
            e.request_id.hash(&mut h);
            e.reply.is_some().hash(&mut h);
            e.outcome.hash(&mut h);
        }
        Item::Ask(a) => {
            a.request_id.hash(&mut h);
            a.reply.is_some().hash(&mut h);
            a.outcome.hash(&mut h);
        }
        Item::Plan(p) => {
            p.request_id.hash(&mut h);
            p.reply.is_some().hash(&mut h);
            p.outcome.hash(&mut h);
        }
        Item::Switch(s) => {
            s.request_id.hash(&mut h);
            s.reply.is_some().hash(&mut h);
            s.outcome.hash(&mut h);
        }
        Item::Notice { level, text } => {
            (*level as u8).hash(&mut h);
            hash_str(&mut h, text);
        }
        Item::Subagent(c) => c.hash(&mut h),
        Item::Memory { ids, undone, text, .. } => {
            ids.hash(&mut h);
            undone.hash(&mut h);
            hash_str(&mut h, text);
        }
        Item::Recall { entries } => entries.hash(&mut h),
    }
    h.finish()
}

/// New or changed items of one transcript since the UI last saw it.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptPatch {
    pub bay: BayId,
    /// The subagent whose conversation it is (its id); left out for the session's own.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// The UI can let go of it: it's sent again when it's asked for.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub gone: bool,
    /// It's long, and the rest follows.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub more: bool,
    /// The transcript's length now (the UI drops anything past it).
    pub len: usize,
    /// The first item the UI holds: a long conversation's earlier items stay in the core until
    /// they're asked for (the UI drops anything before it).
    pub from: usize,
    pub items: Vec<(usize, ItemDto)>,
    /// Text added to the end of items the UI has, as they stream in.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub appends: Vec<Append>,
}

/// `text` goes on the end of item `i`'s `field`.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Append {
    pub i: usize,
    pub field: &'static str,
    pub text: String,
}

/// What the UI has of one item.
#[derive(Clone, Copy)]
struct SentItem {
    /// The item's fingerprint when it was sent.
    fp: u64,
    /// A fingerprint of everything but the text that streams into it.
    meta: u64,
    /// That text's length, and a hash of it.
    text: Option<(usize, u64)>,
}

fn hash_all(s: &str) -> u64 {
    let mut h = DefaultHasher::new();
    s.hash(&mut h);
    h.finish()
}

/// A fingerprint of everything in an item but the text that streams into it, and that text as
/// the UI has it (its field and value), for items that have one.
fn split(item: &Item) -> (u64, Option<(&'static str, std::borrow::Cow<'_, str>)>) {
    let mut h = DefaultHasher::new();
    std::mem::discriminant(item).hash(&mut h);
    match item {
        Item::Assistant { text, done } | Item::Reasoning { text, done } => {
            done.hash(&mut h);
            (h.finish(), Some(("text", text.as_str().into())))
        }
        Item::Tool(c) => {
            (c.state as u8).hash(&mut h);
            c.progress.hash(&mut h);
            c.result.as_ref().map(|r| r.len()).hash(&mut h);
            c.error.hash(&mut h);
            c.files.len().hash(&mut h);
            c.lines.hash(&mut h);
            c.elapsed.map(f32::to_bits).hash(&mut h);
            c.has_app.hash(&mut h);
            c.intention.hash(&mut h);
            c.about.hash(&mut h);
            (h.finish(), Some(("output", output_view(&c.output, c.dropped).into())))
        }
        _ => (fingerprint(item), None),
    }
}

/// How many of a conversation's latest items the UI holds: earlier ones load when asked for.
const WINDOW: usize = 300;

/// Where the UI's window on a transcript starts: about its last `WINDOW` items, from the start of
/// the turn there (a message of yours), so no turn is cut.
fn window_start(items: &[Item]) -> usize {
    let target = items.len().saturating_sub(WINDOW);
    if target == 0 {
        return 0;
    }
    items[..=target].iter().rposition(|i| matches!(i, Item::User { .. })).unwrap_or(0)
}

/// What the UI has of one transcript: the items it holds (from `from` on), as they were sent.
#[derive(Default)]
pub struct SentItems {
    sent: Vec<Option<SentItem>>,
    from: usize,
    /// The window was chosen by the UI (earlier messages were asked for): it stays put.
    pinned: bool,
    /// See [`Self::started`].
    started: bool,
}

/// About how much of an item goes to the UI, in bytes.
fn weight(item: &Item) -> usize {
    match item {
        Item::User { text, .. } | Item::Assistant { text, .. } | Item::Reasoning { text, .. } => text.len(),
        Item::Tool(c) => {
            let args: usize = c.args.as_object().into_iter().flat_map(|a| a.values()).map(|v| v.as_str().map_or(16, str::len).min(MAX_ARG)).sum();
            args + c.output.len().min(OUTPUT_WINDOW) + c.result.as_ref().map_or(0, |r| r.len().min(MAX_OUTPUT))
        }
        _ => 256,
    }
}

impl SentItems {
    /// Hold the transcript from `from` on (asked for by the UI: earlier messages, or all of them to
    /// find in). Never moves the window forward.
    pub fn show_from(&mut self, from: usize) {
        self.from = self.from.min(from);
        self.pinned = true;
    }

    /// The UI is done with what it asked for: the window is about the latest items again.
    pub fn show_latest(&mut self) {
        self.pinned = false;
    }

    /// The UI has heard of it.
    pub fn started(&self) -> bool {
        self.started
    }

    pub fn start(&mut self) {
        self.started = true;
    }

    /// The items that changed since the last patch (all of them when `full`); None when nothing did.
    /// An item whose only change is text added to its end (an answer or a command's output as it
    /// streams in) is sent as that text. Only the window's items go: the latest few hundred,
    /// moving forward a few hundred at a time as the conversation grows (unless the UI chose it).
    pub fn patch(&mut self, bay: BayId, items: &[Item], full: bool) -> Option<TranscriptPatch> {
        self.patch_up_to(bay, items, full, usize::MAX)
    }

    /// [`Self::patch`], leaving what doesn't fit in about `most` bytes for the next one (`more`).
    pub fn patch_up_to(&mut self, bay: BayId, items: &[Item], full: bool, most: usize) -> Option<TranscriptPatch> {
        let before_from = self.from;
        if full {
            self.pinned = false;
        }
        if full || (!self.pinned && items.len().saturating_sub(self.from) > 2 * WINDOW) || (self.sent.is_empty() && !self.pinned) {
            self.from = window_start(items);
        }
        self.from = self.from.min(items.len());
        let from = self.from;
        // Only the newly evicted range needs clearing, not the entire hidden history on each token.
        for s in self.sent.iter_mut().take(from).skip(before_from) {
            *s = None;
        }
        let mut out = Vec::new();
        let mut appends = Vec::new();
        let mut bytes = 0;
        let mut more = false;
        for (i, item) in items.iter().enumerate().skip(from) {
            let fp = fingerprint(item);
            let before = self.sent.get(i).copied().flatten();
            if !full && before.is_some_and(|s| s.fp == fp) {
                continue;
            }
            if bytes >= most {
                more = true;
                break;
            }
            bytes += weight(item);
            let (meta, text) = split(item);
            let grown = match (before, &text) {
                (Some(b), Some((field, t))) if !full && b.meta == meta => match b.text {
                    Some((len, hash)) if t.len() > len && t.is_char_boundary(len) && hash_all(&t[..len]) == hash => Some(Append { i, field, text: t[len..].to_owned() }),
                    _ => None,
                },
                _ => None,
            };
            match grown {
                Some(a) => appends.push(a),
                None => out.push((i, item_dto(item))),
            }
            let now = SentItem { fp, meta, text: text.map(|(_, t)| (t.len(), hash_all(&t))) };
            if i >= self.sent.len() {
                self.sent.resize(i + 1, None);
            }
            self.sent[i] = Some(now);
        }
        let shrank = self.sent.len() > items.len();
        self.sent.truncate(items.len());
        (full || shrank || from != before_from || !out.is_empty() || !appends.is_empty()).then(|| TranscriptPatch { bay, agent: None, gone: false, more, len: items.len(), from, items: out, appends })
    }
}

// ------------------------------------------------------------------ bays

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CanvasDto {
    pub instance_id: String,
    pub canvas_id: String,
    pub title: String,
    pub state: Value,
    pub has_edits: bool,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppTabDto {
    pub view: u64,
    pub title: String,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentDto {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QueuedDto {
    pub text: String,
    pub files: Vec<String>,
    pub steer: bool,
    /// What takes it back or sends it at once (`queueEdit`, `queueRemove`, `queueSendNow`), while the
    /// runtime can.
    pub key: Option<u64>,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentDto {
    pub session_id: Option<String>,
    /// The custom agents the session can work as, and the one it does (by id).
    pub agents: Vec<crate::agent::backend::AgentChoice>,
    pub agent: Option<String>,
    /// The skills the user can ask for.
    pub skills: Vec<crate::agent::backend::SkillChoice>,
    /// Tokens by model.
    pub usage: Vec<crate::agent::ModelUsage>,
    /// The session this one is a copy of, while models are compared.
    pub compare: Option<BayId>,
    pub model: Option<String>,
    /// Thinking effort chosen for the session (null: the model's default).
    pub effort: Option<String>,
    /// Context window tier chosen for the session (null: the model's usual window).
    pub context_tier: Option<String>,
    pub mode: &'static str,
    pub status: StatusDto,
    pub intent: Option<String>,
    pub name: Option<String>,
    pub deferred: bool,
    pub incognito: bool,
    pub tokens_in: u64,
    pub tokens_out: u64,
    pub context: Option<(i64, i64)>,
    pub tool_count: u32,
    pub turns: u32,
    pub changed_files: Vec<String>,
    /// When the current turn started (Unix ms).
    pub busy_since: Option<i64>,
    pub mission: Option<u64>,
    pub canvases: Vec<CanvasDto>,
    pub apps: Vec<AppTabDto>,
    pub attachments: Vec<AttachmentDto>,
    pub auto_approve: bool,
    pub pending: usize,
    pub memory_used: usize,
    pub subagents_active: usize,
    pub project: String,
    /// The memory scope key of the agent's project.
    pub project_key: String,
    pub sent_history: Vec<String>,
    /// Messages sent mid-turn that the agent hasn't read yet.
    pub queued: Vec<QueuedDto>,
    /// The conversation can be rewound to one of its messages now.
    pub can_rewind: bool,
    /// Rewinding the conversation, while the user confirms it and the runtime does it.
    pub rewind: Option<RewindDto>,
    /// Where a resumed session left off, until the user moves on.
    pub handoff: Option<HandoffDto>,
    /// The session is reopened after a restart (it has a message; empty ones start afresh).
    pub resumable: bool,
    /// Premium requests the session has used, once the runtime says.
    pub premium_cost: Option<f64>,
    /// The worktree of its own the session works in (or will, once its first message is sent).
    pub worktree: Option<WorktreeDto>,
    /// Whether the working folder is in a Git repository, if checked at session start or on move.
    pub in_repo: Option<bool>,
    /// Other agents are changing files where this empty session works.
    pub overlap: Option<OverlapDto>,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OverlapDto {
    /// Who's changing files there ("“Fix login” is changing files in this repository too…").
    pub text: String,
    /// The session can start over in a worktree of its own instead.
    pub worktree: bool,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeDto {
    pub id: String,
    pub path: String,
    pub branch: String,
    /// The branch it was made from, which merging goes into.
    pub base: Option<String>,
    /// The repository folder it was made from.
    pub repo: String,
    /// Not made yet: it's made when the first message is sent.
    pub pending: bool,
    /// What's being done to it ("Making a worktree…", "Merging…"…).
    pub busy: Option<String>,
}

fn worktree_dto(v: &AgentView) -> Option<WorktreeDto> {
    let busy = v.worktree_busy.map(str::to_owned);
    if let Some(w) = &v.worktree {
        return Some(WorktreeDto { id: w.id.clone(), path: w.path.display().to_string(), branch: w.branch.clone(), base: w.base_branch.clone(), repo: w.repo.display().to_string(), pending: false, busy });
    }
    let from = v.worktree_from.as_ref()?.display().to_string();
    Some(WorktreeDto { id: String::new(), path: from.clone(), branch: String::new(), base: None, repo: from, pending: true, busy })
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HandoffDto {
    pub summary: String,
    pub next: Option<String>,
    /// When it was learned (Unix ms).
    pub at: i64,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RewindFileDto {
    pub path: String,
    pub change: &'static str,
    pub added: i64,
    pub removed: i64,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RewindDto {
    pub request_id: String,
    /// The message's place in the transcript.
    pub index: usize,
    /// "undo", "edit" or "retry".
    pub then: &'static str,
    /// Retry: the model to retry on (None: the session's).
    pub model: Option<String>,
    /// The message's text.
    pub text: String,
    /// Messages after it that go too.
    pub later: usize,
    /// Asking the runtime what it would do to files.
    pub loading: bool,
    /// Rewinding.
    pub running: bool,
    pub files: Vec<RewindFileDto>,
    pub can_restore: bool,
    /// Why files can't be put back, when they can't.
    pub reason: Option<String>,
}

fn rewind_dto(v: &AgentView) -> Option<RewindDto> {
    use crate::agent::RewindThen;
    let r = v.rewind.as_ref()?;
    let (then, model) = match &r.then {
        RewindThen::Undo => ("undo", None),
        RewindThen::Edit { .. } => ("edit", None),
        RewindThen::Retry { model } => ("retry", model.clone()),
    };
    let preview = r.preview.as_ref();
    Some(RewindDto {
        request_id: r.request_id.clone(),
        index: r.index,
        then,
        model,
        text: r.text.clone(),
        later: v.items.iter().skip(r.index + 1).filter(|i| matches!(i, Item::User { .. })).count(),
        loading: preview.is_none(),
        running: r.running,
        files: preview
            .map(|p| p.files.iter().map(|f| RewindFileDto { path: f.path.clone(), change: f.change, added: f.added, removed: f.removed }).collect())
            .unwrap_or_default(),
        can_restore: preview.is_some_and(|p| p.can_restore),
        reason: preview.and_then(|p| p.reason.clone()),
    })
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BayDto {
    pub id: BayId,
    pub private_shell: bool,
    pub kind: &'static str,
    pub title: String,
    pub cwd: String,
    /// The folder as the UI labels it ("Sessions › 2026-05-02 Fix login" or "~\code\app").
    pub folder: String,
    pub agent: Option<AgentDto>,
    /// Terminal bays: the shell they run (an id from `terminal_shells`, or the default).
    pub shell: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub copy_branch: Option<String>,
    /// A session's own terminal (shown in its drawer): the session.
    pub owner: Option<BayId>,
}

/// What the UI has of the bays: their order, and a signature of each and of each of its fields.
#[derive(Default)]
pub struct SentBays(Vec<SentBay>);

struct SentBay {
    id: BayId,
    sig: u64,
    fields: HashMap<String, u64>,
}

/// A signature of each of a bay's fields, its agent's own ones too ("agent.status").
fn field_sigs(bay: &Value) -> HashMap<String, u64> {
    let mut sigs = HashMap::new();
    for (k, v) in bay.as_object().into_iter().flatten() {
        match v.as_object().filter(|_| k == "agent") {
            Some(agent) => sigs.extend(agent.iter().map(|(k, v)| (format!("agent.{k}"), sig(v)))),
            None => {
                sigs.insert(k.clone(), sig(v));
            }
        }
    }
    sigs
}

/// The fields of `bay` whose signatures aren't in `was`, and null for the ones that went; its id too.
fn changed_fields(bay: Value, was: &HashMap<String, u64>, now: &HashMap<String, u64>) -> Value {
    let Value::Object(mut bay) = bay else { return bay };
    let news = |k: &str| was.get(k) != now.get(k);
    let mut agent = match bay.remove("agent") {
        Some(Value::Object(agent)) => agent.into_iter().filter(|(k, _)| news(&format!("agent.{k}"))).collect(),
        other => {
            bay.extend(other.map(|v| ("agent".to_owned(), v)));
            Map::new()
        }
    };
    bay.retain(|k, _| k == "id" || news(k));
    for k in was.keys().filter(|k| !now.contains_key(*k)) {
        match k.strip_prefix("agent.") {
            Some(k) => agent.insert(k.to_owned(), Value::Null),
            None => bay.insert(k.clone(), Value::Null),
        };
    }
    if !agent.is_empty() {
        bay.insert("agent".into(), Value::Object(agent));
    }
    Value::Object(bay)
}

impl SentBays {
    /// What to send of `bays`: all of them (the first) when they're new to the UI, or bays came,
    /// went or moved; otherwise only what changed of the ones that did (the second), so what shows
    /// the rest needn't render again.
    pub fn diff(&mut self, bays: Vec<BayDto>, full: bool) -> (Option<Vec<BayDto>>, Vec<Value>) {
        let json = |b: &BayDto| serde_json::to_value(b).unwrap_or_default();
        let same = !full && bays.len() == self.0.len() && bays.iter().zip(&self.0).all(|(now, was)| now.id == was.id);
        if !same {
            self.0 = bays.iter().map(|b| SentBay { id: b.id, sig: sig(b), fields: field_sigs(&json(b)) }).collect();
            return (Some(bays), Vec::new());
        }
        let mut changed = Vec::new();
        for (bay, was) in bays.iter().zip(&mut self.0) {
            let now = sig(bay);
            if now == was.sig {
                continue;
            }
            let bay = json(bay);
            let fields = field_sigs(&bay);
            changed.push(changed_fields(bay, &was.fields, &fields));
            (was.sig, was.fields) = (now, fields);
        }
        (None, changed)
    }

    /// Send all of `bay` next time, even if it hasn't changed.
    pub fn forget(&mut self, bay: BayId) {
        if let Some(b) = self.0.iter_mut().find(|b| b.id == bay) {
            b.sig = 0;
            b.fields.clear();
        }
    }
}

/// How a session is doing, naming the subagents it waits for.
fn agent_status(v: &AgentView) -> StatusDto {
    let mut status = status_dto(&v.status);
    if v.status == Status::Delegating {
        let mut running = v.subagents.iter().filter(|x| x.running());
        match (running.next(), running.count()) {
            (Some(x), 0) => status.label = format!("Waiting for {}", x.card.name),
            (Some(_), n) => status.label = format!("Waiting for {} subagents", n + 1),
            _ => {}
        }
    }
    status
}

/// `queue_edits`: the runtime lets queued messages be taken back or sent at once.
pub fn agent_dto(v: &AgentView, queue_edits: bool) -> AgentDto {
    use std::sync::atomic::Ordering;
    AgentDto {
        session_id: v.session_id.clone(),
        agents: v.agents.clone(),
        agent: v.agent.clone(),
        skills: v.skills.clone(),
        usage: v.usage.clone(),
        compare: v.compare,
        model: v.model.clone(),
        effort: v.effort.clone(),
        context_tier: v.context_tier.clone(),
        mode: mode_str(v.mode),
        status: agent_status(v),
        intent: v.intent.clone(),
        name: v.name.clone(),
        // A session whose worktree is being made shows its first message meanwhile.
        deferred: v.deferred && v.worktree_busy.is_none(),
        incognito: v.incognito,
        tokens_in: v.tokens_in,
        tokens_out: v.tokens_out,
        context: v.context,
        tool_count: v.tool_count,
        turns: v.turns,
        changed_files: v.files.clone(),
        busy_since: v.busy_since.filter(|_| v.status.is_busy()).map(|s| s.unix_ms),
        // One it's opened for too, before its first message.
        mission: v.mission_due.or(v.mission),
        canvases: v
            .canvases
            .iter()
            .map(|c| CanvasDto { instance_id: c.instance_id.clone(), canvas_id: c.canvas_id.clone(), title: c.title(), state: c.state(), has_edits: c.has_edits() })
            .collect(),
        apps: v.apps.iter().map(|a| AppTabDto { view: a.view, title: a.title.clone() }).collect(),
        attachments: v
            .attachments
            .iter()
            .map(|p| AttachmentDto { path: p.display().to_string(), name: crate::settings::dir_name(p), is_dir: crate::sight::at(p).is_dir })
            .collect(),
        auto_approve: v.auto_approve.load(Ordering::Relaxed),
        pending: v.pending_prompts(),
        memory_used: v.memory_used.len(),
        subagents_active: v.subagents_running(),
        project: v.project.name.clone(),
        project_key: v.project.key.clone(),
        sent_history: v.sent_history.iter().rev().take(50).rev().cloned().collect(),
        queued: v.queued_entries().map(|(m, key)| QueuedDto { text: m.text.clone(), files: m.files.clone(), steer: m.steer, key: key.filter(|_| queue_edits) }).collect(),
        can_rewind: v.can_rewind(),
        rewind: rewind_dto(v),
        handoff: v.handoff.as_ref().map(|h| HandoffDto { summary: h.summary.clone(), next: h.next.clone(), at: h.at * 1000 }),
        resumable: v.session_id.is_some() && v.has_history,
        premium_cost: v.premium_cost,
        worktree: worktree_dto(v),
        in_repo: v.folder_check.as_ref().map(|c| c.repo),
        // It depends on other agents: the core fills it in.
        overlap: None,
    }
}

/// Feeds what's written straight into a hasher.
struct HashWriter<'a>(&'a mut DefaultHasher);

impl std::io::Write for HashWriter<'_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.write(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Hash of a serializable value, to tell whether a snapshot changed (without building its JSON).
pub fn sig<T: Serialize>(v: &T) -> u64 {
    let mut h = DefaultHasher::new();
    let _ = serde_json::to_writer(HashWriter(&mut h), v);
    h.finish()
}

// ------------------------------------------------------------------ other domains

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MissionDto {
    pub id: u64,
    pub title: String,
    pub notes: String,
    pub dir: Option<String>,
    pub tags: Vec<String>,
    pub status: &'static str,
    pub created: i64,
    pub session_id: Option<String>,
    pub from_agent: bool,
    /// The session whose agent suggested it.
    pub source: Option<crate::missions::Source>,
    pub private: bool,
    pub finished: Option<i64>,
    pub bay: Option<BayId>,
}

pub fn mission_status_str(s: crate::missions::Status) -> &'static str {
    use crate::missions::Status;
    match s {
        Status::Idea => "idea",
        Status::Active => "active",
        Status::Review => "review",
        Status::Done => "done",
    }
}

pub fn mission_dto(m: &crate::missions::Mission) -> MissionDto {
    MissionDto {
        id: m.id,
        title: m.title.clone(),
        notes: m.notes.clone(),
        dir: m.dir.clone(),
        tags: m.tags.clone(),
        status: mission_status_str(m.status),
        created: m.created,
        session_id: m.session_id.clone(),
        from_agent: m.from_agent,
        source: m.source.clone(),
        private: m.private,
        finished: m.finished,
        bay: m.bay,
    }
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PastSessionDto {
    pub id: String,
    pub title: String,
    /// RFC 3339.
    pub modified: String,
    /// Unix seconds.
    pub modified_ts: i64,
    pub pinned: bool,
    /// Started outside Graysense (the Copilot CLI or another app).
    pub external: bool,
    pub folder: Option<String>,
    /// Open in a bay.
    pub open_bay: Option<BayId>,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionsDto {
    pub loaded: bool,
    pub items: Vec<PastSessionDto>,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryDto {
    pub id: u64,
    pub kind: &'static str,
    pub kind_label: &'static str,
    /// Project key, or `None` for everywhere.
    pub project: Option<String>,
    pub project_name: Option<String>,
    pub text: String,
    /// Only the current summary for a session can offer a next step.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
    pub state: &'static str,
    pub origin: &'static str,
    pub confidence: f32,
    pub pinned: bool,
    /// A change learning proposes: the new text, or `""` to delete it.
    pub proposal: Option<String>,
    pub created: i64,
    pub updated: i64,
    pub last_used: Option<i64>,
    pub uses: u32,
    pub reinforced: u32,
    pub sources: Vec<SourceDto>,
    pub history: Vec<RevisionDto>,
    pub commands: Vec<String>,
    pub stale: bool,
    pub user_owned: bool,
    pub archived_reason: Option<String>,
    /// Notes: their files, folders and links.
    pub attachments: Vec<NoteAttachmentDto>,
    pub votes: i32,
    pub opens: u32,
    pub last_opened: Option<i64>,
    /// Notes: how useful lately, from 0 to 1 (votes, opens and recalls, fading with time).
    pub relevance: f32,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NoteAttachmentDto {
    /// file, folder or link.
    pub kind: &'static str,
    pub name: String,
    /// The original path, or the URL.
    pub target: String,
    /// Graysense's copy of a file.
    pub stored: Option<String>,
    pub size: Option<u64>,
    /// The file (or Graysense's copy) is still there.
    pub exists: bool,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceDto {
    pub session: Option<String>,
    pub title: Option<String>,
    pub quote: Option<String>,
    pub at: i64,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RevisionDto {
    pub text: String,
    pub at: i64,
    pub why: String,
}

pub fn kind_str(k: Kind) -> &'static str {
    match k {
        Kind::Preference => "preference",
        Kind::Fact => "fact",
        Kind::Procedure => "procedure",
        Kind::Episode => "episode",
        Kind::Rule => "rule",
        Kind::Note => "note",
    }
}

pub fn parse_kind(s: &str) -> Option<Kind> {
    match s {
        "preference" => Some(Kind::Preference),
        "fact" => Some(Kind::Fact),
        "procedure" => Some(Kind::Procedure),
        "episode" => Some(Kind::Episode),
        "note" => Some(Kind::Note),
        _ => None,
    }
}

pub fn memory_dto(m: &Memory, now: i64, current_episode: bool) -> MemoryDto {
    let project = match &m.scope {
        Scope::Global => None,
        Scope::Project(key) => Some(key.clone()),
    };
    MemoryDto {
        id: m.id,
        kind: kind_str(m.kind),
        kind_label: m.kind.label(),
        project_name: project.as_deref().map(|k| std::path::Path::new(k).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| k.to_owned())),
        project,
        text: m.text.clone(),
        next: if current_episode || m.state == MemState::Pending { m.next.clone() } else { None },
        state: match m.state {
            MemState::Active => "active",
            MemState::Pending => "pending",
            MemState::Archived => "archived",
        },
        origin: match m.origin {
            Origin::User => "user",
            Origin::Learned => "learned",
            Origin::Agent => "agent",
        },
        confidence: m.confidence,
        pinned: m.pinned,
        proposal: m.proposal.as_ref().map(|p| match p {
            Proposal::Update(t) => t.clone(),
            Proposal::Delete => String::new(),
        }),
        created: m.created,
        updated: m.updated,
        last_used: m.last_used,
        uses: m.uses,
        reinforced: m.reinforced,
        sources: m.sources.iter().map(|s| SourceDto { session: s.session.clone(), title: s.title.clone(), quote: s.quote.clone(), at: s.at }).collect(),
        history: m.history.iter().map(|r| RevisionDto { text: r.text.clone(), at: r.at, why: r.why.clone() }).collect(),
        commands: m.commands.clone(),
        stale: m.is_stale(now),
        user_owned: m.is_user_owned(),
        archived_reason: (m.state == MemState::Archived).then(|| {
            let (label, detail) = m.archived_reason();
            match detail {
                Some(d) => format!("{label}: {d}"),
                None => label.to_owned(),
            }
        }),
        attachments: m
            .attachments
            .iter()
            .map(|a| NoteAttachmentDto {
                kind: match a.kind {
                    crate::memory::AttachKind::File => "file",
                    crate::memory::AttachKind::Folder => "folder",
                    crate::memory::AttachKind::Link => "link",
                },
                name: a.name.clone(),
                target: a.target.clone(),
                stored: a.stored.clone(),
                size: a.size,
                exists: a.kind == crate::memory::AttachKind::Link || a.there(),
            })
            .collect(),
        votes: m.votes,
        opens: m.opens,
        last_opened: m.last_opened,
        relevance: if m.kind == Kind::Note { 1.0 - (-m.relevance(now) / 2.0).exp() } else { 0.0 },
    }
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryStateDto {
    pub memories: Vec<MemoryDto>,
    /// When learning last ran (Unix seconds), and its error if it failed.
    pub last_run: Option<(i64, Option<String>)>,
    /// Conversations being read right now.
    pub learning: usize,
    /// Memories that say the same thing are being merged right now.
    pub tidying: bool,
    /// When memory was last tidied on this PC (Unix seconds).
    pub last_tidy: Option<i64>,
}

/// GitHub sync: where it's connected, what the last sync did, and what it waits on.
#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncDto {
    /// Git is installed (sync runs it).
    pub git: bool,
    /// `owner/name`, once a repository is chosen.
    pub repo: Option<String>,
    pub url: Option<String>,
    /// Who Graysense signs in to GitHub as.
    pub account: Option<String>,
    /// This PC's name, as it appears in commits.
    pub device: String,
    /// idle, connecting, fetching, merging, reconciling or pushing.
    pub phase: &'static str,
    pub busy: bool,
    pub last_sync: Option<i64>,
    pub last_error: Option<String>,
    pub report: Option<SyncReportDto>,
    /// Waiting for the user's answer.
    pub pending: Option<SyncPendingDto>,
    pub auto: bool,
    pub files: bool,
    pub settings: bool,
    pub missions: bool,
    /// This PC has changes the repository doesn't have yet.
    pub changes: bool,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncReportDto {
    pub at: i64,
    pub pulled: usize,
    pub removed: usize,
    pub pushed: usize,
    pub combined: usize,
    pub conflicts: usize,
    pub tidied: usize,
    pub review: usize,
    pub notes: Vec<String>,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SyncPendingDto {
    /// The repository is public: anyone could read what's synced.
    Public { repo: String },
    /// The repository and this PC both hold data: merge them, or take the repository's.
    Merge { repo: String, remote: SyncCountsDto, local: SyncCountsDto, from: Option<String>, at: Option<i64> },
    /// Most of what was synced is gone from one side: the repository (`here`, which this PC would
    /// remove too) or this PC (`there`, which the repository would lose). Remove them, or keep them.
    Removals { repo: String, here: usize, there: usize, known: usize },
}

#[derive(Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncCountsDto {
    pub memories: usize,
    pub notes: usize,
    pub missions: usize,
}

impl From<crate::sync::Counts> for SyncCountsDto {
    fn from(c: crate::sync::Counts) -> Self {
        SyncCountsDto { memories: c.memories, notes: c.notes, missions: c.missions }
    }
}

impl From<&crate::sync::Report> for SyncReportDto {
    fn from(r: &crate::sync::Report) -> Self {
        SyncReportDto { at: r.at, pulled: r.pulled, removed: r.removed, pushed: r.pushed, combined: r.combined, conflicts: r.conflicts, tidied: r.tidied, review: r.review, notes: r.notes.clone() }
    }
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpDto {
    pub loading: bool,
    pub servers: Option<Result<Vec<McpServerDto>, String>>,
    /// The agent whose live session reported the servers' status.
    pub live_bay: Option<BayId>,
    pub tools: Vec<(String, Result<Vec<McpToolDto>, String>)>,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpServerDto {
    pub name: String,
    pub enabled: bool,
    pub source: String,
    pub plugin: Option<String>,
    pub config: Option<Value>,
    pub status: Option<String>,
    pub error: Option<String>,
}

impl From<&McpServerInfo> for McpServerDto {
    fn from(s: &McpServerInfo) -> Self {
        McpServerDto { name: s.name.clone(), enabled: s.enabled, source: s.source.clone(), plugin: s.plugin.clone(), config: s.config.clone(), status: s.status.clone(), error: s.error.clone() }
    }
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpToolDto {
    pub name: String,
    pub description: Option<String>,
    pub has_ui: bool,
}

impl From<&McpToolInfo> for McpToolDto {
    fn from(t: &McpToolInfo) -> Self {
        McpToolDto { name: t.name.clone(), description: t.description.clone(), has_ui: t.has_ui }
    }
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PluginsDto {
    pub installed: Option<Result<Vec<PluginDto>, String>>,
    pub markets: Option<Result<Vec<MarketDto>, String>>,
    pub browse: Vec<(String, Result<Vec<MarketPluginDto>, String>)>,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PluginDto {
    pub name: String,
    pub marketplace: String,
    pub version: Option<String>,
    pub description: Option<String>,
    pub enabled: bool,
}

impl From<&PluginInfo> for PluginDto {
    fn from(p: &PluginInfo) -> Self {
        PluginDto { name: p.name.clone(), marketplace: p.marketplace.clone(), version: p.version.clone(), description: p.description.clone(), enabled: p.enabled }
    }
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MarketDto {
    pub name: String,
    pub source: String,
    pub is_default: bool,
}

impl From<&MarketInfo> for MarketDto {
    fn from(m: &MarketInfo) -> Self {
        MarketDto { name: m.name.clone(), source: m.source.clone(), is_default: m.is_default }
    }
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MarketPluginDto {
    pub name: String,
    pub description: Option<String>,
}

impl From<&MarketPlugin> for MarketPluginDto {
    fn from(m: &MarketPlugin) -> Self {
        MarketPluginDto { name: m.name.clone(), description: m.description.clone() }
    }
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelDto {
    pub id: String,
    pub name: String,
    pub multiplier: Option<f64>,
    pub category: Option<String>,
    pub efforts: Vec<String>,
    pub default_effort: Option<String>,
    pub contexts: Vec<ContextSize>,
}

impl From<&ModelInfo> for ModelDto {
    fn from(m: &ModelInfo) -> Self {
        ModelDto { id: m.id.clone(), name: m.name.clone(), multiplier: m.multiplier, category: m.category.clone(), efforts: m.efforts.clone(), default_effort: m.default_effort.clone(), contexts: m.contexts.clone() }
    }
}

/// App-wide state: the runtime, models, focus, folders.
/// What has to be set up before Copilot can be used.
#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SetupDto {
    /// "missing" (runtime not found or couldn't be unpacked), "signedOut" or "failed".
    pub kind: &'static str,
    pub detail: String,
    /// Trying again now.
    pub checking: bool,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppDto {
    /// idle, connecting, ready, failed.
    pub client: &'static str,
    pub client_error: Option<String>,
    /// What has to be set up before Copilot can be used (the setup card), if anything.
    pub setup: Option<SetupDto>,
    /// Who Copilot works as, once it says.
    pub account: Option<crate::agent::backend::Account>,
    /// Messages kept to send again.
    pub prompts: Vec<crate::prompts::SavedPrompt>,
    /// Named sets of sessions and terminals to open again.
    pub workspaces: Vec<super::workspaces::WorkspaceDto>,
    /// Refresh the expanded copy list after background Git operations finish.
    pub copy_revision: u64,
    pub models: Vec<ModelDto>,
    /// The model sessions start with when none is chosen, once known.
    pub runtime_model: Option<String>,
    pub focused: Option<BayId>,
    pub maximized: bool,
    /// The sessions shown side by side, in order (empty: one at a time).
    pub split: Vec<BayId>,
    pub version: String,
    pub sessions_root: String,
    pub default_dir: String,
    pub home: String,
    pub config_dir: String,
    pub search: SearchStatusDto,
    /// The user's premium allowance (None: unknown, not zero).
    pub quota: Option<crate::agent::backend::QuotaInfo>,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchStatusDto {
    pub building: bool,
    pub built: bool,
    pub sessions: usize,
    pub files: usize,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LogLineDto {
    pub bay: BayId,
    pub level: &'static str,
    pub text: String,
    pub at: i64,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToastDto {
    pub id: u64,
    pub level: &'static str,
    pub text: String,
    /// A button on the toast: its label and the action it runs.
    pub action: Option<(String, Value)>,
    /// It's about something private: it isn't shown on devices this PC is shared with.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub private: bool,
}

/// Text to put in a bay's message box (a message taken back to change).
#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FillDto {
    pub bay: BayId,
    pub text: String,
}

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StatsDto {
    pub cpu: f32,
    pub mem_used: u64,
    pub mem_total: u64,
    pub app_mem: u64,
    /// How long the numbers below cover (ms).
    pub window_ms: u64,
    /// Updates sent to the window (counted while the performance HUD is on).
    pub updates: u32,
    /// Their size as JSON.
    pub ui_bytes: u64,
    /// The slowest flush (ms).
    pub flush_max_ms: f32,
    /// The longest the core's lock was held (ms): the UI's actions wait that long.
    pub lock_max_ms: f32,
    /// The longest the window took to paint an update (ms): the next waits for it.
    pub paint_max_ms: f32,
}

/// One message to the UI: the domains that changed, transcript patches, and new toasts.
#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UiUpdate {
    pub seq: u64,
    /// A full snapshot: the UI replaces its state instead of merging.
    pub full: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app: Option<AppDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settings: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bays: Option<Vec<BayDto>>,
    /// What changed of the bays that did, when the set of bays didn't (`bays` is then left out).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub bay_changes: Vec<Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub transcripts: Vec<TranscriptPatch>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub subagents: Vec<SubagentsPatch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub missions: Option<Vec<MissionDto>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub organizer: Option<super::organize::OrganizerDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sessions: Option<SessionsDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memory: Option<MemoryStateDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sync: Option<SyncDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mcp: Option<McpDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plugins: Option<PluginsDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub update: Option<crate::update::UpdateStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stats: Option<StatsDto>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub activity: Vec<LogLineDto>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub toasts: Vec<ToastDto>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub fills: Vec<FillDto>,
}

impl UiUpdate {
    pub fn is_empty(&self) -> bool {
        self.app.is_none()
            && self.settings.is_none()
            && self.bays.is_none()
            && self.bay_changes.is_empty()
            && self.transcripts.is_empty()
            && self.subagents.is_empty()
            && self.missions.is_none()
            && self.organizer.is_none()
            && self.sessions.is_none()
            && self.memory.is_none()
            && self.sync.is_none()
            && self.mcp.is_none()
            && self.plugins.is_none()
            && self.update.is_none()
            && self.stats.is_none()
            && self.activity.is_empty()
            && self.toasts.is_empty()
            && self.fills.is_empty()
    }
}

/// Byte ranges in `s` as UTF-16 offsets (what JavaScript strings index by).
pub fn utf16_ranges(s: &str, ranges: &[std::ops::Range<usize>]) -> Vec<(usize, usize)> {
    let to16 = |byte: usize| s.get(..byte.min(s.len())).map(|p| p.encode_utf16().count()).unwrap_or(0);
    ranges.iter().map(|r| (to16(r.start), to16(r.end))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clipping_keeps_the_right_end_on_char_boundaries() {
        let s = "héllo wörld";
        assert!(clip_head(s, 2).starts_with('h'));
        assert_eq!(clip_head("short", 10), "short");
        // A long output keeps its end, cut where a character starts (here "ö" straddles the cut).
        let long = format!("{}ö{}", "a".repeat(OUTPUT_STEP - 1), "b".repeat(OUTPUT_WINDOW - 2));
        let shown = output_view(&long, 0);
        assert_eq!(shown, format!("… ({OUTPUT_STEP} earlier characters)\n{}", "b".repeat(OUTPUT_WINDOW - 2)));
        assert_eq!(output_view("short", 0), "short");
    }

    #[test]
    fn byte_ranges_become_utf16_offsets() {
        // "é" is 2 bytes but 1 UTF-16 unit; "🐟" is 4 bytes and 2 units.
        assert_eq!(utf16_ranges("é ab", &[3..5]), vec![(2, 4)]);
        assert_eq!(utf16_ranges("🐟x", &[4..5]), vec![(2, 3)]);
    }

    #[test]
    fn a_snapshot_s_signature_changes_with_it() {
        let a = serde_json::json!({ "title": "Fix the build", "busy": true });
        assert_eq!(sig(&a), sig(&a.clone()));
        assert_ne!(sig(&a), sig(&serde_json::json!({ "title": "Fix the build", "busy": false })));
    }

    #[test]
    fn only_the_bays_that_changed_go_out_until_bays_come_go_or_move() {
        let bay = |id: BayId, title: &str| BayDto { id, kind: "shell", title: title.into(), cwd: "C:\\app".into(), folder: "app".into(), agent: None, shell: None, private_shell: false, copy_branch: None, owner: None };
        let mut sent = SentBays::default();
        let (all, changed) = sent.diff(vec![bay(1, "one"), bay(2, "two")], false);
        assert_eq!((all.map(|b| b.len()), changed.len()), (Some(2), 0));
        // Nothing changed: nothing goes out.
        let (all, changed) = sent.diff(vec![bay(1, "one"), bay(2, "two")], false);
        assert!(all.is_none() && changed.is_empty());
        // One changed: only it goes out.
        let (all, changed) = sent.diff(vec![bay(1, "one"), bay(2, "two, renamed")], false);
        assert!(all.is_none());
        assert_eq!(changed, [serde_json::json!({ "id": 2, "title": "two, renamed" })]);
        // Moved, or one more: all of them.
        assert!(sent.diff(vec![bay(2, "two, renamed"), bay(1, "one")], false).0.is_some());
        assert!(sent.diff(vec![bay(2, "two, renamed"), bay(1, "one"), bay(3, "three")], false).0.is_some());
        // One the UI may show differently goes out again, unchanged.
        sent.forget(1);
        let (all, changed) = sent.diff(vec![bay(2, "two, renamed"), bay(1, "one"), bay(3, "three")], false);
        assert!(all.is_none());
        assert_eq!((changed.len(), &changed[0]["id"], &changed[0]["title"]), (1, &serde_json::json!(1), &serde_json::json!("one")));
        // A UI starting over gets them all.
        assert!(sent.diff(vec![bay(2, "two, renamed"), bay(1, "one"), bay(3, "three")], true).0.is_some());
    }

    #[test]
    fn an_agent_s_status_goes_out_without_the_rest_of_it() {
        let mut v = AgentView::new(1, std::env::temp_dir(), Mode::Interactive);
        v.files = (0..1000).map(|i| format!("src/file{i}.ts")).collect();
        let bay = |v: &AgentView, branch: Option<&str>| BayDto { id: 1, kind: "agent", title: "one".into(), cwd: "C:\\app".into(), folder: "app".into(), agent: Some(agent_dto(v, false)), shell: None, private_shell: false, copy_branch: branch.map(str::to_owned), owner: None };
        let mut sent = SentBays::default();
        sent.diff(vec![bay(&v, Some("fix"))], false);
        v.status = Status::Thinking;
        let (_, changed) = sent.diff(vec![bay(&v, None)], false);
        let status = serde_json::to_value(status_dto(&Status::Thinking)).unwrap();
        // A field that's gone is sent as null, so the UI doesn't keep what it was.
        assert_eq!(changed, [serde_json::json!({ "id": 1, "copyBranch": null, "agent": { "status": status } })]);
        // The UI showed a choice before the core had it: it's told everything, even if nothing changed.
        sent.forget(1);
        let (_, changed) = sent.diff(vec![bay(&v, None)], false);
        assert_eq!(changed[0]["agent"]["changedFiles"].as_array().map(Vec::len), Some(1000));
        assert!(sent.diff(vec![bay(&v, None)], false).1.is_empty());
    }

    /// What the UI has of `items` after `patch` (as the store folds it in).
    fn fold(ui: &mut Vec<Value>, p: &TranscriptPatch) {
        ui.resize(p.len, Value::Null);
        for v in ui.iter_mut().take(p.from) {
            *v = Value::Null;
        }
        for (i, item) in &p.items {
            let v = serde_json::to_value(item).unwrap();
            if *i < ui.len() {
                ui[*i] = v;
            } else {
                ui.push(v);
            }
        }
        for a in &p.appends {
            let s = ui[a.i][a.field].as_str().unwrap().to_owned() + &a.text;
            ui[a.i][a.field] = Value::String(s);
        }
    }

    #[test]
    fn a_long_conversation_goes_out_from_its_latest_turns_and_earlier_ones_when_asked() {
        let turn = |n: usize| [Item::User { text: format!("Question {n}"), files: vec![], took: None, event_id: None, tokens: 0 }, Item::Assistant { text: format!("Answer {n}"), done: true }];
        let mut items: Vec<Item> = (0..500).flat_map(turn).collect();
        let mut sent = SentItems::default();
        let mut ui = Vec::new();
        // The latest 300 items, from the start of a turn.
        let p = sent.patch(1, &items, false).unwrap();
        assert_eq!((p.from, p.items.len(), p.len), (700, 300, 1000));
        assert!(matches!(items[p.from], Item::User { .. }));
        fold(&mut ui, &p);
        // New items go out as before; the window stays.
        items.extend(turn(500));
        let p = sent.patch(1, &items, false).unwrap();
        assert_eq!((p.from, p.items.len()), (700, 2));
        fold(&mut ui, &p);
        // Asked for everything (to find in it): the earlier items go out, and only those.
        sent.show_from(0);
        let p = sent.patch(1, &items, false).unwrap();
        assert_eq!((p.from, p.items.len()), (0, 700));
        assert!(p.items.iter().all(|(i, _)| *i < 700));
        fold(&mut ui, &p);
        assert!(ui.iter().all(|v| !v.is_null()));
        // Done finding: the earlier items go again, without sending any.
        sent.show_latest();
        let p = sent.patch(1, &items, false).unwrap();
        assert_eq!((p.from, p.items.len()), (702, 0));
        fold(&mut ui, &p);
        assert_eq!(ui.iter().filter(|v| !v.is_null()).count(), 300);
        // A UI starting over gets the latest turns again.
        let p = sent.patch(1, &items, true).unwrap();
        assert_eq!(p.from, 702);
        // As the conversation grows, the window moves on a few hundred items at a time.
        let mut from = 702;
        let mut moves = 0;
        for n in 501..1000 {
            items.extend(turn(n));
            let p = sent.patch(1, &items, false).unwrap();
            if p.from != from {
                assert!(p.from > from + WINDOW / 2, "moved from {from} to {}", p.from);
                from = p.from;
                moves += 1;
            }
            assert!(p.len - p.from <= 2 * WINDOW + 2);
        }
        assert!((2..=4).contains(&moves), "{moves} moves");
    }

    #[test]
    fn a_streaming_answer_goes_out_as_what_was_added() {
        let mut items = vec![Item::User { text: "Explain".into(), files: vec![], took: None, event_id: None, tokens: 0 }, Item::Assistant { text: "The build".into(), done: false }];
        let mut sent = SentItems::default();
        let mut ui = Vec::new();
        fold(&mut ui, &sent.patch(1, &items, true).unwrap());
        // More text: only what was added goes out.
        let Item::Assistant { text, .. } = &mut items[1] else { unreachable!() };
        text.push_str(" runs in three stages.");
        let p = sent.patch(1, &items, false).unwrap();
        assert!(p.items.is_empty());
        assert_eq!(p.appends, vec![Append { i: 1, field: "text", text: " runs in three stages.".into() }]);
        fold(&mut ui, &p);
        // Nothing new: nothing goes out.
        assert!(sent.patch(1, &items, false).is_none());
        // Done (and its text replaced by the final one): the whole answer goes out once.
        items[1] = Item::Assistant { text: "The build runs in 3 stages.".into(), done: true };
        let p = sent.patch(1, &items, false).unwrap();
        assert_eq!((p.items.len(), p.appends.len()), (1, 0));
        fold(&mut ui, &p);
        assert_eq!(ui[1]["text"], "The build runs in 3 stages.");
    }

    #[test]
    fn a_command_s_output_goes_out_as_what_was_added_between_cuts() {
        let mut items = vec![tool_card("powershell", ToolState::Running, "")];
        let mut sent = SentItems::default();
        let mut ui = Vec::new();
        fold(&mut ui, &sent.patch(1, &items, true).unwrap());
        let mut full = 0;
        let mut bytes = 0;
        for n in 0..200 {
            let Item::Tool(c) = &mut items[0] else { unreachable!() };
            c.output.push_str(&format!("line {n:03} {}\n", "x".repeat(1000)));
            // As the core keeps its own copy short.
            if c.output.len() > 96_000 {
                let cut = c.output.len() - 64_000;
                c.output.drain(..cut);
                c.dropped += cut;
            }
            let p = sent.patch(1, &items, false).unwrap();
            full += p.items.len();
            bytes += p.appends.iter().map(|a| a.text.len()).sum::<usize>() + p.items.len() * OUTPUT_WINDOW;
            fold(&mut ui, &p);
            // What the UI has is always what it would get whole.
            let Item::Tool(c) = &items[0] else { unreachable!() };
            assert_eq!(ui[0]["output"], output_view(&c.output, c.dropped), "after line {n}");
        }
        // About 200 KB of output: the whole item went out only at the cuts, a step (16 KB) apart.
        assert!(full <= 13, "{full} whole updates");
        assert!(bytes < 650_000, "{bytes} bytes");
    }

    fn tool_card(name: &str, state: ToolState, result: &str) -> Item {
        Item::Tool(Box::new(agent::ToolCard {
            name: name.into(),
            title: None,
            intention: None,
            args: Value::Null,
            about: None,
            mcp_server: None,
            state,
            progress: None,
            output: String::new(),
            dropped: 0,
            result: Some(result.into()),
            error: None,
            exit_code: None,
            files: Vec::new(),
            lines: None,
            started: 0,
            elapsed: Some(0.2),
            has_app: false,
            stream: None,
        }))
    }

    #[test]
    fn a_long_conversation_can_go_out_in_pieces() {
        let mut items: Vec<Item> = (0..10).map(|n| tool_card("powershell", ToolState::Ok, &format!("{n}").repeat(1000))).collect();
        let mut sent = SentItems::default();
        sent.show_from(0);
        let mut ui = Vec::new();
        let mut pieces = Vec::new();
        loop {
            let p = sent.patch_up_to(1, &items, false, 3000).unwrap();
            assert_eq!(p.len, 10);
            pieces.push(p.items.len());
            fold(&mut ui, &p);
            if !p.more {
                break;
            }
            // What changes meanwhile goes out too.
            items[0] = tool_card("powershell", ToolState::Failed, "late");
        }
        assert_eq!(pieces, [3, 4, 3, 1]);
        assert_eq!((ui[0]["state"].as_str(), ui.iter().filter(|v| v.is_null()).count()), (Some("failed"), 0));
        assert!(sent.patch_up_to(1, &items, false, 3000).is_none());
    }

    #[test]
    fn only_the_subagents_that_came_or_changed_go_out() {
        let ev = |id: &str, agent: &str, ty: &str, data: Value| -> github_copilot_sdk::SessionEvent {
            serde_json::from_value(serde_json::json!({ "id": id, "timestamp": "2026-12-24T00:00:00Z", "type": ty, "agentId": agent, "data": data })).unwrap()
        };
        let start = |n: usize| ev(&format!("s{n}"), &format!("a{n}"), "subagent.started", serde_json::json!({ "toolCallId": format!("c{n}"), "agentDisplayName": format!("agent {n}") }));
        let ids = |p: SubagentsPatch| (p.all, p.list.into_iter().map(|x| x.id).collect::<Vec<_>>());
        let mut v = AgentView::new(1, std::env::temp_dir(), Mode::Interactive);
        let mut sent = SentSubagents::default();
        assert!(sent.patch(1, &v.subagents, false).is_none());
        v.apply(&start(1));
        v.apply(&start(2));
        assert_eq!(ids(sent.patch(1, &v.subagents, false).unwrap()), (false, vec!["a1".into(), "a2".into()]));
        assert!(sent.patch(1, &v.subagents, false).is_none());
        v.apply(&ev("t", "a2", "tool.execution_start", serde_json::json!({ "toolCallId": "x", "toolName": "view", "arguments": { "path": "a.ts" } })));
        v.apply(&start(3));
        assert_eq!(ids(sent.patch(1, &v.subagents, false).unwrap()), (false, vec!["a2".into(), "a3".into()]));
        // Some were taken back: the UI gets the ones there are.
        v.subagents.remove(0);
        assert_eq!(ids(sent.patch(1, &v.subagents, false).unwrap()), (true, vec!["a2".into(), "a3".into()]));
        v.subagents.clear();
        assert_eq!(ids(sent.patch(1, &v.subagents, false).unwrap()), (true, vec![]));
        assert!(sent.patch(1, &v.subagents, true).is_none());
    }

    #[test]
    fn an_edit_sends_its_result_once_as_a_counted_diff() {
        // As the edit tool reports it: a leading newline, absolute paths, and a removed "-- note" line.
        let diff = "\ndiff --git a/C:/app/q.sql b/C:/app/q.sql\nindex 0000000..0000000 100644\n--- a/C:/app/q.sql\n+++ b/C:/app/q.sql\n@@ -1,3 +1,3 @@\n select 1;\n--- note\n+-- a better note\n select 2;\n";
        let ItemDto::Tool(t) = item_dto(&tool_card("edit", ToolState::Ok, diff)) else { panic!("expected a tool") };
        let d = t.diff.as_ref().expect("a diff");
        assert_eq!((d.added, d.removed, d.truncated), (1, 1, false));
        assert!(d.text.starts_with("diff --git") && d.text.ends_with("select 2;"));
        assert!(t.result.is_none());
        // A summary isn't a diff, a shell's output is never taken for one, and a failed edit has none.
        for (name, state, result) in [("edit", ToolState::Ok, "File C:\\app\\q.sql updated with changes."), ("powershell", ToolState::Ok, diff), ("edit", ToolState::Failed, diff)] {
            let ItemDto::Tool(t) = item_dto(&tool_card(name, state, result)) else { panic!("expected a tool") };
            assert!(t.diff.is_none() && t.result.is_some(), "{name}");
        }
    }

    #[test]
    fn a_long_diff_is_cut_at_a_line_end_and_counted_whole() {
        let lines: String = (0..5000).map(|i| format!("+line {i}\n")).collect();
        let d = diff_dto(&format!("--- a/dev/null\n+++ b/C:/app/big.txt\n@@ -1,0 +1,5000 @@\n{lines}"), None).expect("a diff");
        assert!(d.truncated && d.text.len() <= MAX_OUTPUT);
        assert!(d.text.lines().last().is_some_and(|l| l.starts_with("+line ")));
        assert_eq!((d.added, d.removed), (5000, 0));
    }

    #[test]
    fn a_diff_the_cli_cut_short_is_marked_and_counted_by_the_cli() {
        // The CLI keeps the start of a long result, cut mid-line, and says where the rest went.
        let lines: String = (0..300).map(|i| format!("+line {i}\n")).collect();
        let whole = format!("diff --git a/C:/app/a.txt b/C:/app/a.txt\ncreate file mode 100644\n--- a/dev/null\n+++ b/C:/app/a.txt\n@@ -1,0 +1,300 @@\n{lines}diff --git a/C:/app/b.txt b/C:/app/b.txt\n--- a/C:/app/b.txt\n+++ b/C:/app/b.txt\n@@ -1 +1 @@\n-b\n+B\n");
        let note = "\n\n[Truncated — full output (3.1 KB) temporarily saved to C:\\Temp\\1-copilot-tool-output-x.txt]";
        // Cut inside a line: the half line goes, and the CLI's own counts stand for the diff's.
        let at = whole.find("+line 50\n").unwrap() + 4;
        let d = diff_dto(&format!("{}{note}", &whole[..at]), Some((301, 1))).expect("a diff");
        assert!(d.truncated && d.text.ends_with("\n+line 49"), "{}", &d.text[d.text.len() - 20..]);
        assert_eq!((d.added, d.removed), (301, 1));
        // Cut inside the next file's header: that file goes too.
        let at = whole.find("--- a/C:/app/b.txt").unwrap() + 8;
        let d = diff_dto(&format!("{}{note}", &whole[..at]), None).expect("a diff");
        assert!(d.truncated && !d.text.contains("b.txt") && d.text.ends_with("\n+line 299"));
        assert_eq!((d.added, d.removed), (300, 0));
    }
}
