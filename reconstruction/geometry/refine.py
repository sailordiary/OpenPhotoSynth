"""Apply sparse BAE adjustment and align MoGe depth to reconstructed camera scale."""

from __future__ import annotations

from collections import defaultdict

import cv2 as cv
import numpy as np

from reconstruction.adapters import bae, moge

from .structure import project


def _z_observations(cameras, points, data):
    observations = defaultdict(list)
    for xyz, track in points:
        for i, j in track.items():
            if i in cameras:
                observations[i].append((xyz, data[i].points[j]))
    result = {}
    for i, pairs in observations.items():
        camera = cameras[i]
        xyz, pixels = zip(*pairs)
        uv, z = project(camera["c2w"], camera["k"], np.asarray(xyz))
        xy = np.asarray(pixels)
        good = (
            (z > 0)
            & np.isfinite(z)
            & (
                np.linalg.norm(uv - xy, axis=1)
                < max(3.0, 0.007 * max(data[i].width, data[i].height))
            )
        )
        result[i] = xy[good], z[good]
    return result


def _sample_depth(depth, coords, f):
    h, w = depth.shape
    xy = ((coords + 0.5) * [w / f.width, h / f.height] - 0.5).round().astype(np.int32)
    return depth[xy[:, 1].clip(0, h - 1), xy[:, 0].clip(0, w - 1)]


def _depth_scale(z, camera, reference, image):
    fit = []
    old = camera.get("depth")
    if reference is not None:
        xy, target = reference
        source = _sample_depth(z, xy, image)
        valid = (source > 0) & (target > 0)
        if valid.sum() >= 10:
            fit = (source[valid], target[valid])
    if not len(fit) and old is not None:
        source = cv.resize(z, (old.shape[1], old.shape[0]), interpolation=cv.INTER_NEAREST)
        valid = (source > 0) & (old > 0)
        if valid.sum() >= 128:
            fit = (source[valid][::8], old[valid][::8])
    if not len(fit):
        return None
    source, target = fit
    ratio = target / np.maximum(source, 1e-8)
    scale = np.median(ratio)
    consensus = np.abs(np.log(ratio / scale)) < 0.42
    if consensus.mean() < 0.45:
        return None
    scale = np.median(ratio[consensus])
    if not np.isfinite(scale) or scale <= 0:
        return None
    output = (z * scale).astype(np.float32)
    output[~np.isfinite(output) | (output > 3.0 * np.percentile(target, 98))] = 0
    if old is not None:
        existing = cv.resize(
            old.astype(np.float32), (z.shape[1], z.shape[0]), interpolation=cv.INTER_NEAREST
        )
        agree = (
            (existing > 0)
            & (output > 0)
            & (np.abs(existing - output) <= 0.46 * np.maximum(existing, output))
        )
        output = np.where(
            agree, 0.60 * output + 0.40 * existing, np.where(existing > 0, existing, output)
        )
    return output.astype(np.float32)


def refine_models(models, data, paths, cache, warnings, progress, *, groups=None):
    result, metrics = [], {}
    ba_models, ba_failed = 0, False
    for n, (cameras, points, edges) in enumerate(models):
        if points and not ba_failed:
            try:
                cameras, points, change = bae.solve(
                    cameras,
                    points,
                    data,
                    lambda f: progress(0.42 * (n + f) / len(models), "BAE 优化相机和三维特征点"),
                    groups=groups,
                )
                if change is not None:
                    ba_models += 1
                    for key, value in change.items():
                        metrics.setdefault(key, []).append(value)
            except InterruptedError:
                raise
            except (ImportError, RuntimeError, ValueError, OSError) as exc:
                warnings.append(f"BAE 优化未完成，保留已验证的几何。{str(exc)[:130]}")
                ba_failed = True
        result.append((cameras, points, edges))
    metrics = {
        k: round(float(np.median(v)), 3) if k.endswith("Px") else int(sum(v))
        for k, v in metrics.items()
    }
    metrics["baModels"] = ba_models

    total = sum(len(cameras) for cameras, _, _ in result)
    processed, depths = 0, 0
    if not any(points for _, points, _ in result):
        metrics["mogeDepthViews"] = 0
        return result, metrics
    try:
        predictor = moge.Predictor(cache)
        for cameras, points, _ in result:
            references = _z_observations(cameras, points, data)
            for i, camera in cameras.items():
                if points and (i in references or camera.get("depth") is not None):
                    z = predictor.depth(paths[i], data[i], camera["k"][0])
                    aligned = _depth_scale(z, camera, references.get(i), data[i])
                    if aligned is not None:
                        camera["depth"] = aligned
                        depths += 1
                processed += 1
                progress(
                    0.42 + 0.58 * processed / total, f"MoGe 细化并对齐深度 · {processed}/{total}"
                )
    except InterruptedError:
        raise
    except (ImportError, RuntimeError, ValueError, OSError) as exc:
        warnings.append(f"MoGe 深度细化未完成，已保留可用深度。{str(exc)[:130]}")
    metrics["mogeDepthViews"] = depths
    return result, metrics
