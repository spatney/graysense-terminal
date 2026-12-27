//! Terminal bays: shells in pseudoterminals (ConPTY on Windows) streamed to xterm.js.
//!
//! A terminal is a [`Session`]: a shell in a PTY and four threads. One reads what the shell
//! prints and one sends it to the UI over the terminal's channel as text, batched when it comes
//! faster than it can be sent. One writes keystrokes in the order they came, and one waits for
//! the shell to end, then says so after its last output. The UI pauses the output while xterm.js
//! is behind (a command printing a flood): the reader stops reading, the PTY's buffer fills and
//! the command waits, as in any terminal. A terminal can open with a command to run: it's typed
//! once the shell has drawn its prompt. One waiting at an empty prompt can be given more.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use portable_pty::{Child, ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
use tauri::ipc::Channel;

pub mod integration;
pub mod shells;
mod utf8;

pub use shells::{Shell, Syntax};

const READ_CHUNK: usize = 64 * 1024;
/// The most one output event carries when output queues up faster than it's sent.
const MAX_BATCH: usize = 256 * 1024;
/// How long a shell that ended has to hand over the rest of its output.
const DRAIN_GRACE: Duration = Duration::from_secs(2);
/// A command to run is typed once the shell has printed and then been quiet this long...
const PROMPT_QUIET: Duration = Duration::from_millis(300);
/// ...or, if it prints nothing, after this long.
const PROMPT_WAIT: Duration = Duration::from_secs(5);

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TerminalEvent {
    /// What the shell printed, escapes and all.
    Output { data: String },
    /// A command was entered here, not in the UI.
    Entered,
    /// The shell ended, after its last output.
    Exit { code: Option<u32> },
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub id: String,
    pub shell_id: String,
    pub shell_name: String,
    pub cwd: String,
    pub pid: Option<u32>,
    /// Windows' build number, which decides how xterm.js treats ConPTY.
    pub windows_build: Option<u32>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TerminalShell {
    pub id: String,
    pub name: String,
    pub path: String,
    pub default: bool,
}

pub struct Launch {
    pub id: String,
    pub cwd: PathBuf,
    pub shell: Shell,
    pub cols: u16,
    pub rows: u16,
    /// A command to run once the shell is ready, as if typed.
    pub command: Option<String>,
}

/// Every open terminal, by id (Tauri managed state).
#[derive(Default, Clone)]
pub struct Terminals {
    sessions: Arc<Mutex<HashMap<String, Arc<Session>>>>,
}

/// The environment a terminal starts with: Graysense's own, marked as a 256-colour terminal.
fn environment() -> Vec<(OsString, OsString)> {
    let mut env: Vec<(OsString, OsString)> = std::env::vars_os()
        .filter(|(k, _)| !matches!(k.to_string_lossy().to_ascii_uppercase().as_str(), "TERM" | "COLORTERM" | "TERM_PROGRAM" | "TERM_PROGRAM_VERSION"))
        .collect();
    env.push(("TERM".into(), "xterm-256color".into()));
    env.push(("COLORTERM".into(), "truecolor".into()));
    env.push(("TERM_PROGRAM".into(), "Graysense".into()));
    env.push(("TERM_PROGRAM_VERSION".into(), env!("CARGO_PKG_VERSION").into()));
    env
}

impl Terminals {
    /// Start `launch.shell`, streaming what it prints, then how it ended, to `events`.
    pub fn spawn(&self, launch: Launch, events: Channel<TerminalEvent>) -> Result<TerminalInfo, String> {
        if let Some(old) = self.sessions.lock().unwrap().remove(&launch.id) {
            // The UI reloaded and is starting this bay's shell again.
            old.kill();
        }
        let size = pty_size(launch.cols, launch.rows);
        let pair = native_pty_system().openpty(size).map_err(|e| format!("Couldn't open a terminal: {e}"))?;
        let mut command = CommandBuilder::new(&launch.shell.program);
        command.args(&launch.shell.args);
        command.cwd(&launch.cwd);
        command.env_clear();
        for (key, value) in environment() {
            command.env(key, value);
        }
        for (key, value) in &launch.shell.env {
            command.env(key, value);
        }
        let mut child = pair.slave.spawn_command(command).map_err(|e| format!("Couldn't start {}: {e}", launch.shell.name))?;
        drop(pair.slave);

        let pid = child.process_id();
        let ends = pair.master.try_clone_reader().and_then(|reader| Ok((reader, pair.master.take_writer()?)));
        let (reader, writer) = match ends {
            Ok(ends) => ends,
            Err(e) => {
                let _ = child.kill();
                return Err(format!("Couldn't connect to {}: {e}", launch.shell.name));
            }
        };

        let (input, keystrokes) = mpsc::channel::<Vec<u8>>();
        let session = Arc::new(Session {
            input: Mutex::new(Some(input)),
            master: Mutex::new(Some(pair.master)),
            killer: Mutex::new(child.clone_killer()),
            pid,
            syntax: launch.shell.syntax(),
            at_prompt: AtomicBool::new(false),
            exited: AtomicBool::new(false),
            flow: Flow::default(),
            outlet: Mutex::new(Outlet { events, ended: false }),
        });
        let id = launch.id;
        self.sessions.lock().unwrap().insert(id.clone(), session.clone());

        let (chunks, received) = mpsc::channel::<Vec<u8>>();
        let (drained, all_sent) = mpsc::channel::<()>();
        let (reading, sending, waiting) = (session.clone(), session.clone(), session.clone());
        let sessions = self.sessions.clone();
        let waiting_id = id.clone();
        let command = launch.command;
        let threads: [(&str, Box<dyn FnOnce() + Send>); 4] = [
            ("input", Box::new(move || write_input(writer, keystrokes))),
            ("read", Box::new(move || read_output(reader, chunks, &reading.flow))),
            ("output", Box::new(move || send_output(&sending, received, drained, command))),
            (
                "wait",
                Box::new(move || {
                    wait_for_exit(&waiting, child, all_sent);
                    let mut open = sessions.lock().unwrap();
                    if open.get(&waiting_id).is_some_and(|s| Arc::ptr_eq(s, &waiting)) {
                        open.remove(&waiting_id);
                    }
                }),
            ),
        ];
        for (name, run) in threads {
            if let Err(e) = std::thread::Builder::new().name(format!("terminal-{name}")).spawn(run) {
                session.kill();
                self.sessions.lock().unwrap().remove(&id);
                return Err(format!("Couldn't start the terminal: {e}"));
            }
        }
        Ok(TerminalInfo { id, shell_id: launch.shell.id, shell_name: launch.shell.name, cwd: launch.cwd.display().to_string(), pid, windows_build: windows_build() })
    }

    pub fn write(&self, id: &str, data: &str) -> Result<(), String> {
        let session = self.get(id)?;
        // xterm.js also says when the terminal gets or loses the keyboard: that isn't typing.
        if !data.replace("\x1b[I", "").replace("\x1b[O", "").is_empty() {
            session.at_prompt.store(false, Ordering::Release);
        }
        let input = session.input.lock().unwrap();
        match input.as_ref() {
            Some(input) if input.send(data.as_bytes().to_vec()).is_ok() => Ok(()),
            _ => Err(ENDED.into()),
        }
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let session = self.get(id)?;
        let master = session.master.lock().unwrap();
        match master.as_ref() {
            Some(master) => master.resize(pty_size(cols, rows)).map_err(|e| format!("Couldn't resize the terminal: {e}")),
            None => Ok(()),
        }
    }

    pub fn set_paused(&self, id: &str, paused: bool) -> Result<(), String> {
        self.get(id)?.flow.set(paused);
        Ok(())
    }

    pub fn kill(&self, id: &str) {
        if let Ok(session) = self.get(id) {
            session.kill();
        }
    }

    pub fn kill_all(&self) {
        let open: Vec<Arc<Session>> = self.sessions.lock().unwrap().values().cloned().collect();
        for session in open {
            session.kill();
        }
    }

    /// How many have something running in them, not just their shell at its prompt. (What runs
    /// inside WSL can't be told from here.)
    pub fn busy(&self) -> usize {
        let shells: Vec<u32> = self.sessions.lock().unwrap().values().filter(|s| !s.exited.load(Ordering::Acquire)).filter_map(|s| s.pid).collect();
        if shells.is_empty() {
            return 0;
        }
        let processes = processes();
        shells.into_iter().filter(|&shell| runs_something(&processes, shell)).count()
    }

    /// Run `command` in terminal `id` if its shell is free for it: it reads `syntax` and waits at
    /// an empty prompt, with nothing it started still running. False: it was left alone. Typed
    /// anywhere else, a command could answer a question, or go to an editor or another computer.
    /// Only shells that mark their prompts (shell integration) can be told to be free.
    pub fn run_if_free(&self, id: &str, command: &str, syntax: Option<Syntax>) -> bool {
        let Ok(session) = self.get(id) else { return false };
        let free = syntax.is_none_or(|s| s == session.syntax)
            && session.at_prompt.load(Ordering::Acquire)
            && session.pid.is_some_and(|pid| !runs_something(&processes(), pid))
            // Taken last, so a prompt gets one command.
            && session.at_prompt.swap(false, Ordering::AcqRel);
        if free {
            session.emit(TerminalEvent::Entered);
            session.type_in(command);
        }
        free
    }

    fn get(&self, id: &str) -> Result<Arc<Session>, String> {
        self.sessions.lock().unwrap().get(id).cloned().ok_or_else(|| ENDED.into())
    }
}

const ENDED: &str = "That terminal has ended.";

/// `command` as it can be typed. One with characters that don't show is refused: it could do
/// something else than it seems to.
pub fn runnable(command: &str) -> Result<String, String> {
    let command = command.replace("\r\n", "\n");
    // Control characters (a carriage return alone is Enter), and what reorders the text around it.
    let hidden = |c: char| (c.is_control() && c != '\n' && c != '\t') || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}');
    if command.chars().any(hidden) {
        return Err("This has hidden characters, so it could do something other than what it shows. Copy it to check it first.".into());
    }
    match command.trim() {
        "" => Err("There's no command to run.".into()),
        command => Ok(command.to_owned()),
    }
}

