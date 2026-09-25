import type { Settings } from "../shared/settings";

type Getter = (s: Settings) => string | number | boolean;
type Setter = (s: Settings, v: string) => void;

interface Binding {
  get: Getter;
  set: Setter;
  format?: (v: number) => string;
}

const num = (v: string) => Number(v);

/** Settings fields rendered as plain inputs in the side panel, keyed by element id. */
const BINDINGS: Record<string, Binding> = {
  placement: { get: (s) => s.placement, set: (s, v) => (s.placement = v as Settings["placement"]) },
  prompterHeight: { get: (s) => s.prompterHeight, set: (s, v) => (s.prompterHeight = num(v)), format: (v) => `${v} pt` },
  countdown: { get: (s) => s.countdown, set: (s, v) => (s.countdown = v === "true") },

  fontSize: { get: (s) => s.appearance.fontSize, set: (s, v) => (s.appearance.fontSize = num(v)), format: (v) => `${v} pt` },
  fontFamily: { get: (s) => s.appearance.fontFamily, set: (s, v) => (s.appearance.fontFamily = v) },
  lineHeight: { get: (s) => s.appearance.lineHeight, set: (s, v) => (s.appearance.lineHeight = num(v)), format: (v) => v.toFixed(2) },
  textWidth: { get: (s) => s.appearance.textWidth, set: (s, v) => (s.appearance.textWidth = num(v)), format: (v) => `${v} pt` },
  textColor: { get: (s) => s.appearance.textColor, set: (s, v) => (s.appearance.textColor = v) },
  bgColor: { get: (s) => s.appearance.bgColor, set: (s, v) => (s.appearance.bgColor = v) },
  bgOpacity: { get: (s) => s.appearance.bgOpacity, set: (s, v) => (s.appearance.bgOpacity = num(v)), format: (v) => `${Math.round(v * 100)}%` },
  align: { get: (s) => s.appearance.align, set: (s, v) => (s.appearance.align = v as Settings["appearance"]["align"]) },
  guide: { get: (s) => s.appearance.guide, set: (s, v) => (s.appearance.guide = v === "true") },
  fade: { get: (s) => s.appearance.fade, set: (s, v) => (s.appearance.fade = v === "true") },

  sensitivity: { get: (s) => s.voice.sensitivity, set: (s, v) => (s.voice.sensitivity = num(v)), format: (v) => `${v}` },
  attackMs: { get: (s) => s.voice.attackMs, set: (s, v) => (s.voice.attackMs = num(v)), format: (v) => `${v} ms` },
  releaseMs: { get: (s) => s.voice.releaseMs, set: (s, v) => (s.voice.releaseMs = num(v)), format: (v) => `${v} ms` },
};

function updateOutput(id: string, value: number) {
  const out = document.querySelector<HTMLOutputElement>(`output[data-for="${id}"]`);
  const fmt = BINDINGS[id]?.format;
  if (out && fmt) out.value = fmt(value);
}

/** Push settings values into the form controls. */
export function fillForm(settings: Settings) {
  for (const [id, b] of Object.entries(BINDINGS)) {
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    if (!el) continue;
    const v = b.get(settings);
    if (el instanceof HTMLInputElement && el.type === "checkbox") el.checked = Boolean(v);
    else el.value = String(v);
    if (typeof v === "number") updateOutput(id, v);
  }
}

/**
 * Wire the form controls. `onChange` receives the id of the field that changed
 * after `settings` has been mutated.
 */
export function bindForm(settings: Settings, onChange: (id: string) => void) {
  for (const [id, b] of Object.entries(BINDINGS)) {
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    if (!el) continue;
    el.addEventListener("input", () => {
      const raw = el instanceof HTMLInputElement && el.type === "checkbox" ? String(el.checked) : el.value;
      b.set(settings, raw);
      const v = b.get(settings);
      if (typeof v === "number") updateOutput(id, v);
      onChange(id);
    });
  }
}
