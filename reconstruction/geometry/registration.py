"""Register feature groups with guided, learned or incremental geometry."""

import hashlib
from collections import Counter

import numpy as np

from . import features, guided, structure


def _edges_for(indices, links):
    keep = set(indices)
    return [edge for a in keep for b, edge in links[a].items() if a < b and b in keep]


def _geometry(group, edges, data, paths, mode, cache, progress):
    from reconstruction.adapters import colmap

    signature = mode + ":" + ",".join(f"{i}={features.file_key(paths[i])}" for i in group)
    digest = hashlib.sha256(signature.encode())
    for edge in edges:
        digest.update(f"{edge.a}-{edge.b}:{len(edge.matches)}".encode())
        digest.update(edge.matches.tobytes())
        digest.update(edge.planar.tobytes())
    key = digest.hexdigest()
    return [
        (model, points, edges)
        for model, points in colmap.solve(group, edges, data, cache, progress, key)
    ]


def register(paths, data, groups, links, edges, mode, backend, cache, report, progress):
    warnings = report["warnings"]
    models, sources = [], {}

    def add(entries, source):
        models.extend(entries)
        sources.update({id(model): source for model, _, _ in entries})

    if mode == "panorama":
        progress(0.43, "校正固定中心旋转与环路")
        add(guided.panorama(data, edges), "旋转单应")
        if not models:
            raise ValueError("照片间无法拟合固定中心旋转。全景照片应在同一位置转动拍摄")
        warnings.append("全景模式以单一光心和单位球面展示照片，球面半径和深度不代表实际距离。")
    else:
        solve_groups = groups
        pending = solve_groups
        if backend != "geometry":
            from . import windows

            engine = "loopmap" if backend == "loopmap" else "solv3r"
            name = "LoopMap" if engine == "loopmap" else "Solv3R"

            try:
                decoded, counts = windows.solve(
                    paths,
                    data,
                    solve_groups,
                    links,
                    mode,
                    cache,
                    lambda f, stage: progress(0.40 + 0.34 * f, stage),
                    backend=engine,
                )
                report.update(counts)
                if counts["rejectedAlignments"]:
                    warnings.append(
                        f"{counts['rejectedAlignments']} 个窗口的重叠视图未通过 Sim(3) 对齐检查，已分离或交给几何重建。"
                    )
                for index, model in enumerate(decoded):
                    progress(
                        0.74 + 0.05 * index / max(1, len(decoded)), f"三角测量并检查 {name} 重投影"
                    )
                    local = _edges_for(model, links)
                    points = structure.triangulate(model, data, local)
                    if mode == "classic" and len(model) > 32 and points:
                        from .polish import polish

                        for _ in range(4):
                            candidate = polish(model, points, data)
                            if all(candidate[i] is model[i] for i in model):
                                break
                            revised = structure.triangulate(candidate, data, local)
                            if len(revised) < 0.99 * len(points) or np.median(
                                structure.errors(candidate, revised, data)
                            ) >= np.median(structure.errors(model, points, data)):
                                break
                            model, points = candidate, revised
                    support = Counter(i for _, track in points for i in track)
                    observed = {i for i, count in support.items() if count >= 4}
                    if len(points) >= 18 and len(observed) >= max(2, 0.56 * len(model)):
                        # Remove cameras with no triangulated support. The feature graph alone does not validate their pose.
                        model = {i: c for i, c in model.items() if i in observed}
                        add([(model, points, local)], name)
                present = {i for model, _, _ in models for i in model}
                pending = [
                    group
                    for group in solve_groups
                    if len(present.intersection(group)) < 0.78 * len(group)
                ]
                if pending:
                    warnings.append(
                        f"部分 {name} 视图未通过三角测量和重投影检查，已尝试 PyCOLMAP 回退。"
                    )
            except InterruptedError:
                raise
            except (ImportError, RuntimeError, ValueError, OSError) as exc:
                if backend == "loopmap":
                    # A missing/broken opt-in engine must not look like a successful comparison.
                    raise RuntimeError(f"LoopMap 推理失败。{str(exc)[:250]}") from exc
                if backend == "solv3r" and not models:
                    warnings.append(f"Solv3R 局部求解失败，已尝试 PyCOLMAP 回退。{str(exc)[:170]}")
                else:
                    warnings.append(f"已改用 PyCOLMAP。Solv3R 不可用或求解失败。{str(exc)[:170]}")
        for idx, group in enumerate(pending):
            local = _edges_for(group, links)
            begin, span = (0.40, 0.37) if backend == "geometry" else (0.79, 0.07)
            if mode == "wall" and np.median([e.planar.mean() for e in local]) >= 0.82:
                planar = guided.wall(data, local)
                if sum(len(model) for model, _, _ in planar) >= 0.8 * len(group):
                    models = [entry for entry in models if not set(entry[0]).intersection(group)]
                    add(planar, "墙面单应")
                    continue
            try:
                candidates = _geometry(
                    group,
                    local,
                    data,
                    paths,
                    mode,
                    cache,
                    lambda f: progress(
                        begin + span * (idx + f) / len(pending), "PyCOLMAP 增量注册与几何优化"
                    ),
                )
            except InterruptedError:
                raise
            except (ImportError, RuntimeError, ValueError, OSError) as exc:
                warnings.append(f"一组照片未完成 PyCOLMAP 注册。{str(exc)[:130]}")
                candidates = []
            current = [model for model, _, _ in models if set(model).intersection(group)]
            previous_count = len({key for model in current for key in model})
            geometry_count = len({key for model, _, _ in candidates for key in model})
            if candidates and geometry_count >= previous_count:
                models = [entry for entry in models if not set(entry[0]).intersection(group)]
                add(candidates, "PyCOLMAP")
            elif mode == "wall" and not current:
                add(guided.wall(data, local), "墙面单应")
        if not models:
            raise ValueError(
                "匹配到相似区域，但三角测量未能验证相机位置。请增加清晰、具有视差的相邻照片"
            )
    return models, {sources[id(model)] for model, _, _ in models}
