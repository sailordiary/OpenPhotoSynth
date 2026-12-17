import type { Mode, SceneManifest } from "@scene";
export interface Progress {
  stage: "loading" | "features" | "matching" | "solving" | "packaging";
  done: number;
  total: number;
}
export interface Options {
  title: string;
  mode: Mode;
  preference: "auto" | "cpu" | "gpu";
  signal: AbortSignal;
  onProgress: (progress: Progress) => void;
}
export type Input = Pick<Options, "title" | "mode" | "preference"> & {
  files: File[];
  baseUrl: string;
};
export type Reconstruction = {
  scene: SceneManifest;
  assets: Map<string, Blob>;
};
export type Reply =
  { progress: Progress } | { result: Reconstruction } | { error: string };

export function reconstruct(
  files: File[],
  options: Options,
): Promise<Reconstruction> {
  const { signal, mode, preference, title, onProgress } = options;
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    if (files.length < 3 || files.length > 40)
      throw Error("Select 3 to 40 photos.");
    const worker = new Worker(new URL("./worker.ts", import.meta.url), {
      type: "module",
    });
    const cleanup = () => {
      signal.removeEventListener("abort", abort);
      worker.terminate();
    };
    const abort = () => {
      cleanup();
      reject(new DOMException("Cancelled", "AbortError"));
    };
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if ("progress" in data) {
        onProgress(data.progress);
        return;
      }
      cleanup();
      if ("error" in data) reject(Error(data.error));
      else resolve(data.result);
    };
    worker.onerror = (error) => {
      cleanup();
      reject(Error(error.message || "Reconstruction worker failed."));
    };
    worker.onmessageerror = () => {
      cleanup();
      reject(Error("Could not read the worker response."));
    };
    const baseUrl = new URL("./sfm/", document.baseURI).href;
    try {
      worker.postMessage({
        files,
        mode,
        preference,
        title,
        baseUrl,
      } satisfies Input);
    } catch (e) {
      cleanup();
      reject(e);
    }
  });
}
