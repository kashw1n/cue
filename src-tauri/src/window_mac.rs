//! macOS-specific window handling for the prompter overlay: display discovery,
//! notch detection and native frame placement (in Cocoa screen coordinates,
//! origin bottom-left of the primary display).

use std::ptr::NonNull;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{define_class, ClassType, MainThreadMarker};
use objc2_app_kit::{
    NSApplicationDidChangeScreenParametersNotification, NSPanel, NSResponder, NSScreen, NSWindow,
    NSWindowCollectionBehavior, NSWindowLevel, NSWindowStyleMask,
};
use objc2_foundation::{ns_string, NSNotification, NSNotificationCenter, NSNumber, NSObject, NSPoint, NSRect, NSSize};
use tauri::{AppHandle, Emitter, WebviewWindow};

use crate::commands::{DisplayInfo, Frame, PlaceRequest, PlaceResult};

/// `NSStatusWindowLevel` (25) + 1: above the menu bar and its status items,
/// but below pop-up menus (101), so menus still open over the prompter.
const OVERLAY_LEVEL: NSWindowLevel = 26;

pub const EVT_SCREENS_CHANGED: &str = "cue:screens-changed";

define_class!(
    /// Non-activating panel used for the prompter. Clicking, dragging or
    /// scrolling it never activates Cue, so the recording app keeps focus, and panels
    /// of this kind may appear over other apps' full-screen Spaces.
    // SAFETY: NSPanel has no subclassing requirements and adds no instance
    // variables over NSWindow (both 520 bytes, checked with
    // class_getInstanceSize), so re-classing tao's NSWindow instance is sound.
    #[unsafe(super(NSPanel, NSWindow, NSResponder, NSObject))]
    #[thread_kind = objc2::MainThreadOnly]
    #[name = "CuePrompterPanel"]
    struct PrompterPanel;

    impl PrompterPanel {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool {
            false
        }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main_window(&self) -> bool {
            false
        }
    }
);

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGDisplayIsBuiltin(display: u32) -> u32;
}

fn mtm() -> MainThreadMarker {
    MainThreadMarker::new().expect("window_mac must run on the main thread")
}

fn ns_window(w: &WebviewWindow) -> tauri::Result<&NSWindow> {
    let ptr = w.ns_window()? as *const NSWindow;
    // SAFETY: tao hands out a valid NSWindow pointer that lives as long as the window.
    Ok(unsafe { &*ptr })
}

fn screen_number(screen: &NSScreen) -> u32 {
    let desc = screen.deviceDescription();
    desc.objectForKey(ns_string!("NSScreenNumber"))
        .and_then(|o| o.downcast::<NSNumber>().ok())
        .map(|n| n.unsignedIntValue())
        .unwrap_or(0)
}

fn notch_height(screen: &NSScreen) -> f64 {
    screen.safeAreaInsets().top
}

/// Width of the notch, from the gap between the two auxiliary top areas.
fn notch_width(screen: &NSScreen) -> f64 {
    let left = screen.auxiliaryTopLeftArea();
    let right = screen.auxiliaryTopRightArea();
    let gap = right.origin.x - (left.origin.x + left.size.width);
    if gap > 0.0 { gap } else { 0.0 }
}

/// Horizontal centre of the notch (camera), falling back to the screen centre.
fn notch_center_x(screen: &NSScreen) -> f64 {
    let frame = screen.frame();
    let left = screen.auxiliaryTopLeftArea();
    let right = screen.auxiliaryTopRightArea();
    if notch_height(screen) > 0.0 && right.size.width > 0.0 && left.size.width > 0.0 {
        (left.origin.x + left.size.width + right.origin.x) / 2.0
    } else {
        frame.origin.x + frame.size.width / 2.0
    }
}

fn screens() -> Vec<Retained<NSScreen>> {
    NSScreen::screens(mtm()).to_vec()
}

fn pick_screen(display_id: Option<&str>) -> Option<Retained<NSScreen>> {
    let all = screens();
    if let Some(id) = display_id.and_then(|s| s.parse::<u32>().ok()) {
        if let Some(s) = all.iter().find(|s| screen_number(s) == id) {
            return Some(s.clone());
        }
    }
    // Default: the built-in display (where the camera is), else the main display.
    all.iter()
        .find(|s| unsafe { CGDisplayIsBuiltin(screen_number(s)) } != 0)
        .cloned()
        .or_else(|| all.first().cloned())
}

pub fn list_displays() -> Vec<DisplayInfo> {
    screens()
        .iter()
        .map(|s| {
            let id = screen_number(s);
            let f = s.frame();
            DisplayInfo {
                id: id.to_string(),
                name: s.localizedName().to_string(),
                is_builtin: unsafe { CGDisplayIsBuiltin(id) } != 0,
                has_notch: notch_height(s) > 0.0,
                width: f.size.width,
                height: f.size.height,
            }
        })
        .collect()
}

fn rect(x: f64, y: f64, w: f64, h: f64) -> NSRect {
    NSRect::new(NSPoint::new(x.round(), y.round()), NSSize::new(w.round(), h.round()))
}

fn intersects_any_screen(r: NSRect) -> bool {
    screens().iter().any(|s| {
        let v = s.visibleFrame();
        r.origin.x < v.origin.x + v.size.width
            && r.origin.x + r.size.width > v.origin.x
            && r.origin.y < v.origin.y + v.size.height
            && r.origin.y + r.size.height > v.origin.y
    })
}

