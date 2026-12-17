import { defineConfig } from "@playwright/test";

const hardware = process.env.PHOTOSYNTH_TEST_GPU === "1";
export default defineConfig({
  testDir: "./tests/browser",
  timeout: 120000,
  workers: 1,
  expect: { timeout: 10000 },
  use: {
    baseURL: "http://127.0.0.1:8878",
    viewport: { width: 1440, height: 900 },
    channel: hardware ? "chrome" : undefined,
    launchOptions: {
      args: hardware
        ? [
            "--enable-gpu",
            "--use-gl=angle",
            "--use-angle=gl",
            "--ignore-gpu-blocklist",
          ]
        : ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
    },
  },
  webServer: {
    command: "bash tests/browser/server.sh",
    url: "http://127.0.0.1:8878/api/projects",
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 10000 },
    timeout: 120000,
  },
});
