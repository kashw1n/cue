use tauri::{AppHandle, Manager, RunEvent, WindowEvent};

mod audio;
mod commands;
mod shortcuts;
mod tray;
#[cfg(target_os = "macos")]
mod window_mac;

pub fn show_editor(app: &AppHandle) {
    if let Some(editor) = app.get_webview_window("editor") {
        let _ = editor.unminimize();
        let _ = editor.show();
        let _ = editor.set_focus();
    }
}

/// Dev-only: `CUE_DEBUG_AUTOPLAY=<mode>` shows the prompter and starts scrolling
/// a few seconds after launch, so the overlay can be checked without clicking.
#[cfg(debug_assertions)]
fn debug_autoplay(app: AppHandle) {
    use tauri::Emitter;
    if std::env::var_os("CUE_DEBUG_CAPTURABLE").is_some() {
        if let Some(w) = app.get_webview_window(commands::PROMPTER) {
            let _ = w.set_content_protected(false);
        }
    }
    let Ok(mode) = std::env::var("CUE_DEBUG_AUTOPLAY") else { return };
    std::thread::spawn(move || {
        let delay = std::env::var("CUE_DEBUG_DELAY").ok().and_then(|s| s.parse().ok()).unwrap_or(4);
        std::thread::sleep(std::time::Duration::from_secs(delay));
        let _ = app.emit("cue:debug-mode", mode);
        std::thread::sleep(std::time::Duration::from_millis(300));
        let _ = app.emit("cue:control", serde_json::json!({ "action": "play" }));
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(shortcuts::plugin())
        .manage(shortcuts::Registry::default())
        .invoke_handler(tauri::generate_handler![
            commands::show_prompter,
            commands::hide_prompter,
            commands::toggle_prompter,
            commands::is_prompter_visible,
            commands::list_displays,
            commands::place_prompter,
            commands::prompter_frame,
            commands::set_prompter_frame,
            commands::frontend_log,
            commands::set_mic_wanted,
            commands::set_vad_config,
            commands::mic_status,
            commands::open_mic_settings,
            shortcuts::set_shortcuts,
            tray::quit_now,
        ])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Neither window is ever destroyed: the editor hides, and the
                // prompter is only hidden via its own toggle.
                api.prevent_close();
                if window.label() == "editor" {
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            app.manage(audio::Audio::start(app.handle().clone()));
            commands::watch_hover(app.handle().clone());
            tray::build(app.handle())?;
            #[cfg(target_os = "macos")]
            {
                let prompter = app
                    .get_webview_window(commands::PROMPTER)
                    .expect("prompter window is declared in tauri.conf.json");
                window_mac::configure_overlay(&prompter)?;
                window_mac::observe_screen_changes(app.handle().clone());
            }
            show_editor(app.handle());
            #[cfg(debug_assertions)]
            debug_autoplay(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Cue");

    app.run(|app, event| match event {
        // ⌘Q / app menu Quit: let the editor save first.
        RunEvent::ExitRequested { api, code: None, .. } if !tray::is_quitting() => {
            api.prevent_exit();
            tray::request_quit(app);
        }
        // Clicking the Dock icon brings the editor back.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_editor(app),
        _ => {}
    });
}
