//! What's at a path, without waiting for it. Windows takes seconds to say that a file server or a
//! network drive is out of reach, and what asks often (every update to the window names the folder new
//! sessions start in) asks while it holds the core's lock: everything would wait with it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::channel;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

use parking_lot::Mutex;

/// How long what was seen is taken as is. After that it still is, while it's looked at again.
const FRESH: Duration = Duration::from_secs(5);
/// How long a first look is waited for: this PC's own disks answer well within it.
const FIRST_LOOK: Duration = Duration::from_millis(50);
/// Paths remembered before the ones not looked at lately are forgotten.
const MOST: usize = 1000;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Seen {
    pub exists: bool,
    pub is_dir: bool,
}

struct Look {
    seen: Seen,
    at: Instant,
    looking: bool,
}

#[derive(Default)]
struct Sights {
    looks: Mutex<HashMap<PathBuf, Look>>,
    /// Something isn't as it was last said to be.
    news: AtomicBool,
}

static SIGHTS: LazyLock<Arc<Sights>> = LazyLock::new(Default::default);

/// What's at `path`, as it was last seen. One that takes long to say counts as not there until it has.
pub fn at(path: &Path) -> Seen {
    SIGHTS.at(path, |p| std::fs::metadata(p).map_or_else(|_| Seen::default(), |m| Seen { exists: true, is_dir: m.is_dir() }))
}

/// Something turned out not to be what [`at`] said, since this was last asked.
pub fn news() -> bool {
    SIGHTS.news.swap(false, Ordering::Relaxed)
}

impl Sights {
    fn at(self: &Arc<Self>, path: &Path, look: impl FnOnce(&Path) -> Seen + Send + 'static) -> Seen {
        let mut looks = self.looks.lock();
        let before = looks.get(path).map(|l| l.seen);
        if looks.get(path).is_some_and(|l| l.looking || l.at.elapsed() < FRESH) {
            return before.unwrap_or_default();
        }
        if looks.len() >= MOST {
            looks.retain(|_, l| l.looking || l.at.elapsed() < FRESH);
        }
        let known = before.unwrap_or_default();
        looks.insert(path.to_path_buf(), Look { seen: known, at: Instant::now(), looking: true });
        drop(looks);
        let (tx, rx) = channel();
        // Only a first look is waited for: one again is news when it finds something else.
        let first = before.is_none().then_some(rx);
        let (sights, at) = (self.clone(), path.to_path_buf());
        let spawned = std::thread::Builder::new().name("graysense-look".into()).spawn(move || {
            let seen = look(&at);
            let mut looks = sights.looks.lock();
            if tx.send(()).is_err() && seen != known {
                sights.news.store(true, Ordering::Relaxed);
            }
            looks.insert(at, Look { seen, at: Instant::now(), looking: false });
        });
        if spawned.is_err() {
            self.looks.lock().remove(path);
            return known;
        }
        if let Some(rx) = first {
            let _ = rx.recv_timeout(FIRST_LOOK);
            drop(rx);
        }
        self.looks.lock().get(path).map_or(known, |l| l.seen)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FOLDER: Seen = Seen { exists: true, is_dir: true };

    fn until(what: impl Fn() -> bool) {
        let started = Instant::now();
        while !what() {
            assert!(started.elapsed() < Duration::from_secs(5), "it never happened");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn a_disk_answers_at_once_and_is_not_asked_again_right_away() {
        let sights = Arc::new(Sights::default());
        assert_eq!(sights.at(Path::new("a"), |_| FOLDER), FOLDER);
        assert_eq!(sights.at(Path::new("a"), |_| panic!("asked again")), FOLDER);
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.txt");
        std::fs::write(&file, "x").unwrap();
        assert_eq!((at(dir.path()), at(&file)), (FOLDER, Seen { exists: true, is_dir: false }));
        assert_eq!(at(&dir.path().join("nothing")), Seen::default());
    }

    #[test]
    fn a_server_out_of_reach_holds_nothing_up_and_what_it_says_in_the_end_is_news() {
        let sights = Arc::new(Sights::default());
        let (answer, waiting) = channel::<()>();
        let share = Path::new(r"\\nas\share");
        let asked = Instant::now();
        let slow = sights.at(share, move |_| {
            let _ = waiting.recv();
            FOLDER
        });
        assert_eq!(slow, Seen::default());
        // Asked again while it's still looking: it isn't looked for twice.
        assert_eq!(sights.at(share, |_| panic!("asked again")), Seen::default());
        assert!(asked.elapsed() < Duration::from_secs(2));
        assert!(!sights.news.load(Ordering::Relaxed));
        answer.send(()).unwrap();
        until(|| sights.news.load(Ordering::Relaxed));
        until(|| sights.at(share, |_| FOLDER) == FOLDER);
    }
}
