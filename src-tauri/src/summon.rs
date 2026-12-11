//! The summon key: a key that brings Graysense to the front from any app (and, pressed while it's
//! in front, sends it back). Off until the user chooses a key.

use std::sync::OnceLock;

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _key, event| {
            if event.state() == ShortcutState::Pressed {
                toggle(app);
            }
        })
        .build()
}

/// Remember the app, to register keys with, and use `key`.
pub fn start(app: AppHandle, key: Option<&str>) {
    let _ = APP.set(app);
    if let Err(e) = set(key) {
        tracing::warn!("{e}");
    }
}

/// A key the summon key can be (`"Ctrl+Alt+Space"`): it needs a modifier.
pub fn valid(key: &str) -> bool {
    key.contains('+') && key.parse::<Shortcut>().is_ok()
}

/// Use `key` to summon Graysense (none: no key).
pub fn set(key: Option<&str>) -> Result<(), String> {
    let Some(app) = APP.get() else { return Ok(()) };
    let keys = app.global_shortcut();
    let _ = keys.unregister_all();
    let Some(key) = key.map(str::trim).filter(|k| !k.is_empty()) else { return Ok(()) };
    keys.register(key).map_err(|e| format!("Graysense couldn't use {key} to summon it ({e}). Another app may be using it: try another key."))
}

/// Bring Graysense to the front with the keyboard in its message box, or, if it's there, send it back.
fn toggle(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let front = w.is_focused().unwrap_or(false) && w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false);
    if front {
        let _ = w.minimize();
    } else {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        let _ = w.emit("summon", ());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_summon_key_needs_a_modifier_and_a_key_windows_knows() {
        assert!(valid("Ctrl+Alt+Space"));
        assert!(valid("Ctrl+Shift+K"));
        assert!(valid("Alt+F12"));
        assert!(!valid("Space"));
        assert!(!valid("Ctrl+Alt+Nope"));
    }
}
