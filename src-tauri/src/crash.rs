//! What's kept for finding out why something went wrong: the logs of the last few runs, with what
//! panicked, and whether the last run ended as it should.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use serde::{Deserialize, Serialize};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

use crate::settings;

/// How many runs' logs are kept: this one's ("graysense.log") and those before it
/// ("graysense.1.log" is the last one's).
const KEEP: usize = 5;

/// `running.json`: there while Graysense runs. One left behind means it didn't get to close.
#[derive(Serialize, Deserialize)]
struct Run {
    pid: u32,
    version: String,
}

impl Run {
    fn path() -> PathBuf {
        settings::config_dir().join("running.json")
    }

    fn read() -> Option<Run> {
        serde_json::from_slice(&std::fs::read(Self::path()).ok()?).ok()
    }

    /// It's another Graysense that's still open. (Windows gives a process's number to a later one.)
    fn open(&self) -> bool {
        let pid = Pid::from_u32(self.pid);
        let mut sys = System::new();
        sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[pid]), true, ProcessRefreshKind::nothing());
        let mine = std::env::current_exe().ok().and_then(|p| Some(p.file_name()?.to_ascii_lowercase()));
        // Its name, not its path: that isn't told of one that runs as administrator.
        self.pid != std::process::id() && sys.process(pid).is_some_and(|p| Some(p.name().to_ascii_lowercase()) == mine)
    }
}

fn log_file(dir: &Path, n: usize) -> PathBuf {
    dir.join(if n == 0 { "graysense.log".to_owned() } else { format!("graysense.{n}.log") })
}

/// The last run's log.
pub fn last_log() -> PathBuf {
    log_file(&settings::config_dir(), 1)
}

/// This run's log.
pub fn log() -> PathBuf {
    log_file(&settings::config_dir(), 0)
}

/// Make room for a new log, letting go of the oldest.
fn rotate(dir: &Path) {
    for n in (1..KEEP).rev() {
        let _ = std::fs::rename(log_file(dir, n - 1), log_file(dir, n));
    }
}

/// Start logging. Returns whether the last run ended without closing.
pub fn start() -> bool {
    let last = Run::read();
    // A second launch hands over to the Graysense that's open, whose log and mark are its own.
    let shared = last.as_ref().is_some_and(Run::open);
    init_tracing(!shared);
    log_panics();
    if shared {
        return false;
    }
    let run = Run { pid: std::process::id(), version: env!("CARGO_PKG_VERSION").into() };
    if let Err(e) = settings::write_json(&Run::path(), &run) {
        tracing::warn!("couldn't mark that Graysense is running: {e}");
    }
    if let Some(last) = &last {
        tracing::warn!(version = last.version, "the last run ended without closing: see {}", last_log().display());
    }
    last.is_some()
}

/// Graysense is closing as it should.
pub fn closed() {
    if Run::read().is_some_and(|r| r.pid == std::process::id()) {
        let _ = std::fs::remove_file(Run::path());
    }
}

fn init_tracing(to_file: bool) {
    use tracing_subscriber::{EnvFilter, fmt};
    let filter = EnvFilter::try_from_env("GRAYSENSE_LOG").unwrap_or_else(|_| EnvFilter::new("info,tao=warn,wry=warn"));
    let file = to_file.then(|| {
        rotate(&settings::config_dir());
        std::fs::File::create(log()).ok()
    });
    match file.flatten() {
        Some(file) => {
            let _ = fmt().with_env_filter(filter).with_ansi(false).with_writer(std::sync::Mutex::new(file)).try_init();
        }
        None => {
            let _ = fmt().with_env_filter(filter).try_init();
        }
    }
}

/// A release has no console, so what panicked goes in the log. (Not without end: something that
/// goes wrong at every turn would fill the disk.)
fn log_panics() {
    static LEFT: AtomicUsize = AtomicUsize::new(200);
    let usual = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if LEFT.try_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_sub(1)).is_err() {
            return;
        }
        let thread = std::thread::current();
        // Releases have no symbols, so a backtrace would only be addresses.
        let trace = if cfg!(debug_assertions) { format!("\n{}", std::backtrace::Backtrace::force_capture()) } else { String::new() };
        tracing::error!(thread = thread.name().unwrap_or("unnamed"), "{info}{trace}");
        usual(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_log_moves_the_others_back_and_lets_go_of_the_oldest() {
        let dir = tempfile::tempdir().unwrap();
        for run in 1..=KEEP + 2 {
            rotate(dir.path());
            std::fs::write(log_file(dir.path(), 0), format!("run {run}")).unwrap();
        }
        let kept: Vec<_> = (0..KEEP + 2).map(|n| std::fs::read_to_string(log_file(dir.path(), n)).ok()).collect();
        assert_eq!(kept, ["run 7", "run 6", "run 5", "run 4", "run 3"].map(|r| Some(r.to_owned())).into_iter().chain([None, None]).collect::<Vec<_>>());
    }

    #[test]
    fn a_number_reused_by_another_program_is_not_another_graysense() {
        let run = |pid| Run { pid, version: String::new() };
        assert!(!run(std::process::id()).open(), "itself");
        assert!(!run(4).open(), "Windows' own");
        assert!(!run(u32::MAX - 7).open(), "nothing");
    }
}
