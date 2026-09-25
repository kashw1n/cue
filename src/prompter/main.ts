import { installDevLog } from "../shared/devlog";
installDevLog();
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  EVT,
  type ControlPayload,
  type MicLevelPayload,
  type MicStatusPayload,
  type ScriptPayload,
  type StatePayload,
} from "../shared/events";
import { DEFAULT_SETTINGS, FONT_STACKS, mergeSettings, type FloatingFrame, type Settings } from "../shared/settings";
import { Engine } from "./engine";
import { renderScript, type Rendered } from "./render";

const PAD_X = 24;

interface PlaceResult {
  placement: "notch" | "top-center" | "floating";
  topInset: number;
  notchWidth: number;
  displayId: string;
}

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const els = {
  stage: $("stage"),
  viewport: $("viewport"),
  text: $("text"),
  guide: $("guide"),
  countdown: $("countdown"),
  status: $("status"),
  grip: $("grip"),
};

let settings: Settings = mergeSettings(DEFAULT_SETTINGS);
let rendered: Rendered = renderScript(els.text, "");
let scriptId: string | null = null;

const state = {
  playing: false,
  countingDown: false,
  atEnd: false,
  hovering: false,
  speaking: false,
  visible: false,
  mic: "off" as MicStatusPayload["state"],
};

/** The prompter needs the mic while it is on screen in voice mode. */
let micWanted: boolean | null = null;
function updateMicWanted() {
  const wanted = state.visible && settings.mode === "voice";
  if (wanted === micWanted) return;
  micWanted = wanted;
  invoke("set_mic_wanted", { wanted }).catch(() => {});
}
let placeResult: PlaceResult | null = null;
let countdownTimer = 0;

// ---------- geometry ----------

const lineHeightPx = () => settings.appearance.fontSize * settings.appearance.lineHeight;
/** Distance from the top of the viewport to the reading line. */
const guideOffset = () => Math.round(lineHeightPx() * 0.5) + 6;
const speedPx = () => (settings.speed / 60) * lineHeightPx();

const engine = new Engine({
  desiredVelocity() {
    if (!state.playing || state.hovering || state.countingDown) return 0;
    switch (settings.mode) {
      case "constant":
        return speedPx();
      case "voice":
        return state.speaking ? speedPx() : 0;
      case "manual":
        return 0;
    }
  },
  maxPos() {
    return Math.max(0, rendered.end.offsetTop - lineHeightPx());
  },
  render(pos) {
    els.text.style.transform = `translate3d(0, ${(guideOffset() - pos).toFixed(2)}px, 0)`;
    // Report the reading position periodically while moving, so it is remembered.
    const now = performance.now();
    if (now - lastStateEmit > 1500) emitState();
  },
  onEnd() {
    state.playing = false;
    state.atEnd = true;
    updateStatus();
    emitState();
  },
});

/** Index of the sentence at (or just above) the reading line. */
function sentenceAt(pos: number): number {
  const s = rendered.sentences;
  let lo = 0;
  let hi = s.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (s[mid].offsetTop <= pos + 1) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

function sentenceTop(i: number): number {
  const s = rendered.sentences[Math.min(Math.max(0, i), rendered.sentences.length - 1)];
  return s ? s.offsetTop : 0;
}

/** Run `fn` (which changes layout) while keeping the same sentence at the reading line. */
function keepingPosition(fn: () => void) {
  const idx = sentenceAt(engine.target);
  const within = engine.target - sentenceTop(idx);
  fn();
  engine.set(sentenceTop(idx) + Math.min(within, lineHeightPx() * 0.99));
}

// ---------- appearance ----------

function hexToRgba(hex: string, alpha: number) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return `rgba(0,0,0,${alpha})`;
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16));
  return `rgba(${r},${g},${b},${alpha})`;
}

function applyAppearance() {
  const a = settings.appearance;
  const root = document.documentElement.style;
  root.setProperty("--font-size", `${a.fontSize}px`);
  root.setProperty("--font", FONT_STACKS[a.fontFamily] ?? FONT_STACKS.system);
  root.setProperty("--line-height", String(a.lineHeight));
  root.setProperty("--line-px", `${lineHeightPx()}px`);
  root.setProperty("--text-width", `${a.textWidth}px`);
  root.setProperty("--pad-x", `${PAD_X}px`);
  root.setProperty("--text-color", a.textColor);
  root.setProperty("--guide-color", hexToRgba(a.textColor, 0.1));
  root.setProperty("--bg", hexToRgba(a.bgColor, a.bgOpacity));
  root.setProperty("--guide-offset", `${guideOffset()}px`);
  root.setProperty("--top-inset", `${placeResult?.topInset ?? 0}px`);
  root.setProperty("--notch-width", `${placeResult?.notchWidth ?? 0}px`);
  root.setProperty("--align", a.align);
  document.body.classList.toggle("fade", a.fade);
  document.body.classList.toggle("no-guide", !a.guide);
  document.body.classList.toggle("align-center", a.align === "center");
}

