import { Inflate, strToU8, zip, type Zippable } from "fflate";
import type { Mode, Photo, SceneManifest } from "@scene";
import {
  checkImage,
  imageByteLimit,
  imageType,
  jpeg,
  resizePhoto,
  validDimensions,
} from "./media";
import { sceneResources, type SceneResources } from "./scene-resources";

const mib = 1024 * 1024;
const archiveLimit = 400 * mib;
const unpackedLimit = 768 * mib;
const entryLimit = 24_000;
const modes: Mode[] = ["classic", "panorama", "spin", "walk", "wall"];
const decoder = new TextDecoder("utf-8", { fatal: true });

function invalid(): never {
  throw Error("Invalid or unsupported scene ZIP");
}

function pathIsSafe(path: string) {
  return (
    path.length > 0 &&
    path.length <= 300 &&
    path
      .split("/")
      .every(
        (part) =>
          part.length > 0 &&
          part !== "." &&
          part !== ".." &&
          !/[\\:%?#\u0000-\u001f\u007f]/u.test(part),
      )
  );
}

const crcTable = Uint32Array.from({ length: 256 }, (_, initial) => {
  let code = initial;
  for (let bit = 0; bit < 8; bit++)
    code = (code >>> 1) ^ (code & 1 ? 0xedb88320 : 0);
  return code;
});

function crc(bytes: Uint8Array) {
  let code = 0xffffffff;
  for (const byte of bytes) code = (code >>> 8) ^ crcTable[(code ^ byte) & 255];
  return (code ^ 0xffffffff) >>> 0;
}

// Index the archive once. Decompress only the manifest and the media that the
// viewer actually requests, bounding each DEFLATE stream by its declared size.
function indexZip(bytes: Uint8Array<ArrayBuffer>) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = bytes.length;
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  let end = n - 22;
  const earliest = Math.max(0, end - 65_535);
  while (
    end >= earliest &&
    (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== n)
  )
    end--;
  if (end < earliest || u16(end + 4) || u16(end + 6)) return invalid();
  const count = u16(end + 10);
  let offset = u32(end + 16);
  const centralStart = offset;
  if (
    !count ||
    count !== u16(end + 8) ||
    count > entryLimit ||
    offset + u32(end + 12) !== end
  )
    return invalid();
  const index = new Map<
    string,
    {
      data: number;
      size: number;
      compressed: number;
      method: number;
      checksum: number;
    }
  >();
  const ranges: [number, number][] = [];
  let total = 0;
  for (let entry = 0; entry < count; entry++) {
    if (offset + 46 > end || u32(offset) !== 0x02014b50 || u16(offset + 34))
      return invalid();
    const flags = u16(offset + 8);
    const method = u16(offset + 10);
    const checksum = u32(offset + 16);
    const compressed = u32(offset + 20);
    const size = u32(offset + 24);
    const nameSize = u16(offset + 28);
    const local = u32(offset + 42);
    const next = offset + 46 + nameSize + u16(offset + 30) + u16(offset + 32);
    total += size;
    if (
      next > end ||
      size > imageByteLimit ||
      compressed > imageByteLimit ||
      total > unpackedLimit ||
      flags & ~0x080e ||
      (method !== 0 && method !== 8) ||
      (method === 0 && compressed !== size) ||
      local + 30 > centralStart ||
      u32(local) !== 0x04034b50 ||
      u16(local + 6) !== flags ||
      u16(local + 8) !== method ||
      u16(local + 26) !== nameSize
    )
      return invalid();
    const data = local + 30 + nameSize + u16(local + 28);
    if (data + compressed > centralStart) return invalid();
    const rawName = bytes.subarray(offset + 46, offset + 46 + nameSize);
    if (rawName.some((value, i) => bytes[local + 30 + i] !== value))
      return invalid();
    const name = decoder.decode(rawName);
    const directory = name.endsWith("/");
    if (!pathIsSafe(directory ? name.slice(0, -1) : name) || index.has(name))
      return invalid();
    index.set(name, { data, size, compressed, method, checksum });
    ranges.push([local, data + compressed]);
    offset = next;
  }
  ranges.sort((a, b) => a[0] - b[0]);
  if (
    offset !== end ||
    ranges.some(([from], i) => i > 0 && from < ranges[i - 1][1])
  )
    return invalid();
  return {
    size(path: string) {
      return index.get(path)?.size;
    },
    read(path: string) {
      const record = index.get(path);
      if (!record) return invalid();
      const raw = bytes.subarray(record.data, record.data + record.compressed);
      const data = record.method ? inflateEntry(raw, record.size) : raw;
      if (crc(data) !== record.checksum) return invalid();
      return data;
    },
  };
}

