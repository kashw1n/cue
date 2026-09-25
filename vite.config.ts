import { defineConfig } from "vite";
import { resolve } from "node:path";

const host = process.env.TAURI_DEV_HOST;
const root = resolve(import.meta.dirname, "src");

// https://vite.dev/config/
export default defineConfig({
  root,
  // Keep Rust errors visible.
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  build: {
    outDir: resolve(import.meta.dirname, "dist"),
    emptyOutDir: true,
    target: "safari15",
    rollupOptions: {
      input: {
        editor: resolve(root, "editor.html"),
        prompter: resolve(root, "prompter.html"),
      },
    },
  },
});
