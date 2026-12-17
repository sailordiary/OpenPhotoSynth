import { disposeRenderer } from "./webgl";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { collectionFit, insetPose } from "./Collection";
import * as THREE from "three";
import type { Mode } from "@scene";
import {
  assetUrl,
  backgroundGeometry,
  depthGeometry,
  fetchFloats,
  flightPose,
  loadImage,
  setViewCamera,
} from "./geometry";
import type { CalibratedPhoto, ViewPose } from "./geometry";

interface CachedMesh {
  texture: THREE.Texture;
  depth: THREE.BufferGeometry | null;
  background: THREE.BufferGeometry | null;
  plane: THREE.BufferGeometry;
}

interface CacheEntry {
  value?: CachedMesh | null;
}
interface FreeCompanion {
  anchor: string;
  camera?: CalibratedPhoto;
  strength: number;
  progress: number;
  fillOnly: boolean;
  timestamp: number;
}

interface Frame {
  from: CalibratedPhoto;
  to: CalibratedPhoto;
  t: number;
  mode: Mode;
  scale: number;
  subject?: THREE.Vector3;
  previous?: CalibratedPhoto;
  next?: CalibratedPhoto;
  retreat?: number;
  pose?: ViewPose;
}

const sourceVertex = `
  attribute float confidence;
  varying vec2 vUv;
  varying float vConfidence;
  void main() {
    vUv = uv;
    vConfidence = confidence;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
  }
`;

const sourceFragment = `
  uniform sampler2D photo;
  uniform vec2 viewport;
  varying vec2 vUv;
  varying float vConfidence;
  void main() {
    // A triangle that spans a depth edge can project a few source texels
    // over hundreds of pixels. Reject folds and taper stretched fragments.
    vec2 dx = dFdx(vUv) * viewport.x;
    vec2 dy = dFdy(vUv) * viewport.y;
    float density = abs(dx.x * dy.y - dx.y * dy.x);
    if (density < .16) discard;
    vec2 edge = min(vUv, 1. - vUv);
    float distance = min(edge.x, edge.y);
    float border = mix(.58, 1., smoothstep(0., .045, distance)) * mix(.45, 1., smoothstep(0., .012, distance));
    float trust = mix(.27, 1., smoothstep(0., 1., vConfidence)) * border * smoothstep(.16, .62, density);
    // Store premultiplied linear color so filtering against empty pixels cannot
    // pull black into a moving silhouette.
    gl_FragColor = vec4(texture2D(photo, vUv).rgb * trust, trust);
    #include <colorspace_fragment>
  }
`;

const compositionVertex = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0., 1.);
  }
