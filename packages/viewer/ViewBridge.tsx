import { disposeRenderer } from "./webgl";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { insetPose } from "./Collection";
import * as THREE from "three";
import { photoPoint, setViewCamera, viewPose } from "./geometry";
import type { ViewPose } from "./geometry";
import {
  frustumDistance,
  orbitEndpoint,
  sampledClouds,
  topViewFrame,
  useClouds,
  worldUp,
} from "./Spatial";
import type { SpatialProps } from "./Spatial";

type Mode = "photo" | "cloud" | "top" | "orbit";

interface Props extends Omit<SpatialProps, "onSelect" | "subjectView"> {
  from: Mode;
  to: Mode;
  progress: number | null;
  insetPhoto?: boolean;
}

const background = "#080a09";
const lime = "#b5ed64";
const outline = "#d0d8cf";
const imageCorners = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
] as const;

function endpoint(
  mode: Mode,
  props: Props,
  width: number,
  height: number,
  arrays: Float32Array[],
): ViewPose {
  const { active, cameras, subject, scale } = props;
  const calibration =
    cameras.find((photo) => photo.photo.id === active) ?? cameras[0];
  if (mode === "photo" && calibration)
    return props.insetPhoto
      ? insetPose(viewPose(calibration))
      : viewPose(calibration);
  const aspect = width / height;
  if (mode === "top") {
    const frame = topViewFrame(cameras, subject, scale, width, height, arrays);
    const focal = 0.5 / Math.tan(THREE.MathUtils.degToRad(15));
    const center = frame.right
      .clone()
      .multiplyScalar(frame.center.x)
      .addScaledVector(frame.forward, frame.center.y)
      .addScaledVector(
        frame.up,
        subject.dot(frame.up) + (height * focal) / frame.unit,
      );
    const rotation = new THREE.Matrix4().makeBasis(
      frame.right,
      frame.forward,
      frame.up,
    );
    return {
      center,
      aspect,
      orientation: new THREE.Quaternion().setFromRotationMatrix(rotation),
      lens: new THREE.Vector4(focal / aspect, focal, 0.5, 0.5),
    };
  }
  const { perspective } = orbitEndpoint({
    cameras,
    active,
    subject,
    scale,
    subjectView: mode === "orbit",
  });
  const focal = 0.5 / Math.tan(THREE.MathUtils.degToRad(perspective.fov / 2));
  return {
    center: perspective.position,
    orientation: perspective.quaternion,
    aspect,
    lens: new THREE.Vector4(focal / aspect, focal, 0.5, 0.5),
  };
}

function segments(cameras: Props["cameras"], active: string, distance: number) {
  const plain: number[] = [];
  const selected: number[] = [];
  const step = Math.max(1, Math.ceil(cameras.length / 240));
  cameras.forEach((camera, index) => {
    const highlighted = camera.photo.id === active;
    if (!highlighted && index % step) return;
    const vertices = imageCorners.map(([u, v]) =>
      photoPoint(u, v, distance, camera.lens)
        .applyQuaternion(camera.orientation)
        .add(camera.center)
        .toArray(),
    );
    const output = highlighted ? selected : plain;
    for (let i = 0; i < vertices.length; i++) {
      output.push(
        ...camera.center.toArray(),
        ...vertices[i],
        ...vertices[i],
        ...vertices[(i + 1) % vertices.length],
      );
    }
  });
  return [new Float32Array(plain), new Float32Array(selected)] as const;
}

function cloudPalette(arrays: Float32Array[], cap: number) {
  const bins = new Map<number, number[]>();
  for (const { values, stride } of sampledClouds(arrays, cap)) {
    for (let i = 0; i + 5 < values.length; i += stride) {
      const r = Math.min(7, Math.max(0, Math.round(values[i + 3] * 7)));
      const g = Math.min(7, Math.max(0, Math.round(values[i + 4] * 7)));
      const b = Math.min(7, Math.max(0, Math.round(values[i + 5] * 7)));
      const key = r * 64 + g * 8 + b;
      if (!Number.isFinite(key + values[i] + values[i + 1] + values[i + 2]))
        continue;
      let bin = bins.get(key);
      if (!bin) bins.set(key, (bin = []));
      bin.push(values[i], values[i + 1], values[i + 2]);
    }
  }
  return Array.from(bins, ([key, points]) => {
    const color = [Math.floor(key / 64), Math.floor(key / 8) % 8, key % 8].map(
      (value) => Math.round(30 + value * 31),
    );
    return {
      color,
      css: `rgb(${color.join(" ")})`,
      points: new Float32Array(points),
    };
  });
}

type Palette = ReturnType<typeof cloudPalette>;
type Lines = ReturnType<typeof segments>;
type Painter = {
  size: (width: number, height: number) => void;
  data: (palette: Palette, lines: Lines) => void;
  draw: (camera: THREE.Camera) => void;
  dispose: () => void;
};

