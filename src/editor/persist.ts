import { load, type Store } from "@tauri-apps/plugin-store";
import type { Script, Settings } from "../shared/settings";

/**
 * All persistent state lives in one store file in the app data directory
 * (~/Library/Application Support/com.local.cue/cue.json on macOS).
 * The editor is the only writer.
 */
const STORE_FILE = "cue.json";

export interface Saved {
  settings: Partial<Settings> | null;
  scripts: Script[] | null;
  currentId: string | null;
}

let store: Store | null = null;
let timer = 0;
let snapshot: (() => Saved) | null = null;

export async function openStore(): Promise<Saved> {
  store = await load(STORE_FILE, { autoSave: false, defaults: {} });
  const [settings, scripts, currentId] = await Promise.all([
    store.get<Partial<Settings>>("settings"),
    store.get<Script[]>("scripts"),
    store.get<string>("currentId"),
  ]);
  return {
    settings: settings ?? null,
    scripts: Array.isArray(scripts) ? scripts.filter(isScript) : null,
    currentId: currentId ?? null,
  };
}

function isScript(s: unknown): s is Script {
  const x = s as Script;
  return !!x && typeof x.id === "string" && typeof x.body === "string";
}

/** Register the function that produces the state to save. */
export function setSnapshot(fn: () => Saved) {
  snapshot = fn;
}

/** Save soon (debounced). */
export function scheduleSave() {
  clearTimeout(timer);
  timer = window.setTimeout(saveNow, 400);
}

export async function saveNow() {
  clearTimeout(timer);
  if (!store || !snapshot) return;
  const s = snapshot();
  await store.set("settings", s.settings);
  await store.set("scripts", s.scripts);
  await store.set("currentId", s.currentId);
  await store.save();
}
