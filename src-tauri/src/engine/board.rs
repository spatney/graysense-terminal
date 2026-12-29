//! The mission board as agents see it (the `graysense_missions` tool): they read it freely, and what
//! they want changed the user approves first. They can't delete anything, and changes can be undone.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::dto::{clip_head, mission_status_str};
use super::{Core, named_folder, plural};
use crate::agent::{BayId, Level};
use crate::memory::project_key;
use crate::missions::{Cleanup, MAX_TAGS, Mission, MissionBoard, Status, clean_tags, one_line};
use crate::sync::fnv;

/// Notes on the board are read whole up to this many characters in all; past that, only their start.
const ROOM: usize = 40_000;
const START: usize = 240;
/// How much of the notes an update would write its approval card shows (bytes), after all that it
/// would change.
const TEXTS: usize = 16 * 1024;
/// After the user wrote in a mission, how long they're taken to be at it still.
const WRITING: Duration = Duration::from_secs(15);

/// What an agent asks of the board.
#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum BoardAsk {
    List(List),
    Update(Update),
}

#[derive(Debug, Default, Deserialize)]
pub struct List {
    folder: Option<String>,
    #[serde(default)]
    ids: Vec<u64>,
    #[serde(default)]
    done: bool,
}

#[derive(Debug, Default, Deserialize)]
pub struct Update {
    #[serde(default)]
    changes: Vec<Change>,
    #[serde(default)]
    combine: Vec<Combine>,
}

#[derive(Debug, Default, Deserialize)]
struct Change {
    id: u64,
    title: Option<String>,
    notes: Option<String>,
    tags: Option<Vec<String>>,
    /// Empty: it's for no project in particular.
    folder: Option<String>,
    status: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Combine {
    ids: Vec<u64>,
    #[serde(default)]
    title: String,
}

/// What an agent has read of the missions. What it writes in one takes the place of what that says,
/// so it has to know that: the user may have written there since.
#[derive(Debug, Default)]
pub struct Read(HashMap<u64, (String, Option<String>)>);

impl Read {
    /// It has this one's title and, if it's `whole`, all of its notes.
    pub fn note(&mut self, m: &Mission, whole: bool) {
        self.0.insert(m.id, (fnv(&[&m.title]), whole.then(|| fnv(&[&m.notes]))));
    }

    fn title(&self, m: &Mission) -> bool {
        self.0.get(&m.id).is_some_and(|(title, _)| *title == fnv(&[&m.title]))
    }

    fn notes(&self, m: &Mission) -> bool {
        self.0.get(&m.id).is_some_and(|(_, notes)| *notes == Some(fnv(&[&m.notes])))
    }

