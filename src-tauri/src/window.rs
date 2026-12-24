//! Graysense's window: what it shows, where it was the last time, and asking before closing it
//! stops something.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, Url, WebviewWindow};

use crate::settings;
use crate::terminal::Terminals;

/// How long the page has to answer before closing doesn't wait for it: one that hangs must never
/// keep the window open.
const PATIENCE: Duration = Duration::from_secs(3);

// ------------------------------------------------------------------ what it shows

/// Graysense's own page, the only one the window goes to. Anything else opens in the browser.
pub fn is_ours(url: &Url) -> bool {
    let ours = match url.scheme() {
        // Elsewhere than on Windows, this is asked about frames too.
        "tauri" | "about" | crate::mcp_app::SCHEME => true,
        "http" | "https" => url.host_str() == Some("tauri.localhost") || (cfg!(debug_assertions) && url.host_str() == Some("localhost") && url.port() == Some(1420)),
        _ => false,
    };
    if !ours {
        open_outside(url);
    }
    ours
}

pub fn open_outside(url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto")
        && let Err(e) = tauri_plugin_opener::open_url(url.as_str(), None::<&str>)
    {
        tracing::warn!("couldn't open a link: {e}");
    }
}

// ------------------------------------------------------------------ closing

/// What closing Graysense would stop.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct AtStake {
    /// Sessions whose agent hasn't finished (they carry on when it's opened again).
    pub agents: usize,
    /// Terminals running something (it's gone for good).
    pub commands: usize,
}

/// Where the question whether to close stands.
#[derive(Default)]
pub struct Closing {
    /// Sessions whose agent hasn't finished, as the core last said: closing doesn't wait for it.
    agents: Arc<AtomicUsize>,
    asked: Mutex<Option<Instant>>,
    heard: AtomicBool,
}

impl Closing {
    pub fn new(agents: Arc<AtomicUsize>) -> Self {
        Self { agents, ..Default::default() }
    }

    /// Ask before closing? Not when the page never answered the last time.
    fn ask(&self, now: Instant) -> bool {
        let mut asked = self.asked.lock();
        let heard = self.heard.swap(false, Ordering::Relaxed);
        match *asked {
            Some(t) if !heard && now.duration_since(t) > PATIENCE => return false,
            // Clicking again while it's still thinking doesn't start the wait over.
            Some(_) if !heard => {}
            _ => *asked = Some(now),
        }
        true
    }

    /// The page is asking.
    pub fn heard(&self) {
        self.heard.store(true, Ordering::Relaxed);
    }
}

/// The window is being closed. Returns whether to leave it open: the page asks first.
pub fn close_requested(window: &WebviewWindow) -> bool {
    save(window);
    let (closing, terminals) = (window.state::<Closing>(), window.state::<Terminals>());
    let stake = AtStake { agents: closing.agents.load(Ordering::Relaxed), commands: terminals.busy() };
    stake != AtStake::default() && closing.ask(Instant::now()) && window.emit("close-asked", stake).is_ok()
}

// ------------------------------------------------------------------ where it is

/// Where windows can be on a screen, in pixels, and how large it shows things.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
struct Screen {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    scale: f64,
}

/// `window.json`: the window's place when it isn't maximized (in pixels), and whether it was.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct Placement {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    maximized: bool,
    /// How large things showed where it was.
    scale: f64,
    /// The screens there were.
    screens: Vec<Screen>,
}

impl Placement {
    fn path() -> PathBuf {
        settings::config_dir().join("window.json")
    }

    /// The same place, as long as the screens are the same. On others (a laptop taken from its
    /// dock, another resolution) it's as large as it looked, all of it on the nearest screen.
    fn on(self, screens: Vec<Screen>) -> Self {
        if self.screens == screens {
            return self;
        }
        let middle = |x: i32, y: i32, width: i32, height: i32| (i64::from(x) + i64::from(width) / 2, i64::from(y) + i64::from(height) / 2);
        let (across, down) = middle(self.x, self.y, self.width, self.height);
        let away = |s: &&Screen| {
            let (x, y) = middle(s.x, s.y, s.width, s.height);
            (x - across).pow(2) + (y - down).pow(2)
        };
        let Some(&s) = screens.iter().min_by_key(away) else { return self };
        let grown = |n: i32| (f64::from(n) * s.scale / self.scale).round() as i32;
        let (width, height) = (grown(self.width).min(s.width), grown(self.height).min(s.height));
        Self { x: self.x.clamp(s.x, s.x + s.width - width), y: self.y.clamp(s.y, s.y + s.height - height), width, height, scale: s.scale, screens, ..self }
    }
}

