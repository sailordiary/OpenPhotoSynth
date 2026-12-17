#!/usr/bin/env python3
"""Check independently annotated image landmarks against exported cameras and depth."""

import argparse
import json
from collections import defaultdict
from functools import lru_cache
from pathlib import Path
from urllib.parse import urljoin, urlparse
from urllib.request import urlopen

import numpy as np
from scipy.optimize import least_squares
from scipy.spatial import cKDTree

HERE = Path(__file__).resolve().parent
DEFAULT_FIXTURE = HERE / "park-landmarks.json"


@lru_cache(maxsize=None)
def get(path):
    if urlparse(str(path)).scheme in ("http", "https"):
        with urlopen(path, timeout=20) as response:
            return response.read()
    return Path(path).read_bytes()


def asset(manifest, relative):
    if urlparse(manifest).scheme in ("http", "https"):
        # `/api/projects/{id}/scene` and local `/scene.json` serve the same layout.
        return urljoin(
            manifest.rstrip("/") + "/" if manifest.endswith("/scene") else manifest, relative
        )
    return str(Path(manifest).parent / relative)


def original_groups(fixture):
    return {
        name: int(group) for group, names in fixture["originalGroups"].items() for name in names
    }


def metric(values):
    a = np.array([value for value in values if value is not None and np.isfinite(value)])
    if not len(a):
        return None
    return {
        "n": len(a),
        "median": round(float(np.median(a)), 4),
        "p90": round(float(np.percentile(a, 90)), 4),
        "max": round(float(a.max()), 4),
    }


class Observation:
    def __init__(self, manifest, photo, pixel, original_group, fixture_size):
        self.name = photo["name"]
        self.original = original_group
        self.group = photo["group"]
        self.fixture_pixel = np.asarray(pixel, dtype=float)
        size_ratio = np.asarray([photo["width"], photo["height"]]) / fixture_size
        self.pixel = (self.fixture_pixel + 0.5) * size_ratio - 0.5
        self.photo = photo
        self.manifest = manifest
        self.focal = np.asarray(photo["k"][:2], dtype=float)
        self.principal = np.asarray(photo["k"][2:], dtype=float)
        self.pose = np.asarray(photo["c2w"], dtype=float).reshape(4, 4)
        self.center = self.pose[:3, 3]
        self.rotation = self.pose[:3, :3]
        self.ray = self.rotation @ np.r_[(self.pixel - self.principal) / self.focal, 1.0]
        self.direction = self.ray / np.linalg.norm(self.ray)

    def camera_z(self, world):
        return float((self.rotation.T @ (world - self.center))[2])

    def project(self, world):
        local = self.rotation.T @ (world - self.center)
        divisor = local[2] if abs(local[2]) > 1e-8 else 1e-8
        return self.focal * local[:2] / divisor + self.principal

    def sample_depth(self):
        if not self.photo.get("depth") or not self.photo.get("depthSize"):
            return None, None, None
        cols, rows = self.photo["depthSize"]
        depth = np.frombuffer(get(asset(self.manifest, self.photo["depth"])), dtype="<f4").reshape(
            rows, cols
        )
        x = round(self.pixel[0] / self.photo["width"] * (cols - 1))
        y = round(self.pixel[1] / self.photo["height"] * (rows - 1))
        values = depth[max(0, y - 1) : y + 2, max(0, x - 1) : x + 2]
        values = values[np.isfinite(values) & (values > 0)]
        nearest = float(depth[y, x])
        if not len(values):
            return None, None, None
        median = float(np.median(values))
        spread = float(np.percentile(values, 90) - np.percentile(values, 10)) / median
        return median, nearest if np.isfinite(nearest) and nearest > 0 else None, spread


def triangulate(observations):
    if len(observations) < 2:
        return None
    projectors = [np.eye(3) - np.outer(obs.direction, obs.direction) for obs in observations]
    system = np.sum(projectors, axis=0)
    if np.linalg.cond(system) > 1e8:
        return None
    estimate = np.linalg.solve(
        system,
        np.sum(
            [projector @ obs.center for obs, projector in zip(observations, projectors)], axis=0
        ),
    )
    if min(obs.camera_z(estimate) for obs in observations) <= 0:
        return None

    def residual(world):
        return np.concatenate([obs.project(world) - obs.pixel for obs in observations])

    result = least_squares(residual, estimate, loss="huber", f_scale=2.5, max_nfev=70)
    if min(obs.camera_z(result.x) for obs in observations) <= 0:
        return None
    return result.x


def max_angle(observations):
    directions = np.array([obs.direction for obs in observations])
    return (
        float(np.rad2deg(np.arccos(np.min(np.clip(directions @ directions.T, -1, 1)))))
        if len(directions) > 1
        else None
    )


