"""Find and verify shared landmarks between initially disconnected camera groups."""

from __future__ import annotations

import hashlib
from collections import defaultdict
from itertools import combinations

import cv2 as cv
import numpy as np

from . import sim3
from .features import Edge, file_key
from .guided import bearings
from .structure import triangulate


def retrieval_ranks(owner, visual, *, eligible=None, original=None):
    """Group directed neighbor ranks by unordered submap pair."""
    ranks = defaultdict(dict)
    for i, group in owner.items():
        for rank, value in enumerate(visual[i]):
            j = int(value)
            if j not in owner or group == owner[j]:
                continue
            if original is not None and original[i] == original[j]:
                continue
            key = tuple(sorted((group, owner[j])))
            if eligible is None or key in eligible:
                ranks[key][i, j] = rank
    return ranks


def _retrieved(groups, visual):
    """Rank all retrieval hits before truncation. A popular view gets one vote per round."""
    owner = {i: k for k, group in enumerate(groups) if len(group) >= 2 for i in group}
    batches = []
    for key, ranks in retrieval_ranks(owner, visual).items():

        def cost(pair):
            a, b = sorted((ranks.get(pair, 30), ranks.get(pair[::-1], 30)))
            return a + 0.45 * b

        pairs = {tuple(sorted(pair)) for pair in ranks}
        ordered = sorted(pairs, key=lambda p: (cost(p), p))
        chosen = []
        while ordered and len(chosen) < 12:
            used = set()
            rest = []
            for pair in ordered:
                if not used.intersection(pair):
                    chosen.append(pair)
                    used.update(pair)
                    if len(chosen) == 12:
                        break
                else:
                    rest.append(pair)
            ordered = rest
        if (
            len({i for pair in chosen for i in pair if owner[i] == key[0]}) < 2
            or len({i for pair in chosen for i in pair if owner[i] == key[1]}) < 2
        ):
            continue
        priority = sum(1 / (3 + cost(p)) for p in chosen[:4])
        batches.append((-priority, key, chosen))
    return [(key, pairs) for _, key, pairs in sorted(batches)[:48]]


def _pairs(groups, features, visual, mode):
    if mode == "classic" and visual is not None:
        return _retrieved(groups, visual)
    membership = {i: model for model, group in enumerate(groups) if len(group) >= 2 for i in group}
    active = [group for group in groups if len(group) >= 2]
    if len(active) < 2:
        return []
    candidates = defaultdict(set)
    if len(membership) <= 180:
        for left, right in combinations(active, 2):
            if len(candidates) >= 40:
                break
            a = np.stack([features[i].global_desc for i in left])
            b = np.stack([features[i].global_desc for i in right])
            sim = a @ b.T
            ia, ib = np.unravel_index(np.argsort(sim, axis=None)[-8:], sim.shape)
            key = membership[left[0]], membership[right[0]]
            candidates[key].update(tuple(sorted((left[x], right[y]))) for x, y in zip(ia, ib))
            # Favor boundary candidates for capture sequences. All must still verify independently.
            if mode != "classic" or len(groups) <= 5:
                ordered = sorted((i, membership[i]) for i in left + right)
                boundaries = [(u, v) for ((u, a), (v, b)) in zip(ordered, ordered[1:]) if a != b]
                for u, v in boundaries[:4]:
                    before = sorted(groups[membership[u]], key=lambda i: abs(i - u))[:3]
                    after = sorted(groups[membership[v]], key=lambda i: abs(i - v))[:3]
                    candidates[key].update(tuple(sorted((x, y))) for x, y in zip(before, after))
    if visual is not None:
        for a, row in enumerate(visual):
            if a not in membership:
                continue
            for value in row:
                b = int(value)
                if b not in membership or membership[a] == membership[b]:
                    continue
                key = tuple(sorted((membership[a], membership[b])))
                if len(candidates[key]) < 12:
                    candidates[key].add(tuple(sorted((a, b))))
    result = []
    for key in sorted(candidates, key=lambda k: (-min(len(groups[k[0]]), len(groups[k[1]])), k)):
        pairs = candidates[key]
        if not pairs:
            continue
        chosen = sorted(
            pairs,
            key=lambda p: (
                min(abs(p[1] - p[0]), 20) * 0.012
                - float(features[p[0]].global_desc @ features[p[1]].global_desc)
            ),
        )[:12]
        result.append((key, chosen))
        if sum(len(p) for _, p in result) >= 60:
            break
    return result


