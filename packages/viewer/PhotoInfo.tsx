import { useViewerCopy } from "./locale";
import { memo } from "react";
import { ArrowUpRight, Camera, Info, X } from "lucide-react";
import type { Photo } from "@scene";
import { assetUrl } from "./geometry";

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
  const t = useViewerCopy();
  const info = t.photoInfo;
  const e = photo.exif ?? {};
  const camera = e.model?.toLowerCase().startsWith(e.make?.toLowerCase() ?? "")
    ? e.model
    : [e.make, e.model].filter(Boolean).join(" ");
  const original = !fallback && photo.original && !photo.losslessCopy;
  const mp = (photo.width * photo.height) / 1e6;
  return (
    <aside className="ps-info" aria-label={info.details}>
      <header>
        <h2>
          <Info />
          {t.info}
        </h2>
        <button
          type="button"
          className="ps-tool"
          aria-label={info.close}
          title={info.close}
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
              info.resolution,
              `${photo.width} × ${photo.height} · ${Number(mp.toFixed(mp < 1 ? 2 : 1))} MP`,
            ],
            [
              info.image,
              fallback
                ? "JPEG"
                : [photo.format ?? "JPEG", photo.bytes && size(photo.bytes)]
                    .filter(Boolean)
                    .join(" · "),
            ],
            [
              info.source,
              fallback
                ? info.fallback
                : original
                  ? info.original
                  : photo.losslessCopy
                    ? info.lossless
                    : info.copy,
            ],
          ]}
        />
        <a
          href={assetUrl(baseUrl, (!fallback && photo.original) || photo.src)}
          target="_blank"
          rel="noopener noreferrer"
        >
          {original ? info.openOriginal : info.openFull}
          <ArrowUpRight />
        </a>
        <section>
          <h4>{info.exif}</h4>
          {camera && (
            <strong>
              <Camera />
              {camera}
            </strong>
          )}
          {Object.keys(e).length === 0 && <p>{info.noExif}</p>}
          <Fields
            rows={[
              [info.lens, e.lens],
              [
                info.focalLength,
                e.focalLength ? `${e.focalLength} mm` : undefined,
              ],
              [
                info.equivalentFocalLength,
                e.focal35 ? `${e.focal35} mm` : undefined,
              ],
              [info.aperture, e.aperture ? `ƒ/${e.aperture}` : undefined],
              [info.exposure, e.exposure ? shutter(e.exposure) : undefined],
              [info.iso, e.iso ? `ISO ${e.iso}` : undefined],
              [
                info.exposureBias,
                e.exposureBias != null
                  ? `${e.exposureBias > 0 ? "+" : ""}${Number(e.exposureBias.toFixed(2))} EV`
                  : undefined,
              ],
              [
                info.program,
                e.program != null ? info.programs[e.program] : undefined,
              ],
              [
                info.metering,
                e.metering != null ? info.meteringModes[e.metering] : undefined,
              ],
              [
                info.whiteBalance,
                e.whiteBalance != null
                  ? info.whiteBalanceModes[e.whiteBalance]
                  : undefined,
              ],
              [
                info.flash,
                e.flash != null
                  ? e.flash & 1
                    ? info.flashFired
                    : info.flashOff
                  : undefined,
              ],
            ]}
          />
        </section>
        <section>
          <h4>{info.reconstruction}</h4>
          <Fields
            rows={[
              [
                t.cameraGroup,
                photo.group >= 0 ? t.groupNumber(photo.group) : t.unregistered,
              ],
              [info.neighbors, t.photoCount(photo.neighbors.length)],
              [info.depth, photo.depthSize?.join(" × ")],
            ]}
          />
        </section>
      </div>
    </aside>
  );
});
