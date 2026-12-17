import { expect, test } from "@playwright/test";

test.use({ hasTouch: true, reducedMotion: "reduce" });

test("相邻照片边缘可单击或点按，从边缘拖动不会误选", async ({ page }) => {
  const photos = [0, 1].map((i) => ({
    id: String(i),
    name: i + ".jpg",
    width: 800,
    height: 450,
    group: 0,
    neighbors: [String(1 - i)],
    src: "test.svg",
    preview: "test.svg",
    thumb: "test.svg",
    planeDepth: 4,
    k: [800, 800, 400, 225],
    c2w: [1, 0, 0, i * 0.4, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  }));
  await page.route("**/player.html", (route) =>
    route.fulfill({ path: "dist/player.html", contentType: "text/html" }),
  );
  await page.route("**/scene.json", (route) =>
    route.fulfill({
      json: {
        version: 1,
        mode: "classic",
        title: "单击测试",
        start: "0",
        photos,
        path: ["0", "1"],
        highlights: [],
        clouds: [],
        loop: false,
      },
    }),
  );
  await page.route("**/test.svg", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450"/>',
    }),
  );
  await page.goto("/player.html");
  const stage = page.locator(".ps-stage");
  const area = (await page.locator(".ps-grab-area").boundingBox())!;
  const left = area.x - 3,
    right = area.x + area.width + 3,
    y = area.y + area.height * 0.38;
  await page.mouse.move(right, y);
  await page.mouse.down();
  await page.mouse.move(right - 15, y, { steps: 4 });
  await page.mouse.up();
  await expect(stage).toHaveAttribute("data-photo", "0");
  await page.mouse.click(right, y);
  await expect(stage).toHaveAttribute("data-photo", "1");
  await page.touchscreen.tap(left, y);
  await expect(stage).toHaveAttribute("data-photo", "0");
  await expect(stage).toHaveAttribute("data-zoom", "1.000");
});
