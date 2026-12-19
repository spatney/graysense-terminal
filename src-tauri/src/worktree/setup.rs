//! Suggestions are data, not scripts from a checkout. Only a user's checked names may be copied.

use std::fs::{self, File, OpenOptions};
use std::path::Path;

use serde::Serialize;

use super::{Info, ensure_current, exec, failure};

const LOCAL_FILES: &[&str] = &[".env", ".env.local", ".env.development.local", ".env.test.local"];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    pub command: Option<&'static str>,
    pub dependencies_present: Option<bool>,
    pub configs: Vec<&'static str>,
}

pub fn inspect(info: &Info) -> Result<Setup, String> {
    ensure_current(info)?;
    let dir = &info.path;
    let file = |name: &str| dir.join(name).is_file();
    let (command, dependencies_present) = if file("package.json") {
        let command = if file("pnpm-lock.yaml") {
            "pnpm install --frozen-lockfile"
        } else if file("yarn.lock") {
            "yarn install"
        } else if file("bun.lock") || file("bun.lockb") {
            "bun install"
        } else if file("package-lock.json") || file("npm-shrinkwrap.json") {
            "npm ci"
        } else {
            "npm install"
        };
        (Some(command), Some(dir.join("node_modules").is_dir()))
    } else if file("uv.lock") {
        (Some("uv sync"), Some(dir.join(".venv").is_dir()))
    } else if file("Cargo.toml") {
        (Some("cargo fetch"), None)
    } else if file("go.mod") {
        (Some("go mod download"), None)
    } else {
        (None, None)
    };
    let mut configs = Vec::new();
    for &name in LOCAL_FILES {
        if can_copy(info, name)? {
            configs.push(name);
        }
    }
    Ok(Setup { command, dependencies_present, configs })
}

fn ignored(dir: &Path, name: &str) -> Result<bool, String> {
    let r = exec(dir, &["check-ignore", "-q", "--", name], 30)?;
    if !r.ok && !r.stderr.trim().is_empty() {
        return Err(failure(&r));
    }
    Ok(r.ok)
}

fn can_copy(info: &Info, name: &str) -> Result<bool, String> {
    if !LOCAL_FILES.contains(&name) {
        return Ok(false);
    }
    let plain = match fs::symlink_metadata(info.repo.join(name)) {
        Ok(meta) => meta.is_file(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        Err(e) => return Err(format!("Couldn't check {name}: {e}")),
    };
    Ok(plain && !info.path.join(name).try_exists().map_err(|e| e.to_string())? && ignored(&info.repo, name)? && ignored(&info.path, name)?)
}

pub fn copy_configs(info: &Info, names: &[String]) -> Result<(), String> {
    ensure_current(info)?;
    for name in names {
        if !can_copy(info, name)? {
            return Err(format!("Can't copy {name}. Only missing local settings ignored by Git in both folders can be copied."));
        }
    }
    for name in names {
        let into = info.path.join(name);
        let mut input = File::open(info.repo.join(name)).map_err(|e| format!("Couldn't read {name}: {e}"))?;
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut output = options.open(&into).map_err(|e| format!("Couldn't create {name}: {e}"))?;
        if let Err(e) = std::io::copy(&mut input, &mut output) {
            drop(output);
            let _ = fs::remove_file(into);
            return Err(format!("Couldn't copy {name}: {e}"));
        }
    }
    Ok(())
}
