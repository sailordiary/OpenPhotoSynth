"""Calibrated homography reconstruction for fixed-center and planar captures."""

from __future__ import annotations

import heapq

import numpy as np
from scipy.optimize import least_squares, minimize_scalar
from scipy.sparse import lil_matrix
from scipy.spatial.transform import Rotation

from .features import components


def k_matrix(k):
    fx, fy, cx, cy = k
    return np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1]])


def proper_rotation(matrix):
    u, _, vt = np.linalg.svd(matrix)
    u[:, -1] *= np.linalg.det(u @ vt)
    return u @ vt


def bearings(pixel, k):
    xy = (pixel - k[2:]) / k[:2]
    ray = np.column_stack((xy, np.ones(len(pixel))))
    return ray / np.linalg.norm(ray, axis=1, keepdims=True)


def _homography_rotation(edge, ks):
    matrix = np.linalg.solve(k_matrix(ks[edge.b]), edge.homography @ k_matrix(ks[edge.a]))
    matrix *= np.sign(np.linalg.det(matrix))
    return proper_rotation(matrix)


def _propagate(indices, links, transition, normalize=False):
    """Compose relative observations over a maximum-weight spanning tree."""
    first = indices[0]
    values, queue = {first: np.eye(3)}, []

    def add(a):
        for b, edge in links[a].items():
            if b not in values:
                heapq.heappush(queue, (-edge.score, a, b))

    add(first)
    while queue:
        _, a, b = heapq.heappop(queue)
        if b in values:
            continue
        edge = links[a][b]
        rel = transition(edge)
        if a == edge.b:
            rel = np.linalg.inv(rel)
        value = rel @ values[a]
        if normalize:
            value /= np.linalg.norm(value)
        values[b] = value
        add(b)
    return values


def _rotation_calibration(features, edges):
    # Same camera, and isotropic resize/crop, share the focal length relative to the image diagonal.
    # Use substantial homographies to estimate focal length and regularize near-degenerate yaw.
    prior = float(np.median([f.k[0] / np.hypot(f.width, f.height) for f in features]))
    samples = sorted(edges, key=lambda edge: -edge.score)[:120]

    def calibration(focal):
        return [
            np.array([focal * np.hypot(f.width, f.height)] * 2 + f.k[2:].tolist()) for f in features
        ]

    def error(focal):
        ks = calibration(focal)
        errors = []
        for e in samples:
            normalized = np.linalg.solve(k_matrix(ks[e.b]), e.homography @ k_matrix(ks[e.a]))
            singular = np.linalg.svd(normalized, compute_uv=False)
            errors.append(np.log(singular[0] / max(singular[-1], 1e-8)))
        return np.median(errors) + 0.015 * abs(np.log(focal / prior))

    optimum = minimize_scalar(error, method="bounded", bounds=(0.29, 2.6), options={"xatol": 0.002})
    return calibration(optimum.x)


def panorama(features, edges):
    usable = [edge for edge in edges if edge.homography is not None]
    if not usable:
        return []
    ks = _rotation_calibration(features, usable)
    rotations = {}
    for edge in usable:
        a, b = edge.a, edge.b
        p, q = features[a], features[b]
        xy, uv = edge.matches[edge.planar].T
        r_a, r_b = bearings(p.points[xy], ks[a]), bearings(q.points[uv], ks[b])
        seeds = [_homography_rotation(edge, ks), proper_rotation(r_b.T @ r_a)]
        errors = [np.linalg.norm(r_a @ relative.T - r_b, axis=1) for relative in seeds]
        distance = min(errors, key=np.median)
        inliers = distance < min(0.024, max(0.012, 5.0 / min(ks[a][0], ks[b][0])))
        if inliers.sum() >= 20 and inliers.mean() >= 0.60:
            rotations[a, b] = proper_rotation(r_b[inliers].T @ r_a[inliers])
    accepted = [edge for edge in usable if (edge.a, edge.b) in rotations]
    groups, links = components(len(features), accepted)
    result = []
    for group in groups:
        if len(group) < 2:
            continue
        absolute = _propagate(group, links, lambda e: rotations[e.a, e.b])
        index = {key: i for i, key in enumerate(group)}
        first = np.array([absolute[key] for key in group])
        local = [(e, index[e.a], index[e.b]) for a in group for b, e in links[a].items() if a < b]
        src = np.array([a for _, a, _ in local])
        dst = np.array([b for _, _, b in local])
        relative = np.stack([rotations[e.a, e.b] for e, _, _ in local])
        weights = np.sqrt(np.clip([e.score / 125 for e, _, _ in local], 0.4, 4))
        sparsity = lil_matrix((3 * len(local), 3 * (len(group) - 1)))
        for i, (_, a, b) in enumerate(local):
            for c in (a, b):
                if c:
                    sparsity[3 * i : 3 * i + 3, 3 * c - 3 : 3 * c] = 1

        def orient(vector):
            corrections = np.vstack(([0.0, 0.0, 0.0], vector.reshape(-1, 3)))
            return Rotation.from_rotvec(corrections).as_matrix() @ first

        def residual(vector):
            absolute = orient(vector)
            err = absolute[dst] @ np.swapaxes(relative @ absolute[src], -2, -1)
            return (Rotation.from_matrix(err).as_rotvec() * weights[:, None]).ravel()

        fit = least_squares(
            residual,
            np.zeros(3 * (len(group) - 1)),
            jac_sparsity=sparsity.tocsr(),
            loss="soft_l1",
            f_scale=0.015,
            max_nfev=28,
        )
        cameras = {}
        for key, matrix in zip(group, orient(fit.x)):
            pose = np.eye(4)
            pose[:3, :3] = matrix.T
            cameras[key] = dict(c2w=pose, k=ks[key])
        result.append((cameras, [], [e for e, _, _ in local]))
    return result


