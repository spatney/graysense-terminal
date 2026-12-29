//! The commands the UI invokes. Core actions run off the main thread (`async` commands): the
//! core's thread makes window calls that wait for the main thread.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{Value, json};
use tauri::ipc::Channel;
use tauri::State;

use crate::agent::BayId;
use crate::engine::actions::Action;
use crate::engine::dto::{UiUpdate, utf16_ranges};
use crate::engine::pace::Pace;
use crate::engine::{Core, ShellCommand, perf, terminal_id};
use crate::terminal::{Launch, Shell, TerminalEvent, TerminalInfo, TerminalShell, Terminals, shells};

pub struct CoreState(pub Arc<Mutex<Core>>);

/// Everything the UI shows, for a UI that's starting (or reloading).
#[tauri::command(async)]
pub fn snapshot(core: State<'_, CoreState>) -> UiUpdate {
    let (pending, full) = {
        let mut c = core.0.lock();
        let held = Instant::now();
        let out = c.snapshot();
        perf::held(held);
        out
    };
    pending.wait();
    if tracing::enabled!(tracing::Level::DEBUG) {
        tracing::debug!(bytes = perf::json_size(&full), transcripts = full.transcripts.len(), "snapshot");
    }
    full
}

/// Run one action; what it changed reaches the UI (as an update) before the result does.
#[tauri::command(async)]
pub fn act(core: State<'_, CoreState>, action: Action) -> Result<Value, String> {
    let (result, out) = {
        let mut c = core.0.lock();
        let held = Instant::now();
        let result = c.act(action);
        let out = c.send_out();
        perf::held(held);
        (result, out)
    };
    out.wait();
    result
}

/// The page has painted update `seq`: the next can come.
#[tauri::command]
pub fn painted(pace: State<'_, Arc<Pace>>, seq: u64) {
    pace.painted(seq);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub kind: &'static str,
    pub session_id: Option<String>,
    pub path: Option<String>,
    pub title: String,
    pub location: String,
    pub modified: i64,
    pub snippet: String,
    pub snippet_ranges: Vec<(usize, usize)>,
    pub title_ranges: Vec<(usize, usize)>,
    pub line: Option<usize>,
}

/// Search sessions and the files in session folders (an empty query lists recent ones).
#[tauri::command(async)]
pub fn search(core: State<'_, CoreState>, query: String, limit: Option<usize>) -> Vec<SearchHit> {
    let index = {
        let mut c = core.0.lock();
        if query.trim().is_empty() {
            c.refresh_search_index(false);
        }
        c.search_index()
    };
    index
        .search(&query, limit.unwrap_or(40).min(200))
        .into_iter()
        .map(|hit| {
            let doc = index.doc(&hit);
            let (kind, session_id, path) = match &doc.kind {
                crate::search::DocKind::Session(id) => ("session", Some(id.clone()), None),
                crate::search::DocKind::File(p) => ("file", None, Some(p.display().to_string())),
            };
            SearchHit {
                kind,
                session_id,
                path,
                title: doc.title.clone(),
                location: doc.location.clone(),
                modified: doc.modified,
                snippet_ranges: utf16_ranges(&hit.snippet, &hit.snippet_ranges),
                title_ranges: utf16_ranges(&doc.title, &hit.title_ranges),
                snippet: hit.snippet,
                line: hit.line,
            }
        })
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppViewDto {
    pub id: u64,
    pub bay: BayId,
    pub title: String,
    pub server: String,
    pub tool: String,
    pub tool_call_id: String,
    pub args: Value,
    /// The tool's result as an MCP `CallToolResult`.
    pub result: Value,
}

/// Convert a Copilot `tool.execution_complete` result into an MCP `CallToolResult`.
fn call_tool_result(result: &Value) -> Value {
    let content = match result.get("contents").and_then(|c| c.as_array()) {
        Some(blocks) if !blocks.is_empty() => Value::Array(blocks.clone()),
        _ => json!([{ "type": "text", "text": result.get("content").and_then(|c| c.as_str()).unwrap_or("") }]),
    };
    let mut out = json!({ "content": content });
    if let Some(sc) = result.get("structuredContent").filter(|v| !v.is_null()) {
        out["structuredContent"] = sc.clone();
    }
    if let Some(meta) = result.get("mcpResultMeta").filter(|v| !v.is_null()) {
        out["_meta"] = meta.clone();
    }
    out
}

/// What an MCP App was opened with (its page: [`crate::mcp_app`]).
#[tauri::command(async)]
pub fn app_view(core: State<'_, CoreState>, view: u64) -> Result<AppViewDto, String> {
    let c = core.0.lock();
    let a = c.app_view(view).ok_or("That app is closed.")?;
    Ok(AppViewDto {
        id: a.id,
        bay: a.bay,
        title: a.title.clone(),
        server: a.server.clone(),
        tool: a.tool.clone(),
        tool_call_id: a.tool_call_id.clone(),
        args: a.args.clone(),
        result: call_tool_result(&a.result),
    })
}

#[tauri::command(async)]
pub fn list_dir(path: String) -> Result<Vec<crate::util::DirEntry>, String> {
    crate::util::list_dir(Path::new(&path))
}

#[tauri::command(async)]
pub fn complete_path(directory: String, prefix: String) -> Result<Vec<crate::util::DirEntry>, String> {
    crate::util::complete_path(Path::new(&directory), &prefix)
}

fn attachment_bytes<'a>(request: &'a tauri::ipc::Request<'_>) -> Result<std::borrow::Cow<'a, [u8]>, String> {
    Ok(match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.into(),
        // Without the IPC protocol (its postMessage fallback), bytes arrive as a JSON array.
        tauri::ipc::InvokeBody::Json(value) => <Vec<u8> as serde::Deserialize>::deserialize(value).map_err(|_| "Invalid attachment data.")?.into(),
    })
}