// ---------- placement ----------

let placing: Promise<void> | null = null;

async function place() {
  const width = settings.appearance.textWidth + PAD_X * 2;
  const req = {
    placement: settings.placement,
    displayId: settings.displayId,
    width,
    height: settings.prompterHeight,
    floating: settings.floatingFrame,
  };
  try {
    placeResult = await invoke<PlaceResult>("place_prompter", { req });
  } catch (e) {
    console.error("place_prompter failed", e);
    return;
  }
  document.body.dataset.placement = placeResult.placement;
  els.grip.hidden = placeResult.placement !== "floating";
  keepingPosition(applyAppearance);
}

function schedulePlace() {
  // Coalesce bursts of slider input into one native placement call per frame.
  if (placing) return;
  placing = new Promise<void>((resolve) =>
    requestAnimationFrame(() => {
      place().finally(() => {
        placing = null;
        resolve();
      });
    }),
  );
}

// ---------- transport ----------

let lastStateEmit = 0;

function emitState() {
  lastStateEmit = performance.now();
  const payload: StatePayload = {
    scriptId,
    playing: state.playing,
    countingDown: state.countingDown,
    atEnd: state.atEnd,
    position: sentenceAt(engine.target),
    speed: settings.speed,
  };
  emit(EVT.state, payload);
}

function updateStatus() {
  let text = "";
  if (state.countingDown) text = "";
  else if (!state.playing) text = state.atEnd ? "End" : "Paused";
  else if (state.hovering) text = "Paused — hover";
  else if (settings.mode === "voice" && (state.mic === "denied" || state.mic === "restricted")) text = "Mic blocked — see Cue editor";
  else if (settings.mode === "voice" && state.mic === "error") text = "Mic error";
  else if (settings.mode === "voice" && !state.speaking) text = "Listening…";
  els.status.textContent = text;
  els.status.hidden = text === "";
  document.body.classList.toggle("playing", state.playing);
}

async function play() {
  if (state.playing || state.countingDown) return;
  if (!state.visible) await invoke("show_prompter");
  if (state.atEnd) {
    engine.glideTo(0);
    state.atEnd = false;
  }
  if (settings.countdown) {
    await runCountdown();
    if (!state.countingDown) return; // cancelled
    state.countingDown = false;
    els.countdown.hidden = true;
  }
  state.playing = true;
  engine.wake();
  updateStatus();
  emitState();
}

function runCountdown(): Promise<void> {
  state.countingDown = true;
  updateStatus();
  emitState();
  return new Promise((resolve) => {
    let n = 3;
    els.countdown.hidden = false;
    els.countdown.textContent = String(n);
    const step = () => {
      n -= 1;
      if (!state.countingDown || n === 0) {
        resolve();
        return;
      }
      els.countdown.textContent = String(n);
      countdownTimer = window.setTimeout(step, 1000);
    };
    countdownTimer = window.setTimeout(step, 1000);
  });
}

function pause() {
  if (state.countingDown) {
    clearTimeout(countdownTimer);
    state.countingDown = false;
    els.countdown.hidden = true;
  }
  state.playing = false;
  engine.wake();
  updateStatus();
  emitState();
}

function jump(dir: 1 | -1) {
  const line = lineHeightPx();
  const cur = engine.target;
  const idx = sentenceAt(cur);
  let dest: number;
  if (dir > 0) {
    const next = rendered.sentences.find((s) => s.offsetTop > cur + 2);
    dest = next && next.offsetTop - cur <= line * 2.05 ? next.offsetTop : cur + line;
  } else {
    const start = sentenceTop(idx);
    const prev = start < cur - 2 ? start : sentenceTop(idx - 1);
    dest = cur - prev <= line * 2.05 && prev < cur ? prev : cur - line;
  }
  state.atEnd = false;
  engine.glideTo(dest);
  window.setTimeout(emitState, 400);
}

function restart() {
  state.atEnd = false;
  engine.glideTo(0);
  updateStatus();
  window.setTimeout(emitState, 400);
}

function changeSpeed(delta: number) {
  if (settings.mode === "manual") {
    // No speed in manual mode: up/down step one line instead.
    state.atEnd = false;
    engine.nudge(delta > 0 ? -lineHeightPx() : lineHeightPx());
    window.setTimeout(emitState, 400);
    return;
  }
  settings.speed = Math.min(80, Math.max(3, settings.speed + delta));
  engine.wake();
  emitState();
}

