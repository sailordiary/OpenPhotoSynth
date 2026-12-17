"""Register additional images against independently triangulated landmarks."""

from __future__ import annotations

from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from threading import Lock

import cv2 as cv
import numpy as np

from .features import Edge
from .structure import project


@dataclass
class _Map:
    cameras: dict
    points: list
    xyz: np.ndarray
    by_image: dict
    landmark_rows: list
    index: object = None
    keys: np.ndarray | None = None
    lock: Lock | None = None


def _landmarks(cameras, points, data):
    """Select map points with positive depth and independent, calibrated observations."""
    coords = np.asarray([xyz for xyz, _ in points], dtype=np.float64).reshape(-1, 3)
    observations = defaultdict(list)
    for p, (_, track) in enumerate(points):
        for i, key in track.items():
            if i in cameras and key < len(data[i].desc):
                observations[i].append((p, key))
    good = [dict() for _ in points]
    for i, pairs in observations.items():
        f = data[i]
        p, key = np.asarray(pairs, dtype=int).T
        pixels, z = project(cameras[i]["c2w"], cameras[i]["k"], coords[p])
        acceptable = (z > 0) & (
            np.linalg.norm(pixels - f.points[key], axis=1)
            <= max(3.0, 0.006 * max(f.width, f.height))
        )
        for a, b in zip(p[acceptable], key[acceptable]):
            good[a][i] = int(b)
    mapping = defaultdict(dict)
    rows = []
    for p, track in enumerate(good):
        if len(track) < 2:
            continue
        views = sorted(track)
        center = np.stack([cameras[i]["c2w"][:3, 3] for i in views])
        angle = coords[p] - center
        distance = np.linalg.norm(angle, axis=1, keepdims=True)
        rays = angle / np.maximum(1e-8, distance)
        if np.linalg.norm(rays - rays[0], axis=1).max() < 0.008:
            continue
        for i, key in track.items():
            mapping[i][key] = p
        rows.append((p, views[0], track[views[0]]))
        # Retain the most distinct observation as a separate descriptor.
        far = views[int(np.argmax(np.linalg.norm(rays - rays[0], axis=1)))]
        if far != views[0]:
            rows.append((p, far, track[far]))
    return _Map(cameras, points, coords, mapping, rows, lock=Lock())


def _index(model, data):
    if model.index is None:
        rows = model.landmark_rows
        if len(rows) > 36000:
            rows = [rows[i] for i in np.linspace(0, len(rows) - 1, 36000, dtype=int)]
        if len(rows) < 8:
            return None, None
        model.keys = np.array([p for p, _, _ in rows], dtype=np.int32)
        desc = np.stack([data[i].desc[k] for _, i, k in rows])
        model.index = cv.flann_Index(desc, {"algorithm": 1, "trees": 4})
    return model.index, model.keys


def _descriptor_candidates(model, data, query):
    if len(query.desc) < 22:
        return []
    if model.lock is None:
        return []
    with model.lock:
        index, ids = _index(model, data)
        if index is None:
            return []
        neighbors, distance = index.knnSearch(query.desc, 6, params={"checks": 42})
    valid = (neighbors >= 0).all(axis=1)
    landmarks = ids[neighbors[valid]]
    distance = distance[valid]
    if not len(landmarks):
        return []
    other = landmarks[:, 1:] != landmarks[:, :1]
    distinct = np.where(other, distance[:, 1:], np.inf).min(axis=1)
    ratio = distance[:, 0] / np.maximum(distinct, 1e-9)
    selected = np.isfinite(distinct) & (ratio < 0.85**2) & (distance[:, 0] < 0.72)
    return [
        (int(q), int(p), float(1 - r))
        for q, p, r in zip(np.flatnonzero(valid)[selected], landmarks[selected, 0], ratio[selected])
    ]


def _edge_candidates(query, model, links):
    result = []
    for ref, edge in links[query].items():
        landmarks = model.by_image.get(ref)
        if not landmarks:
            continue
        q, k = edge.matches.T if query == edge.a else edge.matches.T[::-1]
        result.extend((int(x), int(landmarks[y]), 1.0) for x, y in zip(q, k) if y in landmarks)
    return result


