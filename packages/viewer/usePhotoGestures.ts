import { useCallback, useEffect, useRef, useState } from "react";
import type {
  Dispatch,
  MouseEvent,
  PointerEvent,
  RefObject,
  SetStateAction,
} from "react";
import type { Mode, Photo } from "@scene";
import type { ZoomController, ZoomStart } from "./DeepZoom";
import { viewPose, type CalibratedPhoto, type ViewPose } from "./geometry";
import {
  collectionFit,
  supportedGrab,
  landPose,
  planeDistance,
  type Grab,
} from "./Collection";
import { reducedMotion } from "./usePhotoNavigation";
import type { Flight, View } from "./types";

interface Point {
  x: number;
  y: number;
}
interface Drag {
  neighbor?: string;
  start?: ViewPose;
  depth?: number;
  x: number;
  y: number;
  time: number;
  speed: number;
  origin: number;
  moved: boolean;
}

interface GestureOptions {
  stage: RefObject<HTMLDivElement | null>;
  view: View;
  transitionFrom?: View;
  active?: Photo;
  activeCamera?: CalibratedPhoto;
  group?: {
    cameras: CalibratedPhoto[];
    subject: import("three").Vector3;
    scale: number;
  };
  mode: Mode;
  guided: boolean;
  collection: boolean;
  flight: Flight | null;
  grab: Grab | null;
  grabRef: RefObject<Grab | null>;
  marks: boolean;
  pendingDrag: RefObject<number>;
  motion: RefObject<number>;
  positionRef: RefObject<number>;
  closed: boolean;
  limit: number;
  routeLength: number;
  stop: () => void;
  animate: (
    duration: number,
    draw: (t: number) => void,
    done: () => void,
  ) => void;
  paintRoute: (raw: number, continuous?: boolean) => void;
  moveRoute: (target: number, duration?: number) => void;
  selectPhoto: (id: string) => void;
  setActive: (id: string) => void;
  syncPosition: (id: string) => void;
  setGrab: Dispatch<SetStateAction<Grab | null>>;
  setFlight: Dispatch<SetStateAction<Flight | null>>;
  setHovered: Dispatch<SetStateAction<string | null>>;
}

