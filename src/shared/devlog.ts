import { invoke } from "@tauri-apps/api/core";

/** In dev builds, mirror console warnings/errors and uncaught errors to the terminal. */
export function installDevLog() {
  if (!import.meta.env.DEV) return;
  const send = (level: string, args: unknown[]) =>
    invoke("frontend_log", {
      level,
      message: args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : typeof a === "string" ? a : JSON.stringify(a))).join(" "),
    }).catch(() => {});
  for (const level of ["log", "warn", "error"] as const) {
    const orig = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      orig(...args);
      send(level, args);
    };
  }
  window.addEventListener("error", (e) => send("uncaught", [e.message, `${e.filename}:${e.lineno}`]));
  window.addEventListener("unhandledrejection", (e) => send("unhandled", [e.reason]));
}
