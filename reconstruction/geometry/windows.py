"""Align overlapping feedforward reconstruction windows with camera and depth predictions."""

from __future__ import annotations

from itertools import combinations

import cv2 as cv
import numpy as np

from .guided import proper_rotation
from .structure import connected_order


def similarity(old, new):
    """Estimate the positive-scale transformation from the new coordinates to old."""
    common = sorted(set(old) & set(new))
    if len(common) < 2:
        return None
    rotations = np.array([old[i]["c2w"][:3, :3] @ new[i]["c2w"][:3, :3].T for i in common])
    rotation = proper_rotation(np.median(rotations, axis=0))
    angles = np.arccos(np.clip((np.einsum("nij,ij->n", rotations, rotation) - 1) / 2, -1, 1))
    mask = angles < max(np.radians(8), np.median(angles) * 2.5)
    if mask.sum() < 2 or np.median(angles) > np.radians(20):
        return None
    ids = [i for i, keep in zip(common, mask) if keep]
    rotation = proper_rotation(rotations[mask].mean(axis=0))
    x = np.stack([new[i]["c2w"][:3, 3] @ rotation.T for i in ids])
    y = np.stack([old[i]["c2w"][:3, 3] for i in ids])
    distances = [
        (np.linalg.norm(x[p] - x[q]), np.linalg.norm(y[p] - y[q]))
        for p, q in combinations(range(len(ids)), 2)
    ]
    dx, dy = np.asarray(distances).T
    usable = (dx > max(1e-6, dx.max() * 0.15)) & (dy > max(1e-6, dy.max() * 0.15))
    scales = dy[usable] / dx[usable]
    depth_scales = []
    for i in ids:
        a, b = old[i].get("depth"), new[i].get("depth")
        if a is None or b is None:
            continue
        b = cv.resize(
            b.astype(np.float32), (a.shape[1], a.shape[0]), interpolation=cv.INTER_NEAREST
        )
        valid = (a > 0) & (b > 0)
        if valid.sum() >= 128:
            depth_scales.append(np.median(a[valid] / b[valid]))
    ds = float(np.median(depth_scales)) if depth_scales else 0
    scale = float(np.median(scales)) if len(scales) else ds
    if ds and (len(scales) < 3 or dx.max() < 0.03 or scale > 2.5 * ds or scale < ds / 2.5):
        scale = ds
    if not np.isfinite(scale) or not 0.001 < scale < 1000:
        return None
    offset = np.median(y - scale * x, axis=0)
    discrepancy = np.linalg.norm(y - (x * scale + offset), axis=1)
    normalizer = max(float(np.percentile(dy, 70)), float(np.percentile(dx, 70) * scale), 1e-5)
    if np.median(discrepancy) > max(0.40 * normalizer, 0.035 * scale):
        return None
    return scale, rotation, offset


def _transform(camera, alignment):
    scale, rotation, offset = alignment
    pose = camera["c2w"].copy()
    pose[:3, :3] = rotation @ pose[:3, :3]
    pose[:3, 3] = scale * rotation @ pose[:3, 3] + offset
    return dict(c2w=pose, k=camera["k"], depth=(camera["depth"] * scale).astype(np.float32))


def solve(paths, features, groups, links, mode, cache, progress, *, backend="solv3r"):
    if backend == "loopmap":
        from reconstruction.adapters.loopmap import Predictor

        name = "LoopMap"
    elif backend == "solv3r":
        from reconstruction.adapters.solv3r import Predictor

        name = "Solv3R"
    else:
        raise ValueError(f"未知分窗引擎 {backend}")
    predictor = Predictor(cache)
    window_key = f"{backend}Windows"
    solved, counts = [], {window_key: 0, "alignedWindows": 0, "rejectedAlignments": 0}
    if backend == "loopmap":
        counts["loopmapStats"] = []
    ordered_groups = [connected_order(group, links, mode) for group in groups if len(group) >= 2]
    count = sum(1 + max(0, (len(order) - 32 + 23) // 24) for order in ordered_groups)
    completed = 0
    for order in ordered_groups:
        cameras = {}
        for start in range(0, len(order), 24):
            window = order[start : start + 32]
            if start and all(i in cameras for i in window):
                break
            if len(window) < 2:
                break
            curves = predictor.predict(
                [paths[i] for i in window],
                [features[i] for i in window],
                lambda f: progress(
                    (completed + f) / count, f"{name} 拟合局部窗口 · {completed + 1}/{count}"
                ),
            )
            if backend == "loopmap":
                counts["loopmapStats"].append(dict(predictor.stats, views=len(window)))
            values = dict(zip(window, curves, strict=True))
            values = {
                i: c
                for i, c in values.items()
                if np.isfinite(c["c2w"]).all()
                and np.isfinite(c["k"]).all()
                and 0.19 * min(features[i].width, features[i].height) < min(c["k"][:2])
                and max(c["k"][:2]) < 6 * max(features[i].width, features[i].height)
            }
            for c in values.values():
                depth = c["depth"]
                factor = min(1, 192 / max(depth.shape))
                c["depth"] = cv.resize(
                    depth,
                    (
                        max(2, round(depth.shape[1] * factor)),
                        max(2, round(depth.shape[0] * factor)),
                    ),
                    interpolation=cv.INTER_NEAREST,
                )
            if cameras and values:
                alignment = similarity(cameras, values)
                if alignment is None:
                    solved.append(cameras)
                    cameras = {}
                    counts["rejectedAlignments"] += 1
                else:
                    values = {i: _transform(c, alignment) for i, c in values.items()}
                    counts["alignedWindows"] += 1
            for i, c in values.items():
                cameras.setdefault(i, c)
            completed += 1
            counts[window_key] += 1
            if start + 32 >= len(order):
                break
        if len(cameras) >= 2:
            solved.append(cameras)
    predictor.model = None
    return solved, counts