export function usePhotoGestures({
  stage,
  view,
  transitionFrom,
  active,
  activeCamera,
  group,
  mode,
  guided,
  collection,
  flight,
  grab,
  grabRef,
  marks,
  pendingDrag,
  motion,
  positionRef,
  closed,
  limit,
  routeLength,
  stop,
  animate,
  paintRoute,
  moveRoute,
  selectPhoto,
  setActive,
  syncPosition,
  setGrab,
  setFlight,
  setHovered,
}: GestureOptions) {
  const [zoomStart, setZoomStart] = useState<ZoomStart>();
  const [zoom, setZoom] = useState(1);
  const [hardware, setHardware] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const zoomController = useRef<ZoomController>(null);
  const pointers = useRef(new Map<number, Point>());
  const drag = useRef<Drag | null>(null);
  const pinch = useRef(false);
  const lastDragRelease = useRef(-Infinity);

  const dragTarget = useRef(0);
  const zoomStatus = useCallback((factor: number, gpu: boolean) => {
    setZoom(factor);
    setHardware(gpu);
  }, []);

  function resetZoom() {
    setZoomStart(undefined);
    setZoom(1);
    setHardware(false);
  }

  function magnify(factor: number, point?: Point) {
    if (!stage.current || !active || view !== "photo" || factor === 1) return;
    const cursor = point ?? {
      x: stage.current.clientWidth / 2,
      y: stage.current.clientHeight / 2,
    };
    const engine = zoomController.current;
    if (engine) {
      engine.magnify(factor, cursor);
      if (engine.zoom < 1.001 && !pinch.current) resetZoom();
    } else if (factor > 1) {
      stop();
      setFlight(null);
      setHovered(null);
      setZoom(factor);
      setZoomStart({ ...cursor, factor });
    }
  }

  const wheelHandler = useRef<(event: WheelEvent) => void>(() => {});
  wheelHandler.current = (event) => {
    if (
      view !== "photo" ||
      !active ||
      (event.target instanceof Element && event.target.closest("button, input"))
    )
      return;
    event.preventDefault();
    const box = stage.current?.getBoundingClientRect();
    if (!box) return;
    const delta =
      event.deltaY *
      (event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? box.height : 1);
    magnify(Math.exp(-Math.max(-160, Math.min(160, delta)) * 0.0035), {
      x: event.clientX - box.left,
      y: event.clientY - box.top,
    });
  };
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const listen = (event: WheelEvent) => wheelHandler.current(event);
    element.addEventListener("wheel", listen, { passive: false });
    return () => element.removeEventListener("wheel", listen);
  }, []);

  function animateZoom(target: number, point?: Point) {
    if (!stage.current || view !== "photo") return;
    const anchor = point ?? {
      x: stage.current.clientWidth / 2,
      y: stage.current.clientHeight / 2,
    };
    const start = zoomController.current?.zoom ?? 1;
    const set = (t: number) => {
      const desired = start * Math.pow(target / start, t);
      const engine = zoomController.current;
      if (engine) engine.magnify(desired / engine.zoom, anchor);
      else if (desired > 1) magnify(desired, anchor);
    };
    stop();
    animate(340, set, () => {
      if (target <= 1) resetZoom();
      else set(1);
    });
  }

  function onDoubleClick(event: MouseEvent<HTMLDivElement>) {
    if (
      transitionFrom === "grid" ||
      performance.now() - lastDragRelease.current < 220
    )
      return;
    if (
      event.target instanceof Element &&
      event.target.closest('button:not(.ps-ghost), input, [role="button"]')
    )
      return;
    if (view !== "photo") return;
    if (
      flight ||
      grab ||
      document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest(".ps-ghost")
    )
      return;
    const box = event.currentTarget.getBoundingClientRect();
    const point = { x: event.clientX - box.left, y: event.clientY - box.top };
    animateZoom(zoom > 1.001 ? 1 : 2.35, point);
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (
      view !== "photo" ||
      event.button !== 0 ||
      (event.target instanceof Element &&
        event.target.closest('button:not(.ps-ghost), input, [role="button"]'))
    )
      return;
    event.preventDefault();
    if (event.pointerType === "mouse" && pointers.current.size) {
      pointers.current.clear();
      pinch.current = false;
    }
    event.currentTarget.focus({ preventScroll: true });
    if (!guided && !collection && !zoomStart && event.pointerType === "mouse")
      return;
    const point = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, point);
    event.currentTarget.setPointerCapture(event.pointerId);
    if (pointers.current.size === 1) {
      const start =
        grabRef.current?.pose ??
        (activeCamera ? viewPose(activeCamera) : undefined);
      const depth =
        activeCamera && group
          ? planeDistance(activeCamera, group.subject, group.scale)
          : 1;
      // Touch browsers may retarget a tap on a narrow photo border to the
      // adjoining grab area. Use the actual contact point at both ends.
      const neighbor =
        collection && !zoomStart && !flight && !grab && !marks
          ? document
              .elementFromPoint(point.x, point.y)
              ?.closest<HTMLElement>(".ps-ghost")?.dataset.camera
          : undefined;
      drag.current = {
        ...point,
        time: event.timeStamp,
        speed: 0,
        origin: positionRef.current,
        moved: false,
        start,
        depth,
        neighbor,
      };
    } else {
      stop();
      pinch.current = true;
      drag.current = null;
      setScrubbing(false);
    }
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const before = pointers.current.get(event.pointerId);
    if (!before) return;
    const point = { x: event.clientX, y: event.clientY };
    const other = [...pointers.current.entries()].find(
      ([id]) => id !== event.pointerId,
    )?.[1];
    pointers.current.set(event.pointerId, point);
    const dx = point.x - before.x;
    const dy = point.y - before.y;
    const engine = zoomController.current;
    if (other) {
      const box = event.currentTarget.getBoundingClientRect();
      const priorGap = Math.max(
        1,
        Math.hypot(before.x - other.x, before.y - other.y),
      );
      const gap = Math.hypot(point.x - other.x, point.y - other.y);
      engine?.pan(dx / 2, dy / 2);
      magnify(gap / priorGap, {
        x: (point.x + other.x) / 2 - box.left,
        y: (point.y + other.y) / 2 - box.top,
      });
      return;
    }
    if (engine && engine.zoom > 1.001) {
      cancelAnimationFrame(motion.current);
      engine.pan(dx, dy);
      return;
    }
    const current = drag.current;
    if (!current || pinch.current) return;
    if (!guided) {
      if (!collection || !group || !current.start || !current.depth) return;
      const x = point.x - current.x,
        y = point.y - current.y;
      const pixels = Math.hypot(x, y);
      if (!current.moved && pixels < 4) return;
      if (!current.moved) {
        stop();
        setFlight(null);
        current.moved = true;
        setHovered(null);
        setScrubbing(true);
      }
      const w = event.currentTarget.clientWidth,
        h = event.currentTarget.clientHeight;
      const dx = x / (collectionFit * Math.min(w, h * current.start.aspect));
      const dy = y / (collectionFit * Math.min(h, w / current.start.aspect));
      const { pose, target } = supportedGrab(
        current.start,
        dx,
        dy,
        current.depth,
        group.cameras,
      );
      const amount = Math.min(1, pixels / 110);
      grabRef.current = { pose, target, amount, landing: 0 };
      if (!pendingDrag.current)
        pendingDrag.current = requestAnimationFrame(() => {
          pendingDrag.current = 0;
          setGrab(grabRef.current);
        });
      return;
    }
    if (routeLength < 2) return;
    const vertical = mode === "walk";
    const delta = vertical ? current.y - point.y : current.x - point.x;
    if (!current.moved && Math.abs(delta) < 6) return;
    if (!current.moved) {
      stop();
      resetZoom();
      setHovered(null);
      setScrubbing(true);
      current.moved = true;
    }
    const unit = Math.max(
      105,
      (vertical
        ? event.currentTarget.clientHeight
        : event.currentTarget.clientWidth) * 0.28,
    );
    const change = vertical ? -dy : -dx;
    const dt = Math.max(8, event.timeStamp - current.time);
    current.speed = current.speed * 0.45 + (change / unit / dt) * 0.55;
    current.time = event.timeStamp;
    // Coalesce pointer events and low-pass irregular input at display cadence.
    const requested = current.origin + delta / unit;
    dragTarget.current = closed
      ? requested
      : Math.min(limit, Math.max(0, requested));
    if (!pendingDrag.current) {
      let last = performance.now() - 16;
      const update = (now: number) => {
        const destination = dragTarget.current;
        const dt = Math.min(50, Math.max(4, now - last));
        last = now;
        let delta = destination - positionRef.current;
        if (closed) delta -= Math.round(delta / routeLength) * routeLength;
        paintRoute(
          positionRef.current + delta * (1 - Math.exp(-dt / 28)),
          true,
        );
        pendingDrag.current =
          Math.abs(delta) > 0.001 ? requestAnimationFrame(update) : 0;
      };
      pendingDrag.current = requestAnimationFrame(update);
    }
  }

  function pointerEnd(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.delete(event.pointerId)) return;
    if (pointers.current.size) return;
    const current = drag.current;
    drag.current = null;
    if (pinch.current) {
      lastDragRelease.current = performance.now();
      pinch.current = false;
      if ((zoomController.current?.zoom ?? 1) < 1.001) resetZoom();
      return;
    }
    if (!current?.moved) {
      // Stage capture retargets clicks. A tap must begin and end on the same exposed photo.
      if (
        event.type === "pointerup" &&
        current?.neighbor &&
        !zoomStart &&
        view === "photo" &&
        Math.hypot(event.clientX - current.x, event.clientY - current.y) < 4
      ) {
        const hit = document
          .elementFromPoint(event.clientX, event.clientY)
          ?.closest<HTMLElement>(".ps-ghost");
        if (hit?.dataset.camera === current.neighbor)
          selectPhoto(current.neighbor);
      }
      return;
    }
    lastDragRelease.current = performance.now();
    setScrubbing(false);
    cancelAnimationFrame(pendingDrag.current);
    pendingDrag.current = 0;
    if (!guided) {
      const g = grabRef.current;
      if (!g) return;
      const finish = () => {
        setActive(g.target.photo.id);
        syncPosition(g.target.photo.id);
        grabRef.current = null;
        setGrab(null);
      };
      animate(
        470,
        (t) => {
          grabRef.current = {
            pose: landPose(g.pose, g.target, t),
            target: g.target,
            amount: g.amount * (1 - t),
            landing: t,
          };
          setGrab(grabRef.current);
        },
        finish,
      );
      return;
    }
    let velocity =
      event.type === "pointerup" && event.timeStamp - current.time < 100
        ? Math.max(-0.014, Math.min(0.014, current.speed))
        : 0;
    let value = positionRef.current;
    let carry = dragTarget.current - value;
    if (closed) carry -= Math.round(carry / routeLength) * routeLength;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.max(0, Math.min(35, now - last));
      last = now;
      const follow = carry * (1 - Math.exp(-dt / 28));
      carry -= follow;
      value += velocity * dt + follow;
      velocity *= Math.exp(-dt / 145);
      if (
        (Math.abs(velocity) < 0.00033 && Math.abs(carry) < 0.006) ||
        (!closed && (value <= 0 || value >= limit))
      ) {
        moveRoute(Math.round(value), 260);
        return;
      }
      paintRoute(value, true);
      if (closed) value = positionRef.current;
      motion.current = requestAnimationFrame(tick);
    };
    if (reducedMotion()) paintRoute(Math.round(value));
    else motion.current = requestAnimationFrame(tick);
  }

  return {
    zoomStart,
    zoom,
    hardware,
    scrubbing,
    zoomController,
    zoomStatus,
    resetZoom,
    magnify,
    animateZoom,
    onDoubleClick,
    pointerDown,
    pointerMove,
    pointerEnd,
  };
}