struct Running {
    pid: u32,
    parent: Option<u32>,
    /// In seconds since the epoch.
    started: u64,
    name: String,
}

fn processes() -> Vec<Running> {
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    sys.processes()
        .iter()
        .map(|(pid, p)| Running { pid: pid.as_u32(), parent: p.parent().map(|p| p.as_u32()), started: p.start_time(), name: p.name().to_string_lossy().to_ascii_lowercase() })
        .collect()
}

/// The shell `pid` has started something that's still running.
fn runs_something(processes: &[Running], pid: u32) -> bool {
    let Some(shell) = processes.iter().find(|p| p.pid == pid) else { return false };
    processes
        .iter()
        // A process outlives the one that started it, whose number then goes to another.
        .filter(|p| p.parent == Some(pid) && p.pid != pid && p.started >= shell.started)
        .any(|p| match p.name.as_str() {
            // Not the user's: what draws a console, and WSL's helper.
            "conhost.exe" | "openconsole.exe" | "wslhost.exe" | "wslrelay.exe" => false,
            // Git Bash and WSL start themselves again: what counts is what that one runs.
            name if name == shell.name => runs_something(processes, p.pid),
            _ => true,
        })
}

fn pty_size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 }
}

/// Windows' build number: xterm.js reflows lines itself only where ConPTY no longer redraws them
/// on a resize (build 21376 and later).
#[cfg(windows)]
fn windows_build() -> Option<u32> {
    use windows_sys::Win32::System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (key, name) = (wide(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion"), wide("CurrentBuildNumber"));
    let mut value = [0u16; 32];
    let mut bytes = (value.len() * 2) as u32;
    // SAFETY: valid NUL-terminated strings and an output buffer of `bytes` bytes.
    let status = unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, key.as_ptr(), name.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), value.as_mut_ptr().cast(), &mut bytes) };
    if status != 0 {
        return None;
    }
    let units = (bytes as usize / 2).min(value.len());
    String::from_utf16_lossy(&value[..units]).trim_end_matches('\0').trim().parse().ok()
}

