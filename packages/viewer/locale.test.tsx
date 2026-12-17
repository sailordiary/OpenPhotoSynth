import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { SceneManifest } from "@scene";
import { Viewer } from "./index";
import { ViewerCopyContext, viewerCopy } from "./locale";
import { PhotoInfo } from "./PhotoInfo";

const scene: SceneManifest = {
  version: 1,
  title: "My scene",
  mode: "classic",
  start: "a",
  photos: [
    {
      id: "a",
      name: "a.jpg",
      width: 256,
      height: 256,
      group: 0,
      neighbors: [],
      src: "a.jpg",
      preview: "a-preview.jpg",
      thumb: "a-thumbnail.jpg",
      exif: { program: 3, flash: 0 },
    },
    {
      id: "b",
      name: "b.jpg",
      width: 256,
      height: 256,
      group: -1,
      neighbors: [],
      src: "b.jpg",
      preview: "b-preview.jpg",
      thumb: "b-thumbnail.jpg",
    },
  ],
  highlights: [],
  path: [],
  loop: false,
  synthiness: 0,
  clouds: [],
  report: { registered: 0, total: 2, backend: "test", warnings: [] },
};
const baseUrl = "http://127.0.0.1/scene/";

it("keeps the default Chinese viewer labels and supports English labels and groups", () => {
  const desktop = renderToStaticMarkup(
    <Viewer scene={scene} baseUrl={baseUrl} />,
  );
  expect(desktop).toContain('aria-label="照片合成查看器" lang="zh-CN"');
  expect(desktop).toContain('aria-label="照片网格"');
  expect(desktop).toContain("未定位照片 · 1 张");

  const english = renderToStaticMarkup(
    <Viewer scene={scene} baseUrl={baseUrl} locale="en" />,
  );
  expect(english).toContain('aria-label="Photo synthesis viewer" lang="en"');
  expect(english).toContain('aria-label="Photo grid"');
  expect(english).toContain('aria-label="Photo 1 of 2"');
  expect(english).toContain("Unregistered photos · 1 photo");
  expect(english).toContain("My scene");
  expect(english).toContain("a.jpg");
});

it("localizes EXIF fields and enumerated settings through the viewer context", () => {
  const markup = renderToStaticMarkup(
    <ViewerCopyContext.Provider value={viewerCopy.en}>
      <PhotoInfo
        photo={scene.photos[0]}
        baseUrl={baseUrl}
        fallback={false}
        close={() => {}}
      />
    </ViewerCopyContext.Provider>,
  );
  expect(markup).toContain('aria-label="Photo details"');
  expect(markup).toContain(
    "<dt>Exposure program</dt><dd>Aperture priority</dd>",
  );
  expect(markup).toContain("<dt>Flash</dt><dd>Did not fire</dd>");
  expect(markup).toContain("<dt>Neighboring photos</dt><dd>0 photos</dd>");
});
