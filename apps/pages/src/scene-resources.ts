import type { SceneManifest } from "@scene";
import { registerAssetResolver } from "../../../packages/viewer/assets";

export interface SceneResources {
  scene: SceneManifest;
  baseUrl: string;
  blob: (path: string) => Blob | undefined;
  dispose: () => void;
}

export function sceneResources(
  scene: SceneManifest,
  blob: SceneResources["blob"],
): SceneResources {
  const urls = new Map<string, string>();
  let disposed = false;
  const registration = registerAssetResolver((key) => {
    if (disposed) return undefined;
    const cached = urls.get(key);
    if (cached) return cached;
    try {
      const data = blob(key);
      if (!data) return undefined;
      const url = URL.createObjectURL(data);
      urls.set(key, url);
      return url;
    } catch {
      return undefined;
    }
  });
  return {
    scene,
    baseUrl: registration.baseUrl,
    blob,
    dispose() {
      disposed = true;
      registration.unregister();
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    },
  };
}
