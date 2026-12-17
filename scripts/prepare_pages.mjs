import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const stage = ".cache/pages-public";
await rm(stage, { recursive: true, force: true });
async function copy(source, relative = source) {
  if (
    !/^[a-zA-Z0-9_./-]+$/.test(relative) ||
    relative.includes("..") ||
    relative.startsWith("/")
  )
    throw Error("Invalid Pages asset path");
  const dest = stage + "/" + relative;
  await mkdir(dirname(dest), { recursive: true });
  await copyFile(source, dest);
}
const manifest = JSON.parse(await readFile("dist/.vite/manifest.json", "utf8"));
const files = new Set(["assets/THIRD_PARTY_LICENSES.md"]);
function collect(key) {
  const item = manifest[key];
  if (files.has(item.file)) return;
  files.add(item.file);
  for (const asset of [...(item.css ?? []), ...(item.assets ?? [])])
    files.add(asset);
  for (const child of [...(item.imports ?? []), ...(item.dynamicImports ?? [])])
    collect(child);
}
collect("player.html");
for (const file of files) await copy("dist/" + file, "player/" + file);
await copy("dist/player.html", "player/index.html");
files.add("index.html");
for (const file of ["NOTICE", "LICENSE", "THIRD_PARTY.md"]) {
  await copy(file);
  const dest = file === "THIRD_PARTY.md" ? "assets/" + file : file;
  await copy(file, "player/" + dest);
  files.add(dest);
}
await writeFile(stage + "/player/files.json", JSON.stringify([...files]));
for (const variant of ["solver", "solver-scalar"])
  for (const ext of ["js", "wasm"]) {
    const name = variant + "." + ext;
    await copy(".cache/web-sfm/out/" + name, "sfm/" + name);
  }
for (const name of ["OpenCV", "zlib", "Emscripten"])
  await copy(
    ".cache/web-sfm/out/" + name + "-LICENSE.txt",
    "sfm/" + name + "-LICENSE.txt",
  );
for (const name of ["exifr", "fflate"])
  await copy(
    "node_modules/" + name + "/LICENSE",
    "sfm/" + name + "-LICENSE.txt",
  );
for (const mode of ["classic", "panorama", "spin", "walk", "wall"]) {
  const base = "demos/" + mode + "/";
  const scene = JSON.parse(
    await readFile("apps/pages/" + base + "scene.json", "utf8"),
  );
  if (scene.mode !== mode || scene.version !== 1 || scene.report.registered < 3)
    throw Error("Invalid demo: " + mode);
  for (const file of new Set([
    "scene.json",
    "cover.webp",
    ...scene.photos.flatMap((p) => [p.src, p.thumb, p.preview]),
    ...scene.clouds.map((c) => c.src),
  ])) {
    await copy("apps/pages/" + base + file, base + file);
  }
}
await copy("docs/opencv-notices.txt", "sfm/opencv-notices.txt");
