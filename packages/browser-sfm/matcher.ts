import hammingShader from "./matcher-hamming.wgsl?raw";
import { matcherPopcount } from "./matcher-popcount";

export type MatcherPreference = "auto" | "cpu" | "gpu";
export type MatcherBackend = "webgpu" | "wasm";

export interface MatcherOptions {
  ratio?: number;
  maxDistance?: number;
}

export interface Matcher {
  match(a: Uint8Array, b: Uint8Array): Promise<Uint32Array>;
  readonly backend: MatcherBackend;
  readonly reason?: string;
  dispose(): void;
}

const DESCRIPTOR_BYTES = 32;
const INDEX_BITS = 23;
const INDEX_MASK = (1 << INDEX_BITS) - 1;
const MISSING = 0xffffffff;
const WASM_PAGE_BYTES = 65536;
const TOP_PAIR_BYTES = 8;
const TILE_SIZE = 32;
const MERGE_THREADS = 64;

function passesRatio(
  best: number,
  second: number,
  { ratio, maxDistance }: Required<MatcherOptions>,
): boolean {
  const distance = best >>> INDEX_BITS;
  return (
    second !== MISSING &&
    distance <= maxDistance &&
    distance < (second >>> INDEX_BITS) * ratio
  );
}

function selectMatches(
  neighbors: Uint32Array,
  countA: number,
  options: Required<MatcherOptions>,
): Uint32Array {
  const matches = new Uint32Array(countA * 2);
  let length = 0;
  for (let indexA = 0; indexA < countA; indexA++) {
    const forward = indexA * 2;
    const bestB = neighbors[forward];
    if (!passesRatio(bestB, neighbors[forward + 1], options)) continue;

    const indexB = bestB & INDEX_MASK;
    const reverse = (countA + indexB) * 2;
    const bestA = neighbors[reverse];
    if (
      (bestA & INDEX_MASK) === indexA &&
      passesRatio(bestA, neighbors[reverse + 1], options)
    ) {
      matches[length++] = indexA;
      matches[length++] = indexB;
    }
  }
  return matches.subarray(0, length);
}

let popcountModule: WebAssembly.Module | undefined;

class WasmMatcher {
  private readonly exports: {
    memory: WebAssembly.Memory;
    neighbors(countA: number, countB: number): void;
  };

  constructor() {
    popcountModule ??= new WebAssembly.Module(
      Uint8Array.from(atob(matcherPopcount), (character) =>
        character.charCodeAt(0),
      ),
    );
    this.exports = new WebAssembly.Instance(popcountModule)
      .exports as typeof this.exports;
  }

  match(
    a: Uint8Array,
    b: Uint8Array,
    countA: number,
    countB: number,
    options: Required<MatcherOptions>,
  ): Uint32Array {
    const memory = this.exports.memory;
    const descriptorBytes = a.byteLength + b.byteLength;
    const resultBytes = (countA + countB) * TOP_PAIR_BYTES;
    const extraPages = Math.ceil(
      (descriptorBytes + resultBytes - memory.buffer.byteLength) /
        WASM_PAGE_BYTES,
    );
    if (extraPages > 0) memory.grow(extraPages);

    const descriptors = new Uint8Array(memory.buffer, 0, descriptorBytes);
    descriptors.set(a);
    descriptors.set(b, a.byteLength);
    const neighbors = new Uint32Array(
      memory.buffer,
      descriptorBytes,
      resultBytes / 4,
    );
    neighbors.fill(MISSING);
    this.exports.neighbors(countA, countB);
    return selectMatches(neighbors, countA, options);
  }
}

interface Buffers {
  a: GPUBuffer;
  b: GPUBuffer;
  partial: GPUBuffer;
  neighbors: GPUBuffer;
  readback: GPUBuffer;
}

class GpuMatcher {
  private readonly params: GPUBuffer;
  private readonly paramsData = new Uint32Array(4);
  private buffers?: Buffers;
  private bindings?: GPUBindGroup;
  private disposed = false;

