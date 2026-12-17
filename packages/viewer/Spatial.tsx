import { useViewerCopy } from "./locale";
import { disposeRenderer } from "./webgl";
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { SceneManifest } from "@scene";
import { assetUrl, fetchFloats, photoPoint } from "./geometry";
import type { CalibratedPhoto } from "./geometry";

const corners = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

function photoCorners(camera: CalibratedPhoto, distance: number) {
  return corners.map(([u, v]) =>
    photoPoint(u, v, distance, camera.lens)
      .applyQuaternion(camera.orientation)
      .add(camera.center),
  );
}

export interface SpatialProps {
  baseUrl: string;
  clouds: SceneManifest["clouds"];
  cameras: CalibratedPhoto[];
  active: string;
  scale: number;
  subject: THREE.Vector3;
  onSelect: (id: string) => void;
  subjectView?: boolean;
  preferGpu?: boolean;
}

type CloudEntry = { promise: Promise<Float32Array>; data?: Float32Array };
const cloudCaches = new WeakMap<
  SceneManifest["clouds"],
  Map<string, CloudEntry>
>();
const emptyCloud = new Float32Array();

function cacheFor(clouds: SceneManifest["clouds"]) {
  // A rebuild can publish different geometry at the same asset URLs.
  let cache = cloudCaches.get(clouds);
  if (!cache) {
    cache = new Map();
    cloudCaches.set(clouds, cache);
  }
  return cache;
}

function cachedCloud(url: string, cache: Map<string, CloudEntry>) {
  const cached = cache.get(url);
  if (cached) return cached.promise;
  const entry: CloudEntry = {
    promise: fetchFloats(url).then(
      (data) => {
        entry.data = data;
        return data;
      },
      () => {
        cache.delete(url);
        return emptyCloud;
      },
    ),
  };
  cache.set(url, entry);
  return entry.promise;
}

export function prefetchClouds(
  baseUrl: string,
  clouds: SceneManifest["clouds"],
) {
  const cache = cacheFor(clouds);
  return Promise.all(
    clouds.map((cloud) => cachedCloud(assetUrl(baseUrl, cloud.src), cache)),
  );
}

export function useClouds(baseUrl: string, clouds: SceneManifest["clouds"]) {
  const available = () => {
    const cache = cacheFor(clouds);
    return clouds.map(
      (cloud) => cache.get(assetUrl(baseUrl, cloud.src))?.data ?? emptyCloud,
    );
  };
  const [result, setResult] = useState(() => ({
    baseUrl,
    clouds,
    arrays: available(),
  }));
  useEffect(() => {
    let current = true;
    void prefetchClouds(baseUrl, clouds).then((arrays) => {
      if (!current) return;
      setResult((previous) =>
        previous.baseUrl === baseUrl &&
        previous.clouds === clouds &&
        arrays.every((values, i) => values === previous.arrays[i])
          ? previous
          : { baseUrl, clouds, arrays },
      );
    });
    return () => {
      current = false;
    };
  }, [baseUrl, clouds]);
  return result.baseUrl === baseUrl && result.clouds === clouds
    ? result.arrays
    : available();
}

export function worldUp(cameras: CalibratedPhoto[]) {
  if (cameras[0]?.photo.up)
    return new THREE.Vector3().fromArray(cameras[0].photo.up).normalize();
  const up = new THREE.Vector3();
  for (const camera of cameras)
    up.add(new THREE.Vector3(0, 1, 0).applyQuaternion(camera.orientation));
  return up.lengthSq() > 0.01 ? up.normalize() : new THREE.Vector3(0, 1, 0);
}

export function sampledClouds(data: Float32Array[], max: number) {
  const rowCount = data.reduce(
    (total, values) => total + Math.floor(values.length / 6),
    0,
  );
  const stride = Math.max(1, Math.ceil(rowCount / max));
  return data.map((values) => ({ values, stride: 6 * stride }));
}

