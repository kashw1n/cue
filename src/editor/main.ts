import { installDevLog } from "../shared/devlog";
installDevLog();
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import {
  EVT,
  type ControlAction,
  type MicLevelPayload,
  type MicStatusPayload,
  type ScriptPayload,
  type StatePayload,
} from "../shared/events";
import {
  DEFAULT_SETTINGS,
  SAMPLE_SCRIPT,
  mergeSettings,
  newScript,
  type FloatingFrame,
  type Script,
  type ScrollMode,
  type Settings,
} from "../shared/settings";
import { ask, open as openDialog } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { bindForm, fillForm } from "./form";
import { openStore, saveNow, scheduleSave, setSnapshot } from "./persist";
import { ShortcutEditor } from "./shortcuts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const settings: Settings = mergeSettings(DEFAULT_SETTINGS);
let scripts: Script[] = [];
let currentId = "";

const els = {
  list: $<HTMLUListElement>("script-list"),
  title: $<HTMLInputElement>("script-title"),
  body: $<HTMLTextAreaElement>("script-body"),
  stats: $("stats"),
  speed: $<HTMLInputElement>("speed"),
  speedOut: $<HTMLOutputElement>("speed-out"),
  modeGroup: $("mode-group"),
  meter: $("meter"),
  play: $<HTMLButtonElement>("btn-play"),
  togglePrompter: $<HTMLButtonElement>("btn-toggle-prompter"),
  display: $<HTMLSelectElement>("display"),
  meterFill: $("meter-fill"),
  meterThreshold: $("meter-threshold"),
  meterDot: $("meter-dot"),
  micStatus: $("mic-status"),
  banner: $("banner"),
};

interface DisplayInfo {
  id: string;
  name: string;
  isBuiltin: boolean;
  hasNotch: boolean;
  width: number;
  height: number;
}

function current(): Script {
  return scripts.find((s) => s.id === currentId) ?? scripts[0];
}

// ---------- scripts ----------

function renderList() {
  els.list.replaceChildren(
    ...[...scripts]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => {
        const li = document.createElement("li");
        li.textContent = s.title || "Untitled script";
        const sub = document.createElement("span");
        sub.className = "sub";
        sub.textContent = `${wordCount(s.body)} words`;
        li.append(sub);
        li.classList.toggle("selected", s.id === currentId);
        li.addEventListener("click", () => selectScript(s.id));
        return li;
      }),
  );
}

function wordCount(text: string) {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

function renderStats() {
  const words = wordCount(els.body.value);
  const minutes = words / 150;
  const mm = Math.floor(minutes);
  const ss = Math.round((minutes - mm) * 60);
  els.stats.textContent = `${words} words · ~${mm}:${String(ss).padStart(2, "0")} at 150 wpm`;
}

function selectScript(id: string) {
  currentId = id;
  const s = current();
  els.title.value = s.title;
  els.body.value = s.body;
  renderStats();
  renderList();
  sendScript();
  scheduleSave();
}

els.title.addEventListener("input", () => {
  const s = current();
  s.title = els.title.value;
  s.updatedAt = Date.now();
  renderList();
  scheduleSave();
});

els.body.addEventListener("input", () => {
  const s = current();
  s.body = els.body.value;
  s.updatedAt = Date.now();
  renderStats();
  renderList();
  scheduleSendScript();
  scheduleSave();
});

$("btn-new").addEventListener("click", () => {
  const s = newScript();
  scripts.push(s);
  selectScript(s.id);
  els.title.focus();
});

$("btn-delete").addEventListener("click", async () => {
  const s = current();
  const ok = await ask(`Delete “${s.title || "Untitled script"}”? This cannot be undone.`, {
    title: "Delete script",
    kind: "warning",
    okLabel: "Delete",
    cancelLabel: "Cancel",
  });
  if (!ok) return;
  if (scripts.length === 1) {
    scripts = [newScript()];
  } else {
    scripts = scripts.filter((s) => s.id !== currentId);
  }
  selectScript(scripts[0].id);
});

async function importScripts() {
  const picked = await openDialog({
    multiple: true,
    directory: false,
    title: "Import scripts",
    filters: [{ name: "Text or Markdown", extensions: ["txt", "md", "markdown", "text"] }],
  });
  const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
  let last: Script | null = null;
  const failed: string[] = [];
  for (const path of paths) {
    const name = path.split(/[\\/]/).pop() ?? path;
    try {
      const body = (await readTextFile(path)).replace(/^\uFEFF/, "");
      const s = newScript(name.replace(/\.(txt|md|markdown|text)$/i, ""), body);
      scripts.push(s);
      last = s;
    } catch (e) {
      failed.push(`${name}: ${e}`);
    }
  }
  if (last) selectScript(last.id);
  showBanner(failed.length ? `Could not import ${failed.join("; ")}` : null, "error");
}

$("btn-import").addEventListener("click", () => importScripts());

// ---------- transport & mode ----------

function renderMode() {
  for (const b of els.modeGroup.querySelectorAll<HTMLButtonElement>("button[data-mode]")) {
    b.setAttribute("aria-checked", String(b.dataset.mode === settings.mode));
  }
  els.meter.hidden = settings.mode !== "voice";
  updateMicWanted();
  renderMicStatus();
}

els.modeGroup.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-mode]");
  if (!b) return;
  settings.mode = b.dataset.mode as ScrollMode;
  renderMode();
  sendSettings();
});