  constructor(
    private readonly device: GPUDevice,
    private readonly layout: GPUBindGroupLayout,
    private readonly tilePipeline: GPUComputePipeline,
    private readonly mergePipeline: GPUComputePipeline,
  ) {
    this.params = device.createBuffer({
      label: "ORB matcher dimensions",
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  get lost(): Promise<GPUDeviceLostInfo> {
    return this.device.lost;
  }

  async match(
    a: Uint8Array,
    b: Uint8Array,
    countA: number,
    countB: number,
    options: Required<MatcherOptions>,
  ): Promise<Uint32Array> {
    const tilesA = Math.ceil(countA / TILE_SIZE);
    const tilesB = Math.ceil(countB / TILE_SIZE);
    const mergeGroups = Math.ceil((countA + countB) / MERGE_THREADS);
    const partialSize = (tilesB * countA + tilesA * countB) * TOP_PAIR_BYTES;
    const resultSize = (countA + countB) * TOP_PAIR_BYTES;
    const { device } = this;
    const limits = device.limits;
    const maxDispatch = limits.maxComputeWorkgroupsPerDimension;
    const storageLimit = Math.min(
      limits.maxStorageBufferBindingSize,
      limits.maxBufferSize,
    );
    if (
      Math.max(tilesA, tilesB, mergeGroups) > maxDispatch ||
      Math.max(a.byteLength, b.byteLength, partialSize, resultSize) >
        storageLimit
    ) {
      throw new Error("Descriptor pair exceeds WebGPU device limits");
    }

    device.pushErrorScope("out-of-memory");
    device.pushErrorScope("validation");
    let mapping: Promise<undefined> | undefined;
    let buffers: Buffers | undefined;
    let error: unknown;
    try {
      buffers = this.prepareBuffers(
        a.byteLength,
        b.byteLength,
        partialSize,
        resultSize,
        storageLimit,
      );
      device.queue.writeBuffer(
        buffers.a,
        0,
        a.buffer,
        a.byteOffset,
        a.byteLength,
      );
      device.queue.writeBuffer(
        buffers.b,
        0,
        b.buffer,
        b.byteOffset,
        b.byteLength,
      );
      this.paramsData.set([countA, countB, tilesA, tilesB]);
      device.queue.writeBuffer(this.params, 0, this.paramsData);

      const commands = device.createCommandEncoder();
      const pass = commands.beginComputePass();
      pass.setBindGroup(0, this.bindings!);
      pass.setPipeline(this.tilePipeline);
      pass.dispatchWorkgroups(tilesA, tilesB);
      pass.setPipeline(this.mergePipeline);
      pass.dispatchWorkgroups(mergeGroups);
      pass.end();
      commands.copyBufferToBuffer(
        buffers.neighbors,
        0,
        buffers.readback,
        0,
        resultSize,
      );
      device.queue.submit([commands.finish()]);
      mapping = buffers.readback.mapAsync(GPUMapMode.READ, 0, resultSize);
    } catch (cause) {
      error = cause;
    }

    const [validation, allocation, mapped] = await Promise.allSettled([
      device.popErrorScope(),
      device.popErrorScope(),
      mapping,
    ]);
    try {
      if (error) throw error;
      for (const result of [allocation, validation]) {
        if (result.status === "rejected") throw result.reason;
        if (result.value) throw new Error(result.value.message);
      }
      if (mapped.status === "rejected") throw mapped.reason;
      const data = buffers!.readback.getMappedRange(0, resultSize);
      return selectMatches(new Uint32Array(data), countA, options);
    } finally {
      if (buffers?.readback.mapState === "mapped") buffers.readback.unmap();
    }
  }

  private prepareBuffers(
    a: number,
    b: number,
    partial: number,
    neighbors: number,
    limit: number,
  ): Buffers {
    const old = this.buffers;
    if (
      old &&
      old.a.size >= a &&
      old.b.size >= b &&
      old.partial.size >= partial &&
      old.neighbors.size >= neighbors
    ) {
      return old;
    }

    const storage = GPUBufferUsage.STORAGE;
    const ensure = (
      current: GPUBuffer | undefined,
      required: number,
      usage: GPUBufferUsageFlags,
      label: string,
    ) => {
      if (current && current.size >= required) return current;
      current?.destroy();
      const size = Math.min(
        limit,
        Math.max(required, (current?.size ?? 0) * 2, 256),
      );
      return this.device.createBuffer({ size, usage, label });
    };

    const buffers: Buffers = {
      a: ensure(
        old?.a,
        a,
        storage | GPUBufferUsage.COPY_DST,
        "ORB descriptors A",
      ),
      b: ensure(
        old?.b,
        b,
        storage | GPUBufferUsage.COPY_DST,
        "ORB descriptors B",
      ),
      partial: ensure(old?.partial, partial, storage, "ORB tile neighbors"),
      neighbors: ensure(
        old?.neighbors,
        neighbors,
        storage | GPUBufferUsage.COPY_SRC,
        "ORB nearest neighbors",
      ),
      readback: ensure(
        old?.readback,
        neighbors,
        GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        "ORB readback",
      ),
    };
    this.buffers = buffers;
    this.bindings = this.device.createBindGroup({
      layout: this.layout,
      entries: [
        buffers.a,
        buffers.b,
        buffers.partial,
        buffers.neighbors,
        this.params,
      ].map((buffer, binding) => ({
        binding,
        resource: { buffer },
      })),
    });
    return buffers;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.buffers) {
      for (const buffer of Object.values(this.buffers)) buffer.destroy();
      this.buffers = undefined;
      this.bindings = undefined;
    }
    this.params.destroy();
    this.device.destroy();
  }
}

async function createGpuMatcher(): Promise<GpuMatcher> {
  const adapter = await globalThis.navigator?.gpu?.requestAdapter({
    powerPreference: "high-performance",
  });
  if (!adapter) throw new Error("WebGPU adapter unavailable");
  if (adapter.info.isFallbackAdapter)
    throw new Error("WebGPU adapter uses software rendering");

  const device = await adapter.requestDevice();
  try {
    const layout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.COMPUTE,
          buffer: { type: "read-only-storage" },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.COMPUTE,
          buffer: { type: "read-only-storage" },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.COMPUTE,
          buffer: { type: "storage" },
        },
        {
          binding: 3,
          visibility: GPUShaderStage.COMPUTE,
          buffer: { type: "storage" },
        },
        {
          binding: 4,
          visibility: GPUShaderStage.COMPUTE,
          buffer: { type: "uniform" },
        },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [layout],
    });
    const shader = device.createShaderModule({
      code: hammingShader,
      label: "ORB Hamming matcher",
    });
    const [tiles, merge] = await Promise.all([
      device.createComputePipelineAsync({
        layout: pipelineLayout,
        compute: { module: shader, entryPoint: "matchTiles" },
      }),
      device.createComputePipelineAsync({
        layout: pipelineLayout,
        compute: { module: shader, entryPoint: "mergeTiles" },
      }),
    ]);
    return new GpuMatcher(device, layout, tiles, merge);
  } catch (error) {
    device.destroy();
    throw error;
  }
}