function canvasPainter(canvas: HTMLCanvasElement): Painter | null {
  const context = canvas.getContext("2d", {
    alpha: false,
    willReadFrequently: true,
  });
  if (!context) return null;
  let palette: Palette = [];
  let lines: Lines = [new Float32Array(), new Float32Array()];
  let width = 0;
  let height = 0;
  const view = new THREE.Matrix4();
  const lineA = new THREE.Vector4();
  const lineB = new THREE.Vector4();
  return {
    size(w, h) {
      width = w;
      height = h;
      canvas.width = w;
      canvas.height = h;
    },
    data(colors, geometry) {
      palette = colors;
      lines = geometry;
    },
    draw(camera) {
      context.fillStyle = background;
      context.fillRect(0, 0, width, height);
      const m = view.multiplyMatrices(
        camera.projectionMatrix,
        camera.matrixWorldInverse,
      ).elements;
      for (const { css, points } of palette) {
        context.fillStyle = css;
        for (let i = 0; i < points.length; i += 3) {
          const x = points[i],
            y = points[i + 1],
            z = points[i + 2];
          const w = m[3] * x + m[7] * y + m[11] * z + m[15];
          if (w <= 0) continue;
          const nx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
          const ny = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
          if (Math.abs(nx) > 1 || Math.abs(ny) > 1) continue;
          context.fillRect(
            ((nx + 1) * width) / 2,
            ((1 - ny) * height) / 2,
            1.55,
            1.55,
          );
        }
      }
      for (const [index, geometry] of lines.entries()) {
        context.strokeStyle = index ? lime : "#aab8aa9e";
        context.lineWidth = index ? 1.7 : 0.85;
        context.beginPath();
        for (let i = 0; i < geometry.length; i += 6) {
          lineA
            .set(geometry[i], geometry[i + 1], geometry[i + 2], 1)
            .applyMatrix4(view);
          lineB
            .set(geometry[i + 3], geometry[i + 4], geometry[i + 5], 1)
            .applyMatrix4(view);
          if (lineA.w <= 0 || lineB.w <= 0) continue;
          context.moveTo(
            ((lineA.x / lineA.w + 1) * width) / 2,
            ((1 - lineA.y / lineA.w) * height) / 2,
          );
          context.lineTo(
            ((lineB.x / lineB.w + 1) * width) / 2,
            ((1 - lineB.y / lineB.w) * height) / 2,
          );
        }
        context.stroke();
      }
    },
    dispose() {},
  };
}

function gpuPainter(canvas: HTMLCanvasElement): Painter | null {
  let renderer: THREE.WebGLRenderer;
  try {
    const context = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
    });
    if (!context) return null;
    renderer = new THREE.WebGLRenderer({ canvas, context });
  } catch {
    return null;
  }
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(background);
  const pointMaterial = new THREE.PointsMaterial({
    size: 1.7,
    sizeAttenuation: false,
    vertexColors: true,
  });
  const pointMesh = new THREE.Points(new THREE.BufferGeometry(), pointMaterial);
  const plain = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({
      color: outline,
      transparent: true,
      opacity: 0.58,
    }),
  );
  const selected = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: lime }),
  );
  selected.renderOrder = 1;
  scene.add(pointMesh, plain, selected);
  return {
    size: (width, height) => renderer.setSize(width, height, false),
    data(palette, lines) {
      const count = palette.reduce(
        (total, bin) => total + bin.points.length,
        0,
      );
      const coordinates = new Float32Array(count);
      const colors = new Float32Array(count);
      const color = new THREE.Color();
      let offset = 0;
      for (const bin of palette) {
        const [r, g, b] = bin.color;
        color.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
        coordinates.set(bin.points, offset);
        for (let i = offset; i < offset + bin.points.length; i += 3) {
          colors[i] = color.r;
          colors[i + 1] = color.g;
          colors[i + 2] = color.b;
        }
        offset += bin.points.length;
      }
      pointMesh.geometry.dispose();
      pointMesh.geometry = new THREE.BufferGeometry();
      pointMesh.geometry.setAttribute(
        "position",
        new THREE.BufferAttribute(coordinates, 3),
      );
      pointMesh.geometry.setAttribute(
        "color",
        new THREE.BufferAttribute(colors, 3),
      );
      for (const [mesh, values] of [
        [plain, lines[0]],
        [selected, lines[1]],
      ] as const) {
        mesh.geometry.dispose();
        mesh.geometry = new THREE.BufferGeometry();
        mesh.geometry.setAttribute(
          "position",
          new THREE.BufferAttribute(values, 3),
        );
      }
    },
    draw: (camera) => renderer.render(scene, camera),
    dispose() {
      for (const mesh of [pointMesh, plain, selected]) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
      disposeRenderer(renderer);
    },
  };
}

