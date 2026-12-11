//! Saved prompts: messages kept to send again, with `{{placeholders}}` to fill in. Kept on this PC
//! in `prompts.json` beside the settings.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::settings::{config_dir, read_json_backed, write_json_backed};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedPrompt {
    pub id: u64,
    pub name: String,
    pub text: String,
}

#[derive(Default, Serialize, Deserialize)]
struct Stored {
    prompts: Vec<SavedPrompt>,
}

pub struct Prompts {
    pub list: Vec<SavedPrompt>,
    path: PathBuf,
    dirty: bool,
}

/// The longest name a prompt keeps.
const NAME_MAX: usize = 80;

impl Prompts {
    pub fn load() -> Self {
        Self::load_from(config_dir().join("prompts.json"))
    }

    pub fn load_from(path: PathBuf) -> Self {
        let stored: Stored = read_json_backed(&path).unwrap_or_default();
        Self { list: stored.prompts, path, dirty: false }
    }

    pub fn save_if_dirty(&mut self) {
        if self.dirty && write_json_backed(&self.path, &Stored { prompts: self.list.clone() }).is_ok() {
            self.dirty = false;
        }
    }

    /// Keep a prompt, or (with `id`) change one. Returns its id.
    pub fn put(&mut self, id: Option<u64>, name: &str, text: &str) -> Result<u64, String> {
        let text = text.trim();
        if text.is_empty() {
            return Err("A prompt needs some text.".into());
        }
        let name = match name.trim() {
            "" => text.lines().next().unwrap_or(text),
            n => n,
        };
        let name: String = name.chars().take(NAME_MAX).collect();
        let id = match id {
            Some(id) => {
                let p = self.list.iter_mut().find(|p| p.id == id).ok_or("That prompt is gone.")?;
                p.name = name;
                p.text = text.to_owned();
                id
            }
            None => {
                let id = self.list.iter().map(|p| p.id).max().unwrap_or(0) + 1;
                self.list.push(SavedPrompt { id, name, text: text.to_owned() });
                id
            }
        };
        self.list.sort_by_key(|p| p.name.to_lowercase());
        self.dirty = true;
        Ok(id)
    }

    pub fn remove(&mut self, id: u64) {
        let before = self.list.len();
        self.list.retain(|p| p.id != id);
        self.dirty |= self.list.len() != before;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompts_are_kept_changed_and_removed_across_restarts() {
        let dir = std::env::temp_dir().join(format!("graysense-prompts-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("prompts.json");
        let mut p = Prompts::load_from(path.clone());
        let review = p.put(None, "", "Review {{file}} for bugs\nand say what to fix").unwrap();
        let tests = p.put(None, "Write tests", "Add tests for {{feature}}").unwrap();
        assert!(p.put(None, "Empty", "  ").is_err());
        p.put(Some(review), "Review a file", "Review {{file}} for bugs").unwrap();
        p.save_if_dirty();
        let mut again = Prompts::load_from(path);
        assert_eq!(again.list.iter().map(|x| (x.id, x.name.as_str())).collect::<Vec<_>>(), [(review, "Review a file"), (tests, "Write tests")]);
        again.remove(tests);
        assert_eq!(again.list.len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
