//! Discover copies from known projects, not by walking the user's disk.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use super::{Info, holder_for, main_root, managed, remove_linked, repo_of_removed, review, same_folder, top_of};
use crate::memory::project_key;
use crate::settings::short_path;

pub fn list(folders: Vec<PathBuf>) -> Result<Vec<Info>, String> {
    let mut roots = BTreeMap::new();
    for dir in folders {
        let repo = repo_of_removed(&dir).unwrap_or_else(|| main_root(&top_of(&dir)));
        // Windows can supply an 8.3 name while Git reports the long path for the same project.
        let repo = crate::util::canonical(&repo);
        roots.insert(project_key(&repo), repo);
    }
    let mut copies = Vec::new();
    for repo in roots.into_values() {
        let Some(holder) = holder_for(&repo) else { continue };
        let entries = match fs::read_dir(&holder) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(format!("Couldn't look for copies in {}: {e}", short_path(&holder))),
        };
        for entry in entries {
            let entry = entry.map_err(|e| format!("Couldn't read {}: {e}", short_path(&holder)))?;
            if entry.file_type().is_ok_and(|t| t.is_dir())
                && let Ok(info) = managed(&entry.path())
                && same_folder(&info.repo, &repo)
            {
                copies.push(info);
            }
        }
    }
    copies.sort_by_cached_key(|w| project_key(&w.path));
    Ok(copies)
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Details {
    pub bytes: u64,
    pub partial: bool,
    pub modified: u64,
    pub files: usize,
    pub ahead: u64,
    pub ignored: bool,
    pub unused: bool,
}

pub fn details(path: &Path) -> Result<Details, String> {
    let info = managed(path)?;
    let r = review(&info, false)?;
    let mut d = Details { files: r.files.len(), ahead: r.ahead, ignored: r.ignored, unused: r.unused(), ..Default::default() };
    // Includes installed dependencies, but never follows links into other projects. Bound
    // the walk even for enormous builds; the UI labels partial totals as lower bounds.
    let mut stack = vec![info.path];
    let mut remaining = 150_000;
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            d.partial = true;
            continue;
        };
        for entry in entries {
            if remaining == 0 {
                d.partial = true;
                return Ok(d);
            }
            remaining -= 1;
            let Ok(entry) = entry else {
                d.partial = true;
                continue;
            };
            if entry.file_name() == ".git" {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                d.partial = true;
                continue;
            };
            if meta.is_symlink() {
                continue;
            }
            if meta.is_dir() {
                stack.push(entry.path());
            } else if meta.is_file() {
                d.bytes = d.bytes.saturating_add(meta.len());
            }
            if let Ok(time) = meta.modified() && let Ok(age) = time.duration_since(UNIX_EPOCH) {
                d.modified = d.modified.max(age.as_secs());
            }
        }
    }
    Ok(d)
}

pub fn cleanup(path: &Path, id: &str, in_use: impl FnOnce() -> bool) -> Result<(), String> {
    let info = managed(path)?;
    if info.id != id || !review(&info, false)?.unused() {
        return Err("This copy changed or contains local files. Review it before removing it.".into());
    }
    remove_linked(&info, false, in_use)
}
