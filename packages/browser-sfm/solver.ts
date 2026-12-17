import type { Mode } from "../scene-format/index";

export interface SolverCamera {
  c2w: number[];
  k: number[];
  group: number;
  neighbors: number[];
  planeDepth?: number;
}

export interface SolverQuality {
  inputPairs: number;
  verifiedPairs: number;
  fundamentalPairs: number;
  essentialPairs: number;
  homographyPairs: number;
  lowTexturePhotos: number;
  components: number;
  residualCount: number;
}

export interface SolverResult {
  cameras: (SolverCamera | null)[];
  clouds: { group: number; points: Float32Array }[];
  path: number[];
  loop: boolean;
  medianPx: number;
  p90Px: number;
  quality: SolverQuality;
}

export interface BrowserSolver {
  addImage(
    rgba: Uint8Array,
    width: number,
    height: number,
    focalPx: number,
  ): Uint8Array;
  addPair(a: number, b: number, matches: Uint32Array): void;
  solve(mode: Mode): SolverResult;
  readonly heapBytes: number;
  dispose(): void;
}

type NativeResult = Omit<SolverResult, "clouds"> & {
  clouds: { group: number; floatCount: number }[];
};

interface NativeModule {
  HEAPU8: Uint8Array;
  HEAPU32: Uint32Array;
  HEAPF32: Float32Array;
  UTF8ToString(pointer: number): string;
  _malloc(bytes: number): number;
  _free(pointer: number): void;
  _sfm_add_image(
    pixels: number,
    width: number,
    height: number,
    focal: number,
    descriptors: number,
  ): number;
  _sfm_add_pair(a: number, b: number, matches: number, count: number): number;
  _sfm_solve(mode: number): number;
  _sfm_cloud(group: number): number;
  _sfm_error(): number;
  _sfm_clear(): void;
}

type NativeFactory = (options: {
  locateFile(name: string): string;
}) => Promise<NativeModule>;

const featureLimit = 2000;
const descriptorBytes = 32;
const modes: Record<Mode, number> = {
  classic: 0,
  panorama: 1,
  spin: 2,
  walk: 3,
  wall: 4,
};

function supportsSimd() {
  // A minimal function returning i8x16.popcnt(i8x16.splat(0)).
  return WebAssembly.validate(
    Uint8Array.of(
      0,
      97,
      115,
      109,
      1,
      0,
      0,
      0,
      1,
      5,
      1,
      96,
      0,
      1,
      123,
      3,
      2,
      1,
      0,
      10,
      10,
      1,
      8,
      0,
      65,
      0,
      253,
      15,
      253,
      98,
      11,
    ),
  );
}

async function loadModule(
  baseUrl: string,
  name: string,
): Promise<NativeModule> {
  const url = new URL(`${name}.js`, baseUrl).href;
  const { default: factory } = (await import(/* @vite-ignore */ url)) as {
    default: NativeFactory;
  };
  return factory({ locateFile: (file) => new URL(file, baseUrl).href });
}

export async function createSolver(baseUrl: string): Promise<BrowserSolver> {
  let instance: NativeModule | undefined = await loadModule(
    baseUrl,
    supportsSimd() ? "solver" : "solver-scalar",
  );

  function native() {
    if (!instance) throw new Error("This solver has already been disposed.");
    return instance;
  }

  function allocate(module: NativeModule, bytes: number) {
    const pointer = module._malloc(bytes);
    if (!pointer)
      throw new Error(
        "The browser ran out of memory while allocating solver data.",
      );
    return pointer;
  }

  function failure(module: NativeModule) {
    return new Error(
      module.UTF8ToString(module._sfm_error()) ||
        "Browser geometry solver failed.",
    );
  }

  return {
    addImage(rgba, width, height, focalPx) {
      if (
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width < 1 ||
        height < 1 ||
        rgba.byteLength !== width * height * 4 ||
        !Number.isFinite(focalPx) ||
        focalPx < 1
      ) {
        throw new Error(
          "Invalid image dimensions, RGBA pixels or focal length.",
        );
      }
      const module = native();
      const pixels = allocate(module, rgba.byteLength);
      let descriptors = 0;
      try {
        descriptors = allocate(module, featureLimit * descriptorBytes);
        module.HEAPU8.set(rgba, pixels);
        const count = module._sfm_add_image(
          pixels,
          width,
          height,
          focalPx,
          descriptors,
        );
        if (count < 0) throw failure(module);
        return module.HEAPU8.slice(
          descriptors,
          descriptors + count * descriptorBytes,
        );
      } finally {
        module._free(descriptors);
        module._free(pixels);
      }
    },
    addPair(a, b, matches) {
      const module = native();
      if (
        !Number.isSafeInteger(a) ||
        !Number.isSafeInteger(b) ||
        a < 0 ||
        b < 0 ||
        Math.max(a, b) > 0x7fffffff ||
        a === b ||
        matches.length % 2 !== 0
      ) {
        throw new Error("Invalid pair or keypoint indices.");
      }
      const pointer = matches.length ? allocate(module, matches.byteLength) : 0;
      try {
        module.HEAPU32.set(matches, pointer / Uint32Array.BYTES_PER_ELEMENT);
        if (module._sfm_add_pair(a, b, pointer, matches.length / 2) < 0)
          throw failure(module);
      } finally {
        module._free(pointer);
      }
    },
    solve(mode) {
      const module = native();
      if (!Object.hasOwn(modes, mode))
        throw new Error("Unknown geometry mode.");
      const pointer = module._sfm_solve(modes[mode]);
      if (!pointer) throw failure(module);
      const result = JSON.parse(module.UTF8ToString(pointer)) as NativeResult;
      const clouds = result.clouds.map(({ group, floatCount }) => {
        const start = module._sfm_cloud(group) / Float32Array.BYTES_PER_ELEMENT;
        return {
          group,
          points: module.HEAPF32.slice(start, start + floatCount),
        };
      });
      return { ...result, clouds };
    },
    get heapBytes() {
      return instance?.HEAPU8.byteLength ?? 0;
    },
    dispose() {
      instance?._sfm_clear();
      instance = undefined;
    },
  };
}
