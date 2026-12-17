const megapixels = 64_000_000;
export const photoLimit = 40;
export const photoMinimum = 3;
export const imageByteLimit = 48 * 1024 * 1024;
export const imageInputTypes =
  ".jpg,.jpeg,.png,.webp,.avif,.bmp,image/jpeg,image/png,image/webp,image/avif,image/bmp";

export function imageType(name: string) {
  const suffix = name.toLowerCase().split(".").at(-1);
  if (suffix === "jpg" || suffix === "jpeg") return "image/jpeg";
  if (suffix === "png" || suffix === "webp") return `image/${suffix}`;
}

export function validDimensions(width: number, height: number) {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= 16_384 &&
    height <= 16_384 &&
    width * height <= megapixels
  );
}

export function checkImage(bytes: Uint8Array, type: string) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number, text: string) =>
    [...text].every(
      (char, index) => bytes[offset + index] === char.charCodeAt(0),
    );
  let width = 0;
  let height = 0;
  if (
    type === "image/png" &&
    bytes.length >= 33 &&
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    tag(12, "IHDR")
  ) {
    width = view.getUint32(16);
    height = view.getUint32(20);
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const size = view.getUint32(offset);
      if (tag(offset + 4, "acTL")) throw Error("Animated PNG");
      if (tag(offset + 4, "IDAT")) break;
      offset += size + 12;
    }
  } else if (type === "image/jpeg" && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 8 < bytes.length && bytes[offset++] === 0xff) {
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xda || marker === 0xd9 || offset + 8 > bytes.length)
        break;
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        ![0xc4, 0xc8, 0xcc].includes(marker) &&
        length >= 8
      ) {
        height = view.getUint16(offset + 3);
        width = view.getUint16(offset + 5);
        break;
      }
      offset += length;
    }
  } else if (
    type === "image/webp" &&
    bytes.length >= 30 &&
    tag(0, "RIFF") &&
    tag(8, "WEBP")
  ) {
    if (tag(12, "VP8X")) {
      if (bytes[20] & 2) throw Error("Animated WebP");
      width = 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16);
      height = 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16);
    } else if (tag(12, "VP8L") && bytes[20] === 0x2f) {
      const packed = view.getUint32(21, true);
      width = 1 + (packed & 0x3fff);
      height = 1 + ((packed >> 14) & 0x3fff);
    } else if (
      tag(12, "VP8 ") &&
      bytes[23] === 0x9d &&
      bytes[24] === 1 &&
      bytes[25] === 0x2a
    ) {
      width = view.getUint16(26, true) & 0x3fff;
      height = view.getUint16(28, true) & 0x3fff;
    }
  }
  if (!validDimensions(width, height))
    throw Error("Invalid image dimensions or format");
}

function checkImport(bytes: Uint8Array, name: string) {
  const type = imageType(name);
  if (type) {
    checkImage(bytes, type);
    return type;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = bytes.byteLength;
  const suffix = name.toLowerCase().split(".").at(-1);
  if (suffix === "bmp" && length >= 26 && view.getUint16(0) === 0x424d) {
    const header = view.getUint32(14, true);
    const width =
      header === 12 ? view.getUint16(18, true) : view.getInt32(18, true);
    const height =
      header === 12
        ? view.getUint16(20, true)
        : Math.abs(view.getInt32(22, true));
    if (validDimensions(width, height)) return "image/bmp";
  }
  if (suffix === "avif" && length >= 24 && view.getUint32(4) === 0x66747970) {
    const end = view.getUint32(0);
    let still = false;
    for (let offset = 8; offset + 4 <= Math.min(end, length); offset += 4) {
      if (offset === 12) continue; // The minor version is not a brand.
      const brand = view.getUint32(offset);
      if (brand === 0x61766973) throw Error("Animated AVIF");
      if (brand === 0x61766966) still = true;
    }
    if (still) return "image/avif";
  }
  throw Error("Unsupported image");
}

export interface ImportedPhoto {
  id: string;
  name: string;
  file: File;
  thumbUrl: string;
  width: number;
  height: number;
}

export function jpeg(canvas: HTMLCanvasElement, quality: number) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(Error("Image encoding failed"));
      },
      "image/jpeg",
      quality,
    ),
  );
}

export async function resizePhoto(
  bitmap: ImageBitmap,
  side: number,
  quality: number,
) {
  const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d", {
    alpha: false,
    willReadFrequently: true,
  })!;
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  try {
    return await jpeg(canvas, quality);
  } finally {
    canvas.width = canvas.height = 1;
  }
}

export async function importPhoto(file: File): Promise<ImportedPhoto> {
  if (file.size > imageByteLimit) throw Error("Unsupported image");
  const type = checkImport(new Uint8Array(await file.arrayBuffer()), file.name);
  const original =
    file.type === type
      ? file
      : new File([file], file.name, { type, lastModified: file.lastModified });
  const bitmap = await createImageBitmap(original);
  try {
    if (
      !validDimensions(bitmap.width, bitmap.height) ||
      Math.min(bitmap.width, bitmap.height) < 32
    )
      throw Error("Invalid image dimensions");
    const thumb = await resizePhoto(bitmap, 192, 0.8);
    return {
      id: crypto.randomUUID(),
      name: file.name,
      file: original,
      thumbUrl: URL.createObjectURL(thumb),
      width: bitmap.width,
      height: bitmap.height,
    };
  } finally {
    bitmap.close();
  }
}