function renderSpeed() {
  els.speed.value = String(settings.speed);
  els.speedOut.value = String(settings.speed);
}

els.speed.addEventListener("input", () => {
  settings.speed = Number(els.speed.value);
  renderSpeed();
  sendSettings();
});

// ---------- prompter link ----------

function sendSettings() {
  emit(EVT.settings, settings);
  scheduleSave();
}

function sendScript() {
  const s = current();
  const payload: ScriptPayload = { id: s.id, body: s.body, position: s.position };
  emit(EVT.script, payload);
}

let scriptTimer = 0;
function scheduleSendScript() {
  clearTimeout(scriptTimer);
  scriptTimer = window.setTimeout(sendScript, 150);
}

function control(action: ControlAction, amount?: number) {
  emit(EVT.control, { action, amount });
}

// Keyboard control of the prompter while the editor is focused (outside text fields).
document.addEventListener("keydown", (e) => {
  const t = e.target as HTMLElement;
  if (t.closest("input, textarea, select") || e.metaKey || e.ctrlKey || e.altKey) return;
  const map: Record<string, () => void> = {
    Space: () => control("togglePlay"),
    ArrowDown: () => control("scrollBy", 1),
    ArrowUp: () => control("scrollBy", -1),
    PageDown: () => control("scrollBy", 4),
    PageUp: () => control("scrollBy", -4),
    ArrowRight: () => control("jumpForward"),
    ArrowLeft: () => control("jumpBack"),
    Home: () => control("restart"),
  };
  const fn = map[e.code];
  if (fn) {
    e.preventDefault();
    fn();
  }
});

els.play.addEventListener("click", () => control("togglePlay"));
$("btn-restart").addEventListener("click", () => control("restart"));
els.togglePrompter.addEventListener("click", () => invoke("toggle_prompter"));

function renderPlay(playing: boolean, countingDown: boolean) {
  const active = playing || countingDown;
  els.play.classList.toggle("playing", active);
  els.play.querySelector(".icon")!.textContent = active ? "❚❚" : "▶";
  els.play.querySelector(".label")!.textContent = countingDown ? "Starting…" : playing ? "Pause" : "Start";
}

function renderPrompterVisible(visible: boolean) {
  els.togglePrompter.textContent = visible ? "Hide prompter" : "Show prompter";
}

async function loadDisplays() {
  const displays = await invoke<DisplayInfo[]>("list_displays");
  els.display.replaceChildren(
    new Option("Automatic (built-in)", ""),
    ...displays.map((d) => {
      const tags = [d.isBuiltin ? "built-in" : "", d.hasNotch ? "notch" : ""].filter(Boolean).join(", ");
      return new Option(`${d.name}${tags ? ` (${tags})` : ""}`, d.id);
    }),
  );
  els.display.value = settings.displayId ?? "";
}

els.display.addEventListener("input", () => {
  settings.displayId = els.display.value || null;
  sendSettings();
});

// ---------- microphone ----------

let micStatus: MicStatusPayload = { state: "off", message: null, device: null };

/** The editor needs the mic (for the level meter) while it is on screen in voice mode. */
function updateMicWanted() {
  const wanted = settings.mode === "voice" && document.visibilityState === "visible";
  invoke("set_mic_wanted", { wanted }).catch(() => {});
}

function sendVadConfig() {
  invoke("set_vad_config", { config: settings.voice }).catch(() => {});
}

/** Map −70…0 dBFS onto the meter width. */
const dbToPct = (db: number) => Math.min(100, Math.max(0, ((db + 70) / 70) * 100));

function renderLevel(p: MicLevelPayload) {
  els.meterFill.style.width = `${dbToPct(p.db)}%`;
  els.meterThreshold.style.left = `${dbToPct(p.thresholdDb)}%`;
  els.meterDot.classList.toggle("on", p.speaking);
}

