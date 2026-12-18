"""Close geometrically verified loops, recover missing views and refine models."""

import cv2 as cv
import numpy as np

from . import structure


def close_groups(models, data, paths, original, report, mode, cache, visual, progress):
    warnings = report["warnings"]
    bridge_edges = []
    from . import bridges, loop_closure

    progress(0.86, "搜索跨组回环并验证三维配准")
    try:
        models, bridge_edges = loop_closure.close(
            models,
            data,
            paths,
            original,
            report,
            lambda stage: progress(0.86, stage),
            cache=cache,
        )
        if len(models) > 1:
            # Keep independently reconstructed local coordinates until
            # a pair passes both the image and spatial support checks.
            candidates = bridges.connect(
                paths,
                data,
                [sorted(m[0]) for m in models],
                mode,
                cache,
                visual,
                lambda _, stage: progress(0.86, stage),
                report=report,
            )
            if candidates:
                candidates = [e for e in candidates if original[e.a] != original[e.b]]
                if mode == "classic":
                    from . import repeated_views, submap_graph

                    def retry(rejected):
                        if visual is None or report.get("requestedBackend") != "loopmap":
                            return None
                        return repeated_views.retry(
                            models,
                            rejected,
                            visual,
                            original,
                            data,
                            paths,
                            cache,
                            lambda stage: progress(0.86, stage),
                            report,
                        )

                    models, accepted = submap_graph.fuse(
                        models, candidates, original, data, report, retry=retry
                    )
                    bridge_edges.extend(accepted)
                else:
                    models, _ = bridges.fuse(models, candidates, original, data)
                    bridge_edges = [
                        e for _, _, local in models for e in local if original[e.a] != original[e.b]
                    ]
    except InterruptedError:
        raise
    except (
        ImportError,
        RuntimeError,
        OSError,
        ValueError,
        cv.error,
        np.linalg.LinAlgError,
    ) as exc:
        warnings.append(f"跨组匹配未完成。{str(exc)[:120]}")
    report.update(
        bridgePairs=len(bridge_edges), matchedPairs=report["matchedPairs"] + len(bridge_edges)
    )
    return models, bridge_edges


def _trusted_edges(candidate, bridge_edges, original, data):
    from . import bridges

    cameras, points, _ = candidate
    checked = bridges.validate(cameras, bridge_edges, original, data)
    # Validate a bridge against independently triangulated points.
    independent = []
    split = []
    for xyz, track in points:
        labels = {original[i] for i in track}
        if len(labels) == 1:
            independent.append((xyz, track))
        else:
            for label in labels:
                local = {i: k for i, k in track.items() if i in cameras and original[i] == label}
                if len(local) >= 2:
                    split.append(local)
    if split:
        independent.extend(structure.triangulate_tracks(cameras, data, split))
    return bridges.validate_spatial(cameras, checked, original, data, independent)


def recover_cameras(models, data, links, visual, report, progress):
    warnings = report["warnings"]
    from . import resection

    progress(0.865, "检查未注册照片与已有三维地标")
    try:
        extended, metrics = resection.recover(
            models, data, links, visual, lambda f, stage: progress(0.865 + 0.025 * f, stage)
        )
        report.update(metrics)
        for before, after in zip(models, extended):
            # Only expose the observations accepted by absolute pose verification.
            for i in after[0].keys() - before[0].keys():
                for j in list(links[i]):
                    links[j].pop(i, None)
                links[i].clear()
            for edge in after[2][len(before[2]) :]:
                links[edge.a][edge.b] = links[edge.b][edge.a] = edge
        models = extended
    except InterruptedError:
        raise
    except (
        ImportError,
        RuntimeError,
        OSError,
        ValueError,
        cv.error,
        np.linalg.LinAlgError,
    ) as exc:
        warnings.append(f"未完成三维地标补注册。{str(exc)[:100]}")
    return models


def refine_geometry(models, data, paths, cache, report, progress, bridge_edges, original):
    warnings = report["warnings"]
    from .refine import refine_models

    progress(0.89, "准备重投影优化与深度细化")
    inputs = [
        ({i: dict(c) for i, c in cameras.items()}, points, local)
        for cameras, points, local in models
    ]
    adjusted, refined = refine_models(
        inputs,
        data,
        paths,
        cache,
        warnings,
        lambda f, stage: progress(0.89 + 0.075 * f, stage),
        groups=original if bridge_edges else None,
    )

    def supported_groups(candidate):
        # Each accepted group link already needs two distinct cameras on
        # either side. Keep those links after BA even if an outlier pair drops.
        return {
            tuple(sorted((original[e.a], original[e.b])))
            for e in _trusted_edges(candidate, bridge_edges, original, data)
        }

    if not bridge_edges or all(
        supported_groups(before).issubset(supported_groups(after))
        for before, after in zip(models, adjusted)
    ):
        models = adjusted
        report.update(refined)
    else:
        warnings.append("保留宽基线验证通过的相机位姿。")
    return models


def verify_bridges(models, bridge_edges, original, data, links, report):
    if bridge_edges:
        # Never expose a rejected candidate as a navigation destination.
        trusted = [
            e
            for candidate in models
            for e in _trusted_edges(candidate, bridge_edges, original, data)
        ]
        report["reprojectedBridgePairs"] = len(trusted)
        for e in trusted:
            links[e.a][e.b] = links[e.b][e.a] = e

    if report.get("reprojectedBridgePairs"):
        bridge_errors = []
        bridge_count = 0
        for cameras, points, _ in models:
            shared = [
                (xyz, track) for xyz, track in points if len({original[i] for i in track}) > 1
            ]
            if shared:
                bridge_count += len(shared)
                bridge_errors.append(structure.errors(cameras, shared, data))
        report["bridgeTracks"] = bridge_count
        if bridge_errors:
            observed = np.concatenate(bridge_errors)
            observed = observed[np.isfinite(observed)]
            if len(observed):
                report["bridgeReprojectionMedianPx"] = round(float(np.median(observed)), 3)
