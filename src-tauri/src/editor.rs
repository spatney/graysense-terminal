//! Bounded, lossless editing of existing files in a session's working folder.

use std::fs::{File, Permissions};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

use parking_lot::Mutex;
use serde::Serialize;
use tempfile::NamedTempFile;

const LIMIT: usize = 1024 * 1024;
const PREVIEW: usize = 256 * 1024;
const OUTSIDE: &str = "Choose a file inside this session's folder.";
const NOT_TEXT: &str = "This isn't a UTF-8 text file. Open it in another app to view it.";
const CHANGED: &str = "The file changed on disk. Copy your edits before reloading the file.";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    text: String,
    revision: Option<String>,
    read_only: Option<&'static str>,
}

struct Source {
    path: PathBuf,
    permissions: Permissions,
    bom: bool,
    newline: &'static str,
    document: Document,
}

// A content check, not a timestamp: two saves can fall in the same clock tick.
fn revision(path: &Path, text: &str) -> String {
    let mut h = DefaultHasher::new();
    path.hash(&mut h);
    text.hash(&mut h);
    format!("{:016x}", h.finish())
}

fn line_ending(text: &str) -> Option<&'static str> {
    if !text.contains('\r') {
        Some("\n")
    } else if !text.contains('\n') {
        Some("\r")
    } else if text.split("\r\n").all(|s| !s.contains(['\r', '\n'])) {
        Some("\r\n")
    } else {
        None
    }
}

fn load(root: &Path, path: &Path) -> Result<Source, String> {
    let failed = |e: std::io::Error| format!("Couldn't read the file: {e}");
    if !path.is_absolute() || path.components().any(|c| match c {
        Component::ParentDir => true,
        Component::Normal(name) => name.to_string_lossy().contains(':'),
        _ => false,
    }) {
        return Err(OUTSIDE.into());
    }
    // Resolve both sides, including directory junctions, and write only to the resolved path.
    let root = root.canonicalize().map_err(failed)?;
    let path = path.canonicalize().map_err(failed)?;
    if !path.starts_with(&root) || !path.symlink_metadata().map_err(failed)?.is_file() {
        return Err(OUTSIDE.into());
    }
    let file = File::open(&path).map_err(failed)?;
    let meta = file.metadata().map_err(failed)?;
    let large = meta.len() > LIMIT as u64;
    let max = if large { PREVIEW } else { LIMIT };
    let mut bytes = Vec::with_capacity(meta.len().min(max as u64) as usize + 1);
    file.take(max as u64 + 1).read_to_end(&mut bytes).map_err(failed)?;
    let truncated = large || bytes.len() > max;
    if truncated {
        bytes.truncate(PREVIEW);
        if let Err(e) = std::str::from_utf8(&bytes) && e.error_len().is_none() {
            bytes.truncate(e.valid_up_to());
        }
    }
    if bytes.contains(&0) {
        return Err(NOT_TEXT.into());
    }
    let mut text = String::from_utf8(bytes).map_err(|_| NOT_TEXT)?;
    let newline = line_ending(&text);
    let read_only = if truncated {
        Some("Preview only: first 256 KB. Files over 1 MB can't be edited here.")
    } else if meta.permissions().readonly() {
        Some("This file is read-only on disk.")
    } else if newline.is_none() {
        Some("Read-only to preserve mixed line endings.")
    } else {
        None
    };
    let revision = read_only.is_none().then(|| revision(&path, &text));
    let bom = text.starts_with('\u{feff}');
    if bom {
        text.remove(0);
    }
    let document = Document { text, revision, read_only };
    Ok(Source { path, permissions: meta.permissions(), bom, newline: newline.unwrap_or("\n"), document })
}

pub fn read(root: &Path, path: &Path) -> Result<Document, String> {
    Ok(load(root, path)?.document)
}