def verify(first, second, left, right):
    if len(first) < 35:
        return None
    size = max(left.width, left.height, right.width, right.height)
    tolerance = max(1.5, size / 440)
    try:
        hom, h_mask = cv.findHomography(first, second, cv.USAC_MAGSAC, tolerance, maxIters=3500)
    except cv.error:
        hom, h_mask = None, None
    try:
        fund, f_mask = cv.findFundamentalMat(first, second, cv.USAC_MAGSAC, tolerance, 0.999, 4500)
    except cv.error:
        fund, f_mask = None, None
    h = (
        h_mask.ravel().astype(bool)
        if hom is not None and h_mask is not None
        else np.zeros(len(first), bool)
    )
    f = (
        f_mask.ravel().astype(bool)
        if fund is not None and f_mask is not None
        else np.zeros(len(first), bool)
    )
    valid = f if f.sum() > h.sum() * 1.08 else h
    if valid.sum() < 35 or valid.mean() < 0.22:
        return None
    coverage = []
    for xy, image in [(first, left), (second, right)]:
        bins = (6 * xy[valid] / [image.width, image.height]).astype(int).clip(0, 5)
        coverage.append(len(np.unique(bins[:, 0] + 6 * bins[:, 1])))
    if min(coverage) < 5:
        return None
    return valid, h, hom, float(valid.sum() * np.sqrt(min(coverage) / 36))


def connect(paths, features, groups, mode, cache, visual, progress, *, report=None):
    from reconstruction.adapters.loftr import Matcher, checkpoint

    directory = checkpoint()
    pairs = _pairs(groups, features, visual, mode)
    if report is not None:
        report["bridgeCandidateGroups"] = len(pairs)
    if not pairs or not (directory / "model.safetensors").is_file():
        return []
    # A failed exhaustive rotation/crop search can cost hundreds of model
    # calls. Only memoize completed negative searches, never a spatial verdict.
    staged = mode == "classic" and visual is not None
    signature = hashlib.sha256(
        f"loftr-search-v4:{staged}:{cv.__version__}:{file_key(directory / 'model.safetensors')}".encode()
    )
    for key, batch in pairs:
        smaller = min((groups[key[0]], groups[key[1]]), key=len)
        signature.update(
            repr(
                [(file_key(paths[i]), file_key(paths[j]), i in smaller) for i, j in batch]
            ).encode()
        )
    empty = cache / f"no-bridge-{signature.hexdigest()}.empty"
    if empty.exists():
        return []
    matcher = Matcher(directory, cache)
    total = sum(len(p) for _, p in pairs)
    checked = 0
    matches = []
    for key, batch in pairs:
        supporting = []
        orientation = 0
        left = set(groups[key[0]])

        def supported(rows):
            return (
                len({i if i in left else j for i, j, *_ in rows}) >= 2
                and len({j if i in left else i for i, j, *_ in rows}) >= 2
            )

        smaller = min((groups[key[0]], groups[key[1]]), key=len)
        for pair_index, (i, j) in enumerate(batch):
            # Even perfect matches in all remaining pairs cannot provide two
            # cameras on each side. Skip futile calls for this group pair.
            if not supported(supporting + batch[pair_index:]):
                checked += len(batch) - pair_index
                break
            # Probe different viewpoints before expanding a group. Use the
            # first match to predict the roll of later pairs in either order.
            if staged and pair_index >= 4 and not supporting:
                checked += len(batch) - pair_index
                break
            best = None
            rotations = (0, 90, 270, 180, 45, 315, 135, 225)
            if staged:
                predicted = orientation if i in left else -orientation % 360
                rotations = (
                    rotations[:4] if pair_index == 0 else tuple(dict.fromkeys((predicted, 0)))
                )
            for rotation in rotations:
                xy, uv = matcher.match((paths[i], paths[j]), rotation, None)
                visible = (uv >= 0).all(axis=1) & (
                    uv < [features[j].width, features[j].height]
                ).all(axis=1)
                xy, uv = xy[visible], uv[visible]
                result = verify(xy, uv, features[i], features[j])
                if result is not None:
                    valid, planar, hom, score = result
                    if best is None or best[-1] < score:
                        best = (i, j, xy[valid], uv[valid], planar[valid], hom, score)
                        if staged and not supporting:
                            orientation = rotation if i in left else -rotation % 360
                    if valid.sum() >= 160 and valid.mean() >= 0.48:
                        break
            if best is None and pair_index < 10 and not staged:
                reverse = i in smaller
                for crop in ((0.13, 0, 0.87, 0.61), (0.12, 0.20, 0.88, 0.92)):
                    for rotation in (0, 90, 270, 180):
                        if reverse:
                            uv, xy = matcher.match((paths[j], paths[i]), rotation, crop)
                        else:
                            xy, uv = matcher.match((paths[i], paths[j]), rotation, crop)
                        result = verify(xy, uv, features[i], features[j])
                        if result is not None:
                            valid, planar, hom, score = result
                            if best is None or best[-1] < score:
                                best = (i, j, xy[valid], uv[valid], planar[valid], hom, score)
                    if best is not None:
                        break
            if best is not None:
                supporting.append(best)
            checked += 1
            progress(checked / total, f"验证宽基线图像重叠 · {checked}/{total}")
        if supported(supporting):
            matches.extend(supporting)
    if not matches:
        empty.touch()
    return append_matches(matches, features, paths)