export function topViewFrame(
  cameras: CalibratedPhoto[],
  subject: THREE.Vector3,
  scale: number,
  width: number,
  height: number,
  arrays: Float32Array[] = [],
) {
  const up = worldUp(cameras);
  const right = new THREE.Vector3(1, 0, 0);
  if (cameras[0]) right.applyQuaternion(cameras[0].orientation);
  right.addScaledVector(up, -right.dot(up));
  if (right.lengthSq() < 0.01)
    right.crossVectors(up, new THREE.Vector3(0.19, 0.41, 0.87));
  right.normalize();
  const forward = new THREE.Vector3().crossVectors(up, right).normalize();
  const all = new THREE.Box2();
  for (const camera of cameras)
    all.expandByPoint(
      new THREE.Vector2(camera.center.dot(right), camera.center.dot(forward)),
    );
  // Frame the scene as well as the camera centres. Bound the influence of
  // reconstructed points on the horizon and isolated depth outliers.
  const xs: number[] = [],
    ys: number[] = [];
  const point = new THREE.Vector3();
  for (const { values, stride } of sampledClouds(arrays, 6000)) {
    for (let i = 0; i + 5 < values.length; i += stride) {
      point.fromArray(values, i);
      xs.push(point.dot(right));
      ys.push(point.dot(forward));
    }
  }
  if (xs.length > 12) {
    xs.sort((a, b) => a - b);
    ys.sort((a, b) => a - b);
    const edge = Math.floor(xs.length * 0.065);
    all.expandByPoint(new THREE.Vector2(xs[edge], ys[edge]));
    all.expandByPoint(new THREE.Vector2(xs.at(-edge - 1)!, ys.at(-edge - 1)!));
  }
  if (all.isEmpty()) {
    all.expandByPoint(
      new THREE.Vector2(subject.dot(right), subject.dot(forward)),
    );
    all.expandByScalar(scale);
  }
  all.expandByScalar(
    Math.min(
      scale * 1.5,
      Math.max(scale * 0.08, all.getSize(new THREE.Vector2()).length() * 0.045),
    ),
  );
  const size = all.getSize(new THREE.Vector2());
  const center = all.getCenter(new THREE.Vector2());
  const unit = Math.min((width * 0.89) / size.x, (height * 0.87) / size.y);
  return { up, right, forward, center, unit };
}

