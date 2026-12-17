import type { Photo, PhotoExif, SceneManifest } from "@scene";
import { parse } from "exifr";
import type { Input, Progress, Reconstruction, Reply } from "./index";
import { createMatcher } from "./matcher";
import { imagePairs } from "./pairs";
import { createSolver } from "./solver";

function send(message: Reply) {
  self.postMessage(message);
}
function report(stage: Progress["stage"], done: number, total: number) {
  send({ progress: { stage, done, total } });
}

// Only read the calibration and camera fields used by the local viewer.
async function settings(file: File): Promise<PhotoExif> {
  const numeric = {
    focal35: 41989,
    focalLength: 37386,
    iso: 34855,
    aperture: 33437,
    exposure: 33434,
    exposureBias: 37380,
    flash: 37385,
    program: 34850,
    metering: 37383,
    whiteBalance: 41987,
  };
  const text = { make: 271, model: 272, lens: 42036 };
  const values = await parse(file, {
    pick: [...Object.values(numeric), ...Object.values(text), 36867],
    translateKeys: false,
    translateValues: false,
    reviveValues: false,
    gps: false,
  }).catch(() => null);
  const exif: PhotoExif = {};
  if (!values) return exif;
  for (const [key, tag] of Object.entries(numeric)) {
    const value = Number(values[tag]);
    if (Number.isFinite(value) && Math.abs(value) < 1e7)
      Object.assign(exif, { [key]: value });
  }
  for (const [key, tag] of Object.entries(text))
    if (typeof values[tag] === "string")
      Object.assign(exif, { [key]: values[tag].trim().slice(0, 150) });
  if (
    typeof values[36867] === "string" &&
    /^\d{4}:\d\d:\d\d \d\d:\d\d:\d\d$/.test(values[36867])
  )
    exif.capturedAt = values[36867]
      .replace(":", "-")
      .replace(":", "-")
      .replace(" ", "T");
  return exif;
}

function scaled(bitmap: ImageBitmap, side: number) {
  const ratio = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * ratio)),
    h = Math.max(1, Math.round(bitmap.height * ratio));
  const context = new OffscreenCanvas(w, h).getContext("2d", {
    alpha: false,
    willReadFrequently: true,
  });
  if (!context) throw Error("OffscreenCanvas is not supported.");
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, w, h);
  return context;
}