def append_matches(matches, features, paths):
    from PIL import Image
    from scipy.spatial import cKDTree

    edges = []
    for i, j, xy, uv, planar, hom, score in matches:
        a, b = features[i], features[j]
        # Reuse nearby sparse landmarks so optimization can continue their tracks.
        ids = []
        for image, coords, path in [(a, xy, paths[i]), (b, uv, paths[j])]:
            if len(image.points):
                distance, index = cKDTree(image.points).query(coords)
            else:
                distance, index = np.full(len(coords), np.inf), np.zeros(len(coords), dtype=int)
            fresh = distance > max(1.1, max(image.width, image.height) / 850)
            if fresh.any():
                index[fresh] = np.arange(len(image.points), len(image.points) + fresh.sum())
                with Image.open(path) as raw:
                    rgb = np.asarray(raw.convert("RGB"))
                    x, y = coords[fresh].round().astype(int).T
                    color = rgb[y.clip(0, image.height - 1), x.clip(0, image.width - 1)]
                image.points = np.concatenate((image.points, coords[fresh]))
                image.rgb = np.concatenate((image.rgb, color))
            ids.append(index)
        pairs = np.column_stack(ids).astype(np.int32)
        keep = np.unique(pairs, return_index=True, axis=0)[1]
        edges.append(
            Edge(i, j, pairs[keep], hom if planar.sum() >= 25 else None, planar[keep], score)
        )
    return edges