function inflateEntry(raw: Uint8Array, size: number) {
  const output = new Uint8Array(size);
  let written = 0;
  const inflater = new Inflate((data) => {
    if (written + data.byteLength > size) return invalid();
    output.set(data, written);
    written += data.byteLength;
  });
  const chunkSize = 4096;
  for (let i = 0; i < raw.byteLength; i += chunkSize) {
    const end = Math.min(i + chunkSize, raw.byteLength);
    inflater.push(raw.subarray(i, end), end === raw.byteLength);
  }
  if (!raw.byteLength || written !== size) return invalid();
  return output;
}

type RecordValue = Record<string, unknown>;
function object(value: unknown): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return invalid();
  return value as RecordValue;
}
function text(value: unknown, limit = 256): string {
  if (
    typeof value !== "string" ||
    !value.length ||
    value.length > limit ||
    /[\u0000-\u001f\u007f]/u.test(value)
  )
    return invalid();
  return value;
}
function array(value: unknown, limit: number): unknown[] {
  if (!Array.isArray(value) || value.length > limit) return invalid();
  return value;
}
function finite(value: unknown, min = -1e12, max = 1e12) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  )
    return invalid();
  return value;
}
function integer(value: unknown, min: number, max: number) {
  const number = finite(value, min, max);
  return Number.isInteger(number) ? number : invalid();
}
function vector(value: unknown, length: number) {
  const items = array(value, length);
  if (items.length !== length) return invalid();
  return items.map((item) => finite(item));
}

function tilePaths(
  photo: Pick<Photo, "width" | "height" | "maxLevel" | "tiles">,
) {
  const result: {
    path: string;
    x: number;
    y: number;
    width: number;
    height: number;
    z: number;
  }[] = [];
  if (!photo.tiles || photo.maxLevel === undefined) return result;
  for (let z = 0; z <= photo.maxLevel; z++) {
    const divisor = 2 ** (photo.maxLevel - z);
    const width = Math.ceil(photo.width / divisor);
    const height = Math.ceil(photo.height / divisor);
    for (let y = 0; y < Math.ceil(height / 512); y++) {
      for (let x = 0; x < Math.ceil(width / 512); x++) {
        const path = photo.tiles
          .replace("{z}", String(z))
          .replace("{x}", String(x))
          .replace("{y}", String(y));
        result.push({ path, x, y, width, height, z });
      }
    }
  }
  return result;
}

