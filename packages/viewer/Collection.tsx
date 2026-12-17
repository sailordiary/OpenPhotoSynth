import { useViewerCopy } from "./locale";
import { useLayoutEffect, useRef, useState } from "react";
import * as THREE from "three";
import { assetUrl, photoPoint, setViewCamera, viewPose } from "./geometry";
import type { CalibratedPhoto, ViewPose } from "./geometry";

export const collectionFit = 0.88;
export type Grab = {
  pose: ViewPose;
  target: CalibratedPhoto;
  amount: number;
  landing: number;
};

export function insetPose(pose: ViewPose) {
  const lens = pose.lens.clone();
  lens.x *= collectionFit;
  lens.y *= collectionFit;
  lens.z = 0.5 + (lens.z - 0.5) * collectionFit;
  lens.w = 0.5 + (lens.w - 0.5) * collectionFit;
  return { ...pose, lens };
}

export function planeDistance(
  camera: CalibratedPhoto,
  subject: THREE.Vector3,
  scale: number,
) {
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(
    camera.orientation,
  );
  const z = subject.clone().sub(camera.center).dot(forward);
  return camera.photo.planeDepth || (z > scale * 3 ? z : scale * 8);
}

// Translate and rotate around the grabbed viewing ray. Selection uses the
// camera frustum and baseline, never file order or a single compass direction.
export function grabView(
  start: ViewPose,
  dx: number,
  dy: number,
  distance: number,
  parallax = 1,
) {
  const u = THREE.MathUtils.clamp(dx / start.lens.x, -1.8, 1.8);
  const v = THREE.MathUtils.clamp(dy / start.lens.y, -1.8, 1.8);
  const travel = new THREE.Vector3(-u, v, 0).applyQuaternion(start.orientation);
  const shift = 0.65 * parallax;
  const center = start.center.clone().addScaledVector(travel, shift * distance);
  const rotation = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(
      Math.atan((1 - shift) * v),
      Math.atan((1 - shift) * u),
      0,
      "YXZ",
    ),
  );
  return {
    ...start,
    center,
    orientation: start.orientation.clone().multiply(rotation),
  };
}

// Beyond the captured trajectory, trade lateral travel for a camera turn.
// The same pointer displacement still pans the subject, without exposing a
// large area behind foreground objects that no nearby photograph can fill.
export function supportedGrab(
  start: ViewPose,
  dx: number,
  dy: number,
  depth: number,
  cameras: CalibratedPhoto[],
) {
  const requested = grabView(start, dx, dy, depth);
  // The minimum cost is continuous even when the best camera changes.
  const { target, cost } = scoreCamera(requested, cameras, depth);
  const parallax = 1 / Math.sqrt(1 + cost / 0.05 ** 2);
  return { target, pose: grabView(start, dx, dy, depth, parallax) };
}

export function nearestCamera(
  pose: ViewPose,
  cameras: CalibratedPhoto[],
  depth: number,
) {
  return scoreCamera(pose, cameras, depth).target;
}

function scoreCamera(
  pose: ViewPose,
  cameras: CalibratedPhoto[],
  depth: number,
) {
  const forward = new THREE.Vector3(0, 0, -1);
  const axis = forward.clone().applyQuaternion(pose.orientation);
  const view = new THREE.Vector3();
  let best = cameras[0],
    cost = Infinity;
  for (const c of cameras) {
    view.copy(forward).applyQuaternion(c.orientation);
    const direction = 1 - Math.min(1, view.dot(axis));
    const roll = 1 - Math.abs(c.orientation.dot(pose.orientation));
    const distance = c.center.distanceToSquared(pose.center) / (depth * depth);
    const score =
      distance +
      0.85 * direction +
      0.18 * roll +
      0.012 * Math.log(c.lens.x / pose.lens.x) ** 2;
    if (score < cost) {
      cost = score;
      best = c;
    }
  }
  return { target: best, cost };
}

export function landPose(
  start: ViewPose,
  target: CalibratedPhoto,
  t: number,
): ViewPose {
  const end = viewPose(target);
  return {
    center: start.center.clone().lerp(end.center, t),
    orientation: start.orientation.clone().slerp(end.orientation, t),
    lens: start.lens.clone().lerp(end.lens, t),
    aspect: THREE.MathUtils.lerp(start.aspect, end.aspect, t),
  };
}