def _reference_candidates(query, model, data, refs, indexes, locks):
    """Match whole reference images before restricting matches to map landmarks."""
    features = data[query]
    output = []
    for ref in refs:
        landmarks = model.by_image.get(ref)
        if not landmarks or len(data[ref].desc) < 8:
            continue
        with locks[ref]:
            index = indexes.get(ref)
            if index is None:
                index = cv.flann_Index(data[ref].desc, {"algorithm": 1, "trees": 4})
                indexes[ref] = index
            nearest, distance = index.knnSearch(features.desc, 2, params={"checks": 36})
        ratio = distance[:, 0] / np.maximum(distance[:, 1], 1e-9)
        selected = np.flatnonzero((ratio < 0.85**2) & (distance[:, 0] < 0.59))
        matched = nearest[selected, 0]
        if len(selected) >= 18:
            try:
                _, inliers = cv.findFundamentalMat(
                    features.points[selected],
                    data[ref].points[matched],
                    cv.USAC_MAGSAC,
                    max(1.7, 0.003 * max(features.width, features.height)),
                    0.995,
                    800,
                )
            except cv.error:
                inliers = None
        else:
            inliers = None
        if inliers is not None:
            geometric = selected[inliers.ravel().astype(bool)]
            if len(geometric) >= 14 and len(geometric) >= 0.26 * len(selected):
                output.extend(
                    (int(q), int(landmarks[k]), 1.35)
                    for q in geometric
                    if (k := nearest[q, 0]) in landmarks
                )
        output.extend(
            (int(q), int(landmarks[k]), float(0.9 - ratio[q]))
            for q in selected
            if (k := nearest[q, 0]) in landmarks
        )
    return output


def _unique(candidates):
    per_key = defaultdict(dict)
    for pixel, point, vote in candidates:
        per_key[pixel][point] = per_key[pixel].get(point, 0.0) + vote
    filtered = []
    for pixel, options in per_key.items():
        choices = sorted(options.items(), key=lambda value: -value[1])
        if len(choices) > 1 and choices[0][1] < 1.18 * choices[1][1]:
            continue
        point, confidence = choices[0]
        filtered.append((pixel, point, confidence))
    used, output = set(), []
    for pixel, point, _ in sorted(filtered, key=lambda row: (-row[2], row[0])):
        if point not in used:
            output.append((pixel, point))
            used.add(point)
    return np.array(output, dtype=int).reshape(-1, 2)


def _coverage(pixels, width, height, bins=5):
    cell = (bins * pixels / [width, height]).astype(int).clip(0, bins - 1)
    return len(np.unique(cell[:, 0] + bins * cell[:, 1]))


