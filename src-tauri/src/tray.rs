//! Menu-bar (tray) icon: Show Editor, Show/Hide Prompter, Start/Pause, Quit.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Listener, Manager, Wry};

use crate::{commands, shortcuts};

static QUITTING: AtomicBool = AtomicBool::new(false);

pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let show_editor = MenuItem::with_id(app, "show-editor", "Show Editor", true, None::<&str>)?;
    let prompter = MenuItem::with_id(app, "toggle-prompter", "Show Prompter", true, None::<&str>)?;
    let play = MenuItem::with_id(app, "toggle-play", "Start", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Cue", true, Some("CmdOrCtrl+Q"))?;
    let menu = Menu::with_items(
        app,
        &[&show_editor, &prompter, &play, &PredefinedMenuItem::separator(app)?, &quit],
    )?;

    TrayIconBuilder::with_id("cue")
        .icon(Image::from_bytes(include_bytes!("../icons/tray-template.png"))?)
        .icon_as_template(true)
        .tooltip("Cue")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show-editor" => crate::show_editor(app),
            "toggle-prompter" => shortcuts::dispatch(app, "toggleVisibility"),
            "toggle-play" => shortcuts::dispatch(app, "togglePlay"),
            "quit" => request_quit(app),
            _ => {}
        })
        .build(app)?;

    // Keep labels in sync with the prompter.
    update_on(app, commands::EVT_PROMPTER_VISIBLE, prompter, |payload| {
        if payload.as_bool() == Some(true) { "Hide Prompter" } else { "Show Prompter" }
    });
    update_on(app, "cue:state", play, |payload| {
        let active = payload["playing"].as_bool() == Some(true) || payload["countingDown"].as_bool() == Some(true);
        if active { "Pause" } else { "Start" }
    });
    Ok(())
}

fn update_on(app: &AppHandle, event: &str, item: MenuItem<Wry>, label: fn(&serde_json::Value) -> &'static str) {
    app.listen(event, move |e| {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(e.payload()) {
            let _ = item.set_text(label(&v));
        }
    });
}

/// Ask the editor to flush unsaved changes, then exit. Falls back to exiting
/// after a short timeout if the editor does not answer.
pub fn request_quit(app: &AppHandle) {
    if QUITTING.load(Ordering::SeqCst) {
        return;
    }
    let _ = app.emit_to("editor", "cue:quit-requested", ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1500));
        quit(&app);
    });
}

fn quit(app: &AppHandle) {
    QUITTING.store(true, Ordering::SeqCst);
    if let Some(w) = app.get_webview_window(commands::PROMPTER) {
        let _ = w.hide();
    }
    app.exit(0);
}

pub fn is_quitting() -> bool {
    QUITTING.load(Ordering::SeqCst)
}

/// Called by the editor after it has saved.
#[tauri::command]
pub fn quit_now(app: AppHandle) {
    quit(&app);
}
