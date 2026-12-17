import { useEffect, useMemo } from "react";
import type { Photo, SceneManifest } from "@scene";
import { insetPose, type Grab } from "./Collection";
import {
  assetUrl,
  calibrate,
  estimateSubject,
  sceneScale,
  viewPose,
  flightPose,
  type CalibratedPhoto,
} from "./geometry";
import { findDirections } from "./navigation";
import { prefetchClouds } from "./Spatial";
import type { Flight } from "./types";

interface GeometryOptions {
  scene: SceneManifest;
  baseUrl: string;
  active?: Photo;
  guided: boolean;
  tour: string[];
  closed: boolean;
  flight: Flight | null;
  grab: Grab | null;
}

export function useSceneGeometry({
  scene,
  baseUrl,
  active,
  guided,
  tour,
  closed,
  flight,
  grab,
}: GeometryOptions) {
  const groups = useMemo(() => {
    const result = new Map<
      number,
      {
        photos: Photo[];
        cameras: CalibratedPhoto[];
        scale: number;
        subject: ReturnType<typeof estimateSubject>;
      }
    >();
    for (const photo of scene.photos) {
      const group = result.get(photo.group) ?? {
        photos: [],
        cameras: [],
        scale: 1,
        subject: estimateSubject([], 1),
      };
      group.photos.push(photo);
      const calibrated = calibrate(photo);
      if (calibrated) group.cameras.push(calibrated);
      result.set(photo.group, group);
    }
    for (const group of result.values()) {
      group.scale = sceneScale(group.cameras);
      group.subject = estimateSubject(group.cameras, group.scale);
    }
    return [...result].sort(([a], [b]) => (a < 0 ? 1 : b < 0 ? -1 : a - b));
  }, [scene.photos]);
  const cameras = useMemo(
    () =>
      new Map(
        groups.flatMap(([, group]) =>
          group.cameras.map((camera) => [camera.photo.id, camera] as const),
        ),
      ),
    [groups],
  );
  const group =
    groups.find(([id]) => id === active?.group)?.[1] ?? groups[0]?.[1];
  const groupClouds = useMemo(
    () => scene.clouds.filter((cloud) => cloud.group === active?.group),
    [active?.group, scene.clouds],
  );
  const groupPhotos = group?.photos ?? scene.photos;
  const activeCamera = active && cameras.get(active.id);
  const neighbors = useMemo(() => {
    if (!active || !group) return [];
    const candidates = active.neighbors
      .map((id) => cameras.get(id))
      .filter(
        (camera): camera is CalibratedPhoto =>
          !!camera &&
          camera.photo.group === active.group &&
          camera.photo.id !== active.id,
      );
    return (
      candidates.length
        ? candidates
        : group.cameras.filter((camera) => camera.photo.id !== active.id)
    ).slice(0, 16);
  }, [active, cameras, group]);
  const prefetch = useMemo(() => {
    const index = active ? tour.indexOf(active.id) : -1;
    const upcoming = [
      tour[index + 1],
      tour[index - 1],
      closed ? tour[0] : undefined,
      closed ? tour.at(-1) : undefined,
    ].flatMap((id) => (id && cameras.has(id) ? [cameras.get(id)!] : []));
    const destination = grab
      ? [
          grab.target,
          ...grab.target.photo.neighbors
            .slice(0, 5)
            .flatMap((id) => (cameras.has(id) ? [cameras.get(id)!] : [])),
        ]
      : [];
    return [
      ...new Set([
        ...(activeCamera ? [activeCamera] : []),
        ...destination,
        ...upcoming,
        ...neighbors,
      ]),
    ].slice(0, grab ? 12 : 8);
  }, [active, activeCamera, cameras, closed, neighbors, tour, grab?.target]);
  const directions = useMemo(
    () => findDirections(activeCamera, neighbors, group?.scale ?? 1),
    [activeCamera, group, neighbors],
  );
  const fromCamera = flight && cameras.get(flight.from);
  const toCamera = flight && cameras.get(flight.to);
  const retreat = !guided && flight ? Math.sin(flight.t * Math.PI) ** 2 : 0;
  const pairIndex = guided && flight ? tour.indexOf(flight.from) : -1;
  const frame = useMemo(
    () =>
      grab && activeCamera && group
        ? {
            from: activeCamera,
            to: grab.target,
            mode: scene.mode,
            scale: group.scale,
            subject: group.subject,
            t:
              grab.target === activeCamera
                ? 0
                : grab.landing + (1 - grab.landing) * 0.48 * grab.amount,
            retreat: grab.amount * 0.4,
            pose: grab.pose,
          }
        : flight &&
            fromCamera &&
            toCamera &&
            fromCamera.photo.group === toCamera.photo.group &&
            group
          ? {
              from: fromCamera,
              to: toCamera,
              t: flight.t,
              mode: scene.mode,
              scale: group.scale,
              subject: group.subject,
              retreat,
              previous:
                pairIndex >= 0
                  ? cameras.get(
                      tour[pairIndex - 1] ?? (closed ? tour.at(-1)! : ""),
                    )
                  : undefined,
              next:
                pairIndex >= 0
                  ? cameras.get(
                      tour[pairIndex + 2] ??
                        (closed ? tour[(pairIndex + 2) % tour.length] : ""),
                    )
                  : undefined,
            }
          : null,
    [
      grab,
      activeCamera,
      group,
      scene.mode,
      flight,
      fromCamera,
      toCamera,
      retreat,
      pairIndex,
      cameras,
      tour,
      closed,
    ],
  );
  const collection =
    !guided && activeCamera && group && group.cameras.length > 1;
  const pose = useMemo(
    () =>
      collection && activeCamera
        ? insetPose(
            grab?.pose ??
              (frame
                ? flightPose(
                    frame.from,
                    frame.to,
                    frame.t,
                    scene.mode,
                    frame.subject,
                    retreat,
                  )
                : viewPose(activeCamera)),
          )
        : null,
    [collection, activeCamera, grab, frame, scene.mode, retreat],
  );
  const visibleNeighbors = useMemo(() => {
    if (!grab || !group) return neighbors;
    return [...new Set([...neighbors, grab.target])].filter(
      (c) => c !== activeCamera,
    );
  }, [grab?.target, group, neighbors, activeCamera]);
  useEffect(() => {
    void prefetchClouds(baseUrl, groupClouds);
  }, [baseUrl, groupClouds]);
  const canReproject =
    scene.mode === "panorama"
      ? prefetch.length > 0 || !!frame
      : prefetch.some((camera) => camera.photo.depth) ||
        !!(frame?.from.photo.depth && frame.to.photo.depth);

  return {
    groups,
    group,
    groupPhotos,
    groupClouds,
    activeCamera,
    neighbors,
    prefetch,
    directions,
    retreat,
    frame,
    collection,
    pose,
    visibleNeighbors,
    canReproject,
  };
}
