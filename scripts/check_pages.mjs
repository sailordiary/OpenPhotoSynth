import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { chromium, devices, expect } from "@playwright/test";
import { strToU8, unzipSync, zipSync } from "fflate";

const studioPath = "/OpenPhotoSynth/";
const playerPath = "/exported/";
const dist = resolve("dist-pages");
const modes = ["classic", "panorama", "spin", "walk", "wall"];
const mime = new Map([
  ["html", "text/html"],
  ["js", "text/javascript"],
  ["css", "text/css"],
  ["wasm", "application/wasm"],
  ["json", "application/json"],
  ["jpg", "image/jpeg"],
  ["webp", "image/webp"],
]);
let exported;
const requests = [];
const server = createServer(async (request, response) => {
  const url = new URL(request.url, "http://localhost");
  const { pathname } = url;
  requests.push({ method: request.method, pathname, search: url.search });
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405).end();
    return;
  }
  try {
    let name;
    let data;
    if (pathname.startsWith(studioPath)) {
      name =
        decodeURIComponent(pathname.slice(studioPath.length)) || "index.html";
      const file = resolve(dist, name);
      if (!file.startsWith(`${dist}${sep}`)) throw Error("Invalid file path");
      data = await readFile(file);
    } else if (pathname.startsWith(playerPath)) {
      name =
        decodeURIComponent(pathname.slice(playerPath.length)) || "index.html";
      data = exported?.[name];
    }
    if (!data) {
      response.writeHead(404).end();
      return;
    }
    const type = mime.get(name.split(".").at(-1)) ?? "application/octet-stream";
    response.writeHead(200, {
      "Content-Type": type,
      "X-Content-Type-Options": "nosniff",
    });
    response.end(data);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const origin = `http://127.0.0.1:${server.address().port}`;
const privacyViolations = [];
const runtimeErrors = [];
const studioUrl = `${origin}${studioPath}`;
const browsers = [];

async function guard(context) {
  context.on("page", (page) => {
    page.on("pageerror", (error) => runtimeErrors.push(error.message));
    page.on("websocket", (socket) => privacyViolations.push(socket.url()));
  });
  await context.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.protocol === "blob:" || url.protocol === "data:")
      return route.continue();
    if (
      request.method() !== "GET" ||
      request.postData() ||
      url.search ||
      url.origin !== origin ||
      !(
        url.pathname.startsWith(studioPath) ||
        url.pathname.startsWith(playerPath)
      )
    ) {
      privacyViolations.push(`${request.method()} ${url.href}`);
      return route.abort();
    }
    return route.continue();
  });
}

const title = (mode) => `${mode} local reconstruction`;
const stages = (page) => page.locator(".ps-stage");
const photoInput = (page) => page.locator('input[type="file"][multiple]');
const zipInput = (page) => page.locator('input[type="file"][accept*=".zip"]');
const marker = Buffer.from("PHOTOSYNTH_PRIVATE_METADATA_TEST");

async function assetInputs(mode) {
  const paths = Array.from(
    { length: 7 },
    (_, i) => `apps/pages/demos/${mode}/${String(i + 1).padStart(2, "0")}.jpg`,
  );
  const images = await Promise.all(paths.map((path) => readFile(path)));
  const segment = Buffer.from([0xff, 0xfe, 0, marker.length + 2]);
  return images.map((image, index) => ({
    name: `local-${mode}-${index + 1}.jpg`,
    mimeType: "image/jpeg",
    buffer:
      index === 0
        ? Buffer.concat([
            image.subarray(0, 2),
            segment,
            marker,
            image.subarray(2),
          ])
        : image,
  }));
}

async function verifyPhoto(page) {
  await expect(stages(page)).toHaveAttribute("data-photo", /.+/);
  await expect
    .poll(() =>
      stages(page)
        .locator("img")
        .evaluateAll((images) =>
          images.some((image) => image.complete && image.naturalWidth > 0),
        ),
    )
    .toBe(true);
}