function failureReason(error: unknown): string {
  return error instanceof Error || error instanceof DOMException
    ? error.message
    : String(error);
}

export async function createMatcher(
  preference: MatcherPreference = "auto",
  { ratio = 0.85, maxDistance = 72 }: MatcherOptions = {},
): Promise<Matcher> {
  if (!(ratio > 0 && ratio <= 1))
    throw new RangeError("ORB match ratio must be in (0, 1]");
  if (!Number.isInteger(maxDistance) || maxDistance < 0 || maxDistance > 256) {
    throw new RangeError(
      "Maximum ORB match distance must be an integer from 0 to 256",
    );
  }
  const options = { ratio, maxDistance };
  let gpu: GpuMatcher | undefined;
  let wasm: WasmMatcher | undefined;
  let reason: string | undefined;
  let disposed = false;
  let pending = Promise.resolve();

  if (preference !== "cpu") {
    try {
      const active = await createGpuMatcher();
      gpu = active;
      void active.lost.then((info) => {
        if (gpu !== active) return;
        reason = info.message
          ? `WebGPU device lost: ${info.message}`
          : "WebGPU device lost";
        gpu = undefined;
        active.dispose();
      });
    } catch (error) {
      reason = failureReason(error);
    }
  }

  return {
    get backend() {
      return gpu ? "webgpu" : "wasm";
    },
    get reason() {
      return reason;
    },
    match(a, b) {
      const result = pending.then(async () => {
        if (disposed) throw new Error("ORB matcher disposed");
        if (
          a.byteLength % DESCRIPTOR_BYTES ||
          b.byteLength % DESCRIPTOR_BYTES
        ) {
          throw new RangeError(
            "ORB descriptors must be packed into 32-byte rows",
          );
        }
        const countA = a.byteLength / DESCRIPTOR_BYTES;
        const countB = b.byteLength / DESCRIPTOR_BYTES;
        if (countA < 2 || countB < 2) return new Uint32Array();
        if (Math.max(countA, countB) > INDEX_MASK + 1) {
          throw new RangeError("Too many ORB descriptors for a single pair");
        }

        const active = gpu;
        if (active) {
          try {
            return await active.match(a, b, countA, countB, options);
          } catch (error) {
            if (disposed) throw error;
            if (gpu === active) {
              reason = failureReason(error);
              gpu = undefined;
              active.dispose();
            }
          }
        }
        wasm ??= new WasmMatcher();
        return wasm.match(a, b, countA, countB, options);
      });
      pending = result.then(
        () => {},
        () => {},
      );
      return result;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      const active = gpu;
      gpu = undefined;
      active?.dispose();
      wasm = undefined;
    },
  };
}
