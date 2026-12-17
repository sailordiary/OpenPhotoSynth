import { useViewerCopy } from "./locale";
import {
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent, PointerEvent, RefObject } from "react";
import { Flag, Star } from "lucide-react";
import type { Photo } from "@scene";
import { assetUrl } from "./geometry";
import {
  boundGrid,
  gridWindow,
  layoutGrid,
  locate,
  overview,
  pitch,
  zoomGrid,
} from "./grid";
import type { GridLayout, GridPose, Point } from "./grid";

export interface GridController {
  zoom: (factor: number) => void;
  fit: () => void;
  locate: () => void;
}
export interface GridState {
  layout: GridLayout;
  pose: GridPose;
}

interface Props {
  photos: Photo[];
  baseUrl: string;
  active: string;
  edits: { start: string; highlights: string[] };
  select: (id: string, origin?: DOMRect) => void;
  saved: RefObject<GridState | null>;
  controller: RefObject<GridController | null>;
  readout: RefObject<HTMLButtonElement | null>;
}

function midpoint(a: Point, b: Point) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function PhotoGrid({
  photos,
  baseUrl,
  active,
  edits,
  select,
  saved,
  controller,
  readout,
}: Props) {
  const t = useViewerCopy();
  const selectRef = useRef(select);
  selectRef.current = select;
  const surface = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<GridState | null>(null);
  const motion = useRef(0);
  const destination = useRef<{
    pose: GridPose;
    target: GridPose;
    start: number;
  } | null>(null);
  const pointers = useRef(new Map<number, Point>());
  const tap = useRef<{ origin: Point; id?: string } | null>(null);
  const current = useMemo(
    () =>
      Math.max(
        0,
        photos.findIndex((p) => p.id === active),
      ),
    [photos, active],
  );
  const [cursor, setCursor] = useState<number | null>(null);

  function show(layout: GridLayout, pose: GridPose) {
    saved.current = { layout, pose };
    setFrame(saved.current);
    if (readout.current)
      readout.current.textContent = Math.round(pose.scale * 100) + "%";
  }

  function stop() {
    cancelAnimationFrame(motion.current);
    destination.current = null;
  }

  function animate(target: GridPose) {
    const { layout, pose } = saved.current!;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      stop();
      return show(layout, target);
    }
    // Retarget the pending frame. Fast trackpads can send multiple events per frame.
    const pending = destination.current;
    // Start no later than the last frame, even if the latest wheel event arrived
    // after the browser sampled this frame's timestamp.
    const now = performance.now();
    destination.current = {
      pose,
      target,
      start: pending ? Math.max(now - 16, pending.start) : now,
    };
    if (pending) return;
    function tick(now: number) {
      const { pose, target, start } = destination.current!;
      const t = 1 - (1 - Math.min(1, Math.max(0, now - start) / 190)) ** 3;
      if (t >= 1) {
        destination.current = null;
        return show(layout, target);
      }
      const mix = (a: number, b: number) => a + (b - a) * t;
      show(layout, {
        x: mix(pose.x, target.x),
        y: mix(pose.y, target.y),
        scale: mix(pose.scale, target.scale),
      });
      motion.current = requestAnimationFrame(tick);
    }
    motion.current = requestAnimationFrame(tick);
  }

  function zoom(factor: number, anchor?: Point) {
    const { layout, pose } = saved.current!;
    animate(
      zoomGrid(
        layout,
        destination.current?.target ?? pose,
        factor,
        anchor ?? { x: layout.width / 2, y: layout.height / 2 },
      ),
    );
  }

  function focusPhoto(index: number) {
    const { layout, pose } = saved.current!;
    const target = locate(layout, index, Math.max(0.8, pose.scale));
    // Jump across long distances without requesting every intervening thumbnail.
    if (distance(target, pose) > 2 * Math.max(layout.width, layout.height)) {
      stop();
      show(layout, target);
    } else animate(target);
  }

  useImperativeHandle(controller, () => ({
    zoom,
    fit: () => animate(overview(saved.current!.layout)),
    locate: () => focusPhoto(current),
  }));

  // Account for the parent layer's animated scale while switching views.
  function local(event: Point) {
    const node = surface.current!;
    const box = node.getBoundingClientRect();
    return {
      x: ((event.x - box.left) * node.clientWidth) / box.width,
      y: ((event.y - box.top) * node.clientHeight) / box.height,
    };
  }

  useLayoutEffect(() => {
    const node = surface.current!;
    function resize() {
      const { clientWidth: w, clientHeight: h } = node;
      if (!w || !h) return;
      const old = saved.current;
      if (
        old &&
        old.layout.width === w &&
        old.layout.height === h &&
        old.layout.count === photos.length
      ) {
        show(old.layout, old.pose);
        return;
      }
      const layout = layoutGrid(w, h, photos.length, old?.layout.columns);
      stop();
      if (old) {
        const before = { x: old.layout.width / 2, y: old.layout.height / 2 };
        const after = { x: w / 2, y: h / 2 };
        const fitted =
          Math.abs(old.pose.scale - old.layout.fit) < 0.00001 &&
          distance(old.pose, overview(old.layout)) < 1;
        show(
          layout,
          fitted
            ? overview(layout)
            : zoomGrid(layout, old.pose, 1, before, after),
        );
      } else {
        show(
          layout,
          photos.length <= 96
            ? overview(layout)
            : locate(layout, current, Math.max(0.9, layout.fit)),
        );
      }
    }
    function wheel(event: WheelEvent) {
      event.preventDefault();
      event.stopPropagation();
      if (!saved.current || pointers.current.size) return;
      setCursor(null);
      const dy =
        event.deltaY *
        (event.deltaMode === 1
          ? 18
          : event.deltaMode === 2
            ? node.clientHeight
            : 1);
      zoom(
        Math.exp(
          -Math.max(-300, Math.min(300, dy)) * (event.ctrlKey ? 0.009 : 0.0025),
        ),
        local(event),
      );
    }
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    node.addEventListener("wheel", wheel, { passive: false });
    node.focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      node.removeEventListener("wheel", wheel);
      stop();
    };
  }, [photos.length, saved]);

  function down(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !saved.current) return;
    event.preventDefault();
    stop();
    setCursor(null);
    const node = event.currentTarget;
    node.focus({ preventScroll: true });
    node.setPointerCapture(event.pointerId);
    const origin = local(event.nativeEvent);
    pointers.current.set(event.pointerId, origin);
    const id = (event.target as Element).closest<HTMLElement>(
      "[data-grid-photo]",
    )?.dataset.gridPhoto;
    tap.current = pointers.current.size === 1 ? { origin, id } : null;
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const touches = pointers.current;
    const prev = touches.get(event.pointerId);
    if (!prev) return;
    const point = local(event.nativeEvent);
    if (tap.current && distance(tap.current.origin, point) < 5) return;
    tap.current = null;
    touches.set(event.pointerId, point);
    const { layout, pose } = saved.current!;
    if (touches.size === 1) {
      show(
        layout,
        boundGrid(layout, {
          ...pose,
          x: pose.x + point.x - prev.x,
          y: pose.y + point.y - prev.y,
        }),
      );
    } else if (touches.size === 2) {
      const [a, b] = touches.values();
      const other = a === point ? b : a;
      const factor =
        Math.max(1, distance(other, point)) /
        Math.max(1, distance(other, prev));
      show(
        layout,
        zoomGrid(
          layout,
          pose,
          factor,
          midpoint(prev, other),
          midpoint(point, other),
        ),
      );
    }
  }

  function end(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.delete(event.pointerId)) return;
    const candidate = tap.current;
    tap.current = null;
    if (
      event.type !== "pointerup" ||
      !candidate?.id ||
      distance(candidate.origin, local(event.nativeEvent)) >= 5
    )
      return;
    const hit = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-grid-photo]");
    if (hit?.dataset.gridPhoto === candidate.id)
      select(candidate.id, hit.getBoundingClientRect());
  }

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || !frame || !photos.length)
      return;
    const { columns } = frame.layout;
    const index = cursor ?? current;
    const targets: Record<string, number> = {
      Home: 0,
      End: photos.length - 1,
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      ArrowUp: index - columns,
      ArrowDown: index + columns,
    };
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      select(photos[index].id);
    } else if (Object.hasOwn(targets, event.key)) {
      event.preventDefault();
      const next = Math.max(0, Math.min(photos.length - 1, targets[event.key]));
      setCursor(next);
      focusPhoto(next);
    }
  }

  const range = frame && gridWindow(frame.layout, frame.pose);
  const { left, right, top, bottom } = range ?? {
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  };
  const columns = frame?.layout.columns ?? 1;
  const scale = frame?.pose.scale ?? 1;
  const detailed = scale * devicePixelRatio > 1.45;
  const labels = scale >= 0.55;
  // Keep the same nodes throughout a gesture until a new row or column enters.
  const cells = useMemo(() => {
    const items = [];
    for (let row = top; row < bottom; row++)
      for (let col = left; col < right; col++) {
        const index = row * columns + col;
        const photo = photos[index];
        if (!photo) break;
        const thumb = photo.thumb || photo.preview || photo.src;
        const preview = photo.preview || photo.src;
        const start = edits.start === photo.id;
        const highlight = edits.highlights.includes(photo.id);
        items.push(
          <button
            key={photo.id}
            type="button"
            tabIndex={-1}
            data-grid-photo={photo.id}
            aria-label={photo.name}
            aria-current={photo.id === active || undefined}
            className={
              "ps-thumb" +
              (photo.id === active ? " is-current" : "") +
              (index === cursor ? " is-cursor" : "")
            }
            style={{
              left: col * pitch.x + 4,
              top: row * pitch.y + 4,
              width: pitch.x - 8,
              height: pitch.y - 8,
            }}
            onClick={(event) => {
              if (event.detail === 0)
                selectRef.current(
                  photo.id,
                  event.currentTarget.getBoundingClientRect(),
                );
            }}
          >
            <img
              src={assetUrl(baseUrl, thumb)}
              alt=""
              decoding="async"
              draggable={false}
            />
            {detailed && thumb !== preview && (
              <img
                src={assetUrl(baseUrl, preview)}
                alt=""
                decoding="async"
                draggable={false}
                onError={(event) => {
                  event.currentTarget.hidden = true;
                }}
              />
            )}
            {labels && (start || highlight) && (
              <span className="ps-thumb-marks">
                {start && <Flag aria-label={t.start} />}
                {highlight && <Star aria-label={t.highlight} />}
              </span>
            )}
            {labels && <span className="ps-thumb-name">{photo.name}</span>}
          </button>,
        );
      }
    return items;
  }, [
    left,
    right,
    top,
    bottom,
    columns,
    photos,
    baseUrl,
    active,
    cursor,
    edits,
    detailed,
    labels,
  ]);

  return (
    <div
      className="ps-thumbs ps-thumbs--grid"
      ref={surface}
      tabIndex={0}
      role="group"
      aria-label={t.gridHelp}
      data-grid-zoom={scale.toFixed(4)}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={keys}
    >
      {frame && (
        <div
          className="ps-grid-plane"
          style={
            {
              transform: `translate3d(${frame.pose.x}px,${frame.pose.y}px,0) scale(${scale})`,
              "--ps-inverse": 1 / scale,
            } as React.CSSProperties
          }
        >
          {cells}
        </div>
      )}
      {cursor !== null && (
        <span role="status" className="ps-stage-caption">
          {photos[cursor]?.name}
        </span>
      )}
    </div>
  );
}
