"""Align independently registered Classic submaps using verified 3D overlap."""

from collections import Counter, defaultdict
from dataclasses import dataclass
from itertools import combinations

import numpy as np
from scipy.optimize import least_squares
from scipy.spatial.transform import Rotation

from . import bridges, sim3, structure
from .features import Edge


@dataclass
class Constraint:
    i: int
    j: int
    transform: tuple  # j to i
    fit: list[Edge]
    check: list[Edge]
    small: bool = False

    @property
    def weight(self):
        return sum(len(edge.matches) for edge in self.fit)


def independent(edges):
    """At least two pairs must have no camera in common."""
    return any({e.a, e.b}.isdisjoint((f.a, f.b)) for e, f in combinations(edges, 2))


def _split(edges, small):
    """Reserve whole views on both sides. Two stars are not three independent pairs."""
    ranked = sorted(edges, key=lambda e: -e.score)
    for witness in ranked:
        rest = [e for e in ranked if not {e.a, e.b}.intersection((witness.a, witness.b))]
        if rest and (small or independent(rest)):
            return rest, [witness]
    return [], []


def _limited(edge, limit=256):
    if len(edge.matches) <= limit:
        return edge
    keep = np.linspace(0, len(edge.matches) - 1, limit, dtype=int)
    return Edge(edge.a, edge.b, edge.matches[keep], edge.homography, edge.planar[keep], edge.score)


def _overlap(link, cameras, points, original, features):
    verified = bridges.validate(cameras, link.fit + link.check, original, features)
    verified = bridges.validate_spatial(cameras, verified, original, features, points)
    held = {(e.a, e.b) for e in link.check}
    fit = [e for e in verified if (e.a, e.b) not in held]
    check = [e for e in verified if (e.a, e.b) in held]
    if not check or not fit or (not link.small and not independent(fit)):
        return None
    return Constraint(link.i, link.j, link.transform, fit, check, link.small)


def _measure(i, j, edges, models, original, features):
    left, right = models[i], models[j]
    small = min(len(left[0]), len(right[0])) == 2
    fit, check = _split(edges, small)
    if not fit:
        return None
    transform = bridges._transfer(right, left, [_limited(e) for e in fit], features)
    if transform is None:
        return None
    poses = {i: (1.0, np.eye(3), np.zeros(3)), j: transform}
    cameras, points, _ = sim3.materialize(poses, models)
    link = Constraint(i, j, transform, fit, check, small)
    return _overlap(link, cameras, points, original, features)


def _optimize(poses, links, root, models):
    """Robust Sim(3) graph with an anchored gauge and scale-independent residuals."""
    keys = [i for i in poses if i != root]
    centers, units = {}, {}
    for i in poses:
        cameras, points, _ = models[i]
        center = np.median([c["c2w"][:3, 3] for c in cameras.values()], axis=0)
        centers[i] = center
        radii = (
            np.linalg.norm(np.asarray([p for p, _ in points]) - center, axis=1) if points else []
        )
        units[i] = max(1e-6, float(np.median(radii)) if len(radii) else 1.0)

    # Optimize about the observed camera centers, independent of arbitrary local origins.
    def decode(params):
        result = {root: poses[root]}
        for key, row in zip(keys, params.reshape(-1, 7)):
            scale, rotation, offset = poses[key]
            s = scale * np.exp(row[0])
            r = Rotation.from_rotvec(row[1:4]).as_matrix() @ rotation
            t = offset + (scale * rotation - s * r) @ centers[key] + scale * units[key] * row[4:]
            result[key] = s, r, t
        return result

    def residual(params):
        state = decode(params)
        terms = []
        for link in links:
            i, j = link.i, link.j
            t = sim3.compose(sim3.inverse(state[i]), state[j])
            s, r, _ = link.transform
            terms.extend([np.log(t[0] / s) / 0.04])
            terms.extend(Rotation.from_matrix(t[1] @ r.T).as_rotvec() / 0.025)
            terms.extend(
                (sim3.apply(t, centers[j]) - sim3.apply(link.transform, centers[j]))
                / (units[i] * 0.025)
            )
        return np.asarray(terms)

    initial = np.zeros(len(keys) * 7)
    result = least_squares(residual, initial, loss="soft_l1", max_nfev=24, bounds=(-0.35, 0.35))
    before = float(np.sum(np.hypot(1, residual(initial)) - 1))
    if result.cost >= before or not np.isfinite(result.x).all():
        return poses, {}
    return decode(result.x), dict(initialCost=before, finalCost=float(result.cost))