fn screens(window: &WebviewWindow) -> Vec<Screen> {
    let all = window.available_monitors().unwrap_or_default();
    let of = |m: &tauri::Monitor| {
        let room = m.work_area();
        // Windows places windows as if a taskbar on the left or at the top weren't there.
        let at = if cfg!(windows) { *m.position() } else { room.position };
        Screen { x: at.x, y: at.y, width: room.size.width as i32, height: room.size.height as i32, scale: m.scale_factor() }
    };
    all.iter().map(of).collect()
}

/// It was maximized, and is again once it shows: where it goes when it no longer is.
#[derive(Default)]
pub struct Maximize(Mutex<Option<Placement>>);

/// Keep where the window is for the next time.
pub fn save(window: &WebviewWindow) {
    // Before it shows, it isn't where the user put it.
    if !window.is_visible().unwrap_or(false) {
        return;
    }
    let Some(now) = placement(window) else { return };
    if last().as_ref() != Some(&now)
        && let Err(e) = settings::write_json(&Placement::path(), &now)
    {
        tracing::warn!("couldn't keep the window's place: {e}");
    }
}

fn last() -> Option<Placement> {
    serde_json::from_slice(&std::fs::read(Placement::path()).ok()?).ok()
}

/// Put a window that isn't shown yet where it was, or where it fits when that's not known.
pub fn restore(window: &WebviewWindow) {
    let last = last().map(|p| p.on(screens(window)));
    match &last {
        Some(at) => place(window, at, false),
        None => fit(window),
    }
    if last.is_some_and(|p| p.maximized) {
        *window.state::<Maximize>().0.lock() = placement(window);
        fill(window);
    }
}

/// Show it for the first time.
pub fn reveal(window: &WebviewWindow) {
    if window.is_visible().unwrap_or(true) {
        return;
    }
    // Not held while the window moves: that waits for the main thread, which may be here too.
    let normal = window.state::<Maximize>().0.lock().take();
    if let Some(normal) = normal {
        place(window, &normal, true);
    }
    let _ = window.show();
    let _ = window.set_focus();
}

/// The usual size is larger than a small screen, or one with large text.
fn fit(window: &WebviewWindow) {
    let (Ok(Some(screen)), Ok(outer), Ok(inner)) = (window.current_monitor(), window.outer_size(), window.inner_size()) else { return };
    let room = screen.work_area().size;
    let fitted = |outer: u32, inner: u32, room: u32| if outer <= room { inner } else { (room * 24 / 25).saturating_sub(outer - inner) };
    let size = PhysicalSize::new(fitted(outer.width, inner.width, room.width), fitted(outer.height, inner.height, room.height));
    if size != inner {
        let _ = window.set_size(size);
        let _ = window.center();
    }
}

/// Give a hidden window the size it will have maximized, so its page doesn't move once it shows.
/// (A maximized window's frame is off the screen, except for its title bar.)
fn fill(window: &WebviewWindow) {
    let (Ok(Some(screen)), Ok(outer), Ok(inner)) = (window.current_monitor(), window.outer_size(), window.inner_size()) else { return };
    let room = screen.work_area();
    let frame = (outer.width - inner.width) / 2;
    let _ = window.set_position(PhysicalPosition::new(room.position.x - frame as i32, room.position.y - frame as i32));
    let _ = window.set_size(PhysicalSize::new(room.size.width, (room.size.height + 2 * frame).saturating_sub(outer.height - inner.height)));
}

#[cfg(windows)]
fn placement(window: &WebviewWindow) -> Option<Placement> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowPlacement, SW_SHOWMAXIMIZED, WPF_RESTORETOMAXIMIZED};
    let hwnd = window.hwnd().ok()?;
    let mut at = empty_placement();
    // SAFETY: our live window, and a structure that says its own size.
    if unsafe { GetWindowPlacement(hwnd.0, &mut at) } == 0 {
        return None;
    }
    let r = at.rcNormalPosition;
    // Minimized, it can go back to being maximized.
    let maximized = at.showCmd == SW_SHOWMAXIMIZED as u32 || at.flags & WPF_RESTORETOMAXIMIZED != 0;
    let scale = window.scale_factor().ok()?;
    (r.right > r.left && r.bottom > r.top).then(|| Placement { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, maximized, scale, screens: screens(window) })
}

