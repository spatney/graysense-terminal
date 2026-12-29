//! Mission Board: a scratchpad of ideas you can delegate to Copilot agents.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::agent::BayId;
use crate::settings::{config_dir, read_json_backed, write_json_backed};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Status {
    Idea,
    Active,
    Review,
    Done,
}

/// The session whose agent suggested a mission.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Source {
    pub session: String,
    /// What it was called then.
    pub title: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Mission {
    pub id: u64,
    /// The same on every PC that syncs this mission (`id` is only unique here).
    #[serde(default)]
    pub uid: String,
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub dir: Option<String>,
    pub status: Status,
    pub created: i64,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub from_agent: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
    /// An incognito session suggested it: like the session, it isn't shown on the devices this
    /// PC's Graysense is shared with.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub private: bool,
    /// When it was marked done (Unix seconds), while it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished: Option<i64>,
    #[serde(skip)]
    pub bay: Option<BayId>,
}

impl Mission {
    pub fn brief(&self) -> String {
        if self.notes.trim().is_empty() { self.title.clone() } else { format!("{}\n\n{}", self.title, self.notes) }
    }

    pub fn set_status(&mut self, status: Status) {
        if status != Status::Done {
            self.finished = None;
        } else if self.status != Status::Done {
            self.finished = Some(chrono::Utc::now().timestamp());
        }
        self.status = status;
    }
}

/// The project folder of a session at work in `cwd`, or `None` if it has none: the folder Graysense
/// makes for a session and the user's home aren't projects. A separate copy goes when its work is
/// done, so a session in one counts for the repository it's a copy of (`repo`).
pub fn project_folder(cwd: &Path, repo: Option<&Path>, sessions_root: &Path, home: Option<&Path>) -> Option<PathBuf> {
    let dir = repo.unwrap_or(cwd);
    let same = |a: &Path, b: &Path| crate::sessions::is_under(a, b) && crate::sessions::is_under(b, a);
    (!crate::sessions::is_under(dir, sessions_root) && !home.is_some_and(|h| same(dir, h))).then(|| dir.to_path_buf())
}

#[derive(Default, Serialize, Deserialize)]
struct Stored {
    missions: Vec<Mission>,
    next_id: u64,
}

pub struct MissionBoard {
    pub missions: Vec<Mission>,
    next_id: u64,
    dirty: bool,
    path: PathBuf,
}

fn path() -> PathBuf {
    config_dir().join("missions.json")
}

/// A captured idea: the first line is the title, the rest are notes (" -- " also splits them).
pub fn split_capture(text: &str) -> (String, String) {
    let text = text.trim();
    if let Some((title, notes)) = text.split_once('\n') {
        return (title.trim().to_owned(), notes.trim().to_owned());
    }
    match text.split_once(" -- ") {
        Some((t, n)) => (t.trim().to_owned(), n.trim().to_owned()),
        None => (text.to_owned(), String::new()),
    }
}

impl MissionBoard {
    pub fn load() -> Self {
        Self::load_from(path())
    }

    /// The board kept in `path`.
    pub fn load_from(path: PathBuf) -> Self {
        let stored: Stored = read_json_backed(&path).unwrap_or_default();
        let next_id = stored.next_id.max(stored.missions.iter().map(|m| m.id + 1).max().unwrap_or(1));
        MissionBoard { missions: stored.missions, next_id, dirty: false, path }
    }

    /// Save if anything changed. A save that fails stays due (and is tried again).
    pub fn save_if_dirty(&mut self) {
        if self.dirty {
            let stored = Stored { missions: self.missions.clone(), next_id: self.next_id };
            if write_json_backed(&self.path, &stored).is_ok() {
                self.dirty = false;
            }
        }
    }

    /// Changes not on the disk yet.
    pub fn is_dirty(&self) -> bool {
        self.dirty
    }

    /// Give every mission a uid of its own (older ones have none). Returns whether any changed.
    pub fn ensure_uids(&mut self) -> bool {
        let mut seen = std::collections::HashSet::new();
        let mut changed = false;
        for m in self.missions.iter_mut() {
            if !crate::memory::valid_uid(&m.uid) || !seen.insert(m.uid.clone()) {
                m.uid = crate::memory::new_uid();
                seen.insert(m.uid.clone());
                changed = true;
            }
        }
        self.dirty |= changed;
        changed
    }