def _join(cameras, points, verified, original, features):
    """Continue local tracks across views, without assigning a pixel to two landmarks."""
    lookup = {(i, k): n for n, (_, t) in enumerate(points) for i, k in t.items() if i in cameras}
    candidates = structure.triangulate(cameras, features, verified, limit=6000)
    occupied, joined = set(), []
    for _, track in sorted(candidates, key=lambda pair: -len(pair[1])):
        local = {lookup[key] for key in track.items() if key in lookup}
        if occupied.intersection(local):
            continue
        merged = dict(track)
        for n in local:
            merged.update({i: k for i, k in points[n][1].items() if i in cameras})
        if not track.items() <= merged.items() or any(
            merged[i] != k for n in local for i, k in points[n][1].items() if i in cameras
        ):
            continue
        occupied.update(local)
        joined.append(merged)

    # Two very similar cameras can triangulate a point far in front of the
    # actual surface even when their epipolar residual is tiny. Check depth
    # against the unmerged reconstructions before accepting a shared point.
    proposed = structure.triangulate_tracks(cameras, features, joined)
    support = bridges._landmarks(cameras, points)
    observations = defaultdict(list)
    for n, (_, track) in enumerate(proposed):
        for i, k in track.items():
            observations[i].append((n, k))
    good = np.ones(len(proposed), bool)
    xyz = np.array([x for x, _ in proposed])
    for i, rows in observations.items():
        indices, keys = np.asarray(rows).T
        camera = cameras[i]
        lifted, _ = bridges._lift(camera, features[i], keys, support[i])
        gap, _ = bridges._relative_gap(xyz[indices], lifted, camera, camera)
        good[indices] &= ~np.isfinite(lifted).all(axis=1) | (gap < 0.18)
        pixels, depth = structure.project(camera["c2w"], camera["k"], xyz[indices])
        error = np.linalg.norm(pixels - features[i].points[keys], axis=1)
        good[indices] &= (depth > 0) & (
            error <= max(2.0, max(features[i].width, features[i].height) / 360)
        )

    removed, shared = set(), []
    for ok, (x, t) in zip(good, proposed):
        if not ok or len({original[i] for i in t}) < 2:
            continue
        local = {lookup[key] for key in t.items() if key in lookup}
        if any(any(i in cameras and t.get(i) != k for i, k in points[n][1].items()) for n in local):
            continue
        removed.update(local)
        shared.append((x, t))
    return [p for n, p in enumerate(points) if n not in removed], shared


def _assemble(poses, links, models, original, features):
    cameras, points, edges = sim3.materialize(poses, models)
    verified = []
    for link in links:
        overlap = _overlap(link, cameras, points, original, features)
        if not overlap:
            return None
        verified.extend(overlap.fit + overlap.check)
    points, shared = _join(cameras, points, verified, original, features)
    owner = {i: k for k in poses for i in models[k][0]}
    support = Counter(
        pair for _, track in shared for pair in combinations(sorted({owner[i] for i in track}), 2)
    )
    if any(support[link.i, link.j] < 20 for link in links):
        return None
    return (cameras, points + shared, edges + verified), verified


def fuse(models, edges, original, features, report, *, retry=None):
    owner = {i: k for k, (cameras, _, _) in enumerate(models) for i in cameras}
    cross = defaultdict(list)
    for e in edges:
        if (
            e.a in owner
            and e.b in owner
            and owner[e.a] != owner[e.b]
            and original[e.a] != original[e.b]
        ):
            cross[tuple(sorted((owner[e.a], owner[e.b])))].append(e)
    links = []
    rejected = {}
    for (i, j), batch in cross.items():
        link = _measure(i, j, batch, models, original, features)
        if link:
            links.append(link)
        else:
            rejected[i, j] = batch
    if retry and rejected:
        extra = retry(rejected)
        if extra:
            # Commit the optional edge only after triangulation succeeds.
            # A bad extra constraint must not discard an otherwise valid graph.
            trial = dict(
                loopClosures=report.get("loopClosures", 0),
                submapGraphs=list(report.get("submapGraphs", [])),
            )
            result, verified = _merge(models, links + [extra], original, features, trial)
            if any({owner[e.a], owner[e.b]} == {extra.i, extra.j} for e in verified):
                report.update(trial)
                report["mixedWindowRetry"]["accepted"] = True
                return result, verified
    return _merge(models, links, original, features, report)


def _merge(models, links, original, features, report):
    report["bridgeVerifiedGroups"] = len(links)
    used, merged, accepted = set(), [], []
    for root, poses, component in sim3.components(links):
        if sum(len(models[i][0]) for i in poses) != len({k for i in poses for k in models[i][0]}):
            continue
        cycles = len(component) - len(poses) + 1
        assembled, details = None, {}
        if cycles:
            optimized, details = _optimize(poses, component, root, models)
            if details:
                assembled = _assemble(optimized, component, models, original, features)
        if assembled is None:
            details = {}
            assembled = _assemble(poses, component, models, original, features)
        if assembled is None:
            continue
        model, verified = assembled
        used.update(poses)
        merged.append(model)
        accepted.extend(verified)
        report["loopClosures"] = report.get("loopClosures", 0) + cycles
        report.setdefault("submapGraphs", []).append(
            dict(
                nodes=len(poses),
                edges=len(component),
                checkPairs=sum(len(e.check) for e in component),
                optimizer="sim3" if details else "tree",
                **details,
            )
        )
    return merged + [m for k, m in enumerate(models) if k not in used], accepted
