import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

export default defineConfig({
  root: "apps/web",
  base: "./",
  plugins: [react()],
  resolve: {
    alias: {
      "@scene": resolve("packages/scene-format/index.ts"),
      "@viewer": resolve("packages/viewer/index.tsx"),
    },
  },
  server: {
    host: "127.0.0.1",
    fs: { allow: [resolve(".")] },
    proxy: { "/api": "http://127.0.0.1:8766" },
  },
  build: {
    outDir: resolve("dist"),
    emptyOutDir: true,
    manifest: true,
    license: { fileName: "assets/THIRD_PARTY_LICENSES.md" },
    rollupOptions: {
      input: {
        app: resolve("apps/web/index.html"),
        player: resolve("apps/web/player.html"),
      },
    },
  },
});
