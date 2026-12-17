import { chromium } from "playwright";
import { createServer } from "vite";
import { resolve } from "node:path";
import { readdir, writeFile, mkdir, copyFile } from "node:fs/promises";

const generate = process.argv.includes("--generate");
const hardware = process.argv.includes("--gpu");
const directory = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
if (generate && !directory)
  throw Error("Supply a reviewed directory of public demo frames");
const root = resolve(directory ?? "apps/pages/demos/classic");
const server = await createServer({
  configFile: "vite.pages.config.ts",
  appType: "custom",
  publicDir: resolve(".cache/pages-public"),
  server: {
    watch: null,
    fs: { allow: [resolve(".")] },
    host: "127.0.0.1",
    port: 8926,
  },
});
server.middlewares.use("/bench/", (_, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end(
    '<base href="/"><link rel="icon" href="data:,"><input type=file multiple>',
  );
});
await server.listen();
let browser;
try {
  browser = await chromium.launch(
    hardware || process.argv.includes("--chrome")
      ? {
          channel: "chrome",
          headless: false,
          args: [
            "--enable-unsafe-webgpu",
            "--ignore-gpu-blocklist",
            "--enable-features=Vulkan",
            "--use-angle=vulkan",
          ],
        }
      : {},
  );
  const page = await browser.newPage();
  page.on("pageerror", (err) => console.error(err));
  page.on("console", (m) => {
    if (m.type() === "error") console.error(m.text());
  });
  await page.goto(server.resolvedUrls.local[0] + "bench/");
  const names = {
    classic: "TUM Office",
    walk: "TUM Office",
    spin: "Turntable",
    panorama: "Sunroom",
    wall: "Gallery",
  };
  for (const mode of generate ? Object.keys(names) : ["classic"]) {
    const source = generate ? resolve(root, mode) : root;
    const files = (await readdir(source))
      .filter((n) => /^[\w-]+\.jpe?g$/i.test(n))
      .sort()
      .map((n) => resolve(source, n));
    for (const count of generate
      ? [files.length]
      : [3, 8, 20, 40].filter((n) => n <= files.length)) {
      await page
        .locator("input")
        .setInputFiles(
          count === 3 && files.length >= 7
            ? [files[0], files[3], files[6]]
            : files.slice(0, count),
        );
      const result = await page
        .evaluate(
          async ({ mode, title, hardware, generate, entrance }) => {
            const { reconstruct } = await import(entrance);
            const { scene, assets } = await reconstruct(
              [...document.querySelector("input").files],
              {
                mode,
                title,
                preference: hardware ? "gpu" : "cpu",
                signal: new AbortController().signal,
                onProgress: () => {},
              },
            );
            const data = {};
            if (generate)
              for (const cloud of scene.clouds) {
                data[cloud.src] = await new Promise((resolve, reject) => {
                  const reader = new FileReader();
                  reader.onload = () => resolve(reader.result.split(",")[1]);
                  reader.onerror = reject;
                  reader.readAsDataURL(assets.get(cloud.src));
                });
              }
            return { scene, data };
          },
          {
            mode,
            entrance: "/@fs" + resolve("packages/browser-sfm/index.ts"),
            title: names[mode],
            hardware,
            generate,
          },
        )
        .catch((error) => {
          console.error(mode, count, error);
          process.exitCode = 1;
        });
      if (!result) continue;
      const { scene, data } = result;
      if (hardware && scene.report.backend !== "WebGPU + WASM")
        throw Error("No hardware WebGPU acceleration");
      console.log(JSON.stringify({ mode, loop: scene.loop, ...scene.report }));
      if (!generate) continue;
      const dest = "apps/pages/demos/" + mode;
      await mkdir(dest + "/geometry", { recursive: true });
      await copyFile(source + "/cover.webp", dest + "/cover.webp");
      for (const [i, p] of scene.photos.entries()) {
        p.src = p.thumb = p.preview = p.name;
        delete p.original;
        delete p.exif;
        await copyFile(files[i], dest + "/" + p.src);
      }
      for (const [name, bytes] of Object.entries(data))
        await writeFile(dest + "/" + name, Buffer.from(bytes, "base64"));
      scene.highlights = scene.path.filter((_, i) => i % 5 === 0);
      if (mode === "classic" && scene.path.includes("photo-016"))
        scene.start = "photo-016";
      await writeFile(
        dest + "/scene.json",
        JSON.stringify(scene, null, 2) + "\n",
      );
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
