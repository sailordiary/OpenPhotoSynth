import { useViewerCopy } from "./locale";
import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import type { Photo } from "@scene";
import { assetUrl, loadImage } from "./geometry";
import { disposeDetachedContext } from "./webgl";

const TILE_SIZE = 512;
const IMAGE_LIMIT = 80;
const TEXTURE_LIMIT = 64;
const REQUEST_LIMIT = 6;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}
export interface ZoomStart extends Point {
  factor: number;
}
interface DrawOwner {
  canvas: HTMLCanvasElement;
}
interface DrawBackend extends DrawOwner {
  clear(): void;
  draw(image: HTMLImageElement, rect: Rect): void;
  dispose(): void;
}

export function pyramidSize(
  width: number,
  height: number,
  maxLevel: number,
  level: number,
) {
  const divisor = 2 ** (maxLevel - level);
  return {
    width: Math.ceil(width / divisor),
    height: Math.ceil(height / divisor),
  };
}

function shader(gl: WebGL2RenderingContext, kind: number, source: string) {
  const result = gl.createShader(kind);
  if (!result) throw new Error("Could not create shader");
  gl.shaderSource(result, source);
  gl.compileShader(result);
  if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) {
    gl.deleteShader(result);
    throw new Error("Could not compile tile shader");
  }
  return result;
}

function tileProgram(gl: WebGL2RenderingContext) {
  const program = gl.createProgram();
  if (!program) throw new Error("Could not create tile program");
  const stages: WebGLShader[] = [];
  try {
    stages.push(
      shader(
        gl,
        gl.VERTEX_SHADER,
        `#version 300 es
      layout(location=0) in vec2 vertex;
      uniform vec4 rect;
      uniform vec2 viewport;
      out vec2 uv;
      void main() {
        uv = vertex;
        vec2 position = (rect.xy + vertex * rect.zw) / viewport;
        gl_Position = vec4(position.x * 2. - 1., 1. - position.y * 2., 0., 1.);
      }`,
      ),
    );
    stages.push(
      shader(
        gl,
        gl.FRAGMENT_SHADER,
        `#version 300 es
      precision highp float;
      in vec2 uv;
      uniform sampler2D tile;
      out vec4 color;
      void main() { color = vec4(texture(tile, uv).rgb, 1.); }`,
      ),
    );
    for (const stage of stages) gl.attachShader(program, stage);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error("Could not link tiles");
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  } finally {
    for (const stage of stages) gl.deleteShader(stage);
  }
}