    /// It knows what it wrote.
    fn wrote(&mut self, m: &Mission, c: &Change) {
        let whole = c.notes.is_some() || self.notes(m);
        if c.title.is_some() || self.title(m) {
            self.note(m, whole);
        } else {
            self.0.remove(&m.id);
        }
    }
}

impl BoardAsk {
    pub fn from_args(args: &Value) -> Result<BoardAsk, String> {
        let mut args = args.clone();
        if let Some(o) = args.as_object_mut() {
            o.entry("action").or_insert_with(|| json!("list"));
        }
        let ask: BoardAsk = serde_json::from_value(args).map_err(|e| format!("That can't be read: {e}. Use action \"list\", or \"update\" with `changes` or `combine`."))?;
        match &ask {
            BoardAsk::Update(u) if u.changes.is_empty() && u.combine.is_empty() => Err("Pass `changes` or `combine`.".into()),
            _ => Ok(ask),
        }
    }
}

/// A mission agents may know of. What came out of an incognito session is only for the user.
fn open_to_agents(board: &MissionBoard, id: u64) -> Result<&Mission, String> {
    board.get(id).filter(|m| !m.private).ok_or_else(|| format!("There's no mission with id {id}. Call with action \"list\" to see them."))
}

/// `resolve` gives the project a folder is for, if it's there (see [`named_folder`]).
fn list(board: &MissionBoard, ask: &List, resolve: impl Fn(&str) -> Option<PathBuf>, read: &mut Read) -> Value {
    let key = ask.folder.as_deref().map(|f| project_key(&resolve(f).unwrap_or_else(|| PathBuf::from(f))));
    let in_folder = |m: &Mission| key.is_none() || m.dir.as_deref().map(|d| project_key(Path::new(d))) == key;
    let wanted = |m: &&Mission| !m.private && if ask.ids.is_empty() { in_folder(m) && (ask.done || m.status != Status::Done) } else { ask.ids.contains(&m.id) };
    let shown: Vec<&Mission> = board.missions.iter().filter(wanted).collect();
    let whole = !ask.ids.is_empty() || shown.iter().map(|m| m.notes.len()).sum::<usize>() <= ROOM;
    let missions: Vec<Value> = shown
        .iter()
        .map(|m| {
            let cut = !whole && m.notes.chars().count() > START;
            read.note(m, !cut);
            let mut o = Map::from_iter([
                ("id".to_owned(), json!(m.id)),
                ("title".to_owned(), json!(m.title)),
                ("notes".to_owned(), json!(if cut { format!("{}…", m.notes.chars().take(START).collect::<String>()) } else { m.notes.clone() })),
                ("status".to_owned(), json!(mission_status_str(m.status))),
                ("added".to_owned(), json!(chrono::DateTime::from_timestamp(m.created, 0).map(|t| t.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string()))),
            ]);
            let more = [
                ("tags", Some(json!(m.tags)).filter(|_| !m.tags.is_empty())),
                ("folder", m.dir.as_ref().map(|d| json!(d))),
                ("notes_cut", cut.then(|| json!(true))),
            ];
            o.extend(more.into_iter().filter_map(|(k, v)| Some((k.to_owned(), v?))));
            Value::Object(o)
        })
        .collect();
    let mut out = json!({ "missions": missions, "tags_in_use": board.tags().into_iter().map(|(t, _)| t).take(60).collect::<Vec<_>>() });
    if !whole {
        out["more"] = json!("Long notes are cut. Call again with `ids` to read those missions whole, or with a `folder`.");
    }
    let elsewhere = board.missions.iter().filter(|m| !m.private && m.status != Status::Done && !in_folder(m)).count();
    if ask.ids.is_empty() && elsewhere > 0 {
        out["elsewhere"] = json!(format!("{} for other folders, or for none: call without `folder` to see all.", plural(elsewhere, "more open mission is", "more open missions are")));
    }
    out
}

/// The user is writing in a mission, or was a moment ago (`written`: when they last did in each).
fn is_writing(written: &HashMap<u64, Instant>, id: u64) -> bool {
    written.get(&id).is_some_and(|t| t.elapsed() < WRITING)
}

/// What an update has to go by.
struct Known<'a, R, W> {
    /// See [`list`].
    resolve: R,
    /// The user is writing in a mission right now.
    writing: W,
    read: &'a mut Read,
}

/// Do all that's asked, or nothing.
fn update<R: Fn(&str) -> Option<PathBuf>, W: Fn(u64) -> bool>(board: &mut MissionBoard, ask: &Update, known: Known<R, W>) -> Result<(Cleanup, Value), String> {
    let mut done = Cleanup::default();
    match apply(board, ask, &known, &mut done) {
        Ok(combined) => {
            for c in &ask.changes {
                if let Some(m) = board.get(c.id) {
                    known.read.wrote(m, c);
                }
            }
            for id in ask.combine.iter().flat_map(|c| &c.ids) {
                known.read.0.remove(id);
            }
            let answer = json!({ "changed": done.len(), "combined_into": combined });
            Ok((done, answer))
        }
        Err(why) => {
            board.revert(done);
            Err(format!("Nothing was changed. {why}"))
        }
    }
}

impl Update {
    /// The missions that go into another one.
    fn merged(&self) -> impl Iterator<Item = u64> {
        self.combine.iter().flat_map(|c| c.ids.iter().skip(1).copied())
    }
}

