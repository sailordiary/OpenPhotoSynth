import { memo } from "react";
import { ArrowUpRight, Camera, Info, X } from "lucide-react";
import type { Photo } from "@scene";
import { assetUrl } from "./geometry";

const programs = [
  "未定义",
  "手动",
  "程序自动",
  "光圈优先",
  "快门优先",
  "创意",
  "运动",
  "人像",
  "风景",
];
const metering = ["未知", "平均", "中央重点", "点测光", "多点", "多区", "局部"];

function shutter(seconds: number) {
  const denominator = Math.round(1 / seconds);
  if (seconds < 1 && Math.abs(denominator * seconds - 1) < 0.015)
    return `1/${denominator} s`;
  return `${Number(seconds.toPrecision(4))} s`;
}

function size(bytes: number) {
  return bytes >= 1048576
    ? (bytes / 1048576).toFixed(2) + " MiB"
    : (bytes / 1024).toFixed(1) + " KiB";
}

function Fields({ rows }: { rows: [string, string | undefined][] }) {
  return (
    <dl>
      {rows.map(
        ([label, value]) =>
          value && (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ),
      )}
    </dl>
  );
}

export const PhotoInfo = memo(function PhotoInfo({
  photo,
  baseUrl,
  fallback,
  close,
}: {
  photo: Photo;
  baseUrl: string;
  fallback: boolean;
  close: () => void;
}) {
  const e = photo.exif ?? {};
  const camera = e.model?.toLowerCase().startsWith(e.make?.toLowerCase() ?? "")
    ? e.model
    : [e.make, e.model].filter(Boolean).join(" ");
  const original = !fallback && photo.original && !photo.losslessCopy;
  const mp = (photo.width * photo.height) / 1e6;
  return (
    <aside className="ps-info" aria-label="照片详细信息">
      <header>
        <h2>
          <Info />
          照片信息
        </h2>
        <button
          type="button"
          className="ps-tool"
          aria-label="关闭照片信息"
          title="关闭照片信息"
          onClick={close}
        >
          <X />
        </button>
      </header>
      <div className="ps-info-scroll" key={photo.id}>
        <h3>{photo.name}</h3>
        {e.capturedAt && (
          <time dateTime={e.capturedAt}>{e.capturedAt.replace("T", " ")}</time>
        )}
        <Fields
          rows={[
            [
              "分辨率",
              `${photo.width} × ${photo.height} · ${Number(mp.toFixed(mp < 1 ? 2 : 1))} MP`,
            ],
            [
              "图像",
              fallback
                ? "JPEG"
                : [photo.format ?? "JPEG", photo.bytes && size(photo.bytes)]
                    .filter(Boolean)
                    .join(" · "),
            ],
            [
              "来源",
              fallback
                ? "原图无法加载，显示副本"
                : original
                  ? "上传原图"
                  : photo.losslessCopy
                    ? "无损转换"
                    : "原分辨率副本",
            ],
          ]}
        />
        <a
          href={assetUrl(baseUrl, (!fallback && photo.original) || photo.src)}
          target="_blank"
          rel="noopener noreferrer"
        >
          {original ? "打开原图" : "打开全尺寸图片"}
          <ArrowUpRight />
        </a>
        <section>
          <h4>EXIF 拍摄参数</h4>
          {camera && (
            <strong>
              <Camera />
              {camera}
            </strong>
          )}
          {Object.keys(e).length === 0 && <p>这张照片没有可用的 EXIF 信息。</p>}
          <Fields
            rows={[
              ["镜头", e.lens],
              ["焦距", e.focalLength ? `${e.focalLength} mm` : undefined],
              ["等效焦距", e.focal35 ? `${e.focal35} mm` : undefined],
              ["光圈", e.aperture ? `ƒ/${e.aperture}` : undefined],
              ["快门", e.exposure ? shutter(e.exposure) : undefined],
              ["感光度", e.iso ? `ISO ${e.iso}` : undefined],
              [
                "曝光补偿",
                e.exposureBias != null
                  ? `${e.exposureBias > 0 ? "+" : ""}${Number(e.exposureBias.toFixed(2))} EV`
                  : undefined,
              ],
              ["曝光程序", e.program != null ? programs[e.program] : undefined],
              [
                "测光模式",
                e.metering != null ? metering[e.metering] : undefined,
              ],
              [
                "白平衡",
                e.whiteBalance != null
                  ? ["自动", "手动"][e.whiteBalance]
                  : undefined,
              ],
              [
                "闪光灯",
                e.flash != null
                  ? e.flash & 1
                    ? "已闪光"
                    : "未闪光"
                  : undefined,
              ],
            ]}
          />
        </section>
        <section>
          <h4>三维重建</h4>
          <Fields
            rows={[
              [
                "相机组",
                photo.group >= 0 ? `第 ${photo.group + 1} 组` : "未定位",
              ],
              ["相邻照片", `${photo.neighbors.length} 张`],
              ["深度图", photo.depthSize?.join(" × ")],
            ]}
          />
        </section>
      </div>
    </aside>
  );
});
