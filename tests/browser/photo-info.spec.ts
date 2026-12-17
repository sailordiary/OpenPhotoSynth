import { expect, test } from "@playwright/test";

test("照片信息显示真实拍摄参数，原图失败时标出副本，切图后恢复", async ({
  page,
}) => {
  const photos = ["a", "b"].map((id) => ({
    id,
    name: id + ".jpg",
    width: 3072,
    height: 2304,
    group: -1,
    neighbors: [],
    src: "copy.svg",
    preview: "copy.svg",
    thumb: "copy.svg",
    original: id + "-original.svg",
    exif:
      id === "a"
        ? {
            make: "Canon",
            model: "Canon EOS 40D",
            exposure: 0.005,
            iso: 100,
            capturedAt: "2011-04-22T06:58:14",
            aperture: 10,
            focalLength: 25,
            exposureBias: 0,
          }
        : {},
  }));
  await page.route("**/player.html", (route) =>
    route.fulfill({ path: "dist/player.html", contentType: "text/html" }),
  );
  await page.route("**/scene.json", (route) =>
    route.fulfill({
      json: {
        version: 1,
        mode: "classic",
        title: "相机信息",
        start: "a",
        photos,
        path: [],
        highlights: [],
        clouds: [],
        loop: false,
      },
    }),
  );
  await page.route("**/*.svg", (route) =>
    route.request().url().endsWith("/a-original.svg")
      ? route.abort()
      : route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="225"/>',
        }),
  );
  await page.goto("/player.html");
  const tool = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const panel = page.getByRole("complementary", { name: "照片详细信息" });
  await tool("照片信息").click();
  for (const value of [
    "原图无法加载，显示副本",
    "Canon EOS 40D",
    "2011-04-22 06:58:14",
    "1/200 s",
    "ISO 100",
    "0 EV",
  ]) {
    await expect(panel).toContainText(value);
  }
  await expect(panel.getByRole("link")).toHaveAttribute("href", /copy\.svg$/);
  await tool("下一张").click();
  await expect(panel).toContainText("b.jpg");
  await expect(panel).toContainText("上传原图");
  await expect(panel).toContainText("没有可用的 EXIF");
  await expect(panel).not.toContainText("Canon");
  await expect(panel.getByRole("link")).toHaveAttribute(
    "href",
    /b-original\.svg$/,
  );
  await tool("照片网格").click();
  await expect(panel).toHaveCount(0);
  await expect(tool("照片信息")).toHaveCount(0);
});