def wall(features, edges):
    """Recover camera orientations and positions relative to a fronto-parallel wall anchor."""
    usable = [e for e in edges if e.homography is not None and e.planar.mean() >= 0.53]
    groups, links = components(len(features), usable)
    result = []
    for group in groups:
        if len(group) < 2:
            continue
        maps = _propagate(group, links, lambda e: e.homography, normalize=True)
        ref = features[group[0]]
        cameras = {}
        for i, mapping in maps.items():
            f = features[i]
            extrinsic = np.linalg.solve(k_matrix(f.k), mapping @ k_matrix(ref.k))
            col0, col1, shift = extrinsic.T
            scale = np.copysign((np.linalg.norm(col0) + np.linalg.norm(col1)) * 0.5, shift[2])
            if abs(scale) < 1e-10 or min(np.linalg.norm(col0), np.linalg.norm(col1)) < 0.74 * abs(
                scale
            ):
                continue
            r0, r1 = col0 / scale, col1 / scale
            if abs(np.dot(r0, r1)) > 0.24:
                continue
            rotation = proper_rotation(np.stack((r0, r1, np.cross(r0, r1)), axis=1))
            translation = shift / scale - rotation[:, 2]
            pose = np.eye(4)
            pose[:3, :3] = rotation.T
            pose[:3, 3] = -rotation.T @ translation
            cameras[i] = dict(c2w=pose, k=f.k.copy())
        if (
            len(cameras) < 2
            or max(np.linalg.norm(c["c2w"][:3, 3]) for c in cameras.values()) < 0.015
        ):
            continue
        supported = set()
        local = []
        for a in cameras:
            for b, e in links[a].items():
                if b <= a or b not in cameras:
                    continue
                indices = e.matches[e.planar]
                xa, xb = features[a].points[indices[:, 0]], features[b].points[indices[:, 1]]
                left, right = cameras[a], cameras[b]
                ca, cb = left["c2w"], right["c2w"]
                rays = bearings(xa, left["k"]) @ ca[:3, :3].T
                with np.errstate(divide="ignore", invalid="ignore"):
                    distance = (1 - ca[2, 3]) / rays[:, 2]
                    points = ca[:3, 3] + rays * distance[:, None]
                    xyz = (points - cb[:3, 3]) @ cb[:3, :3]
                    projected = xyz[:, :2] / xyz[:, 2:3] * right["k"][:2] + right["k"][2:]
                limit = max(4, 0.008 * max(features[b].width, features[b].height))
                good = (
                    (np.linalg.norm(projected - xb, axis=1) < limit)
                    & (distance > 0)
                    & (xyz[:, 2] > 0)
                )
                if good.sum() >= 18 and good.mean() >= 0.50:
                    supported.update((a, b))
                    local.append(e)
        cameras = {i: c for i, c in cameras.items() if i in supported}
        if len(cameras) >= 2:
            for i, c in cameras.items():
                f = features[i]
                scale = 192 / max(f.width, f.height)
                y, x = np.mgrid[: max(2, round(scale * f.height)), : max(2, round(scale * f.width))]
                xy = (np.column_stack((x.ravel(), y.ravel())) + 0.5) / scale - 0.5
                rays = np.column_stack(((xy - c["k"][2:]) / c["k"][:2], np.ones(len(xy))))
                denom = rays @ c["c2w"][2, :3]
                z = np.divide(
                    1 - c["c2w"][2, 3], denom, out=np.zeros_like(denom), where=denom > 0.05
                )
                c["depth"] = np.maximum(z, 0).reshape(x.shape).astype(np.float32)
            result.append((cameras, [], local))
    return result
