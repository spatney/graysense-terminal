//! Saved workspaces: named sets of open sessions and terminals, with the focused one and the
//! layout, to open again later. Kept on this PC (folders are per PC) in `workspaces.json`.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{BayKind, Core, SavedBay};
use crate::agent::BayId;
use crate::settings::{self, config_dir, read_json_backed, write_json_backed};

#[derive(Serialize, Deserialize)]
pub(super) struct Named {
    pub name: String,
    pub bays: Vec<SavedBay>,
    pub focused: usize,
    pub layout: Option<String>,
    /// The sessions shown side by side, as positions in `bays`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub split: Vec<usize>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Stored {
    workspaces: Vec<Named>,
}

/// The saved workspaces.
pub struct Workspaces {
    list: Vec<Named>,
    path: PathBuf,
}

/// A saved workspace, for the window: its name and how many sessions and terminals it opens.
#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDto {
    pub name: String,
    pub bays: usize,
}

impl Workspaces {
    pub fn load() -> Self {
        Self::load_from(config_dir().join("workspaces.json"))
    }

    pub fn load_from(path: PathBuf) -> Self {
        let stored: Stored = read_json_backed(&path).unwrap_or_default();
        Self { list: stored.workspaces, path }
    }

    fn save(&self) -> Result<(), String> {
        let stored = Stored { workspaces: self.list.iter().map(|n| Named { name: n.name.clone(), bays: n.bays.clone(), focused: n.focused, layout: n.layout.clone(), split: n.split.clone() }).collect() };
        write_json_backed(&self.path, &stored).map_err(|e| format!("Couldn't save workspaces: {e}"))
    }

    pub fn dtos(&self) -> Vec<WorkspaceDto> {
        self.list.iter().map(|n| WorkspaceDto { name: n.name.clone(), bays: n.bays.len() }).collect()
    }

    fn find(&self, name: &str) -> Option<&Named> {
        self.list.iter().find(|n| n.name.eq_ignore_ascii_case(name.trim()))
    }

    /// Keep `ws` (one with the same name is replaced).
    pub(super) fn put(&mut self, ws: Named) -> Result<(), String> {
        let name = ws.name.trim();
        if name.is_empty() {
            return Err("A workspace needs a name.".into());
        }
        self.list.retain(|n| !n.name.eq_ignore_ascii_case(name));
        self.list.push(Named { name: name.chars().take(60).collect(), ..ws });
        self.list.sort_by_key(|n| n.name.to_lowercase());
        self.save()
    }

    pub fn rename(&mut self, name: &str, to: &str) -> Result<(), String> {
        let to = to.trim();
        if to.is_empty() {
            return Err("A workspace needs a name.".into());
        }
        if !name.eq_ignore_ascii_case(to) && self.find(to).is_some() {
            return Err(format!("There's a workspace called {to} already."));
        }
        let n = self.list.iter_mut().find(|n| n.name.eq_ignore_ascii_case(name.trim())).ok_or("That workspace is gone.")?;
        n.name = to.chars().take(60).collect();
        self.list.sort_by_key(|n| n.name.to_lowercase());
        self.save()
    }

    pub fn delete(&mut self, name: &str) -> Result<(), String> {
        self.list.retain(|n| !n.name.eq_ignore_ascii_case(name.trim()));
        self.save()
    }
}

impl Core {
    /// Keep the open sessions and terminals as workspace `name`.
    pub(super) fn workspace_save(&mut self, name: &str) -> Result<Value, String> {
        let ws = self.workspace();
        // A workspace opens what was open, not what was going on in it then.
        let bays = ws
            .bays
            .into_iter()
            .map(|b| match b {
                SavedBay::Agent { cwd, session_id, incognito, fresh, auto_approve, worktree_from, .. } => SavedBay::Agent { cwd, session_id, incognito, fresh, auto_approve, working: false, unread: Vec::new(), worktree_from, mission_due: None },
                shell => shell,
            })
            .collect::<Vec<_>>();
        if bays.is_empty() {
            return Err("Open some sessions or terminals first.".into());
        }
        let layout = settings::layout_key(self.settings.layout).to_owned();
        self.workspaces.put(Named { name: name.to_owned(), bays, focused: ws.focused, layout: Some(layout), split: ws.split })?;
        self.toast(crate::agent::Level::Ok, format!("Saved the workspace {}.", name.trim()));
        Ok(Value::Null)
    }