// A photo is a rectangle in its own camera's coordinate system. Retain w
// for CSS perspective division so skewed photos and pointer hits agree.
function project(
  camera: CalibratedPhoto,
  vp: THREE.Matrix4,
  distance: number,
  width: number,
  height: number,
) {
  const projectCorner = (u: number, v: number) => {
    const p = photoPoint(u, v, distance, camera.lens)
      .applyQuaternion(camera.orientation)
      .add(camera.center);
    const q = new THREE.Vector4(p.x, p.y, p.z, 1).applyMatrix4(vp);
    return new THREE.Vector3(
      ((q.x + q.w) * width) / 2,
      ((q.w - q.y) * height) / 2,
      q.w,
    );
  };
  const a = projectCorner(0, 0),
    b = projectCorner(1, 0),
    c = projectCorner(0, 1);
  const d = b.clone().add(c).sub(a);
  if (Math.min(a.z, b.z, c.z, d.z) < 0.035 * distance) return null;
  const w = 720,
    h = (w * camera.photo.height) / camera.photo.width;
  const factor = 1 / a.z;
  b.sub(a).multiplyScalar(factor / w);
  c.sub(a).multiplyScalar(factor / h);
  a.multiplyScalar(factor);
  return {
    width: w,
    height: h,
    transform:
      "matrix3d(" +
      [b.x, b.y, 0, b.z, c.x, c.y, 0, c.z, 0, 0, 1, 0, a.x, a.y, 0, 1].join(
        ",",
      ) +
      ")",
  };
}

interface Props {
  baseUrl: string;
  active: CalibratedPhoto;
  candidates: CalibratedPhoto[];
  pose: ViewPose;
  scale: number;
  subject: THREE.Vector3;
  hovered: string | null;
  grab: Grab | null;
  moving: boolean;
  onHover: (id: string | null) => void;
  onSelect: (id: string) => void;
}

export function Collection({
  baseUrl,
  active,
  candidates,
  pose,
  scale,
  subject,
  hovered,
  grab,
  moving,
  onHover,
  onSelect,
}: Props) {
  const t = useViewerCopy();
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1, height: 1 });
  useLayoutEffect(() => {
    const el = root.current!;
    const refresh = () =>
      setSize({ width: el.clientWidth, height: el.clientHeight });
    const observer = new ResizeObserver(refresh);
    observer.observe(el);
    refresh();
    return () => observer.disconnect();
  }, []);
  const { width, height } = size;
  const camera = new THREE.PerspectiveCamera();
  setViewCamera(camera, pose, width / Math.max(1, height), scale);
  const vp = new THREE.Matrix4().multiplyMatrices(
    camera.projectionMatrix,
    camera.matrixWorldInverse,
  );
  const plates = new Map(
    candidates
      .slice(0, 9)
      .reverse()
      .map((c) => [c.photo.id, c]),
  );
  if (grab) {
    plates.set(active.photo.id, active);
    plates.set(grab.target.photo.id, grab.target);
  }
  return (
    <div className="ps-collection" ref={root} aria-label={t.adjacentProjection}>
      {[...plates.values()].map((c, i) => {
        const p = c.photo;
        const geometry = project(
          c,
          vp,
          planeDistance(c, subject, scale),
          width,
          height,
        );
        if (!geometry) return null;
        const isTarget = grab?.target === c;
        const isOrigin = grab && active === c;
        const selected = hovered === p.id && !moving;
        let opacity = 0.14 + (0.2 * (i + 1)) / plates.size;
        if (isOrigin) opacity = 1 - grab!.amount * 0.6;
        if (isTarget) opacity = Math.max(opacity, 0.5 + 0.5 * grab!.landing);
        if (selected) opacity = 0.84;
        return (
          <button
            key={p.id}
            type="button"
            className={"ps-ghost" + (isTarget ? " ps-snap-target" : "")}
            data-camera={p.id}
            tabIndex={moving ? -1 : 0}
            aria-label={t.flyTo(p.name)}
            title={t.clickToFlyTo(p.name)}
            style={{
              ...geometry,
              opacity,
              zIndex: isTarget ? 13 : isOrigin ? 12 : selected ? 11 : i + 1,
            }}
            onMouseEnter={() => !moving && onHover(p.id)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => !moving && onHover(p.id)}
            onBlur={() => onHover(null)}
            onClick={(e) => {
              if (!moving && e.detail === 0) onSelect(p.id);
            }}
          >
            <img
              src={assetUrl(
                baseUrl,
                isOrigin || isTarget || selected ? p.preview : p.thumb,
              )}
              draggable={false}
              alt=""
            />
          </button>
        );
      })}
    </div>
  );
}
