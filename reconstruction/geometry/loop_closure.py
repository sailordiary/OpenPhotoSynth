"""Recover wide-baseline loops across near-planar submaps by matching rectified views.

The plane only defines a matching chart. No exported landmarks or depths are
projected onto it. Every accepted link must also pass checks in the original
images, including views excluded from fitting the relative Sim(3).
"""

from __future__ import annotations

import hashlib
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from itertools import combinations
from pathlib import Path
from zipfile import BadZipFile

import cv2 as cv
import numpy as np

from . import bridges, structure
from .features import Edge, atomic_npz, file_key

SIDE = 960
UNIT = SIDE / 4


def _workers():
    # The reconstruction worker sets OpenCV to one thread. Outer tasks
    # parallelize independent images/pairs without nesting native pools.
    return min(4, os.process_cpu_count() or 1) if cv.getNumThreads() == 1 else 1


@dataclass
class Chart:
    center: np.ndarray
    radius: float
    axes: np.ndarray

    def projection(self, camera):
        pose = camera["c2w"]
        fx, fy, cx, cy = camera["k"]
        k = np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1]])
        basis = self.axes[:, :2] * (self.radius / UNIT)
        origin = self.center - pose[:3, 3] - basis.sum(axis=1) * SIDE / 2
        return k @ pose[:3, :3].T @ np.column_stack((basis, origin))

    def world(self, xy):
        return (xy - SIDE / 2) @ self.axes[:, :2].T * (self.radius / UNIT) + self.center


def chart(cameras, points):
    if len(points) < 100 or len(cameras) < 4:
        return None
    rng = np.random.default_rng(47)
    xyz = np.array([x for x, _ in points])
    xyz = xyz[np.isfinite(xyz).all(1)]
    if len(xyz) < 100:
        return None
    if len(xyz) > 4000:
        xyz = xyz[rng.choice(len(xyz), 4000, replace=False)]
    radius = float(np.median(np.linalg.norm(xyz - np.median(xyz, axis=0), axis=1)))
    if radius < 1e-7:
        return None
    p, q, r = xyz[rng.integers(0, len(xyz), size=(3, 256))]
    normals = np.cross(q - p, r - p)
    good = np.linalg.norm(normals, axis=1) > 1e-5 * radius**2
    normals = normals[good]
    if not len(normals):
        return None
    # All samples require their own plane offset.
    normals /= np.linalg.norm(normals, axis=1, keepdims=True)
    votes = np.abs(xyz @ normals.T - (normals * p[good]).sum(1)) < 0.04 * radius
    keep = votes[:, votes.sum(0).argmax()]
    for _ in range(3):
        if keep.mean() < 0.55:
            return None
        center = xyz[keep].mean(0)
        _, s, v = np.linalg.svd(xyz[keep] - center, full_matrices=False)
        if s[1] < 0.2 * s[0]:
            return None
        normal = v[-1]
        keep = np.abs((xyz - center) @ normal) < 0.04 * radius
    heights = np.array([(center - c["c2w"][:3, 3]) @ normal for c in cameras.values()])
    if np.median(heights) < 0:
        normal, heights = -normal, -heights
    if np.mean(heights > 0.08 * radius) < 0.9:
        return None
    x = np.cross([0, 1, 0] if abs(normal[1]) < 0.9 else [0, 0, 1], normal)
    x /= np.linalg.norm(x)
    return Chart(center, radius, np.column_stack([x, np.cross(normal, x), normal]))


def _view(frame, camera, path):
    detector = cv.SIFT_create(nfeatures=1400, contrastThreshold=0.015)
    h = frame.projection(camera)
    image = cv.imread(str(path), cv.IMREAD_GRAYSCALE)
    if image is None:
        return None
    tile = cv.warpPerspective(image, h, (SIDE, SIDE), flags=cv.INTER_LINEAR | cv.WARP_INVERSE_MAP)
    del image
    mask = cv.erode((tile > 0).astype(np.uint8), np.ones((19, 19), np.uint8))
    keys, desc = detector.detectAndCompute(tile, mask)
    if desc is None or len(desc) < 40:
        return None
    xy = np.array([k.pt for k in keys])
    uvz = np.column_stack((xy, np.ones(len(xy)))) @ h.T
    good = uvz[:, 2] > 0
    if good.sum() < 40:
        return None
    desc = desc[good]
    return (
        xy[good],
        np.sqrt(desc / (desc.sum(1, keepdims=True) + 1e-6)),
        uvz[good, :2] / uvz[good, 2:],
    )


