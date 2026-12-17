import * as THREE from "three";
import type { Mode, Photo } from "@scene";

export interface CalibratedPhoto {
  photo: Photo;
  center: THREE.Vector3;
  orientation: THREE.Quaternion;
  lens: THREE.Vector4;
}

const openCvToThree = new THREE.Matrix4().makeScale(1, -1, -1);

export function calibrate(photo: Photo): CalibratedPhoto | null {
  const { c2w, k, width, height } = photo;
  if (
    !c2w ||
    c2w.length !== 16 ||
    c2w.some((n) => !Number.isFinite(n)) ||
    !k ||
    k.length !== 4 ||
    k.some((n) => !Number.isFinite(n)) ||
    !(width > 0 && height > 0 && k[0] > 0 && k[1] > 0)
  )
    return null;
  const matrix = new THREE.Matrix4()
    .set(
      c2w[0],
      c2w[1],
      c2w[2],
      c2w[3],
      c2w[4],
      c2w[5],
      c2w[6],
      c2w[7],
      c2w[8],
      c2w[9],
      c2w[10],
      c2w[11],
      0,
      0,
      0,
      1,
    )
    .multiply(openCvToThree);
  const rotation = new THREE.Matrix4().extractRotation(matrix);
  const orientation = new THREE.Quaternion()
    .setFromRotationMatrix(rotation)
    .normalize();
  if (!Number.isFinite(orientation.lengthSq())) return null;
  return {
    photo,
    center: new THREE.Vector3().setFromMatrixPosition(matrix),
    orientation,
    lens: new THREE.Vector4(
      k[0] / width,
      k[1] / height,
      k[2] / width,
      k[3] / height,
    ),
  };
}

export function photoPoint(
  u: number,
  v: number,
  z: number,
  lens: THREE.Vector4,
) {
  return new THREE.Vector3(
    ((u - lens.z) * z) / lens.x,
    ((lens.w - v) * z) / lens.y,
    -z,
  );
}

export interface ViewPose {
  center: THREE.Vector3;
  orientation: THREE.Quaternion;
  lens: THREE.Vector4;
  aspect: number;
}

export function viewPose(
  from: CalibratedPhoto,
  to = from,
  t = 0,
  mode: "linear" | "panorama" | "spin" = "linear",
  subject?: THREE.Vector3,
): ViewPose {
  const center = from.center.clone().lerp(to.center, t);
  if (mode === "panorama") center.copy(from.center);
  if (mode === "spin" && subject) {
    const a = from.center.clone().sub(subject);
    const b = to.center.clone().sub(subject);
    const ra = a.length();
    const rb = b.length();
    if (ra > 1e-6 && rb > 1e-6) {
      a.divideScalar(ra);
      b.divideScalar(rb);
      const turn = new THREE.Quaternion().setFromUnitVectors(a, b);
      a.applyQuaternion(new THREE.Quaternion().slerp(turn, t));
      center.copy(subject).addScaledVector(a, THREE.MathUtils.lerp(ra, rb, t));
    }
  }
  return {
    center,
    orientation: from.orientation.clone().slerp(to.orientation, t),
    lens: from.lens.clone().lerp(to.lens, t),
    aspect: THREE.MathUtils.lerp(
      from.photo.width / from.photo.height,
      to.photo.width / to.photo.height,
      t,
    ),
  };
}

function monotoneTangent(left: number, right: number) {
  return left * right > 0 ? (2 * left * right) / (left + right) : 0;
}

function smoothValue(
  a: number,
  b: number,
  t: number,
  previous?: number,
  next?: number,
) {
  const delta = b - a;
  const start =
    previous === undefined ? delta : monotoneTangent(a - previous, delta);
  const end = next === undefined ? delta : monotoneTangent(delta, next - b);
  return (
    THREE.MathUtils.lerp(a, b, t * t * (3 - 2 * t)) +
    t * (1 - t) * ((1 - t) * start - t * end)
  );
}

function smoothVector(
  a: THREE.Vector3,
  b: THREE.Vector3,
  t: number,
  previous?: THREE.Vector3,
  next?: THREE.Vector3,
) {
  return new THREE.Vector3(
    smoothValue(a.x, b.x, t, previous?.x, next?.x),
    smoothValue(a.y, b.y, t, previous?.y, next?.y),
    smoothValue(a.z, b.z, t, previous?.z, next?.z),
  );
}

