#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent;
mod canvas;
mod commands;
mod crash;
mod editor;
mod engine;
mod google;
mod mcp_app;
mod memory;
mod missions;
mod notify;
mod prompts;
mod search;
mod sessions;
mod summon;
mod settings;
mod sight;
mod sync;
mod sysmon;
mod terminal;
mod update;
mod util;
mod win;
mod window;
mod worktree;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use parking_lot::Mutex;
use tauri::Manager;

use commands::CoreState;

fn main() {
    // Check the actual release exe, without starting the app or consulting a system CLI.
    if std::env::args_os().nth(1).is_some_and(|a| a == "--check-copilot-bundle") {
        let runtime = github_copilot_sdk::install_bundled_runtime().is_some_and(|p| p.is_file() && p.with_file_name("runtime.node").is_file());
        let cli = github_copilot_sdk::install_bundled_cli().is_some_and(|p| p.is_file());
        std::process::exit(if runtime && cli { 0 } else { 1 });
    }

    // Installer hooks (install, update, uninstall) run and exit here, and an update that was
    // downloaded but not installed yet is applied before the app starts.
    velopack::VelopackApp::build().run();
    let ended_badly = crash::start();

    let runtime = Arc::new(
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .thread_name("graysense-rt")
            .enable_all()
            .build()
            .expect("failed to start the tokio runtime"),
    );
    let cwd = std::env::current_dir().ok();
    let startup = engine::Startup::parse(std::env::args().skip(1), cwd.as_deref());
    let terminals = terminal::Terminals::default();

    let builder = tauri::Builder::default();
    // One Graysense at a time: a second launch hands its arguments to the running one. Release
    // builds only, so a development build runs beside the installed app.
    #[cfg(all(windows, not(debug_assertions)))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        let startup = engine::Startup::parse(args.into_iter().skip(1), Some(std::path::Path::new(&cwd)));
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
        if let Some(state) = app.try_state::<CoreState>() {
            let core = state.0.clone();
            std::thread::spawn(move || {
                let mut c = core.lock();
                c.open_startup(startup);
                drop(c.send_out());
            });
        }
    }));

    let page_terminals = terminals.clone();
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(summon::plugin())
        .register_asynchronous_uri_scheme_protocol(mcp_app::SCHEME, |ctx, request, responder| mcp_app::serve(ctx.app_handle(), &request, responder))
        .manage(google::BrowserLogin::default())
        .manage(window::Maximize::default())
        .manage(terminals.clone())
        // Terminals live on the page: a page that loads again (a reload) starts its shells anew.
        .on_page_load(move |webview, payload| {
            if webview.label() == "main" && matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                let terminals = page_terminals.clone();
                std::thread::spawn(move || terminals.kill_all());
            }
        })
        .setup(move |app| {
            #[cfg(windows)]
            std::thread::spawn(notify::register);
            let courier = engine::Courier::start(app.handle().clone());
            let (mut core, rx) = engine::Core::new(runtime, startup, terminals, courier);
            if ended_badly {
                core.note_unexpected_end();
            }
            summon::start(app.handle().clone(), core.settings.summon_key.as_deref());
            let focused = core.window_focused.clone();
            app.manage(window::Closing::new(core.unfinished.clone()));
            app.manage(core.pace.clone());
            let core = Arc::new(Mutex::new(core));
            app.manage(CoreState(core.clone()));
            engine::run_loop(core, rx);
            open_main_window(app.handle(), focused)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::snapshot,
            commands::painted,
            google::remote_google_sign_in,
            google::cancel_google_sign_in,
            commands::act,
            commands::search,
            commands::app_view,
            commands::list_dir,
            commands::complete_path,
            commands::save_pasted_image,
            commands::save_remote_attachment,
            commands::read_text,
            commands::read_session_file,
            commands::save_session_file,
            commands::read_image,
            commands::terminal_shells,
            commands::terminal_spawn,
            commands::run_command,
            commands::path_kinds,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_pause,
            commands::terminal_kill,
            commands::window_reveal,
            commands::close_heard,
            commands::close_now,
            commands::page_error,
            commands::window_theme,
            commands::worktree_review,
            commands::worktree_setup,
            commands::worktree_apply_setup,
            commands::worktree_list,
            commands::worktree_details,
            commands::worktree_cleanup,
        ])
        .build(tauri::generate_context!())
        .expect("error while starting Graysense")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // First: Windows shutting down doesn't wait for everything after it.
                crash::closed();
                if let Some(state) = app.try_state::<CoreState>() {
                    state.0.lock().on_exit();
                }
            }
        });
}

/// Graysense's window (`app > windows` in tauri.conf.json, which doesn't create it). It starts
/// hidden; the UI shows it once its first screen is painted, or after a few seconds regardless.
fn open_main_window(app: &tauri::AppHandle, focused: Arc<AtomicBool>) -> tauri::Result<()> {
    let Some(config) = app.config().app.windows.iter().find(|w| w.label == "main").cloned() else {
        return Err(tauri::Error::WindowNotFound);
    };
    // Clipboard access lets the terminal paste without a prompt. The window only shows Graysense's page,
    // which opens links in the browser itself: a request to the core made while WebView2 asks about a
    // new window is lost, and Tauri then does without its faster way to answer.
    let builder = tauri::WebviewWindowBuilder::from_config(app, &config)?.enable_clipboard_access().on_navigation(window::is_ours).on_new_window(|url, _| {
        window::open_outside(&url);
        tauri::webview::NewWindowResponse::Deny
    });
    // Development builds can expose the page to DevTools automation (never release builds).
    #[cfg(debug_assertions)]
    let builder = match std::env::var("GRAYSENSE_DEVTOOLS_PORT") {
        Ok(port) if port.parse::<u16>().is_ok() => builder.additional_browser_args(&format!("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={port}")),
        _ => builder,
    };
    let window = builder.build()?;
    #[cfg(windows)]
    if let Err(e) = win::set_taskbar_icon(&window) {
        tracing::warn!("Couldn't set the taskbar icon: {e}");
    }
    window::restore(&window);
    let this = window.clone();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::Focused(f) => {
            focused.store(*f, Ordering::Relaxed);
            if !f {
                window::save(&this);
            }
        }
        tauri::WindowEvent::CloseRequested { api, .. } if window::close_requested(&this) => api.prevent_close(),
        _ => {}
    });
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(4));
        window::reveal(&window);
    });
    Ok(())
}