def validate(cameras, edges, original, features):
    """Require the recovered cameras to explain the same wide-baseline matches."""
    links = defaultdict(list)
    for edge in edges:
        if edge.a not in cameras or edge.b not in cameras:
            continue
        pa, pb = cameras[edge.a], cameras[edge.b]
        x, y = edge.matches.T
        ra = bearings(features[edge.a].points[x], pa["k"]) @ pa["c2w"][:3, :3].T
        rb = bearings(features[edge.b].points[y], pb["k"]) @ pb["c2w"][:3, :3].T
        d = pb["c2w"][:3, 3] - pa["c2w"][:3, 3]
        if np.linalg.norm(d) <= 1e-7:
            continue
        normal = np.cross(ra, d)
        sine = np.linalg.norm(normal, axis=1)
        angular_error = np.abs((normal * rb).sum(axis=1)) / np.maximum(sine, 1e-9)
        cosine = np.sum(ra * rb, axis=1)
        parallax = 1 - cosine**2
        da, db = ra @ d, rb @ d
        valid = (sine > 1e-8) & (parallax > 2e-5) & (da - cosine * db > 0) & (cosine * da - db > 0)
        pixels = angular_error * min(pb["k"][:2])
        tight = valid & (pixels < 3.4)
        limit = max(5.5, 0.015 * max(features[edge.b].width, features[edge.b].height))
        valid &= (angular_error < 0.027) & (pixels < limit)
        if valid.sum() >= 16 and tight.sum() >= 7 and valid.mean() >= 0.27:
            a, b = original[edge.a], original[edge.b]
            links[min(a, b), max(a, b)].append(edge)
    verified = []
    for (a, b), candidates in links.items():
        left = {e.a if original[e.a] == a else e.b for e in candidates}
        right = {e.a if original[e.a] == b else e.b for e in candidates}
        if min(len(left), len(right)) >= 2:
            verified.extend(candidates)
    return verified


def _landmarks(model, points):
    lookup = defaultdict(dict)
    for xyz, track in points:
        for i, p in track.items():
            if i in model:
                lookup[i][p] = xyz
    return lookup


def _lift(camera, image, indices, landmarks):
    pixels = image.points[indices]
    rows = np.full((len(indices), 3), np.nan)
    depth = camera.get("depth")
    pose = camera["c2w"]
    if depth is not None:
        h, w = depth.shape
        xy = ((pixels + 0.5) * [w / image.width, h / image.height] - 0.5).round().astype(int)
        z = depth[xy[:, 1].clip(0, h - 1), xy[:, 0].clip(0, w - 1)]
        local = np.column_stack(
            ((pixels - camera["k"][2:]) / camera["k"][:2], np.ones(len(pixels)))
        )
        valid = np.isfinite(z) & (z > 0)
        rows[valid] = (local[valid] * z[valid, None]) @ pose[:3, :3].T + pose[:3, 3]
    anchored = np.zeros(len(indices), dtype=bool)
    for n, index in enumerate(indices):
        if index in landmarks:
            rows[n] = landmarks[index]
            anchored[n] = True
    return rows, anchored


def _guided_lift(camera, image, indices, landmarks):
    from scipy.spatial import cKDTree

    rows, anchored = _lift(camera, image, indices, landmarks)
    if len(landmarks) < 10:
        return rows, anchored
    support = np.fromiter(landmarks, dtype=int)
    points = np.asarray([landmarks[i] for i in support])
    pose = camera["c2w"]
    z = (points - pose[:3, 3]) @ pose[:3, 2]
    valid = np.isfinite(z) & (z > 0)
    if valid.sum() < 10:
        return rows, anchored
    support, z = support[valid], z[valid]
    uv = image.points[support]
    xy = image.points[indices]
    radii = max(image.width, image.height) * np.array([0.012, 0.037])
    distance, nearest = cKDTree(uv).query(xy, k=7)
    reliable = (~anchored) & (distance[:, 0] < radii[0]) & (distance[:, 3] < radii[1])
    if not reliable.any():
        return rows, anchored
    neighbors = nearest[reliable]
    local_z = z[neighbors]
    z_median = np.median(local_z, axis=1)
    inverse = z_median[:, None] / local_z
    deviation = np.abs(inverse - 1)
    # A planar neighborhood is linear in inverse pinhole depth. Reject depth
    # discontinuities rather than extrapolating a surface across them.
    predictors = np.concatenate(
        ((uv[neighbors] - xy[reliable, None, :]) / radii[1], np.ones((*neighbors.shape, 1))),
        axis=2,
    )
    distance = distance[reliable]
    weights = np.maximum(0.1, 1 - distance / radii[1])
    weights *= np.minimum(1.0, 0.13 / np.maximum(0.03, deviation))
    a = np.einsum("bni,bnj,bn->bij", predictors, predictors, weights)
    b = np.einsum("bni,bn,bn->bi", predictors, inverse, weights)
    solution = np.linalg.solve(a + np.diag([0.025, 0.025, 0.001]), b[..., None])[..., 0]
    error = np.abs(np.einsum("bni,bi->bn", predictors, solution) - inverse)
    supported = ((error < 0.095) & (distance < radii[1])).sum(axis=1) >= 4
    supported &= (solution[:, 2] > 0.72) & (solution[:, 2] < 1.36)
    selected = np.flatnonzero(reliable)[supported]
    estimated_z = z_median[supported] / solution[supported, 2]
    local = np.column_stack(
        ((xy[selected] - camera["k"][2:]) / camera["k"][:2], np.ones(len(selected)))
    )
    rows[selected] = (local * estimated_z[:, None]) @ pose[:3, :3].T + pose[:3, 3]
    anchored[selected] = True
    return rows, anchored