/// Keep an image pasted into a message box (the request body is its bytes); returns its path, to
/// attach.
#[tauri::command(async)]
pub fn save_pasted_image(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let bytes = attachment_bytes(&request)?;
    let dir = crate::settings::config_dir().join("pasted-images");
    crate::util::save_pasted_image(&dir, &bytes).map(|p| p.display().to_string())
}

/// Only the file name crosses IPC, never a destination chosen by the browser.
#[tauri::command(async)]
pub fn save_remote_attachment(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    use base64::Engine;
    let name = request.headers().get("x-graysense-name")
        .filter(|h| h.len() <= 1024)
        .and_then(|h| base64::engine::general_purpose::STANDARD.decode(h.as_bytes()).ok())
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .ok_or("Invalid attachment name.")?;
    let bytes = attachment_bytes(&request)?;
    let dir = crate::settings::config_dir().join("remote-attachments");
    crate::util::save_remote_attachment(&dir, &name, &bytes).map(|p| p.display().to_string())
}

/// The start of a text file, for a preview (`None` for binaries).
#[tauri::command(async)]
pub fn read_text(path: String) -> Result<Option<String>, String> {
    crate::util::read_text_head(Path::new(&path), 256 * 1024)
}

fn editor_folder(core: &CoreState, bay: BayId) -> Result<PathBuf, String> {
    let c = core.0.lock();
    let agent = c.agent(bay).ok_or("That session is closed.")?;
    if agent.worktree_from.is_some() || agent.worktree_busy.is_some() {
        return Err("Wait for the separate copy to be ready.".into());
    }
    Ok(agent.cwd.clone())
}

#[tauri::command(async)]
pub fn read_session_file(core: State<'_, CoreState>, bay: BayId, path: String) -> Result<crate::editor::Document, String> {
    crate::editor::read(&editor_folder(&core, bay)?, Path::new(&path))
}

#[tauri::command(async)]
pub fn save_session_file(core: State<'_, CoreState>, bay: BayId, path: String, revision: String, text: String) -> Result<String, String> {
    crate::editor::save(&editor_folder(&core, bay)?, Path::new(&path), &revision, text)
}

/// An image file's bytes, for a preview (only image files).
#[tauri::command(async)]
pub fn read_image(path: String) -> Result<tauri::ipc::Response, String> {
    crate::util::read_image(Path::new(&path)).map(tauri::ipc::Response::new)
}

/// What was done in a session's worktree (and the diff, if `diff`), before it's merged or closed.
#[tauri::command(async)]
pub fn worktree_review(path: String, diff: bool) -> Result<crate::worktree::Review, String> {
    let info = crate::worktree::detect(Path::new(&path)).ok_or("That isn't a worktree Graysense made.")?;
    crate::worktree::review(&info, diff)
}

#[tauri::command(async)]
pub fn worktree_list(core: State<'_, CoreState>, project: Option<String>) -> Result<Vec<crate::worktree::Info>, String> {
    let mut folders = core.0.lock().copy_folders();
    if let Some(dir) = project {
        folders.push(PathBuf::from(dir));
    }
    crate::worktree::manager::list(folders)
}

#[tauri::command(async)]
pub fn worktree_details(path: String) -> Result<crate::worktree::manager::Details, String> {
    crate::worktree::manager::details(Path::new(&path))
}

