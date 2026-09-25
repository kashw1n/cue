import { invoke } from "@tauri-apps/api/core";
import { ACTION_LABELS, DEFAULT_SHORTCUTS, type Action, type Settings } from "../shared/settings";

interface Failure {
  action: Action;
  accelerator: string;
  error: string;
}

const SYMBOLS: Record<string, string> = {
  Command: "⌘",
  Control: "⌃",
  Alt: "⌥",
  Shift: "⇧",
  Up: "↑",
  Down: "↓",
  Left: "←",
  Right: "→",
  Space: "Space",
  Enter: "↩",
  Tab: "⇥",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
};

/** "Control+Alt+Up" → "⌃⌥↑" */
export function prettyAccelerator(acc: string): string {
  if (!acc) return "—";
  return acc
    .split("+")
    .map((p) => SYMBOLS[p] ?? p)
    .join("");
}

/** Accelerator key name for a KeyboardEvent.code, or null if not bindable. */
function keyName(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (code.startsWith("Arrow")) return code.slice(5);
  const passthrough = [
    "Space", "Enter", "Tab", "Comma", "Period", "Slash", "Backslash", "Semicolon", "Quote",
    "BracketLeft", "BracketRight", "Minus", "Equal", "Backquote", "Home", "End", "PageUp", "PageDown",
  ];
  return passthrough.includes(code) ? code : null;
}

function fromEvent(e: KeyboardEvent): string | null {
  const key = keyName(e.code);
  if (!key) return null;
  const mods = [
    e.metaKey && "Command",
    e.ctrlKey && "Control",
    e.altKey && "Alt",
    e.shiftKey && "Shift",
  ].filter(Boolean) as string[];
  // A global shortcut needs a real modifier, otherwise it would swallow that key everywhere.
  const hasRealModifier = e.metaKey || e.ctrlKey || e.altKey;
  if (!hasRealModifier && !/^F\d+$/.test(key)) return null;
  return [...mods, key].join("+");
}

export class ShortcutEditor {
  private inputs = new Map<Action, HTMLInputElement>();
  private recording: Action | null = null;

  constructor(
    private settings: Settings,
    list: HTMLElement,
    private errors: HTMLElement,
    private onChange: () => void,
  ) {
    for (const action of Object.keys(ACTION_LABELS) as Action[]) {
      const row = document.createElement("div");
      row.className = "shortcut-row";
      const label = document.createElement("span");
      label.textContent = ACTION_LABELS[action];
      const input = document.createElement("input");
      input.readOnly = true;
      input.addEventListener("focus", () => this.startRecording(action));
      input.addEventListener("blur", () => this.stopRecording());
      input.addEventListener("keydown", (e) => this.onKey(action, e));
      row.append(label, input);
      list.append(row);
      this.inputs.set(action, input);
    }
    this.render();
  }

  reset() {
    this.settings.shortcuts = { ...DEFAULT_SHORTCUTS };
    this.render();
    this.onChange();
    return this.apply();
  }

  /** Register all shortcuts with the OS and show any that failed. */
  async apply(): Promise<Failure[]> {
    const failures = await invoke<Failure[]>("set_shortcuts", { shortcuts: this.settings.shortcuts });
    if (import.meta.env.DEV) console.log("shortcuts registered; failures:", JSON.stringify(failures));
    for (const [action, input] of this.inputs) {
      input.classList.toggle("failed", failures.some((f) => f.action === action));
    }
    this.errors.textContent = failures
      .map((f) => `${ACTION_LABELS[f.action]} (${prettyAccelerator(f.accelerator)}): ${f.error}`)
      .join("\n");
    return failures;
  }

  private render() {
    for (const [action, input] of this.inputs) {
      input.value = this.recording === action ? "Press keys…" : prettyAccelerator(this.settings.shortcuts[action]);
      input.classList.toggle("recording", this.recording === action);
    }
  }

  private startRecording(action: Action) {
    this.recording = action;
    this.render();
    // Global shortcuts would intercept the keys being recorded.
    invoke("set_shortcuts", { shortcuts: {} });
  }

  private stopRecording() {
    if (!this.recording) return;
    this.recording = null;
    this.render();
    this.apply();
  }

  private onKey(action: Action, e: KeyboardEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (e.code === "Escape") {
      this.inputs.get(action)!.blur();
      return;
    }
    if ((e.code === "Backspace" || e.code === "Delete") && !e.metaKey && !e.ctrlKey && !e.altKey) {
      this.settings.shortcuts[action] = "";
      this.onChange();
      this.inputs.get(action)!.blur();
      return;
    }
    const acc = fromEvent(e);
    if (!acc) return; // modifiers only so far, or not bindable
    this.settings.shortcuts[action] = acc;
    this.onChange();
    this.inputs.get(action)!.blur();
  }
}