async function handleControl({ action, amount }: ControlPayload) {
  if (import.meta.env.DEV) console.log("control", action, "at sentence", sentenceAt(engine.target));
  switch (action) {
    case "togglePlay":
      return state.playing || state.countingDown ? pause() : play();
    case "play":
      return play();
    case "pause":
    case "stop":
      return pause();
    case "speedUp":
      return changeSpeed(+2);
    case "speedDown":
      return changeSpeed(-2);
    case "jumpBack":
      return jump(-1);
    case "jumpForward":
      return jump(1);
    case "restart":
      return restart();
    case "toggleVisibility":
      return invoke("toggle_prompter");
    case "scrollBy":
      state.atEnd = false;
      engine.nudge((amount ?? 1) * lineHeightPx());
      window.setTimeout(emitState, 400);
      return;
  }
}

// ---------- input on the overlay ----------

els.stage.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * lineHeightPx() : e.deltaY;
    state.atEnd = false;
    engine.nudge(dy);
  },
  { passive: false },
);

els.stage.addEventListener("mousedown", (e) => {
  if (e.button !== 0 || placeResult?.placement !== "floating") return;
  if (e.target === els.grip) startResize(e);
  else getCurrentWindow().startDragging();
});

/**
 * Resize from the corner grip. tao does not support native resize-dragging on
 * macOS, so track the mouse here (WebKit keeps delivering mousemove outside the
 * window while the button is held) and set the frame natively.
 * Frames use Cocoa coordinates on macOS (y up), so the top edge is kept fixed.
 */
async function startResize(e: MouseEvent) {
  e.preventDefault();
  const start = await invoke<FloatingFrame>("prompter_frame");
  const sx = e.screenX;
  const sy = e.screenY;
  let pending: FloatingFrame | null = null;
  let raf = 0;
  const flush = () => {
    raf = 0;
    if (pending) invoke("set_prompter_frame", { frame: pending });
  };
  const move = (ev: MouseEvent) => {
    const width = Math.max(240, start.width + (ev.screenX - sx));
    const height = Math.max(80, start.height + (ev.screenY - sy));
    const yUp = navigator.platform.startsWith("Mac");
    pending = { x: start.x, y: yUp ? start.y + start.height - height : start.y, width, height };
    if (!raf) raf = requestAnimationFrame(flush);
  };
  const up = () => {
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
    flush();
    saveFloatingFrame();
  };
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", up);
}

let saveTimer = 0;
function saveFloatingFrame() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(async () => {
    if (placeResult?.placement !== "floating") return;
    const frame = await invoke<FloatingFrame>("prompter_frame");
    settings.floatingFrame = frame;
    emit(EVT.floatingFrame, frame);
  }, 400);
}

getCurrentWindow().onMoved(saveFloatingFrame);
getCurrentWindow().onResized(saveFloatingFrame);

// ---------- wiring ----------

const PLACEMENT_KEYS = new Set(["placement", "displayId", "prompterHeight", "floatingFrame"]);

function applySettings(next: Settings) {
  const prev = settings;
  settings = mergeSettings(next);
  const placementChanged =
    [...PLACEMENT_KEYS].some((k) => JSON.stringify(prev[k as keyof Settings]) !== JSON.stringify(settings[k as keyof Settings])) ||
    prev.appearance.textWidth !== settings.appearance.textWidth;
  keepingPosition(applyAppearance);
  if (placementChanged) schedulePlace();
  engine.wake();
  updateMicWanted();
  updateStatus();
}

async function init() {
  applyAppearance();
  await listen<Settings>(EVT.settings, (e) => applySettings(e.payload));
  await listen<ScriptPayload>(EVT.script, (e) => {
    const { id, body, position } = e.payload;
    if (id === scriptId) {
      keepingPosition(() => (rendered = renderScript(els.text, body)));
    } else {
      scriptId = id;
      rendered = renderScript(els.text, body);
      state.atEnd = false;
      engine.set(sentenceTop(position));
    }
    emitState();
  });
  await listen<ControlPayload>(EVT.control, (e) => handleControl(e.payload));
  await listen<boolean>(EVT.prompterVisible, (e) => {
    state.visible = e.payload;
    updateMicWanted();
    if (!state.visible) pause();
  });
  await listen<boolean>(EVT.hover, (e) => {
    if (import.meta.env.DEV) console.log("hover", e.payload);
    state.hovering = e.payload;
    engine.wake();
    updateStatus();
  });
  await listen<MicStatusPayload>(EVT.micStatus, (e) => {
    state.mic = e.payload.state;
    if (state.mic !== "running") state.speaking = false;
    engine.wake();
    updateStatus();
  });
  await listen(EVT.screensChanged, () => schedulePlace());
  await listen<MicLevelPayload>(EVT.micLevel, (e) => {
    if (state.speaking !== e.payload.speaking) {
      state.speaking = e.payload.speaking;
      engine.wake();
      updateStatus();
    }
  });
  state.visible = await invoke<boolean>("is_prompter_visible");
  state.mic = (await invoke<MicStatusPayload | null>("mic_status"))?.state ?? "off";
  updateMicWanted();
  await place();
  updateStatus();
  await emit(EVT.prompterReady);
  console.log("prompter ready", JSON.stringify(placeResult));
}

init();
