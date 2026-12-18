"""Retry ambiguous Classic overlaps with mixed LoopMap windows and held-out views."""

from __future__ import annotations

import cv2 as cv
import numpy as np
from scipy.spatial.transform import Rotation

from . import bridges, sim3, submap_graph, windows


def _target(models, rejected, visual, original):
    """Spend a single retry on the strongest mutual retrieval neighborhood."""
    eligible = {
        key
        for key, edges in rejected.items()
        if len(edges) >= 3 and all(len(models[g][0]) >= 6 for g in key)
    }
    if not eligible:
        return None
    owner = {i: g for g, (cameras, _, _) in enumerate(models) for i in cameras}
    ranks = bridges.retrieval_ranks(owner, visual, eligible=eligible, original=original)
    best = None
    for key, table in sorted(ranks.items()):
        reciprocal = sum(pair[::-1] in table for pair in table) // 2
        if reciprocal < 12 or (best and reciprocal <= best[0]):
            continue
        pairs = sorted(
            {tuple(sorted(pair)) for pair in table},
            key=lambda p: (table.get(p, 30) + table.get(p[::-1], 30), p),
        )
        sides = [
            list(dict.fromkeys(i for pair in pairs for i in pair if owner[i] == g))[:18]
            for g in key
        ]
        if min(map(len, sides)) >= 5:
            best = reciprocal, key, pairs[:56], sides
    return best


def _match(pairs, features, paths, cache, progress):
    from reconstruction.adapters.loftr import Matcher, checkpoint

    matcher = Matcher(checkpoint(), cache)
    matches = []
    for size in ((640, 480), (832, 608)):
        for k, (i, j) in enumerate(pairs):
            progress(f"复核跨组细节 · {size[0]} px · {k + 1}/{len(pairs)}")
            x, y = matcher.match((paths[i], paths[j]), size=size)
            result = bridges.verify(x, y, features[i], features[j])
            if result is None:
                continue
            valid, planar, hom, score = result
            matches.append((i, j, x[valid], y[valid], planar[valid], hom, score))
    return bridges.append_matches(matches, features, paths)


def _consistent(first, second, source):
    """Compare the transformed submap, independent of its local origin."""
    s, r, _ = first
    u, v, _ = second
    if abs(np.log(s / u)) > 0.16 or Rotation.from_matrix(r.T @ v).magnitude() > np.radians(5):
        return False
    cameras, points, _ = source
    if not points:
        return False
    centers = np.array([c["c2w"][:3, 3] for c in cameras.values()])
    radius = np.median(
        np.linalg.norm(np.array([x for x, _ in points]) - np.median(centers, axis=0), axis=1)
    )
    gap = np.linalg.norm(sim3.apply(first, centers) - sim3.apply(second, centers), axis=1)
    return np.median(gap) < 0.12 * min(s, u) * radius


def _check(key, transform, selected, edges, models, original, features):
    i, j = key
    poses = {i: (1.0, np.eye(3), np.zeros(3)), j: transform}
    cameras, points, _ = sim3.materialize(poses, models)
    checked = bridges.validate(cameras, edges, original, features)
    verified = bridges.validate_spatial(cameras, checked, original, features, points)
    # The same photograph pair at two resolutions still counts only once.
    unique = {(e.a, e.b): e for e in sorted(verified, key=lambda e: len(e.matches))}
    fit = [e for e in unique.values() if e.a in selected and e.b in selected]
    held = [e for e in unique.values() if e.a not in selected and e.b not in selected]
    if not held or not submap_graph.independent(fit):
        return None
    return submap_graph.Constraint(i, j, transform, fit, held)


def retry(models, rejected, visual, original, features, paths, cache, progress, report):
    target = _target(models, rejected, visual, original)
    if not target:
        return None
    try:
        return _propose(target, models, original, features, paths, cache, progress, report)
    except InterruptedError:
        raise
    except (RuntimeError, ImportError, OSError, ValueError, cv.error, np.linalg.LinAlgError) as exc:
        report["warnings"].append(f"跨组窗口复核未完成。{str(exc)[:100]}")
        return None


def _propose(target, models, original, features, paths, cache, progress, report):
    from reconstruction.adapters.loopmap import Predictor

    reciprocal, key, pairs, sides = target
    stats = dict(mutualPairs=reciprocal, attemptedPairs=len(pairs), windows=0, accepted=False)
    report["mixedWindowRetry"] = stats
    edges = _match(pairs, features, paths, cache, progress)
    if len({(e.a, e.b) for e in edges}) < 3:
        return None
    predictor = Predictor(cache)
    left, right = (models[k] for k in key)
    proposals = []
    for fold in range(4):
        # Exclude both endpoints of the later witness from the network
        # input and from both similarity fits. Never replace local poses.
        ids = [i for side in sides for n, i in enumerate(side) if n % 4 != fold]
        selected = set(ids)
        if not any(e.a not in selected and e.b not in selected for e in edges):
            continue
        stats["windows"] += 1
        values = predictor.predict(
            [paths[i] for i in ids],
            [features[i] for i in ids],
            lambda _: progress(f"检查跨组相机位姿 · {fold + 1}/4"),
        )
        joint = dict(zip(ids, values, strict=True))
        a = windows.similarity(left[0], joint)
        b = windows.similarity(joint, right[0])
        if a is None or b is None:
            continue
        t = sim3.compose(a, b)
        link = _check(key, t, selected, edges, models, original, features)
        for other, alternate in proposals:
            if (link or alternate) and _consistent(t, other, right):
                return link or alternate
        proposals.append((t, link))
    return None
