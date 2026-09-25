//! Tauri commands exposed to the frontend, plus the cross-platform placement
//! fallback used when native (macOS) placement is unavailable.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, WebviewWindow};

pub const PROMPTER: &str = "prompter";
pub const EVT_PROMPTER_VISIBLE: &str = "cue:prompter-visible";

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceRequest {
    /// "notch" | "top-center" | "floating"
    pub placement: String,
    pub display_id: Option<String>,
    pub width: f64,
    pub height: f64,
    /// Saved floating frame in logical (point) desktop coordinates.
    pub floating: Option<Frame>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceResult {
    /// The placement actually used (notch falls back to top-center without a notch).
    pub placement: String,
    /// Height of the notch / menu-bar strip the window overlaps, in points (0 if none).
    pub top_inset: f64,
    pub notch_width: f64,
    pub display_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    pub id: String,
    pub name: String,
    pub is_builtin: bool,
    pub has_notch: bool,
    pub width: f64,
    pub height: f64,
}

fn prompter(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window(PROMPTER).ok_or_else(|| "prompter window missing".into())
}

pub fn set_prompter_visible(app: &AppHandle, visible: bool) -> Result<(), String> {
    let w = prompter(app)?;
    if visible {
        #[cfg(target_os = "macos")]
        crate::window_mac::show_without_focus(&w).map_err(|e| e.to_string())?;
        #[cfg(not(target_os = "macos"))]
        w.show().map_err(|e| e.to_string())?;
    } else {
        w.hide().map_err(|e| e.to_string())?;
    }
    let _ = app.emit(EVT_PROMPTER_VISIBLE, visible);
    Ok(())
}

pub fn prompter_visible(app: &AppHandle) -> bool {
    prompter(app).and_then(|w| w.is_visible().map_err(|e| e.to_string())).unwrap_or(false)
}

#[tauri::command]
pub fn show_prompter(app: AppHandle) -> Result<(), String> {
    set_prompter_visible(&app, true)
}

#[tauri::command]
pub fn hide_prompter(app: AppHandle) -> Result<(), String> {
    set_prompter_visible(&app, false)
}

#[tauri::command]
pub fn toggle_prompter(app: AppHandle) -> Result<bool, String> {
    let visible = !prompter_visible(&app);
    set_prompter_visible(&app, visible)?;
    Ok(visible)
}

#[tauri::command]
pub fn is_prompter_visible(app: AppHandle) -> bool {
    prompter_visible(&app)
}

#[tauri::command]
pub fn list_displays(app: AppHandle) -> Result<Vec<DisplayInfo>, String> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(crate::window_mac::list_displays());
        })
        .map_err(|e| e.to_string())?;
        rx.recv().map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    generic_list_displays(&app)
}

#[tauri::command]
pub fn place_prompter(app: AppHandle, req: PlaceRequest) -> Result<PlaceResult, String> {
    let w = prompter(&app)?;
    w.set_resizable(req.placement == "floating").map_err(|e| e.to_string())?;

    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        let win = w.clone();
        app.run_on_main_thread(move || {
            let _ = tx.send(crate::window_mac::place(&win, &req));
        })
        .map_err(|e| e.to_string())?;
        rx.recv().map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    generic_place(&w, &req)
}

/// Current prompter frame, in the same coordinate space `place_prompter` accepts
/// for floating mode (Cocoa points on macOS, logical desktop points elsewhere).
#[tauri::command]
pub fn prompter_frame(app: AppHandle) -> Result<Frame, String> {
    let w = prompter(&app)?;
    #[cfg(target_os = "macos")]
    return crate::window_mac::frame(&w);
    #[allow(unreachable_code)]
    let scale = w.scale_factor().map_err(|e| e.to_string())?;
    let pos = w.outer_position().map_err(|e| e.to_string())?.to_logical::<f64>(scale);
    let size = w.outer_size().map_err(|e| e.to_string())?.to_logical::<f64>(scale);
    Ok(Frame { x: pos.x, y: pos.y, width: size.width, height: size.height })
}

/// Set the prompter frame (floating mode resize), in the `prompter_frame` space.
#[tauri::command]
pub fn set_prompter_frame(app: AppHandle, frame: Frame) -> Result<(), String> {
    let w = prompter(&app)?;
    let f = Frame { width: frame.width.max(240.0), height: frame.height.max(80.0), ..frame };
    #[cfg(target_os = "macos")]
    return crate::window_mac::set_frame(&w, f);
    #[allow(unreachable_code)]
    {
        w.set_size(LogicalSize::new(f.width, f.height)).map_err(|e| e.to_string())?;
        w.set_position(LogicalPosition::new(f.x, f.y)).map_err(|e| e.to_string())
    }
}

// ---------- cross-platform fallback ----------