#[cfg(not(windows))]
fn windows_build() -> Option<u32> {
    None
}

struct Session {
    input: Mutex<Option<mpsc::Sender<Vec<u8>>>>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    pid: Option<u32>,
    syntax: Syntax,
    /// The shell marked a prompt (shell integration), and nothing has been typed since.
    at_prompt: AtomicBool,
    exited: AtomicBool,
    flow: Flow,
    outlet: Mutex<Outlet>,
}

/// The UI's channel. Events go out under its lock, so none follows the exit.
struct Outlet {
    events: Channel<TerminalEvent>,
    ended: bool,
}

impl Session {
    fn emit(&self, event: TerminalEvent) {
        let outlet = self.outlet.lock().unwrap();
        if !outlet.ended {
            let _ = outlet.events.send(event);
        }
    }

    fn end(&self, code: Option<u32>) {
        let mut outlet = self.outlet.lock().unwrap();
        if !outlet.ended {
            outlet.ended = true;
            let _ = outlet.events.send(TerminalEvent::Exit { code });
        }
    }

    /// Type `command` and Enter, as if at the keyboard.
    fn type_in(&self, command: &str) {
        if let Some(input) = self.input.lock().unwrap().as_ref() {
            let _ = input.send(self.syntax.typed(command).into_bytes());
        }
    }