function orientationControl(
  base: THREE.Quaternion,
  previous?: THREE.Quaternion,
  next?: THREE.Quaternion,
) {
  if (!previous || !next) return base.clone();
  const inverse = base.clone().invert();
  const offset = new THREE.Vector3();
  for (const neighbor of [previous, next]) {
    const delta = inverse.clone().multiply(neighbor);
    const imaginary = new THREE.Vector3(delta.x, delta.y, delta.z);
    if (delta.w < 0) imaginary.negate();
    const sine = imaginary.length();
    if (sine > 1e-7)
      offset.addScaledVector(
        imaginary,
        Math.atan2(sine, Math.abs(delta.w)) / sine,
      );
  }
  const angle = offset.length() * -0.25;
  if (Math.abs(angle) < 1e-7) return base.clone();
  return base
    .clone()
    .multiply(
      new THREE.Quaternion().setFromAxisAngle(offset.normalize(), angle * 2),
    );
}

export function flightPose(
  from: CalibratedPhoto,
  to: CalibratedPhoto,
  t: number,
  mode: Mode,
  subject?: THREE.Vector3,
  retreat = 0,
  previous?: CalibratedPhoto,
  next?: CalibratedPhoto,
): ViewPose {
  const pose = viewPose(
    from,
    to,
    t,
    mode === "panorama" || mode === "spin" ? mode : "linear",
    subject,
  );
  if (mode === "classic") {
    const widen = 1 - 0.3 * THREE.MathUtils.clamp(retreat, 0, 1);
    pose.lens.x *= widen;
    pose.lens.y *= widen;
    return pose;
  }
  if (previous?.photo.group !== from.photo.group) previous = undefined;
  if (next?.photo.group !== to.photo.group) next = undefined;
  if ((!previous && !next) || t <= 0 || t >= 1) return pose;

  const a = orientationControl(
    from.orientation,
    previous?.orientation,
    to.orientation,
  );
  const b = orientationControl(
    to.orientation,
    from.orientation,
    next?.orientation,
  );
  pose.orientation.slerp(a.slerp(b, t), 2 * t * (1 - t)).normalize();
  for (let component = 0; component < 4; component++) {
    pose.lens.setComponent(
      component,
      smoothValue(
        from.lens.getComponent(component),
        to.lens.getComponent(component),
        t,
        previous?.lens.getComponent(component),
        next?.lens.getComponent(component),
      ),
    );
  }
  const aspect = (camera: CalibratedPhoto) =>
    camera.photo.width / camera.photo.height;
  pose.aspect = smoothValue(
    aspect(from),
    aspect(to),
    t,
    previous && aspect(previous),
    next && aspect(next),
  );

  if (mode === "wall" || mode === "walk" || (mode === "spin" && !subject)) {
    pose.center.copy(
      smoothVector(from.center, to.center, t, previous?.center, next?.center),
    );
  } else if (mode === "spin" && subject) {
    const offset = (camera: CalibratedPhoto) =>
      camera.center.clone().sub(subject);
    const start = offset(from);
    const end = offset(to);
    const before = previous && offset(previous);
    const after = next && offset(next);
    const startRadius = start.length();
    const endRadius = end.length();
    if (
      startRadius > 1e-6 &&
      endRadius > 1e-6 &&
      start.dot(end) > -0.8 * startRadius * endRadius
    ) {
      const radius = smoothValue(
        startRadius,
        endRadius,
        t,
        before?.length(),
        after?.length(),
      );
      const direction = smoothVector(
        start.normalize(),
        end.normalize(),
        t,
        before?.normalize(),
        after?.normalize(),
      );
      pose.center.copy(subject).addScaledVector(direction.normalize(), radius);
    }
  }
  return pose;
}

export function setViewCamera(
  camera: THREE.PerspectiveCamera,
  pose: ViewPose,
  aspect: number,
  unit: number,
  depthHint = 0,
) {
  const x = Math.min(1, pose.aspect / aspect);
  const y = Math.min(1, aspect / pose.aspect);
  const { x: fx, y: fy, z: cx, w: cy } = pose.lens;
  // Dense video cameras can be only millimeters apart. Set the reprojection
  // near plane from scene depth so the 24-bit depth buffer can separate surfaces.
  const near = Math.max(1e-6, unit * 0.0001, depthHint * 0.008);
  const far = Math.max(near * 10, unit * 5000);
  camera.position.copy(pose.center);
  camera.quaternion.copy(pose.orientation);
  camera.projectionMatrix.set(
    2 * fx * x,
    0,
    (1 - 2 * cx) * x,
    0,
    0,
    2 * fy * y,
    (2 * cy - 1) * y,
    0,
    0,
    0,
    -(far + near) / (far - near),
    (-2 * far * near) / (far - near),
    0,
    0,
    -1,
    0,
  );
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  camera.updateMatrixWorld(true);
}