async function run({
  files,
  mode,
  title,
  preference,
  baseUrl,
}: Input): Promise<Reconstruction> {
  const start = performance.now();
  report("loading", 0, 1);
  const solver = await createSolver(baseUrl);
  const matcher = await createMatcher(preference);
  const assets = new Map<string, Blob>();
  const photos: Photo[] = [];
  const descriptors: Uint8Array[] = [];
  const scales: { x: number; y: number }[] = [];
  try {
    report("features", 0, files.length);
    for (const [i, file] of files.entries()) {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: "from-image",
      });
      try {
        const { width, height } = bitmap;
        if (width * height > 64e6 || Math.min(width, height) < 32)
          throw Error("Unsupported image size.");
        const exif = await settings(file);
        const ctx = scaled(bitmap, 1200);
        const w = ctx.canvas.width,
          h = ctx.canvas.height;
        const focal =
          exif.focal35 && exif.focal35 >= 6 && exif.focal35 <= 240
            ? (exif.focal35 * Math.hypot(w, h)) / Math.hypot(36, 24)
            : 0.92 * Math.max(w, h);
        const frame = ctx.getImageData(0, 0, w, h);
        descriptors.push(
          solver.addImage(new Uint8Array(frame.data.buffer), w, h, focal),
        );
        scales.push({ x: width / w, y: height / h });
        const id = "photo-" + String(i + 1).padStart(3, "0");
        const format =
          file.type.split("/")[1]?.toUpperCase() ||
          file.name.split(".").pop()?.toUpperCase() ||
          "JPEG";
        const src =
          "originals/" +
          id +
          "." +
          format.replace(/[^a-z0-9]/gi, "").toLowerCase();
        const thumb = "images/" + id + "-thumb.jpg",
          preview = "images/" + id + "-preview.jpg";
        assets.set(src, file);
        assets.set(
          preview,
          await ctx.canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 }),
        );
        assets.set(
          thumb,
          await scaled(bitmap, 360).canvas.convertToBlob({
            type: "image/jpeg",
            quality: 0.82,
          }),
        );
        photos.push({
          id,
          name: file.name,
          src,
          original: src,
          width,
          height,
          thumb,
          preview,
          format,
          bytes: file.size,
          exif,
          group: -1,
          neighbors: [],
        });
      } finally {
        bitmap.close();
      }
      report("features", i + 1, files.length);
    }
    if (descriptors.filter((d) => d.length >= 32 * 12).length < 2)
      throw Error(
        "Too few features. Choose sharper photos with textured surfaces.",
      );
    const pairs = imagePairs(files.length, mode);
    const beforeMatch = performance.now();
    report("matching", 0, pairs.length);
    let matchedPairs = 0;
    for (const [i, [a, b]] of pairs.entries()) {
      const x = descriptors[a],
        y = descriptors[b];
      if (x.length >= 64 && y.length >= 64) {
        const matches = await matcher.match(x, y);
        if (matches.length >= 16) {
          solver.addPair(a, b, matches);
          matchedPairs++;
        }
      }
      report("matching", i + 1, pairs.length);
    }
    const matchSeconds = (performance.now() - beforeMatch) / 1000;
    if (!matchedPairs)
      throw Error("Not enough overlap. Add photos with common details.");
    report("solving", 0, 1);
    const solved = solver.solve(mode);
    report("packaging", 0, 1);
    const idOf = (i: number) => photos[i].id;
    const groups = new Map<number, number>();
    for (const [i, c] of solved.cameras.entries()) {
      if (!c) continue;
      const photo = photos[i];
      const { x, y } = scales[i];
      const [fx, fy, cx, cy] = c.k;
      photo.k = [fx * x, fy * y, (cx + 0.5) * x - 0.5, (cy + 0.5) * y - 0.5];
      photo.c2w = c.c2w;
      if (c.planeDepth) photo.planeDepth = c.planeDepth;
      photo.group = c.group;
      groups.set(c.group, (groups.get(c.group) ?? 0) + 1);
      photo.neighbors = c.neighbors.map(idOf);
    }
    const clouds = solved.clouds
      .filter((c) => c.points.length > 0)
      .map(({ group, points }) => {
        const src = "geometry/cloud-" + group + ".bin";
        assets.set(src, new Blob([new Float32Array(points)]));
        return { group, src, count: points.length / 6 };
      });
    const path = solved.path.map(idOf);
    const registered = photos.filter((p) => p.group >= 0).length;
    if (!path.length || registered < 2)
      throw Error(
        "Unable to register the photos. Check overlap and camera motion.",
      );
    const scene: SceneManifest = {
      version: 1,
      title,
      mode,
      photos,
      start: path[0],
      highlights: [],
      path,
      loop: solved.loop,
      synthiness:
        Math.round((Math.max(...groups.values()) / photos.length) * 1000) / 10,
      clouds,
      report: {
        ...solved.quality,
        registered,
        total: photos.length,
        groups: groups.size,
        largestGroup: Math.max(...groups.values()),
        matchedPairs,
        backend: matcher.backend === "webgpu" ? "WebGPU + WASM" : "WASM CPU",
        warnings: matcher.reason ? [matcher.reason] : [],
        matchSeconds,
        solveSeconds: (performance.now() - start) / 1000,
        reprojectionMedianPx: solved.medianPx,
        reprojectionP90Px: solved.p90Px,
        points: clouds.reduce((sum, c) => sum + c.count, 0),
        wasmHeapBytes: solver.heapBytes,
      },
    };
    report("packaging", 1, 1);
    return { scene, assets };
  } finally {
    matcher.dispose();
    solver.dispose();
  }
}

self.onmessage = async ({ data }: MessageEvent<Input>) => {
  try {
    send({ result: await run(data) });
  } catch (error) {
    send({ error: error instanceof Error ? error.message : String(error) });
  }
};
