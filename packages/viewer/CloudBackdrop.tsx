import { disposeRenderer } from "./webgl";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { prefetchClouds } from "./Spatial";
import * as THREE from "three";
import type { SceneManifest } from "@scene";
import { setViewCamera, type ViewPose } from "./geometry";

interface CloudBackdropProps {
  baseUrl: string;
  clouds: SceneManifest["clouds"];
  pose: ViewPose;
  scale: number;
  preferGpu: boolean;
  retreat: number;
}

const maxPoints = 90_000;
const emptyCloud = new Float32Array();
const pointVertex = `
  attribute vec3 pointColor;
  uniform float diameter;
  uniform float unitScale;
  varying vec3 tint;

  void main() {
    vec4 view = modelViewMatrix * vec4(position, 1.);
    gl_Position = projectionMatrix * view;
    float depth = max(-view.z, unitScale);
    float size = clamp(1.28 - log2(depth / unitScale) * .085, .55, 1.28);
    gl_PointSize = diameter * size;
    tint = mix(vec3(.20, .22, .21), clamp(pointColor, 0., 1.), .84);
  }
`;
const pointFragment = `
  uniform float opacity;
  varying vec3 tint;

  void main() {
    float radius = length(gl_PointCoord - vec2(.5)) * 2.;
    float core = 1. - smoothstep(.09, .46, radius);
    float halo = 1. - smoothstep(.08, 1., radius);
    gl_FragColor = vec4(tint, opacity * (.72 * core + .28 * halo));
  }
`;

async function readCloud(
  baseUrl: string,
  clouds: SceneManifest["clouds"],
  signal: AbortSignal,
) {
  const values = new Float32Array(maxPoints * 6);
  const declaredCount = clouds.reduce((count, part) => count + part.count, 0);
  const stride = Math.max(1, Math.ceil(declaredCount / maxPoints));
  let output = 0;
  let phase = 0;
  const arrays = await prefetchClouds(baseUrl, clouds);
  for (const [index, part] of clouds.entries()) {
    if (signal.aborted || output === values.length) break;
    const data = arrays[index];
    const rows = Math.min(Math.floor(data.length / 6), part.count);
    for (
      let point = phase;
      point < rows && output < values.length;
      point += stride
    ) {
      const start = point * 6;
      const valid = data.subarray(start, start + 6);
      if (!valid.every(Number.isFinite)) continue;
      values.set(valid, output);
      output += 6;
    }
    phase = (((phase - rows) % stride) + stride) % stride;
  }
  return values.subarray(0, output);
}

interface Painter {
  points: (values: Float32Array) => void;
  paint: (pose: ViewPose, scale: number, retreat: number) => void;
  dispose?: () => void;
}

