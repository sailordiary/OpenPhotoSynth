import { describe, expect, it } from "vitest";
import { Quaternion, Vector3, Vector4 } from "three";
import type { Photo } from "@scene";
import { depthGeometry, viewPose } from "./geometry";
import type { CalibratedPhoto } from "./geometry";
import {
  buildRoute,
  findDirections,
  routePosition,
  sampleRoute,
} from "./navigation";
import { pyramidSize } from "./DeepZoom";

const photo = (id: string): Photo => ({
  id,
  name: id,
  width: 1000,
  height: 650,
  src: "",
  preview: "",
  thumb: "",
  group: 0,
  neighbors: [],
});
const camera = (
  id: string,
  center: Vector3,
  orientation = new Quaternion(),
): CalibratedPhoto => ({
  photo: photo(id),
  center,
  orientation,
  lens: new Vector4(0.8, 0.9, 0.5, 0.5),
});

const path = ["a", "b", "c"];

describe("viewer route", () => {
  it("keeps distinct existing stops in route order", () => {
    expect(buildRoute(path.map(photo), ["c", "x", "b", "b"])).toEqual([
      "c",
      "b",
    ]);
    expect(buildRoute(path.map(photo), [])).toEqual(path);
  });

  it("clamps open ends and wraps smoothly across the seam of a closed route", () => {
    expect(sampleRoute(path, false, -1).nearest).toBe("a");
    expect(sampleRoute(path, false, 7).nearest).toBe("c");
    expect(routePosition(-0.25, path.length, true)).toBe(2.75);
    expect(sampleRoute(path, true, 2.75)).toEqual({
      from: "c",
      to: "a",
      t: 0.75,
      nearest: "a",
    });
    expect(sampleRoute(path, true, 3).nearest).toBe("a");
  });

  it("resolves neighboring camera directions in the current camera frame", () => {
    const active = camera("a", new Vector3());
    const closest = camera("near", new Vector3(1, 0, 0));
    const far = camera("far", new Vector3(4, 0, 0));
    const forward = camera("forward", new Vector3(0, 0, -1));
    const left = camera(
      "left",
      new Vector3(),
      new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.4),
    );
    expect(findDirections(active, [far, closest, forward, left], 1)).toEqual({
      right: "near",
      forward: "forward",
      left: "left",
    });
  });
});

describe("viewer geometry", () => {
  it("interpolates linear motion, fixed-center panorama and radial subject orbit", () => {
    const from = camera("a", new Vector3(1, 0, 0));
    const to = camera("b", new Vector3(0, 0, 1));
    expect(viewPose(from, to, 0.5).center.toArray()).toEqual([0.5, 0, 0.5]);
    expect(viewPose(from, to, 0.5, "panorama").center.toArray()).toEqual([
      1, 0, 0,
    ]);
    expect(
      viewPose(from, to, 0.5, "spin", new Vector3()).center.length(),
    ).toBeCloseTo(1);
  });

  it("leaves invalid vertices and depth discontinuities outside the triangulated surface", () => {
    const lens = new Vector4(1, 1, 0.5, 0.5);
    expect(
      depthGeometry(new Float32Array([2, 2, 2, 2]), 2, 2, lens)?.index?.count,
    ).toBe(6);
    expect(
      depthGeometry(new Float32Array([0, 2, 2, 2]), 2, 2, lens)?.index?.count,
    ).toBe(3);
    expect(
      depthGeometry(new Float32Array([1, 1, 1.18, 1.18]), 2, 2, lens),
    ).toBeNull();
    expect(
      depthGeometry(new Float32Array([1, 2, 2, 1]), 2, 2, lens),
    ).toBeNull();
  });

  it("rounds odd source dimensions at each tile level", () => {
    expect(pyramidSize(1025, 513, 2, 0)).toEqual({ width: 257, height: 129 });
    expect(pyramidSize(1025, 513, 2, 1)).toEqual({ width: 513, height: 257 });
    expect(pyramidSize(1025, 513, 2, 2)).toEqual({ width: 1025, height: 513 });
  });
});

import { grabView, nearestCamera, landPose, supportedGrab } from "./Collection";
import { topViewFrame } from "./Spatial";

describe("collection navigation", () => {
  it("matches the camera closest to the dragged pose, even in reversed input order", () => {
    const a = camera("origin", new Vector3());
    const b = camera("second", new Vector3(-1, 0, 0));
    const pose = grabView(viewPose(a), 0.25, 0, 5);
    expect(nearestCamera(pose, [b, a], 5)).toBe(b);
    expect(nearestCamera(pose, [a, b], 5)).toBe(b);
    expect(landPose(pose, b, 1).center.distanceTo(b.center)).toBeLessThan(1e-6);
    expect(landPose(pose, b, 0.5).center.equals(b.center)).toBe(false);
  });
  it("limits unsupported parallax without changing the requested snap destination", () => {
    const a = camera("origin", new Vector3());
    const b = camera("right", new Vector3(-0.7, 0, 0));
    const start = viewPose(a);
    const request = grabView(start, 0.45, 0, 4);
    const { pose, target } = supportedGrab(start, 0.45, 0, 4, [a, b]);
    expect(target).toBe(nearestCamera(request, [a, b], 4));
    expect(target).toBe(b);
    expect(pose.center.length()).toBeLessThan(request.center.length());
    expect(pose.orientation.angleTo(start.orientation)).toBeGreaterThan(
      request.orientation.angleTo(start.orientation),
    );
  });
  it("uses the scene extent even for nearly coincident cameras in top view", () => {
    const cameras = [
      camera("a", new Vector3()),
      camera("b", new Vector3(0.01, 0, 0)),
    ];
    const xyz = new Float32Array(600);
    for (let i = 0; i < 100; i++)
      xyz.set([i / 100, 0, -2 - i / 50, 1, 1, 1], 6 * i);
    const frame = topViewFrame(cameras, new Vector3(), 0.01, 1200, 800, [xyz]);
    expect(frame.unit).toBeLessThan(230);
    expect(frame.center.y).toBeGreaterThan(1);
  });
});

import { backgroundGeometry } from "./geometry";

describe("moving view coverage", () => {
  it("preserves the foreground split and supplies a continuous backup for a depth hole", () => {
    const lens = new Vector4(0.8, 0.8, 0.5, 0.5);
    const z = new Float32Array(100).fill(3);
    for (let y = 3; y < 7; y++) z.fill(0, y * 10 + 3, y * 10 + 7);
    const hard = depthGeometry(z, 10, 10, lens)!;
    const fill = backgroundGeometry(z, 10, 10, lens)!;
    expect(hard.index!.count).toBeLessThan(9 * 9 * 6);
    expect(fill.index!.count).toBe(9 * 9 * 6);
    expect(fill.getAttribute("position").getZ(55)).toBeCloseTo(-3);
    expect(backgroundGeometry(new Float32Array(100), 10, 10, lens)).toBeNull();
    hard.dispose();
    fill.dispose();
  });
});
