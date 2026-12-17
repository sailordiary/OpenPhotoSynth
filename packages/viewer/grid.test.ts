import { describe, expect, it } from "vitest";
import {
  boundGrid,
  gridWindow,
  layoutGrid,
  locate,
  overview,
  pitch,
  zoomGrid,
} from "./grid";

describe("photo grid", () => {
  const g = layoutGrid(1200, 650, 2500);

  it("keeps the pinch anchor under the midpoint of moving fingers", () => {
    const pose = locate(g, 1257, 1);
    const from = { x: 300, y: 270 },
      to = { x: 380, y: 350 };
    const next = zoomGrid(g, pose, 1.625, from, to);
    expect(next.scale).toBeCloseTo(1.625);
    for (const key of ["x", "y"] as const) {
      expect((to[key] - next[key]) / next.scale).toBeCloseTo(
        (from[key] - pose[key]) / pose.scale,
      );
    }
  });

  it("fits every cell while preserving the column layout on resize", () => {
    for (const count of [1, 2, 8, 39, 1000, 2500]) {
      const landscape = layoutGrid(1250, 700, count);
      for (const layout of [
        landscape,
        layoutGrid(390, 700, count, landscape.columns),
      ]) {
        const all = overview(layout);
        expect(all.x).toBeGreaterThanOrEqual(0);
        expect(all.y).toBeGreaterThanOrEqual(0);
        expect(gridWindow(layout, all)).toEqual({
          left: 0,
          top: 0,
          right: landscape.columns,
          bottom: landscape.rows,
        });
      }
    }
  });

  it("limits mounting to the neighborhood of the requested photo at reading scale", () => {
    for (const i of [0, 84, 1234, 2499]) {
      const pose = locate(g, i, 0.9);
      const { left, right, top, bottom } = gridWindow(g, pose);
      const col = i % g.columns,
        row = Math.floor(i / g.columns);
      expect(left <= col && col < right && top <= row && row < bottom).toBe(
        true,
      );
      expect((right - left) * (bottom - top)).toBeLessThan(120);
    }
  });

  it("keeps photographs reachable at the empty end of a partial row", () => {
    const layout = layoutGrid(390, 700, 41, 8);
    const pose = boundGrid(layout, { x: -10000, y: -10000, scale: 6 });
    expect(pose.y + 5 * pitch.y * pose.scale).toBeGreaterThan(0);
    expect(pose.x + 8 * pitch.x * pose.scale).toBeGreaterThan(0);
  });
});
