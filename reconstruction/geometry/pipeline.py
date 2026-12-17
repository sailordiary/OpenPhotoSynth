"""Coordinate the stages that build an OpenPhotoSynth reconstruction."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

from . import features
from .enhancement import close_groups, recover_cameras, refine_geometry, verify_bridges
from .registration import register
from .results import summarize


def solve(
    paths: list[Path],
    mode: str,
    backend: str,
    refine: bool,
    cache: Path,
    progress: Callable[[float, str], None],
) -> dict:
    if len(paths) < 2:
        raise ValueError("请至少添加两张有重叠区域的照片")
    if mode not in {"classic", "panorama", "spin", "walk", "wall"}:
        raise ValueError(f"未知拍摄模式 {mode}")
    if backend not in {"auto", "geometry", "solv3r", "loopmap"}:
        raise ValueError(f"未知重建引擎 {backend}")

    cache.mkdir(parents=True, exist_ok=True)
    data = features.extract(
        paths,
        cache,
        lambda f: progress(0.13 * f, f"提取图像特征 · {round(f * len(paths))}/{len(paths)}"),
    )
    warnings = []
    visual = None
    from reconstruction.adapters import retrieval

    if (
        mode == "classic"
        and backend != "geometry"
        and len(paths) >= 64
        and retrieval.checkpoint().is_file()
    ):
        try:
            visual = retrieval.candidates(
                paths,
                cache,
                retrieval.checkpoint(),
                lambda f: progress(0.13 + 0.04 * f, "DINOv2 检索相似视角"),
            )
        except (ImportError, RuntimeError, OSError, ValueError) as exc:
            if isinstance(exc, InterruptedError):
                raise
            warnings.append(f"DINOv2 不可用，使用局部特征检索。{str(exc)[:120]}")
    stats = {"warnings": warnings}
    edges = features.graph(
        data,
        mode,
        lambda f: progress(0.17 + 0.23 * f, "匹配特征并验证图像重叠"),
        paths,
        cache,
        visual,
        cuda=backend != "geometry",
        stats=stats,
    )
    groups, links = features.components(len(paths), edges)
    original = {i: label for label, group in enumerate(groups) for i in group}
    groups = [group for group in groups if len(group) >= 2]
    if not groups:
        raise ValueError("图像没有可验证的重叠区域，请添加更多相邻视角")

    report = dict(
        backend="",
        requestedBackend=backend,
        **stats,
        matchedPairs=len(edges),
        bridgePairs=0,
        retrieval="DINOv2 + RootSIFT" if visual is not None else "RootSIFT",
    )
    models, methods = register(
        paths, data, groups, links, edges, mode, backend, cache, report, progress
    )

    bridge_edges = []
    if backend != "geometry" and mode != "panorama" and len(models) > 1:
        models, bridge_edges = close_groups(
            models, data, paths, original, report, mode, cache, visual, progress
        )
    if mode == "classic" and len({i for model, _, _ in models for i in model}) < len(paths):
        models = recover_cameras(models, data, links, visual, report, progress)
    if "墙面单应" in methods:
        warnings.append("墙面模型以首张照片前方的参考平面定标，深度为相对值。")
    if refine and mode != "panorama":
        models = refine_geometry(
            models, data, paths, cache, report, progress, bridge_edges, original
        )
    if bridge_edges:
        verify_bridges(models, bridge_edges, original, data, links, report)

    return summarize(models, data, links, paths, original, methods, mode, report, progress)