def _relative_gap(left, right, ca, cb):
    za = (left - ca["c2w"][:3, 3]) @ ca["c2w"][:3, 2]
    zb = (right - cb["c2w"][:3, 3]) @ cb["c2w"][:3, 2]
    depth = 0.5 * (za + zb)
    error = np.full(len(depth), np.inf)
    valid = (
        (za > 1e-8) & (zb > 1e-8) & np.isfinite(left).all(axis=1) & np.isfinite(right).all(axis=1)
    )
    error[valid] = np.linalg.norm(left[valid] - right[valid], axis=1) / depth[valid]
    return error, depth


def validate_spatial(cameras, edges, original, features, points):
    """Keep bridges with repeatable 3D overlap in an already shared coordinate frame."""
    landmarks = _landmarks(cameras, points)
    by_group = defaultdict(list)
    for edge in edges:
        if edge.a not in cameras or edge.b not in cameras:
            continue
        a, b = edge.a, edge.b
        u, v = edge.matches.T
        pa, pb = cameras[a], cameras[b]
        raw_a, _ = _lift(pa, features[a], u, landmarks[a])
        raw_b, _ = _lift(pb, features[b], v, landmarks[b])
        display, depth = _relative_gap(raw_a, raw_b, pa, pb)
        valid = np.isfinite(display)
        if valid.sum() < 24 or np.median(display[valid]) > 0.24:
            continue
        x, _ = _guided_lift(pa, features[a], u, landmarks[a])
        y, _ = _guided_lift(pb, features[b], v, landmarks[b])
        surface, _ = _relative_gap(x, y, pa, pb)
        support = (display < 0.17) & (surface < 0.15)
        if support.sum() < max(14, 0.35 * valid.sum()):
            continue
        centers = (x[support] + y[support]) * 0.5
        singular = np.linalg.svd(centers - np.median(centers, axis=0), compute_uv=False)
        # A point cluster or line does not provide enough spatial leverage to
        # establish both rotation and scale, even if individual rays agree.
        if singular[1] < 0.04 * np.sqrt(support.sum()) * np.median(depth[support]):
            continue
        key = tuple(sorted((original[a], original[b])))
        by_group[key].append(
            Edge(a, b, edge.matches[support], edge.homography, edge.planar[support], edge.score)
        )
    ready = []
    for (a, b), candidates in by_group.items():
        first = {e.a if original[e.a] == a else e.b for e in candidates}
        second = {e.a if original[e.a] == b else e.b for e in candidates}
        if min(len(first), len(second)) >= 2:
            ready.extend(candidates)
    return ready