/// Texts first, so that what's combined has them; then what's combined, and what's done last: one
/// that's said to be done because it goes into another isn't.
fn apply<R: Fn(&str) -> Option<PathBuf>, W: Fn(u64) -> bool>(board: &mut MissionBoard, ask: &Update, Known { resolve, writing, read }: &Known<R, W>, done: &mut Cleanup) -> Result<Vec<u64>, String> {
    let texts = ask.changes.iter().filter(|c| c.title.is_some() || c.notes.is_some()).map(|c| c.id);
    if let Some(m) = texts.chain(ask.combine.iter().flat_map(|c| c.ids.iter().copied())).filter(|id| writing(*id)).find_map(|id| board.get(id)) {
        return Err(format!("The user is writing in “{}” right now. Try again in a minute.", m.title));
    }
    let mut statuses = Vec::new();
    for c in &ask.changes {
        let m = open_to_agents(board, c.id)?;
        let status = match c.status.as_deref() {
            None => None,
            Some("done") => Some(Status::Done),
            // Work that's going on isn't an agent's to put back.
            Some("idea") if matches!(m.status, Status::Idea | Status::Done) => Some(Status::Idea),
            Some("idea") => return Err(format!("“{}” is being worked on: only the user can put it back.", m.title)),
            Some(other) => return Err(format!("A mission's status can be set to \"done\" or \"idea\", not “{other}”.")),
        };
        if c.title.is_some() && !read.title(m) || c.notes.is_some() && !read.notes(m) {
            return Err(format!("You haven't read what “{}” says now, and would write over it. Call with action \"list\" and `ids` [{}] first.", m.title, m.id));
        }
        let title = c.title.as_deref().map(one_line);
        if title.as_deref() == Some("") {
            return Err(format!("“{}” needs a title.", m.title));
        }
        let folder = match c.folder.as_deref().map(str::trim) {
            Some("") => Some(None),
            Some(f) => Some(Some(resolve(f).ok_or_else(|| format!("There's no folder {f} on this PC. Pass the absolute path of the project."))?)),
            None => None,
        };
        board.change(done, c.id, |m| {
            if let Some(t) = title {
                m.title = t;
            }
            if let Some(n) = &c.notes {
                m.notes = n.trim().to_owned();
            }
            if let Some(t) = &c.tags {
                m.tags = clean_tags(t, MAX_TAGS);
            }
            if let Some(f) = folder {
                m.dir = f.map(|f| f.display().to_string());
            }
        });
        statuses.extend(status.map(|s| (c.id, s)));
    }
    let mut combined = Vec::new();
    for c in &ask.combine {
        for id in &c.ids {
            open_to_agents(board, *id)?;
        }
        combined.push(board.combine(done, &c.ids, &c.title)?);
    }
    for (id, status) in statuses {
        board.change(done, id, |m| m.set_status(status));
    }
    Ok(combined)
}

/// What an update would do, for the user to approve: by the names of the missions, not their ids.
/// All of it comes before the notes it would write, which can be long.
fn explain(board: &MissionBoard, ask: &Update, resolve: impl Fn(&str) -> Option<PathBuf>) -> String {
    let name = |id: u64| open_to_agents(board, id).map_or_else(|_| format!("mission {id}, which isn't there"), |m| format!("“{}”", one_line(&m.title)));
    let mut lines: Vec<String> = Vec::new();
    for (status, does) in [("done", "Mark as done"), ("idea", "Back to ideas")] {
        let which: Vec<String> = ask.changes.iter().filter(|c| c.status.as_deref() == Some(status) && !ask.merged().any(|id| id == c.id)).map(|c| format!("  {}", name(c.id))).collect();
        if !which.is_empty() {
            lines.push(format!("{does}:\n{}", which.join("\n")));
        }
    }
    for c in &ask.combine {
        let title = if c.title.trim().is_empty() { c.ids.first().map(|id| name(*id)).unwrap_or_default() } else { format!("“{}”", one_line(&c.title)) };
        lines.push(format!("Combine into {title}:\n{}", c.ids.iter().map(|id| format!("  {}", name(*id))).collect::<Vec<_>>().join("\n")));
    }
    let mut texts: Vec<String> = Vec::new();
    for c in &ask.changes {
        let mut what: Vec<String> = Vec::new();
        if let Some(t) = &c.title {
            what.push(format!("  Title: {}", one_line(t)));
        }
        if let Some(t) = &c.tags {
            let tags = clean_tags(t, MAX_TAGS);
            what.push(format!("  Tags: {}", if tags.is_empty() { "none".to_owned() } else { tags.join(", ") }));
        }
        if let Some(f) = c.folder.as_deref().map(str::trim) {
            what.push(format!("  Folder: {}", if f.is_empty() { "none".to_owned() } else { resolve(f).map_or_else(|| one_line(f), |f| f.display().to_string()) }));
        }
        if let Some(n) = c.notes.as_deref().map(str::trim) {
            what.push(format!("  Notes: {}", if n.is_empty() { "none" } else { "new ones, below" }));
            if !n.is_empty() {
                texts.push(format!("New notes of {}:\n    {}", name(c.id), n.lines().collect::<Vec<_>>().join("\n    ")));
            }
        }
        if !what.is_empty() {
            lines.push(format!("Change {}:\n{}", name(c.id), what.join("\n")));
        }
    }
    if !texts.is_empty() {
        lines.push(clip_head(&texts.join("\n\n"), TEXTS));
    }
    lines.join("\n\n")
}

