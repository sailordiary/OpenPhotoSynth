"""Sim(3) transformations and spanning trees shared by both submap solvers.

A transform (s, R, t) maps a point x to s R x + t. A link from i to j
stores the transform that brings points in frame j into frame i.
"""

import numpy as np


def estimate(src, dst):
    x0, y0 = src.mean(axis=0), dst.mean(axis=0)
    x, y = src - x0, dst - y0
    u, s, vt = np.linalg.svd(y.T @ x)
    sign = np.sign(np.linalg.det(u @ vt))
    r = (u * [1, 1, sign]) @ vt
    scale = float(s @ [1, 1, sign] / max(1e-12, (x * x).sum()))
    return scale, r, y0 - scale * r @ x0


def inverse(t):
    s, r, d = t
    return 1 / s, r.T, -r.T @ d / s


def compose(a, b):
    s, r, t = a
    u, v, w = b
    return s * u, r @ v, s * r @ w + t


def apply(t, x):
    s, r, d = t
    return s * x @ r.T + d


def components(links):
    """Yield a fixed root, initial poses and all constraints including cycles."""
    pending = sorted(links, key=lambda link: link.weight, reverse=True)
    while pending:
        root = pending[0].i
        poses = {root: (1.0, np.eye(3), np.zeros(3))}
        while True:
            for edge in pending:
                i, j = edge.i, edge.j
                if (i in poses) == (j in poses):
                    continue
                if i in poses:
                    poses[j] = compose(poses[i], edge.transform)
                else:
                    poses[i] = compose(poses[j], inverse(edge.transform))
                break
            else:
                break
        yield root, poses, [e for e in pending if e.i in poses]
        pending = [e for e in pending if e.i not in poses]


def materialize(poses, models):
    """Move cameras, depths and landmarks together, preserving the input models."""
    cameras, points, edges = {}, [], []
    for index, t in poses.items():
        local, landmarks, local_edges = models[index]
        for i, c in local.items():
            pose = c["c2w"].copy()
            pose[:3, :3] = t[1] @ pose[:3, :3]
            pose[:3, 3] = apply(t, pose[:3, 3])
            cameras[i] = dict(c, c2w=pose)
            if c.get("depth") is not None:
                cameras[i]["depth"] = (t[0] * c["depth"]).astype(np.float32)
        points.extend((apply(t, x), track) for x, track in landmarks)
        edges.extend(local_edges)
    return cameras, points, edges