pub fn save(root: &Path, path: &Path, expected: &str, mut text: String) -> Result<String, String> {
    const TOO_BIG: &str = "Keep the file under 1 MB to save it here.";
    if text.len() > LIMIT {
        return Err(TOO_BIG.into());
    }
    if text.contains(['\0', '\r']) {
        return Err("Expected plain text with LF line breaks.".into());
    }
    let source = load(root, path)?;
    if let Some(reason) = source.document.read_only {
        return Err(reason.into());
    }
    if source.document.revision.as_deref() != Some(expected) {
        return Err(CHANGED.into());
    }
    // CodeMirror uses LF internally. Keep the original encoding on disk.
    if source.newline != "\n" {
        text = text.replace('\n', source.newline);
    }
    if source.bom {
        text.insert(0, '\u{feff}');
    }
    if text.len() > LIMIT {
        return Err(TOO_BIG.into());
    }
    let failed = |e: std::io::Error| format!("Couldn't save the file: {e}");
    let mut tmp = NamedTempFile::new_in(source.path.parent().ok_or(OUTSIDE)?).map_err(failed)?;
    tmp.write_all(text.as_bytes()).map_err(failed)?;
    tmp.as_file().set_permissions(source.permissions).map_err(failed)?;
    tmp.as_file().sync_all().map_err(failed)?;
    // Serialize only the final check and replacement across desktop and Remote editors.
    static COMMIT: Mutex<()> = Mutex::new(());
    let _commit = COMMIT.lock();
    if read(root, path)?.revision.as_deref() != Some(expected) {
        return Err(CHANGED.into());
    }
    tmp.persist(&source.path).map_err(|e| failed(e.error))?;
    Ok(revision(&source.path, &text))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn preserves_encoding_and_rejects_stale_or_missing_files() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("hello.txt");
        fs::write(&file, "\u{feff}one\r\ntwo\r\n").unwrap();
        let doc = read(root.path(), &file).unwrap();
        assert_eq!(doc.text, "one\r\ntwo\r\n");
        let old = doc.revision.unwrap();
        let new = save(root.path(), &file, &old, "one\nthree\n".into()).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "\u{feff}one\r\nthree\r\n");
        assert_eq!(read(root.path(), &file).unwrap().revision.as_ref(), Some(&new));
        assert_eq!(save(root.path(), &file, &old, "lost".into()).unwrap_err(), CHANGED);
        fs::write(&file, "\u{feff}one\r\nother\r\n").unwrap();
        assert_eq!(save(root.path(), &file, &new, "lost".into()).unwrap_err(), CHANGED);
        assert_eq!(fs::read_to_string(&file).unwrap(), "\u{feff}one\r\nother\r\n");
        fs::remove_file(&file).unwrap();
        assert!(save(root.path(), &file, &new, "lost".into()).is_err());
        assert!(!file.exists());
    }

    #[test]
    fn never_saves_a_partial_or_lossy_preview() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("data");
        fs::write(&file, format!("{}{}{}", "a".repeat(PREVIEW - 1), '\u{20ac}', "b".repeat(LIMIT))).unwrap();
        let doc = read(root.path(), &file).unwrap();
        assert_eq!(doc.text.len(), PREVIEW - 1);
        assert!(doc.revision.is_none());
        assert!(save(root.path(), &file, "", doc.text).is_err());
        assert!(file.metadata().unwrap().len() > LIMIT as u64);
        for bytes in [b"binary\0".as_slice(), b"\xff\xfe"] {
            fs::write(&file, bytes).unwrap();
            assert!(read(root.path(), &file).is_err());
        }
        fs::write(&file, "a\r\nb\n").unwrap();
        assert!(read(root.path(), &file).unwrap().revision.is_none());
        fs::write(&file, "").unwrap();
        let empty = read(root.path(), &file).unwrap().revision.unwrap();
        assert!(save(root.path(), &file, &empty, "x".repeat(LIMIT + 1)).is_err());
        save(root.path(), &file, &empty, "hello".into()).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "hello");
    }

    #[test]
    fn only_regular_files_inside_the_session() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        fs::create_dir(&root).unwrap();
        let outside = dir.path().join("project-other");
        fs::write(&outside, "unchanged").unwrap();
        let rev = read(dir.path(), &outside).unwrap().revision.unwrap();
        assert!(read(&root, &root).is_err());
        assert!(read(&root, &root.join("..").join("project-other")).is_err());
        assert!(save(&root, &outside, &rev, "lost".into()).is_err());
        #[cfg(unix)]
        {
            let link = root.join("link");
            std::os::unix::fs::symlink(&outside, &link).unwrap();
            assert!(save(&root, &link, &rev, "lost".into()).is_err());
        }
        assert_eq!(fs::read_to_string(outside).unwrap(), "unchanged");
    }
}