export function TopView({
  baseUrl,
  clouds,
  cameras,
  active,
  scale,
  subject,
  onSelect,
}: SpatialProps) {
  const t = useViewerCopy();
  const canvas = useRef<HTMLCanvasElement>(null);
  const targets = useRef<{ x: number; y: number; id: string }[]>([]);
  const arrays = useClouds(baseUrl, clouds);
  useEffect(() => {
    const surface = canvas.current;
    const context = surface?.getContext("2d", { willReadFrequently: true });
    if (!surface || !context) return;
    const draw = () => {
      const width = surface.clientWidth;
      const height = surface.clientHeight;
      if (!width || !height) return;
      const pixels = Math.min(devicePixelRatio || 1, 2);
      surface.width = Math.round(width * pixels);
      surface.height = Math.round(height * pixels);
      context.setTransform(pixels, 0, 0, pixels, 0, 0);
      context.fillStyle = "#080a09";
      context.fillRect(0, 0, width, height);
      const { right, forward, center, unit } = topViewFrame(
        cameras,
        subject,
        scale,
        width,
        height,
        arrays,
      );
      function screen(point: THREE.Vector3) {
        return [
          width / 2 + (point.dot(right) - center.x) * unit,
          height / 2 - (point.dot(forward) - center.y) * unit,
        ] as const;
      }

      context.lineWidth = 1;
      context.strokeStyle = "rgba(170, 183, 169, .14)";
      context.beginPath();
      const grid = Math.max(44, Math.min(94, unit * scale));
      for (let x = (width / 2) % grid; x < width; x += grid) {
        context.moveTo(x, 0);
        context.lineTo(x, height);
      }
      for (let y = (height / 2) % grid; y < height; y += grid) {
        context.moveTo(0, y);
        context.lineTo(width, y);
      }
      context.stroke();
      // Rasterize the whole map in one upload. Per-point CSS color parsing
      // and separate draw calls would block the first frames of a flyover.
      const bitmap = context.createImageData(surface.width, surface.height);
      const rgba = bitmap.data;
      const radius = Math.max(1, Math.round(pixels));
      const point = new THREE.Vector3();
      for (const { values, stride } of sampledClouds(arrays, 130000)) {
        for (let i = 0; i + 5 < values.length; i += stride) {
          point.fromArray(values, i);
          const x = Math.round(
            (width / 2 + (point.dot(right) - center.x) * unit) * pixels,
          );
          const y = Math.round(
            (height / 2 - (point.dot(forward) - center.y) * unit) * pixels,
          );
          if (
            x < radius ||
            y < radius ||
            x >= bitmap.width - radius ||
            y >= bitmap.height - radius
          )
            continue;
          for (let dy = -radius; dy <= radius; dy++)
            for (let dx = -radius; dx <= radius; dx++) {
              const offset = ((y + dy) * bitmap.width + x + dx) * 4;
              const alpha = dx * dx + dy * dy <= radius * radius ? 226 : 58;
              if (rgba[offset + 3] > alpha) continue;
              for (let c = 0; c < 3; c++)
                rgba[offset + c] = 23 + 228 * values[i + 3 + c];
              rgba[offset + 3] = alpha;
            }
        }
      }
      const raster = document.createElement("canvas");
      raster.width = bitmap.width;
      raster.height = bitmap.height;
      raster
        .getContext("2d", { willReadFrequently: true })!
        .putImageData(bitmap, 0, 0);
      context.drawImage(raster, 0, 0, width, height);
      targets.current = [];
      const range = Math.max(
        scale * 0.8,
        Math.min(32, Math.max(9, 520 / Math.sqrt(cameras.length))) / unit,
      );
      for (const calibration of [...cameras].sort(
        (a, b) => Number(a.photo.id === active) - Number(b.photo.id === active),
      )) {
        const [x, y] = screen(calibration.center);
        const selected = calibration.photo.id === active;
        const l = photoPoint(0, 0.5, range, calibration.lens)
          .applyQuaternion(calibration.orientation)
          .add(calibration.center);
        const r = photoPoint(1, 0.5, range, calibration.lens)
          .applyQuaternion(calibration.orientation)
          .add(calibration.center);
        context.beginPath();
        context.moveTo(x, y);
        context.lineTo(...screen(l));
        context.lineTo(...screen(r));
        context.closePath();
        context.fillStyle = selected ? "#b5ed6466" : "#ffffff0a";
        context.fill();
        context.lineWidth = selected ? 2 : 1;
        context.strokeStyle = selected ? "#b5ed64" : "rgba(238,245,235,.65)";
        context.stroke();
        context.beginPath();
        context.arc(x, y, selected ? 6 : 3, 0, 2 * Math.PI);
        context.strokeStyle = "#111";
        context.stroke();
        context.fillStyle = selected ? "#b5ed64" : "#c9cdc8";
        context.fill();
        targets.current.push({ x, y, id: calibration.photo.id });
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(surface);
    return () => observer.disconnect();
  }, [active, arrays, cameras, scale, subject]);

  return (
    <canvas
      className="ps-spatial-canvas"
      ref={canvas}
      aria-label={t.topView}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        const nearest = targets.current
          .map((camera) => ({
            ...camera,
            distance: Math.hypot(x - camera.x, y - camera.y),
          }))
          .sort((a, b) => a.distance - b.distance)[0];
        if (nearest && nearest.distance < 28) onSelect(nearest.id);
      }}
    />
  );
}

type OrbitProps = Pick<
  SpatialProps,
  "cameras" | "active" | "scale" | "subject" | "subjectView"
>;
type OrbitMemory = { eye: THREE.Vector3; target: THREE.Vector3 };
const rememberedOrbits = new WeakMap<
  CalibratedPhoto[],
  Map<string, OrbitMemory>
>();