/// Put it there, hidden still or (`show`) maximized.
#[cfg(windows)]
fn place(window: &WebviewWindow, at: &Placement, show: bool) {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{SW_HIDE, SW_SHOWMAXIMIZED, SetWindowPlacement, ShowWindow};
    let Ok(hwnd) = window.hwnd() else { return };
    let mut to = empty_placement();
    to.showCmd = if show { SW_SHOWMAXIMIZED } else { SW_HIDE } as u32;
    to.rcNormalPosition = RECT { left: at.x, top: at.y, right: at.x + at.width, bottom: at.y + at.height };
    if show {
        // Maximized first, the place it goes back to is only noted: it doesn't pass through it.
        // SAFETY: our live window.
        unsafe { ShowWindow(hwnd.0, SW_SHOWMAXIMIZED) };
    }
    // Moving to a screen with another scale resizes the window to suit it: the second time, it's
    // on that screen already and keeps the size it's given.
    for _ in 0..if show { 1 } else { 2 } {
        // SAFETY: our live window, and a structure that says its own size.
        unsafe { SetWindowPlacement(hwnd.0, &to) };
    }
}

#[cfg(windows)]
fn empty_placement() -> windows_sys::Win32::UI::WindowsAndMessaging::WINDOWPLACEMENT {
    // SAFETY: a plain structure of numbers, for which zero is fine.
    let mut p: windows_sys::Win32::UI::WindowsAndMessaging::WINDOWPLACEMENT = unsafe { std::mem::zeroed() };
    p.length = size_of_val(&p) as u32;
    p
}

#[cfg(not(windows))]
fn placement(window: &WebviewWindow) -> Option<Placement> {
    let (at, size) = (window.outer_position().ok()?, window.inner_size().ok()?);
    let maximized = window.is_maximized().ok()?;
    let normal = Placement { x: at.x, y: at.y, width: size.width as i32, height: size.height as i32, maximized, scale: window.scale_factor().ok()?, screens: screens(window) };
    // Its size when it isn't maximized is the one it had before.
    Some(if maximized { Placement { maximized, ..last().unwrap_or(normal) } } else { normal })
}

#[cfg(not(windows))]
fn place(window: &WebviewWindow, at: &Placement, show: bool) {
    let _ = window.set_position(PhysicalPosition::new(at.x, at.y));
    let _ = window.set_size(PhysicalSize::new(at.width as u32, at.height as u32));
    if show {
        let _ = window.maximize();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_that_never_answers_can_not_keep_the_window_open() {
        let closing = Closing::default();
        let start = Instant::now();
        let after = |s: f32| start + Duration::from_secs_f32(s);
        // Clicking again while the page thinks waits for it, but not forever.
        assert!(closing.ask(after(0.0)) && closing.ask(after(1.5)));
        assert!(!closing.ask(after(3.1)));
        // One that asks can take as long as it takes to be answered, each time.
        let closing = Closing::default();
        // (It can also have asked about something of its own before.)
        closing.heard();
        assert!(closing.ask(after(0.0)));
        closing.heard();
        assert!(closing.ask(after(60.0)) && closing.ask(after(61.0)));
        assert!(!closing.ask(after(64.0)));
    }

    #[test]
    fn a_window_comes_back_where_it_was_and_whole_when_the_screens_are_others() {
        let screen = |x, y, width, height, scale| Screen { x, y, width, height, scale };
        let (laptop, desk) = (screen(0, 0, 2560, 1392, 1.5), screen(2560, -200, 3840, 2100, 1.0));
        let at = |x, y, width, height, scale, screens: &[Screen]| Placement { x, y, width, height, maximized: false, scale, screens: screens.to_vec() };
        let shown = |p: Placement, on: &[Screen]| {
            let p = p.on(on.to_vec());
            (p.x, p.y, p.width, p.height)
        };
        // Hanging off the edge is how it was left.
        assert_eq!(shown(at(2300, 900, 1600, 980, 1.5, &[laptop]), &[laptop]), (2300, 900, 1600, 980));
        // Left on a screen that's gone, it's on the one that isn't, as large as it looked or as fits.
        assert_eq!(shown(at(3000, 0, 1200, 800, 1.0, &[laptop, desk]), &[laptop]), (760, 0, 1800, 1200));
        assert_eq!(shown(at(2600, 100, 3000, 1800, 1.0, &[laptop, desk]), &[laptop]), (0, 0, 2560, 1392));
        // One more screen doesn't move it, and one that's now smaller doesn't cut it off.
        assert_eq!(shown(at(100, 80, 1600, 980, 1.5, &[laptop]), &[laptop, desk]), (100, 80, 1600, 980));
        assert_eq!(shown(at(1000, 500, 1500, 800, 1.5, &[laptop]), &[screen(0, 0, 1920, 1032, 1.5)]), (420, 232, 1500, 800));
        assert_eq!(shown(at(100, 80, 1600, 980, 1.5, &[laptop]), &[]), (100, 80, 1600, 980));
    }
}
