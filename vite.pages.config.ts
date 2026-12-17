import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

export default defineConfig({
  root: "apps/pages",
  publicDir: resolve(".cache/pages-public"),
  base: "./",
  plugins: [react()],
  resolve: {
    alias: {
      "@viewer": resolve("packages/viewer/index.tsx"),
      "@scene": resolve("packages/scene-format/index.ts"),
      "@browser-sfm": resolve("packages/browser-sfm/index.ts"),
    },
  },
  worker: { format: "es" },
  server: { host: "127.0.0.1", port: 8901, fs: { allow: [resolve(".")] } },
  build: {
    outDir: resolve("dist-pages"),
    emptyOutDir: true,
    license: { fileName: "assets/THIRD_PARTY_LICENSES.md" },
  },
});