    fn close_pty(&self) {
        let master = self.master.lock().unwrap().take();
        drop(master);
    }

    fn kill(self: &Arc<Self>) {
        self.flow.set(false);
        if self.exited.load(Ordering::Acquire) {
            return;
        }
        #[cfg(windows)]
        if let Some(pid) = self.pid {
            kill_tree(pid);
        }
        let _ = self.killer.lock().unwrap().kill();
        self.close_pty();
    }
}

/// End a process and everything it started.
#[cfg(windows)]
pub fn kill_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .creation_flags(0x0800_0000)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

#[derive(Default)]
struct Flow {
    paused: Mutex<bool>,
    changed: Condvar,
}

impl Flow {
    fn set(&self, paused: bool) {
        *self.paused.lock().unwrap() = paused;
        self.changed.notify_all();
    }

    fn wait_while_paused(&self) {
        let mut paused = self.paused.lock().unwrap();
        while *paused {
            paused = self.changed.wait(paused).unwrap();
        }
    }
}

fn write_input(mut writer: Box<dyn Write + Send>, keystrokes: mpsc::Receiver<Vec<u8>>) {
    while let Ok(bytes) = keystrokes.recv() {
        if writer.write_all(&bytes).and_then(|()| writer.flush()).is_err() {
            break;
        }
    }
}

