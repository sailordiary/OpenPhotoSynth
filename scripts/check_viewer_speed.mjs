// Defaults to the production build. PHOTO_PERF_PORT can also point at a Vite instance.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
const port = Number(process.env.PHOTO_PERF_PORT ?? 8766);
const base = `http://127.0.0.1:${port}`;
const apiBase = process.env.PHOTO_PERF_API ?? "http://127.0.0.1:8766";
const project =
  process.env.PHOTO_PERF_PROJECT ??
  (await (await fetch(apiBase + "/api/projects")).json()).find(
    (p) =>
      p.ready &&
      p.mode === "classic" &&
      p.report?.depthViews > 1 &&
      p.report?.points > 0,
  )?.id;
assert(
  project,
  "Set PHOTO_PERF_PROJECT to the ID of a reconstructed Classic scene with depth maps.",
);
const api = `/api/projects/${project}/scene`;
const response = await fetch(`${apiBase}${api}`);
assert(
  response.ok,
  `Could not load the example scene: HTTP ${response.status}`,
);
const manifest = await response.json();
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
  args: [
    "--no-sandbox",
    "--enable-unsafe-swiftshader",
    "--use-angle=swiftshader",
  ],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 768 },
  });
  if (base === apiBase) {
    // The studio routes all non-API navigation requests to its own entry point.
    await page.route(
      (url) => url.pathname === "/player.html",
      (route) =>
        route.fulfill({ path: "dist/player.html", contentType: "text/html" }),
    );
  }
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const data = {};
    window.perfSnapshot = () => structuredClone(data);
    const gpu = WebGL2RenderingContext.prototype;
    const kind = (context) =>
      context.canvas.closest(".ps-bridge")
        ? "bridge"
        : context.canvas.classList.contains("ps-orbit-canvas")
          ? "orbit"
          : context.canvas.classList.contains("ps-cloud-backdrop")
            ? "backdrop"
            : context.canvas.classList.contains("ps-reprojection")
              ? "reprojection"
              : "other";
    for (const method of [
      "drawArrays",
      "drawElements",
      "bufferData",
      "texImage2D",
    ]) {
      const original = gpu[method];
      gpu[method] = function (...args) {
        const name = kind(this);
        const item = (data[name] ??= {
          drawArrays: 0,
          drawElements: 0,
          bufferData: 0,
          bytes: 0,
          texImage2D: 0,
          contexts: 0,
        });
        item[method]++;
        if (method === "bufferData")
          item.bytes +=
            typeof args[1] === "number" ? args[1] : (args[1]?.byteLength ?? 0);
        return original.apply(this, args);
      };
    }
    const seen = new WeakSet();
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...args) {
      const context = get.apply(this, args);
      if (args[0] === "webgl2" && context && !seen.has(context)) {
        seen.add(context);
        const item = (data[kind(context)] ??= {
          drawArrays: 0,
          drawElements: 0,
          bufferData: 0,
          bytes: 0,
          texImage2D: 0,
          contexts: 0,
        });
        item.contexts++;
      }
      return context;
    };
  });
  let current = manifest;
  await page.route(`${base}${api}/scene.json`, (route) =>
    route.fulfill({ json: current }),
  );
  const load = async () => {
    await page.goto(`${base}/player.html?scene=${api}/scene.json`);
    await page.locator(".ps-stage").waitFor();
  };
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const endTransition = () =>
    page.waitForFunction(
      () => !document.querySelector(".ps-stage")?.dataset.transition,
    );
  const snapshot = () => page.evaluate(() => window.perfSnapshot());
  const interval = async (measure) => {
    const a = await snapshot();
    await measure();
    const b = await snapshot();
    return Object.fromEntries(
      Object.entries(b).map(([k, v]) => [
        k,
        Object.fromEntries(
          Object.entries(v).map(([m, n]) => [m, n - (a[k]?.[m] ?? 0)]),
        ),
      ]),
    );
  };
  await load();
  await page.waitForTimeout(700);
  const hover = await interval(async () => {
    const ghosts = page.locator(".ps-ghost");
    for (let i = 0; i < 5; i++) {
      await ghosts
        .nth(i % 2)
        .evaluate((el) =>
          el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
        );
      await page.waitForTimeout(50);
      await ghosts
        .nth(i % 2)
        .evaluate((el) =>
          el.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })),
        );
      await page.waitForTimeout(50);
    }
  });
  await click("点云");
  await endTransition();
  await page.waitForTimeout(200);
  const idle = await interval(() => page.waitForTimeout(650));
  const rotate = await interval(async () => {
    const box = await page.locator(".ps-orbit-canvas").boundingBox();
    await page.mouse.move(box.x + box.width * 0.48, box.y + box.height * 0.45);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.38, box.y + box.height * 0.37, {
      steps: 10,
    });
    await page.mouse.up();
    await page.waitForTimeout(350);
  });
  assert(
    (rotate.orbit?.drawArrays ?? 0) > 0 ||
      (rotate.orbit?.drawElements ?? 0) > 0,
    "Orbit responds to drag",
  );
  await page.waitForTimeout(700);
  const switchViews = await interval(async () => {
    for (const label of ["照片", "点云", "照片"]) {
      await click(label);
      await endTransition();
    }
  });
  const smallData = { hover, idle, rotate, switchViews };
  current = {
    ...manifest,
    photos: Array.from({ length: 2500 }, (_, i) => {
      const p = manifest.photos[i % manifest.photos.length];
      return {
        ...p,
        id: `synthetic-${i}`,
        name: `图片 ${i + 1}`,
        group: -1,
        c2w: undefined,
        k: undefined,
        depth: undefined,
        neighbors: [],
      };
    }),
    start: "synthetic-0",
    path: [],
    clouds: [],
  };
  await load();
  const largeFirst = await page.locator(".ps-thumbs--strip .ps-thumb").count();
  await click("照片网格");
  await endTransition();
  const largeGrid = await page.locator(".ps-thumbs--grid .ps-thumb").count();
  const largeNodes = await page.evaluate(
    () => document.querySelectorAll(".ps-viewer *").length,
  );
  await page.locator(".ps-thumbs--grid").press("End");
  await click("图片 2500");
  await endTransition();
  assert.equal(
    await page.locator(".ps-stage").getAttribute("data-photo"),
    "synthetic-2499",
  );
  await page.waitForFunction(() => {
    const selected = document.querySelector(
      ".ps-thumbs--strip .ps-thumb.is-current",
    );
    return (
      selected?.getAttribute("aria-label") === "图片 2500" &&
      selected.getBoundingClientRect().right <= window.innerWidth
    );
  });
  assert.deepEqual(errors, []);
  assert(
    largeFirst < 100 && largeGrid < 150 && largeNodes < 1200,
    "Only visible thumbnails should be mounted",
  );
  assert.equal(
    idle.orbit.drawElements + idle.orbit.drawArrays,
    0,
    "No drawing while the camera is idle",
  );
  const result = {
    ...smallData,
    largeAlbum: {
      stripCards: largeFirst,
      gridCards: largeGrid,
      nodes: largeNodes,
    },
    errors,
  };
  console.log(JSON.stringify(result, null, 2));
  if (process.argv[2])
    await writeFile(process.argv[2], JSON.stringify(result, null, 2) + "\n");
} finally {
  await browser.close();
}
