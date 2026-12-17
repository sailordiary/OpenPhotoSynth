import { expect, it } from "vitest";
import { imagePairs } from "./pairs";

it("compares each unordered pair exactly once in Classic", () => {
  for (const count of [3, 8, 20, 40]) {
    const pairs = imagePairs(count, "classic");
    expect(new Set(pairs.map(String)).size).toBe((count * (count - 1)) / 2);
    expect(pairs.every(([a, b]) => 0 <= a && a < b && b < count)).toBe(true);
  }
});

it("prioritizes local matches and verifies loop candidates in guided modes", () => {
  for (const mode of ["panorama", "spin", "wall", "walk"] as const) {
    const pairs = imagePairs(40, mode);
    expect(pairs.slice(0, 39)).toEqual(
      Array.from({ length: 39 }, (_, i) => [i, i + 1]),
    );
    expect(pairs).toContainEqual([0, 39]);
    expect(pairs).toContainEqual([1, 38]);
    expect(pairs).not.toContainEqual([5, 24]);
  }
});