class GpuTiles implements DrawBackend {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly quad: WebGLBuffer;
  private readonly rect: WebGLUniformLocation | null;
  private readonly viewport: WebGLUniformLocation | null;
  private readonly textures = new Map<HTMLImageElement, WebGLTexture>();

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
    });
    if (!gl) throw new Error("WebGL 2 unavailable");
    this.gl = gl;
    const program = tileProgram(gl);
    const quad = gl.createBuffer();
    if (!quad) {
      gl.deleteProgram(program);
      throw new Error("Could not initialize tiles");
    }
    this.program = program;
    this.quad = quad;
    this.rect = gl.getUniformLocation(program, "rect");
    this.viewport = gl.getUniformLocation(program, "viewport");
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1i(gl.getUniformLocation(program, "tile"), 0);
  }

  clear() {
    const { gl, canvas } = this;
    if (gl.isContextLost()) throw new Error("Context lost");
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(this.viewport, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  draw(image: HTMLImageElement, rect: Rect) {
    const { gl, textures } = this;
    let texture = textures.get(image);
    if (texture) {
      textures.delete(image);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    } else {
      texture = gl.createTexture() ?? undefined;
      if (!texture) throw new Error("Could not create tile texture");
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      try {
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          image,
        );
        const fail = gl.getError();
        if (fail !== gl.NO_ERROR)
          throw new Error(`Could not upload tile (${fail})`);
      } catch (error) {
        gl.deleteTexture(texture);
        throw error;
      }
    }
    textures.set(image, texture);
    if (textures.size > TEXTURE_LIMIT) {
      const oldest = textures.keys().next().value;
      if (oldest) {
        gl.deleteTexture(textures.get(oldest)!);
        textures.delete(oldest);
      }
    }
    gl.uniform4f(this.rect, rect.x, rect.y, rect.width, rect.height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  dispose() {
    for (const texture of this.textures.values())
      this.gl.deleteTexture(texture);
    this.textures.clear();
    this.gl.deleteBuffer(this.quad);
    this.gl.useProgram(null);
    this.gl.deleteProgram(this.program);
    disposeDetachedContext(this.canvas, () =>
      this.gl.getExtension("WEBGL_lose_context")?.loseContext(),
    );
  }
}

class CanvasTiles implements DrawBackend {
  private readonly context: CanvasRenderingContext2D;

  constructor(readonly canvas: HTMLCanvasElement) {
    const context = canvas.getContext("2d", {
      alpha: false,
      willReadFrequently: true,
    });
    if (!context) throw new Error("Canvas 2D unavailable");
    this.context = context;
  }

  clear() {
    this.context.fillStyle = "#000";
    this.context.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }

  draw(image: HTMLImageElement, rect: Rect) {
    this.context.drawImage(image, rect.x, rect.y, rect.width, rect.height);
  }

  dispose() {}
}

class TileViewport {
  zoom = 1;
  width = 1;
  height = 1;
  private x = 0;
  private y = 0;
  private fit = 1;
  private pixelRatio = 1;
  private preview: HTMLImageElement | null = null;
  private original: HTMLImageElement | null = null;
  private readonly cache = new Map<string, HTMLImageElement>();
  private readonly loading = new Set<string>();
  private readonly failed = new Set<string>();
  private pending: string[] = [];
  private frame = 0;
  private disposed = false;
  private fallback: CanvasTiles | null = null;
  private gpu: GpuTiles | null = null;
  private backend: DrawBackend | null = null;
  private gpuFailed = false;
  private readonly canvases: [HTMLCanvasElement, HTMLCanvasElement];

  constructor(
    private readonly container: HTMLElement,
    gpu: HTMLCanvasElement,
    cpu: HTMLCanvasElement,
    private readonly photo: Photo,
    private readonly baseUrl: string,
    private readonly changed: (zoom: number, hardware: boolean) => void,
    private readonly fitScale: number,
  ) {
    this.canvases = [gpu, cpu];
    gpu.addEventListener("webglcontextlost", this.onLost);
    // Reuse the original already requested by the photo view. Never paint JPEG
    // pyramid tiles over it once it has decoded. Oversized textures fall back to 2D.
    if (photo.original) {
      void loadImage(assetUrl(baseUrl, photo.original))
        .then((image) => {
          if (this.disposed) return;
          this.original = image;
          this.pending = [];
          this.schedule();
        })
        .catch(() => {});
    }
    void loadImage(
      assetUrl(
        baseUrl,
        photo.tiles ? photo.preview || photo.src : photo.src || photo.preview,
      ),
    )
      .catch(() => loadImage(assetUrl(baseUrl, photo.preview || photo.src)))
      .then((image) => {
        if (this.disposed) return;
        this.preview = image;
        this.schedule();
      })
      .catch(() => {});
  }

  private onLost = (event: Event) => {
    event.preventDefault();
    this.fallbackToCanvas();
  };

  private fallbackToCanvas() {
    this.canvases[0].hidden = true;
    this.gpuFailed = true;
    this.gpu?.dispose();
    this.gpu = null;
    this.preferGpu(false);
  }

  preferGpu(prefer: boolean) {
    if (prefer && !this.gpu && !this.gpuFailed) {
      try {
        this.gpu = new GpuTiles(this.canvases[0]);
      } catch {
        this.gpuFailed = true;
      }
    }
    if (!this.fallback && (!prefer || !this.gpu || this.gpuFailed)) {
      try {
        this.fallback = new CanvasTiles(this.canvases[1]);
      } catch {
        // The settled image stays behind both canvases.
      }
    }
    this.backend =
      prefer && !this.gpuFailed && this.gpu ? this.gpu : this.fallback;
    this.changed(this.zoom, !!this.gpu && this.backend === this.gpu);
    this.schedule();
  }

  resize = () => {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (!width || !height) return;
    const previousFit = this.fit;
    this.width = width;
    this.height = height;
    this.fit =
      this.fitScale *
      Math.min(width / this.photo.width, height / this.photo.height);
    this.pixelRatio = Math.min(
      2,
      devicePixelRatio || 1,
      2800 / Math.max(width, height),
    );
    this.x *= this.fit / previousFit;
    this.y *= this.fit / previousFit;
    this.clamp();
    this.schedule();
  };

  private clamp() {
    const limitX = Math.max(
      0,
      (this.photo.width * this.fit * this.zoom - this.width) / 2,
    );
    const limitY = Math.max(
      0,
      (this.photo.height * this.fit * this.zoom - this.height) / 2,
    );
    this.x = Math.min(limitX, Math.max(-limitX, this.x));
    this.y = Math.min(limitY, Math.max(-limitY, this.y));
  }

  magnify(factor: number, point: Point) {
    const max = Math.min(40, Math.max(4, 3 / (this.fit * this.pixelRatio)));
    const next = Math.min(max, Math.max(1, this.zoom * factor));
    const ratio = next / this.zoom;
    const x = point.x - this.width / 2;
    const y = point.y - this.height / 2;
    this.x = x - (x - this.x) * ratio;
    this.y = y - (y - this.y) * ratio;
    this.zoom = next;
    this.clamp();
    this.changed(this.zoom, !!this.gpu && this.backend === this.gpu);
    this.schedule();
  }

  pan(dx: number, dy: number) {
    this.x += dx;
    this.y += dy;
    this.clamp();
    this.schedule();
  }

  private schedule() {
    if (!this.frame && !this.disposed)
      this.frame = requestAnimationFrame(this.paint);
  }

  private paint = () => {
    this.frame = 0;
    const { backend, photo, pixelRatio } = this;
    const image = this.original ?? this.preview;
    if (this.disposed || !image || !backend) return;
    const width = Math.max(1, Math.round(this.width * pixelRatio));
    const height = Math.max(1, Math.round(this.height * pixelRatio));
    if (backend.canvas.width !== width) backend.canvas.width = width;
    if (backend.canvas.height !== height) backend.canvas.height = height;
    const scale = this.fit * this.zoom * pixelRatio;
    const rect = {
      x: width / 2 + this.x * pixelRatio - (photo.width * scale) / 2,
      y: height / 2 + this.y * pixelRatio - (photo.height * scale) / 2,
      width: photo.width * scale,
      height: photo.height * scale,
    };
    try {
      backend.clear();
      backend.draw(image, rect);
      if (
        !this.original &&
        photo.tiles &&
        photo.maxLevel != null &&
        Number.isFinite(photo.maxLevel)
      ) {
        const max = Math.max(0, Math.min(24, photo.maxLevel));
        const target = Math.min(
          max,
          Math.max(0, max + Math.ceil(Math.log2(scale / 1.25))),
        );
        this.pending = [];
        for (let level = Math.max(0, target - 2); level <= target; level++) {
          this.paintLevel(backend, rect, max, level, level === target);
        }
        this.pump();
      }
      for (const canvas of this.canvases)
        canvas.hidden = canvas !== backend.canvas;
    } catch {
      if (backend !== this.gpu) {
        backend.canvas.hidden = true;
        this.backend = null;
      } else {
        this.fallbackToCanvas();
      }
    }
  };

  private paintLevel(
    backend: DrawBackend,
    imageRect: Rect,
    max: number,
    level: number,
    request: boolean,
  ) {
    const size = pyramidSize(this.photo.width, this.photo.height, max, level);
    const stepX = (TILE_SIZE * imageRect.width) / size.width;
    const stepY = (TILE_SIZE * imageRect.height) / size.height;
    const minX = Math.max(0, Math.floor(-imageRect.x / stepX));
    const minY = Math.max(0, Math.floor(-imageRect.y / stepY));
    const columns = Math.ceil(size.width / TILE_SIZE);
    const rows = Math.ceil(size.height / TILE_SIZE);
    const maxX = Math.min(
      columns - 1,
      Math.floor((backend.canvas.width - imageRect.x) / stepX),
    );
    const maxY = Math.min(
      rows - 1,
      Math.floor((backend.canvas.height - imageRect.y) / stepY),
    );
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const wanted: { url: string; order: number }[] = [];
    const extra = request ? 1 : 0;
    for (
      let y = Math.max(0, minY - extra);
      y <= Math.min(rows - 1, maxY + extra);
      y++
    ) {
      for (
        let x = Math.max(0, minX - extra);
        x <= Math.min(columns - 1, maxX + extra);
        x++
      ) {
        const path = this.photo
          .tiles!.replaceAll("{z}", String(level))
          .replaceAll("{x}", String(x))
          .replaceAll("{y}", String(y));
        const url = assetUrl(this.baseUrl, path);
        const visible = x >= minX && x <= maxX && y >= minY && y <= maxY;
        const image = this.cache.get(url);
        if (image && visible) {
          this.cache.delete(url);
          this.cache.set(url, image);
          backend.draw(image, {
            x: imageRect.x + x * stepX,
            y: imageRect.y + y * stepY,
            width:
              (Math.min(TILE_SIZE, size.width - x * TILE_SIZE) * stepX) /
              TILE_SIZE,
            height:
              (Math.min(TILE_SIZE, size.height - y * TILE_SIZE) * stepY) /
              TILE_SIZE,
          });
        } else if (
          request &&
          !image &&
          !this.loading.has(url) &&
          !this.failed.has(url)
        ) {
          wanted.push({
            url,
            order:
              (visible ? 0 : 1000) +
              Math.abs(x - centerX) +
              Math.abs(y - centerY),
          });
        }
      }
    }
    this.pending.push(
      ...wanted.sort((a, b) => a.order - b.order).map((item) => item.url),
    );
  }

  private pump() {
    while (
      !this.disposed &&
      this.pending.length &&
      this.loading.size < REQUEST_LIMIT
    ) {
      const url = this.pending.shift()!;
      this.loading.add(url);
      void loadImage(url)
        .then((image) => {
          if (this.disposed) return;
          this.cache.set(url, image);
          if (this.cache.size > IMAGE_LIMIT) {
            const oldest = this.cache.keys().next().value;
            if (oldest) this.cache.delete(oldest);
          }
        })
        .catch(() => {
          if (!this.disposed) this.failed.add(url);
        })
        .finally(() => {
          this.loading.delete(url);
          this.schedule();
        });
    }
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.canvases[0].removeEventListener("webglcontextlost", this.onLost);
    this.gpu?.dispose();
    this.fallback?.dispose();
    this.gpu = null;
    this.fallback = null;
    this.backend = null;
    this.preview = null;
    this.original = null;
    this.pending = [];
    this.cache.clear();
    this.failed.clear();
  }
}

interface Props {
  photo: Photo;
  baseUrl: string;
  start?: ZoomStart;
  preferGpu: boolean;
  fitScale?: number;
  onStatus: (factor: number, gpu: boolean) => void;
  controller: RefObject<TileViewport | null>;
}

export function DeepZoom({
  fitScale = 1,
  photo,
  baseUrl,
  start,
  preferGpu,
  onStatus,
  controller,
}: Props) {
  const t = useViewerCopy();
  const box = useRef<HTMLDivElement>(null);
  const cpu = useRef<HTMLCanvasElement>(null);
  const gpu = useRef<HTMLCanvasElement>(null);
  const initial = useRef(start);

  useEffect(() => {
    if (!box.current || !cpu.current || !gpu.current) return;
    const engine = new TileViewport(
      box.current,
      gpu.current,
      cpu.current,
      photo,
      baseUrl,
      onStatus,
      fitScale,
    );
    controller.current = engine;
    engine.resize();
    if (initial.current)
      engine.magnify(initial.current.factor, initial.current);
    const observer = new ResizeObserver(engine.resize);
    observer.observe(box.current);
    return () => {
      observer.disconnect();
      engine.dispose();
      controller.current = null;
    };
  }, [baseUrl, controller, onStatus, photo, fitScale]);

  useEffect(() => {
    controller.current?.preferGpu(preferGpu);
  }, [baseUrl, controller, photo, preferGpu]);

  return (
    <div className="ps-zoom-surface" ref={box} aria-label={t.detailZoom}>
      <canvas ref={gpu} hidden />
      <canvas ref={cpu} hidden />
    </div>
  );
}

export type ZoomController = TileViewport;
