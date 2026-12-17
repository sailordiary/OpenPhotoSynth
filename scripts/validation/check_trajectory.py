"""Check cold-cache backend comparisons against a timestamped TUM RGB-D trajectory."""

import argparse
import json
from collections import Counter
from pathlib import Path

import numpy as np
from scipy.spatial.transform import Rotation


def read_trajectory(scene):
    # One gauge per method. Fitting separate transformations to individual
    # windows would remove exactly the long-term drift we want to measure.
    groups = Counter(p["group"] for p in scene["photos"] if p["group"] >= 0)
    if not groups:
        raise ValueError("No registered cameras")
    main = groups.most_common(1)[0][0]
    poses = {}
    for p in scene["photos"]:
        if p["group"] == main:
            stamp = float(Path(p["name"]).stem)
            if stamp in poses:
                raise ValueError(f"Duplicate timestamp {stamp}")
            poses[stamp] = np.array(p["c2w"], dtype=float).reshape(4, 4)
    return poses


def alignment(predicted, reference):
    src = predicted - predicted.mean(axis=0)
    dst = reference - reference.mean(axis=0)
    u, singular, vt = np.linalg.svd(dst.T @ src)
    if singular[1] < 1e-9:
        raise ValueError("Need non-collinear camera positions for a stable reference frame")
    signs = np.array([1, 1, np.sign(np.linalg.det(u @ vt))])
    rotation = (u * signs) @ vt
    scale = singular @ signs / (src * src).sum()
    return scale * src @ rotation.T + reference.mean(axis=0), rotation


def summary(error):
    return dict(
        rmse=float(np.sqrt(np.mean(error**2))),
        median=float(np.median(error)),
        p90=float(np.percentile(error, 90)),
    )


def evaluate(trajectories, truth, tolerance=0.020, *, html=None):
    if truth.ndim != 2 or truth.shape[1] != 8 or not np.isfinite(truth).all():
        raise ValueError("Expected timestamp, XYZ and quaternion XYZW in the reference trajectory")
    truth = truth[np.argsort(truth[:, 0])]
    shared = sorted(set.intersection(*(set(poses) for poses in trajectories.values())))
    nearest = {}
    for stamp in shared:
        j = np.searchsorted(truth[:, 0], stamp)
        gap, index = min((abs(stamp - truth[i, 0]), i) for i in (j - 1, j) if 0 <= i < len(truth))
        if gap <= tolerance and (index not in nearest or gap < nearest[index][0]):
            nearest[index] = gap, stamp
    if len(nearest) < 3:
        raise ValueError("Insufficient shared timestamps between the scenes and the TUM reference")
    ref = truth[sorted(nearest)]
    stamps = [nearest[i][1] for i in sorted(nearest)]
    ref_orientation = Rotation.from_quat(ref[:, 4:])
    result = {
        "commonPhotos": len(shared),
        "matchedPhotos": len(stamps),
        "toleranceSeconds": tolerance,
        "maxOffsetSeconds": float(np.max(np.abs(ref[:, 0] - stamps))),
        "methods": {},
    }
    series = {
        "time": (np.array(stamps) - stamps[0]).round(3).tolist(),
        "truth": ref[:, 1:4].round(5).tolist(),
    }
    for method, poses in trajectories.items():
        camera = np.stack([poses[t] for t in stamps])
        path, orientation = alignment(camera[:, :3, 3], ref[:, 1:4])
        distance = np.linalg.norm(path - ref[:, 1:4], axis=1)
        estimate = Rotation.from_matrix(orientation @ camera[:, :3, :3])
        angle = np.degrees((ref_orientation.inv() * estimate).magnitude())
        result["methods"][method] = {
            "positionMeters": summary(distance),
            "rotationDegrees": summary(angle),
        }
        series[method] = dict(path=path.round(5).tolist(), angle=angle.round(3).tolist())
    if html is not None:
        if set(trajectories) != {"solv3r", "loopmap"}:
            raise ValueError("HTML comparison requires Solv3R and LoopMap")
        template = Path(__file__).with_name("trajectory.html").read_text(encoding="utf-8")
        payload = json.dumps(
            dict(series=series, metrics=result), allow_nan=False, separators=(",", ":")
        )
        html.write_text(template.replace("/*DATA*/", payload), encoding="utf-8")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("comparison", type=Path, help="comparison.json from compare_backends.py")
    parser.add_argument("truth", type=Path, help="TUM groundtruth.txt")
    parser.add_argument("--json", type=Path)
    parser.add_argument("--html", type=Path, help="Standalone interactive trajectory plot")
    args = parser.parse_args()
    comparison = json.loads(args.comparison.read_text())
    poses = {}
    for name, run in comparison["results"].items():
        if run["status"] != "done":
            parser.error(f"Backend {name} did not complete")
        scene = args.comparison.parent / run["scene"]
        poses[name] = read_trajectory(json.loads(scene.read_text()))
    if len(poses) != 2:
        parser.error("Run both backends before checking the shared trajectory")
    result = evaluate(poses, np.loadtxt(args.truth), html=args.html)
    report = json.dumps(result, indent=2, allow_nan=False)
    print(report)
    if args.json:
        args.json.write_text(report + "\n")


if __name__ == "__main__":
    main()
