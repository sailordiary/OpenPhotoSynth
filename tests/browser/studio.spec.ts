import { expect, test, type Page } from "@playwright/test";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";

const suppliedPhotos = process.env.PHOTOSYNTH_TEST_PHOTOS;
const python = execFileSync(
  "bash",
  ["-c", 'source scripts/env.sh && printf "%s" "$PYTHON"'],
  { encoding: "utf8" },
);
const tool = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
const stage = (p: Page) => p.getByLabel("照片舞台");
async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  server.close();
  return port;
}

test("创建、重建、导航、GPU 缩放及脱机静态播放", async ({
  page,
  request,
}, info) => {
  const park = suppliedPhotos || info.outputPath("photos");
  if (!suppliedPhotos) execFileSync(python, ["tests/browser/fixture.py", park]);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const files = readdirSync(park)
    .filter((x) => /\.jpe?g$/i.test(x))
    .sort()
    .slice(0, 8)
    .map((x) => resolve(park, x));
  await page.goto("/new");
  await page.getByLabel("项目名称").fill("相机漫游验证");
  await tool(page, "继续添加素材").click();
  await page.locator("input[type=file]").first().setInputFiles(files);
  await expect(tool(page, "开始重建")).toBeEnabled();
  if (!suppliedPhotos) {
    const health = await (await request.get("/api/health")).json();
    // Test the automatic CPU fallback on machines without a neural backend.
    if (health.solv3r)
      await page.getByLabel("重建引擎").selectOption("geometry");
    await page.getByRole("switch").uncheck();
  }
  await tool(page, "开始重建").click();
  await page.waitForURL(/\/project\/[\da-f]+$/);
  const pid = page.url().split("/").pop();
  const base = "/api/projects/" + pid;
  await expect
    .poll(async () => (await (await request.get(base)).json()).job?.status, {
      timeout: 60000,
      intervals: [500, 1000],
    })
    .toBe("done");
  const scene = await (await request.get(base + "/scene")).json();
  expect(scene.report.registered).toBeGreaterThan(1);
  if (!suppliedPhotos) {
    expect(scene.report.backend).toContain("PyCOLMAP");
    expect(scene.report.registered).toBeGreaterThanOrEqual(6);
    expect(scene.report.points).toBeGreaterThan(100);
  } else if (process.env.PHOTOSYNTH_TEST_GPU === "1") {
    expect(scene.report.depthViews).toBeGreaterThan(1);
  }
  await page.goto("/view/" + pid);
  await expect(stage(page)).toHaveAttribute("data-view", "photo");
  const first = await stage(page).getAttribute("data-photo");
  const source = scene.photos.find(
    (photo: { id: string }) => photo.id === first,
  );
  const photoImage = page.locator(".ps-image-layer img").last();
  await expect(photoImage).toHaveAttribute(
    "src",
    new URL(source.original, page.url()).href,
  );
  const response = await request.get(
    await photoImage.evaluate((im: HTMLImageElement) => im.currentSrc),
  );
  expect(
    (await response.body()).equals(readFileSync(resolve(park, source.name))),
  ).toBe(true);
  await tool(page, "照片信息").click();
  const infoPanel = page.getByRole("complementary", { name: "照片详细信息" });
  await expect(infoPanel).toContainText(source.name);
  await expect(infoPanel).toContainText("上传原图");
  await expect(
    infoPanel.getByRole("link", { name: "打开原图" }),
  ).toHaveAttribute("href", new URL(source.original, page.url()).href);
  if (!Object.keys(source.exif).length)
    await expect(infoPanel).toContainText("没有可用的 EXIF");
  await page.keyboard.press("Escape");
  await expect(infoPanel).toHaveCount(0);
  await expect(page.locator(".ps-cloud-backdrop")).toHaveAttribute(
    "data-point-count",
    /^[1-9]/,
  );
  const adjacent = await page.evaluate(() => {
    const rect = document.querySelector(".ps-stage")!.getBoundingClientRect();
    for (let y = rect.y + 10; y < rect.bottom - 20; y += 12) {
      for (let x = rect.x + 10; x < rect.right - 10; x += 12) {
        const hit = document
          .elementFromPoint(x, y)
          ?.closest<HTMLElement>(".ps-ghost");
        if (hit?.dataset.camera) return { x, y, id: hit.dataset.camera };
      }
    }
    return null;
  });
  expect(adjacent).not.toBeNull();
  await page.mouse.click(adjacent!.x, adjacent!.y);
  if (scene.report.depthViews > 0)
    await expect(page.locator(".ps-reprojection")).toBeVisible();
  await expect(page.locator(".ps-cloud-backdrop")).toBeVisible();
  await expect(stage(page)).toHaveAttribute("data-photo", adjacent!.id);
  await page.evaluate(() => {
    const stage = document.querySelector<HTMLElement>(".ps-stage")!;
    for (const type of ["pointercancel", "dragstart"])
      stage.addEventListener(
        type,
        () => {
          stage.dataset.interrupted = type;
        },
        true,
      );
  });
  const rect = (await stage(page).boundingBox())!;
  const x = rect.x + rect.width / 2,
    y = rect.y + rect.height / 2;
  for (const delta of [180, -215, 120, -65]) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta, y + 40, { steps: 12 });
    await expect(stage(page)).toHaveAttribute("data-target", /.+/);
    const target = await stage(page).getAttribute("data-target");
    await page.mouse.up();
    await expect(stage(page)).not.toHaveAttribute("data-target", /.+/);
    await expect(stage(page)).toHaveAttribute("data-photo", target!);
    expect(await stage(page).getAttribute("data-interrupted")).toBeNull();
  }
  await tool(page, "俯视图").click();
  await expect(page.locator(".ps-bridge")).toBeVisible();
  await expect(page.locator(".ps-bridge")).toHaveCount(0);
  await expect(page.getByLabel("相机俯视图")).toBeVisible();
  await tool(page, "照片").click();
  await expect(page.locator(".ps-bridge")).toBeVisible();
  await expect(page.locator(".ps-bridge")).toHaveCount(0);
  await page.mouse.dblclick(x, y);
  await expect(stage(page)).toHaveAttribute("data-zoom", "2.350");
  await page.mouse.dblclick(x, y);
  await expect(stage(page)).toHaveAttribute("data-zoom", "1.000");
  await page.reload();
  await expect(stage(page)).toHaveAttribute("data-photo", first!);
  await tool(page, "下一张").click();
  if (scene.report.depthViews > 0)
    await expect(page.locator(".ps-reprojection")).toBeVisible({
      timeout: 3000,
    });
  await expect(stage(page)).not.toHaveAttribute("data-photo", first!);
  await expect(page.locator(".ps-reprojection")).toBeHidden();
  for (const [name, kind] of [
    ["照片网格", "grid"],
    ["俯视图", "top"],
    ["点云", "cloud"],
    ["绕主体", "orbit"],
    ["照片", "photo"],
  ]) {
    await tool(page, name).click();
    await expect(stage(page)).toHaveAttribute("data-view", kind);
  }
  await tool(page, "放大").click();
  await expect(page.locator(".ps-stage-caption small")).toHaveText("WebGL");
  await tool(page, "GPU 加速").click();
  await expect(page.locator(".ps-stage-caption small")).toHaveText("Canvas 2D");
  await page.reload();
  await expect(tool(page, "GPU 加速")).toHaveAttribute("aria-pressed", "false");
  await tool(page, "GPU 加速").click();
  await tool(page, "标记亮点").click();
  await expect
    .poll(async () => (await (await request.get(base)).json()).highlights)
    .toEqual([first]);
  const zip = await request.get(base + "/export");
  expect(zip.ok()).toBe(true);
  const folder = info.outputPath("static", "tour");
  execFileSync(
    python,
    [
      "-c",
      "import sys,io,zipfile;zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).extractall(sys.argv[1])",
      folder,
    ],
    { input: await zip.body() },
  );
  const port = await freePort();
  const server = spawn(
    python,
    [
      "-m",
      "http.server",
      String(port),
      "--bind",
      "127.0.0.1",
      "--directory",
      resolve(folder, ".."),
    ],
    { stdio: "ignore" },
  );
  try {
    const url = "http://127.0.0.1:" + port;
    await expect
      .poll(async () =>
        request
          .get(url)
          .then((r) => r.status())
          .catch(() => 0),
      )
      .toBe(200);
    // Block the authoring server completely, to rule out accidental API dependencies.
    await page.route("**/*", (r) =>
      r
        .request()
        .url()
        .startsWith(url + "/")
        ? r.continue()
        : r.abort(),
    );
    await page.goto(url + "/tour/");
    await expect(stage(page)).toHaveAttribute("data-photo", first!);
    await expect(tool(page, "返回")).toHaveCount(0);
    await expect
      .poll(() =>
        page
          .locator(".ps-image-layer img")
          .last()
          .evaluate((im: HTMLImageElement) => im.naturalWidth),
      )
      .toBeGreaterThan(0);
    await tool(page, "照片信息").click();
    await expect(infoPanel).toContainText("原分辨率副本");
    await tool(page, "下一张").click();
    await expect(stage(page)).not.toHaveAttribute("data-photo", first!);
    await expect(infoPanel.locator("h3")).not.toHaveText(source.name);
    await tool(page, "关闭照片信息").click();
    expect(errors).toEqual([]);
  } finally {
    server.kill();
  }
});
