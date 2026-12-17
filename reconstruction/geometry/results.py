"""Assemble the navigable camera groups, point clouds and reconstruction report."""

import numpy as np

from . import structure


def summarize(models, data, links, paths, original, methods, mode, report, progress):
    warnings = report["warnings"]
    result_cameras = [None] * len(paths)
    clouds, neighbors = {}, {}
    reprojections = []
    sorted_models = sorted(models, key=lambda entry: (-len(entry[0]), min(entry[0])))
    group_id, main, main_edges = 0, {}, {}
    for index, (model, points, local) in enumerate(sorted_models):
        progress(0.967 + 0.032 * index / max(1, len(sorted_models)), "汇总相机、深度和点云")
        model = {i: c for i, c in model.items() if result_cameras[i] is None}
        if len(model) < 2:
            continue
        if not main:
            main = model
            main_edges = {(e.a, e.b): e for e in local}
        points = [(xyz, {i: j for i, j in track.items() if i in model}) for xyz, track in points]
        points = [(xyz, track) for xyz, track in points if len(track) >= 2]
        merged = len({original[i] for i in model}) > 1
        clouds[group_id] = structure.make_cloud(
            model, points, data, paths, mode == "panorama", links=links if merged else None
        )
        for i, c in model.items():
            c["group"] = group_id
            result_cameras[i] = c
            neighbors[i] = sorted(
                (j for j in links[i] if j in model), key=lambda j: -links[i][j].score
            )[:12]
        reprojections.append(structure.errors(model, points, data))
        group_id += 1

    if not main:
        raise ValueError("重建未保留足够的可导航相机")
    registered = sum(c is not None for c in result_cameras)
    if registered < len(result_cameras):
        warnings.append(f"{len(result_cameras) - registered} 张照片未注册，可单独查看原图。")
    if group_id > 1:
        warnings.append(f"重建得到 {group_id} 个独立坐标组，组间没有经过验证的相机位置关系。")
    report.update(
        backend=" + ".join(sorted(methods)), groups=group_id, points=sum(map(len, clouds.values()))
    )
    errors = np.concatenate(reprojections)
    finite = errors[np.isfinite(errors)]
    if len(finite):
        report.update(
            reprojectionMedianPx=round(float(np.median(finite)), 3),
            reprojectionP90Px=round(float(np.percentile(finite, 90)), 3),
            reprojectionObservations=len(finite),
        )
    order = structure.connected_order(
        sorted(main),
        [{j: e for j, e in links[i].items() if j in main} for i in range(len(paths))],
        mode,
    )
    loop = structure.has_loop(order, main, main_edges, data, mode)
    progress(1, "几何重建完成")
    return dict(
        cameras=result_cameras,
        clouds=clouds,
        report=report,
        loop=loop,
        path=order,
        neighbors=neighbors,
    )
