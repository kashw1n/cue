export type ScrollMode = "voice" | "constant" | "manual";
export type Placement = "notch" | "top-center" | "floating";
export type Align = "left" | "center";

export type Action =
  | "togglePlay"
  | "speedUp"
  | "speedDown"
  | "jumpBack"
  | "jumpForward"
  | "toggleVisibility"
  | "restart";

export interface Appearance {
  fontSize: number;
  fontFamily: string;
  lineHeight: number;
  textWidth: number;
  textColor: string;
  bgColor: string;
  bgOpacity: number;
  align: Align;
  guide: boolean;
  fade: boolean;
}

export interface VoiceSettings {
  /** 0–100; higher = triggers on quieter speech. */
  sensitivity: number;
  attackMs: number;
  releaseMs: number;
}

export interface FloatingFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Settings {
  mode: ScrollMode;
  /** Scroll speed in lines per minute (independent of font size). */
  speed: number;
  placement: Placement;
  /** Display id from `list_displays`, or null for the built-in / primary display. */
  displayId: string | null;
  prompterHeight: number;
  floatingFrame: FloatingFrame | null;
  countdown: boolean;
  appearance: Appearance;
  voice: VoiceSettings;
  shortcuts: Record<Action, string>;
}

export const ACTION_LABELS: Record<Action, string> = {
  togglePlay: "Play / pause",
  speedUp: "Speed up",
  speedDown: "Slow down",
  jumpBack: "Jump back",
  jumpForward: "Jump forward",
  toggleVisibility: "Show / hide prompter",
  restart: "Restart from top",
};

/**
 * ⌘⇧Space for play/pause; everything else on ⌃⌥ because ⌘⇧+arrows is system-wide
 * text selection and ⌘⇧H / ⌘⇧R are common in-app shortcuts.
 */
export const DEFAULT_SHORTCUTS: Record<Action, string> = {
  togglePlay: "Command+Shift+Space",
  speedUp: "Control+Alt+Up",
  speedDown: "Control+Alt+Down",
  jumpBack: "Control+Alt+Left",
  jumpForward: "Control+Alt+Right",
  toggleVisibility: "Control+Alt+H",
  restart: "Control+Alt+R",
};

export const FONT_STACKS: Record<string, string> = {
  system: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
  rounded: 'ui-rounded, "SF Pro Rounded", -apple-system, system-ui, sans-serif',
  helvetica: '"Helvetica Neue", Helvetica, Arial, sans-serif',
  georgia: 'Georgia, "Times New Roman", serif',
  newyork: 'ui-serif, "New York", Georgia, serif',
  avenir: '"Avenir Next", Avenir, "Segoe UI", sans-serif',
  menlo: 'ui-monospace, Menlo, Consolas, monospace',
};

export const DEFAULT_SETTINGS: Settings = {
  mode: "voice",
  speed: 20,
  placement: "notch",
  displayId: null,
  prompterHeight: 180,
  floatingFrame: null,
  countdown: false,
  appearance: {
    fontSize: 26,
    fontFamily: "system",
    lineHeight: 1.35,
    textWidth: 560,
    textColor: "#ffffff",
    bgColor: "#000000",
    bgOpacity: 0.92,
    align: "left",
    guide: true,
    fade: true,
  },
  voice: {
    sensitivity: 50,
    attackMs: 100,
    releaseMs: 600,
  },
  shortcuts: { ...DEFAULT_SHORTCUTS },
};

/** Deep-merge persisted settings over defaults so new fields get sane values. */
export function mergeSettings(saved: Partial<Settings> | null | undefined): Settings {
  const s = saved ?? {};
  return {
    ...DEFAULT_SETTINGS,
    ...s,
    appearance: { ...DEFAULT_SETTINGS.appearance, ...(s.appearance ?? {}) },
    voice: { ...DEFAULT_SETTINGS.voice, ...(s.voice ?? {}) },
    shortcuts: { ...DEFAULT_SHORTCUTS, ...(s.shortcuts ?? {}) },
  };
}

export interface Script {
  id: string;
  title: string;
  body: string;
  updatedAt: number;
  /** Index of the sentence at the reading guide when last used. */
  position: number;
}

export function newScript(title = "Untitled script", body = ""): Script {
  return {
    id: crypto.randomUUID(),
    title,
    body,
    updatedAt: Date.now(),
    position: 0,
  };
}

export const SAMPLE_SCRIPT = `Hi, and welcome back to the channel.

In this video I want to show you **three things** that make talking to a camera feel much easier.

First, write the way you speak. Short sentences are easier to read, and easier to listen to.

Second, slow down. A pause feels long to you, but it sounds natural when you play it back.

Finally, look at the lens, not at yourself. Keep your script close to the camera, and your eyes will stay there too.

Thanks for watching, and see you in the next one.`;
