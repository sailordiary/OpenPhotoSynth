import { Vector3 } from "three";
import type { Photo } from "@scene";
import type { CalibratedPhoto } from "./geometry";

export type Direction = "left" | "right" | "up" | "down" | "forward" | "back";

const axes: Record<Direction, Vector3> = {
  left: new Vector3(-1, 0, 0),
  right: new Vector3(1, 0, 0),
  up: new Vector3(0, 1, 0),
  down: new Vector3(0, -1, 0),
  forward: new Vector3(0, 0, -1),
  back: new Vector3(0, 0, 1),
};

export function routeLimit(length: number, loop: boolean) {
  return Math.max(0, loop && length > 1 ? length : length - 1);
}

export function routePosition(position: number, length: number, loop: boolean) {
  const limit = routeLimit(length, loop);
  if (!limit) return 0;
  return loop
    ? ((position % limit) + limit) % limit
    : Math.max(0, Math.min(limit, position));
}

export function sampleRoute(path: string[], loop: boolean, position: number) {
  const p = routePosition(position, path.length, loop);
  const first = Math.floor(p);
  const second = loop
    ? (first + 1) % path.length
    : Math.min(first + 1, path.length - 1);
  const t = p - first;
  return {
    from: path[first],
    to: path[second],
    t,
    nearest: path[t < 0.5 ? first : second],
  };
}

export function buildRoute(photos: Photo[], preferred: string[]) {
  const known = new Set(photos.map((photo) => photo.id));
  const path = [...new Set(preferred.filter((id) => known.has(id)))];
  return path.length ? path : photos.map((photo) => photo.id);
}

export function findDirections(
  active: CalibratedPhoto | undefined,
  candidates: CalibratedPhoto[],
  scale: number,
) {
  if (!active) return {};
  const inverse = active.orientation.clone().invert();
  const nearest: Partial<Record<Direction, { id: string; score: number }>> = {};
  const view = new Vector3(0, 0, -1);
  for (const candidate of candidates) {
    const delta = candidate.center
      .clone()
      .sub(active.center)
      .applyQuaternion(inverse);
    const distance = delta.length();
    const ray = view
      .clone()
      .applyQuaternion(candidate.orientation)
      .applyQuaternion(inverse);
    const angle = view.angleTo(ray);
    const isRotation = distance < 0.12 * scale;
    const relative = isRotation
      ? ray.addScaledVector(view, -ray.dot(view))
      : delta;
    if (relative.lengthSq() < 1e-12) continue;
    relative.normalize();
    for (const direction of Object.keys(axes) as Direction[]) {
      const facing = axes[direction].dot(relative);
      if (facing < 0.57) continue;
      const score =
        (facing * facing) / (1 + (distance / scale) * 0.18 + angle * 0.35);
      if (score > (nearest[direction]?.score ?? 0))
        nearest[direction] = { id: candidate.photo.id, score };
    }
  }
  return Object.fromEntries(
    Object.entries(nearest).map(([key, match]) => [key, match.id]),
  ) as Partial<Record<Direction, string>>;
}