export function orbitEndpoint({
  cameras,
  active,
  scale,
  subject,
  subjectView,
}: OrbitProps) {
  const perspective = new THREE.PerspectiveCamera(
    49,
    1,
    Math.max(0.000001, scale * 0.002),
    scale * 20000,
  );
  perspective.up.copy(worldUp(cameras));
  const positions = new THREE.Box3();
  for (const calibration of cameras)
    positions.expandByPoint(calibration.center);
  const radius = Math.max(
    scale * 3,
    positions.isEmpty()
      ? 0
      : positions.getSize(new THREE.Vector3()).length() * 0.75,
  );
  const eye =
    cameras.find((calibration) => calibration.photo.id === active) ??
    cameras[0];
  const outward = eye
    ? eye.center.clone().sub(subject).normalize()
    : new THREE.Vector3(0.5, 0, 1).normalize();
  if (outward.lengthSq() < 0.001) outward.set(1, 0, 0);
  perspective.position
    .copy(subject)
    .addScaledVector(outward, subjectView ? radius * 0.85 : radius * 1.55)
    .addScaledVector(
      perspective.up,
      subjectView ? radius * 0.32 : radius * 0.85,
    );
  const previous = rememberedOrbits
    .get(cameras)
    ?.get(`${subjectView ? "orbit" : "cloud"}:${active}`);
  const target = previous?.target ?? subject;
  if (previous) perspective.position.copy(previous.eye);
  perspective.lookAt(target);
  return { perspective, radius, target };
}

function orbitCamera(surface: HTMLCanvasElement, props: SpatialProps) {
  const { cameras, active, scale, subjectView } = props;
  const { perspective, radius, target } = orbitEndpoint(props);
  const controls = new OrbitControls(perspective, surface);
  controls.enableDamping = true;
  controls.dampingFactor = 0.13;
  controls.minDistance = scale * 0.15;
  controls.maxDistance = scale * 1000;
  controls.target.copy(target);
  controls.update();
  controls.addEventListener("change", () => {
    let byView = rememberedOrbits.get(cameras);
    if (!byView) rememberedOrbits.set(cameras, (byView = new Map()));
    const key = `${subjectView ? "orbit" : "cloud"}:${active}`;
    const current = byView.get(key);
    if (current) {
      current.eye.copy(perspective.position);
      current.target.copy(controls.target);
    } else {
      byView.set(key, {
        eye: perspective.position.clone(),
        target: controls.target.clone(),
      });
    }
  });
  return { perspective, controls, radius };
}

export function frustumDistance(scale: number, radius: number) {
  return Math.max(radius * 0.035, scale * 0.35);
}

function selectCamera(
  surface: HTMLCanvasElement,
  perspective: THREE.PerspectiveCamera,
  cameras: CalibratedPhoto[],
  pick: (id: string) => void,
) {
  let press: { x: number; y: number } | null = null;
  const down = (event: PointerEvent) => {
    press = { x: event.clientX, y: event.clientY };
  };
  const up = (event: PointerEvent) => {
    if (
      !press ||
      event.button !== 0 ||
      Math.hypot(press.x - event.clientX, press.y - event.clientY) > 6
    )
      return;
    const rect = surface.getBoundingClientRect();
    let nearest = 22;
    let id: string | undefined;
    for (const camera of cameras) {
      const projected = camera.center.clone().project(perspective);
      if (projected.z < -1 || projected.z > 1) continue;
      const x = ((projected.x + 1) * rect.width) / 2 + rect.left;
      const y = ((1 - projected.y) * rect.height) / 2 + rect.top;
      const distance = Math.hypot(x - event.clientX, y - event.clientY);
      if (distance < nearest) {
        nearest = distance;
        id = camera.photo.id;
      }
    }
    if (id) pick(id);
  };
  surface.addEventListener("pointerdown", down);
  surface.addEventListener("pointerup", up);
  return () => {
    surface.removeEventListener("pointerdown", down);
    surface.removeEventListener("pointerup", up);
  };
}