/// What an agent passes to `graysense_missions`, if that's what it wants to use.
fn board_args(raw: &Value) -> Option<&Value> {
    let pr = raw.get("promptRequest").or_else(|| raw.get("permissionRequest"))?;
    pr.get("args").filter(|_| pr.get("toolName").and_then(Value::as_str) == Some("graysense_missions"))
}

impl Core {
    pub(super) fn board_asked(&mut self, bay: BayId, ask: &BoardAsk) -> Result<Value, String> {
        let read = self.missions_read.entry(bay).or_default();
        let ask = match ask {
            BoardAsk::List(ask) => return Ok(list(&self.missions, ask, named_folder, read)),
            BoardAsk::Update(ask) => ask,
        };
        let written = &self.missions_written;
        let (done, answer) = update(&mut self.missions, ask, Known { resolve: named_folder, writing: |id| is_writing(written, id), read })?;
        let private = self.agent(bay).is_some_and(|v| v.incognito);
        let who = self.agent(bay).map(|v| v.display_title()).unwrap_or_else(|| "An agent".into());
        let text = format!("{who} changed {}", plural(done.len(), "mission", "missions"));
        let undo = self.organizer.keep(done);
        self.toast_about(private, Level::Info, text, Some(("Undo".into(), json!({ "type": "missionsUndo", "id": undo }))));
        Ok(answer)
    }

    /// Why what an agent wants to change on the board can't be: then the user isn't asked to approve it.
    pub(super) fn board_refuses(&mut self, bay: BayId, raw: &Value) -> Option<String> {
        let ask = match BoardAsk::from_args(board_args(raw)?) {
            Ok(BoardAsk::Update(ask)) => ask,
            Ok(BoardAsk::List(_)) => return None,
            Err(why) => return Some(why),
        };
        let (read, written) = (self.missions_read.entry(bay).or_default(), &self.missions_written);
        let known = Known { resolve: named_folder, writing: |id| is_writing(written, id), read };
        let why = apply(&mut self.missions.clone(), &ask, &known, &mut Cleanup::default()).err()?;
        Some(format!("Nothing was changed, and the user wasn't asked. {why}"))
    }