#[allow(dead_code)]
pub fn generic_list_displays(app: &AppHandle) -> Result<Vec<DisplayInfo>, String> {
    let w = prompter(app)?;
    let monitors = w.available_monitors().map_err(|e| e.to_string())?;
    Ok(monitors
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let size = m.size().to_logical::<f64>(m.scale_factor());
            let name = m.name().cloned().unwrap_or_else(|| format!("Display {}", i + 1));
            DisplayInfo { id: name.clone(), name, is_builtin: i == 0, has_notch: false, width: size.width, height: size.height }
        })
        .collect())
}

#[allow(dead_code)]
pub fn generic_place(w: &WebviewWindow, req: &PlaceRequest) -> Result<PlaceResult, String> {
    let monitors = w.available_monitors().map_err(|e| e.to_string())?;
    let monitor = req
        .display_id
        .as_ref()
        .and_then(|id| monitors.iter().find(|m| m.name() == Some(id)).cloned())
        .or_else(|| w.primary_monitor().ok().flatten())
        .or_else(|| monitors.first().cloned())
        .ok_or("no display found")?;
    let display_id = monitor.name().cloned().unwrap_or_default();

    if req.placement == "floating" {
        let f = req.floating.unwrap_or_else(|| {
            let scale = monitor.scale_factor();
            let wa = monitor.work_area();
            let x = wa.position.x as f64 / scale + (wa.size.width as f64 / scale - req.width) / 2.0;
            let y = wa.position.y as f64 / scale + 80.0;
            Frame { x, y, width: req.width, height: req.height }
        });
        w.set_size(LogicalSize::new(f.width, f.height)).map_err(|e| e.to_string())?;
        w.set_position(LogicalPosition::new(f.x, f.y)).map_err(|e| e.to_string())?;
        return Ok(PlaceResult { placement: "floating".into(), top_inset: 0.0, notch_width: 0.0, display_id });
    }

    let scale = monitor.scale_factor();
    let wa = monitor.work_area();
    w.set_size(LogicalSize::new(req.width, req.height)).map_err(|e| e.to_string())?;
    let x = wa.position.x as f64 + (wa.size.width as f64 - req.width * scale) / 2.0;
    let y = wa.position.y as f64;
    w.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32)).map_err(|e| e.to_string())?;
    Ok(PlaceResult { placement: "top-center".into(), top_inset: 0.0, notch_width: 0.0, display_id })
}

/// Dev aid: frontend console errors are forwarded here so they show in the terminal.
#[tauri::command]
pub fn frontend_log(window: tauri::Window, level: String, message: String) {
    eprintln!("[{}:{}] {}", window.label(), level, message);
}

// ---------- microphone ----------

/// A window declares whether it currently needs the microphone. The stream runs
/// while at least one window wants it.
#[tauri::command]
pub fn set_mic_wanted(window: tauri::Window, audio: tauri::State<'_, crate::audio::Audio>, wanted: bool) {
    audio.set_wanted(window.label().to_string(), wanted);
}

#[tauri::command]
pub fn set_vad_config(audio: tauri::State<'_, crate::audio::Audio>, config: crate::audio::VadConfig) {
    audio.set_config(config);
}

#[tauri::command]
pub fn mic_status(audio: tauri::State<'_, crate::audio::Audio>) -> Option<crate::audio::StatusPayload> {
    audio.status()
}

/// Open the OS microphone privacy settings.
#[tauri::command]
pub fn open_mic_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")
        .spawn();
    #[cfg(target_os = "windows")]
    let r = std::process::Command::new("cmd").args(["/C", "start", "ms-settings:privacy-microphone"]).spawn();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let r: std::io::Result<()> = Ok(());
    r.map(|_| ()).map_err(|e| e.to_string())
}

// ---------- hover detection ----------

pub const EVT_HOVER: &str = "cue:hover";

/// Emit `cue:hover` (bool) when the cursor enters or leaves the prompter.
///
/// Polled natively rather than relying on DOM mouseenter: the prompter is a
/// non-activating panel that never becomes key, and WebKit's hover tracking is
/// not guaranteed to fire in that state. Only polls while the prompter is visible.
pub fn watch_hover(app: AppHandle) {
    std::thread::Builder::new()
        .name("cue-hover".into())
        .spawn(move || {
            let mut inside = false;
            loop {
                let visible = prompter_visible(&app);
                std::thread::sleep(std::time::Duration::from_millis(if visible { 100 } else { 400 }));
                let now_inside = visible && cursor_inside(&app).unwrap_or(false);
                if now_inside != inside {
                    inside = now_inside;
                    let _ = app.emit(EVT_HOVER, inside);
                }
            }
        })
        .expect("spawn hover thread");
}

fn cursor_inside(app: &AppHandle) -> tauri::Result<bool> {
    let Ok(w) = prompter(app) else { return Ok(false) };
    let c = app.cursor_position()?;
    let p = w.outer_position()?;
    let s = w.outer_size()?;
    Ok(c.x >= p.x as f64 && c.x < p.x as f64 + s.width as f64 && c.y >= p.y as f64 && c.y < p.y as f64 + s.height as f64)
}