function CanvasOrbit({
  props,
  arrays,
}: {
  props: SpatialProps;
  arrays: Float32Array[];
}) {
  const t = useViewerCopy();
  const { cameras, active, scale, subject, subjectView, onSelect } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const selector = useRef(onSelect);
  selector.current = onSelect;
  useEffect(() => {
    const surface = canvas.current;
    // Prefer a software backing store here. On some Vulkan drivers a lost
    // WebGL surface also leaves accelerated 2D compositing blank.
    const context = surface?.getContext("2d", {
      alpha: false,
      willReadFrequently: true,
    });
    if (!surface || !context) return;
    const { perspective, controls, radius } = orbitCamera(surface, props);
    const frustums = cameras.map((camera) => ({
      camera,
      corners: photoCorners(camera, frustumDistance(scale, radius)),
    }));
    const point = new THREE.Vector3();
    const projected = new THREE.Vector3();
    const data = sampledClouds(arrays, 100000);
    const pixels = Math.min(1.5, window.devicePixelRatio || 1);
    let width = 0;
    let height = 0;
    let request = 0;

    const render = () => {
      request = 0;
      controls.update();
      perspective.updateMatrixWorld();
      context.fillStyle = "#080a09";
      context.fillRect(0, 0, width, height);
      for (const { values, stride } of data) {
        for (let i = 0; i + 5 < values.length; i += stride) {
          point
            .set(values[i], values[i + 1], values[i + 2])
            .project(perspective);
          if (
            Math.abs(point.x) > 1 ||
            Math.abs(point.y) > 1 ||
            Math.abs(point.z) > 1
          )
            continue;
          context.fillStyle = `rgb(${Math.round(values[i + 3] * 255)} ${Math.round(values[i + 4] * 255)} ${Math.round(values[i + 5] * 255)})`;
          context.fillRect(
            ((point.x + 1) * width) / 2,
            ((1 - point.y) * height) / 2,
            1.5,
            1.5,
          );
        }
      }
      for (const frustum of frustums) {
        projected.copy(frustum.camera.center).project(perspective);
        if (Math.abs(projected.z) > 1) continue;
        const x = ((projected.x + 1) * width) / 2;
        const y = ((1 - projected.y) * height) / 2;
        const corners = frustum.corners.map((corner) =>
          corner.clone().project(perspective),
        );
        context.beginPath();
        for (let index = 0; index < corners.length; index++) {
          const a = corners[index];
          if (Math.abs(a.z) > 1) continue;
          const ax = ((a.x + 1) * width) / 2;
          const ay = ((1 - a.y) * height) / 2;
          const b = corners[(index + 1) % corners.length];
          context.moveTo(x, y);
          context.lineTo(ax, ay);
          if (Math.abs(b.z) <= 1)
            context.lineTo(((b.x + 1) * width) / 2, ((1 - b.y) * height) / 2);
        }
        context.strokeStyle =
          frustum.camera.photo.id === active ? "#b5ed64" : "#e6e9e49e";
        context.lineWidth = 1;
        context.stroke();
      }
    };
    const schedule = () => {
      if (!request) request = requestAnimationFrame(render);
    };
    const resize = () => {
      width = surface.clientWidth;
      height = surface.clientHeight;
      if (!width || !height) return;
      surface.width = Math.round(width * pixels);
      surface.height = Math.round(height * pixels);
      context.setTransform(pixels, 0, 0, pixels, 0, 0);
      perspective.aspect = width / height;
      perspective.updateProjectionMatrix();
      schedule();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(surface);
    const unselect = selectCamera(surface, perspective, cameras, (id) =>
      selector.current(id),
    );
    controls.addEventListener("change", schedule);
    resize();
    return () => {
      cancelAnimationFrame(request);
      observer.disconnect();
      controls.removeEventListener("change", schedule);
      controls.dispose();
      unselect();
    };
  }, [active, arrays, cameras, scale, subject, subjectView]);
  return (
    <canvas
      className="ps-spatial-canvas ps-orbit-canvas"
      ref={canvas}
      aria-label={subjectView ? t.subjectView : t.pointCloudView}
    />
  );
}

export function PointCloud(props: SpatialProps) {
  const t = useViewerCopy();
  const {
    baseUrl,
    clouds,
    cameras,
    active,
    scale,
    subject,
    onSelect,
    subjectView,
    preferGpu = true,
  } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const selector = useRef(onSelect);
  selector.current = onSelect;
  const arrays = useClouds(baseUrl, clouds);
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    const surface = canvas.current;
    if (!surface || fallback || !preferGpu) return;
    let renderer: THREE.WebGLRenderer;
    try {
      const context = surface.getContext("webgl2", {
        alpha: false,
        antialias: true,
      });
      if (!context) throw new Error("WebGL 2 unavailable");
      renderer = new THREE.WebGLRenderer({ canvas: surface, context });
    } catch {
      setFallback(true);
      return;
    }
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#080a09");
    const { perspective, controls, radius } = orbitCamera(surface, props);
    const outlines: [THREE.Vector3[], THREE.Vector3[]] = [[], []];
    for (const calibration of cameras) {
      const vertices = photoCorners(
        calibration,
        frustumDistance(scale, radius),
      );
      const points = outlines[calibration.photo.id === active ? 1 : 0];
      for (let i = 0; i < vertices.length; i++) {
        points.push(
          calibration.center,
          vertices[i],
          vertices[i],
          vertices[(i + 1) % vertices.length],
        );
      }
    }
    const frustums = outlines.map((points, selected) => {
      const geometry = new THREE.BufferGeometry().setFromPoints(points);
      const material = new THREE.LineBasicMaterial({
        color: selected ? "#b5ed64" : "#e6e9e4",
        transparent: true,
        opacity: selected ? 1 : 0.62,
      });
      const frame = new THREE.LineSegments(geometry, material);
      scene.add(frame);
      return frame;
    });
    const positionsArray: number[] = [];
    const colorsArray: number[] = [];
    const color = new THREE.Color();
    for (const { values, stride } of sampledClouds(arrays, 360000)) {
      for (let i = 0; i + 5 < values.length; i += stride) {
        if (!Number.isFinite(values[i] + values[i + 1] + values[i + 2]))
          continue;
        positionsArray.push(values[i], values[i + 1], values[i + 2]);
        color.setRGB(
          values[i + 3],
          values[i + 4],
          values[i + 5],
          THREE.SRGBColorSpace,
        );
        colorsArray.push(color.r, color.g, color.b);
      }
    }
    const pointGeometry = new THREE.BufferGeometry();
    pointGeometry.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(positionsArray, 3),
    );
    pointGeometry.setAttribute(
      "color",
      new THREE.Float32BufferAttribute(colorsArray, 3),
    );
    const pointsMaterial = new THREE.PointsMaterial({
      size: 1.8,
      sizeAttenuation: false,
      vertexColors: true,
    });
    const points = new THREE.Points(pointGeometry, pointsMaterial);
    scene.add(points);
    const grid = new THREE.GridHelper(radius * 8, 24, 0x495447, 0x29312a);
    grid.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      perspective.up,
    );
    grid.position.copy(subject).addScaledVector(perspective.up, -radius * 0.42);
    scene.add(grid);

    let frame = 0;
    const paint = () => {
      frame = 0;
      controls.update();
      try {
        renderer.render(scene, perspective);
      } catch {
        setFallback(true);
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(paint);
    };
    controls.addEventListener("change", schedule);
    let lastWidth = 0;
    let lastHeight = 0;
    let lastPixelRatio = 0;
    const resize = () => {
      const width = surface.clientWidth;
      const height = surface.clientHeight;
      if (!width || !height) return;
      const ratio = Math.min(1.75, window.devicePixelRatio || 1);
      if (
        width === lastWidth &&
        height === lastHeight &&
        ratio === lastPixelRatio
      )
        return;
      lastWidth = width;
      lastHeight = height;
      if (ratio !== lastPixelRatio) renderer.setPixelRatio(ratio);
      lastPixelRatio = ratio;
      renderer.setSize(width, height, false);
      perspective.aspect = width / height;
      perspective.updateProjectionMatrix();
      schedule();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(surface);
    resize();
    const unselect = selectCamera(surface, perspective, cameras, (id) =>
      selector.current(id),
    );
    const lost = (event: Event) => {
      event.preventDefault();
      setFallback(true);
    };
    surface.addEventListener("webglcontextlost", lost);
    return () => {
      unselect();
      surface.removeEventListener("webglcontextlost", lost);
      observer.disconnect();
      cancelAnimationFrame(frame);
      controls.removeEventListener("change", schedule);
      controls.dispose();
      for (const line of frustums) {
        line.geometry.dispose();
        line.material.dispose();
      }
      pointGeometry.dispose();
      pointsMaterial.dispose();
      grid.geometry.dispose();
      grid.material.dispose();
      disposeRenderer(renderer);
    };
  }, [
    active,
    arrays,
    cameras,
    fallback,
    preferGpu,
    scale,
    subject,
    subjectView,
  ]);
  if (fallback || !preferGpu)
    return <CanvasOrbit props={props} arrays={arrays} />;
  return (
    <canvas
      className="ps-spatial-canvas ps-orbit-canvas"
      ref={canvas}
      aria-label={subjectView ? t.subjectView : t.pointCloudView}
    />
  );
}
