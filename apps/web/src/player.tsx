import { createRoot } from "react-dom/client";
import { Viewer, type ViewerLocale } from "@viewer";
import type { SceneManifest } from "@scene";

const params = new URLSearchParams(location.search);
const language = params.get("lang");
const locale: ViewerLocale =
  language === "en" || language === "zh"
    ? language
    : document.documentElement.lang.toLowerCase().startsWith("en")
      ? "en"
      : "zh";
const copy = {
  zh: {
    sameSite: "请选择同一站点中的场景。",
    readFailure: "无法读取场景文件。",
    unsupported: "不支持此场景。",
    localFile: "请通过静态 HTTP 服务打开作品。",
  },
  en: {
    sameSite: "Choose a scene hosted on the same site.",
    readFailure: "Could not read the scene file.",
    unsupported: "This scene is not supported.",
    localFile: "Open this scene through a static HTTP server.",
  },
}[locale];

document.documentElement.lang = locale === "en" ? "en" : "zh-CN";
const root = createRoot(document.getElementById("root")!);

async function load() {
  let url: URL;
  try {
    url = new URL(params.get("scene") || "./scene.json", location.href);
  } catch {
    throw Error(copy.readFailure);
  }
  if (url.origin !== location.origin) throw Error(copy.sameSite);
  let scene: SceneManifest;
  try {
    const response = await fetch(url);
    if (!response.ok) throw Error(copy.readFailure);
    scene = await response.json();
  } catch {
    throw Error(copy.readFailure);
  }
  if (
    scene?.version !== 1 ||
    !Array.isArray(scene.photos) ||
    !scene.photos.length
  )
    throw Error(copy.unsupported);
  document.title = `${scene.title} · OpenPhotoSynth`;
  root.render(
    <Viewer scene={scene} baseUrl={new URL(".", url).href} locale={locale} />,
  );
}

load().catch((error) =>
  root.render(
    <p style={{ padding: 32 }}>
      {location.protocol === "file:"
        ? copy.localFile
        : error instanceof Error
          ? error.message
          : copy.readFailure}
    </p>,
  ),
);
