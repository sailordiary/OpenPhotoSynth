import { expect, test, type Page } from "@playwright/test";

const grid = (page: Page) => page.locator(".ps-thumbs--grid");
const stage = (page: Page) => page.locator(".ps-stage");
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const scale = async (page: Page) =>
  Number(await grid(page).getAttribute("data-grid-zoom"));

async function openGrid(page: Page) {
  await button(page, "照片网格").click();
  await expect(grid(page)).toBeVisible();
  await expect(stage(page)).not.toHaveAttribute("data-transition", /./);
}

test.beforeEach(async ({ page }) => {
  const image =
    'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="green"/></svg>';
  const photos = Array.from({ length: 39 }, (_, i) => ({
    id: String(i),
    name: "照片 " + i,
    width: 600,
    height: 400,
    group: -1,
    neighbors: [],
    src: image,
    thumb: image,
    preview: image,
  }));
  await page.route("**/player.html", (route) =>
    route.fulfill({ path: "dist/player.html", contentType: "text/html" }),
  );
  await page.route("**/scene.json", (route) =>
    route.fulfill({
      json: {
        version: 1,
        mode: "classic",
        title: "网格测试",
        start: "0",
        photos,
        path: [],
        highlights: [],
        clouds: [],
        loop: false,
      },
    }),
  );
  await page.goto("/player.html");
  await openGrid(page);
});

test("网格围绕光标连续缩放，拖动不误选，单击后可返回原位", async ({ page }) => {
  const photo = grid(page).locator('[data-grid-photo="10"]');
  const rect = (await photo.boundingBox())!;
  const x = Math.round(rect.x + rect.width * 0.3),
    y = Math.round(rect.y + rect.height * 0.7);
  const initial = await scale(page);
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, -140);
  await expect.poll(() => scale(page)).toBeCloseTo(initial * Math.exp(0.35), 3);
  const after = (await photo.boundingBox())!;
  expect(
    Math.abs(after.x + (after.width * (x - rect.x)) / rect.width - x),
  ).toBeLessThan(1);
  expect(
    Math.abs(after.y + (after.height * (y - rect.y)) / rect.height - y),
  ).toBeLessThan(1);
  await page.mouse.down();
  await page.mouse.move(x + 127, y + 63, { steps: 8 });
  await page.mouse.up();
  await expect(stage(page)).toHaveAttribute("data-view", "grid");
  const moved = (await photo.boundingBox())!;
  expect(moved.x - after.x).toBeCloseTo(127, 0);
  expect(moved.y - after.y).toBeCloseTo(63, 0);
  await page.mouse.click(x + 127, y + 63);
  await expect(stage(page)).toHaveAttribute("data-view", "photo");
  await expect(stage(page)).toHaveAttribute("data-photo", "10");
  await expect(stage(page)).toHaveAttribute("data-zoom", "1.000");
  await expect(grid(page)).toHaveCount(0);
  await openGrid(page);
  const restored = (await photo.boundingBox())!;
  expect(restored.x).toBeCloseTo(moved.x, 0);
  expect(restored.y).toBeCloseTo(moved.y, 0);
  expect(restored.width).toBeCloseTo(moved.width, 0);
  await button(page, "显示全部照片").click();
  await expect.poll(() => scale(page)).toBeCloseTo(initial, 3);
  await grid(page).press("End");
  await grid(page).press("ArrowLeft");
  await grid(page).press("Enter");
  await expect(stage(page)).toHaveAttribute("data-photo", "37");
});

test.describe("触屏照片网格", () => {
  test.use({
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  test("双指缩放后能继续单指平移和点选", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    // CDP touchEnd identifies the lifted finger. Keep finger 0 down for the pan.
    const send = (
      type: "touchStart" | "touchMove" | "touchEnd",
      ...points: number[]
    ) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: points.map((x, id) => ({
          id: type === "touchEnd" ? 1 : id,
          x,
          y: 355,
        })),
      });
    const initial = await scale(page);
    await send("touchStart", 145, 245);
    await send("touchMove", 100, 290);
    await expect.poll(() => scale(page)).toBeCloseTo(initial * 1.9, 3);
    await send("touchEnd", 290);
    const plane = grid(page).locator(".ps-grid-plane");
    const x = (await plane.boundingBox())!.x;
    await send("touchMove", 152);
    await send("touchEnd");
    await expect(stage(page)).toHaveAttribute("data-view", "grid");
    await expect
      .poll(async () => (await plane.boundingBox())!.x - x)
      .toBeCloseTo(52, 0);
    await button(page, "显示全部照片").tap();
    await expect.poll(() => scale(page)).toBeCloseTo(initial, 3);
    await grid(page).locator('[data-grid-photo="21"]').tap();
    await expect(stage(page)).toHaveAttribute("data-view", "photo");
    await expect(stage(page)).toHaveAttribute("data-photo", "21");
  });
});
