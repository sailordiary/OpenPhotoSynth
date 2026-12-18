"""Reprojection, sparse triangulation, checked loop closure, and cloud generation."""

from __future__ import annotations

from collections import defaultdict
from heapq import heappop, heappush

import cv2 as cv
import numpy as np
from PIL import Image

from .features import tracks
from .guided import bearings


def connected_order(group, links, mode):
    if mode != "classic":
        return sorted(group)
    remaining = set(group)
    first = max(group, key=lambda i: (sum(e.score for e in links[i].values()), -i))
    queue, order = [(-np.inf, first)], []
    while queue:
        _, a = heappop(queue)
        if a not in remaining:
            continue
        remaining.remove(a)
        order.append(a)
        for b, e in links[a].items():
            if b in remaining:
                heappush(queue, (-e.score, b))
    return order + sorted(remaining)


def project(pose, k, points):
    xyz = (points - pose[:3, 3]) @ pose[:3, :3]
    z = xyz[:, 2]
    with np.errstate(divide="ignore", invalid="ignore"):
        projected = xyz[:, :2] / z[:, None] * k[:2] + k[2:]
    return projected, z


def observations(cameras, points, features):
    """Flatten observations once for grouped reprojection and adjustment."""
    keys = sorted(cameras)
    c_index = {i: n for n, i in enumerate(keys)}
    cidx, pidx, xy = [], [], []
    for i, (_, track) in enumerate(points):
        for key, feature in track.items():
            if key in c_index:
                cidx.append(c_index[key])
                pidx.append(i)
                xy.append(features[key].points[feature])
    return (
        keys,
        np.array(cidx, dtype=np.int32),
        np.array(pidx, dtype=np.int32),
        np.asarray(xy, dtype=np.float64).reshape(-1, 2),
    )


def errors(cameras, points, features):
    if not points:
        return np.empty(0)
    keys, cidx, pidx, xy = observations(cameras, points, features)
    poses = np.stack([cameras[i]["c2w"] for i in keys])[cidx]
    intrinsics = np.stack([cameras[i]["k"] for i in keys])[cidx]
    xyz = np.stack([p for p, _ in points])[pidx]
    camera_xyz = np.einsum("ni,nij->nj", xyz - poses[:, :3, 3], poses[:, :3, :3])
    with np.errstate(divide="ignore", invalid="ignore"):
        pixels = camera_xyz[:, :2] / camera_xyz[:, 2, None] * intrinsics[:, :2] + intrinsics[:, 2:]
    result = np.linalg.norm(pixels - xy, axis=1)
    result[(camera_xyz[:, 2] <= 0) | ~np.isfinite(result)] = np.inf
    return result