pub fn place(w: &WebviewWindow, req: &PlaceRequest) -> Result<PlaceResult, String> {
    let window = ns_window(w).map_err(|e| e.to_string())?;
    let screen = pick_screen(req.display_id.as_deref()).ok_or("no display found")?;
    let display_id = screen_number(&screen).to_string();
    let frame = screen.frame();
    let visible = screen.visibleFrame();

    if req.placement == "floating" {
        let r = req
            .floating
            .map(|f| rect(f.x, f.y, f.width, f.height))
            .filter(|r| intersects_any_screen(*r))
            .unwrap_or_else(|| {
                let top = visible.origin.y + visible.size.height - 80.0;
                rect(
                    visible.origin.x + (visible.size.width - req.width) / 2.0,
                    top - req.height,
                    req.width,
                    req.height,
                )
            });
        window.setFrame_display(r, true);
        return Ok(PlaceResult { placement: "floating".into(), top_inset: 0.0, notch_width: 0.0, display_id });
    }

    let cx = notch_center_x(&screen);
    let notch_h = notch_height(&screen);
    let notch_w = notch_width(&screen);

    if req.placement == "notch" && notch_h > 0.0 {
        // Hug the notch: start at the very top of the display, overlapping the
        // menu bar. The strip beside the notch is part of the window, and the
        // text area begins right below the camera.
        let width = req.width.max(notch_w + 80.0);
        let height = req.height + notch_h;
        let top = frame.origin.y + frame.size.height;
        let x = (cx - width / 2.0).clamp(frame.origin.x, frame.origin.x + frame.size.width - width);
        window.setFrame_display(rect(x, top - height, width, height), true);
        return Ok(PlaceResult { placement: "notch".into(), top_inset: notch_h, notch_width: notch_w, display_id });
    }

    // Top-center (or notch mode without a notch): directly below the menu bar,
    // centred under the camera.
    let top = visible.origin.y + visible.size.height;
    let x = (cx - req.width / 2.0).clamp(frame.origin.x, frame.origin.x + frame.size.width - req.width);
    window.setFrame_display(rect(x, top - req.height, req.width, req.height), true);
    Ok(PlaceResult { placement: "top-center".into(), top_inset: 0.0, notch_width: notch_w, display_id })
}

pub fn set_frame(w: &WebviewWindow, f: Frame) -> Result<(), String> {
    ns_window(w).map_err(|e| e.to_string())?.setFrame_display(rect(f.x, f.y, f.width, f.height), true);
    Ok(())
}

/// Current frame in Cocoa coordinates (used to persist the floating layout).
pub fn frame(w: &WebviewWindow) -> Result<Frame, String> {
    let r = ns_window(w).map_err(|e| e.to_string())?.frame();
    Ok(Frame { x: r.origin.x, y: r.origin.y, width: r.size.width, height: r.size.height })
}

/// Turn the prompter into a non-activating overlay panel. Must run once, on the
/// main thread, right after the window is created.
///
/// Note: after this, never call tauri's `set_focusable` on the prompter; tao
/// implements it through an ivar of its own window class, which the panel
/// class does not have.
pub fn configure_overlay(w: &WebviewWindow) -> tauri::Result<()> {
    let window = ns_window(w)?;
    unsafe {
        let obj: &AnyObject = window.as_ref();
        let old = AnyObject::set_class(obj, PrompterPanel::class());
        assert!(
            old.name().to_str().unwrap_or("").contains("Window") || old == PrompterPanel::class(),
            "unexpected prompter window class {:?}",
            old.name()
        );
    }
    // SAFETY: the object is now a PrompterPanel (an NSPanel).
    let panel: &NSPanel = unsafe { &*(window as *const NSWindow as *const NSPanel) };
    panel.setStyleMask(panel.styleMask() | NSWindowStyleMask::NonactivatingPanel);
    panel.setFloatingPanel(true);
    panel.setBecomesKeyOnlyIfNeeded(true);
    panel.setWorksWhenModal(true);
    // NSPanel defaults to hiding when the app deactivates, which is exactly
    // when the recording app is in front.
    panel.setHidesOnDeactivate(false);
    panel.setLevel(OVERLAY_LEVEL);
    panel.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    panel.setHasShadow(false);
    Ok(())
}

/// Emit `cue:screens-changed` whenever displays are added, removed or rearranged
/// (or the menu bar / notch geometry changes), so the prompter can re-place itself.
pub fn observe_screen_changes(app: AppHandle) {
    let block = RcBlock::new(move |_n: NonNull<NSNotification>| {
        let _ = app.emit(EVT_SCREENS_CHANGED, ());
    });
    let center = NSNotificationCenter::defaultCenter();
    let observer = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(NSApplicationDidChangeScreenParametersNotification),
            None,
            None,
            &block,
        )
    };
    // Lives for the whole app lifetime.
    std::mem::forget(observer);
}

/// Bring the overlay on screen without activating Cue or taking key focus.
pub fn show_without_focus(w: &WebviewWindow) -> tauri::Result<()> {
    let win = w.clone();
    w.run_on_main_thread(move || {
        if let Ok(window) = ns_window(&win) {
            window.orderFrontRegardless();
        }
    })
}