function gpuPainter(canvas: HTMLCanvasElement): Painter {
  const context = canvas.getContext("webgl2", {
    alpha: true,
    antialias: false,
  });
  if (!context) throw new Error("WebGL 2 unavailable");
  const renderer = new THREE.WebGLRenderer({ canvas, context });
  renderer.setClearColor(0x000000, 0);
  const camera = new THREE.PerspectiveCamera();
  const scene = new THREE.Scene();
  const material = new THREE.ShaderMaterial({
    uniforms: {
      diameter: { value: 3 },
      unitScale: { value: 1 },
      opacity: { value: 0.4 },
    },
    vertexShader: pointVertex,
    fragmentShader: pointFragment,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const points = new THREE.Points(new THREE.BufferGeometry(), material);
  points.frustumCulled = false;
  scene.add(points);
  let width = 0;
  let height = 0;
  let pixels = 0;

  return {
    points(values) {
      points.geometry.dispose();
      points.geometry = new THREE.BufferGeometry();
      points.visible = values.length > 0;
      if (!values.length) return;
      const buffer = new THREE.InterleavedBuffer(values, 6);
      points.geometry.setAttribute(
        "position",
        new THREE.InterleavedBufferAttribute(buffer, 3, 0),
      );
      points.geometry.setAttribute(
        "pointColor",
        new THREE.InterleavedBufferAttribute(buffer, 3, 3),
      );
    },
    paint(pose, scale, retreat) {
      const nextWidth = canvas.clientWidth;
      const nextHeight = canvas.clientHeight;
      const nextPixels = Math.min(window.devicePixelRatio || 1, 1.5);
      if (!nextWidth || !nextHeight) return;
      if (
        nextWidth !== width ||
        nextHeight !== height ||
        nextPixels !== pixels
      ) {
        width = nextWidth;
        height = nextHeight;
        pixels = nextPixels;
        renderer.setPixelRatio(pixels);
        renderer.setSize(width, height, false);
      }
      setViewCamera(camera, pose, width / height, scale);
      material.uniforms.diameter.value = (3.8 + retreat * 3.6) * pixels;
      material.uniforms.unitScale.value = Math.max(scale, 1e-6);
      material.uniforms.opacity.value = 0.45 + retreat * 0.38;
      renderer.render(scene, camera);
    },
    dispose() {
      points.geometry.dispose();
      material.dispose();
      disposeRenderer(renderer);
    },
  };
}

function canvasPainter(canvas: HTMLCanvasElement): Painter | null {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  const camera = new THREE.PerspectiveCamera();
  const viewProjection = new THREE.Matrix4();
  const point = new THREE.Vector4();
  const colors = new Map<string, number[]>();
  let values: Float32Array = emptyCloud;

  function channel(value: number) {
    return Math.round(
      (0.15 + (0.84 * Math.round(12 * Math.min(1, Math.max(0, value)))) / 12) *
        255,
    );
  }

  return {
    points(data) {
      values = data;
      colors.clear();
      const stride = Math.max(1, Math.ceil(data.length / (17_000 * 6)));
      for (let row = 0; row < data.length; row += stride * 6) {
        const color = `rgb(${channel(data[row + 3])} ${channel(data[row + 4])} ${channel(data[row + 5])})`;
        const indices = colors.get(color);
        if (indices) indices.push(row);
        else colors.set(color, [row]);
      }
    },
    paint(pose, scale, retreat) {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const pixels = Math.min(window.devicePixelRatio || 1, 1.5);
      if (!width || !height) return;
      const deviceWidth = Math.round(width * pixels);
      const deviceHeight = Math.round(height * pixels);
      if (canvas.width !== deviceWidth || canvas.height !== deviceHeight) {
        canvas.width = deviceWidth;
        canvas.height = deviceHeight;
      }
      context.setTransform(pixels, 0, 0, pixels, 0, 0);
      context.clearRect(0, 0, width, height);
      setViewCamera(camera, pose, width / height, scale);
      viewProjection.multiplyMatrices(
        camera.projectionMatrix,
        camera.matrixWorldInverse,
      );
      const radius = 1.25 + 1.05 * retreat;
      const opacity = 0.36 + 0.38 * retreat;
      for (const [color, indices] of colors) {
        context.fillStyle = color;
        for (const i of indices) {
          point
            .set(values[i], values[i + 1], values[i + 2], 1)
            .applyMatrix4(viewProjection);
          const { x, y, z, w } = point;
          if (w <= 0 || Math.abs(x) > w || Math.abs(y) > w || Math.abs(z) > w)
            continue;
          const sx = (x / w + 1) * width * 0.5;
          const sy = (1 - y / w) * height * 0.5;
          context.globalAlpha = opacity * 0.32;
          context.fillRect(sx - radius, sy - radius, radius * 2, radius * 2);
          context.globalAlpha = opacity * 0.72;
          context.fillRect(sx - radius / 2, sy - radius / 2, radius, radius);
        }
      }
    },
  };
}

export function CloudBackdrop({
  baseUrl,
  clouds,
  pose,
  scale,
  preferGpu,
  retreat,
}: CloudBackdropProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const painter = useRef<Painter | null>(null);
  const frame = useRef({ pose, scale, retreat });
  const [fallback, setFallback] = useState(false);
  const [loaded, setLoaded] = useState<{
    baseUrl: string;
    clouds: SceneManifest["clouds"];
    values: Float32Array;
  }>();
  const withGpu = preferGpu && !fallback;
  const values =
    loaded?.baseUrl === baseUrl && loaded.clouds === clouds
      ? loaded.values
      : emptyCloud;
  const paint = useCallback(() => {
    const { pose, scale, retreat } = frame.current;
    try {
      painter.current?.paint(pose, scale, retreat);
    } catch {
      if (withGpu) setFallback(true);
    }
  }, [withGpu]);

  useEffect(() => {
    if (!clouds.length) return;
    const controller = new AbortController();
    void readCloud(baseUrl, clouds, controller.signal).then((values) => {
      if (!controller.signal.aborted) setLoaded({ baseUrl, clouds, values });
    });
    return () => controller.abort();
  }, [baseUrl, clouds]);

  useLayoutEffect(() => {
    const surface = canvas.current;
    if (!surface) return;
    try {
      painter.current = withGpu ? gpuPainter(surface) : canvasPainter(surface);
    } catch {
      if (withGpu) setFallback(true);
      return;
    }
    const contextLost = () => setFallback(true);
    surface.addEventListener("webglcontextlost", contextLost);
    const observer = new ResizeObserver(paint);
    observer.observe(surface);
    return () => {
      observer.disconnect();
      surface.removeEventListener("webglcontextlost", contextLost);
      painter.current?.dispose?.();
      painter.current = null;
    };
  }, [paint, withGpu]);

  useLayoutEffect(() => {
    painter.current?.points(values);
  }, [values, withGpu]);
  useLayoutEffect(() => {
    frame.current = { pose, scale, retreat };
    paint();
  }, [paint, pose, scale, retreat, values]);

  return (
    <canvas
      key={withGpu ? "gpu" : "canvas"}
      ref={canvas}
      className="ps-cloud-backdrop"
      aria-hidden="true"
      data-point-count={values.length / 6}
      data-renderer={withGpu ? "webgl" : "canvas2d"}
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        display: "block",
        pointerEvents: "none",
      }}
    />
  );
}