function showBanner(text: string | null, kind: "warn" | "error" = "warn", action?: { label: string; run: () => void }) {
  els.banner.hidden = !text;
  els.banner.classList.toggle("error", kind === "error");
  els.banner.replaceChildren();
  if (!text) return;
  els.banner.append(document.createTextNode(text));
  if (action) {
    const b = document.createElement("button");
    b.className = "btn small";
    b.textContent = action.label;
    b.addEventListener("click", action.run);
    els.banner.append(" ", b);
  }
}

function renderMicStatus() {
  const s = micStatus;
  const labels: Record<MicStatusPayload["state"], string> = {
    off: settings.mode === "voice" ? "Microphone idle." : "Microphone off (not in voice mode).",
    starting: s.message ?? "Starting microphone…",
    running: `Listening on ${s.device ?? "the default microphone"}. Speak normally — the bar turns green while you talk; the line marks the threshold.`,
    denied: s.message ?? "Microphone access denied.",
    restricted: s.message ?? "Microphone access restricted.",
    error: s.message ?? "Microphone error.",
  };
  els.micStatus.textContent = labels[s.state];
  els.meter.title = s.state === "running" ? `Microphone level (${s.device ?? "default"})` : labels[s.state];
  if (settings.mode === "voice" && (s.state === "denied" || s.state === "restricted")) {
    showBanner(
      s.state === "denied"
        ? "Voice mode needs microphone access. Turn on Cue in System Settings → Privacy & Security → Microphone; Cue picks the change up within a few seconds. Constant and Manual modes work without it."
        : labels.restricted,
      "error",
      s.state === "denied" ? { label: "Open Settings", run: () => invoke("open_mic_settings") } : undefined,
    );
  } else if (settings.mode === "voice" && s.state === "error") {
    showBanner(labels.error, "warn");
  } else {
    showBanner(null);
  }
}

document.addEventListener("visibilitychange", () => {
  updateMicWanted();
  if (document.visibilityState === "hidden") saveNow();
});

// ---------- init ----------

async function init() {
  const saved = await openStore();
  Object.assign(settings, mergeSettings(saved.settings));
  scripts = saved.scripts?.length ? saved.scripts : [newScript("Welcome", SAMPLE_SCRIPT)];
  currentId = scripts.some((s) => s.id === saved.currentId) ? saved.currentId! : scripts[0].id;
  setSnapshot(() => ({ settings, scripts, currentId }));

  fillForm(settings);
  bindForm(settings, (id) => {
    sendSettings();
    if (id === "sensitivity" || id === "attackMs" || id === "releaseMs") sendVadConfig();
  });
  renderMode();
  renderSpeed();
  renderPlay(false, false);
  selectScript(currentId);

  await listen(EVT.prompterReady, () => {
    sendSettings();
    sendScript();
  });
  await listen<StatePayload>(EVT.state, (e) => {
    const st = e.payload;
    renderPlay(st.playing, st.countingDown);
    if (st.speed !== settings.speed) {
      settings.speed = st.speed;
      renderSpeed();
      scheduleSave();
    }
    const s = scripts.find((x) => x.id === st.scriptId);
    if (s && s.position !== st.position) {
      s.position = st.position;
      scheduleSave();
    }
  });
  await listen<boolean>(EVT.prompterVisible, (e) => renderPrompterVisible(e.payload));
  await listen<MicLevelPayload>(EVT.micLevel, (e) => renderLevel(e.payload));
  await listen<MicStatusPayload>(EVT.micStatus, (e) => {
    micStatus = e.payload;
    renderMicStatus();
  });
  const shortcutEditor = new ShortcutEditor(settings, $("shortcut-list"), $("shortcut-errors"), scheduleSave);
  $("btn-reset-shortcuts").addEventListener("click", () => shortcutEditor.reset());
  await shortcutEditor.apply();
  micStatus = (await invoke<MicStatusPayload | null>("mic_status")) ?? micStatus;
  sendVadConfig();
  updateMicWanted();
  renderMicStatus();
  await listen<FloatingFrame>(EVT.floatingFrame, (e) => {
    settings.floatingFrame = e.payload;
    scheduleSave();
  });
  if (import.meta.env.DEV) {
    await listen<ScrollMode>("cue:debug-mode", (e) => {
      settings.mode = e.payload;
      renderMode();
      sendSettings();
    });
  }
  // Quit (tray, ⌘Q): flush pending saves, then let Rust exit.
  await listen("cue:quit-requested", async () => {
    try {
      await saveNow();
    } finally {
      invoke("quit_now");
    }
  });
  renderPrompterVisible(await invoke<boolean>("is_prompter_visible"));
  await loadDisplays();
  // The prompter may have loaded first; push the current state either way.
  sendSettings();
  sendScript();
}

init();
