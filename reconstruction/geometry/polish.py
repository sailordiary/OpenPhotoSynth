import cv2 as cv
import numpy as np

from reconstruction.geometry import structure


def polish(cameras, points, data):
    """Bound pose-only LM steps on long submaps, checking disjoint residuals before retriangulating."""
    keys, cidx, pidx, xy = structure.observations(cameras, points, data)
    xyz = np.asarray([x for x, _ in points])
    improved = dict(cameras)
    for idx, i in enumerate(keys):
        rows = np.flatnonzero(cidx == idx)
        if len(rows) < 40:
            continue
        pts = xyz[pidx[rows]]
        uv = xy[rows]
        pose = cameras[i]["c2w"]
        k = cameras[i]["k"]
        proj, z = structure.project(pose, k, pts)
        err = np.linalg.norm(proj - uv, axis=1)
        if np.median(err) < 0.8:
            continue
        hold = np.arange(len(pts)) % 5 == 1
        train = ~hold
        w2c = np.linalg.inv(pose)
        fx, fy, cx, cy = k
        intr = np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1.0]], dtype=np.float64)
        try:
            r, t = cv.solvePnPRefineLM(
                pts[train], uv[train], intr, None, cv.Rodrigues(w2c[:3, :3])[0], w2c[:3, 3:4].copy()
            )
        except cv.error:
            continue
        if not np.isfinite(r).all() or not np.isfinite(t).all():
            continue
        new = np.eye(4)
        new[:3, :3] = cv.Rodrigues(r)[0].T
        new[:3, 3] = -new[:3, :3] @ t.ravel()
        pred, front = structure.project(new, k, pts)
        gap = np.linalg.norm(pred - uv, axis=1)
        if (
            front.min() <= 0
            or np.linalg.norm(new[:3, 3] - pose[:3, 3]) > 0.045 * np.median(z)
            or np.linalg.norm(new[:3, :3] - pose[:3, :3]) > 0.06
        ):
            continue
        if np.mean(gap[hold]) < 0.99 * np.mean(err[hold]) and np.median(gap) < np.median(err):
            improved[i] = dict(cameras[i], c2w=new)
    return improved
