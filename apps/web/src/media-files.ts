const formats =
  /\.(jpe?g|png|webp|bmp|tiff?|gif|avif|mp4|mov|m4v|avi|mkv|webm|mpeg|mpg|mts)$/i;
const videos = /\.(mp4|mov|m4v|avi|mkv|webm|mpeg|mpg|mts)$/i;
const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export async function droppedFiles(data: DataTransfer) {
  const files = Array.from(data.files);
  const entries = Array.from(data.items).flatMap((item) => {
    const entry = item.kind === "file" ? item.webkitGetAsEntry?.() : null;
    return entry ? [entry] : [];
  });
  if (!entries.some((entry) => entry.isDirectory)) return files;

  async function traverse(
    entry: FileSystemEntry,
  ): Promise<{ file: File; path: string }[]> {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      );
      return [{ file, path: entry.fullPath }];
    }
    const childReader = (entry as FileSystemDirectoryEntry).createReader();
    const result: FileSystemEntry[] = [];
    let batch: FileSystemEntry[];
    do {
      batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        childReader.readEntries(resolve, reject),
      );
      result.push(...batch);
    } while (batch.length > 0);
    return (await Promise.all(result.map(traverse))).flat();
  }
  const traversed = (await Promise.all(entries.map(traverse))).flat();
  return traversed
    .sort((a, b) => collator.compare(a.path, b.path))
    .map((item) => item.file);
}

export function mediaBatches(files: File[]) {
  const result: File[][] = [];
  let batch: File[] = [];
  let bytes = 0;
  for (const file of files) {
    const video = isVideo(file.name);
    if (
      batch.length &&
      (video || batch.length >= 16 || bytes + file.size > 64 * 1024 * 1024)
    ) {
      result.push(batch);
      batch = [];
      bytes = 0;
    }
    if (video) result.push([file]);
    else {
      batch.push(file);
      bytes += file.size;
    }
  }
  if (batch.length) result.push(batch);
  return result;
}

export function isVideo(name: string) {
  return videos.test(name);
}

export function isSupported(file: File) {
  return formats.test(file.name) || file.type.startsWith("image/");
}

export function folderFiles(files: FileList | null) {
  return Array.from(files ?? []).sort((a, b) =>
    collator.compare(a.webkitRelativePath, b.webkitRelativePath),
  );
}
