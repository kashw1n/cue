# Cue — a notch teleprompter for macOS

Cue shows your script in a small overlay that hangs from the MacBook notch, right
under the camera, so you can read while keeping natural eye contact on live video
calls and streams. The overlay stays on top of everything (including full-screen
apps), never takes focus from your call app, and is excluded from screen capture.

Built with Tauri v2 (Rust) and vanilla TypeScript. Fully offline: no network
requests, no analytics, no accounts.

**Website:** <https://kashw1n.github.io/cue/> · **Download:** [latest release](https://github.com/kashw1n/cue/releases/latest)

## Features

- **Placement:** *Notch* (hugs the notch; the default on notched MacBooks),
  *Top center* (just below the menu bar, under the camera; for displays without a
  notch), or *Floating* (drag anywhere, resize from the corner grip; position and
  size are remembered). Choose which display it appears on.
- **Scrolling modes**
  - **Voice** (default): scrolls only while you speak and eases to a stop about
    0.6–1 s after you pause. Uses the mic level (never recorded) with an adaptive
    noise floor, so a fan or room hum doesn't trigger it. Sensitivity, attack and
    release are adjustable.
  - **Constant:** classic auto-scroll at a set speed (lines per minute).
  - **Manual:** trackpad or mouse wheel over the prompter, the arrow and Page Up/Down
    keys in the editor window, or the Up/Down shortcuts, which step one line.
- **Hovering over the prompter pauses scrolling** in every mode.
- **Global shortcuts** (they work while your call app is focused; change them in
  *Settings → Shortcuts*). If a shortcut can't be registered, the settings panel
  says which one failed and why.

  | Action | Default |
  |---|---|
  | Play / pause | ⌘⇧Space |
  | Speed up / slow down (Manual mode: line up / down) | ⌃⌥↑ / ⌃⌥↓ |
  | Jump back / forward one sentence (or line) | ⌃⌥← / ⌃⌥→ |
  | Show / hide prompter | ⌃⌥H |
  | Restart from top | ⌃⌥R |

  The arrow, H and R defaults use ⌃⌥ rather than ⌘⇧. That's because ⌘⇧ with the
  arrow keys is the system-wide "select to start/end of line/document" shortcut,
  which a global hotkey would take over in every app. Zoom and Teams also use ⌘⇧H
  and ⌘⇧R.
- **Appearance** (previews live on the prompter): font size, font, line height,
  text width, text and background colors, background opacity, alignment, a
  reading-guide band near the top (closest to the camera), fade masks at the top
  and bottom edges, and an optional 3-2-1 countdown.
- **Scripts:** plain-text editor with `**bold**` emphasis; a blank line between
  paragraphs shows as a pause marker. Import `.txt` / `.md` files. Keep as many
  scripts as you like; each one remembers where you stopped reading.
- **Menu-bar icon:** Show Editor, Show/Hide Prompter, Start/Pause, Quit.
- Idles at about 0.1 % CPU. The mic is only open while it's needed: Voice mode, with
  the prompter or the editor on screen.

## Prerequisites

- macOS 12 or later. Developed and tested on macOS 26.5, Apple Silicon.
- Xcode Command Line Tools: `xcode-select --install`
- Rust (stable, 1.77+): <https://rustup.rs>
- Node.js 20+ and npm

## Run in development

```sh
npm install
npm run tauri dev
```

The first run compiles the Rust side, which takes about a minute. In dev mode,
macOS attributes microphone permission to your **terminal app** (Terminal, iTerm,
Ghostty, …), not to Cue, so the permission prompt names your terminal.

Development aids, available in debug builds only:

| Env var | Effect |
|---|---|
| `CUE_DEBUG_AUTOPLAY=constant\|voice\|manual` | Shows the prompter and starts it a few seconds after launch |
| `CUE_DEBUG_DELAY=<seconds>` | Delay for the above (default 4) |
| `CUE_DEBUG_CAPTURABLE=1` | Turns off content protection so screenshots include the prompter |
| `CUE_DEBUG_FAKE_MIC=1` | Feeds synthetic speech/silence levels instead of opening the mic |

Rust unit tests (voice activity detection): `cd src-tauri && cargo test`.

## Build the release app

```sh
PATH="/usr/bin:$PATH" CI=true npm run tauri build
```

Output:

- `src-tauri/target/release/bundle/macos/Cue.app`
- `src-tauri/target/release/bundle/dmg/Cue_0.1.0_aarch64.dmg`

About that command line:

- `PATH="/usr/bin:$PATH"`: if Homebrew installed its own `xattr`
  (`/opt/homebrew/bin/xattr`), it shadows Apple's and the bundler fails with
  `failed to run xattr`. Putting `/usr/bin` first avoids that.
- `CI=true` skips the Finder AppleScript that decorates the DMG window, so the build
  doesn't ask for permission to control Finder.

The app is **ad-hoc signed** (`signingIdentity: "-"`) with the hardened runtime and
the `com.apple.security.device.audio-input` entitlement, which is what microphone
access requires. No Apple Developer account is needed.

Install it by opening the DMG and dragging **Cue** to **Applications**.

## Microphone permission

The first time you pick **Voice** mode, macOS asks: *"Cue would like to access the
microphone."* Click **Allow**.

If you clicked **Don't Allow**, or want to change it later:

1. Open **System Settings → Privacy & Security → Microphone**. The **Open Settings**
   button in Cue's warning banner goes straight there.
2. Turn on **Cue**. Cue checks again every few seconds, so there's no need to restart it.

While access is denied, the editor shows a red banner and the prompter shows
"Mic blocked". Constant and Manual modes keep working.