function depthConfidence(
  vertices: Float32Array,
  columns: number,
  rows: number,
) {
  const reach = 3;
  const distances = new Float32Array(columns * rows).fill(reach);
  const z = (i: number) => -vertices[i * 3 + 2];
  // Seed a distance field at missing depth and sharp changes. Keep the two sides
  // of an occlusion independent so confidence never stretches a surface across it.
  function mark(a: number, b: number) {
    const near = Math.min(z(a), z(b));
    if (near > 0 && Math.max(z(a), z(b)) <= near * 1.1) return;
    distances[a] = 0;
    distances[b] = 0;
  }
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const i = y * columns + x;
      if (x + 1 < columns) mark(i, i + 1);
      if (y + 1 < rows) mark(i, i + columns);
    }
  }
  for (let i = 0; i < distances.length; i++) {
    if (i % columns)
      distances[i] = Math.min(distances[i], distances[i - 1] + 1);
    if (i >= columns)
      distances[i] = Math.min(distances[i], distances[i - columns] + 1);
  }
  for (let i = distances.length - 1; i >= 0; i--) {
    if (i % columns < columns - 1)
      distances[i] = Math.min(distances[i], distances[i + 1] + 1);
    if (i + columns < distances.length)
      distances[i] = Math.min(distances[i], distances[i + columns] + 1);
  }
  for (let i = 0; i < distances.length; i++) distances[i] /= reach;
  return distances;
}

export function depthGeometry(
  depth: Float32Array,
  columns: number,
  rows: number,
  lens: THREE.Vector4,
  discontinuity = 1.12,
) {
  if (columns < 2 || rows < 2 || columns * rows !== depth.length) return null;
  const vertices = new Float32Array(depth.length * 3);
  const uv = new Float32Array(depth.length * 2);
  for (let i = 0; i < depth.length; i++) {
    const u = (i % columns) / (columns - 1);
    const v = Math.floor(i / columns) / (rows - 1);
    const z = Number.isFinite(depth[i]) && depth[i] > 0 ? depth[i] : 0;
    vertices[i * 3] = ((u - lens.z) * z) / lens.x;
    vertices[i * 3 + 1] = ((lens.w - v) * z) / lens.y;
    vertices[i * 3 + 2] = -z;
    uv[i * 2] = u;
    uv[i * 2 + 1] = 1 - v;
  }

  const indices: number[] = [];
  function add(a: number, b: number, c: number) {
    const da = -vertices[a * 3 + 2];
    const db = -vertices[b * 3 + 2];
    const dc = -vertices[c * 3 + 2];
    const nearest = Math.min(da, db, dc);
    if (nearest > 0 && Math.max(da, db, dc) <= nearest * discontinuity)
      indices.push(a, b, c);
  }

  function continuity(a: number, b: number) {
    const da = -vertices[a * 3 + 2];
    const db = -vertices[b * 3 + 2];
    return da > 0 && db > 0 ? Math.max(da, db) / Math.min(da, db) : Infinity;
  }

  for (let y = 0; y < rows - 1; y++) {
    for (let x = 0; x < columns - 1; x++) {
      const a = y * columns + x;
      const b = a + 1;
      const c = a + columns;
      const d = c + 1;
      if (continuity(a, d) <= continuity(b, c)) {
        add(a, c, d);
        add(a, d, b);
      } else {
        add(a, c, b);
        add(b, c, d);
      }
    }
  }
  if (!indices.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(vertices, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geometry.setAttribute(
    "confidence",
    new THREE.BufferAttribute(depthConfidence(vertices, columns, rows), 1),
  );
  geometry.setIndex(indices);
  return geometry;
}

export function sceneScale(cameras: CalibratedPhoto[]) {
  const distances = cameras
    .map((camera, i) => {
      let distance = Infinity;
      for (let j = 0; j < cameras.length; j++) {
        if (j === i) continue;
        const candidate = camera.center.distanceTo(cameras[j].center);
        if (candidate > 1e-6 && candidate < distance) distance = candidate;
      }
      return distance;
    })
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  return distances[Math.floor(distances.length / 2)] ?? 1;
}

export function estimateSubject(cameras: CalibratedPhoto[], scale: number) {
  if (!cameras.length) return new THREE.Vector3();
  const matrix = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const sum = new THREE.Vector3();
  const fallback = new THREE.Vector3();
  for (const camera of cameras) {
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(
      camera.orientation,
    );
    const v = forward.toArray();
    const center = camera.center.toArray();
    fallback.addScaledVector(forward, scale * 3).add(camera.center);
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        const entry = (i === j ? 1 : 0) - v[i] * v[j];
        matrix[i * 3 + j] += entry;
        sum.setComponent(i, sum.getComponent(i) + entry * center[j]);
      }
    }
  }
  fallback.divideScalar(cameras.length);
  const solve = new THREE.Matrix3().set(
    matrix[0],
    matrix[1],
    matrix[2],
    matrix[3],
    matrix[4],
    matrix[5],
    matrix[6],
    matrix[7],
    matrix[8],
  );
  if (Math.abs(solve.determinant()) < 1e-6) return fallback;
  const solution = sum.applyMatrix3(solve.invert());
  const radius = Math.max(
    scale,
    ...cameras.map((camera) => camera.center.distanceTo(fallback)),
  );
  return solution.distanceTo(fallback) < radius * 8 ? solution : fallback;
}