def _estimate(query, model, pairs):
    import pycolmap as colmap

    if len(pairs) < 26:
        return None
    q, p = pairs.T
    xy, xyz = query.points[q].astype(np.float64), model.xyz[p]
    if _coverage(xy, query.width, query.height) < 5:
        return None

    # Hold out correspondences before fitting. Repeated-pattern poses must
    # independently explain the withheld landmarks as well.
    held = np.random.default_rng(381).permutation(len(xy))[: max(9, len(xy) // 4)]
    train = np.ones(len(xy), dtype=bool)
    train[held] = False
    threshold = max(3.0, 0.006 * max(query.width, query.height))
    camera = colmap.Camera.create_from_model_name(
        1, "SIMPLE_PINHOLE", float(np.mean(query.k[:2])), query.width, query.height
    )
    camera.params = [float(np.mean(query.k[:2])), query.k[2] + 0.5, query.k[3] + 0.5]
    options = colmap.AbsolutePoseEstimationOptions()
    options.estimate_focal_length = True
    options.ransac.max_error = threshold
    options.ransac.max_num_trials = 1600
    options.ransac.min_num_trials = 55
    options.ransac.min_inlier_ratio = 0.16
    options.ransac.confidence = 0.997
    options.ransac.random_seed = 14
    refinement = colmap.AbsolutePoseRefinementOptions()
    refinement.refine_focal_length = True
    refinement.max_num_iterations = 18
    try:
        result = colmap.estimate_and_refine_absolute_pose(
            xy[train] + 0.5, xyz[train], camera, options, refinement
        )
    except ValueError, RuntimeError:
        return None
    if result is None:
        return None

    pose = np.eye(4)
    pose[:3] = result["cam_from_world"].inverse().matrix()
    focal, cx, cy = camera.params
    if not 0.24 < focal / max(query.width, query.height) < 4.9 or not np.isfinite(pose).all():
        return None
    k = np.array([focal, focal, cx - 0.5, cy - 0.5])
    pixels, z = project(pose, k, xyz)
    error = np.linalg.norm(pixels - xy, axis=1)
    good = (z > 0) & (error <= threshold)
    if good.sum() < 22 or good.mean() < 0.36 or good[held].sum() < max(6, 0.34 * len(held)):
        return None
    if _coverage(xy[good], query.width, query.height) < 5:
        return None
    area = np.prod(np.ptp(xy[good], axis=0) / [query.width, query.height])
    if area < 0.075:
        return None

    # The supporting 3D landmarks must be independently observed by cameras
    # at multiple centers. Planar walls are allowed, repeated lines are not.
    support = Counter(
        i
        for point in p[good]
        for i, key in model.points[point][1].items()
        if key in model.by_image.get(i, {}) and model.by_image[i][key] == point
    )
    refs = [i for i, count in support.most_common(12) if count >= max(5, good.sum() * 0.10)]
    if len(refs) < 2:
        return None
    centers = np.array([model.cameras[i]["c2w"][:3, 3] for i in refs])
    depth = float(np.median(z[good]))
    if np.max(np.linalg.norm(centers - centers[0], axis=1)) < 0.009 * depth:
        return None
    if np.min(np.linalg.norm(centers - pose[:3, 3], axis=1)) > 2.35 * depth:
        return None
    spread = np.linalg.svd(xyz[good] - xyz[good].mean(0), compute_uv=False)
    if spread[1] < max(0.035 * spread[0], 0.012 * depth * np.sqrt(good.sum())):
        return None
    return dict(c2w=pose, k=k), pairs[good], error[good], refs, int(good[held].sum())


def _rank(query, links, visual, owner, fallback, active_groups):
    score = Counter()
    for j, edge in links[query].items():
        if j in owner and owner[j] in active_groups:
            score[owner[j]] += 5 + min(14, edge.score / 12)
    if visual is not None:
        for rank, j in enumerate(visual[query]):
            if j in owner and owner[j] in active_groups:
                score[owner[j]] += 5 / (1 + rank / 7)
            elif 0 <= j < len(visual) and rank < 6:
                for second in visual[j, :6]:
                    if second in owner and owner[second] in active_groups:
                        score[owner[second]] += 0.27 / (1 + rank / 2)
    for rank, j in enumerate(fallback[query]):
        if j in owner and owner[j] in active_groups:
            score[owner[j]] += 1.1 / (1 + rank / 3)
    return [group for group, _ in score.most_common(3)]


def _fallback_candidates(data, owner):
    present = np.array(sorted(owner))
    if not len(present):
        return np.empty((len(data), 0), dtype=int)
    vector = np.ascontiguousarray(np.asarray([f.global_desc for f in data], dtype=np.float32))
    index = cv.flann_Index(np.ascontiguousarray(vector[present]), {"algorithm": 1, "trees": 5})
    neighbors, _ = index.knnSearch(vector, min(16, len(present)), params={"checks": 64})
    return present[neighbors]


def recover(models, data, links, visual=None, progress=None):
    """Return models extended only by independently checked absolute poses."""
    active = {i for cameras, _, _ in models for i in cameras}
    pending = [
        i
        for i, image in enumerate(data)
        if i not in active and len(image.desc) >= 26 and any(j in active for j in links[i])
    ]
    empty = {"resectionRegistered": 0, "resectionRetested": len(pending)}
    if not pending:
        return models, empty
    candidates = {
        index: _landmarks(cameras, points, data)
        for index, (cameras, points, _) in enumerate(models)
        if len(cameras) >= 2 and len(points) >= 22
    }
    candidates = {i: model for i, model in candidates.items() if len(model.landmark_rows) >= 44}
    if not candidates:
        return models, empty
    owner = {i: group for group, model in candidates.items() for i in model.cameras}
    fallback = _fallback_candidates(data, owner)
    ref_indices, locks = {}, {i: Lock() for i in owner}

    def recover_one(i):
        choices = []
        for group in _rank(i, links, visual, owner, fallback, candidates):
            model = candidates[group]
            try:
                matched = sorted(links[i], key=lambda ref: -links[i][ref].score)[:5]
                neighbors = visual[i] if visual is not None else []
                ranked = dict.fromkeys([*matched, *neighbors, *fallback[i]])
                refs = [ref for ref in ranked if ref in model.by_image][:3]
                matches = (
                    _edge_candidates(i, model, links)
                    + _reference_candidates(i, model, data, refs, ref_indices, locks)
                    + _descriptor_candidates(model, data, data[i])
                )
                query = data[i]
                pairs = _unique(matches)
                result = _estimate(query, model, pairs[:72])
                if result is None and len(pairs) > 72:
                    result = _estimate(query, model, pairs)
            except cv.error:
                continue
            if result is not None:
                alternatives = pairs[~np.isin(pairs[:, 0], result[1][:, 0])]
                if len(alternatives) >= max(26, 0.8 * len(result[1])):
                    rival = _estimate(query, model, alternatives)
                    if rival is not None and len(rival[1]) >= 0.78 * len(result[1]):
                        continue
                choices.append((group, result))
        if not choices:
            return None
        choices.sort(key=lambda row: (-len(row[1][1]), np.median(row[1][2])))
        if len(choices) > 1 and len(choices[1][1][1]) >= 0.78 * len(choices[0][1][1]):
            return None
        return i, *choices[0]

    accepted = []
    with ThreadPoolExecutor(max_workers=6) as pool:
        for step, recovered in enumerate(pool.map(recover_one, pending, buffersize=18), 1):
            if recovered is not None:
                accepted.append(recovered)
            if progress and (step % 12 == 0 or step == len(pending)):
                progress(step / len(pending), f"使用多视角三维地标补注册 · {step}/{len(pending)}")

    # Publish only after validation. New observations can enter bundle
    # adjustment, but cannot act as references for each other on this pass.
    extended = list(models)
    by_group = defaultdict(list)
    for i, group, result in accepted:
        by_group[group].append((i, result))
    all_errors = []
    heldout = 0
    for group, additions in by_group.items():
        original_cameras, original_points, local = models[group]
        cameras = dict(original_cameras)
        # A local pose may have been dropped for lack of support. Do not
        # silently reactivate its discarded track entries after resection.
        points = [
            (xyz, {j: k for j, k in track.items() if j in original_cameras})
            for xyz, track in original_points
        ]
        edges = list(local)
        for i, (camera, verified, error, refs, held) in additions:
            cameras[i] = camera
            for q, p in verified:
                points[p][1][i] = int(q)
            all_errors.extend(error)
            heldout += held
            for j in refs:
                matched = [
                    (q, original_points[p][1][j]) for q, p in verified if j in original_points[p][1]
                ]
                if len(matched) < 5:
                    continue
                table = np.asarray(matched, dtype=np.int32)
                a, b = sorted((i, j))
                if a != i:
                    table = table[:, ::-1].copy()
                edge = Edge(a, b, table, None, np.zeros(len(table), bool), float(len(table)))
                edges.append(edge)
        extended[group] = cameras, [(x, t) for x, t in points if len(t) >= 2], edges
    report = {**empty, "resectionRegistered": len(accepted), "resectionHeldOutInliers": heldout}
    if all_errors:
        report["resectionMedianPx"] = round(float(np.median(all_errors)), 3)
        report["resectionP90Px"] = round(float(np.percentile(all_errors, 90)), 3)
    return extended, report