fn read_output(mut reader: Box<dyn Read + Send>, chunks: mpsc::Sender<Vec<u8>>, flow: &Flow) {
    let mut buf = vec![0u8; READ_CHUNK];
    loop {
        flow.wait_while_paused();
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if chunks.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
}

fn send_output(session: &Session, received: mpsc::Receiver<Vec<u8>>, drained: mpsc::Sender<()>, mut command: Option<String>) {
    let mut text = utf8::Utf8Stream::default();
    let mut heard = false;
    // The first prompt goes to the command it opens with, which may be typed before that prompt comes.
    let mut taken = usize::from(command.is_some());
    loop {
        let mut bytes = if command.is_some() {
            match received.recv_timeout(if heard { PROMPT_QUIET } else { PROMPT_WAIT }) {
                Ok(bytes) => bytes,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if let Some(command) = command.take() {
                        session.type_in(&command);
                    }
                    continue;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        } else {
            match received.recv() {
                Ok(bytes) => bytes,
                Err(_) => break,
            }
        };
        heard = true;
        while bytes.len() < MAX_BATCH {
            match received.try_recv() {
                Ok(more) => bytes.extend_from_slice(&more),
                Err(_) => break,
            }
        }
        let data = text.decode(&bytes);
        let prompts = data.matches(integration::PROMPT_END).count();
        if !data.is_empty() {
            session.emit(TerminalEvent::Output { data });
        }
        if prompts > 0 {
            session.at_prompt.store(prompts > std::mem::take(&mut taken), Ordering::Release);
        }
    }
    let data = text.finish();
    if !data.is_empty() {
        session.emit(TerminalEvent::Output { data });
    }
    let _ = drained.send(());
}

fn wait_for_exit(session: &Session, mut child: Box<dyn Child + Send + Sync>, all_sent: mpsc::Receiver<()>) {
    let code = child.wait().ok().map(|status| status.exit_code());
    session.exited.store(true, Ordering::Release);
    session.input.lock().unwrap().take();
    session.flow.set(false);
    // ConPTY keeps the output open until the pseudoconsole closes.
    session.close_pty();
    let _ = all_sent.recv_timeout(DRAIN_GRACE);
    session.end(code);
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::time::Instant;
    use tauri::ipc::InvokeResponseBody;

    /// `launch`'s terminal and what it prints, answering ConPTY's cursor query as xterm.js does.
    fn open(launch: Launch) -> (Terminals, Arc<Mutex<String>>) {
        let printed = Arc::new(Mutex::new(String::new()));
        let heard = printed.clone();
        let terminals = Terminals::default();
        let screen = terminals.clone();
        let reply_to = launch.id.clone();
        let events = Channel::new(move |body| {
            let text = match body {
                InvokeResponseBody::Json(json) => json,
                InvokeResponseBody::Raw(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            };
            if text.contains("\\u001b[6n") {
                let _ = screen.write(&reply_to, "\x1b[1;1R");
            }
            heard.lock().unwrap().push_str(&text);
            Ok(())
        });
        terminals.spawn(launch, events).unwrap();
        (terminals, printed)
    }

    /// Whether `done` within 30 seconds.
    fn until(done: impl Fn() -> bool) -> bool {
        let started = Instant::now();

        while started.elapsed() < Duration::from_secs(30) {
            if done() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    }

    /// The output of `launch` until it has printed `wanted`. Once it has printed `reply`'s first
    /// text, its second is typed.
    fn run(launch: Launch, reply: Option<(&str, &str)>, wanted: &str) -> String {
        let id = launch.id.clone();
        let (terminals, printed) = open(launch);
        let says = |text: &str| until(|| printed.lock().unwrap().contains(text));
        if let Some((seen, keys)) = reply {
            says(seen);
            terminals.write(&id, keys).unwrap();
        }
        says(wanted);
        terminals.kill(&id);
        let out = printed.lock().unwrap().clone();
        out
    }

    /// PowerShell with shell integration, running `command`.
    fn powershell(command: &str) -> Launch {
        let system = std::env::var_os("SystemRoot").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        let program = system.join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        let shell = super::integration::integrate(Shell::new("powershell", "Windows PowerShell", program, &["-NoLogo", "-NoProfile"]), None);
        Launch { id: "ps".into(), cwd: std::env::temp_dir(), shell, cols: 120, rows: 30, command: Some(command.into()) }
    }

    #[test]
    fn integrated_powershell_says_its_folder_and_how_each_command_ended() {
        let out = run(powershell("cmd /c exit 3"), None, r"133;D;3");
        assert!(out.contains(r"\u001b]133;A"), "no prompt mark: {out}");
        assert!(out.contains(r"\u001b]9;9;"), "no folder: {out}");
        assert!(out.contains(r"133;D;3"), "no exit code: {out}");
    }

    #[test]
    fn a_command_stopped_with_ctrl_c_is_not_said_to_have_failed() {
        let out = run(powershell("ping -n 60 127.0.0.1"), Some(("TTL=", "\x03")), r"133;D\u0007");
        assert!(out.contains(r"133;D\u0007"), "it has an exit code, or never ended: {out}");
    }

    #[test]
    fn a_terminal_opened_with_a_command_runs_it_once_its_shell_is_ready() {
        let comspec = std::env::var_os("ComSpec").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("cmd.exe"));
        let shell = Shell::new("cmd", "Command Prompt", comspec, &["/D"]);
        // The line typed shows %OS%; only running it prints what it stands for.
        let launch = Launch { id: "run".into(), cwd: std::env::temp_dir(), shell, cols: 120, rows: 30, command: Some("echo graysense-%OS%".into()) };
        let out = run(launch, None, "graysense-Windows_NT");
        assert!(out.contains("graysense-Windows_NT"), "the command didn't run: {out}");
    }

    #[test]
    fn several_lines_run_in_order_as_one_command() {
        // The lines typed show $env:OS; only running them prints what it stands for.
        let out = run(powershell("echo one-$env:OS\nif ($false) { }\nelse { echo two-$env:OS }\ncmd /c exit 3"), None, "133;D;3");
        let at = |text: &str| out.find(text).unwrap_or_else(|| panic!("no {text}: {out}"));
        assert!(at("one-Windows_NT") < at("two-Windows_NT") && at("two-Windows_NT") < at("133;D"), "{out}");
    }

    #[test]
    fn a_command_goes_only_to_a_shell_at_an_empty_prompt() {
        let (terminals, printed) = open(Launch { command: None, ..powershell("") });
        let run = |command: &str| terminals.run_if_free("ps", command, Some(Syntax::PowerShell));
        let says = |text: &str| until(|| printed.lock().unwrap().contains(text));
        let at_prompt = || terminals.get("ps").unwrap().at_prompt.load(Ordering::Acquire);
        assert!(until(|| run("echo ran-$env:OS")), "it's never free");
        assert!(!run("echo no"), "it has a command");
        assert!(says("ran-Windows_NT") && until(at_prompt));
        assert!(says(r#"{"kind":"entered"}"#), "the UI isn't told");
        assert!(!terminals.run_if_free("ps", "echo no", Some(Syntax::Posix)), "it doesn't read that");
        // The keyboard going to a button isn't typing.
        terminals.write("ps", "\x1b[O").unwrap();
        // What it runs has a prompt too, as a shell on another computer would.
        assert!(run(r#"cmd /c "echo $([char]27)]133;B$([char]7) & ping -n 60 127.0.0.1 >nul""#));
        assert!(until(at_prompt) && !run("echo no"), "that isn't its own prompt");
        terminals.write("ps", "\x03").unwrap();
        assert!(until(|| run("echo again-$env:OS")) && says("again-Windows_NT") && until(at_prompt));
        terminals.write("ps", "x").unwrap();
        assert!(!run("echo no"), "something is typed there");
        terminals.kill("ps");
    }

    #[test]
    fn a_terminal_opened_with_a_command_is_free_only_after_it() {
        let (terminals, printed) = open(powershell("Start-Sleep 3; echo done-$env:OS"));
        assert!(until(|| terminals.run_if_free("ps", "echo next-$env:OS", None)));
        assert!(printed.lock().unwrap().contains("done-Windows_NT"), "it was still running");
        terminals.kill("ps");
    }

    #[test]
    fn a_command_that_hides_something_is_refused() {
        assert_eq!(runnable("\r\nnpm ci\r\n\tnpm test\n").as_deref(), Ok("npm ci\n\tnpm test"));
        // Enter within what reads as a comment, an escape code, and text that reads backwards.
        for command in ["echo hi # ok\rdel x", "echo \u{1b}[2J", "echo \u{202e}txt.exe", " \n"] {
            assert!(runnable(command).is_err(), "{command:?}");
        }
    }

    #[test]
    fn only_a_shell_that_runs_something_is_busy() {
        let p = |pid, parent, started, name: &str| Running { pid, parent: Some(parent), started, name: name.into() };
        let all = [
            p(10, 1, 100, "pwsh.exe"),
            p(11, 10, 101, "conhost.exe"),
            // Git Bash: a shell in a shell, at its prompt and running something.
            p(20, 1, 100, "bash.exe"),
            p(21, 20, 101, "bash.exe"),
            p(30, 1, 100, "bash.exe"),
            p(31, 30, 101, "bash.exe"),
            p(32, 31, 200, "node.exe"),
            // Started by a process that had this shell's number before it.
            p(40, 1, 100, "cmd.exe"),
            p(41, 40, 50, "code.exe"),
            p(50, 1, 100, "cmd.exe"),
            p(51, 50, 100, "node.exe"),
        ];
        let busy: Vec<u32> = [10, 20, 30, 40, 50, 60].into_iter().filter(|&pid| runs_something(&all, pid)).collect();
        assert_eq!(busy, [30, 50]);
    }

    #[test]
    fn a_terminal_is_busy_while_a_command_runs_in_it() {
        let terminals = Terminals::default();
        let screen = terminals.clone();
        let events = Channel::new(move |body| {
            if matches!(&body, InvokeResponseBody::Json(json) if json.contains("\\u001b[6n")) {
                let _ = screen.write("t", "\x1b[1;1R");
            }
            Ok(())
        });
        let comspec = std::env::var_os("ComSpec").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("cmd.exe"));
        let shell = Shell::new("cmd", "Command Prompt", comspec, &["/D"]);
        let info = terminals.spawn(Launch { id: "t".into(), cwd: std::env::temp_dir(), shell, cols: 120, rows: 30, command: None }, events).unwrap();
        assert!(info.pid.is_some());
        assert_eq!(terminals.busy(), 0, "at its prompt");
        terminals.write("t", "ping -n 30 127.0.0.1\r").unwrap();
        let started = Instant::now();
        while terminals.busy() == 0 && started.elapsed() < Duration::from_secs(20) {
            std::thread::sleep(Duration::from_millis(100));
        }
        assert_eq!(terminals.busy(), 1);
        terminals.kill("t");
    }
}