// Build a typed manifest from the known fields. No URL or media type is sourced
// directly from an untrusted manifest or archive entry.
function validateScene(
  value: unknown,
  size: (path: string) => number | undefined,
) {
  const manifest = object(value);
  if (
    manifest.version !== 1 ||
    !modes.includes(manifest.mode as Mode) ||
    typeof manifest.loop !== "boolean"
  )
    return invalid();
  const assets = new Map<string, string>();
  function resource(input: unknown, binaryLength?: number) {
    const path = text(input, 300);
    const mime =
      binaryLength === undefined ? imageType(path) : "application/octet-stream";
    const length = size(path);
    if (
      !pathIsSafe(path) ||
      /[{}]/u.test(path) ||
      !mime ||
      !length ||
      (binaryLength !== undefined &&
        (length !== binaryLength || !path.toLowerCase().endsWith(".bin")))
    )
      return invalid();
    assets.set(path, mime);
    return path;
  }
  const ids = new Set<string>();
  const source = array(manifest.photos, 1000);
  if (!source.length) return invalid();
  for (const value of source) {
    const id = text(object(value).id, 120);
    if (ids.has(id)) return invalid();
    ids.add(id);
  }
  function id(value: unknown) {
    const key = text(value, 120);
    return ids.has(key) ? key : invalid();
  }
  const photos = source.map((value): Photo => {
    const photo = object(value);
    const width = integer(photo.width, 1, 16_384);
    const height = integer(photo.height, 1, 16_384);
    if (!validDimensions(width, height)) return invalid();
    const result: Photo = {
      id: id(photo.id),
      name: text(photo.name, 512),
      width,
      height,
      src: resource(photo.src),
      thumb: resource(photo.thumb),
      preview: resource(photo.preview),
      group: integer(photo.group, -1, 1000),
      neighbors: array(photo.neighbors, 1000).map(id),
    };
    if (photo.original !== undefined)
      result.original = resource(photo.original);
    if (photo.c2w !== undefined || photo.k !== undefined) {
      result.c2w = vector(photo.c2w, 16);
      result.k = vector(photo.k, 4);
      if (result.k[0] <= 0 || result.k[1] <= 0) return invalid();
    }
    if (photo.up !== undefined) result.up = vector(photo.up, 3);
    if (photo.planeDepth !== undefined)
      result.planeDepth = finite(photo.planeDepth, 0);
    if (photo.depth !== undefined || photo.depthSize !== undefined) {
      const [columns, rows] = vector(photo.depthSize, 2).map((n) =>
        integer(n, 2, 1024),
      );
      result.depthSize = [columns, rows];
      result.depth = resource(photo.depth, columns * rows * 4);
    }
    if (photo.tiles !== undefined || photo.maxLevel !== undefined) {
      const tiles = text(photo.tiles, 300);
      if (
        ["{z}", "{x}", "{y}"].some((token) => tiles.split(token).length !== 2)
      )
        return invalid();
      result.tiles = tiles;
      result.maxLevel = integer(photo.maxLevel, 0, 8);
      for (const tile of tilePaths(result)) resource(tile.path);
    }
    if (photo.bytes !== undefined)
      result.bytes = integer(photo.bytes, 1, imageByteLimit);
    if (photo.format !== undefined) result.format = text(photo.format, 32);
    return result;
  });
  const reportData = object(manifest.report);
  const report: SceneManifest["report"] = {
    registered: integer(reportData.registered, 0, 1000),
    total: integer(reportData.total, 1, 1000),
    backend: text(reportData.backend),
    warnings: array(reportData.warnings, 100).map((line) => text(line, 1024)),
  };
  for (const [key, metric] of Object.entries(reportData)) {
    if (
      !Object.hasOwn(report, key) &&
      /^[a-z][a-z\d]{0,63}$/i.test(key) &&
      typeof metric === "number" &&
      Number.isFinite(metric)
    )
      report[key] = metric;
  }
  const scene: SceneManifest = {
    version: 1,
    title: text(manifest.title),
    mode: manifest.mode as Mode,
    photos,
    start: id(manifest.start),
    highlights: array(manifest.highlights, 1000).map(id),
    path: array(manifest.path, 1000).map(id),
    loop: manifest.loop,
    synthiness: finite(manifest.synthiness, 0, 100),
    clouds: array(manifest.clouds, 1000).map((value) => {
      const cloud = object(value);
      const count = integer(cloud.count, 1, 2_000_000);
      return {
        count,
        group: integer(cloud.group, 0, 1000),
        src: resource(cloud.src, count * 24),
      };
    }),
    report,
  };
  if (report.registered > report.total) return invalid();
  return { scene, assets };
}

export async function openArchive(file: Blob): Promise<SceneResources> {
  if (file.size > archiveLimit || file.size < 22) return invalid();
  const index = indexZip(new Uint8Array(await file.arrayBuffer()));
  if ((index.size("scene.json") ?? Infinity) > 2 * mib) return invalid();
  const { scene, assets } = validateScene(
    JSON.parse(decoder.decode(index.read("scene.json"))),
    index.size,
  );
  return sceneResources(scene, (path) => {
    const mime = assets.get(path);
    if (!mime) return undefined;
    const data = index.read(path);
    if (mime.startsWith("image/")) checkImage(data, mime);
    return new Blob([data], { type: mime });
  });
}