export function assetUrl(baseUrl: string, asset: string) {
  return new URL(
    asset,
    new URL(baseUrl, globalThis.location?.href ?? "http://localhost/"),
  ).href;
}

export async function fetchFloats(url: string, signal?: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength % 4 !== 0) throw new Error("Invalid float buffer");
  const endian = new Uint8Array(new Uint32Array([1]).buffer)[0];
  if (endian === 1) return new Float32Array(bytes);
  const data = new DataView(bytes);
  return Float32Array.from({ length: bytes.byteLength / 4 }, (_, index) =>
    data.getFloat32(index * 4, true),
  );
}

export function loadImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    if (new URL(url, location.href).origin !== location.origin)
      image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Could not load ${url}`));
    image.src = url;
  });
}

// A low-frequency background surface is sampled *only* behind holes in the
// primary depth meshes. Never join the foreground triangles across occlusions.
export function backgroundGeometry(
  depth: Float32Array,
  width: number,
  height: number,
  lens: THREE.Vector4,
) {
  if (width * height !== depth.length || width < 2 || height < 2) return null;
  const cols = Math.min(width, 48),
    rows = Math.min(height, 48);
  let z = new Float32Array(cols * rows);
  const samples = Array.from({ length: z.length }, () => [] as number[]);
  for (let i = 0; i < depth.length; i++) {
    if (!(depth[i] > 0 && Number.isFinite(depth[i]))) continue;
    const x = Math.floor(((i % width) * cols) / width),
      y = Math.floor((Math.floor(i / width) * rows) / height);
    samples[y * cols + x].push(depth[i]);
  }
  for (let i = 0; i < samples.length; i++) {
    const cell = samples[i].sort((a, b) => a - b);
    if (cell.length) z[i] = cell[Math.floor(0.68 * cell.length)];
  }
  if (!z.some((x) => x > 0)) return null;
  // Propagate the farther surface into unseen cells. Blur reciprocal depth to
  // keep the fallback continuous while preserving the perspective of planes.
  for (let pass = 0; pass < Math.max(cols, rows); pass++) {
    let missing = false;
    const next = z.slice();
    for (let i = 0; i < z.length; i++) {
      if (z[i]) continue;
      next[i] = Math.max(
        i % cols ? z[i - 1] : 0,
        (i + 1) % cols ? z[i + 1] : 0,
        z[i - cols] || 0,
        z[i + cols] || 0,
      );
      if (!next[i]) missing = true;
    }
    z = next;
    if (!missing) break;
  }
  for (let pass = 0; pass < 3; pass++) {
    const next = z.slice();
    for (let i = 0; i < z.length; i++) {
      const c = z[i];
      next[i] =
        8 /
        (4 / c +
          1 / (i % cols ? z[i - 1] : c) +
          1 / ((i + 1) % cols ? z[i + 1] : c) +
          1 / (z[i - cols] || c) +
          1 / (z[i + cols] || c));
    }
    z = next;
  }
  return depthGeometry(z, cols, rows, lens, Infinity);
}
