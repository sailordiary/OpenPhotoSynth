import type { CSSProperties } from "react";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpFromLine,
} from "lucide-react";
import type { Mode, Photo } from "@scene";
import { CloudBackdrop } from "./CloudBackdrop";
import { Collection, collectionFit, type Grab } from "./Collection";
import { DeepZoom } from "./DeepZoom";
import { assetUrl } from "./geometry";
import type { Direction } from "./navigation";
import { PhotoImage } from "./PhotoImages";
import { Reprojection } from "./Reprojection";
import type { Flight } from "./types";
import type { usePhotoGestures } from "./usePhotoGestures";
import type { useSceneGeometry } from "./useSceneGeometry";

const arrows = [
  { name: "left", label: "向左", Icon: ArrowLeft },
  { name: "right", label: "向右", Icon: ArrowRight },
  { name: "up", label: "向上", Icon: ArrowUp },
  { name: "down", label: "向下", Icon: ArrowDown },
  { name: "forward", label: "向前", Icon: ArrowUpFromLine },
  { name: "back", label: "向后", Icon: ArrowDownToLine },
] as const;
interface PhotoStageProps {
  active: Photo;
  baseUrl: string;
  mode: Mode;
  visible: boolean;
  inert: boolean;
  style: CSSProperties;
  geometry: Pick<
    ReturnType<typeof useSceneGeometry>,
    | "group"
    | "groupClouds"
    | "activeCamera"
    | "collection"
    | "retreat"
    | "frame"
    | "prefetch"
    | "pose"
    | "visibleNeighbors"
    | "canReproject"
  >;
  flight: Flight | null;
  from?: Photo | null;
  to?: Photo | null;
  grab: Grab | null;
  marks: boolean;
  hovered: string | null;
  hoverPhoto?: Photo;
  preferGpu: boolean;
  zoom: Pick<
    ReturnType<typeof usePhotoGestures>,
    "zoomStart" | "zoomStatus" | "zoomController" | "hardware"
  >;
  setHovered: (id: string | null) => void;
  selectPhoto: (id: string) => void;
  reportSource: (failedId: string | null) => void;
  directionTarget: (direction: Direction) => string | number | undefined;
  canStep: (offset: number) => boolean;
  travel: (direction: Direction) => void;
}

export function PhotoStage({
  active,
  baseUrl,
  mode,
  visible,
  inert,
  style,
  geometry,
  flight,
  from,
  to,
  grab,
  marks,
  hovered,
  hoverPhoto,
  preferGpu,
  zoom,
  setHovered,
  selectPhoto,
  reportSource,
  directionTarget,
  canStep,
  travel,
}: PhotoStageProps) {
  const {
    group,
    groupClouds,
    activeCamera,
    collection,
    retreat,
    frame,
    prefetch,
    pose,
    visibleNeighbors,
    canReproject,
  } = geometry;
  const { zoomStart, zoomStatus, zoomController, hardware } = zoom;
  const guided = mode !== "classic";
  return (
    <div
      className={"ps-photo-scene" + (collection ? " ps-classic-fit" : "")}
      hidden={!visible}
      inert={inert}
      style={visible ? style : { opacity: 0, pointerEvents: "none" }}
    >
      {pose && group && activeCamera && (
        <>
          <CloudBackdrop
            baseUrl={baseUrl}
            clouds={groupClouds}
            pose={pose}
            scale={group.scale}
            preferGpu={preferGpu}
            retreat={grab?.amount ?? retreat}
          />
          {visible && (
            <Collection
              baseUrl={baseUrl}
              active={activeCamera}
              candidates={visibleNeighbors}
              pose={pose}
              scale={group.scale}
              subject={group.subject}
              hovered={hovered}
              grab={grab}
              moving={!!grab || !!flight}
              onHover={setHovered}
              onSelect={selectPhoto}
            />
          )}
        </>
      )}
      <div className="ps-primary">
        <div
          className="ps-fallback"
          style={
            grab
              ? { visibility: "hidden" }
              : retreat
                ? {
                    opacity: 1 - retreat * 0.56,
                    transform: "scale(" + (1 - 0.3 * retreat) + ")",
                  }
                : undefined
          }
        >
          {flight && from && to ? (
            <>
              <PhotoImage photo={from} baseUrl={baseUrl} preview decorative />
              <PhotoImage
                photo={to}
                baseUrl={baseUrl}
                preview
                decorative
                opacity={flight.t}
              />
            </>
          ) : (
            <PhotoImage
              key={`photo-${active.id}`}
              photo={active}
              baseUrl={baseUrl}
              onSource={reportSource}
            />
          )}
        </div>
        {preferGpu && canReproject && (
          <Reprojection baseUrl={baseUrl} frame={frame} prefetch={prefetch} />
        )}
      </div>
      {collection && !flight && !grab && !zoomStart && (
        <div
          className="ps-grab-area"
          style={{
            aspectRatio: active.width / active.height,
            maxWidth: "88%",
            height: "88%",
            width: "auto",
            maxHeight:
              "min(88%, calc(88cqw * " + active.height / active.width + "))",
          }}
        />
      )}
      {zoomStart && (
        <DeepZoom
          fitScale={collection ? collectionFit : 1}
          key={`zoom-${active.id}`}
          photo={active}
          baseUrl={baseUrl}
          start={zoomStart}
          preferGpu={preferGpu}
          onStatus={zoomStatus}
          controller={zoomController}
        />
      )}
      {!zoomStart &&
        !marks &&
        !grab &&
        !flight &&
        arrows.map(({ name, label, Icon }) => {
          if (
            guided &&
            (name === "forward" ||
              name === "back" ||
              (mode === "walk" && (name === "left" || name === "right")))
          )
            return null;
          const target = directionTarget(name);
          if (!target || (typeof target === "number" && !canStep(target)))
            return null;
          return (
            <button
              key={name}
              type="button"
              className={`ps-arrow ps-arrow--${name}`}
              title={label}
              aria-label={label}
              onMouseEnter={() =>
                typeof target === "string" && !flight && setHovered(target)
              }
              onMouseLeave={() => setHovered(null)}
              onClick={() => travel(name)}
            >
              <Icon />
            </button>
          );
        })}
      <div className="ps-stage-caption">
        {hoverPhoto && hoverPhoto.id !== active.id ? (
          <>
            <img
              alt=""
              src={assetUrl(
                baseUrl,
                hoverPhoto.thumb || hoverPhoto.preview || hoverPhoto.src,
              )}
            />
            <span>
              <small>飞到相邻照片</small>
              <strong>{hoverPhoto.name}</strong>
            </span>
          </>
        ) : (
          <span>
            <strong>{active.name}</strong>
            {zoomStart ? (
              <small>{hardware ? "WebGL" : "Canvas 2D"}</small>
            ) : null}
          </span>
        )}
      </div>
    </div>
  );
}