def _transfer(first, second, edges, features):
    src, source_points, _ = first
    dst, target_points, _ = second
    ax, bx = _landmarks(src, source_points), _landmarks(dst, target_points)
    original = {i: 0 for i in src} | {i: 1 for i in dst}
    records = []
    for e in edges:
        if e.a not in original or e.b not in original or original[e.a] == original[e.b]:
            continue
        a, b = (e.a, e.b) if e.a in src else (e.b, e.a)
        u, v = e.matches.T if a == e.a else e.matches.T[::-1]
        x, xs = _guided_lift(src[a], features[a], u, ax[a])
        y, ys = _guided_lift(dst[b], features[b], v, bx[b])
        good = np.isfinite(x).all(axis=1) & np.isfinite(y).all(axis=1)
        if good.sum() >= 12:
            records.append((a, b, u[good], v[good], x[good], y[good], xs[good] & ys[good]))
    if not records or (len(records) == 1 and len(records[0][4]) < 35):
        return None
    x = np.concatenate([row[4] for row in records])
    y = np.concatenate([row[5] for row in records])
    stable = np.concatenate([row[6] for row in records])
    x_depth = np.concatenate(
        [
            (points - src[a]["c2w"][:3, 3]) @ src[a]["c2w"][:3, 2]
            for a, _, _, _, points, *_ in records
        ]
    )
    y_depth = np.concatenate(
        [
            (points - dst[b]["c2w"][:3, 3]) @ dst[b]["c2w"][:3, 2]
            for _, b, _, _, _, points, _ in records
        ]
    )
    typical_depth = float(np.median(y_depth))
    if typical_depth < 1e-7:
        return None
    depth_weight = np.maximum(typical_depth * 0.22, y_depth)
    pair_weight = np.concatenate(
        [np.full(len(row[4]), 1 / max(20, len(row[4]))) for row in records]
    )
    rng = np.random.default_rng(0)
    pool = np.flatnonzero(stable) if stable.sum() >= 10 else np.arange(len(x))
    hypotheses = [sim3.estimate(x[pool], y[pool])]
    for _ in range(180):
        take = rng.choice(pool, size=4, replace=False)
        hypotheses.append(sim3.estimate(x[take], y[take]))
    best = None
    for scale, rot, t in hypotheses:
        if not 0.002 < scale < 500:
            continue
        error = np.linalg.norm((scale * x @ rot.T + t) - y, axis=1) / depth_weight
        inside = error < 0.17
        score = float(np.sum(pair_weight[inside] * (1 + 2 * stable[inside])))
        if inside.sum() >= 20 and (best is None or score > best[0]):
            best = (score, inside)
    if best is None:
        return None

    from scipy.optimize import least_squares
    from scipy.spatial.transform import Rotation

    seed = sim3.estimate(x[best[1]], y[best[1]])
    if not 0.002 < seed[0] < 500:
        return None
    x_pose = np.concatenate(
        [np.repeat(src[a]["c2w"][None, ...], len(u), axis=0) for a, _, u, *_ in records]
    )
    y_pose = np.concatenate(
        [np.repeat(dst[b]["c2w"][None, ...], len(v), axis=0) for _, b, _, v, *_ in records]
    )
    x_lens = np.concatenate(
        [np.repeat(src[a]["k"][None, ...], len(u), axis=0) for a, _, u, *_ in records]
    )
    y_lens = np.concatenate(
        [np.repeat(dst[b]["k"][None, ...], len(v), axis=0) for _, b, _, v, *_ in records]
    )
    px = np.concatenate([features[a].points[u] for a, _, u, *_ in records])
    py = np.concatenate([features[b].points[v] for _, b, _, v, *_ in records])
    xa = np.column_stack(((px - x_lens[:, 2:]) / x_lens[:, :2], np.ones(len(x))))
    ya = np.column_stack(((py - y_lens[:, 2:]) / y_lens[:, :2], np.ones(len(y))))
    ra = np.einsum("ni,nji->nj", xa, x_pose[:, :3, :3])
    rb = np.einsum("ni,nji->nj", ya, y_pose[:, :3, :3])
    ra /= np.linalg.norm(ra, axis=1)[:, None]
    rb /= np.linalg.norm(rb, axis=1)[:, None]
    base = np.r_[np.log(seed[0]), Rotation.from_matrix(seed[1]).as_rotvec(), seed[2]]
    reference_depth = np.maximum(typical_depth * 0.22, 0.5 * (y_depth + seed[0] * x_depth))
    weights = np.sqrt(pair_weight / np.median(pair_weight))

    def unpack(values):
        return np.exp(values[0]), Rotation.from_rotvec(values[1:4]).as_matrix(), values[4:]

    def offset(world, cameras, lenses, pixels):
        local = np.einsum("ni,nij->nj", world - cameras[:, :3, 3], cameras[:, :3, :3])
        z = np.maximum(local[:, 2:], 1e-5)
        return (local[:, :2] / z * lenses[:, :2] + lenses[:, 2:] - pixels) / 8

    def terms(values):
        scale, rotation, shift = unpack(values)
        forward = scale * x @ rotation.T + shift
        reverse = ((y - shift) @ rotation) / scale
        xyz = (forward - y) / (0.055 * reference_depth[:, None])
        direction = y_pose[:, :3, 3] - (scale * x_pose[:, :3, 3] @ rotation.T + shift)
        transformed = ra @ rotation.T
        normal = np.cross(transformed, direction)
        epipolar = (normal * rb).sum(axis=1) / np.maximum(1e-8, np.linalg.norm(normal, axis=1))
        return (
            np.column_stack(
                (
                    0.12 * offset(forward, y_pose, y_lens, py),
                    0.12 * offset(reverse, x_pose, x_lens, px),
                    xyz * (1 + stable[:, None]),
                    epipolar * 115,
                )
            )
            * weights[:, None]
        )

    try:
        lower = np.r_[base[0] - 2, np.full(6, -np.inf)]
        upper = np.r_[base[0] + 2, np.full(6, np.inf)]
        fit = least_squares(
            lambda values: terms(values).ravel(),
            base,
            bounds=(lower, upper),
            loss="soft_l1",
            max_nfev=35,
        )
        scale, rotation, shift = unpack(fit.x)
        relative = np.linalg.norm(scale * x @ rotation.T + shift - y, axis=1) / reference_depth
        consensus = (relative < 0.16) & (np.abs(terms(fit.x)[:, -1] / weights) < 3.5)
        if consensus.sum() >= 25:
            fit = least_squares(
                lambda values: terms(values)[consensus].ravel(),
                fit.x,
                bounds=(lower, upper),
                loss="soft_l1",
                max_nfev=30,
            )
        return unpack(fit.x)
    except ValueError, np.linalg.LinAlgError:
        return None


