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

const modes: Record<SceneManifest["mode"], string> = {
  classic: "自由探索",
  panorama: "定点全景",
  spin: "环绕物体",
  walk: "沿路漫游",
  wall: "平行扫拍",
};
const gestures: Record<SceneManifest["mode"], string> = {
  classic: "选择白色边框，探索相邻视角",
  panorama: "向左或向右拖动，转动视野",
  spin: "向左或向右拖动，环绕主体",
  walk: "向上或向下拖动，沿路线前进或后退",
  wall: "向左或向右拖动，沿墙面移动",
};
const viewOptions = [
  { kind: "photo", label: "照片", Icon: Camera },
  { kind: "grid", label: "照片网格", Icon: Grid2X2 },
  { kind: "top", label: "俯视图", Icon: MapIcon },
  { kind: "cloud", label: "点云", Icon: Box },
  { kind: "orbit", label: "绕主体", Icon: Focus },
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
  const marked = !!active && edits.highlights.includes(active.id);
  return (
    <header className="ps-topbar">
      <div className="ps-heading">
        {onExit && (
          <Tool label="返回" onClick={onExit} className="ps-exit">
            <ArrowLeft />
          </Tool>
        )}
        <div className="ps-heading-text">
          <span className="ps-mode">
            <CircleDot />
            {modes[mode]}
          </span>
          <h1>{title}</h1>
        </div>
      </div>
      <div className="ps-top-actions">
        {active && updateEdits && (
          <>
            <Tool
              label={edits.start === active.id ? "当前照片是起点" : "设为起点"}
              pressed={edits.start === active.id}
              onClick={() => updateEdits({ ...edits, start: active.id })}
            >
              <Flag />
            </Tool>
            <Tool
              label={marked ? "取消亮点" : "标记亮点"}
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
          <Tool label="照片信息" pressed={info} onClick={toggleInfo}>
            <Info />
          </Tool>
        )}
        <Tool label="亮点" pressed={marks} onClick={toggleMarks}>
          <Star />
          <span>{edits.highlights.length}</span>
        </Tool>
        <Tool label="GPU 加速" pressed={preferGpu} onClick={toggleGpu}>
          <Zap />
          <span className="ps-gpu-label">GPU</span>
        </Tool>
        <Tool label={full ? "退出全屏" : "全屏"} onClick={toggleFullscreen}>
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
  const groupName = (id: number) =>
    id < 0 ? "未定位照片" : `相机组 ${id + 1}`;
  return (
    <footer className="ps-footer">
      {guided && view === "photo" && limit > 0 && (
        <div className="ps-route">
          <div className="ps-route-label">
            {closed ? <RotateCw /> : <CircleDot />}
            <span>{closed ? "闭合路线" : "浏览路线"}</span>
          </div>
          <input
            type="range"
            className="ps-route-range"
            aria-label="浏览路线"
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
          <span className="ps-route-end" title={gestures[mode]}>
            {gestures[mode]}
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
        <div className="ps-view-options" role="group" aria-label="视图">
          {viewOptions.map(({ kind, label, Icon }) => (
            <Tool
              key={kind}
              label={label}
              pressed={view === kind}
              onClick={() => setDisplay(kind)}
            >
              <Icon />
              <span>{label}</span>
            </Tool>
          ))}
        </div>
        <div className="ps-play-controls" role="group" aria-label="导览">
          <Tool label="上一张" disabled={!canStep(-1)} onClick={() => step(-1)}>
            <ChevronLeft />
          </Tool>
          <Tool
            label={playing ? "暂停导览" : "播放导览"}
            pressed={playing}
            disabled={!canPlay}
            onClick={toggleTour}
            className="ps-play"
          >
            {playing ? <Pause /> : <Play />}
          </Tool>
          <Tool label="下一张" disabled={!canStep(1)} onClick={() => step(1)}>
            <ChevronRight />
          </Tool>
          <span
            className="ps-counter"
            aria-label={`第 ${photoNumber} 张，共 ${photoCount} 张`}
          >
            {photoNumber} / {photoCount}
          </span>
        </div>
        <div className="ps-secondary-controls">
          {groups.length > 1 && active && (
            <label className="ps-group" title="切换相机组">
              <Layers3 />
              <select
                value={active.group}
                aria-label="相机组"
                onChange={(event) =>
                  selectGroup(Number(event.currentTarget.value))
                }
              >
                {groups.map(([id, item]) => (
                  <option key={id} value={id}>
                    {groupName(id)} · {item.photos.length} 张
                  </option>
                ))}
              </select>
              <ChevronDown />
            </label>
          )}
          {view === "grid" && (
            <>
              <Tool
                label="定位当前照片"
                onClick={() => gridController.current?.locate()}
              >
                <Crosshair />
              </Tool>
              <span className="ps-divider" />
              <Tool
                label="缩小网格"
                onClick={() => gridController.current?.zoom(1 / 1.5)}
              >
                <Minus />
              </Tool>
              <button
                ref={gridReadout}
                className="ps-zoom-level"
                type="button"
                title="显示全部照片 (0)"
                aria-label="显示全部照片"
                onClick={() => gridController.current?.fit()}
              >
                {Math.round((gridState.current?.pose.scale ?? 1) * 100)}%
              </button>
              <Tool
                label="放大网格"
                onClick={() => gridController.current?.zoom(1.5)}
              >
                <Plus />
              </Tool>
            </>
          )}
          {view === "photo" && (
            <>
              <Tool
                label={strip ? "隐藏缩略图" : "显示缩略图"}
                pressed={strip}
                onClick={toggleStrip}
              >
                <Image />
              </Tool>
              <span className="ps-divider" />
              <Tool
                label="缩小"
                disabled={!zooming}
                onClick={() => magnify(1 / 1.5)}
              >
                <Minus />
              </Tool>
              <button
                className="ps-zoom-level"
                type="button"
                title="重置缩放"
                aria-label="重置缩放"
                onClick={resetZoom}
              >
                {Math.round(zoom * 100)}%
              </button>
              <Tool
                label="放大"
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
