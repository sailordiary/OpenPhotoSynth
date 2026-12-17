"""Build an immutable scene generation, including resolution pyramids and geometry."""

import json
import math
import os
import shutil
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

TILE = 512


def link(src, dest):
    if not dest.exists():
        try:
            os.link(src, dest)
        except OSError:
            shutil.copyfile(src, dest)


def pyramid(src: Path, directory: Path, width, height, previous=None):
    level = max(0, math.ceil(math.log2(max(width, height) / TILE)))
    if level == 0:
        return {}
    meta = dict(tiles=f"tiles/{directory.name}/{{z}}/{{x}}/{{y}}.jpg", maxLevel=level)
    # Reuse a complete published pyramid only for the same immutable asset.
    # Check the whole layout before linking so a partial cache can never be
    # overwritten through hard links into the previous generation.
    if previous is not None and previous.is_dir():
        tiles = [
            Path(str(z), str(x), f"{y}.jpg")
            for z in range(level + 1)
            for x in range(math.ceil(width / (TILE << (level - z))))
            for y in range(math.ceil(height / (TILE << (level - z))))
        ]
        if all((previous / t).is_file() for t in tiles):
            for t in tiles:
                (directory / t).parent.mkdir(parents=True, exist_ok=True)
                link(previous / t, directory / t)
            return meta
    directory.mkdir(exist_ok=True, parents=True)
    with Image.open(src) as raw:
        im = raw
        for z in range(level, -1, -1):
            divisor = 1 << (level - z)
            size = (math.ceil(width / divisor), math.ceil(height / divisor))
            if z != level:
                im = im.resize(size, Image.Resampling.LANCZOS)
            for x in range(0, im.width, TILE):
                parent = directory / str(z) / str(x // TILE)
                parent.mkdir(parents=True, exist_ok=True)
                for y in range(0, im.height, TILE):
                    tile = im.crop((x, y, min(im.width, x + TILE), min(im.height, y + TILE)))
                    tile.save(parent / f"{y // TILE}.jpg", quality=94, subsampling=0)
    return meta


def package_photo(asset, camera, inputs, dest, previous=None):
    pid = asset["id"]
    src = inputs / f"{pid}.jpg"
    result = dict(
        asset,
        group=-1,
        neighbors=[],
        src=f"images/{pid}.jpg",
        thumb=f"images/{pid}-thumb.jpg",
    )
    # Original files are private to the local library and never linked into a scene.
    result.pop("display", None)
    result.pop("format", None)
    result["bytes"] = src.stat().st_size
    result["exif"] = {k: v for k, v in asset.get("exif", {}).items() if k != "capturedAt"}
    link(src, dest / result["src"])
    link(inputs / f"{pid}-thumb.jpg", dest / result["thumb"])
    if previous is not None:
        old = previous / result["src"]
        if not old.exists() or not old.samefile(src):
            previous = None
    result.update(
        pyramid(
            src,
            dest / "tiles" / pid,
            asset["width"],
            asset["height"],
            previous / "tiles" / pid if previous else None,
        )
    )
    result["preview"] = result["src"]
    if max(asset["width"], asset["height"]) > 1600:
        result["preview"] = f"images/{pid}-preview.jpg"
        if previous and (previous / result["preview"]).is_file():
            link(previous / result["preview"], dest / result["preview"])
        else:
            with Image.open(src) as raw:
                raw.thumbnail((1600, 1600))
                raw.save(dest / result["preview"], quality=90)
    if camera is not None:
        result.update(
            c2w=np.asarray(camera["c2w"]).reshape(16).tolist(),
            k=np.asarray(camera["k"]).reshape(4).tolist(),
            group=int(camera["group"]),
        )
        if camera.get("depth") is not None:
            z = np.squeeze(np.array(camera["depth"], dtype=np.float32))
            z[~np.isfinite(z) | (z <= 0)] = 0
            scale = 192 / max(asset["width"], asset["height"])
            size = tuple(max(2, round(scale * asset[k])) for k in ("width", "height"))
            z = cv2.resize(z, size, interpolation=cv2.INTER_NEAREST)
            if np.count_nonzero(z):
                result.update(
                    depth=f"geometry/{pid}.bin",
                    depthSize=size,
                    planeDepth=float(np.median(z[z > 0])),
                )
                z.astype("<f4").tofile(dest / result["depth"])
    return result


def ground_normal(cloud, photos):
    """Prefer a well supported ground plane for oblique photographs."""
    if len(cloud) < 60 or not photos:
        return None
    xyz = cloud[:: max(1, len(cloud) // 12000), :3].astype(np.float64)
    center = np.median(xyz, axis=0)
    dist = np.linalg.norm(xyz - center, axis=1)
    core = xyz[dist <= np.percentile(dist, 90)]
    eigen, basis = np.linalg.eigh(np.cov(core.T))
    if eigen[1] <= 1e-10 or eigen[0] > 0.065 * eigen[1]:
        return None
    normal = basis[:, 0]
    poses = np.array([p["c2w"] for p in photos]).reshape(-1, 4, 4)
    height = (poses[:, :3, 3] - center) @ normal
    if np.median(height) < 0:
        normal, height = -normal, -height
    # Don't misclassify a vertical wall or a plane cutting through the views.
    if np.median(-poses[:, :3, 1] @ normal) < 0.4 or np.mean(height > 0) < 0.9:
        return None
    return normal.tolist()


def build_scene(project, inputs: Path, dest: Path, result, progress):
    for folder in ("images", "geometry"):
        (dest / folder).mkdir(parents=True, exist_ok=True)
    by_id = {a["id"]: a for a in project["assets"]}
    order = project["order"]
    photos = []
    previous = dest.parent / project["generation"] if project.get("generation") else None
    with ThreadPoolExecutor(max_workers=3) as pool:

        def one(i):
            return package_photo(by_id[order[i]], result["cameras"][i], inputs, dest, previous)

        for i, photo in enumerate(pool.map(one, range(len(order)), buffersize=5)):
            photos.append(photo)
            progress((i + 1) / len(order), f"生成高清图像与网格 · {i + 1}/{len(order)}")
    groups = {}
    for i, p in enumerate(photos):
        if p["group"] >= 0:
            groups.setdefault(p["group"], []).append(i)
    if not groups:
        raise ValueError("图像没有可验证的重叠区域，请添加更多相邻视角")
    main = max(groups.values(), key=len)
    for indices in groups.values():
        for n, i in enumerate(indices):
            related = list(result.get("neighbors", {}).get(i, []))
            if project["mode"] != "classic" or not related:
                related += indices[max(0, n - 1) : n + 2]
            photos[i]["neighbors"] = [
                order[j]
                for j in dict.fromkeys(related)
                if i != j and photos[j]["group"] == photos[i]["group"]
            ][:16]
    clouds = []
    for group, cloud in result.get("clouds", {}).items():
        cloud = np.asarray(cloud, dtype="<f4").reshape(-1, 6)
        cloud = cloud[np.isfinite(cloud).all(axis=1)]
        members = [photos[i] for i in groups.get(group, [])]
        normal = ground_normal(cloud, members)
        if normal:
            for member in members:
                member["up"] = normal
        for offset in range(0, len(cloud), 100000):
            filename = f"geometry/cloud-{group}-{offset}.bin"
            segment = cloud[offset : offset + 100000]
            segment.tofile(dest / filename)
            clouds.append(dict(src=filename, group=int(group), count=len(segment)))
    main_set = set(main)
    route = [order[j] for j in (result.get("path") or main) if j in main_set]
    route = route or [order[j] for j in main]
    report = dict(
        result["report"],
        registered=sum(map(len, groups.values())),
        total=len(order),
        groups=len(groups),
        largestGroup=len(main),
        points=sum(c["count"] for c in clouds),
        depthViews=sum("depth" in p for p in photos),
    )
    if not report["depthViews"] and project["mode"] != "panorama":
        report["warnings"].append("未生成可靠的深度网格，照片过渡将使用简化几何。")
    scene = dict(
        version=1,
        title=project["title"],
        mode=project["mode"],
        photos=photos,
        path=route,
        loop=bool(result.get("loop", False)),
        highlights=project["highlights"],
        clouds=clouds,
        start=project.get("start") or route[0],
        report=report,
        synthiness=round(100 * len(main) / len(order), 1),
    )
    (dest / "scene.json").write_text(json.dumps(scene, ensure_ascii=False, allow_nan=False))
    return scene