#[tauri::command(async)]
pub fn worktree_cleanup(core: State<'_, CoreState>, path: String, id: String) -> Result<(), String> {
    let path = Path::new(&path);
    crate::worktree::manager::cleanup(path, &id, || core.0.lock().copy_in_use(path))
}

fn session_copy(c: &Core, bay: BayId, path: &str) -> Result<crate::worktree::Info, String> {
    let v = c.agent(bay).ok_or("That session is closed.")?;
    if let Some(busy) = v.worktree_busy {
        return Err(format!("{busy} Wait for it to finish."));
    }
    v.worktree.clone().filter(|w| w.path == Path::new(path)).ok_or_else(|| "The session's working folder changed.".into())
}

#[tauri::command(async)]
pub fn worktree_setup(core: State<'_, CoreState>, bay: BayId, path: String) -> Result<crate::worktree::setup::Setup, String> {
    let info = session_copy(&core.0.lock(), bay, &path)?;
    crate::worktree::setup::inspect(&info)
}

/// No setup command is ever injected into a running shell.
#[tauri::command(async)]
pub fn worktree_apply_setup(core: State<'_, CoreState>, bay: BayId, path: String, configs: Vec<String>, command: String) -> Result<(), String> {
    if command.chars().any(char::is_control) {
        return Err("Enter a single setup command.".into());
    }
    let info = session_copy(&core.0.lock(), bay, &path)?;
    crate::worktree::setup::copy_configs(&info, &configs)?;
    let command = command.trim();
    if !command.is_empty() {
        let out = {
            let mut c = core.0.lock();
            if session_copy(&c, bay, &path)? != info || !info.path.is_dir() {
                return Err("The separate copy changed. No command was run.".into());
            }
            c.new_shell(info.path, None, Some(ShellCommand::Type(command.to_owned())), None);
            c.send_out()
        };
        out.wait();
    }
    Ok(())
}

// ------------------------------------------------------------------ terminals

#[tauri::command(async)]
pub fn terminal_shells(core: State<'_, CoreState>) -> Vec<TerminalShell> {
    let custom = core.0.lock().settings.shell.clone();
    shells::available(custom.as_deref()).iter().enumerate().map(|(i, s)| s.describe(i == 0)).collect()
}

/// Start (or restart) a terminal bay's shell, streaming what it prints to `on_event`.
#[tauri::command(async)]
pub fn terminal_spawn(core: State<'_, CoreState>, terminals: State<'_, Terminals>, bay: BayId, cols: u16, rows: u16, on_event: Channel<TerminalEvent>) -> Result<TerminalInfo, String> {
    let (cwd, shell, custom, command, integrated) = {
        let mut c = core.0.lock();
        let (cwd, shell) = c.shell_bay(bay).ok_or("That terminal is closed.")?;
        (cwd, shell, c.settings.shell.clone(), c.take_shell_command(bay), c.settings.shell_integration)
    };
    if !cwd.is_dir() {
        return Err(format!("Can't start the terminal: {} is no longer a folder.", cwd.display()));
    }
    let login = matches!(command, Some(ShellCommand::CopilotLogin));
    let command = match command {
        // Extract outside the core lock. Run the full CLI directly in the PTY, not the agent
        // runtime or a command resolved by the user's shell (which might even be WSL).
        Some(ShellCommand::CopilotLogin) if github_copilot_sdk::HAS_BUNDLED_CLI => {
            let cli = github_copilot_sdk::install_bundled_cli().ok_or("Couldn't unpack the Copilot CLI. Try signing in again or reinstall Graysense.")?;
            let shell = Shell::new("copilot-login", "Copilot sign-in", cli, &["login"]);
            return terminals.spawn(Launch { id: terminal_id(bay), cwd, shell, cols, rows, command: None }, on_event);
        }
        // Development builds only cache the runtime and still use the developer's CLI.
        Some(ShellCommand::CopilotLogin) => Some("copilot login".into()),
        Some(ShellCommand::Type(text)) => Some(text),
        None => None,
    };
    let mut shell = shells::resolve(shell.as_deref(), custom.as_deref()).ok_or("Graysense couldn't find a shell on this computer.")?;
    if integrated {
        shell = crate::terminal::integration::integrate(shell, std::env::var("PROMPT").ok().as_deref());
    }
    let mut info = terminals.spawn(Launch { id: terminal_id(bay), cwd, shell, cols, rows, command }, on_event)?;
    if login {
        info.shell_id = "copilot-login".into();
    }
    Ok(info)
}

#[derive(Serialize)]
pub struct Ran {
    /// The terminal.
    pub bay: BayId,
    /// It's the session's own (in its drawer).
    pub own: bool,
}