async function buildMode(context, mode) {
  const page = await context.newPage();
  await page.goto(studioUrl);
  await photoInput(page).setInputFiles(await assetInputs(mode));
  await expect(page.locator(".sequence-row")).toHaveCount(7);
  await page.getByLabel("Project name").fill(title(mode));
  await page.locator(`input[type="radio"][value="${mode}"]`).check();
  await page.getByLabel("Processing").selectOption("cpu");
  if (mode === "classic") {
    await page.getByRole("button", { name: "Reverse order" }).click();
    await expect(page.locator(".photo-name strong").first()).toHaveText(
      "local-classic-7.jpg",
    );
    await page.getByRole("button", { name: "Sort by name" }).click();
    await expect(page.locator(".photo-name strong").first()).toHaveText(
      "local-classic-1.jpg",
    );
    const build = page.getByRole("button", { name: "Build scene" });
    await build.click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByText(/Build canceled/)).toBeVisible();
    await page.getByRole("button", { name: "Retry", exact: true }).click();
  } else {
    await page.getByRole("button", { name: "Build scene" }).click();
  }
  const view = page.getByRole("button", { name: "View scene" });
  await expect(view.or(page.getByRole("alert"))).toBeVisible({
    timeout: 60_000,
  });
  const error = page.getByRole("alert");
  if (await error.isVisible())
    throw Error(`${mode}: ${await error.innerText()}`);
  await expect(page.locator(".report")).toContainText("WASM CPU");
  const registered = await page
    .locator(".report dl > div")
    .filter({ hasText: "Registered photos" })
    .locator("dd")
    .textContent();
  assert.ok(Number.parseInt(registered, 10) >= 2, `${mode}: ${registered}`);
  await view.click();
  await verifyPhoto(page);
  await expect(page.locator(".ps-viewer h1")).toHaveText(title(mode));
  const imageUrls = await page
    .locator(".ps-viewer img")
    .evaluateAll((images) => images.map((image) => image.src));
  assert.ok(
    imageUrls.length && imageUrls.every((url) => url.startsWith("blob:")),
    `${mode}: non-blob image in local scene`,
  );
  console.log(`${mode}: CPU reconstruction, ${registered} registered`);
  return page;
}

