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

/// The most tags a mission has, and the characters of one.
pub const MAX_TAGS: usize = 6;
const TAG_LEN: usize = 24;

/// A tag as it's kept: in lower case, with dashes for spaces ("Release checks" → "release-checks").
pub fn clean_tag(tag: &str) -> Option<String> {
    let mut out = String::new();
    for c in tag.trim().trim_start_matches('#').chars().flat_map(char::to_lowercase) {
        if c.is_alphanumeric() || matches!(c, '.' | '+' | '#') {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    let out: String = out.chars().take(TAG_LEN).collect();
    let out = out.trim_matches('-');
    out.chars().any(char::is_alphanumeric).then(|| out.to_owned())
}

/// A title as it's kept.
pub fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// What a mission may say, as far as the page that writes in it knows: a [`text_key`] of each, for
/// the fields that are written in.
#[derive(Debug, Default, Deserialize)]
pub struct Over {
    pub title: Option<Vec<u32>>,
    pub notes: Option<Vec<u32>>,
}

/// A text as a number, the same as the page makes of it (`textKey` in missionText.ts).
fn text_key(text: &str) -> u32 {
    text.encode_utf16().fold(0x811c_9dc5, |h: u32, unit| (h ^ u32::from(unit)).wrapping_mul(0x0100_0193))
}

/// Tags as they're kept, each once and the first few.
pub fn clean_tags<S: AsRef<str>>(tags: impl IntoIterator<Item = S>, most: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for tag in tags.into_iter().filter_map(|t| clean_tag(t.as_ref())) {
        if out.len() < most && !out.contains(&tag) {
            out.push(tag);
        }
    }
    out
}

/// Ideas that look like the same work: the user combines them, or says they aren't.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Same {
    pub id: u64,
    /// The one the others would go into comes first.
    pub missions: Vec<u64>,
    /// What they'd be called as one.
    pub title: String,
    pub why: String,
}

/// What putting the board in order changed, to take it back.
#[derive(Clone, Debug, Default)]
pub struct Cleanup {
    /// Missions as they were, and as this left them.
    changed: Vec<(Mission, Mission)>,
    /// Missions it took off the board, and where they were.
    removed: Vec<(usize, Mission)>,
    /// Sets it made one mission of.
    combined: Vec<Vec<u64>>,
}

impl Cleanup {
    pub fn is_empty(&self) -> bool {
        self.changed.is_empty() && self.removed.is_empty()
    }

    /// How many missions it was about.
    pub fn len(&self) -> usize {
        self.changed.len() + self.removed.len()
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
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
    /// The part of the project or the kind of work it is ("ci", "performance"), the most telling
    /// first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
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

    /// The folder an agent starts on it in, if it has one. One that isn't there is an error: anywhere
    /// else, the agent wouldn't have the project's files.
    pub fn start_dir(&self) -> Result<Option<PathBuf>, String> {
        match self.dir.as_ref().map(PathBuf::from) {
            Some(dir) if !dir.is_dir() => Err(format!("{} isn't there now. Choose another folder for “{}”, or clear it to start in a new one.", dir.display(), self.title)),
            dir => Ok(dir),
        }
    }

    /// Nobody has started on it.
    pub fn is_idea(&self) -> bool {
        self.status == Status::Idea && self.bay.is_none()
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    same: Vec<Same>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    apart: Vec<Vec<String>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    unsorted: Vec<u64>,
}

/// Sets of missions that were said to be different work that are remembered.
const MOST_APART: usize = 200;

#[derive(Clone)]
pub struct MissionBoard {
    pub missions: Vec<Mission>,
    /// Ideas that look like the same work, until the user says what they are.
    same: Vec<Same>,
    /// Sets that aren't, by uid: not to be asked about again.
    apart: Vec<Vec<String>>,
    /// Missions agents added that Copilot hasn't filed and tagged yet.
    pub unsorted: Vec<u64>,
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
        MissionBoard { missions: stored.missions, same: stored.same, apart: stored.apart, unsorted: stored.unsorted, next_id, dirty: false, path }
    }

    /// Save if anything changed. A save that fails stays due (and is tried again).
    pub fn save_if_dirty(&mut self) {
        if self.dirty {
            self.same = self.same_work();
            let stored = Stored { missions: self.missions.clone(), next_id: self.next_id, same: self.same.clone(), apart: self.apart.clone(), unsorted: self.unsorted.clone() };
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
            title: one_line(title),
            notes: notes.trim().to_owned(),
            dir: None,
            tags: Vec::new(),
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

    /// Write in the fields that `over` has, unless one of them says something the page didn't know
    /// of: then nothing changes, and it's false.
    pub fn edit_over(&mut self, id: u64, title: &str, notes: &str, over: &Over) -> bool {
        let Some(m) = self.missions.iter_mut().find(|m| m.id == id) else { return false };
        let (title, notes) = (title.trim(), notes.trim());
        let known = |keys: &Option<Vec<u32>>, now: &str, new: &str| keys.as_ref().is_none_or(|k| now == new || k.contains(&text_key(now)));
        if !known(&over.title, &m.title, title) || !known(&over.notes, &m.notes, notes) {
            return false;
        }
        if over.title.is_some() && !title.is_empty() {
            m.title = title.to_owned();
        }
        if over.notes.is_some() {
            m.notes = notes.to_owned();
        }
        self.dirty = true;
        true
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

    pub fn set_tags(&mut self, id: u64, tags: &[String]) {
        if let Some(m) = self.get_mut(id) {
            m.tags = clean_tags(tags, MAX_TAGS);
        }
    }

    /// Put one tag on a mission, or take it off.
    pub fn set_tag(&mut self, id: u64, tag: &str, on: bool) -> Result<(), String> {
        let (Some(tag), Some(m)) = (clean_tag(tag), self.get_mut(id)) else { return Ok(()) };
        if !on {
            m.tags.retain(|t| *t != tag);
        } else if !m.tags.contains(&tag) {
            if m.tags.len() >= MAX_TAGS {
                return Err(format!("A mission has at most {MAX_TAGS} tags. Take one off first."));
            }
            m.tags.push(tag);
        }
        Ok(())
    }

    /// Tags in use, the ones most missions have first. Not those of missions that are private.
    pub fn tags(&self) -> Vec<(String, usize)> {
        let mut out: Vec<(String, usize)> = Vec::new();
        for tag in self.missions.iter().filter(|m| !m.private).flat_map(|m| &m.tags) {
            match out.iter_mut().find(|(t, _)| t == tag) {
                Some((_, n)) => *n += 1,
                None => out.push((tag.clone(), 1)),
            }
        }
        out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        out
    }

    /// An open mission that's called the same, or nearly (one that's private isn't told of).
    pub fn called_like(&self, title: &str) -> Option<&Mission> {
        let words = |t: &str| crate::memory::tokens(t).into_iter().collect::<std::collections::HashSet<_>>();
        let wanted = words(title);
        self.missions.iter().find(|m| {
            let has = words(&m.title);
            let both = wanted.intersection(&has).count();
            m.status != Status::Done && !m.private && both > 1 && both * 5 >= wanted.union(&has).count() * 3
        })
    }

    /// An open mission with this very name, for the same project.
    pub fn already_there(&self, title: &str, dir: Option<&Path>) -> Option<&Mission> {
        let key = dir.map(crate::memory::project_key);
        let same = |m: &&Mission| one_line(&m.title).to_lowercase() == one_line(title).to_lowercase() && m.dir.as_deref().map(|d| crate::memory::project_key(Path::new(d))) == key;
        self.missions.iter().filter(|m| m.status != Status::Done && !m.private).find(same)
    }

    // ------------------------------------------------------------------ in order

    /// These don't wait to be sorted anymore.
    pub fn sorted(&mut self, which: impl Fn(u64) -> bool) {
        let before = self.unsorted.len();
        let there = |id: u64| self.missions.iter().any(|m| m.id == id);
        self.unsorted.retain(|&id| there(id) && !which(id));
        self.dirty |= self.unsorted.len() != before;
    }

    /// Change a mission, noting how it was.
    pub fn change(&mut self, done: &mut Cleanup, id: u64, change: impl FnOnce(&mut Mission)) {
        let Some(m) = self.missions.iter_mut().find(|m| m.id == id) else { return };
        let was = m.clone();
        change(m);
        if *m == was {
            return;
        }
        match done.changed.iter_mut().find(|(x, _)| x.id == id) {
            Some((_, left)) => *left = m.clone(),
            None => done.changed.push((was, m.clone())),
        }
        self.dirty = true;
    }

    /// Make one mission of several ideas. All that they say is kept: the first one's notes, then
    /// what each of the others is called and says.
    pub fn combine(&mut self, done: &mut Cleanup, ids: &[u64], title: &str) -> Result<u64, String> {
        let mut parts: Vec<Mission> = Vec::new();
        for &id in ids {
            let m = self.get(id).ok_or("One of those missions is no longer on the board.")?;
            if !m.is_idea() {
                return Err(format!("“{}” isn't an idea anymore, so it can't be combined with others.", m.title));
            }
            if parts.iter().all(|p| p.id != id) {
                parts.push(m.clone());
            }
        }
        let [first, others @ ..] = parts.as_slice() else { return Err("Pick the missions to combine.".into()) };
        if others.is_empty() {
            return Err("It takes two missions to combine.".into());
        }
        // What an incognito session came up with stays on this PC: as part of the others, it either
        // wouldn't, or they'd be gone from the user's other PCs.
        if let Some(m) = others.iter().find(|m| m.private != first.private) {
            let private = if m.private { m } else { first };
            return Err(format!("“{}” came out of an incognito session, so it can't be combined with ones that didn't.", private.title));
        }
        let title = Some(one_line(title)).filter(|t| !t.is_empty()).unwrap_or_else(|| first.title.clone());
        let part = |m: &Mission| if m.notes.is_empty() { format!("## {}", m.title) } else { format!("## {}\n\n{}", m.title, m.notes) };
        // What the first is called is said too, once the whole is called something else.
        let head = if title == first.title { first.notes.clone() } else { part(first) };
        let notes = std::iter::once(head).chain(others.iter().map(part)).filter(|p| !p.is_empty()).collect::<Vec<_>>().join("\n\n");
        // Synced, longer ones are cut, and the missions that said the rest are gone.
        let long = notes.chars().count();
        if long > crate::memory::NOTE_MAX {
            return Err(format!("Together their notes are too long for one mission ({long} characters; {} fit). Shorten them first.", crate::memory::NOTE_MAX));
        }
        let from_agent = parts.iter().all(|m| m.from_agent);
        let dir = parts.iter().find_map(|m| m.dir.clone());
        let source = parts.iter().find_map(|m| m.source.clone());
        let tags = clean_tags(parts.iter().flat_map(|m| &m.tags), MAX_TAGS);
        self.change(done, first.id, |m| {
            (m.title, m.notes, m.dir, m.tags) = (title, notes, dir, tags);
            (m.from_agent, m.source) = (from_agent, source);
        });
        for m in others {
            let Some(at) = self.missions.iter().position(|x| x.id == m.id) else { continue };
            let mut gone = self.missions.remove(at);
            if let Some(i) = done.changed.iter().position(|(was, _)| was.id == m.id) {
                gone = done.changed.remove(i).0;
            }
            done.removed.push((at, gone));
        }
        done.combined.push(parts.iter().map(|m| m.id).collect());
        Ok(first.id)
    }

    /// The user takes back what was done: missions that were made one aren't the same work, then.
    pub fn undo(&mut self, done: Cleanup) {
        let sets = done.combined.clone();
        self.revert(done);
        for set in sets {
            self.keep_apart(&set);
        }
    }

    /// Put everything back as it was before [`Cleanup`]. What has been changed since stays as it is.
    pub fn revert(&mut self, done: Cleanup) {
        for (was, left) in done.changed {
            let Some(m) = self.missions.iter_mut().find(|m| m.id == was.id) else { continue };
            fn back<T: PartialEq>(now: &mut T, was: T, left: &T) {
                if now == left {
                    *now = was;
                }
            }
            let status = m.status;
            if status == left.status && was.status != left.status {
                m.set_status(was.status);
                m.finished = was.finished;
            }
            back(&mut m.title, was.title, &left.title);
            back(&mut m.notes, was.notes, &left.notes);
            back(&mut m.dir, was.dir, &left.dir);
            back(&mut m.tags, was.tags, &left.tags);
            back(&mut m.source, was.source, &left.source);
            back(&mut m.from_agent, was.from_agent, &left.from_agent);
        }
        // The last one that went is the first to be put back, or the others would go elsewhere.
        for (at, m) in done.removed.into_iter().rev() {
            if self.get(m.id).is_none() {
                self.missions.insert(at.min(self.missions.len()), m);
            }
        }
        self.dirty = true;
    }

    /// The sets of ideas that look like the same work, of those still on the board and not started.
    pub fn same_work(&self) -> Vec<Same> {
        let idea = |id: &u64| self.get(*id).is_some_and(Mission::is_idea);
        self.same.iter().map(|s| Same { missions: s.missions.iter().copied().filter(idea).collect(), ..s.clone() }).filter(|s| s.missions.len() > 1).collect()
    }

    /// Ask the user whether ideas are the same work, unless that was asked already.
    pub fn suggest_same(&mut self, missions: Vec<u64>, title: String, why: String) -> bool {
        self.ensure_uids();
        let uids: Vec<&str> = missions.iter().filter_map(|id| self.get(*id)).filter(|m| m.is_idea()).map(|m| m.uid.as_str()).collect();
        let known = |set: &[String]| uids.iter().filter(|u| set.iter().any(|x| x == *u)).count() > 1;
        if uids.len() != missions.len() || uids.len() < 2 || self.apart.iter().any(|set| known(set)) || self.same_work().iter().any(|s| s.missions.iter().any(|id| missions.contains(id))) {
            return false;
        }
        let id = self.alloc_id();
        self.same.push(Same { id, missions, title, why });
        self.dirty = true;
        true
    }

    /// The user said what a set is: it isn't asked about anymore.
    pub fn take_same(&mut self, id: u64) -> Option<Same> {
        let found = self.same_work().into_iter().find(|s| s.id == id);
        self.same.retain(|s| s.id != id);
        self.dirty = true;
        found
    }

    /// Those are different work: don't ask again.
    pub fn keep_apart(&mut self, missions: &[u64]) {
        self.ensure_uids();
        let set: Vec<String> = missions.iter().filter_map(|id| self.get(*id)).map(|m| m.uid.clone()).collect();
        self.apart.push(set);
        let extra = self.apart.len().saturating_sub(MOST_APART);
        self.apart.drain(..extra);
        self.dirty = true;
    }

    /// Sets of missions on the board that were said to be different work.
    pub fn apart(&self) -> Vec<Vec<u64>> {
        self.apart.iter().map(|set| self.missions.iter().filter(|m| set.contains(&m.uid)).map(|m| m.id).collect::<Vec<_>>()).filter(|ids| ids.len() > 1).collect()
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

    fn board() -> MissionBoard {
        MissionBoard::load_from(std::env::temp_dir().join(crate::memory::new_uid()).join("missions.json"))
    }

    #[test]
    fn tags_are_short_words_each_kept_once() {
        assert_eq!(clean_tags(["#CI", " Release  Checks ", "ci", "C#", "", "—", "ui/ux", "Überprüfung"], 9), ["ci", "release-checks", "c#", "ui-ux", "überprüfung"]);
        assert_eq!(clean_tags(["a", "b", "c"], 2), ["a", "b"]);
        assert_eq!(clean_tag(&"long ".repeat(20)).unwrap().chars().count(), TAG_LEN);
    }

    #[test]
    fn combining_keeps_all_that_was_said_and_can_be_taken_back() {
        let mut b = board();
        let [d, c, a_b, a] = ["D", "C", "B", "A"].map(|t| b.add(t, &format!("Notes of {t}."), true));
        b.set_dir(c, Some("C:\\code\\shop".into()));
        b.set_tags(a_b, &["ci".into()]);
        let before: Vec<Mission> = b.missions.clone();
        let mut done = Cleanup::default();
        // Tagged by the same tidying before it's combined: undone, it isn't.
        b.change(&mut done, c, |m| m.tags = vec!["release".into()]);
        assert_eq!(b.combine(&mut done, &[a_b, c, a, a_b], "All of it"), Ok(a_b));
        let one = b.get(a_b).unwrap();
        assert_eq!(one.notes, "## B\n\nNotes of B.\n\n## C\n\nNotes of C.\n\n## A\n\nNotes of A.");
        assert_eq!((one.title.as_str(), one.dir.as_deref(), one.tags.join(" ")), ("All of it", Some("C:\\code\\shop"), "ci release".to_owned()));
        assert_eq!(b.missions.iter().map(|m| m.id).collect::<Vec<_>>(), [a_b, d]);
        // Changed since: that stays.
        b.get_mut(a_b).unwrap().tags.push("mine".into());
        b.undo(done);
        let json = |m: &[Mission]| serde_json::to_string(m).unwrap();
        assert_eq!(b.get(a_b).unwrap().tags, ["ci", "release", "mine"]);
        // It isn't suggested again.
        assert!(!b.suggest_same(vec![a_b, a], "AB".into(), String::new()));
        b.set_tags(a_b, &["ci".into()]);
        assert_eq!(json(&b.missions), json(&before));

        // Nothing is different: that's no change.
        let mut done = Cleanup::default();
        b.change(&mut done, d, |m| m.tags = Vec::new());
        assert!(done.is_empty());

        // Under the first one's name, its notes come first as they are.
        let mut done = Cleanup::default();
        b.combine(&mut done, &[d, a], "").unwrap();
        assert_eq!((b.get(d).unwrap().title.as_str(), b.get(d).unwrap().notes.as_str()), ("D", "Notes of D.\n\n## A\n\nNotes of A."));
        // What wouldn't sync whole, or at all, isn't put together with what does.
        b.edit(c, "C", &"x".repeat(crate::memory::NOTE_MAX));
        assert!(b.combine(&mut Cleanup::default(), &[d, c], "").unwrap_err().contains("too long"));
        b.edit(c, "C", "");
        b.get_mut(c).unwrap().private = true;
        assert!(b.combine(&mut Cleanup::default(), &[d, c], "").unwrap_err().starts_with("“C” came out of an incognito session"));
        b.get_mut(c).unwrap().private = false;
        // An agent is at work on one: it has been told what it says.
        b.link(c, 3);
        assert!(b.combine(&mut Cleanup::default(), &[d, c], "").is_err());
        assert!(b.combine(&mut Cleanup::default(), &[d, d], "").is_err());
    }

    #[test]
    fn an_edit_that_was_overtaken_changes_nothing() {
        // The page makes the same of it (missionText.test.ts).
        assert_eq!((text_key("Round “totals” once 🧮"), text_key("")), (3871652628, 2166136261));
        let mut b = board();
        let [other, id] = ["B", "A"].map(|t| b.add(t, "Old", true));
        let notes = |known: &[&str]| Over { notes: Some(known.iter().map(|t| text_key(t)).collect()), title: None };
        // What's not written in stays as it is here, whatever the page still thinks it is.
        b.edit(id, "Renamed on the PC", "Old");
        assert!(b.edit_over(id, "A", "Old, and mine", &notes(&["Old"])));
        assert_eq!((b.get(id).unwrap().title.as_str(), b.get(id).unwrap().notes.as_str()), ("Renamed on the PC", "Old, and mine"));
        // An agent made one of the two, which the phone hasn't heard of.
        b.combine(&mut Cleanup::default(), &[id, other], "").unwrap();
        assert!(!b.edit_over(id, "A", "Old, and mine, and more", &notes(&["Old", "Old, and mine"])));
        assert!(!b.edit_over(other, "B", "Mine", &notes(&["Old"])));
        let now = b.get(id).unwrap().notes.clone();
        assert_eq!(now, "Old, and mine\n\n## B\n\nOld");
        // Said again, or knowing what it says: that's fine.
        assert!(b.edit_over(id, "A", &now, &notes(&[])));
        assert!(b.edit_over(id, "A", "Only this", &notes(&[&now])));
    }

    #[test]
    fn a_mission_starts_in_its_folder_or_says_that_it_isnt_there() {
        let mut b = board();
        let id = b.add("Fix it", "", false);
        assert_eq!(b.get(id).unwrap().start_dir(), Ok(None));
        let there = std::env::temp_dir();
        b.set_dir(id, Some(there.clone()));
        assert_eq!(b.get(id).unwrap().start_dir(), Ok(Some(there.clone())));
        // On a drive that's unplugged, say: it doesn't start without the project's files.
        b.set_dir(id, Some(there.join(crate::memory::new_uid())));
        assert!(b.get(id).unwrap().start_dir().unwrap_err().contains("isn't there now"));
    }

    #[test]
    fn tags_are_put_on_and_taken_off_one_by_one() {
        let mut b = board();
        let id = b.add("  A\nmission ", "", false);
        assert_eq!(b.get(id).unwrap().title, "A mission");
        // Two that were asked for at the same time are both there.
        for (tag, on) in [("CI", true), ("Release checks", true), ("ci", true), ("release-checks", false), ("", true)] {
            b.set_tag(id, tag, on).unwrap();
        }
        assert_eq!(b.get(id).unwrap().tags, ["ci"]);
        for i in 1..MAX_TAGS {
            b.set_tag(id, &format!("t{i}"), true).unwrap();
        }
        assert!(b.set_tag(id, "more", true).is_err() && b.set_tag(id, "t1", true).is_ok());
    }

    #[test]
    fn what_looks_the_same_is_asked_about_once() {
        let mut b = board();
        let [c, a_b, a] = ["C", "B", "A"].map(|t| b.add(t, "", true));
        assert!(b.suggest_same(vec![a, a_b], "AB".into(), "They're the same.".into()));
        // One of them is in a set already.
        assert!(!b.suggest_same(vec![a_b, c], "BC".into(), String::new()));
        let asked = b.same_work();
        assert_eq!(asked[0].missions, [a, a_b]);
        // Different after all: neither they nor a set with both of them is asked about again.
        let set = b.take_same(asked[0].id).unwrap();
        b.keep_apart(&set.missions);
        assert_eq!(b.apart(), [[a, a_b]]);
        assert!(!b.suggest_same(vec![a, c, a_b], "ABC".into(), String::new()));
        assert!(b.suggest_same(vec![a, c], "AC".into(), String::new()));
        // It's kept, until one of them is started.
        b.save_if_dirty();
        let mut b = MissionBoard::load_from(b.path.clone());
        assert_eq!((b.same_work().len(), b.apart().len()), (1, 1));
        b.link(c, 1);
        assert!(b.same_work().is_empty());
    }

    #[test]
    fn an_idea_that_is_there_already_is_recognized_by_its_name() {
        let mut b = board();
        let id = b.add("Add a retry to the uploader", "", true);
        b.add("Draft release notes", "", true);
        assert_eq!(b.called_like("Add retry to uploader").map(|m| m.id), Some(id));
        assert!(b.called_like("Add tests for the uploader").is_none());
        assert_eq!(b.already_there(" add A retry to the uploader", None).map(|m| m.id), Some(id));
        assert!(b.already_there("Add a retry to the uploader", Some(Path::new("C:\\code\\shop"))).is_none());
        b.set_status(id, Status::Done);
        assert!(b.called_like("Add retry to uploader").is_none());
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
