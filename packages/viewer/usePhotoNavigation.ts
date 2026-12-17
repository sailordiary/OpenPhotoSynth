import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SceneManifest } from "@scene";
import {
  buildRoute,
  routeLimit,
  routePosition,
  sampleRoute,
} from "./navigation";
import type { Flight, View } from "./types";

export function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function usePhotoNavigation(
  scene: SceneManifest,
  highlights: string[],
  view: View,
) {
  const photos = useMemo(
    () => new Map(scene.photos.map((photo) => [photo.id, photo])),
    [scene.photos],
  );
  const first = photos.has(scene.start)
    ? scene.start
    : (scene.path[0] ?? scene.photos[0]?.id ?? "");
  const [selected, setSelected] = useState(first);
  const currentGroup = photos.get(selected)?.group;
  const path = useMemo(
    () =>
      buildRoute(
        scene.photos.filter((photo) => photo.group === currentGroup),
        scene.path,
      ),
    [scene.photos, scene.path, currentGroup],
  );
  const guided = scene.mode !== "classic";
  const tour = useMemo(() => {
    const marks = highlights.filter((id) => photos.has(id));
    return !guided && marks.length > 1 ? [...new Set(marks)] : path;
  }, [highlights, guided, path, photos]);
  const closed = scene.loop && tour.length > 1 && tour[0] === scene.path[0];
  const limit = routeLimit(tour.length, closed);
  const selectedRef = useRef(first);
  const [flight, setFlight] = useState<Flight | null>(null);
  const [playing, setPlaying] = useState(false);
  const startPosition = Math.max(0, tour.indexOf(first));
  const [position, setPosition] = useState(startPosition);
  const positionRef = useRef(startPosition);
  const motion = useRef(0);
  const playback = useRef(0);
  useEffect(() => {
    const index = Math.max(0, tour.indexOf(selectedRef.current));
    positionRef.current = index;
    setPosition(index);
  }, [tour]);

  const setActive = useCallback((id: string) => {
    selectedRef.current = id;
    setSelected(id);
  }, []);

  const paintRoute = useCallback(
    (raw: number, continuous = false) => {
      const normalized = routePosition(raw, tour.length, closed);
      const sample = sampleRoute(tour, closed, normalized);
      positionRef.current = normalized;
      setPosition(normalized);
      if (sample.nearest) setActive(sample.nearest);
      setFlight(
        sample.from &&
          sample.to &&
          sample.from !== sample.to &&
          (continuous || (sample.t > 0.001 && sample.t < 0.999))
          ? { from: sample.from, to: sample.to, t: sample.t }
          : null,
      );
    },
    [closed, setActive, tour],
  );

  useEffect(
    () => () => {
      cancelAnimationFrame(motion.current);
    },
    [],
  );

  useEffect(() => {
    if (!playing || view !== "photo" || tour.length < 2) return;
    let prev = 0;
    let value = positionRef.current;
    const tick = (now: number) => {
      if (prev) {
        value += Math.min(60, now - prev) / (guided ? 1000 : 1550);
        if (!closed && value >= limit) {
          paintRoute(limit);
          setPlaying(false);
          return;
        }
        if (guided) paintRoute(value, true);
        else {
          const index = Math.floor(value);
          const t = Math.min(1, (value - index) * 1.7);
          paintRoute(t < 1 ? index + t * t * (3 - 2 * t) : index + 1);
        }
      }
      prev = now;
      playback.current = requestAnimationFrame(tick);
    };
    playback.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(playback.current);
  }, [closed, guided, limit, paintRoute, playing, tour.length, view]);

  function animate(
    duration: number,
    draw: (t: number) => void,
    done: () => void,
  ) {
    cancelAnimationFrame(motion.current);
    if (reducedMotion() || duration === 0) {
      done();
      return;
    }
    let started: number | undefined;
    const tick = (now: number) => {
      started ??= now;
      const t = Math.min(1, (now - started) / duration);
      if (t >= 1) {
        done();
        return;
      }
      draw(t * t * (3 - 2 * t));
      motion.current = requestAnimationFrame(tick);
    };
    motion.current = requestAnimationFrame(tick);
  }

  function moveRoute(target: number, duration = 350) {
    const initial = positionRef.current;
    const end = closed ? target : Math.max(0, Math.min(limit, target));
    animate(
      duration * Math.min(1, Math.abs(end - initial) + 0.15),
      (t) => paintRoute(initial + (end - initial) * t, true),
      () => paintRoute(end),
    );
  }

  function stopPlayback() {
    cancelAnimationFrame(motion.current);
    cancelAnimationFrame(playback.current);
    setPlaying(false);
  }

  function syncPosition(id: string) {
    const index = tour.indexOf(id);
    if (index >= 0) {
      positionRef.current = index;
      setPosition(index);
    }
  }

  function startPlayback() {
    const current = tour.indexOf(selectedRef.current);
    paintRoute(current < 0 || (!closed && current >= limit) ? 0 : current);
    setPlaying(true);
  }

  return {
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
  };
}
