import { afterEach, describe, expect, it, vi } from "vitest";
import { createMatcher } from "./matcher";

function descriptors(...values: number[]): Uint8Array {
  const result = new Uint8Array(values.length * 32);
  for (let i = 0; i < values.length; i++) result[i * 32] = values[i];
  return result;
}

function randomDescriptors(count: number, seed: number): Uint8Array {
  return Uint8Array.from({ length: count * 32 }, () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed;
  });
}

function reference(a: Uint8Array, b: Uint8Array): number[] {
  function ratios(query: Uint8Array, train: Uint8Array): number[] {
    return Array.from({ length: query.length / 32 }, (_, index) => {
      const distances = Array.from(
        { length: train.length / 32 },
        (_, candidate) => {
          let distance = 0;
          for (let byte = 0; byte < 32; byte++) {
            let bits = query[32 * index + byte] ^ train[32 * candidate + byte];
            while (bits) {
              distance++;
              bits &= bits - 1;
            }
          }
          return { candidate, distance };
        },
      ).sort((x, y) => x.distance - y.distance || x.candidate - y.candidate);
      const [best, second] = distances;
      return best &&
        second &&
        best.distance <= 72 &&
        best.distance < 0.85 * second.distance
        ? best.candidate
        : -1;
    });
  }
  const forward = ratios(a, b);
  const reverse = ratios(b, a);
  return forward.flatMap((indexB, indexA) =>
    reverse[indexB] === indexA ? [indexA, indexB] : [],
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("ORB matcher", () => {
  it("applies strict ratios in both directions and tests reciprocity", async () => {
    const matcher = await createMatcher("cpu", { ratio: 0.8 });
    try {
      expect(matcher.backend).toBe("wasm");
      expect(matcher.reason).toBeUndefined();
      expect(
        await matcher.match(descriptors(0, 255), descriptors(252, 1)),
      ).toEqual(Uint32Array.of(0, 1, 1, 0));
      expect(
        await matcher.match(descriptors(0, 0), descriptors(0, 255)),
      ).toEqual(Uint32Array.of());
      expect(
        await matcher.match(descriptors(0, 255), descriptors(15, 31)),
      ).toEqual(Uint32Array.of(1, 1));
      expect(await matcher.match(descriptors(0, 255), descriptors(0))).toEqual(
        Uint32Array.of(),
      );
    } finally {
      matcher.dispose();
    }
  });

  it("handles full-width descriptors, asymmetric sizes, and changing buffer lengths", async () => {
    const matcher = await createMatcher("cpu");
    try {
      for (const [countA, countB] of [
        [65, 37],
        [15, 100],
        [35, 3],
        [0, 19],
      ]) {
        const a = randomDescriptors(countA, 921);
        const b = randomDescriptors(countB, 1043);
        if (countA && countB) {
          b.set(a.subarray(0, 32), b.length - 32);
          b[b.length - 1] ^= 0x21;
        }
        expect(Array.from(await matcher.match(a, b))).toEqual(reference(a, b));
      }
      const bitExtremes = new Uint8Array(64);
      bitExtremes.fill(255, 32);
      expect(Array.from(await matcher.match(bitExtremes, bitExtremes))).toEqual(
        [0, 0, 1, 1],
      );
    } finally {
      matcher.dispose();
    }
  });

  it("honors the configured maximum distance", async () => {
    const matcher = await createMatcher("cpu", { maxDistance: 2 });
    try {
      expect(
        await matcher.match(descriptors(0, 255), descriptors(7, 255)),
      ).toEqual(Uint32Array.of(1, 1));
      expect(
        await matcher.match(descriptors(0, 255), descriptors(3, 255)),
      ).toEqual(Uint32Array.of(0, 0, 1, 1));
    } finally {
      matcher.dispose();
    }
  });

  it("uses WASM when WebGPU is unavailable and validates descriptor layout", async () => {
    vi.stubGlobal("navigator", {});
    const matcher = await createMatcher("gpu");
    expect(matcher.backend).toBe("wasm");
    expect(matcher.reason).toMatch(/WebGPU adapter unavailable/);
    await expect(
      matcher.match(Uint8Array.of(5), descriptors(0, 255)),
    ).rejects.toThrow(/32-byte rows/);
    expect(
      await matcher.match(descriptors(0, 255), descriptors(0, 255)),
    ).toEqual(Uint32Array.of(0, 0, 1, 1));
    matcher.dispose();
    matcher.dispose();
    await expect(
      matcher.match(descriptors(0, 255), descriptors(0, 255)),
    ).rejects.toThrow(/disposed/);
  });
});
