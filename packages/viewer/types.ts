import type { SceneManifest } from "@scene";

export interface Edits {
  start: string;
  highlights: string[];
}
export interface ViewerProps {
  scene: SceneManifest;
  baseUrl: string;
  onExit?: () => void;
  onChange?: (edits: Edits) => void;
}

export type View = "photo" | "grid" | "top" | "cloud" | "orbit";
export type SpatialView = Exclude<View, "grid">;

export interface Flight {
  from: string;
  to: string;
  t: number;
}