    /// What an agent's request to change the board comes down to, for its approval card.
    pub(super) fn explain_board(&self, raw: &Value) -> Option<String> {
        match BoardAsk::from_args(board_args(raw)?).ok()? {
            BoardAsk::Update(ask) => Some(explain(&self.missions, &ask, named_folder)),
            BoardAsk::List(_) => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn board() -> (MissionBoard, [u64; 4]) {
        let mut b = MissionBoard::load_from(std::env::temp_dir().join(crate::memory::new_uid()).join("missions.json"));
        let ids = ["Secret", "Third", "Second", "First"].map(|t| b.add(t, &format!("Notes of {t}."), true));
        b.get_mut(ids[0]).unwrap().private = true;
        (b, ids)
    }

    /// Two folders are there: a project, and a separate copy of it.
    fn resolve(f: &str) -> Option<PathBuf> {
        let key = project_key(Path::new(f));
        (key == "c:\\code\\shop" || key == "c:\\copies\\shop-1").then(|| PathBuf::from("C:\\code\\shop"))
    }

    /// An update by an agent that has read all of the missions as they are, while the user isn't writing.
    fn change(b: &mut MissionBoard, args: Value) -> Result<(Cleanup, Value), String> {
        let mut read = Read::default();
        list(b, &List { done: true, ..List::default() }, resolve, &mut read);
        update(b, &ask(args), Known { resolve, writing: |_| false, read: &mut read })
    }

    fn ask(args: Value) -> Update {
        match BoardAsk::from_args(&args).unwrap() {
            BoardAsk::Update(u) => u,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn agents_see_what_is_open_but_not_what_an_incognito_session_came_up_with() {
        let (mut b, [secret, third, second, first]) = board();
        b.set_status(third, Status::Done);
        b.set_dir(first, Some("C:\\Code\\Shop".into()));
        let ids = |b: &MissionBoard, args: Value| match BoardAsk::from_args(&args).unwrap() {
            BoardAsk::List(l) => list(b, &l, resolve, &mut Read::default())["missions"].as_array().unwrap().iter().map(|m| m["id"].as_u64().unwrap()).collect::<Vec<_>>(),
            other => panic!("{other:?}"),
        };
        assert_eq!(ids(&b, json!({})), [first, second]);
        assert_eq!(ids(&b, json!({ "action": "list", "done": true })), [first, second, third]);
        assert_eq!(ids(&b, json!({ "action": "list", "folder": "c:/code/shop/" })), [first]);
        // The one an agent works in can be a separate copy of the project.
        assert_eq!(ids(&b, json!({ "action": "list", "folder": "C:\\copies\\shop-1" })), [first]);
        let elsewhere = |folder: Option<&str>| list(&b, &List { folder: folder.map(str::to_owned), ..List::default() }, resolve, &mut Read::default())["elsewhere"].as_str().map(str::to_owned);
        assert!(elsewhere(Some("C:\\code\\other")).is_some_and(|t| t.starts_with("2 more open missions are for other folders")));
        assert_eq!(elsewhere(None), None);
        assert_eq!(ids(&b, json!({ "action": "list", "ids": [secret, third] })), [third]);
        // Too much to read at once: the start of each, and all of the ones asked for.
        b.edit(second, "Second", &"x".repeat(ROOM + 1));
        let mut read = Read::default();
        let all = list(&b, &List::default(), resolve, &mut read);
        assert!(all["missions"][1]["notes_cut"] == true && all["more"].is_string());
        let m = b.get(second).unwrap();
        assert_eq!((read.title(m), read.notes(m)), (true, false));
        assert_eq!(list(&b, &List { ids: vec![second], ..List::default() }, resolve, &mut read)["missions"][0]["notes"].as_str().unwrap().len(), ROOM + 1);
    }

    #[test]
    fn an_update_does_all_of_it_or_nothing_and_can_be_undone() {
        let (mut b, [secret, third, second, first]) = board();
        let before = serde_json::to_string(&b.missions).unwrap();
        let good = json!({ "action": "update", "changes": [{ "id": first, "status": "done", "tags": ["CI"], "folder": "C:\\copies\\shop-1" }], "combine": [{ "ids": [second, third], "title": "Both" }] });
        let (done, answer) = change(&mut b, good.clone()).unwrap();
        assert_eq!(b.get(first).unwrap().dir.as_deref(), Some("C:\\code\\shop"));
        assert_eq!((&answer["changed"], &answer["combined_into"]), (&json!(3), &json!([second])));
        assert_eq!((b.get(first).unwrap().status, b.get(first).unwrap().tags.join(" "), b.get(second).unwrap().title.as_str(), b.missions.len()), (Status::Done, "ci".to_owned(), "Both", 3));
        b.undo(done);
        assert_eq!(serde_json::to_string(&b.missions).unwrap(), before);

        // The one that goes into another is said to be done too, as models do, and what's written comes along.
        let both = json!({ "action": "update", "changes": [{ "id": third, "status": "done", "notes": "New." }, { "id": second, "title": "2nd" }], "combine": [{ "ids": [second, third] }] });
        assert_eq!(explain(&b, &ask(both.clone()), resolve), "Combine into “Second”:\n  “Second”\n  “Third”\n\nChange “Third”:\n  Notes: new ones, below\n\nChange “Second”:\n  Title: 2nd\n\nNew notes of “Third”:\n    New.");
        let (done, _) = change(&mut b, both).unwrap();
        let m = b.get(second).unwrap();
        assert_eq!((m.status, m.title.as_str(), m.notes.as_str()), (Status::Idea, "2nd", "Notes of Second.\n\n## Third\n\nNew."));
        b.undo(done);
        assert_eq!(serde_json::to_string(&b.missions).unwrap(), before);

        b.link(third, 4);
        let before = serde_json::to_string(&b.missions).unwrap();
        for bad in [
            json!({ "id": secret, "status": "done" }), json!({ "id": 99, "title": "x" }), json!({ "id": second, "title": " " }),
            json!({ "id": second, "status": "review" }), json!({ "id": third, "status": "idea" }), json!({ "id": second, "folder": "C:\\gone" }),
        ] {
            let both = json!({ "action": "update", "changes": [{ "id": first, "title": "Changed" }, bad] });
            assert!(change(&mut b, both.clone()).unwrap_err().starts_with("Nothing was changed."), "{both}");
        }
        // One of the two has been started.
        assert!(change(&mut b, good).is_err());
        assert_eq!(serde_json::to_string(&b.missions).unwrap(), before);
        assert!(BoardAsk::from_args(&json!({ "action": "update" })).is_err());
        assert!(BoardAsk::from_args(&json!({ "action": "delete", "ids": [1] })).is_err());
    }

    #[test]
    fn what_the_user_wrote_since_an_agent_read_it_is_not_written_over() {
        let (mut b, [_, third, second, first]) = board();
        let mut read = Read::default();
        let mut go = |b: &mut MissionBoard, args: Value, writing: Option<u64>| update(b, &ask(args), Known { resolve, writing: |id| writing == Some(id), read: &mut read }).map(|_| ()).map_err(|e| e.contains("writing") as u8);
        let notes = |id: u64, notes: &str| json!({ "action": "update", "changes": [{ "id": id, "notes": notes }] });
        // It hasn't read it, or not as it is now. What doesn't touch the text needs no reading.
        assert_eq!(go(&mut b, notes(first, "x"), None), Err(0));
        assert_eq!(go(&mut b, json!({ "action": "update", "changes": [{ "id": first, "tags": ["ci"] }] }), None), Ok(()));
        let mut read = Read::default();
        list(&b, &List::default(), resolve, &mut read);
        let mut go = |b: &mut MissionBoard, args: Value, writing: Option<u64>| update(b, &ask(args), Known { resolve, writing: |id| writing == Some(id), read: &mut read }).map(|_| ()).map_err(|e| e.contains("writing") as u8);
        b.edit(second, "Second", "- [x] The user did this.");
        assert_eq!(go(&mut b, notes(second, "- [ ] The user did this."), None), Err(0));
        assert_eq!(b.get(second).unwrap().notes, "- [x] The user did this.");
        // It knows what it wrote itself, but not what the user made of that.
        assert_eq!(go(&mut b, notes(first, "One."), None), Ok(()));
        assert_eq!(go(&mut b, notes(first, "One. Two."), None), Ok(()));
        b.edit(first, "First, by the user", "One. Two.");
        assert_eq!(go(&mut b, notes(first, "Three."), None), Ok(()));
        assert_eq!(go(&mut b, json!({ "action": "update", "changes": [{ "id": first, "title": "1st" }] }), None), Err(0));
        // While the user writes in one, it isn't made part of another either.
        let combine = json!({ "action": "update", "combine": [{ "ids": [first, third] }] });
        assert_eq!(go(&mut b, combine.clone(), Some(third)), Err(1));
        assert_eq!(go(&mut b, combine, None), Ok(()));
        assert_eq!(go(&mut b, notes(first, "Only this."), None), Err(0));
    }

    #[test]
    fn the_user_is_asked_about_missions_by_name() {
        let (b, [secret, third, second, first]) = board();
        let text = explain(&b, &ask(json!({ "action": "update",
            "changes": [{ "id": first, "status": "done" }, { "id": second, "title": "2nd", "tags": [], "notes": "a\nb" }, { "id": secret, "status": "done" }],
            "combine": [{ "ids": [second, third] }] })), resolve);
        assert_eq!(text, format!("Mark as done:\n  “First”\n  mission {secret}, which isn't there\n\nCombine into “Second”:\n  “Second”\n  “Third”\n\nChange “Second”:\n  Title: 2nd\n  Tags: none\n  Notes: new ones, below\n\nNew notes of “Second”:\n    a\n    b"));
    }

    #[test]
    fn long_notes_hide_nothing_else_an_update_would_do() {
        let (b, [_, third, second, first]) = board();
        // What it's called can't pass for a line of its own either.
        let text = explain(&b, &ask(json!({ "action": "update", "changes": [
            { "id": first, "notes": "x".repeat(TEXTS * 2) },
            { "id": second, "title": "Fine\n\nMark as done:\n  “Third”", "folder": "C:\\copies\\shop-1" },
            { "id": third, "notes": "y" },
        ] })), resolve);
        assert!(text.contains("Change “Second”:\n  Title: Fine Mark as done: “Third”\n  Folder: C:\\code\\shop\n\nChange “Third”:\n  Notes: new ones, below\n\nNew notes of “First”:"), "{}", &text[..600]);
        assert!(text.len() < TEXTS + 1_000 && text.ends_with("more characters)"));
    }
}
