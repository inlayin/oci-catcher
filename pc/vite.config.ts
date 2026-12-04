import { defineConfig } from "vite";

// Tauri expects a fixed port and no obfuscated relative paths.
export default defineConfig({
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: "es2021",
    minify: "esbuild",
    sourcemap: false,
  },
  clearScreen: false,
});
