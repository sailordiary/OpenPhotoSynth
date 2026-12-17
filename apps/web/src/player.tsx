import { createRoot } from "react-dom/client";
import { Viewer } from "@viewer";
import type { SceneManifest } from "@scene";

const root = createRoot(document.getElementById("root")!);
async function load() {
  const url = new URL(
    new URLSearchParams(location.search).get("scene") || "./scene.json",
    location.href,
  );
  if (url.origin !== location.origin) throw Error("请选择同一站点中的场景。");
  const response = await fetch(url);
  if (!response.ok) throw Error("无法读取场景文件。");
  const scene: SceneManifest = await response.json();
  if (scene.version !== 1 || !scene.photos.length)
    throw Error("不支持此场景。");
  document.title = `${scene.title} · OpenPhotoSynth`;
  root.render(<Viewer scene={scene} baseUrl={new URL(".", url).href} />);
}
load().catch((error) =>
  root.render(
    <p style={{ padding: 32 }}>
      {location.protocol === "file:"
        ? "请通过静态 HTTP 服务打开作品。"
        : String(error)}
    </p>,
  ),
);