def triangulate(cameras, features, edges, limit=42000):
    if len(cameras) < 2:
        return []
    by_view = defaultdict(list)
    for e in edges:
        if e.a in cameras and e.b in cameras:
            by_view[e.a].append(e)
            by_view[e.b].append(e)
    chosen = {}
    for incident in by_view.values():
        for e in sorted(incident, key=lambda item: -item.score)[:5]:
            step = max(1, (len(e.matches) + 319) // 320)
            chosen[e.a, e.b] = type(e)(
                e.a, e.b, e.matches[::step], e.homography, e.planar[::step], e.score
            )
    candidates = tracks(chosen.values())
    if len(candidates) > limit:
        candidates.sort(key=len, reverse=True)
        # Keep broad spatial coverage when long tracks dominate one segment.
        longest = candidates[: limit // 2]
        rest = candidates[limit // 2 :]
        select = np.linspace(0, len(rest) - 1, limit - len(longest), dtype=int)
        candidates = longest + [rest[i] for i in select]

    return triangulate_tracks(cameras, features, candidates)


def triangulate_tracks(cameras, features, candidates):
    points = []
    for size in range(2, 13):
        bag = []
        for track in candidates:
            if min(len(track), 12) == size:
                bag.append(track)
        if not bag:
            continue
        keys = [list(track) for track in bag]
        if size == 12:
            keys = [[key[i] for i in np.linspace(0, len(key) - 1, 12, dtype=int)] for key in keys]
        keys = np.asarray(keys, dtype=int)
        for start in range(0, len(bag), 2048):
            inds = keys[start : start + 2048]
            flat = inds.ravel()
            obs = bag[start : start + 2048]
            pixels = np.array(
                [[features[j].points[track[j]] for j in js] for js, track in zip(inds, obs)]
            )
            pose = np.array([cameras[j]["c2w"] for j in flat]).reshape(-1, size, 4, 4)
            k = np.array([cameras[j]["k"] for j in flat]).reshape(-1, size, 4)
            tolerance = np.array(
                [max(3.5, 0.013 * max(features[j].width, features[j].height)) for j in flat]
            ).reshape(-1, size)
            xy = (pixels - k[:, :, 2:]) / k[:, :, :2]
            rays = np.concatenate((xy, np.ones_like(xy[:, :, :1])), axis=-1)
            rays = np.einsum("bni,bnji->bnj", rays, pose[:, :, :3, :3])
            rays /= np.linalg.norm(rays, axis=-1, keepdims=True)
            centers = pose[:, :, :3, 3]
            system = np.eye(3) - rays[..., :, None] * rays[..., None, :]
            # Triangulate from the best angular pair, then refine a consistent multi-view observation.
            cosine = np.einsum("bni,bmi->bnm", rays, rays)
            cosine = np.abs(cosine) + np.eye(size)
            pair = cosine.reshape(-1, size * size).argmin(axis=1)
            left, right = np.divmod(pair, size)
            batch = np.arange(len(obs))
            wide = cosine[batch, left, right] < np.cos(np.radians(0.50))
            target = np.einsum("bnij,bnj->bni", system, centers)
            init_a = system[batch, left] + system[batch, right]
            init_b = target[batch, left] + target[batch, right]
            initial = np.linalg.solve(init_a + 1e-8 * np.eye(3), init_b[..., None])[..., 0]

            def valid(xyz):
                cam = np.einsum("bni,bnij->bnj", xyz[:, None] - centers, pose[:, :, :3, :3])
                with np.errstate(divide="ignore", invalid="ignore"):
                    predicted = cam[..., :2] / cam[..., 2:] * k[..., :2] + k[..., 2:]
                return (np.linalg.norm(predicted - pixels, axis=-1) <= tolerance) & (
                    cam[..., 2] > 0
                )

            inlier = valid(initial)
            summed = (system * inlier[..., None, None]).sum(axis=1)
            target = (target * inlier[..., None]).sum(axis=1)
            refined = np.linalg.solve(summed + np.eye(3) * 1e-8, target[..., None])[..., 0]
            inlier &= valid(refined)
            good = wide & (inlier.sum(axis=1) >= 2) & np.isfinite(refined).all(axis=1)
            for xyz, row, mask, track in zip(
                refined[good], inds[good], inlier[good], (obs[k] for k in np.flatnonzero(good))
            ):
                points.append((xyz, {j: track[j] for j in row[mask]}))
    return points


def sparse_cloud(points, features, limit=140000):
    if not points:
        return np.empty((0, 6), np.float32)
    step = max(1, (len(points) + limit - 1) // limit)
    sample = points[::step]
    result = np.empty((len(sample), 6), np.float32)
    result[:, :3] = np.stack([xyz for xyz, _ in sample])
    # Group equal-length tracks so NumPy computes thousands of channel
    # medians per call. Keep the observation order and the original colors.
    groups = defaultdict(list)
    for pos, (_, track) in enumerate(sample):
        groups[len(track)].append(pos)
    for positions in groups.values():
        rgb = np.array(
            [[features[j].rgb[k] for j, k in sample[pos][1].items()] for pos in positions]
        )
        result[positions, 3:] = np.median(rgb, axis=1) / 255.0
    return result[np.isfinite(result).all(axis=1)]


def _surface_support(xyz, center, neighbors, features):
    """Require depth agreement from another view with actual parallax."""
    support = np.zeros(len(xyz), bool)
    ray = xyz - center
    for j, c in neighbors:
        depth = c.get("depth")
        if depth is None:
            continue
        pose = c["c2w"]
        uv, z = project(pose, c["k"], xyz)
        f = features[j]
        candidate = (~support) & (z > 1e-6) & (uv >= 0).all(1) & (uv < [f.width, f.height]).all(1)
        idx = np.flatnonzero(candidate)
        if not len(idx):
            continue
        r = xyz[idx] - pose[:3, 3]
        cross = np.linalg.norm(np.cross(ray[idx], r), axis=1)
        separated = cross > 0.04 * np.linalg.norm(ray[idx], axis=1) * np.linalg.norm(r, axis=1)
        h, w = depth.shape
        x, y = ((uv[idx] + 0.5) * [w / f.width, h / f.height]).astype(int).T
        reference = depth[y.clip(0, h - 1), x.clip(0, w - 1)]
        support[idx] = separated & (np.abs(z[idx] - reference) < 0.035 * z[idx])
    return support


def depth_consensus(xyz, origins, cameras, features):
    """Reject secondary depth sheets, without counting other foreground objects as votes."""
    xyz = np.ascontiguousarray(xyz, dtype=np.float32)
    source = xyz - np.asarray(origins, dtype=np.float32)
    source /= np.maximum(np.linalg.norm(source, axis=1, keepdims=True), 1e-8)
    agree = np.zeros(len(xyz), np.uint16)
    tested = np.zeros_like(agree)
    views = sorted(i for i, c in cameras.items() if c.get("depth") is not None)
    # Sample across the entire trajectory. Adjacent frames may share the same
    # monocular bias, even after bundle adjustment of the sparse observations.
    for n in np.linspace(0, len(views) - 1, min(128, len(views)), dtype=int):
        i = views[n]
        camera = cameras[i]
        depth = camera["depth"]
        pose = np.asarray(camera["c2w"], np.float32)
        center, rotation = pose[:3, 3], pose[:3, :3]
        local = xyz @ rotation - center @ rotation
        h, w = depth.shape
        k = np.asarray(camera["k"], np.float32)
        factor = np.array([w / features[i].width, h / features[i].height], np.float32)
        z = local[:, 2]
        uv = local[:, :2] / np.maximum(z[:, None], 1e-6)
        uv *= k[:2] * factor
        uv += (k[2:] + 0.5) * factor
        u, v = uv.T
        ids = np.flatnonzero((z > 1e-6) & (u >= 0) & (u < w) & (v >= 0) & (v < h))
        if not len(ids):
            continue
        ray = xyz[ids] - center
        dot = np.einsum("ij,ij->i", ray, source[ids])
        separated = dot**2 < (1 - 0.035**2) * np.einsum("ij,ij->i", ray, ray)
        reference = depth[v[ids].astype(int), u[ids].astype(int)]
        delta = reference / z[ids] - 1
        # A significantly closer observation occludes this point. Conversely
        # a more distant observation means this point occupies free space.
        tested[ids] += separated & np.isfinite(delta) & (delta > -0.18)
        agree[ids] += separated & (np.abs(delta) < 0.028)
    # Keep isolated regions where we have no evidence either way. For well
    # observed surfaces require multiple independent confirmations.
    return (tested < 2) | ((agree >= np.where(tested < 3, 1, 2)) & (agree >= 0.30 * tested))


def make_cloud(cameras, points, features, paths, panorama=False, links=None):
    sparse = sparse_cloud(points, features)
    dense = []
    n_dense = sum(panorama or c.get("depth") is not None for c in cameras.values())
    per_image = max(50, min(1600, 125000 // max(1, n_dense)))
    verify = not panorama and n_dense >= 12
    origins = []
    if verify:
        per_image *= 2
    for i, camera in cameras.items():
        depth = camera.get("depth")
        if depth is None and not panorama:
            continue
        image = features[i]
        size = 192 / max(image.width, image.height)
        w, h = max(2, round(image.width * size)), max(2, round(image.height * size))
        if depth is not None:
            depth = cv.resize(depth.astype(np.float32), (w, h), interpolation=cv.INTER_NEAREST)
        with Image.open(paths[i]) as im:
            im.draft("RGB", (w * 2, h * 2))
            rgb = np.asarray(im.convert("RGB").resize((w, h), Image.Resampling.BILINEAR))

        def directions(indices):
            xy = (np.column_stack((indices % w, indices // w)) + 0.5) * [
                image.width / w,
                image.height / h,
            ] - 0.5
            return bearings(xy, camera["k"])

        if panorama:
            depth = directions(np.arange(w * h))[:, 2].reshape(h, w).astype(np.float32)
        camera["depth"] = depth
        z = depth.ravel()
        valid = np.flatnonzero((z > 1e-6) & np.isfinite(z))
        if not len(valid):
            continue
        # A fixed stride resonates with a rectilinear depth map. A jittered
        # sample per stratum avoids rows of dots when viewed at grazing angles.
        # In a merged scene, avoid exporting isolated depth predictions at
        # the horizon or at occlusion boundaries. Keep the rendering grids intact.
        neighbors = []
        if links is not None and not panorama:
            ranked = sorted(links[i], key=lambda j: -links[i][j].score)
            neighbors = [
                (j, cameras[j])
                for j in ranked
                if j in cameras and cameras[j].get("depth") is not None
            ][:12]
        n = min(len(valid), per_image * (3 if neighbors else 1))
        rng = np.random.default_rng(421 + i)
        ids = valid[((np.arange(n) + rng.random(n)) * (len(valid) / n)).astype(int)]
        rays = directions(ids)
        local = rays * (z[ids] / rays[:, 2])[:, None]
        pose = camera["c2w"]
        xyz = local @ pose[:3, :3].T + pose[:3, 3]
        if neighbors:
            keep = np.flatnonzero(_surface_support(xyz, pose[:3, 3], neighbors, features))
            if len(keep) > per_image:
                keep = keep[np.linspace(0, len(keep) - 1, per_image, dtype=int)]
            xyz, ids = xyz[keep], ids[keep]
        dense.append(np.column_stack((xyz, rgb.reshape(-1, 3)[ids] / 255)).astype(np.float32))
        if verify:
            origins.append(np.broadcast_to(pose[:3, 3], xyz.shape))
    if verify and dense:
        candidates = np.concatenate(dense)
        keep = depth_consensus(candidates[:, :3], np.concatenate(origins), cameras, features)
        indices = np.flatnonzero(keep)
        if len(indices) > 125000:
            indices = indices[np.linspace(0, len(indices) - 1, 125000, dtype=int)]
        dense = [candidates[indices]]
    return np.concatenate([sparse, *dense])


def has_loop(order, cameras, edges, features, mode):
    if mode not in {"panorama", "spin", "walk"} or len(order) < 6:
        return False
    first, last = order[0], order[-1]
    edge = edges.get(tuple(sorted((first, last))))
    if edge is None or len(edge.matches) < 25:
        return False
    a, b = cameras[first], cameras[last]
    pose_a, pose_b = a["c2w"], b["c2w"]
    cos_angle = np.dot(pose_a[:3, 2], pose_b[:3, 2])
    if cos_angle < np.cos(np.radians(65)):
        return False
    if mode == "panorama":
        directions = np.stack([cameras[i]["c2w"][:3, 2] for i in order])
        axis = np.stack([cameras[i]["c2w"][:3, 1] for i in order]).mean(axis=0)
        axis /= max(1e-9, np.linalg.norm(axis))
        normal = np.cross(axis, directions[0])
        tangent = np.cross(normal, axis)
        angle = np.unwrap(np.arctan2(directions @ normal, directions @ tangent))
        return bool(np.ptp(angle) > np.radians(270))
    centers = np.stack([cameras[i]["c2w"][:3, 3] for i in order])
    steps = np.linalg.norm(np.diff(centers, axis=0), axis=1)
    separation = np.linalg.norm(centers[0] - centers[-1])
    extent = np.linalg.norm(np.percentile(centers, 95, axis=0) - np.percentile(centers, 5, axis=0))
    if extent < 1e-6 or separation > max(2.2 * np.median(steps), 0.13 * extent):
        return False
    if mode == "spin":
        centered = centers - centers.mean(axis=0)
        _, singular, axes = np.linalg.svd(centered, full_matrices=False)
        if singular[1] < 0.16 * singular[0]:
            return False
        planar = centered @ axes[:2].T
        circle = np.linalg.lstsq(
            np.column_stack((2 * planar, np.ones(len(planar)))),
            (planar**2).sum(axis=1),
            rcond=None,
        )[0]
        radial = planar - circle[:2]
        radius = np.linalg.norm(radial, axis=1)
        if np.median(radius) <= 0 or np.median(
            np.abs(radius - np.median(radius))
        ) > 0.45 * np.median(radius):
            return False
        angle = np.unwrap(np.arctan2(radial[:, 1], radial[:, 0]))
        if abs(angle[-1] - angle[0]) < np.radians(260):
            return False
    pa, pb = cameras[edge.a], cameras[edge.b]
    xa, xb = edge.matches.T
    ra = bearings(features[edge.a].points[xa], pa["k"]) @ pa["c2w"][:3, :3].T
    rb = bearings(features[edge.b].points[xb], pb["k"]) @ pb["c2w"][:3, :3].T
    normal = np.cross(ra, pb["c2w"][:3, 3] - pa["c2w"][:3, 3])
    norm = np.linalg.norm(normal, axis=1)
    valid = norm > 1e-10
    if valid.sum() < 20:
        return bool(edge.homography is not None and separation < 0.02 * extent)
    error = np.abs((rb[valid] * normal[valid]).sum(axis=1)) / norm[valid]
    return bool((error < 0.012).mean() > 0.60)
