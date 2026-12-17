export type Mode = "classic" | "panorama" | "spin" | "walk" | "wall";
export interface PhotoExif {
  make?: string;
  model?: string;
  lens?: string;
  capturedAt?: string;
  exposure?: number;
  aperture?: number;
  iso?: number;
  exposureBias?: number;
  focalLength?: number;
  focal35?: number;
  flash?: number;
  whiteBalance?: number;
  metering?: number;
  program?: number;
}
export interface Photo {
  original?: string;
  losslessCopy?: boolean;
  format?: string;
  bytes?: number;
  exif?: PhotoExif;
  id: string;
  name: string;
  width: number;
  height: number;
  src: string;
  thumb: string;
  // tile URL template with {z}/{x}/{y}; level 0 is one 512px tile, maxLevel = original
  tiles?: string;
  maxLevel?: number;
  preview: string;
  // OpenCV camera-to-world, row-major 4x4, K = [fx,fy,cx,cy] at original resolution
  c2w?: number[];
  k?: number[];
  group: number;
  neighbors: string[];
  // Float32 z-depth (positive camera Z) little endian grid sampled edge-to-edge, invalid=0
  up?: number[];
  planeDepth?: number;
  depth?: string;
  depthSize?: [number, number];
}
export interface SceneManifest {
  version: 1;
  title: string;
  mode: Mode;
  photos: Photo[];
  start: string;
  highlights: string[];
  // optional path of photo ids for guided playback (also Classic auto tour)
  path: string[];
  loop: boolean;
  synthiness: number; // 0..100
  // interleaved float32 xyzrgb, rgb in 0..1, per group
  clouds: { src: string; group: number; count: number }[];
  report: {
    registered: number;
    total: number;
    backend: string;
    warnings: string[];
    [key: string]: unknown;
  };
}