try {
  const browser = await chromium.launch();
  browsers.push(browser);
  const context = await browser.newContext({
    locale: "en-US",
    acceptDownloads: true,
    reducedMotion: "reduce",
  });
  await guard(context);
  const home = await context.newPage();
  await home.goto(studioUrl);
  await expect(
    home.getByRole("heading", { name: /Give your photos/ }),
  ).toBeVisible();
  const language = home.getByRole("combobox", { name: "Language" });
  await language.selectOption("zh");
  await expect(home.getByRole("heading", { name: /从一组照片/ })).toBeVisible();
  await home.getByRole("button", { name: "试用示例" }).click();
  await expect(home.getByLabel("照片舞台", { exact: true })).toBeVisible();
  await home.getByRole("combobox", { name: "语言" }).selectOption("en");
  await expect(home.getByLabel("Photo stage", { exact: true })).toBeVisible();
  await home.getByRole("button", { name: "Back", exact: true }).click();
  await home.getByRole("button", { name: "Next view" }).click();
  await expect(home.locator(".frame-picker output")).toContainText("2 of");
  await expect(home.getByRole("link", { name: "Credits" })).toHaveAttribute(
    "href",
    "./THIRD_PARTY.md",
  );
  await home.close();

  for (const mode of modes) {
    const page = await buildMode(context, mode);
    if (mode === "classic") {
      await page.getByRole("button", { name: "Studio home" }).click();
      await expect(page.getByRole("dialog")).toContainText(
        "Leave this project?",
      );
      await page.getByRole("button", { name: "Keep working" }).click();
      const downloadEvent = page.waitForEvent("download");
      await page.getByRole("button", { name: "Export ZIP" }).click();
      const download = await downloadEvent;
      const file = await readFile(await download.path());
      exported = unzipSync(file);
      const scene = JSON.parse(Buffer.from(exported["scene.json"]));
      assert.equal(scene.mode, "classic");
      assert.match(
        Buffer.from(exported["index.html"]).toString(),
        /<html[^>]+lang="en"/,
      );
      assert.ok(
        exported["LICENSE"] &&
          exported["NOTICE"] &&
          exported["assets/THIRD_PARTY.md"],
      );
      for (const photo of scene.photos) {
        assert.equal(photo.original, undefined);
        assert.equal(photo.exif, undefined);
        const tile = photo.tiles
          .replace("{z}", String(photo.maxLevel))
          .replace("{x}", "0")
          .replace("{y}", "0");
        assert.ok(exported[tile]?.length, `Missing largest-level tile ${tile}`);
        assert.ok(!Buffer.from(exported[photo.src]).includes(marker));
      }
      await page.getByRole("button", { name: "Studio home" }).click();
      await zipInput(page).setInputFiles({
        name: "scene.zip",
        mimeType: "application/zip",
        buffer: file,
      });
      await verifyPhoto(page);
      await expect(page.locator(".ps-viewer h1")).toHaveText(title("classic"));
      await page.getByRole("button", { name: "Studio home" }).click();

      const assertRejected = async (entries) => {
        await zipInput(page).setInputFiles({
          name: "invalid.zip",
          mimeType: "application/zip",
          buffer: Buffer.from(zipSync(entries, { level: 0 })),
        });
        await expect(page.getByRole("alert")).toContainText(
          "This ZIP could not be opened",
        );
        await expect(page.locator(".ps-viewer")).toHaveCount(0);
        await page.getByRole("button", { name: "Dismiss" }).click();
      };
      await assertRejected({
        ...exported,
        "../escaped.jpg": exported[scene.photos[0].src],
      });
      const remote = structuredClone(scene);
      remote.photos[0].preview = "https://invalid.example/private.jpg";
      await assertRejected({
        ...exported,
        "scene.json": strToU8(JSON.stringify(remote)),
      });

      const html = "<script>window.importedArchiveScript = true;</script>";
      const inert = Buffer.from(
        zipSync({ ...exported, "index.html": strToU8(html) }, { level: 0 }),
      );
      await zipInput(page).setInputFiles({
        name: "script.zip",
        mimeType: "application/zip",
        buffer: inert,
      });
      await verifyPhoto(page);
      assert.equal(
        await page.evaluate(() => globalThis.importedArchiveScript),
        undefined,
      );
      await page.goto(`${origin}${playerPath}`);
      await verifyPhoto(page);
      await expect(page.getByLabel("Photo synthesis viewer")).toBeVisible();
      console.log(
        "Portable ZIP: metadata removed, 512-pixel tiles present, local archive and standalone playback, unsafe paths rejected",
      );
    }
    await page.close();
  }

  const mobileBrowser = await chromium.launch({ args: ["--disable-webgl"] });
  browsers.push(mobileBrowser);
  const mobileContext = await mobileBrowser.newContext({
    ...devices["Pixel 7"],
    locale: "zh-CN",
    reducedMotion: "reduce",
  });
  await guard(mobileContext);
  const page = await mobileContext.newPage();
  await page.goto(studioUrl);
  await expect(page.getByRole("heading", { name: /从一组照片/ })).toBeVisible();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  );
  await page.getByRole("button", { name: "浏览器能力" }).first().click();
  await expect(
    page.getByRole("dialog").locator("dl > div").filter({ hasText: "WebGL 2" }),
  ).toContainText("不可用");
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "试用示例" }).click();
  await verifyPhoto(page);
  await page.getByRole("button", { name: "点云", exact: true }).click();
  await expect(stages(page)).toHaveAttribute("data-view", "cloud");
  // A mounted canvas may still have a blank backing store on a GPU failure.
  await expect
    .poll(
      () =>
        page
          .locator(".ps-orbit-canvas")
          .first()
          .evaluate((canvas) => {
            const context = canvas.getContext("2d");
            if (!context) return 0;
            const { data } = context.getImageData(
              0,
              0,
              canvas.width,
              canvas.height,
            );
            let colored = 0;
            for (let i = 0; i < data.length; i += 4)
              if (data[i] > 50 && data[i] - data[i + 2] > 18) colored++;
            return colored;
          }),
      { timeout: 15000 },
    )
    .toBeGreaterThan(100);
  await page.getByRole("button", { name: "照片", exact: true }).click();
  await expect(stages(page)).toHaveAttribute("data-view", "photo");
  await stages(page).dblclick({ position: { x: 130, y: 180 } });
  await expect(stages(page)).not.toHaveAttribute("data-zoom", "1.000");
  await expect(
    stages(page).locator(".ps-zoom-surface canvas:not([hidden])"),
  ).toBeVisible();
  console.log(
    "Mobile: automatic Chinese, responsive layout, WebGL-disabled Canvas point cloud and zoom",
  );

  assert.deepEqual(
    privacyViolations,
    [],
    "Page sent an unexpected network request",
  );
  assert.ok(
    requests.every(
      ({ method, search }) =>
        (method === "GET" || method === "HEAD") && !search,
    ),
  );
  assert.ok(
    requests.some(
      ({ pathname }) =>
        pathname === `${studioPath}sfm/solver.wasm` ||
        pathname === `${studioPath}sfm/solver-scalar.wasm`,
    ),
    "The live solver was never fetched beneath the Pages deployment path",
  );
  assert.deepEqual(runtimeErrors, [], "Browser runtime errors");
  console.log("Static Pages acceptance passed without photo uploads");
} finally {
  for (const browser of browsers) await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