`;

const compositionFragment = `
  uniform sampler2D backup;
  uniform bool useBackup;
  uniform float backupWeight;
  uniform sampler2D first;
  uniform sampler2D second;
  uniform sampler2D firstDepth;
  uniform sampler2D secondDepth;
  uniform sampler2D firstPhoto;
  uniform sampler2D secondPhoto;
  uniform vec2 firstFit;
  uniform vec2 secondFit;
  uniform vec2 texel;
  uniform bool compareDepth;
  uniform bool exactPhotoFill;
  uniform bool alternateOnly;
  uniform vec2 available;
  uniform vec2 stillAvailable;
  uniform float secondaryStrength;
  uniform float progress;
  varying vec2 vUv;
  vec4 fittedPhoto(sampler2D photo, vec2 fit) {
    vec2 uv = (vUv - .5) / fit + .5;
    if (any(lessThan(uv, vec2(0.))) || any(greaterThan(uv, vec2(1.)))) return vec4(0.);
    return texture2D(photo, uv);
  }

  float inverseZ(sampler2D depth, vec2 at) {
    return 1. - texture2D(depth, at).r;
  }

  float confidence(sampler2D color, vec4 sampleColor, float gradient) {
    if (sampleColor.a < .005 || (sampleColor.a > .98 && gradient < .04)) return sampleColor.a;
    vec2 d = 2.5 * texel;
    float surrounds = (texture2D(color, vUv + vec2(d.x, d.y)).a + texture2D(color, vUv - vec2(d.x, d.y)).a
      + texture2D(color, vUv + vec2(d.x, -d.y)).a + texture2D(color, vUv + vec2(-d.x, d.y)).a) * .25;
    return sampleColor.a * mix(.59, 1., surrounds) * (1. - .28 * smoothstep(.08, .7, gradient));
  }

  vec4 spanCrack(sampler2D color, sampler2D depth, vec2 offset) {
    vec2 a = vUv - offset;
    vec2 b = vUv + offset;
    if (any(lessThan(a, vec2(0.))) || any(greaterThan(b, vec2(1.)))) return vec4(0.);
    vec4 left = texture2D(color, a);
    vec4 right = texture2D(color, b);
    float trust = min(left.a, right.a);
    if (trust < .20) return vec4(0.);
    float firstZ = inverseZ(depth, a);
    float secondZ = inverseZ(depth, b);
    float jump = abs(firstZ - secondZ) / max(max(firstZ, secondZ), 1e-7);
    trust *= 1. - smoothstep(.07, .16, jump);
    return vec4((left.rgb + right.rgb) / (left.a + right.a), trust);
  }

  vec4 closeCrack(sampler2D color, sampler2D depth) {
    vec4 x = spanCrack(color, depth, vec2(1.5 * texel.x, 0.));
    vec4 y = spanCrack(color, depth, vec2(0., 1.5 * texel.y));
    if (max(x.a, y.a) < .20) {
      x = spanCrack(color, depth, vec2(3.5 * texel.x, 0.)) * vec4(1., 1., 1., .58);
      y = spanCrack(color, depth, vec2(0., 3.5 * texel.y)) * vec4(1., 1., 1., .58);
    }
    return vec4((x.rgb * x.a + y.rgb * y.a) / max(x.a + y.a, .00001), max(x.a, y.a));
  }

  void main() {
    vec4 a = texture2D(first, vUv);
    vec4 b = texture2D(second, vUv);
    a.rgb /= max(a.a, .00001);
    b.rgb /= max(b.a, .00001);
    float aConfidence = confidence(first, a, fwidth(a.a)) * available.x;
    float bConfidence = confidence(second, b, fwidth(b.a)) * available.y * secondaryStrength;
    float time = smoothstep(0., 1., progress);
    vec2 photoWeight = vec2(1. - time, time);
    if (available.x < .5) photoWeight = vec2(0., 1.);
    if (available.y < .5 || alternateOnly) photoWeight = vec2(1., 0.);
    float aw = photoWeight.x * pow(aConfidence, 1.45);
    float bw = photoWeight.y * pow(bConfidence, 1.45);
    vec2 depthSuitability = vec2(1.);
    // Both passes use the same virtual camera. Inverse z is affine in the
    // framebuffer depth, so relative differences do not depend on scene scale.
    if (compareDepth && !alternateOnly && min(aConfidence, bConfidence) > .12) {
      float ia = inverseZ(firstDepth, vUv);
      float ib = inverseZ(secondDepth, vUv);
      float delta = (ia - ib) / max(max(ia, ib), 1e-7);
      float middle = exactPhotoFill ? smoothstep(0., .22, min(progress, 1. - progress)) : 1.;
      middle *= smoothstep(.10, .45, min(aConfidence, bConfidence));
      depthSuitability.x -= middle * smoothstep(.08, .24, -delta);
      depthSuitability.y -= middle * smoothstep(.08, .24, delta);
    }
    float aCoverage = smoothstep(.035, .70, aConfidence);
    float bCoverage = smoothstep(.035, .70, bConfidence);
    float aReveal = smoothstep(0., .52, 1. - progress);
    float bReveal = smoothstep(0., .52, progress);
    if (available.x < .5 && (!exactPhotoFill || stillAvailable.x < .5)) bReveal = 1.;
    if (available.y < .5 && (!exactPhotoFill || stillAvailable.y < .5)) aReveal = 1.;
    if (alternateOnly) {
      aReveal = 1.;
      bReveal = .42;
      bw = .24 * bConfidence * (1. - aCoverage);
    }
    // Back up an uncertain silhouette with the other observed view while fading
    // visible changes in over time.
    aw += .25 * aConfidence * (1. - bCoverage) * aReveal;
    if (!alternateOnly) bw += .25 * bConfidence * (1. - aCoverage) * bReveal;
    aw *= depthSuitability.x;
    bw *= depthSuitability.y;
    float covered = max(aCoverage * aReveal, bCoverage * bReveal);
    vec3 color = (a.rgb * aw + b.rgb * bw) / max(aw + bw, .00001) * covered;

    if (compareDepth && covered < .72) {
      vec4 fillA = aConfidence < .25 && aReveal > .10 && available.x > .5 ? closeCrack(first, firstDepth) : vec4(0.);
      vec4 fillB = bConfidence < .25 && bReveal > .10 && available.y > .5 ? closeCrack(second, secondDepth) : vec4(0.);
      float fa = fillA.a * aReveal;
      float fb = fillB.a * bReveal;
      float fill = (1. - covered) * max(fa, fb) * .82;
      color += (fa * fillA.rgb + fb * fillB.rgb) / max(fa + fb, .00001) * fill;
      covered += fill;
    }

    // Fill gaps in the depth mesh near each photograph's exact pose.
    if (exactPhotoFill && covered < .999 && ((progress < .14 && stillAvailable.x > .5) || (progress > .86 && stillAvailable.y > .5))) {
      vec4 photo = progress < .5 ? fittedPhoto(firstPhoto, firstFit) : fittedPhoto(secondPhoto, secondFit);
      float fill = (1. - smoothstep(0., .14, min(progress, 1. - progress))) * photo.a * (1. - covered);
      color += photo.rgb * fill;
      covered += fill;
    }
    // Prefer a second real observation to an extrapolated triangle. Only
    // missing coverage reaches this pass, never the settled source image.
    if (useBackup && covered < .999) {
      vec4 more = texture2D(backup,vUv);
      float confidence = smoothstep(.01,.52,more.a);
      float amount = (1. - covered) * confidence * backupWeight;
      color += amount * more.rgb / max(more.a,.001);
      covered += amount;
    }
    gl_FragColor = vec4(color / max(covered, .00001), covered);
    #include <colorspace_fragment>
  }