def err(obs, xyz):
    return (
        float(np.linalg.norm(obs.project(xyz) - obs.pixel))
        if xyz is not None and obs.camera_z(xyz) > 0
        else None
    )


def dist(a, b):
    return float(np.linalg.norm(a - b))


def compare(manifest, fixture):
    scene = json.loads(get(manifest))
    required = {
        photo["name"]: photo for photo in scene["photos"] if photo.get("k") and photo.get("c2w")
    }
    original = original_groups(fixture)
    landmark_data = fixture["landmarks"]
    fixture_size = np.asarray(fixture["sourceImageSize"], dtype=float)
    groups = set(photo["group"] for photo in required.values())
    shared = len(groups) == 1
    cloud_trees = {}
    for group in sorted(groups):
        clouds = [
            np.frombuffer(get(asset(manifest, cloud["src"])), dtype="<f4").reshape(-1, 6)[:, :3]
            for cloud in scene["clouds"]
            if cloud["group"] == group
        ]
        if clouds:
            points = np.concatenate(clouds)
            cloud_trees[group] = cKDTree(points[np.isfinite(points).all(axis=1)])
    output = {
        "scene": manifest,
        "sceneReport": scene["report"],
        "sharedCoordinates": shared,
        "landmarks": {},
        "missingObservations": [],
    }
    for mark, annotation in landmark_data.items():
        observations = []
        for name, pixel in annotation["pixels"].items():
            if name not in original or name not in required:
                output["missingObservations"].append({"landmark": mark, "image": name})
                continue
            observations.append(
                Observation(manifest, required[name], pixel, original[name], fixture_size)
            )
        original_buckets = defaultdict(list)
        export_buckets = defaultdict(list)
        for obs in observations:
            original_buckets[obs.original].append(obs)
            export_buckets[obs.group].append(obs)
        fit = triangulate(observations) if shared else None
        by_group = {
            group: triangulate(obs) if len({item.group for item in obs}) == 1 else None
            for group, obs in original_buckets.items()
        }
        by_export_group = (
            {group: triangulate(obs) for group, obs in export_buckets.items()} if not shared else {}
        )
        without_group = (
            {
                group: triangulate([obs for obs in observations if obs.original != group])
                for group in original_buckets
            }
            if shared
            else {}
        )
        details = []
        for obs in observations:
            xyz = fit if shared else by_export_group[obs.group]
            z = obs.camera_z(xyz) if xyz is not None else None
            measured, nearest, spread = obs.sample_depth()
            back = obs.center + obs.ray * measured if measured is not None else None
            tree = cloud_trees.get(obs.group)
            depth_cross_group = {
                target.name: err(target, back)
                for target in observations
                if shared and back is not None and target.original != obs.original
            }
            detail = {
                "image": obs.name,
                "originalGroup": obs.original,
                "group": obs.group,
                "pixel": obs.pixel.tolist(),
                "fixturePixel": obs.fixture_pixel.tolist(),
                "fitPx": err(obs, xyz),
                "heldOutGroupPx": err(obs, without_group.get(obs.original)),
                "projected": obs.project(xyz).tolist() if xyz is not None else None,
                "triangulatedZ": z,
                "exportedZ": measured,
                "viewerNearestZ": nearest,
                "localDepthSpread": spread,
                "depthErrorPct": (measured - z) / z * 100
                if measured is not None and z is not None
                else None,
                "depthBackprojectionDistance": dist(xyz, back)
                if xyz is not None and back is not None
                else None,
                "depthBackprojection": back.tolist() if back is not None else None,
                "depthCrossGroupPx": depth_cross_group,
                "cloudNearestToBackprojection": float(tree.query(back)[0])
                if tree is not None and back is not None
                else None,
            }
            details.append(detail)
        triples = [x for x in by_group.values() if x is not None]
        gap = (
            [dist(a, b) for i, a in enumerate(triples) for b in triples[i + 1 :]] if shared else []
        )
        back_pts = [
            np.array(d["depthBackprojection"])
            for d in details
            if d["depthBackprojection"] is not None
        ]
        pairs = (
            [dist(a, b) for i, a in enumerate(back_pts) for b in back_pts[i + 1 :]]
            if shared
            else []
        )
        tree = cloud_trees.get(observations[0].group) if observations else None
        output["landmarks"][mark] = {
            "triangulated": fit.tolist() if fit is not None else None,
            "maxRayAngleDegrees": max_angle(observations) if shared else None,
            "groupFits": {
                group: {
                    "xyz": xyz.tolist() if xyz is not None else None,
                    "maxRayAngleDegrees": max_angle(original_buckets[group])
                    if xyz is not None
                    else None,
                    "fitPx": metric([err(obs, xyz) for obs in original_buckets[group]]),
                }
                for group, xyz in by_group.items()
            },
            "groupTriangulationPairDistances": metric(gap),
            "depthBackprojectionPairDistances": metric(pairs),
            "exportCloudNearest": float(tree.query(fit)[0])
            if tree is not None and fit is not None
            else None,
            "observations": details,
        }
    rows = [obs for mark in output["landmarks"].values() for obs in mark["observations"]]
    fiducials = [
        obs
        for name, mark in output["landmarks"].items()
        if landmark_data[name].get("highConfidence")
        for obs in mark["observations"]
    ]
    cross_depth = [value for row in rows for value in row["depthCrossGroupPx"].values()]
    output["fitPx"] = metric([r["fitPx"] for r in rows])
    output["heldOutGroupPx"] = metric([r["heldOutGroupPx"] for r in rows])
    output["heldOutGroupProjectionFailures"] = (
        sum(r["heldOutGroupPx"] is None for r in rows) if shared else None
    )
    output["depthAbsolutePercent"] = metric(
        [abs(r["depthErrorPct"]) for r in rows if r["depthErrorPct"] is not None]
    )
    output["depthBackprojectionDistance"] = metric([r["depthBackprojectionDistance"] for r in rows])
    output["depthCrossGroupPx"] = metric(cross_depth)
    output["depthCrossGroupProjectionFailures"] = (
        sum(value is None for value in cross_depth) if shared else None
    )
    output["highConfidence"] = {
        key: metric([r[key] for r in fiducials]) for key in ("fitPx", "heldOutGroupPx")
    }
    output["highConfidence"]["depthAbsolutePercent"] = metric(
        [abs(r["depthErrorPct"]) for r in fiducials if r["depthErrorPct"] is not None]
    )
    output["highConfidence"]["expectedObservations"] = sum(
        len(mark["pixels"]) for mark in landmark_data.values() if mark.get("highConfidence")
    )
    output["byOriginalGroup"] = {
        group: {
            key: metric([r[key] for r in rows if r["originalGroup"] == group])
            for key in ("fitPx", "heldOutGroupPx", "depthErrorPct", "depthBackprojectionDistance")
        }
        for group in sorted({r["originalGroup"] for r in rows})
    }
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "manifest",
        nargs="+",
        help="One or more scene JSON paths or API URLs.",
    )
    parser.add_argument(
        "--fixture",
        type=Path,
        default=DEFAULT_FIXTURE,
        help="Pixel annotations and original groups.",
    )
    parser.add_argument(
        "--json", type=Path, help="Write all per-observation and group diagnostics to this file."
    )
    parser.add_argument(
        "--max-held-out-p90",
        type=float,
        metavar="PX",
        help="Fail if the high-confidence held-out P90 exceeds PX or any such projection is missing.",
    )
    args = parser.parse_args()
    fixture = json.loads(args.fixture.read_text())
    results = [compare(manifest, fixture) for manifest in args.manifest]
    failures = []
    for result in results:
        print(result["scene"])
        print("  shared coordinate system:", result["sharedCoordinates"])
        print("  missing annotated observations:", len(result["missingObservations"]))
        for key in (
            "fitPx",
            "heldOutGroupPx",
            "heldOutGroupProjectionFailures",
            "depthAbsolutePercent",
            "depthBackprojectionDistance",
            "depthCrossGroupPx",
            "depthCrossGroupProjectionFailures",
            "highConfidence",
        ):
            print(f"  {key}: {result[key]}")
        for group, stats in result["byOriginalGroup"].items():
            print(f"  original group {group}: {stats}")
        for name, info in result["landmarks"].items():
            mark = info["observations"]
            print(
                f"  {name}: fit {metric([x['fitPx'] for x in mark])}, "
                f"held out {metric([x['heldOutGroupPx'] for x in mark])}, "
                f"export depth scatter {info['depthBackprojectionPairDistances']}, "
                f"nearest cloud point {info['exportCloudNearest']}"
            )
        if args.max_held_out_p90 is not None:
            stats = result["highConfidence"]["heldOutGroupPx"]
            expected = result["highConfidence"]["expectedObservations"]
            if not stats or stats["n"] != expected or stats["p90"] > args.max_held_out_p90:
                failures.append(result["scene"])
    if args.json:
        args.json.write_text(json.dumps(results, indent=2, allow_nan=False) + "\n")
    if failures:
        raise SystemExit(f"High-confidence held-out P90 check failed for: {', '.join(failures)}")


if __name__ == "__main__":
    main()
