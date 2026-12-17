import type { Mode } from "@scene";

// Order the local pairs by separation. The final set tests loop closure
// rather than assuming that every ordered capture is a closed tour.
export function imagePairs(n: number, mode: Mode) {
  const pairs: [number, number][] = [];
  for (let gap = 1; gap < n; gap++) {
    if (mode !== "classic" && gap > 4 && gap < n - 3) continue;
    for (let i = 0; i + gap < n; i++) pairs.push([i, i + gap]);
  }
  return pairs;
}