export function ViewBridge(props: Props) {
  const {
    from,
    to,
    progress,
    active,
    cameras,
    subject,
    scale,
    baseUrl,
    clouds,
    preferGpu,
  } = props;
  const surface = useRef<HTMLCanvasElement>(null);
  const hardware = useRef<HTMLCanvasElement>(null);
  const painter = useRef<Painter | null>(null);
  const [gpuFailed, setGpuFailed] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const cloudArrays = useClouds(baseUrl, clouds);
  const accelerated = preferGpu && !gpuFailed;
  const palette = useMemo(
    () => cloudPalette(cloudArrays, accelerated ? 90000 : 12000),
    [cloudArrays, accelerated],
  );
  const frustums = useMemo(
    () =>
      segments(
        cameras,
        active,
        frustumDistance(
          scale,
          orbitEndpoint({ active, cameras, scale, subject }).radius,
        ),
      ),
    [active, cameras, scale, subject],
  );
  const projection = useRef(new THREE.PerspectiveCamera());
  const up = useMemo(() => worldUp(cameras), [cameras]);
  const anchors = useMemo(
    () =>
      size.width > 0 && size.height > 0
        ? ([
            endpoint(from, props, size.width, size.height, cloudArrays),
            endpoint(to, props, size.width, size.height, cloudArrays),
          ] as const)
        : null,
    [active, cameras, from, scale, size, subject, to, cloudArrays],
  );

  useLayoutEffect(() => {
    const canvas = surface.current;
    if (!canvas) return;
    const gpu = hardware.current;
    const accelerated = preferGpu && !gpuFailed && gpu ? gpuPainter(gpu) : null;
    if (preferGpu && !gpuFailed && !accelerated) setGpuFailed(true);
    if (gpu) gpu.style.visibility = accelerated ? "visible" : "hidden";
    canvas.style.visibility = accelerated ? "hidden" : "visible";
    painter.current = accelerated ?? canvasPainter(canvas);
    const measure = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      setSize((last) =>
        last.width === width && last.height === height
          ? last
          : { width, height },
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    const lost = (event: Event) => {
      event.preventDefault();
      setGpuFailed(true);
    };
    gpu?.addEventListener("webglcontextlost", lost);
    measure();
    return () => {
      observer.disconnect();
      gpu?.removeEventListener("webglcontextlost", lost);
      painter.current?.dispose();
      painter.current = null;
    };
  }, [gpuFailed, preferGpu]);

  useLayoutEffect(() => {
    if (size.width > 0 && size.height > 0)
      painter.current?.size(size.width, size.height);
  }, [gpuFailed, preferGpu, size]);

  useLayoutEffect(() => {
    painter.current?.data(palette, frustums);
  }, [frustums, gpuFailed, palette, preferGpu]);

  useLayoutEffect(() => {
    if (progress === null || !anchors || !painter.current) return;
    const [start, end] = anchors;
    const t = THREE.MathUtils.clamp(progress, 0, 1);
    const lift = start.center.distanceTo(end.center) * 0.12 * 4 * t * (1 - t);
    const center = start.center
      .clone()
      .lerp(end.center, t)
      .addScaledVector(up, lift);
    const orientation = start.orientation.clone().slerp(end.orientation, t);
    // Follow the observed surface instead of turning in place while the
    // camera climbs. Both end targets lie on their actual optical axes.
    const focus = (mode: Mode, pose: ViewPose) => {
      const look = new THREE.Vector3(0, 0, -1).applyQuaternion(
        pose.orientation,
      );
      const range =
        mode === "photo"
          ? cameras.find((c) => c.photo.id === active)?.photo.planeDepth
          : mode === "top"
            ? pose.center.clone().sub(subject).dot(up)
            : pose.center.distanceTo(subject);
      return pose.center
        .clone()
        .addScaledVector(
          look,
          Math.max(scale, range ?? pose.center.distanceTo(subject)),
        );
    };
    const aim = focus(from, start).lerp(focus(to, end), t).sub(center);
    if (aim.lengthSq() > 1e-10) {
      const look = new THREE.Vector3(0, 0, -1).applyQuaternion(orientation);
      orientation.premultiply(
        new THREE.Quaternion().setFromUnitVectors(look, aim.normalize()),
      );
    }
    const lens = start.lens.clone().lerp(end.lens, t);
    lens.x = Math.exp(
      THREE.MathUtils.lerp(Math.log(start.lens.x), Math.log(end.lens.x), t),
    );
    lens.y = Math.exp(
      THREE.MathUtils.lerp(Math.log(start.lens.y), Math.log(end.lens.y), t),
    );
    const widen = 1 - 0.24 * Math.sin(t * Math.PI) ** 2;
    lens.x *= widen;
    lens.y *= widen;
    const aspect = THREE.MathUtils.lerp(start.aspect, end.aspect, t);
    setViewCamera(
      projection.current,
      { center, orientation, lens, aspect },
      size.width / size.height,
      scale,
    );
    try {
      painter.current.draw(projection.current);
    } catch {
      if (preferGpu) setGpuFailed(true);
    }
  }, [
    anchors,
    frustums,
    gpuFailed,
    palette,
    preferGpu,
    progress,
    scale,
    size,
    up,
    from,
    to,
    subject,
    cameras,
    active,
  ]);

  return (
    <>
      <canvas
        ref={surface}
        className="ps-spatial-canvas"
        style={{ pointerEvents: "none" }}
        aria-hidden="true"
      />
      {accelerated && (
        <canvas
          ref={hardware}
          className="ps-spatial-canvas"
          style={{ pointerEvents: "none", visibility: "hidden" }}
          aria-hidden="true"
        />
      )}
    </>
  );
}
