import { useViewerCopy } from "./locale";
import type { CSSProperties, KeyboardEvent, ReactNode, RefObject } from "react";
import {
  ArrowLeft,
  Box,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Crosshair,
  Flag,
  Focus,
  Grid2X2,
  Image,
  Info,
  Layers3,
  Map as MapIcon,
  Maximize,
  Minimize,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCw,
  Star,
  Zap,
} from "lucide-react";
import type { Photo, SceneManifest } from "@scene";
import type { GridController, GridState } from "./PhotoGrid";
import { Thumbnails } from "./PhotoImages";
import type { Edits, View } from "./types";

const viewOptions = [
  { kind: "photo", Icon: Camera },
  { kind: "grid", Icon: Grid2X2 },
  { kind: "top", Icon: MapIcon },
  { kind: "cloud", Icon: Box },
  { kind: "orbit", Icon: Focus },
] as const;
export function Tool({
  label,
  children,
  pressed,
  onClick,
  disabled,
  className = "",
}: {
  label: string;
  children: ReactNode;
  pressed?: boolean;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`ps-tool${pressed ? " is-active" : ""} ${className}`}
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

interface ToolbarProps {
  active?: Photo;
  title: string;
  mode: SceneManifest["mode"];
  view: View;
  edits: Edits;
  info: boolean;
  marks: boolean;
  preferGpu: boolean;
  full: boolean;
  onExit?: () => void;
  updateEdits?: (next: Edits) => void;
  toggleInfo: () => void;
  toggleMarks: () => void;
  toggleGpu: () => void;
  toggleFullscreen: () => void;
}

export function ViewerToolbar({
  active,
  title,
  mode,
  view,
  edits,
  info,
  marks,
  preferGpu,
  full,
  onExit,
  updateEdits,
  toggleInfo,
  toggleMarks,
  toggleGpu,
  toggleFullscreen,
}: ToolbarProps) {
  const t = useViewerCopy();
  const marked = !!active && edits.highlights.includes(active.id);
  return (
    <header className="ps-topbar">
      <div className="ps-heading">
        {onExit && (
          <Tool label={t.back} onClick={onExit} className="ps-exit">
            <ArrowLeft />
          </Tool>
        )}
        <div className="ps-heading-text">
          <span className="ps-mode">
            <CircleDot />
            {t.modes[mode]}
          </span>
          <h1>{title}</h1>
        </div>
      </div>
      <div className="ps-top-actions">
        {active && updateEdits && (
          <>
            <Tool
              label={edits.start === active.id ? t.currentStart : t.setStart}
              pressed={edits.start === active.id}
              onClick={() => updateEdits({ ...edits, start: active.id })}
            >
              <Flag />
            </Tool>
            <Tool
              label={marked ? t.removeHighlight : t.markHighlight}
              pressed={marked}
              onClick={() =>
                updateEdits({
                  ...edits,
                  highlights: marked
                    ? edits.highlights.filter((id) => id !== active.id)
                    : [...edits.highlights, active.id],
                })
              }
            >
              <Star />
            </Tool>
            <span className="ps-divider" />
          </>
        )}
        {view === "photo" && active && (
          <Tool label={t.info} pressed={info} onClick={toggleInfo}>
            <Info />
          </Tool>
        )}
        <Tool label={t.highlights} pressed={marks} onClick={toggleMarks}>
          <Star />
          <span>{edits.highlights.length}</span>
        </Tool>
        <Tool label={t.gpu} pressed={preferGpu} onClick={toggleGpu}>
          <Zap />
          <span className="ps-gpu-label">GPU</span>
        </Tool>
        <Tool
          label={full ? t.exitFullscreen : t.fullscreen}
          onClick={toggleFullscreen}
        >
          {full ? <Minimize /> : <Maximize />}
        </Tool>
      </div>
    </header>
  );
}

interface FooterProps {
  active?: Photo;
  view: View;
  mode: SceneManifest["mode"];
  guided: boolean;
  closed: boolean;
  limit: number;
  position: number;
  scrub: (position: number) => void;
  snap: () => void;
  routeKeys: (event: KeyboardEvent<HTMLInputElement>) => void;
  strip: boolean;
  toggleStrip: () => void;
  groupPhotos: Photo[];
  baseUrl: string;
  selected: string;
  edits: Edits;
  selectPhoto: (id: string) => void;
  setDisplay: (view: View) => void;
  canStep: (offset: number) => boolean;
  step: (offset: number) => void;
  playing: boolean;
  canPlay: boolean;
  toggleTour: () => void;
  photoNumber: number;
  photoCount: number;
  groups: [number, { photos: Photo[] }][];
  selectGroup: (id: number) => void;
  gridController: RefObject<GridController | null>;
  gridReadout: RefObject<HTMLButtonElement | null>;
  gridState: RefObject<GridState | null>;
  zoom: number;
  zooming: boolean;
  magnify: (factor: number) => void;
  resetZoom: () => void;
}

export function ViewerFooter({
  active,
  view,
  mode,
  guided,
  closed,
  limit,
  position,
  scrub,
  snap,
  routeKeys,
  strip,
  toggleStrip,
  groupPhotos,
  baseUrl,
  selected,
  edits,
  selectPhoto,
  setDisplay,
  canStep,
  step,
  playing,
  canPlay,
  toggleTour,
  photoNumber,
  photoCount,
  groups,
  selectGroup,
  gridController,
  gridReadout,
  gridState,
  zoom,
  zooming,
  magnify,
  resetZoom,
}: FooterProps) {
  const t = useViewerCopy();
  return (
    <footer className="ps-footer">
      {guided && view === "photo" && limit > 0 && (
        <div className="ps-route">
          <div className="ps-route-label">
            {closed ? <RotateCw /> : <CircleDot />}
            <span>{closed ? t.closedRoute : t.route}</span>
          </div>
          <input
            type="range"
            className="ps-route-range"
            aria-label={t.route}
            min={0}
            max={limit}
            step={0.001}
            value={position}
            style={
              {
                "--ps-progress": `${(position * 100) / limit}%`,
              } as CSSProperties
            }
            onChange={(event) => scrub(Number(event.currentTarget.value))}
            onPointerUp={snap}
            onKeyDown={routeKeys}
          />
          <span className="ps-route-end" title={t.gestures[mode]}>
            {t.gestures[mode]}
          </span>
        </div>
      )}
      {strip && view === "photo" && groupPhotos.length > 0 && (
        <Thumbnails
          photos={groupPhotos}
          baseUrl={baseUrl}
          active={selected}
          edits={edits}
          select={selectPhoto}
          layout="strip"
        />
      )}
      <div className="ps-controls">
        <div className="ps-view-options" role="group" aria-label={t.view}>
          {viewOptions.map(({ kind, Icon }) => (
            <Tool
              key={kind}
              label={t.views[kind]}
              pressed={view === kind}
              onClick={() => setDisplay(kind)}
            >
              <Icon />
              <span>{t.views[kind]}</span>
            </Tool>
          ))}
        </div>
        <div className="ps-play-controls" role="group" aria-label={t.tour}>
          <Tool
            label={t.previous}
            disabled={!canStep(-1)}
            onClick={() => step(-1)}
          >
            <ChevronLeft />
          </Tool>
          <Tool
            label={playing ? t.pauseTour : t.playTour}
            pressed={playing}
            disabled={!canPlay}
            onClick={toggleTour}
            className="ps-play"
          >
            {playing ? <Pause /> : <Play />}
          </Tool>
          <Tool label={t.next} disabled={!canStep(1)} onClick={() => step(1)}>
            <ChevronRight />
          </Tool>
          <span
            className="ps-counter"
            aria-label={t.photoPosition(photoNumber, photoCount)}
          >
            {photoNumber} / {photoCount}
          </span>
        </div>
        <div className="ps-secondary-controls">
          {groups.length > 1 && active && (
            <label className="ps-group" title={t.changeGroup}>
              <Layers3 />
              <select
                value={active.group}
                aria-label={t.cameraGroup}
                onChange={(event) =>
                  selectGroup(Number(event.currentTarget.value))
                }
              >
                {groups.map(([id, item]) => (
                  <option key={id} value={id}>
                    {id < 0 ? t.unregisteredPhotos : t.group(id)} ·{" "}
                    {t.photoCount(item.photos.length)}
                  </option>
                ))}
              </select>
              <ChevronDown />
            </label>
          )}
          {view === "grid" && (
            <>
              <Tool
                label={t.locatePhoto}
                onClick={() => gridController.current?.locate()}
              >
                <Crosshair />
              </Tool>
              <span className="ps-divider" />
              <Tool
                label={t.zoomOutGrid}
                onClick={() => gridController.current?.zoom(1 / 1.5)}
              >
                <Minus />
              </Tool>
              <button
                ref={gridReadout}
                className="ps-zoom-level"
                type="button"
                title={`${t.fitGrid} (0)`}
                aria-label={t.fitGrid}
                onClick={() => gridController.current?.fit()}
              >
                {Math.round((gridState.current?.pose.scale ?? 1) * 100)}%
              </button>
              <Tool
                label={t.zoomInGrid}
                onClick={() => gridController.current?.zoom(1.5)}
              >
                <Plus />
              </Tool>
            </>
          )}
          {view === "photo" && (
            <>
              <Tool
                label={strip ? t.hideThumbnails : t.showThumbnails}
                pressed={strip}
                onClick={toggleStrip}
              >
                <Image />
              </Tool>
              <span className="ps-divider" />
              <Tool
                label={t.zoomOut}
                disabled={!zooming}
                onClick={() => magnify(1 / 1.5)}
              >
                <Minus />
              </Tool>
              <button
                className="ps-zoom-level"
                type="button"
                title={t.resetZoom}
                aria-label={t.resetZoom}
                onClick={resetZoom}
              >
                {Math.round(zoom * 100)}%
              </button>
              <Tool
                label={t.zoomIn}
                disabled={!active}
                onClick={() => magnify(1.5)}
              >
                <Plus />
              </Tool>
            </>
          )}
        </div>
      </div>
    </footer>
  );
}