def _chart_ids(cameras):
    ids = sorted(cameras)
    return [ids[n] for n in np.linspace(0, len(ids) - 1, min(16, len(ids)), dtype=int)]


def _views(frame, cameras, paths):
    ids = _chart_ids(cameras)
    # SIFT owns image pyramids. Keep fewer such workers than descriptor matches.
    with ThreadPoolExecutor(max_workers=min(2, _workers())) as pool:
        views = pool.map(lambda i: _view(frame, cameras[i], paths[i]), ids, buffersize=4)
        return {i: view for i, view in zip(ids, views) if view is not None}


def _candidates(pair):
    a, b, left, right = pair
    neighbors = cv.BFMatcher().knnMatch(left[1], right[1], k=2)
    pairs = []
    for match in neighbors:
        if len(match) == 2 and match[0].distance < 0.83 * match[1].distance:
            pairs.append((match[0].queryIdx, match[0].trainIdx))
    return a, b, left, right, pairs


def _match(left, right):
    inputs = (
        (a, b, left_view, right_view)
        for na, (a, left_view) in enumerate(sorted(left.items()))
        for nb, (b, right_view) in enumerate(sorted(right.items()))
        if (na % 3 == 1) == (nb % 3 == 1)
    )
    with ThreadPoolExecutor(max_workers=_workers()) as pool:
        # Keep geometric fitting in its original deterministic pair order.
        for a, b, (x, _, u), (y, _, v), pairs in pool.map(_candidates, inputs, buffersize=8):
            if len(pairs) < 24:
                continue
            i, j = np.array(pairs).T
            fit, mask = cv.estimateAffinePartial2D(y[j], x[i], ransacReprojThreshold=8)
            if fit is None or mask.sum() < 24 or mask.mean() < 0.27:
                continue
            i, j = i[mask.ravel() > 0], j[mask.ravel() > 0]
            if np.linalg.svd(x[i] - x[i].mean(0), compute_uv=False)[1] < 0.15 * UNIT * np.sqrt(
                len(i)
            ):
                continue
            yield a, b, x[i], y[j], u[i], v[j]


@dataclass
class Link:
    i: int
    j: int
    transform: tuple
    fit: list
    check: list


def _measure(i, j, frames, views):
    # Split by camera, so even repeated keypoints never leak into the test pairs.
    left, right = views[i], views[j]
    pairs = sorted(_match(left, right), key=lambda p: -len(p[2]))
    hold_a, hold_b = set(sorted(left)[1::3]), set(sorted(right)[1::3])
    fit = [p for p in pairs if p[0] not in hold_a and p[1] not in hold_b][:16]
    check = [p for p in pairs if p[0] in hold_a and p[1] in hold_b][:8]
    return _fit_link(i, j, frames, fit, check)


def _fit_link(i, j, frames, fit, check):
    if not check or min(len({p[k] for p in fit}) for k in (0, 1)) < 2:
        return None
    x, y = [np.concatenate([p[k] for p in fit]) for k in (2, 3)]
    mat, mask = cv.estimateAffinePartial2D(y, x, ransacReprojThreshold=8)
    if mat is None or mask.mean() < 0.65:
        return None
    keep = mask.ravel() > 0
    transform = bridges._sim3(frames[j].world(y[keep]), frames[i].world(x[keep]))
    if not 0.002 < transform[0] < 500:
        return None
    return Link(i, j, transform, fit, check)


def _chart_key(frame, cameras, paths):
    digest = hashlib.sha256(f"ortho-v1:{cv.__version__}:{SIDE}".encode())
    for i in _chart_ids(cameras):
        digest.update(f"{i}:{file_key(paths[i])}".encode())
        digest.update(frame.projection(cameras[i]).astype("<f8").tobytes())
    return digest.hexdigest()


