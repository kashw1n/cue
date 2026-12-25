//! Configurable global shortcuts. They are registered from Rust so they work
//! while any other app (the recording app) is focused; each maps to a prompter action.

use std::collections::HashMap;
use std::str::FromStr;
use std::sync::Mutex;

use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

use crate::commands;

pub const EVT_CONTROL: &str = "cue:control";

/// Registered shortcut id → action name.
#[derive(Default)]
pub struct Registry(Mutex<HashMap<u32, String>>);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub action: String,
    pub accelerator: String,
    pub error: String,
}

pub fn plugin() -> tauri::plugin::TauriPlugin<Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            let action = app
                .try_state::<Registry>()
                .and_then(|r| r.0.lock().ok().and_then(|m| m.get(&shortcut.id()).cloned()));
            if let Some(action) = action {
                dispatch(app, &action);
            }
        })
        .build()
}

/// Run an action coming from a shortcut or the tray menu.
pub fn dispatch(app: &AppHandle, action: &str) {
    if action == "toggleVisibility" {
        let visible = commands::prompter_visible(app);
        let _ = commands::set_prompter_visible(app, !visible);
    } else {
        let _ = app.emit(EVT_CONTROL, json!({ "action": action }));
    }
}

/// Replace all shortcuts. Returns the ones that could not be registered.
#[tauri::command]
pub fn set_shortcuts(
    app: AppHandle,
    registry: tauri::State<'_, Registry>,
    shortcuts: HashMap<String, String>,
) -> Vec<Failure> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let mut map = registry.0.lock().expect("shortcut registry poisoned");
    map.clear();

    let mut failures = Vec::new();
    let mut entries: Vec<_> = shortcuts.into_iter().filter(|(_, acc)| !acc.trim().is_empty()).collect();
    entries.sort();
    for (action, accelerator) in entries {
        let fail = |error: String| Failure { action: action.clone(), accelerator: accelerator.clone(), error };
        let shortcut = match Shortcut::from_str(&accelerator) {
            Ok(s) => s,
            Err(e) => {
                failures.push(fail(format!("not a valid shortcut ({e})")));
                continue;
            }
        };
        if let Some(other) = map.get(&shortcut.id()) {
            failures.push(fail(format!("already used for {other}")));
            continue;
        }
        match gs.register(shortcut) {
            Ok(()) => {
                map.insert(shortcut.id(), action);
            }
            Err(e) => failures.push(fail(format!("could not register — another app may be using it ({e})"))),
        }
    }
    failures
}
