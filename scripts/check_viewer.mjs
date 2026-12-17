/** Read-only Chrome smoke test for a local library with all five demo modes. */
import { chromium } from "playwright";
import assert from "node:assert/strict";

const host = process.env.PHOTOSYNTH_URL || "http://127.0.0.1:8766";
const b = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  channel: process.env.CHROME_PATH ? undefined : "chrome",
  args: [
    "--enable-gpu",
    "--use-gl=angle",
    "--use-angle=gl",
    "--ignore-gpu-blocklist",
  ],
});
try {
  const page = await b.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  let tiles = 0;
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("response", (r) => {
    if (r.status() === 200 && r.url().includes("/tiles/")) tiles++;
  });
  const projects = await (
    await page.request.get(host + "/api/projects")
  ).json();
  const button = (name) => page.getByRole("button", { name, exact: true });
  for (const mode of ["classic", "walk", "wall", "spin", "panorama"]) {
    const project = projects.find((p) => p.mode === mode && p.ready);
    assert(project, "Missing demo " + mode);
    await page.goto(host + "/view/" + project.id);
    const stage = page.getByLabel("照片舞台");
    await stage.waitFor();
    const initial = await stage.getAttribute("data-photo");
    await page.waitForLoadState("networkidle");
    if (mode === "classic") {
      for (const name of ["照片网格", "俯视图", "点云", "绕主体", "照片"]) {
        await button(name).click();
        await page.waitForTimeout(150);
      }
    } else {
      await page.getByLabel("浏览路线").evaluate((node) => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        ).set.call(node, "0.45");
        node.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page
        .locator("canvas.ps-reprojection")
        .waitFor({ state: "visible", timeout: 5000 });
    }
    await button("下一张").click();
    await page.waitForFunction(
      (id) => document.querySelector(".ps-stage")?.dataset.photo !== id,
      initial,
      { timeout: 4000 },
    );
    await page.waitForTimeout(550);
    await button("放大").click();
    await page.getByText("WebGL", { exact: true }).waitFor();
    if (mode === "panorama") {
      await page.waitForLoadState("networkidle");
      await page
        .locator(".ps-zoom-surface canvas:not([hidden])")
        .waitFor({ state: "visible" });
      const stats = await page.evaluate(async () => {
        const stage = document.querySelector(".ps-stage");
        const gl = document
          .querySelector(".ps-zoom-surface canvas:not([hidden])")
          .getContext("webgl2");
        const gpu = gl.getParameter(
          gl.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL,
        );
        const samples = [];
        let last = 0;
        for (let i = 0; i < 125; i++) {
          const now = await new Promise(requestAnimationFrame);
          if (i >= 5) samples.push(now - last);
          last = now;
          stage.dispatchEvent(
            new WheelEvent("wheel", {
              deltaY: i % 20 < 10 ? -10 : 10,
              clientX: 1050,
              clientY: 490,
              cancelable: true,
              bubbles: true,
            }),
          );
        }
        return {
          gpu,
          medianMs: samples.sort((a, b) => a - b)[60],
          p95Ms: samples[113],
          zoom: stage.dataset.zoom,
        };
      });
      console.log("Zoom animation frame intervals", stats, "tiles", tiles);
      assert(
        tiles > 0 ||
          (await page
            .locator(".ps-image-layer img")
            .last()
            .evaluate(
              (img) =>
                img.complete &&
                img.naturalWidth > 0 &&
                img.currentSrc.includes("-original."),
            )),
        "Neither tiles nor a full original were available for zoom",
      );
      await button("GPU 加速").click();
      await page.getByText("Canvas 2D", { exact: true }).waitFor();
    }
    console.log(
      mode,
      project.title,
      project.report.registered + "/" + project.report.total,
    );
  }
  assert.deepEqual(errors, []);
} finally {
  await b.close();
}