`;

class ReprojectionRenderer {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly composite = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera();
  private readonly screen = new THREE.Camera();
  private readonly a = new THREE.WebGLRenderTarget(1, 1, {
    depthTexture: new THREE.DepthTexture(1, 1),
  });
  private readonly b = new THREE.WebGLRenderTarget(1, 1, {
    depthTexture: new THREE.DepthTexture(1, 1),
  });
  private readonly backup = new THREE.WebGLRenderTarget(1, 1);
  private readonly warmTarget = new THREE.WebGLRenderTarget(1, 1);
  private readonly surface = new THREE.ShaderMaterial({
    uniforms: {
      photo: { value: null as THREE.Texture | null },
      viewport: { value: new THREE.Vector2(1, 1) },
    },
    vertexShader: sourceVertex,
    fragmentShader: sourceFragment,
    side: THREE.FrontSide,
    toneMapped: false,
  });
  private readonly material = new THREE.ShaderMaterial({
    uniforms: {
      backup: { value: this.backup.texture },
      useBackup: { value: false },
      backupWeight: { value: 1 },
      first: { value: this.a.texture },
      second: { value: this.b.texture },
      firstDepth: { value: this.a.depthTexture },
      secondDepth: { value: this.b.depthTexture },
      firstPhoto: { value: null as THREE.Texture | null },
      secondPhoto: { value: null as THREE.Texture | null },
      firstFit: { value: new THREE.Vector2(1, 1) },
      secondFit: { value: new THREE.Vector2(1, 1) },
      texel: { value: new THREE.Vector2(1, 1) },
      compareDepth: { value: true },
      exactPhotoFill: { value: true },
      alternateOnly: { value: false },
      available: { value: new THREE.Vector2(1, 1) },
      stillAvailable: { value: new THREE.Vector2(1, 1) },
      secondaryStrength: { value: 1 },
      progress: { value: 0 },
    },
    vertexShader: compositionVertex,
    fragmentShader: compositionFragment,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  private readonly quad = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    this.material,
  );
  private readonly placeholder = new THREE.BufferGeometry();
  private readonly mesh = new THREE.Mesh(this.placeholder, this.surface);
  private readonly cache = new Map<string, CacheEntry>();
  private readonly controller = new AbortController();
  private warmed: CalibratedPhoto[] = [];
  private freeCompanion?: FreeCompanion;
  private width = 0;
  private height = 0;
  private disposed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly baseUrl: string,
    private readonly requestDraw: () => void,
  ) {
    const context = canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      premultipliedAlpha: false,
    });
    if (!context) throw new Error("WebGL 2 unavailable");
    this.renderer = new THREE.WebGLRenderer({ canvas, context });
    this.renderer.setClearColor(0x000000, 0);
    this.mesh.frustumCulled = false;
    this.quad.frustumCulled = false;
    this.scene.add(this.mesh);
    this.composite.add(this.quad);
    try {
      this.renderer.compile(this.composite, this.screen);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  warm(cameras: CalibratedPhoto[]) {
    this.warmed = cameras;
    for (const camera of cameras) this.load(camera);
  }

  private alternate(from: CalibratedPhoto, scale: number) {
    let best: CalibratedPhoto | undefined;
    let score = Infinity;
    for (const camera of this.warmed) {
      if (
        camera.photo.group !== from.photo.group ||
        !from.photo.neighbors.includes(camera.photo.id) ||
        !this.cache.get(camera.photo.id)?.value?.depth
      )
        continue;
      const angle = from.orientation.angleTo(camera.orientation);
      const distance = from.center.distanceTo(camera.center) / scale;
      const cost = angle + distance * 0.16;
      if (angle < 0.43 && distance < 3.0 && cost < score) {
        best = camera;
        score = cost;
      }
    }
    return best;
  }

  private freeSource(frame: Frame, samePhoto: boolean, panorama: boolean) {
    const { from, to, t, scale } = frame;
    const camera = samePhoto
      ? !panorama
        ? this.alternate(from, scale)
        : undefined
      : to;
    const cached = camera && this.load(camera).value;
    const target = cached && (panorama || cached.depth) ? camera : undefined;
    const now = performance.now();
    const source =
      this.freeCompanion?.anchor === from.photo.id
        ? this.freeCompanion
        : {
            anchor: from.photo.id,
            strength: 0,
            camera: target,
            progress: t,
            fillOnly: samePhoto,
            timestamp: now,
          };
    const dt = Math.min(50, now - source.timestamp);
    source.timestamp = now;
    if (target?.photo.id !== source.camera?.photo.id) {
      source.strength = Math.max(0, source.strength - dt / 70);
      if (source.strength === 0) source.camera = target;
    } else if (target) {
      source.strength = Math.min(1, source.strength + dt / 105);
      source.progress = t;
      source.fillOnly = samePhoto;
    }
    this.freeCompanion = source;
    if (
      (source.camera && source.strength < 1) ||
      source.camera?.photo.id !== target?.photo.id
    )
      this.requestDraw();
    return source;
  }

  settle() {
    this.freeCompanion = undefined;
  }

  private load(calibration: CalibratedPhoto) {
    const { photo, lens } = calibration;
    const cached = this.cache.get(photo.id);
    if (cached) {
      this.cache.delete(photo.id);
      this.cache.set(photo.id, cached);
      return cached;
    }

    const optionalDepth =
      photo.depth && photo.depthSize
        ? fetchFloats(
            assetUrl(this.baseUrl, photo.depth),
            this.controller.signal,
          ).catch(() => null)
        : Promise.resolve(null);
    const entry: CacheEntry = {};
    this.cache.set(photo.id, entry);
    void Promise.all([
      loadImage(assetUrl(this.baseUrl, photo.preview || photo.src)),
      optionalDepth,
    ])
      .then(([image, depth]) => {
        if (this.disposed || this.cache.get(photo.id) !== entry) return;
        const texture = new THREE.Texture(image);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.needsUpdate = true;
        const geometry =
          depth && photo.depthSize
            ? depthGeometry(depth, ...photo.depthSize, lens)
            : null;
        const plane = depthGeometry(
          new Float32Array([1, 1, 1, 1]),
          2,
          2,
          lens,
        )!;
        const background =
          depth && photo.depthSize
            ? backgroundGeometry(depth, ...photo.depthSize, lens)
            : null;
        entry.value = { texture, depth: geometry, plane, background };
        this.prime(calibration, entry.value);
      })
      .catch(() => {
        this.disposeEntry(entry.value);
        entry.value = null;
      })
      .finally(this.requestDraw);

    if (this.cache.size > 16) {
      const oldest = this.cache.keys().next().value;
      if (oldest) {
        this.disposeEntry(this.cache.get(oldest)?.value);
        this.cache.delete(oldest);
      }
    }
    return entry;
  }

  private disposeEntry(item?: CachedMesh | null) {
    item?.texture.dispose();
    item?.background?.dispose();
    item?.depth?.dispose();
    item?.plane.dispose();
  }

  resize() {
    const cssWidth = this.canvas.clientWidth;
    const cssHeight = this.canvas.clientHeight;
    if (!cssWidth || !cssHeight || this.renderer.getContext().isContextLost())
      return 0;
    const resolution = Math.min(
      1.25,
      window.devicePixelRatio || 1,
      2048 / Math.max(cssWidth, cssHeight),
      Math.sqrt(1_500_000 / (cssWidth * cssHeight)),
    );
    const width = Math.max(1, Math.round(cssWidth * resolution));
    const height = Math.max(1, Math.round(cssHeight * resolution));
    if (width !== this.width || height !== this.height) {
      this.width = width;
      this.height = height;
      this.renderer.setSize(width, height, false);
      this.backup.setSize(Math.ceil(width * 0.75), Math.ceil(height * 0.75));
      this.a.setSize(width, height);
      this.b.setSize(width, height);
      this.material.uniforms.texel.value.set(1 / width, 1 / height);
      this.renderer.initRenderTarget(this.a);
      this.renderer.initRenderTarget(this.b);
    }
    return cssWidth / cssHeight;
  }

  private prime(calibration: CalibratedPhoto, item: CachedMesh) {
    if (this.renderer.getContext().isContextLost()) return;
    const { renderer, warmTarget } = this;
    const previous = renderer.getRenderTarget();
    try {
      renderer.initTexture(item.texture);
      setViewCamera(
        this.camera,
        flightPose(calibration, calibration, 0, "panorama"),
        1,
        1,
      );
      this.drawSource(calibration, item, warmTarget, calibration.center);
      if (item.depth) this.drawSource(calibration, item, warmTarget);
    } finally {
      renderer.setRenderTarget(previous);
    }
  }

  draw(frame: Frame): "waiting" | "unavailable" | "drawn" {
    const { from, to, t, mode, scale, subject, retreat, previous, next } =
      frame;
    const panorama = mode === "panorama";
    if (this.disposed || (!panorama && !from.photo.depth && !to.photo.depth))
      return "unavailable";
    const samePhoto = from.photo.id === to.photo.id;
    const free = frame.pose
      ? this.freeSource(frame, samePhoto, panorama)
      : undefined;
    if (!free) this.settle();
    const secondCamera = free ? free.camera : to;
    const first = this.load(from).value;
    const second = secondCamera ? this.load(secondCamera).value : null;
    if (!frame.pose && (first === undefined || second === undefined))
      return "waiting";
    const a = first && (panorama || first.depth) ? first : undefined;
    const b =
      secondCamera &&
      secondCamera.photo.id !== from.photo.id &&
      second &&
      (panorama || second.depth)
        ? second
        : undefined;
    if (!a && !b)
      return first === undefined || second === undefined
        ? "waiting"
        : "unavailable";
    const aspect = this.resize();
    if (!aspect) return "unavailable";
    const pose =
      frame.pose ??
      flightPose(from, to, t, mode, subject, retreat, previous, next);
    const depthHint = Math.min(
      from.photo.planeDepth ?? 0,
      to.photo.planeDepth ?? 0,
    );
    setViewCamera(
      this.camera,
      mode === "classic" ? insetPose(pose) : pose,
      aspect,
      panorama ? 1 : scale,
      depthHint,
    );
    if (a) this.drawSource(from, a, this.a, panorama ? pose.center : undefined);
    if (b && secondCamera)
      this.drawSource(
        secondCamera,
        b,
        this.b,
        panorama ? pose.center : undefined,
      );
    const uniforms = this.material.uniforms;
    uniforms.useBackup.value = !panorama;
    uniforms.backupWeight.value = frame.pose
      ? 1
      : THREE.MathUtils.smoothstep(Math.min(t, 1 - t), 0, 0.13);
    if (!panorama) {
      const layers = this.warmed.filter(
        (c) =>
          c !== from &&
          c !== secondCamera &&
          c.photo.group === from.photo.group &&
          (from.photo.neighbors.includes(c.photo.id) ||
            to.photo.neighbors.includes(c.photo.id)) &&
          c.orientation.angleTo(pose.orientation) < 1.1 &&
          this.cache.get(c.photo.id)?.value?.depth,
      );
      const cost = (c: CalibratedPhoto) =>
        c.orientation.angleTo(pose.orientation) +
        c.center.distanceTo(pose.center) /
          Math.max(scale, c.photo.planeDepth ?? scale * 6);
      layers.sort((x, y) => cost(x) - cost(y));
      const renderer = this.renderer;
      this.surface.uniforms.viewport.value.set(
        this.backup.width,
        this.backup.height,
      );
      renderer.setRenderTarget(this.backup);
      renderer.clear();
      renderer.autoClear = false;
      try {
        // Draw a complete low-frequency layer behind the high-confidence
        // samples. Sources nearer the virtual camera get priority.
        const paint = (
          camera: CalibratedPhoto,
          item: CachedMesh,
          geometry: THREE.BufferGeometry,
        ) => {
          this.mesh.position.copy(camera.center);
          this.mesh.quaternion.copy(camera.orientation);
          this.mesh.geometry = geometry;
          this.surface.uniforms.photo.value = item.texture;
          renderer.render(this.scene, this.camera);
        };
        if (a?.background) paint(from, a, a.background);
        if (b?.background && secondCamera) paint(secondCamera, b, b.background);
        // Only the depth buffer is cleared. Keep proxy pixels wherever none
        // of the extra observed surfaces cover a previously unseen region.
        // Resolve occlusion inside one depth map at a time. Slight depth
        // biases between photographs must not cut a patchwork into a wall.
        for (const camera of layers.slice(0, 3).reverse()) {
          renderer.clearDepth();
          const item = this.cache.get(camera.photo.id)?.value;
          if (item?.depth) paint(camera, item, item.depth);
        }
      } finally {
        renderer.autoClear = true;
      }
    }
    uniforms.progress.value = free?.progress ?? t;
    uniforms.compareDepth.value = !panorama;
    uniforms.exactPhotoFill.value = !frame.pose;
    uniforms.alternateOnly.value = free?.fillOnly ?? false;
    uniforms.available.value.set(a ? 1 : 0, b ? 1 : 0);
    uniforms.secondaryStrength.value = a ? (free?.strength ?? 1) : 1;
    uniforms.stillAvailable.value.set(first ? 1 : 0, second ? 1 : 0);
    uniforms.firstPhoto.value = first?.texture ?? null;
    uniforms.secondPhoto.value = second?.texture ?? null;
    const firstAspect = from.photo.width / from.photo.height;
    const secondAspect = to.photo.width / to.photo.height;
    uniforms.firstFit.value.set(
      Math.min(1, firstAspect / aspect),
      Math.min(1, aspect / firstAspect),
    );
    uniforms.secondFit.value.set(
      Math.min(1, secondAspect / aspect),
      Math.min(1, aspect / secondAspect),
    );
    if (mode === "classic") {
      uniforms.firstFit.value.multiplyScalar(collectionFit);
      uniforms.secondFit.value.multiplyScalar(collectionFit);
    }
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.composite, this.screen);
    return "drawn";
  }

  private drawSource(
    calibration: CalibratedPhoto,
    item: CachedMesh,
    target: THREE.WebGLRenderTarget,
    fixedCenter?: THREE.Vector3,
  ) {
    this.mesh.geometry = fixedCenter ? item.plane : item.depth!;
    this.mesh.position.copy(fixedCenter ?? calibration.center);
    this.mesh.quaternion.copy(calibration.orientation);
    this.mesh.updateMatrixWorld();
    this.surface.uniforms.photo.value = item.texture;
    this.surface.uniforms.viewport.value.set(target.width, target.height);
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.controller.abort();
    for (const entry of this.cache.values()) this.disposeEntry(entry.value);
    this.cache.clear();
    this.a.dispose();
    this.b.dispose();
    this.backup.dispose();
    this.warmTarget.dispose();
    this.surface.dispose();
    this.material.dispose();
    this.quad.geometry.dispose();
    this.placeholder.dispose();
    disposeRenderer(this.renderer);
  }
}

interface Props {
  baseUrl: string;
  frame: Frame | null;
  prefetch: CalibratedPhoto[];
}

export function Reprojection({ baseUrl, frame, prefetch }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<ReprojectionRenderer | null>(null);
  const request = useRef(0);
  const currentFrame = useRef(frame);
  currentFrame.current = frame;

  const hide = useCallback(() => {
    const surface = canvas.current;
    if (!surface) return;
    surface.classList.remove("is-rendered");
    surface.style.visibility = "hidden";
  }, []);

  const closeRenderer = useCallback(() => {
    cancelAnimationFrame(request.current);
    request.current = 0;
    const current = engine.current;
    engine.current = null;
    current?.dispose();
    hide();
  }, [hide]);

  const draw = useCallback(() => {
    const surface = canvas.current;
    const current = currentFrame.current;
    if (!surface) return;
    if (!current || !engine.current) {
      engine.current?.settle();
      hide();
      return;
    }
    try {
      const status = engine.current.draw(current);
      if (status === "unavailable") hide();
      if (status !== "drawn") return;
      const retreat =
        current.mode === "classic" && !current.pose
          ? THREE.MathUtils.clamp(current.retreat ?? 0, 0, 1)
          : 0;
      surface.style.opacity = String(1 - 0.24 * retreat);
      surface.style.visibility = "visible";
      surface.classList.add("is-rendered");
    } catch {
      closeRenderer();
    }
  }, [closeRenderer, hide]);

  const scheduleDraw = useCallback(() => {
    if (!request.current && engine.current && currentFrame.current)
      request.current = requestAnimationFrame(() => {
        request.current = 0;
        draw();
      });
  }, [draw]);

  useEffect(() => {
    if (!canvas.current) return;
    const surface = canvas.current;
    const lost = () => closeRenderer();
    try {
      engine.current = new ReprojectionRenderer(surface, baseUrl, scheduleDraw);
      surface.addEventListener("webglcontextlost", lost);
    } catch {
      return;
    }
    const resize = new ResizeObserver(() => {
      if (currentFrame.current) draw();
      else {
        try {
          engine.current?.resize();
        } catch {
          closeRenderer();
        }
      }
    });
    resize.observe(surface);
    draw();
    return () => {
      resize.disconnect();
      surface.removeEventListener("webglcontextlost", lost);
      closeRenderer();
    };
  }, [baseUrl, closeRenderer, draw, scheduleDraw]);

  useEffect(() => {
    engine.current?.warm(prefetch);
  }, [baseUrl, prefetch]);

  useLayoutEffect(() => {
    cancelAnimationFrame(request.current);
    request.current = 0;
    draw();
  }, [draw, frame]);

  return (
    <canvas
      aria-hidden="true"
      className="ps-reprojection"
      ref={canvas}
      style={{ visibility: "hidden" }}
    />
  );
}
