import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
import { Crosshair, Image, Star, X } from "lucide-react";
import { PhotoInfo } from "./PhotoInfo";
import { PhotoGrid, type GridController, type GridState } from "./PhotoGrid";
import { assetUrl } from "./geometry";
import { ViewerCopyContext, useViewerCopy, viewerCopy } from "./locale";
import type { Direction } from "./navigation";
import { PointCloud, TopView } from "./Spatial";
import { ViewBridge } from "./ViewBridge";
import { collectionFit, type Grab } from "./Collection";
import { Thumbnails } from "./PhotoImages";
import { PhotoStage } from "./PhotoStage";
import { Tool, ViewerFooter, ViewerToolbar } from "./ViewerControls";
import type { Edits, ViewerProps, View, SpatialView } from "./types";
import { reducedMotion, usePhotoNavigation } from "./usePhotoNavigation";
import { useSceneGeometry } from "./useSceneGeometry";
import { usePhotoGestures } from "./usePhotoGestures";
import "./viewer.css";

export type { ViewerLocale } from "./locale";

const gpuStorage = "photosynth.viewer.gpu";

function readGpuPreference() {
  try {
    return localStorage.getItem(gpuStorage) !== "off";
  } catch {
    return true;
  }
}

function ScenePlayer({
  scene,
  baseUrl,
  locale,
  onExit,
  onChange,
}: ViewerProps) {
  const t = useViewerCopy();
  const [edits, setEdits] = useState<Edits>({
    start: scene.start,
    highlights: scene.highlights,
  });
  useEffect(() => {
    setEdits({ start: scene.start, highlights: scene.highlights });
  }, [scene.start, scene.highlights]);
  const [view, setView] = useState<View>("photo");
  const {
    photos,
    first,
    selected,
    selectedRef,
    guided,
    tour,
    closed,
    limit,
    flight,
    setFlight,
    position,
    positionRef,
    playing,
    setActive,
    syncPosition,
    paintRoute,
    startPlayback,
    stopPlayback,
    motion,
    animate,
    moveRoute,
  } = usePhotoNavigation(scene, edits.highlights, view);
  const [bridge, setBridge] = useState<{
    from: View;
    to: View;
    t: number;
  } | null>(null);
  const lastSpatialBridge = useRef<{ from: SpatialView; to: SpatialView }>(
    null,
  );
  const viewMotion = useRef(0);
  const [grab, setGrab] = useState<Grab | null>(null);
  const grabRef = useRef<Grab | null>(null);
  const pendingDrag = useRef(0);
  const [hovered, setHovered] = useState<string | null>(null);
  const [strip, setStrip] = useState(true);
  const [info, setInfo] = useState(false);
  const [failedOriginal, setFailedOriginal] = useState<string | null>(null);
  const closeInfo = useCallback(() => {
    setInfo(false);
    stage.current?.focus({ preventScroll: true });
  }, []);
  const [marks, setMarks] = useState(false);
  const [full, setFull] = useState(false);
  const [preferGpu, setPreferGpu] = useState(readGpuPreference);
  const shell = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const gridOrigin = useRef<DOMRect | null>(null);
  const gridState = useRef<GridState>(null);
  const gridController = useRef<GridController>(null);
  const gridReadout = useRef<HTMLButtonElement>(null);
  const active = photos.get(selected) ?? photos.get(first);
  const geometry = useSceneGeometry({
    scene,
    baseUrl,
    active,
    guided,
    tour,
    closed,
    flight,
    grab,
  });
  const {
    groups,
    group,
    groupPhotos,
    groupClouds,
    activeCamera,
    neighbors,
    directions,
    collection,
  } = geometry;
  const photoNumber = active ? scene.photos.indexOf(active) + 1 : 0;
  const hoverPhoto = hovered ? photos.get(hovered) : undefined;
  const from = flight && photos.get(flight.from);
  const to = flight && photos.get(flight.to);

  useEffect(
    () => () => {
      cancelAnimationFrame(viewMotion.current);
      cancelAnimationFrame(pendingDrag.current);
    },
    [],
  );

  useEffect(() => {
    const changed = () => setFull(document.fullscreenElement === shell.current);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);

  useEffect(() => {
    if (!active) return;
    const index = tour.indexOf(active.id);
    const adjacent = new Set([
      tour[index + 1],
      tour[index - 1],
      ...active.neighbors.slice(0, 4),
    ]);
    for (const id of adjacent) {
      const photo = photos.get(id);
      if (photo) {
        const image = new window.Image();
        image.src = assetUrl(baseUrl, photo.preview || photo.src);
      }
    }
  }, [active, baseUrl, photos, tour]);

  function switchView(next: View) {
    if (next === view) return;
    cancelAnimationFrame(viewMotion.current);
    if (next === "grid") gridOrigin.current = null;
    if (next !== "photo") setInfo(false);
    setView(next);
    if (reducedMotion()) {
      setBridge(null);
      return;
    }
    if (view !== "grid" && next !== "grid")
      lastSpatialBridge.current = { from: view, to: next };
    const duration = view === "grid" || next === "grid" ? 360 : 820;
    let elapsed = 0;
    let last = performance.now();
    const tick = (now: number) => {
      elapsed += Math.max(0, Math.min(36, now - last));
      last = now;
      const t = Math.min(1, elapsed / duration);
      if (t >= 1) {
        setBridge(null);
        return;
      }
      setBridge({ from: view, to: next, t: t * t * (3 - 2 * t) });
      viewMotion.current = requestAnimationFrame(tick);
    };
    tick(last);
  }

  function stop() {
    cancelAnimationFrame(pendingDrag.current);
    pendingDrag.current = 0;
    setGrab(null);
    grabRef.current = null;
    stopPlayback();
  }

  function selectPhoto(id: string, fly = view === "photo") {
    if (!photos.has(id)) return;
    const previous = selectedRef.current;
    stop();
    resetZoom();
    setHovered(null);
    setMarks(false);
    switchView("photo");
    const done = () => {
      setFlight(null);
      setActive(id);
      syncPosition(id);
    };
    if (id === previous || !fly) {
      done();
      return;
    }
    animate(
      guided ? 520 : 820,
      (t) => setFlight({ from: previous, to: id, t }),
      done,
    );
  }

  function enterGridPhoto(id: string, origin?: DOMRect) {
    const box = stage.current?.getBoundingClientRect();
    if (origin && box)
      gridOrigin.current = new DOMRect(
        origin.x - box.x,
        origin.y - box.y,
        origin.width,
        origin.height,
      );
    stage.current?.focus({ preventScroll: true });
    selectPhoto(id, false);
  }

  function setDisplay(next: View) {
    stop();
    resetZoom();
    setFlight(null);
    setHovered(null);
    setMarks(false);
    switchView(next);
  }

  function updateEdits(next: Edits) {
    setEdits(next);
    onChange?.(next);
  }

  function toggleGpu() {
    const next = !preferGpu;
    setPreferGpu(next);
    try {
      localStorage.setItem(gpuStorage, next ? "on" : "off");
    } catch {
      /* Storage may be unavailable in an embedded player. */
    }
  }

  function toggleFullscreen() {
    if (document.fullscreenElement === shell.current)
      void document.exitFullscreen?.().catch(() => {});
    else void shell.current?.requestFullscreen?.().catch(() => {});
  }

  function toggleTour() {
    if (playing) {
      stop();
      moveRoute(Math.round(positionRef.current), 250);
      return;
    }
    if (tour.length < 2) return;
    stop();
    resetZoom();
    switchView("photo");
    setMarks(false);
    startPlayback();
  }

  function canStep(offset: number) {
    if (!guided) {
      const index = groupPhotos.findIndex((photo) => photo.id === selected);
      return !!groupPhotos[index + offset];
    }
    if (tour.length < 2) return false;
    if (!tour.includes(selected)) return true;
    return closed || (offset > 0 ? position < limit - 0.001 : position > 0.001);
  }

  function step(offset: number) {
    if (!canStep(offset)) return;
    if (!guided) {
      const index = groupPhotos.findIndex(
        (photo) => photo.id === selectedRef.current,
      );
      const target = groupPhotos[index + offset];
      if (target) selectPhoto(target.id);
      return;
    }
    const current = positionRef.current;
    const index = tour.indexOf(selectedRef.current);
    if (index < 0) {
      selectPhoto(tour[offset > 0 ? 0 : tour.length - 1]);
      return;
    }
    stop();
    resetZoom();
    const next =
      offset > 0
        ? Math.floor(current + 0.001) + 1
        : Math.ceil(current - 0.001) - 1;
    moveRoute(next);
  }

  function directionTarget(direction: Direction) {
    if (guided) {
      if (scene.mode === "walk") {
        if (direction === "up" || direction === "forward") return 1;
        if (direction === "down" || direction === "back") return -1;
      }
      if (direction === "left") return -1;
      if (direction === "right") return 1;
      return undefined;
    }
    return (
      directions[direction] ??
      (!activeCamera || !neighbors.length
        ? direction === "left"
          ? -1
          : direction === "right"
            ? 1
            : undefined
        : undefined)
    );
  }

  function travel(direction: Direction) {
    const target = directionTarget(direction);
    if (typeof target === "number") step(target);
    else if (target) selectPhoto(target);
  }

  const gestures = usePhotoGestures({
    stage,
    view,
    transitionFrom: bridge?.from,
    active,
    activeCamera,
    group,
    mode: scene.mode,
    guided,
    collection: !!collection,
    flight,
    grab,
    grabRef,
    marks,
    pendingDrag,
    motion,
    positionRef,
    closed,
    limit,
    routeLength: tour.length,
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
  });

  const {
    zoomStart,
    zoom,
    scrubbing,
    zoomController,
    resetZoom,
    magnify,
    animateZoom,
    onDoubleClick,
    pointerDown,
    pointerMove,
    pointerEnd,
  } = gestures;

  function onKeys(event: KeyboardEvent<HTMLElement>) {
    const keys: Partial<Record<string, Direction>> = {
      ArrowLeft: "left",
      ArrowRight: "right",
      ArrowUp: "up",
      ArrowDown: "down",
      PageUp: "forward",
      PageDown: "back",
    };
    if (event.key === "Escape") {
      if (marks) setMarks(false);
      else if (info) closeInfo();
      else if (zoomStart) resetZoom();
      else if (view !== "photo") setDisplay("photo");
      return;
    }
    if (
      view === "grid" &&
      !marks &&
      !event.ctrlKey &&
      !event.metaKey &&
      event.key.toLowerCase() !== "f"
    ) {
      const grid = gridController.current;
      if (event.key === "+" || event.key === "=") grid?.zoom(1.5);
      else if (event.key === "-") grid?.zoom(1 / 1.5);
      else if (event.key === "0") grid?.fit();
      else return;
      event.preventDefault();
      return;
    }
    if (
      event.target instanceof Element &&
      event.target.closest('input, select, button, [role="button"]')
    )
      return;
    if (keys[event.key] && view === "photo") {
      event.preventDefault();
      if (zoomController.current && zoom > 1.001) {
        const shift = 56;
        zoomController.current.pan(
          event.key === "ArrowLeft"
            ? shift
            : event.key === "ArrowRight"
              ? -shift
              : 0,
          event.key === "ArrowUp"
            ? shift
            : event.key === "ArrowDown"
              ? -shift
              : 0,
        );
      } else travel(keys[event.key]!);
    } else if (event.key === " ") {
      event.preventDefault();
      toggleTour();
    } else if (event.key === "+" || event.key === "=") magnify(1.5);
    else if (event.key === "-") magnify(1 / 1.5);
    else if (event.key === "0") resetZoom();
    else if (event.key.toLowerCase() === "f") toggleFullscreen();
  }

  function routeKeys(event: KeyboardEvent<HTMLInputElement>) {
    const offset =
      event.key === "ArrowRight" || event.key === "ArrowUp"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowDown"
          ? -1
          : 0;
    if (offset) {
      event.preventDefault();
      step(offset);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      stop();
      resetZoom();
      paintRoute(event.key === "Home" ? 0 : tour.length - 1);
    }
  }

  function selectGroup(id: number) {
    const next = groups.find(([groupId]) => groupId === id)?.[1].photos[0];
    if (!next) return;
    if (view === "photo") selectPhoto(next.id, false);
    else {
      stop();
      setActive(next.id);
      setFlight(null);
    }
  }

  const spatial =
    group && active
      ? {
          baseUrl,
          clouds: groupClouds,
          cameras: group.cameras,
          active: active.id,
          scale: group.scale,
          subject: group.subject,
          onSelect: (id: string) => selectPhoto(id, false),
        }
      : null;
  const photoVisible = view === "photo" || bridge?.from === "photo";
  const spatialBridge =
    bridge && bridge.from !== "grid" && bridge.to !== "grid" ? bridge : null;
  const bridgeEndpoints = lastSpatialBridge.current;
  function layerStyle(layer: View): CSSProperties {
    if (!bridge) return {};
    const grid = bridge.from === "grid" || bridge.to === "grid";
    const entering = bridge.to === layer;
    const amount = entering ? bridge.t : 1 - bridge.t;
    // The filmstrip changes stage height immediately. Freeze the outgoing grid so
    // its rows and saved viewport stay put while the selected photo expands.
    if (layer === "grid" && !entering)
      return {
        opacity: amount,
        height: gridState.current?.layout.height,
        pointerEvents: "none",
      };
    const opacity = grid ? amount : Math.max(0, (amount - 0.64) / 0.36);
    return {
      opacity,
      transform: "scale(" + (1 - (1 - amount) * 0.12) + ")",
      pointerEvents: entering ? "auto" : "none",
    };
  }
  // Carry the clicked thumbnail into the single-photo frame while its preview decodes.
  const origin = gridOrigin.current;
  const entry =
    origin && bridge?.from === "grid" && bridge.to === "photo"
      ? 1 - bridge.t
      : 0;
  const fit = collection ? collectionFit : 1;
  return (
    <section
      className="ps-viewer"
      ref={shell}
      onKeyDown={onKeys}
      tabIndex={0}
      aria-label={t.viewer}
      lang={locale === "en" ? "en" : "zh-CN"}
    >
      <ViewerToolbar
        active={active}
        title={scene.title}
        mode={scene.mode}
        view={view}
        edits={edits}
        info={info}
        marks={marks}
        preferGpu={preferGpu}
        full={full}
        onExit={onExit}
        updateEdits={onChange ? updateEdits : undefined}
        toggleGpu={toggleGpu}
        toggleFullscreen={toggleFullscreen}
        toggleInfo={() => {
          setMarks(false);
          setInfo((show) => !show);
          stage.current?.focus({ preventScroll: true });
        }}
        toggleMarks={() => {
          setInfo(false);
          setMarks((show) => !show);
        }}
      />

      <div className="ps-workspace">
        <div
          ref={stage}
          className={`ps-stage ps-stage--${view}${guided ? " ps-stage--guided" : ""}${scrubbing ? " is-scrubbing" : ""}${zoom > 1.001 ? " is-zoomed" : ""}`}
          aria-label={t.stage}
          tabIndex={0}
          data-photo={active?.id}
          data-view={view}
          data-transition={bridge?.to}
          data-target={grab?.target.photo.id}
          data-zoom={zoom.toFixed(3)}
          onDragStartCapture={(event) => event.preventDefault()}
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={pointerEnd}
          onPointerCancel={pointerEnd}
          onLostPointerCapture={(event) => {
            if (event.currentTarget === event.target) pointerEnd(event);
          }}
          onDoubleClick={onDoubleClick}
        >
          {active && (
            <PhotoStage
              active={active}
              baseUrl={baseUrl}
              mode={scene.mode}
              visible={photoVisible}
              inert={view !== "photo"}
              style={layerStyle("photo")}
              geometry={geometry}
              flight={flight}
              from={from}
              to={to}
              grab={grab}
              marks={marks}
              hovered={hovered}
              hoverPhoto={hoverPhoto}
              preferGpu={preferGpu}
              zoom={gestures}
              setHovered={setHovered}
              selectPhoto={selectPhoto}
              reportSource={setFailedOriginal}
              directionTarget={directionTarget}
              canStep={canStep}
              travel={travel}
            />
          )}
          {(view === "grid" || bridge?.from === "grid") && (
            <div className="ps-mode-layer" style={layerStyle("grid")}>
              <PhotoGrid
                photos={scene.photos}
                baseUrl={baseUrl}
                active={selected}
                edits={edits}
                saved={gridState}
                controller={gridController}
                readout={gridReadout}
                select={enterGridPhoto}
              />
            </div>
          )}
          {entry > 0 && origin && active && (
            <img
              className="ps-grid-entry"
              alt=""
              draggable={false}
              src={assetUrl(
                baseUrl,
                active.thumb || active.preview || active.src,
              )}
              style={{
                left: `calc(${50 * (1 - entry)}% + ${(origin.x + origin.width / 2) * entry}px)`,
                top: `calc(${50 * (1 - entry)}% + ${(origin.y + origin.height / 2) * entry}px)`,
                width: `calc(${fit * 100 * (1 - entry)}% + ${origin.width * entry}px)`,
                height: `calc(${fit * 100 * (1 - entry)}% + ${origin.height * entry}px)`,
                opacity: Math.min(1, entry * 2),
              }}
            />
          )}
          {(view === "top" || bridge?.from === "top") && spatial && (
            <div className="ps-mode-layer" style={layerStyle("top")}>
              <TopView {...spatial} />
            </div>
          )}
          {(["cloud", "orbit"] as const).map(
            (mode) =>
              (view === mode || bridge?.from === mode) &&
              spatial && (
                <div
                  key={mode}
                  className="ps-mode-layer"
                  style={layerStyle(mode)}
                >
                  <PointCloud
                    {...spatial}
                    preferGpu={preferGpu}
                    subjectView={mode === "orbit"}
                  />
                </div>
              ),
          )}
          {bridgeEndpoints && spatial && activeCamera && (
            <div
              className={`ps-mode-layer${spatialBridge ? " ps-bridge" : ""}`}
              hidden={!spatialBridge}
              aria-hidden="true"
              style={{
                pointerEvents: "none",
                opacity: spatialBridge
                  ? Math.min(
                      1,
                      spatialBridge.t / 0.3,
                      (1 - spatialBridge.t) / 0.3,
                    )
                  : 0,
              }}
            >
              <ViewBridge
                {...spatial}
                insetPhoto={!!collection}
                {...bridgeEndpoints}
                progress={spatialBridge?.t ?? null}
                preferGpu={preferGpu}
              />
            </div>
          )}
          {!active && (
            <div className="ps-empty">
              <Image />
              <p>{t.noPhotos}</p>
            </div>
          )}
          {view !== "photo" &&
            view !== "grid" &&
            group &&
            group.cameras.length === 0 && (
              <div className="ps-empty">
                <Crosshair />
                <p>{t.noCameraPoses}</p>
              </div>
            )}
          {marks && (
            <aside className="ps-marks" aria-label={t.highlights}>
              <div className="ps-marks-heading">
                <h2>
                  <Star />
                  {t.highlights}
                </h2>
                <Tool label={t.closeHighlights} onClick={() => setMarks(false)}>
                  <X />
                </Tool>
              </div>
              {edits.highlights.some((id) => photos.has(id)) ? (
                <Thumbnails
                  photos={edits.highlights.flatMap((id) =>
                    photos.has(id) ? [photos.get(id)!] : [],
                  )}
                  baseUrl={baseUrl}
                  active={selected}
                  edits={edits}
                  select={selectPhoto}
                  layout="highlights"
                />
              ) : (
                <p>{t.noHighlights}</p>
              )}
            </aside>
          )}
        </div>

        {info && view === "photo" && active && (
          <PhotoInfo
            photo={active}
            baseUrl={baseUrl}
            fallback={active.id === failedOriginal}
            close={closeInfo}
          />
        )}
      </div>

      <ViewerFooter
        active={active}
        view={view}
        mode={scene.mode}
        guided={guided}
        closed={closed}
        limit={limit}
        position={position}
        scrub={(value) => {
          stop();
          resetZoom();
          paintRoute(value);
        }}
        snap={() => moveRoute(Math.round(positionRef.current), 200)}
        routeKeys={routeKeys}
        strip={strip}
        toggleStrip={() => setStrip((show) => !show)}
        groupPhotos={groupPhotos}
        baseUrl={baseUrl}
        selected={selected}
        edits={edits}
        selectPhoto={selectPhoto}
        setDisplay={setDisplay}
        canStep={canStep}
        step={step}
        playing={playing}
        canPlay={tour.length >= 2}
        toggleTour={toggleTour}
        photoNumber={photoNumber}
        photoCount={scene.photos.length}
        groups={groups}
        selectGroup={selectGroup}
        gridController={gridController}
        gridReadout={gridReadout}
        gridState={gridState}
        zoom={zoom}
        zooming={!!zoomStart}
        magnify={magnify}
        resetZoom={() => animateZoom(1)}
      />
    </section>
  );
}

export function Viewer(props: ViewerProps) {
  return (
    <ViewerCopyContext.Provider value={viewerCopy[props.locale ?? "zh"]}>
      <ScenePlayer key={`${props.baseUrl}/${props.scene.mode}`} {...props} />
    </ViewerCopyContext.Provider>
  );
}
