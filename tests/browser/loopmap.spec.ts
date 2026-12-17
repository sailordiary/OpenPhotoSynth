import { expect, test } from "@playwright/test";
import type { Job, Project } from "../../apps/web/src/api";

const path = "/project/loopmap-test";
const projectApi = "/api/projects/loopmap-test";
const photos = ["first", "second"].map((id) => ({
  id,
  name: `${id}.jpg`,
  width: 960,
  height: 540,
  thumb:
    "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
}));
const project: Project = {
  id: "loopmap-test",
  title: "回环场景",
  mode: "walk",
  created: "2026-12-16",
  updated: "2026-12-16",
  assets: photos,
  order: photos.map((photo) => photo.id),
  highlights: [],
  ready: false,
  job: null,
};

test("手动选择 LoopMap、重试并查看实际求解器", async ({ page }) => {
  let current = project;
  const failure: Job = {
    id: "loopmap-job",
    backend: "loopmap",
    status: "failed",
    stage: "重建失败",
    progress: 40,
  };
  await page.route("**/api/health", (route) =>
    route.fulfill({
      json: { cuda: true, gpu: "NVIDIA GPU", solv3r: true, loopmap: true },
    }),
  );
  await page.route(`**${projectApi}`, (route) =>
    route.fulfill({ json: current }),
  );
  await page.route(`**${projectApi}/jobs`, (route) => {
    expect(route.request().postDataJSON()).toEqual({
      backend: "loopmap",
      refine: true,
    });
    current = { ...project, job: failure };
    return route.fulfill({ json: failure });
  });
  await page.route("**/api/jobs/loopmap-job/retry", (route) => {
    expect(route.request().method()).toBe("POST");
    const done: Job = {
      ...failure,
      status: "done",
      stage: "重建完成",
      progress: 100,
    };
    current = {
      ...current,
      job: done,
      ready: true,
      report: {
        registered: 2,
        total: 2,
        backend: "LoopMap + PyCOLMAP",
        loopmapWindows: 1,
        loopmapStats: [{ executedSteps: 5, cacheHit: true }],
        warnings: [],
      },
    };
    return route.fulfill({ json: done });
  });

  await page.goto(path + "/edit");
  const engine = page.getByLabel("重建引擎");
  await expect(engine).toHaveValue("auto");
  await expect(engine.locator('option[value="solv3r"]')).toBeEnabled();
  await expect(page.getByText("可用", { exact: true })).toBeVisible();
  await expect(
    page.getByText("LoopMap 及其结果仅限非商业研究使用。"),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "查看许可" })).toHaveAttribute(
    "href",
    /facebookresearch\/loopmap/,
  );
  await engine.selectOption("loopmap");
  await page.getByRole("button", { name: "开始重建" }).click();
  await expect(page.getByText("所选引擎 LoopMap")).toBeVisible();
  await page.getByRole("button", { name: "重试重建" }).click();

  const quality = page.getByRole("region", { name: "重建质量" });
  await expect(quality.getByTitle("实际求解器")).toHaveText(
    "LoopMap + PyCOLMAP",
  );
  await expect(quality.getByText("LoopMap 窗口")).toBeVisible();
  await expect(quality.getByText("1 个", { exact: true })).toBeVisible();
  await expect(quality.getByText("5 次", { exact: true })).toBeVisible();
  await expect(quality.getByText("复用窗口缓存")).toBeVisible();
  await page.goto(path + "/edit");
  await expect(engine).toHaveValue("loopmap");
});

test("移动布局显示 LoopMap 未就绪原因，全景提交自动选择", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let current = project;
  await page.route("**/api/health", (route) =>
    route.fulfill({
      json: {
        cuda: true,
        gpu: "NVIDIA GPU",
        solv3r: true,
        loopmap: false,
        loopmapReason: "未找到 LoopMap 权重。",
      },
    }),
  );
  await page.route(`**${projectApi}`, (route) => {
    if (route.request().method() === "PATCH") {
      expect(route.request().postDataJSON()).toMatchObject({
        mode: "panorama",
      });
      current = { ...current, mode: "panorama" };
    }
    return route.fulfill({ json: current });
  });
  await page.route(`**${projectApi}/jobs`, (route) => {
    const done: Job = {
      id: "panorama-job",
      backend: "auto",
      status: "done",
      stage: "重建完成",
      progress: 100,
    };
    expect(route.request().postDataJSON()).toEqual({
      backend: "auto",
      refine: true,
    });
    current = {
      ...current,
      job: done,
      ready: true,
      report: { registered: 2, total: 2, backend: "旋转单应", warnings: [] },
    };
    return route.fulfill({ json: done });
  });

  await page.goto(path + "/edit");
  const engine = page.getByLabel("重建引擎");
  const loopmap = engine.locator('option[value="loopmap"]');
  await expect(loopmap).toBeDisabled();
  await expect(page.getByText("未找到 LoopMap 权重。")).toBeVisible();
  await engine.selectOption("solv3r");
  await page.getByLabel("拍摄模式").selectOption("panorama");
  await expect(page.getByText("定点全景使用固定中心旋转求解。")).toBeVisible();
  await expect(engine).toHaveValue("auto");
  await expect(loopmap).toBeDisabled();
  await expect(engine.locator('option[value="solv3r"]')).toBeDisabled();
  await page.getByRole("button", { name: "开始重建" }).click();
  await expect(page.getByTitle("实际求解器")).toHaveText("旋转单应");
  await expect(page.getByText("LoopMap 窗口")).toHaveCount(0);
});
