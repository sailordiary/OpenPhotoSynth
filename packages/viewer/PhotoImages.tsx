import { useViewerCopy } from "./locale";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Flag, Star } from "lucide-react";
import type { Photo } from "@scene";
import { assetUrl } from "./geometry";
import type { Edits } from "./types";

export function PhotoImage({
  photo,
  baseUrl,
  preview = false,
  opacity,
  decorative = false,
  onSource,
}: {
  photo: Photo;
  baseUrl: string;
  preview?: boolean;
  opacity?: number;
  decorative?: boolean;
  onSource?: (failedId: string | null) => void;
}) {
  const low = assetUrl(baseUrl, photo.preview || photo.src);
  const fallback = assetUrl(baseUrl, photo.src || photo.preview);
  const full = preview
    ? low
    : photo.original
      ? assetUrl(baseUrl, photo.original)
      : fallback;
  return (
    <div className="ps-image-layer" style={{ opacity }}>
      {!preview && low !== full && <img src={low} alt="" draggable={false} />}
      <img
        src={full}
        alt={decorative ? "" : photo.name}
        draggable={false}
        decoding="async"
        onLoad={(event) => {
          const image = event.currentTarget;
          const placeholder = image.previousElementSibling;
          if (placeholder instanceof HTMLImageElement)
            placeholder.hidden = true;
          if (image.src === full) onSource?.(null);
        }}
        onError={(event) => {
          const image = event.currentTarget;
          if (image.src === low) return;
          if (photo.original && image.src === full) onSource?.(photo.id);
          image.src = image.src === fallback ? low : fallback;
        }}
      />
    </div>
  );
}

export function Thumbnails({
  photos,
  baseUrl,
  active,
  edits,
  select,
  layout,
}: {
  photos: Photo[];
  baseUrl: string;
  active: string;
  edits: Edits;
  select: (id: string) => void;
  layout: "strip" | "highlights";
}) {
  const t = useViewerCopy();
  const current = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const measure = useRef<((selected?: number) => void) | null>(null);
  const windowed = photos.length > 96 && layout !== "highlights";
  const [range, setRange] = useState({
    first: 0,
    end: 64,
    before: 0,
    after: 0,
  });
  // The slider advances every animation frame. Reconcile the filmstrip only
  // when a photo boundary is crossed, not for every virtual camera pose.
  const selectRef = useRef(select);
  selectRef.current = select;
  useLayoutEffect(() => {
    const element = list.current;
    if (!windowed || !element) return;
    const refresh = (selected?: number) => {
      const style = getComputedStyle(element);
      const paddingX =
        parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const gap = parseFloat(style.gap);
      const viewport = element.clientWidth;
      if (viewport <= paddingX) return;
      const step = gap + parseFloat(style.getPropertyValue("--ps-thumb-width"));
      if (selected !== undefined && selected >= 0) {
        const offset = selected * step;
        if (
          offset < element.scrollLeft ||
          offset + step > element.scrollLeft + viewport - paddingX
        ) {
          element.scrollLeft = offset - viewport / 2 + step / 2;
        }
      }
      const offset = element.scrollLeft;
      const first = Math.max(
        0,
        Math.min(photos.length - 1, Math.floor(offset / step) - 5),
      );
      const end = Math.min(
        photos.length,
        Math.ceil((offset + viewport) / step) + 5,
      );
      const next = {
        first,
        end,
        before: Math.max(0, first * step - gap),
        after: Math.max(0, (photos.length - end) * step - gap),
      };
      setRange((last) =>
        last.first === next.first &&
        last.end === next.end &&
        last.before === next.before &&
        last.after === next.after
          ? last
          : next,
      );
    };
    const observer = new ResizeObserver(() => refresh());
    observer.observe(element);
    measure.current = refresh;
    refresh();
    return () => {
      observer.disconnect();
      measure.current = null;
    };
  }, [layout, photos.length, windowed]);
  useEffect(() => {
    if (layout !== "strip") return;
    if (windowed) {
      const selected = photos.findIndex((photo) => photo.id === active);
      // The spacer must be in the DOM before scrolling to a distant photo.
      const request = requestAnimationFrame(() => measure.current?.(selected));
      return () => cancelAnimationFrame(request);
    }
    if (!current.current) return;
    const thumb = current.current;
    const container = thumb.parentElement;
    if (!container) return;
    const childRect = thumb.getBoundingClientRect();
    const parentRect = container.getBoundingClientRect();
    if (
      childRect.right > parentRect.right ||
      childRect.left < parentRect.left
    ) {
      container.scrollLeft +=
        (childRect.left +
          childRect.right -
          parentRect.left -
          parentRect.right) /
        2;
    }
  }, [active, layout, photos, windowed]);
  const spacer = (size: number) =>
    size > 0 && (
      <div
        aria-hidden="true"
        className="ps-thumb-spacer"
        style={{ width: size }}
      />
    );
  return useMemo(
    () => (
      <div
        className={`ps-thumbs ps-thumbs--${layout}`}
        ref={list}
        onScroll={() => measure.current?.()}
        aria-label={layout === "highlights" ? t.highlightPhotos : t.thumbnails}
      >
        {windowed && spacer(range.before)}
        {(windowed ? photos.slice(range.first, range.end) : photos).map(
          (photo) => (
            <button
              type="button"
              key={photo.id}
              ref={photo.id === active ? current : undefined}
              className={`ps-thumb${photo.id === active ? " is-current" : ""}`}
              title={photo.name}
              aria-label={photo.name}
              aria-current={photo.id === active ? "true" : undefined}
              onClick={() => selectRef.current(photo.id)}
            >
              <img
                src={assetUrl(
                  baseUrl,
                  photo.thumb || photo.preview || photo.src,
                )}
                alt=""
                loading="lazy"
                draggable={false}
              />
              <span className="ps-thumb-marks">
                {edits.start === photo.id && <Flag aria-label={t.start} />}
                {edits.highlights.includes(photo.id) && (
                  <Star aria-label={t.highlight} />
                )}
              </span>
              {layout !== "strip" && (
                <span className="ps-thumb-name">{photo.name}</span>
              )}
            </button>
          ),
        )}
        {windowed && spacer(range.after)}
      </div>
    ),
    [photos, baseUrl, active, edits, layout, range, windowed],
  );
}