    /// The next free id (sync adds missions that arrive from the repository).
    pub(crate) fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    pub(crate) fn touch(&mut self) {
        self.dirty = true;
    }

    pub fn add(&mut self, title: &str, notes: &str, from_agent: bool) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.missions.insert(0, Mission {
            id,
            uid: crate::memory::new_uid(),
            title: title.trim().to_owned(),
            notes: notes.trim().to_owned(),
            dir: None,
            status: Status::Idea,
            created: chrono::Utc::now().timestamp(),
            session_id: None,
            from_agent,
            source: None,
            private: false,
            finished: None,
            bay: None,
        });
        self.dirty = true;
        id
    }

    pub fn get(&self, id: u64) -> Option<&Mission> {
        self.missions.iter().find(|m| m.id == id)
    }

    pub fn get_mut(&mut self, id: u64) -> Option<&mut Mission> {
        self.dirty = true;
        self.missions.iter_mut().find(|m| m.id == id)
    }

    pub fn edit(&mut self, id: u64, title: &str, notes: &str) {
        if let Some(m) = self.get_mut(id)
            && !title.trim().is_empty()
        {
            m.title = title.trim().to_owned();
            m.notes = notes.trim().to_owned();
        }
    }

    pub fn set_status(&mut self, id: u64, status: Status) {
        if let Some(m) = self.get_mut(id) {
            m.set_status(status);
        }
    }

    /// Put a mission right before another on the board, or after all of them.
    pub fn place(&mut self, id: u64, before: Option<u64>) {
        let at = |ms: &[Mission], id: u64| ms.iter().position(|m| m.id == id);
        let Some(from) = at(&self.missions, id).filter(|_| before != Some(id)) else { return };
        let m = self.missions.remove(from);
        let to = before.and_then(|b| at(&self.missions, b)).unwrap_or(self.missions.len());
        self.missions.insert(to, m);
        self.dirty = true;
    }

    pub fn remove(&mut self, id: u64) -> Option<Mission> {
        let i = self.missions.iter().position(|m| m.id == id)?;
        self.dirty = true;
        Some(self.missions.remove(i))
    }

    /// Put a removed mission back where it was (Undo).
    pub fn restore(&mut self, mission: Mission, index: usize) {
        let i = index.min(self.missions.len());
        self.missions.insert(i, mission);
        self.dirty = true;
    }

    pub fn set_dir(&mut self, id: u64, dir: Option<PathBuf>) {
        if let Some(m) = self.get_mut(id) {
            m.dir = dir.map(|d| d.display().to_string());
        }
    }

    /// Link a mission to an agent bay and mark it in progress.
    pub fn link(&mut self, id: u64, bay: BayId) {
        if let Some(m) = self.get_mut(id) {
            m.bay = Some(bay);
            m.session_id = None;
            m.set_status(Status::Active);
        }
    }

    /// Of the agents that were on a mission at once, the one in `bay` goes on with it (or has
    /// `finished` its turn). One marked done meanwhile stays done.
    pub fn hand_over(&mut self, id: u64, bay: BayId, session: Option<String>, finished: bool) {
        let Some(m) = self.get_mut(id).filter(|m| matches!(m.status, Status::Active | Status::Review)) else { return };
        m.bay = Some(bay);
        m.session_id = session;
        m.set_status(if finished { Status::Review } else { Status::Active });
    }

    pub fn on_session(&mut self, bay: BayId, session_id: &str) {
        for m in &mut self.missions {
            if m.bay == Some(bay) {
                m.session_id = Some(session_id.to_owned());
                self.dirty = true;
            } else if m.bay.is_none() && matches!(m.status, Status::Active | Status::Review) && m.session_id.as_deref() == Some(session_id) {
                m.bay = Some(bay);
            }
        }
    }

    /// The linked agent finished a turn.
    pub fn on_agent_finished(&mut self, bay: BayId) {
        for m in self.missions.iter_mut().filter(|m| m.bay == Some(bay) && m.status == Status::Active) {
            m.set_status(Status::Review);
            self.dirty = true;
        }
    }

    pub fn on_bay_closed(&mut self, bay: BayId) {
        for m in self.missions.iter_mut().filter(|m| m.bay == Some(bay)) {
            m.bay = None;
            self.dirty = true;
        }
    }

}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reopening_a_linked_session_restores_review_without_restarting_the_mission() {
        let mut board = MissionBoard::load_from(std::env::temp_dir().join(crate::memory::new_uid()).join("missions.json"));
        let id = board.add("Improve search", "", false);
        board.link(id, 1);
        board.on_session(1, "search");
        board.on_agent_finished(1);
        board.on_bay_closed(1);
        board.on_session(7, "search");
        let m = board.get(id).unwrap();
        assert_eq!((m.bay, m.status), (Some(7), Status::Review));
        board.link(id, 8);
        assert!(board.get(id).unwrap().session_id.is_none());
    }

    #[test]
    fn a_mission_several_agents_were_on_goes_to_the_one_that_is_kept() {
        let mut board = MissionBoard::load_from(std::env::temp_dir().join(crate::memory::new_uid()).join("missions.json"));
        let id = board.add("Improve search", "", false);
        for bay in [1, 2] {
            board.link(id, bay);
            board.on_session(bay, &format!("s{bay}"));
        }
        board.on_agent_finished(2);
        // The first is kept, still at work.
        board.on_bay_closed(2);
        board.hand_over(id, 1, Some("s1".into()), false);
        let at = |board: &MissionBoard| board.get(id).map(|m| (m.bay, m.session_id.clone(), m.status)).unwrap();
        assert_eq!(at(&board), (Some(1), Some("s1".into()), Status::Active));
        board.on_agent_finished(1);
        assert_eq!(at(&board).2, Status::Review);
        board.set_status(id, Status::Done);
        board.hand_over(id, 3, None, false);
        assert_eq!(at(&board), (Some(1), Some("s1".into()), Status::Done));
    }

    #[test]
    fn a_mission_goes_where_it_is_put_and_says_when_it_was_done() {
        let mut board = MissionBoard::load_from(std::env::temp_dir().join(crate::memory::new_uid()).join("missions.json"));
        let [c, b, a] = ["c", "b", "a"].map(|t| board.add(t, "", false));
        let order = |board: &MissionBoard| board.missions.iter().map(|m| m.title.clone()).collect::<String>();
        board.place(c, Some(a));
        assert_eq!(order(&board), "cab");
        board.place(c, Some(b));
        assert_eq!(order(&board), "acb");
        board.place(a, None);
        assert_eq!(order(&board), "cba");
        // Before itself is where it is, and one that's gone moves nothing.
        board.place(b, Some(b));
        board.place(99, Some(a));
        assert_eq!(order(&board), "cba");

        board.set_status(a, Status::Done);
        let done = board.get(a).unwrap().finished.unwrap();
        board.get_mut(a).unwrap().finished = Some(done - 60);
        board.set_status(a, Status::Done);
        assert_eq!(board.get(a).unwrap().finished, Some(done - 60));
        board.set_status(a, Status::Idea);
        assert_eq!(board.get(a).unwrap().finished, None);
    }

    #[test]
    fn a_session_suggests_missions_for_its_project() {
        let (root, home) = (Path::new(r"C:\Users\me\Sessions"), Some(Path::new(r"C:\Users\me")));
        let of = |cwd: &str, repo: Option<&str>| project_folder(Path::new(cwd), repo.map(Path::new), root, home);
        assert_eq!(of(r"C:\code\shop\web", None), Some(PathBuf::from(r"C:\code\shop\web")));
        // A separate copy goes when its work is done.
        assert_eq!(of(r"C:\code\shop.worktrees\fix", Some(r"C:\code\shop")), Some(PathBuf::from(r"C:\code\shop")));
        // Not a project: the folder a session got of its own, and home.
        assert_eq!(of(r"c:\users\me\sessions\2026-12-28 Plan", None), None);
        assert_eq!(of(r"C:\Users\Me\", None), None);
        assert_eq!(of(r"C:\Users\me\notes", None), Some(PathBuf::from(r"C:\Users\me\notes")));
    }

    #[test]
    fn captured_ideas_split_into_title_and_notes() {
        assert_eq!(split_capture("Fix the login bug\nIt fails on CI\nSee #12"), ("Fix the login bug".into(), "It fails on CI\nSee #12".into()));
        assert_eq!(split_capture("Draft release notes -- summarize this week"), ("Draft release notes".into(), "summarize this week".into()));
        assert_eq!(split_capture("  Just a title  "), ("Just a title".into(), String::new()));
    }
}