export async function exportArchive(
  read: (path: string) => Blob | undefined | Promise<Blob | undefined>,
  scene: SceneManifest,
  progress: (fraction: number) => void,
  signal: AbortSignal,
) {
  const files: Zippable = Object.create(null);
  let total = 0;
  let count = 0;
  async function add(path: string, blob: Blob) {
    total += blob.size;
    if (total > archiveLimit || ++count >= entryLimit)
      throw Error("Archive exceeds size limit");
    files[path] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }];
  }
  const photos: Photo[] = [];
  for (const [i, input] of scene.photos.entries()) {
    signal.throwIfAborted();
    const original =
      (await read(input.original ?? input.src)) ?? (await read(input.src));
    if (!original) throw Error("Missing original image");
    const bitmap = await createImageBitmap(original);
    const target = `images/photo-${i + 1}`;
    const photo: Photo = {
      ...input,
      src: `${target}.jpg`,
      thumb: `${target}-thumb.jpg`,
      preview: `${target}-preview.jpg`,
      tiles: `tiles/photo-${i + 1}/{z}/{x}/{y}.jpg`,
      maxLevel: Math.max(
        0,
        Math.ceil(Math.log2(Math.max(input.width, input.height) / 512)),
      ),
      format: "JPEG",
    };
    delete photo.original;
    delete photo.exif;
    delete photo.losslessCopy;
    try {
      const clean = await resizePhoto(
        bitmap,
        Math.max(input.width, input.height),
        0.94,
      );
      await add(photo.src, clean);
      await add(photo.thumb, await resizePhoto(bitmap, 192, 0.82));
      await add(photo.preview, await resizePhoto(bitmap, 1440, 0.88));
      photo.bytes = clean.size;
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d", {
        alpha: false,
        willReadFrequently: true,
      })!;
      try {
        for (const tile of tilePaths(photo)) {
          signal.throwIfAborted();
          canvas.width = Math.min(512, tile.width - tile.x * 512);
          canvas.height = Math.min(512, tile.height - tile.y * 512);
          context.drawImage(
            bitmap,
            -tile.x * 512,
            -tile.y * 512,
            tile.width,
            tile.height,
          );
          await add(tile.path, await jpeg(canvas, 0.91));
        }
      } finally {
        canvas.width = canvas.height = 1;
      }
    } finally {
      bitmap.close();
    }
    if (input.depth) {
      const depth = await read(input.depth);
      if (!depth) throw Error("Missing scene depth");
      photo.depth = `geometry/depth-${i + 1}.bin`;
      await add(photo.depth, depth);
    }
    photos.push(photo);
    progress(((i + 1) / scene.photos.length) * 0.95);
  }
  const clouds: SceneManifest["clouds"] = [];
  for (const [i, cloud] of scene.clouds.entries()) {
    signal.throwIfAborted();
    const data = await read(cloud.src);
    if (!data) throw Error("Missing scene cloud");
    const src = `geometry/cloud-${i + 1}.bin`;
    await add(src, data);
    clouds.push({ ...cloud, src });
  }
  const playerBase = new URL("./player/", document.baseURI);
  const list = await fetch(new URL("files.json", playerBase), { signal });
  if (!list.ok) throw Error("The standalone player is unavailable");
  const playerFiles: unknown = await list.json();
  if (
    !Array.isArray(playerFiles) ||
    !playerFiles.includes("index.html") ||
    playerFiles.length > 256
  )
    throw Error("Invalid player file list");
  for (const path of playerFiles) {
    if (
      typeof path !== "string" ||
      !pathIsSafe(path) ||
      !(
        path === "index.html" ||
        path === "LICENSE" ||
        path === "NOTICE" ||
        path.startsWith("assets/")
      )
    )
      throw Error("Invalid player file path");
    const asset = await fetch(new URL(path, playerBase), { signal });
    if (!asset.ok) throw Error("The standalone player is incomplete");
    if (path === "index.html") {
      const lang = document.documentElement.lang === "zh-CN" ? "zh-CN" : "en";
      const html = (await asset.text()).replace(
        /(<html\b[^>]*\blang=")[^"]+(")/i,
        `$1${lang}$2`,
      );
      await add(path, new Blob([html], { type: "text/html;charset=utf-8" }));
    } else {
      await add(path, await asset.blob());
    }
  }
  files["scene.json"] = strToU8(JSON.stringify({ ...scene, photos, clouds }));
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    signal.throwIfAborted();
    const stop = zip(files, { level: 0 }, (error, data) => {
      signal.removeEventListener("abort", cancel);
      if (error) reject(error);
      else resolve(data);
    });
    function cancel() {
      stop();
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
  signal.throwIfAborted();
  progress(1);
  return new Blob([new Uint8Array(bytes)], { type: "application/zip" });
}