    /// Open workspace `name`: beside what's open, or (`replace`) instead of it. Replacing asks first
    /// (answering `{ "working": n }`) while agents are working, unless `confirmed`; worktrees are kept.
    pub(super) fn workspace_open(&mut self, name: &str, replace: bool, confirmed: bool) -> Result<Value, String> {
        let ws = self.workspaces.find(name).ok_or("That workspace is gone.")?;
        let (bays, focused, layout, split) = (ws.bays.clone(), ws.focused, ws.layout.clone(), ws.split.clone());
        if replace {
            // Sessions in the workspace stay open rather than closing and resuming again.
            let kept = |b: &super::Bay| matches!(&b.kind, BayKind::Agent(v) if v.session_id.as_deref().is_some_and(|id| bays.iter().any(|s| matches!(s, SavedBay::Agent { session_id: Some(k), .. } if k == id))));
            let working = self.bays.iter().filter(|b| !kept(b) && matches!(&b.kind, BayKind::Agent(v) if v.status.is_busy())).count();
            if working > 0 && !confirmed {
                return Ok(json!({ "working": working }));
            }
            let close: Vec<BayId> = self.bays.iter().filter(|b| !kept(b)).map(|b| b.id).collect();
            for bay in close {
                self.close_with_worktree(bay, Some("keep"));
            }
        }
        let opened = self.open_saved_bays(bays, false);
        if replace {
            self.bays.sort_by_key(|b| opened.iter().position(|&id| id == Some(b.id)).unwrap_or(usize::MAX));
        }
        if let Some(layout) = layout.as_deref().and_then(settings::parse_layout) {
            let before = self.settings.clone();
            self.settings.layout = layout;
            self.settings_changed(&before);
        }
        let split = super::panes::reopened(&split, &opened);
        if !split.is_empty() || replace {
            self.split = split;
        }
        // The one that was in front, or (it didn't open) the last that did.
        let front = opened.get(focused).copied().flatten().or_else(|| opened.iter().rev().find_map(|&b| b));
        if let Some(bay) = front.map(|b| self.shell_owner(b).unwrap_or(b)) {
            self.focus(bay);
        }
        Ok(Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn named(name: &str) -> Named {
        Named { name: name.into(), bays: vec![SavedBay::Shell { cwd: r"C:\code".into(), shell: None, owner: None }], focused: 0, layout: Some("columns".into()), split: Vec::new() }
    }

    #[test]
    fn workspaces_are_kept_by_name_renamed_and_deleted() {
        let dir = std::env::temp_dir().join(format!("graysense-workspaces-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("workspaces.json");
        let mut w = Workspaces::load_from(path.clone());
        w.put(named("Web")).unwrap();
        w.put(named("API")).unwrap();
        // The same name (any case) replaces it.
        w.put(Named { focused: 1, ..named("web") }).unwrap();
        assert!(w.put(named("  ")).is_err());
        let again = Workspaces::load_from(path.clone());
        assert_eq!(again.dtos().iter().map(|d| d.name.as_str()).collect::<Vec<_>>(), ["API", "web"]);
        assert_eq!(again.find("WEB").map(|n| (n.focused, n.layout.as_deref())), Some((1, Some("columns"))));
        let mut w = again;
        assert!(w.rename("api", "web").is_err());
        w.rename("api", "Backend").unwrap();
        w.delete("web").unwrap();
        assert_eq!(Workspaces::load_from(path).dtos().iter().map(|d| d.name.as_str()).collect::<Vec<_>>(), ["Backend"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