Because the app is ad-hoc signed, **every rebuild counts as a new app to macOS**,
and you may be asked for permission again. If a stale entry gets stuck, reset it
with `tccutil reset Microphone com.local.cue`.

## "Unidentified developer" / "can't be opened" warnings

A local build has no Apple Developer ID and isn't notarized. A build you made on
the same Mac isn't quarantined and opens normally. If you copy it to another Mac
or download it, Gatekeeper blocks the first launch. To allow it, do one of these:

- **Finder:** right-click (or Control-click) **Cue.app → Open**, then **Open** in the dialog.
- **System Settings → Privacy & Security:** scroll to *"Cue" was blocked…* and click
  **Open Anyway**.
- **Terminal:** `xattr -dr com.apple.quarantine /Applications/Cue.app`

To distribute Cue to other people without these warnings, sign it with a Developer ID
certificate and notarize it. See Tauri's
[macOS code signing guide](https://v2.tauri.app/distribute/sign/macos/).

## Hiding from screen sharing — tested, and its limits

The prompter window uses `NSWindowSharingNone` (Tauri `contentProtected: true`).
Results on macOS 26.5:

| Capture method | Result |
|---|---|
| ScreenCaptureKit, whole display (what Zoom, Teams, Meet in Chrome, OBS and QuickTime use on recent macOS) | **Hidden**: the capture shows what's behind the prompter |
| ScreenCaptureKit, capturing the prompter window itself | **Hidden**: blank image |
| `screencapture` (⌘⇧3 / ⌘⇧5 screenshots) | **Hidden** |
| Zoom / Google Meet / Teams "share entire screen" | Please verify (see acceptance tests) |
| QuickTime screen recording, OBS "macOS Screen Capture" | Please verify |

Caveats:

- Hiding the window is a request to the capturing app, not a guarantee. On some
  macOS 15.x releases, some ScreenCaptureKit clients were reported to ignore it,
  and capture tools can change behavior between versions. **Test with your own
  setup before relying on it.**
- **The safest option is to share a specific window** (your slides or browser tab)
  rather than the whole screen. The prompter is never part of another app's window.
- An external camera pointed at your screen will, of course, see it.

## Known limitations

- **Menu-bar overlap (Notch mode):** the prompter window starts at the top of the
  screen. Only a notch-wide black strip is drawn there, so menu-bar items on either
  side stay visible. Clicks in the menu-bar band directly around the prompter may
  land on the prompter, and hovering there pauses scrolling. Hide the prompter
  (⌃⌥H) or use *Top center* if you need those menu items during a call.
- The prompter never takes keyboard focus, which is how it avoids stealing focus
  from your call app. Control it with the global shortcuts, the editor window, or
  the trackpad.
- Voice detection responds to loudness, not to words. Other people talking loudly
  close to your mic will also scroll the prompter. Headphones help, and you can
  lower *Sensitivity*.
- If a global shortcut is already claimed system-wide by another app, macOS may
  accept the registration but deliver the keys to that app. Pick another
  combination in *Settings → Shortcuts*.
- Windows / Linux: the code keeps macOS-specific parts behind
  `#[cfg(target_os = "macos")]` with fallbacks (plain always-on-top window,
  top-center placement), but those builds are untested.

## Acceptance tests

1. **Placement.** Show the prompter (editor button, menu-bar icon, or ⌃⌥H). It hangs
   from the notch and the text starts right under the camera. It shouldn't block
   your view of the call; adjust *Height* and *Text width* to taste.
2. **Screen-share invisibility.** In Zoom, Meet and Teams, share **the entire
   screen** and check from another device that the prompter isn't visible. Repeat
   with QuickTime (*File → New Screen Recording*, full screen) and OBS (*macOS
   Screen Capture*, display mode). Note the result for each app.
3. **Full screen and Spaces.** Make the call app full screen, then switch Spaces
   (Ctrl+← / Ctrl+→). The prompter stays visible and in place.
4. **Voice mode.** Talk: it scrolls. Stop: it eases to a stop within about a second.
   Leave a fan or music playing quietly in the background: it stays still.
5. **Global shortcuts.** With the call app focused, try ⌘⇧Space, ⌃⌥↑/↓, ⌃⌥←/→, ⌃⌥H
   and ⌃⌥R. The call app keeps focus the whole time.
6. **Persistence.** Change settings, add or import scripts, read partway through one,
   then quit (⌘Q or the menu-bar icon) and reopen. Everything is restored, including
   the reading position.

## Project structure

```
src/                      frontend (Vite, vanilla TS, plain CSS)
  editor.html             editor window
  prompter.html           prompter overlay
  editor/                 main.ts (UI), form.ts (settings binding),
                          persist.ts (store plugin), shortcuts.ts (shortcut recorder)
  prompter/               main.ts (state, placement, transport),
                          engine.ts (eased scroll engine), render.ts (script → DOM)
  shared/                 settings.ts (types/defaults), events.ts (event contracts)
  styles/                 editor.css, prompter.css
src-tauri/
  src/lib.rs              app setup, window lifecycle, quit flow
  src/commands.rs         commands: prompter visibility/placement, mic, hover watcher
  src/window_mac.rs       AppKit: non-activating NSPanel, window level, Spaces,
                          notch detection & placement, display changes
  src/audio.rs            cpal capture → RMS (30/s) → VAD (+ unit tests), mic permission
  src/shortcuts.rs        global shortcut registry and dispatch
  src/tray.rs             menu-bar icon and menu
  Info.plist              NSMicrophoneUsageDescription
  entitlements.plist      audio-input entitlement (hardened runtime)
  tauri.conf.json         windows, strict CSP, bundle config
  capabilities/           frontend permissions
```

Data is stored in `~/Library/Application Support/com.local.cue/cue.json`.
Delete that file to reset Cue.