def _read_matches(path):
    try:
        with np.load(path) as data:
            pairs = []
            for prefix, limit in (("fit", 16), ("check", 8)):
                index = data[prefix]
                if (
                    index.ndim != 2
                    or index.shape[1] != 3
                    or not 1 <= len(index) <= limit
                    or not np.issubdtype(index.dtype, np.integer)
                ):
                    return None
                offset = 0
                xy = data[f"{prefix}_xy"]
                if xy.shape != (index[:, 2].sum(), 8) or not np.isfinite(xy).all():
                    return None
                found = []
                for a, b, count in index:
                    if count < 24:
                        return None
                    chunk = xy[offset : offset + count]
                    found.append((int(a), int(b), *(chunk[:, k : k + 2] for k in (0, 2, 4, 6))))
                    offset += count
                pairs.append(found)
            if any({p[side] for p in pairs[0]} & {p[side] for p in pairs[1]} for side in (0, 1)):
                return None
            return pairs
    except OSError, EOFError, ValueError, KeyError, BadZipFile:
        return None


def _write_matches(path, link):
    data = {}
    for prefix, pairs in (("fit", link.fit), ("check", link.check)):
        data[prefix] = np.array([(a, b, len(x)) for a, b, x, *_ in pairs], dtype=np.int32)
        data[f"{prefix}_xy"] = np.concatenate([np.column_stack(pair[2:]) for pair in pairs])
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        atomic_npz(path, **data)
    except OSError:
        pass


def _inverse(t):
    s, r, d = t
    return 1 / s, r.T, -r.T @ d / s


def _compose(a, b):
    s, r, t = a
    u, v, w = b
    return s * u, r @ v, s * r @ w + t


def _apply(t, x):
    s, r, d = t
    return s * x @ r.T + d


def _held_out(link, poses, frames):
    i, j = link.i, link.j
    x, y = [np.concatenate([p[k] for p in link.check]) for k in (2, 3)]
    diff = _apply(poses[i], frames[i].world(x)) - _apply(poses[j], frames[j].world(y))
    return np.linalg.norm(diff, axis=1) / (poses[i][0] * frames[i].radius)


def _optimize(poses, links, root, frames):
    aeh_root = os.getenv("PHOTOSYNTH_AEH_ROOT")
    if aeh_root:
        folder = str(Path(aeh_root).expanduser())
        if folder not in sys.path:
            sys.path.append(folder)
    from aeh_standalone.world_motion.pi3x_long_global_graph import optimize_graph

    # Center each local parameterization on the observed surface. Otherwise
    # the arbitrary distance from a submap origin to its landmarks biases
    # the translation penalty when scales and rotations change.
    origins = {i: (1.0, np.eye(3), frames[i].center) for i in poses}
    seed = {i: _compose(t, origins[i]) for i, t in poses.items()}
    constraints = [
        (e.i, e.j, _compose(_inverse(origins[e.i]), _compose(e.transform, origins[e.j])))
        for e in links
    ]
    optimized, meta = optimize_graph(
        seed, constraints, gauge=root, translation_unit=2 / frames[root].radius
    )
    return {i: _compose(t, _inverse(origins[i])) for i, t in optimized.items()}, meta


def _components(links):
    pending = sorted(links, key=lambda e: -sum(len(p[2]) for p in e.fit))
    while pending:
        root = pending[0].i
        poses = {root: (1.0, np.eye(3), np.zeros(3))}
        while True:
            for edge in pending:
                i, j = edge.i, edge.j
                if (i in poses) == (j in poses):
                    continue
                if i in poses:
                    poses[j] = _compose(poses[i], edge.transform)
                else:
                    poses[i] = _compose(poses[j], _inverse(edge.transform))
                break
            else:
                break
        yield root, poses, [e for e in pending if e.i in poses]
        pending = [e for e in pending if e.i not in poses]


def _materialize(poses, models):
    cameras, points, edges = {}, [], []
    for index, t in poses.items():
        local, landmarks, local_edges = models[index]
        for i, c in local.items():
            pose = c["c2w"].copy()
            pose[:3, :3] = t[1] @ pose[:3, :3]
            pose[:3, 3] = _apply(t, pose[:3, 3])
            cameras[i] = dict(c, c2w=pose)
            if c.get("depth") is not None:
                cameras[i]["depth"] = (t[0] * c["depth"]).astype(np.float32)
        points.extend((_apply(t, x), track) for x, track in landmarks)
        edges.extend(local_edges)
    return cameras, points, edges


