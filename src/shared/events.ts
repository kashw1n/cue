import type { Action, Settings } from "./settings";

/** Event names. Each is used in one direction only, so plain emit/listen is unambiguous. */
export const EVT = {
  /** editor → prompter: full settings object. */
  settings: "cue:settings",
  /** editor → prompter: the script to show. */
  script: "cue:script",
  /** editor / Rust → prompter: a transport command. */
  control: "cue:control",
  /** prompter → editor: prompter has loaded and wants settings + script. */
  prompterReady: "cue:prompter-ready",
  /** prompter → editor: playback state. */
  state: "cue:state",
  /** prompter → editor: floating frame changed by the user (persist it). */
  floatingFrame: "cue:floating-frame",
  /** Rust → all: prompter shown/hidden. */
  prompterVisible: "cue:prompter-visible",
  /** Rust → prompter: cursor entered (true) / left (false) the prompter. */
  hover: "cue:hover",
  /** Rust → all: display configuration changed (macOS). */
  screensChanged: "cue:screens-changed",
  /** Rust → all: microphone level + voice activity. */
  micLevel: "cue:mic-level",
  /** Rust → all: microphone status changes (permission, errors). */
  micStatus: "cue:mic-status",
} as const;

export type ControlAction = Action | "play" | "pause" | "stop" | "scrollBy";

export interface ControlPayload {
  action: ControlAction;
  /** For `scrollBy`: lines to scroll (negative = back). */
  amount?: number;
}

export interface ScriptPayload {
  id: string;
  body: string;
  /** Sentence index to resume from. */
  position: number;
}

export interface StatePayload {
  scriptId: string | null;
  playing: boolean;
  countingDown: boolean;
  atEnd: boolean;
  /** Sentence index currently at the reading guide. */
  position: number;
  speed: number;
}

export interface MicLevelPayload {
  /** RMS level in dBFS (−100 … 0). */
  db: number;
  /** Threshold currently in effect, in dBFS. */
  thresholdDb: number;
  speaking: boolean;
}

export interface MicStatusPayload {
  state: "off" | "starting" | "running" | "denied" | "restricted" | "error";
  message: string | null;
  device: string | null;
}

export type SettingsPayload = Settings;