def fuse(models, edges, original, features):
    """Fit a shared gauge to independently reconstructed sparse and depth landmarks."""
    models = list(models)
    count = 0
    for _ in range(min(8, len(models) - 1)):
        accepted = False
        owner = {i: index for index, (cameras, _, _) in enumerate(models) for i in cameras}
        cross_pairs = defaultdict(list)
        for edge in edges:
            a, b = owner.get(edge.a), owner.get(edge.b)
            if a is not None and b is not None and a != b:
                cross_pairs[min(a, b), max(a, b)].append(edge)
        for (destination, source), cross in sorted(cross_pairs.items()):
            if len(cross) < 2:
                continue
            left, right = models[destination], models[source]
            candidate = _transfer(right, left, cross, features)
            if candidate is None:
                continue
            identity = (1.0, np.eye(3), np.zeros(3))
            cameras, local, _ = sim3.materialize({destination: identity, source: candidate}, models)
            checked = validate(cameras, cross, original, features)
            verified = validate_spatial(cameras, checked, original, features, local)
            if not verified:
                continue
            shared = triangulate(cameras, features, verified, limit=6000)
            if len(shared) < 20:
                continue
            points = local + shared
            models[destination] = (cameras, points, left[2] + right[2] + verified)
            del models[source]
            count += len(verified)
            accepted = True
            break
        if not accepted:
            break
    return models, count