/// Run `command`, shown in session `bay` as `lang`: in a terminal its commands run in, if one is
/// free and still in the session's folder, or else in a new one.
#[tauri::command(async)]
pub fn run_command(core: State<'_, CoreState>, terminals: State<'_, Terminals>, bay: BayId, command: String, lang: Option<String>) -> Result<Ran, String> {
    let command = crate::terminal::runnable(&command)?;
    let (folder, open, custom) = {
        let c = core.0.lock();
        (c.terminal_folder(bay)?, c.shells_for(bay), c.settings.shell.clone())
    };
    // Looking for shells, and at what's running in one, isn't for under the core's lock.
    let shells = shells::available(custom.as_deref());
    // Without a shell that reads it, it runs in the usual one.
    let reads = lang.and_then(|lang| shells::reading(&shells, &lang));
    let syntax = reads.map(|i| shells[i].syntax());
    let free = open.into_iter().find(|(id, cwd)| crate::sessions::is_under(cwd, &folder) && terminals.run_if_free(&terminal_id(*id), &command, syntax));
    let (ran, out) = {
        let mut c = core.0.lock();
        let id = match free {
            Some((id, _)) => {
                c.focus(id);
                id
            }
            None => c.run_in_new_shell(bay, folder, reads.filter(|&i| i > 0).map(|i| shells[i].id.clone()), command),
        };
        (Ran { bay: id, own: c.shell_owner(id) == Some(bay) }, c.send_out())
    };
    out.wait();
    Ok(ran)
}

/// What each path is: "file", "dir" or null (not there), for links in terminals.
#[tauri::command(async)]
pub fn path_kinds(paths: Vec<String>) -> Vec<Option<&'static str>> {
    paths.iter().map(|p| std::fs::metadata(p).ok().map(|m| if m.is_dir() { "dir" } else { "file" })).collect()
}

/// Type into a terminal. Not async, so keystrokes arrive in order.
#[tauri::command]
pub fn terminal_write(terminals: State<'_, Terminals>, bay: BayId, data: String) -> Result<(), String> {
    terminals.write(&terminal_id(bay), &data)
}

#[tauri::command]
pub fn terminal_resize(terminals: State<'_, Terminals>, bay: BayId, cols: u16, rows: u16) -> Result<(), String> {
    terminals.resize(&terminal_id(bay), cols, rows)
}

/// Hold a terminal's output while xterm.js catches up, or let it flow.
#[tauri::command]
pub fn terminal_pause(terminals: State<'_, Terminals>, bay: BayId, paused: bool) -> Result<(), String> {
    terminals.set_paused(&terminal_id(bay), paused)
}

#[tauri::command(async)]
pub fn terminal_kill(terminals: State<'_, Terminals>, bay: BayId) {
    terminals.kill(&terminal_id(bay));
}

// ------------------------------------------------------------------ window

fn parse_hex_color(value: &str) -> Option<tauri::window::Color> {
    let hex = value.strip_prefix('#')?;
    if hex.len() != 6 || !hex.is_ascii() {
        return None;
    }
    let channel = |at: usize| u8::from_str_radix(&hex[at..at + 2], 16).ok();
    Some(tauri::window::Color(channel(0)?, channel(2)?, channel(4)?, 255))
}

/// Show the main window. It starts hidden; the UI calls this once its first screen is painted,
/// so a launch never flashes an empty window or the wrong theme.
#[tauri::command]
pub fn window_reveal(window: tauri::WebviewWindow, background: Option<String>) {
    if let Some(color) = background.as_deref().and_then(parse_hex_color) {
        let _ = window.set_background_color(Some(color));
    }
    crate::window::reveal(&window);
}

/// The page is asking whether to close: it can have been closed from the taskbar, minimized or
/// behind other windows.
#[tauri::command]
pub fn close_heard(window: tauri::WebviewWindow, closing: State<'_, crate::window::Closing>) {
    closing.heard();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

/// Close, whatever it stops: the user said so.
#[tauri::command]
pub fn close_now(app: tauri::AppHandle) {
    app.exit(0);
}

/// Something went wrong in the page: only the log can tell afterwards.
#[tauri::command]
pub fn page_error(text: String) {
    tracing::error!("in the page: {}", crate::engine::dto::clip_head(&text, 4_000));
}

/// Paint the native title bar and frame in the theme's colours.
#[tauri::command]
pub fn window_theme(window: tauri::Window, caption: String, text: String, border: String, dark: bool) {
    if let Some(color) = parse_hex_color(&caption) {
        let _ = window.set_background_color(Some(color));
    }
    crate::win::apply_theme(&window, &caption, &text, &border, dark);
}