def _append_pairs(pairs, features, paths):
    by_camera = {}
    sizes = {}
    edges = []
    for a, b, _, _, u, v in pairs:
        ids = []
        for i, uv in ((a, u), (b, v)):
            start = sizes.get(i, len(features[i].points))
            sizes[i] = start + len(uv)
            by_camera.setdefault(i, []).append(uv)
            ids.append(np.arange(start, sizes[i]))
        if a > b:
            a, b = b, a
            ids.reverse()
        edges.append(
            Edge(
                a,
                b,
                np.column_stack(ids).astype(np.int32),
                None,
                np.ones(len(u), bool),
                float(len(u)),
            )
        )
    for i, blocks in by_camera.items():
        image = cv.imread(str(paths[i]))
        if image is None:
            raise OSError(f"无法读取照片 {i + 1}")
        f = features[i]
        uv = np.concatenate(blocks)
        x, y = uv.round().astype(int).T
        rgb = image[y.clip(0, f.height - 1), x.clip(0, f.width - 1), ::-1]
        del image
        f.points = np.concatenate([f.points, uv.astype(np.float32)])
        f.rgb = np.concatenate([f.rgb, rgb])
    return edges


def close(models, features, paths, original, report, progress, *, cache=None):
    frames = {}
    for i in sorted(range(len(models)), key=lambda k: -len(models[k][0]))[:6]:
        cameras, points, _ = models[i]
        frame = chart(cameras, points)
        if frame is not None:
            frames[i] = frame
    if len(frames) < 2:
        return models, []
    chart_keys = (
        {i: _chart_key(frame, models[i][0], paths) for i, frame in frames.items()}
        if cache is not None
        else {}
    )
    views = {}
    links = []
    for i, j in combinations(frames, 2):
        if {original[k] for k in models[i][0]} & {original[k] for k in models[j][0]}:
            continue
        path = cache / f"ortho-{chart_keys[i]}-{chart_keys[j]}.npz" if cache is not None else None
        reused = _read_matches(path) if path is not None else None
        if reused is None:
            for n in (i, j):
                if n not in views:
                    views[n] = _views(frames[n], models[n][0], paths)
            link = _measure(i, j, frames, views)
            if path is not None and link is not None:
                _write_matches(path, link)
        else:
            link = _fit_link(i, j, frames, *reused)
        progress("正射校正并匹配跨组地标")
        if link is not None:
            links.append(link)
    views.clear()
    merged, accepted, used = [], [], set()
    for root, poses, component in _components(links):

        def check(solution):
            return np.array([np.median(_held_out(link, solution, frames)) for link in component])

        before = check(poses)
        cycles = len(component) - len(poses) + 1
        details = {}
        if cycles:
            try:
                optimized, details = _optimize(poses, component, root, frames)
            except InterruptedError:
                raise
            except (ImportError, OSError, ValueError, RuntimeError) as exc:
                report["warnings"].append(f"全局图优化不可用，检查生成树配准。{str(exc)[:100]}")
            else:
                after = check(optimized)
                if (
                    details.get("accepted")
                    and after.max() <= before.max() + 0.005
                    and after.mean() <= before.mean() + 0.002
                ):
                    poses = optimized
                else:
                    details = {}
        gap = check(poses)
        if not np.all(gap < 0.045):
            continue
        # An interrupted window may share camera ids with another window.
        # Never overwrite poses when merging a connected component.
        if sum(len(models[i][0]) for i in poses) != len({k for i in poses for k in models[i][0]}):
            continue
        cameras, points, edges = _materialize(poses, models)
        fit = _append_pairs([p for link in component for p in link.fit], features, paths)
        verified = bridges.validate(cameras, fit, original, features)
        verified = bridges.validate_spatial(cameras, verified, original, features, points)
        groups = {tuple(sorted((original[e.a], original[e.b]))) for e in verified}
        if len(groups) != len(component):
            continue
        shared = structure.triangulate(cameras, features, verified, limit=6000)
        if len(shared) < 20 * len(component):
            continue
        merged.append((cameras, points + shared, edges + verified))
        used.update(poses)
        accepted.extend(verified)
        report["loopClosures"] = report.get("loopClosures", 0) + cycles
        report.setdefault("submapGraphs", []).append(
            dict(
                nodes=len(poses),
                edges=len(component),
                checkPairs=sum(len(e.check) for e in component),
                medianChartGapByLink=gap.round(5).tolist(),
                optimizer="aeh_mwe" if details else "tree",
                initialCost=details.get("initial_cost"),
                finalCost=details.get("final_cost"),
            )
        )
    return merged + [m for i, m in enumerate(models) if i not in used], accepted
