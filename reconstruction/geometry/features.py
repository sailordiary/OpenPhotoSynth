"""Feature retrieval, geometric verification, and multi-view feature tracks."""

from __future__ import annotations

import hashlib
import os
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import cv2 as cv
import numpy as np
from PIL import ExifTags, Image


@dataclass
class Features:
    width: int
    height: int
    points: np.ndarray
    desc: np.ndarray
    rgb: np.ndarray
    k: np.ndarray
    global_desc: np.ndarray


@dataclass
class Edge:
    a: int
    b: int
    matches: np.ndarray
    homography: np.ndarray | None
    planar: np.ndarray
    score: float


def atomic_npz(dest, **values):
    """Publish a cache entry only after the archive has been fully written."""
    from tempfile import NamedTemporaryFile

    with NamedTemporaryFile(dir=dest.parent, suffix=".npz", delete=False) as handle:
        temp = Path(handle.name)
    try:
        np.savez_compressed(temp, **values)
        temp.replace(dest)
    finally:
        temp.unlink(missing_ok=True)


def file_key(path):
    # Asset names can be reused between jobs. Include both the identity and filesystem version.
    stat = path.stat()
    return hashlib.sha256(
        f"{path.resolve()}:{stat.st_size}:{stat.st_mtime_ns}".encode()
    ).hexdigest()


def _features(path: Path, cache: Path) -> Features:
    dest = cache / f"sift-v4-{file_key(path)}.npz"
    if dest.exists():
        try:
            with np.load(dest) as data:
                return Features(
                    int(data["width"]),
                    int(data["height"]),
                    *(data[name] for name in ("points", "desc", "rgb", "k", "global_desc")),
                )
        except ValueError, OSError, KeyError, EOFError:
            pass
    with Image.open(path) as img:
        width, height = img.size
        exif = img.getexif()
        focal35 = exif.get(41989) or exif.get_ifd(ExifTags.IFD.Exif).get(41989)
        img.thumbnail((1440, 1440), Image.Resampling.LANCZOS)
        rgb = np.asarray(img.convert("RGB"))
    h, w = rgb.shape[:2]
    gray = cv.cvtColor(rgb, cv.COLOR_RGB2GRAY)
    sift = cv.SIFT_create(3600, contrastThreshold=0.013)
    keys, desc = sift.detectAndCompute(gray, None)
    xy = np.asarray([key.pt for key in keys], np.float32).reshape(-1, 2)
    px = xy.round().astype(int)
    col = rgb[px[:, 1].clip(0, h - 1), px[:, 0].clip(0, w - 1)]
    pts = (xy + 0.5) * np.array([width / w, height / h], np.float32) - 0.5
    desc = (
        np.sqrt(desc / np.maximum(desc.sum(axis=1, keepdims=True), 1e-9))
        if desc is not None
        else np.empty((0, 128), np.float32)
    )
    try:
        f = float(focal35) * np.hypot(width, height) / np.hypot(36, 24)
        if not 0.25 * max(width, height) <= f <= 6 * max(width, height):
            raise ValueError
    except TypeError, ValueError, OverflowError:
        f = 0.92 * max(width, height)
    k = np.array([f, f, (width - 1) / 2, (height - 1) / 2], np.float64)
    hsv = cv.cvtColor(cv.resize(rgb, (96, 96), interpolation=cv.INTER_AREA), cv.COLOR_RGB2HSV)
    hist = np.sqrt(cv.calcHist([hsv], [0, 1], None, [18, 6], [0, 180, 0, 256]).ravel())
    layout = cv.resize(gray, (12, 12), interpolation=cv.INTER_AREA).astype(np.float32)
    layout = layout.ravel() - layout.mean()
    global_desc = np.concatenate(
        (hist / max(np.linalg.norm(hist), 1), layout / max(np.linalg.norm(layout), 1))
    )
    atomic_npz(
        dest,
        width=width,
        height=height,
        points=pts,
        desc=desc,
        rgb=col,
        k=k,
        global_desc=global_desc,
    )
    return Features(width, height, pts, desc, col, k, global_desc)


def extract(paths, cache, progress):
    cv.setNumThreads(1)
    with ThreadPoolExecutor(max_workers=min(6, len(paths))) as pool:
        out = []
        for i, item in enumerate(pool.map(lambda path: _features(path, cache), paths)):
            out.append(item)
            progress((i + 1) / len(paths))
        return out


def _retrieval_pairs(features, mode, visual=None):
    n = len(features)
    if n <= 14:
        return [(i, j) for i in range(n) for j in range(i + 1, n)]

    rng = np.random.default_rng(0)
    examples = np.concatenate(
        [f.desc[rng.choice(len(f.desc), min(len(f.desc), 80), replace=False)] for f in features]
    )
    if len(examples) > 15000:
        examples = examples[rng.choice(len(examples), 15000, replace=False)]
    if len(examples) < 24:
        return [(i, j) for i in range(n) for j in range(i + 1, min(i + 5, n))]
    count = min(256, len(examples) // 8)
    _, _, centers = cv.kmeans(
        examples.astype(np.float32),
        count,
        None,
        (cv.TERM_CRITERIA_EPS + cv.TERM_CRITERIA_MAX_ITER, 17, 1e-3),
        1,
        cv.KMEANS_PP_CENTERS,
    )
    index = cv.flann_Index(centers, dict(algorithm=1, trees=4))
    words = []
    for f in features:
        if len(f.desc):
            sel = f.desc[: min(len(f.desc), 1000)]
            ids = index.knnSearch(sel, 1, params={"checks": 24})[0].ravel()
            words.append(np.bincount(ids, minlength=count))
        else:
            words.append(np.zeros(count))
    words = np.asarray(words)
    idf = np.log((1 + n) / (1 + (words > 0).sum(axis=0))) + 1
    vector = np.sqrt(words) * idf
    vector /= np.maximum(1e-9, np.linalg.norm(vector, axis=1, keepdims=True))
    global_desc = np.asarray([item.global_desc for item in features])
    vectors = np.ascontiguousarray(
        np.column_stack((np.sqrt(0.77) * vector, np.sqrt(0.115) * global_desc)), dtype=np.float32
    )
    reach = min(
        n - 1, 6 if visual is not None else 24 if mode == "classic" else 12 if n < 120 else 9
    )
    pairs = set()
    retrieval = cv.flann_Index(vectors, dict(algorithm=1, trees=8))
    nearest, _ = retrieval.knnSearch(vectors, reach + 1, params={"checks": 65})
    for candidates in (nearest, visual):
        if candidates is None:
            continue
        for a, row in enumerate(candidates):
            for b in row:
                if a != b and b >= 0:
                    pairs.add(tuple(sorted((a, int(b)))))
    jumps = (1, 2, 4) if mode != "classic" else (1,)
    for offset in jumps:
        pairs.update((i, i + offset) for i in range(n - offset))
    if mode in {"panorama", "spin", "walk"}:
        pairs.update((i, j) for i in range(min(4, n)) for j in range(max(i + 1, n - 4), n))
    return sorted(pairs)


def _verify(a, b, features, mode, index):
    p, q = features[a], features[b]
    if min(len(p.points), len(q.points)) < 20:
        return None
    try:
        ids, distance = index.knnSearch(p.desc, 2, params={"checks": 32})
    except cv.error:
        return None
    source = np.flatnonzero(distance[:, 0] < 0.78**2 * distance[:, 1])
    return _verify_matches(a, b, features, mode, source, ids[:, 0], distance[:, 0])


def _verify_matches(a, b, features, mode, source, target, first):
    p, q = features[a], features[b]
    ranked = source[np.argsort(first[source], kind="stable")]
    _, unique = np.unique(target[ranked], return_index=True)
    chosen = ranked[unique]
    pairs = np.column_stack((chosen, target[chosen])).astype(np.int32)
    if len(pairs) < 22:
        return None

    xy, uv = p.points[pairs[:, 0]], q.points[pairs[:, 1]]
    scale = max(p.width, p.height, q.width, q.height) / 1440
    tolerance = max(1.3, 2.0 * scale)
    try:
        hom, mask_h = cv.findHomography(
            xy, uv, cv.USAC_MAGSAC, tolerance, maxIters=3500, confidence=0.999
        )
    except cv.error:
        hom, mask_h = None, None
    planar = (
        mask_h.ravel().astype(bool)
        if hom is not None and mask_h is not None
        else np.zeros(len(pairs), bool)
    )
    if mode == "panorama":
        verified = planar
    else:
        try:
            fund, mask_f = cv.findFundamentalMat(xy, uv, cv.USAC_MAGSAC, tolerance, 0.999, 4500)
        except cv.error:
            fund, mask_f = None, None
        epipolar = (
            mask_f.ravel().astype(bool)
            if fund is not None and mask_f is not None
            else np.zeros(len(pairs), bool)
        )
        verified = (
            epipolar if epipolar.sum() >= 0.85 * planar.sum() and epipolar.sum() >= 25 else planar
        )
    if verified.sum() < 22:
        return None
    # Require spatial support in both images. Narrow repeated-pattern matches are unreliable.
    coverage = []
    for pts, image in ((xy, p), (uv, q)):
        bins = (5 * pts[verified] / [image.width, image.height]).astype(int).clip(0, 4)
        coverage.append(len(np.unique(5 * bins[:, 0] + bins[:, 1])))
    if min(coverage) < 3:
        return None
    score = float(verified.sum() * np.sqrt(min(coverage) / 25))
    return Edge(a, b, pairs[verified], hom if planar.sum() >= 22 else None, planar[verified], score)


def graph(features, mode, progress, paths=None, cache=None, visual=None, *, cuda=False, stats=None):
    if (
        cuda
        and len(features) >= 64
        and mode in {"classic", "walk"}
        and os.getenv("PHOTOSYNTH_CUDA_MATCH", "1") != "0"
    ):
        try:
            return _graph(features, mode, progress, paths, cache, visual, True, stats)
        except InterruptedError:
            raise
        except (ImportError, OSError, RuntimeError, TypeError) as exc:
            if stats is not None:
                stats["warnings"].append(f"CUDA 特征匹配不可用，改用 CPU。{str(exc)[:100]}")
    return _graph(features, mode, progress, paths, cache, visual, False, stats)


def _graph(features, mode, progress, paths, cache, visual, cuda, stats):
    if stats is not None:
        stats["matcher"] = "CUDA 双向 RootSIFT" if cuda else "CPU FLANN"

    dest = None
    if paths is not None and cache is not None:
        revision = "classic-v2" if mode == "classic" else mode
        if cuda:
            revision += "-mutual-82-v1"
        if visual is not None:
            revision += hashlib.sha256(visual.tobytes()).hexdigest()
        key = hashlib.sha256(
            (revision + "".join(file_key(path) for path in paths)).encode()
        ).hexdigest()
        dest = cache / f"pairs-v3-{key}.npz"
        if dest.exists():
            try:
                with np.load(dest) as data:
                    matches = data["matches"]
                    planar = data["planar"]
                    homographies = data["homographies"]
                    scores = data["scores"]
                    out = []
                    for a, b, start, stop, index in data["table"]:
                        h = homographies[index]
                        out.append(
                            Edge(
                                int(a),
                                int(b),
                                matches[start:stop],
                                h if np.isfinite(h).all() else None,
                                planar[start:stop],
                                float(scores[index]),
                            )
                        )
                    progress(1.0)
                    return out
            except ValueError, OSError, KeyError, EOFError:
                pass

    pairs = _retrieval_pairs(features, mode, visual)
    if cuda:
        from reconstruction.adapters.cuda_match import match

        def verify(a, b, source, target, first):
            return _verify_matches(a, b, features, mode, source, target, first)

        out = match(features, pairs, verify, progress)
    else:
        out = _cpu_matches(features, pairs, mode, progress)
    out.sort(key=lambda edge: (edge.a, edge.b))
    if dest is not None and out:
        ends = np.cumsum([0] + [len(edge.matches) for edge in out])
        atomic_npz(
            dest,
            table=np.asarray([(e.a, e.b, ends[i], ends[i + 1], i) for i, e in enumerate(out)]),
            homographies=np.asarray(
                [e.homography if e.homography is not None else np.full((3, 3), np.nan) for e in out]
            ),
            matches=np.concatenate([e.matches for e in out]),
            planar=np.concatenate([e.planar for e in out]),
            scores=np.asarray([e.score for e in out]),
        )
    return out


def _cpu_matches(features, pairs, mode, progress):
    by_target = {}
    for a, b in pairs:
        by_target.setdefault(b, []).append(a)

    def verify_target(task):
        b, queries = task
        if len(features[b].desc) < 20:
            return len(queries), []
        try:
            matcher = cv.flann_Index(features[b].desc, dict(algorithm=1, trees=4))
        except cv.error:
            return len(queries), []
        edges = [_verify(a, b, features, mode, matcher) for a in queries]
        return len(queries), [edge for edge in edges if edge is not None]

    out = []
    done = 0
    with ThreadPoolExecutor(max_workers=min(8, max(1, len(pairs)))) as pool:
        for count, batch in pool.map(verify_target, by_target.items(), buffersize=16):
            out.extend(batch)
            done += count
            progress(done / len(pairs))
    return out


def components(n, edges):
    links = [dict() for _ in range(n)]
    for edge in edges:
        links[edge.a][edge.b] = edge
        links[edge.b][edge.a] = edge
    remaining = set(range(n))
    result = []
    while remaining:
        first = min(remaining)
        remaining.remove(first)
        queue = [first]
        for a in queue:
            for b in links[a]:
                if b in remaining:
                    remaining.remove(b)
                    queue.append(b)
        result.append(sorted(queue))
    return sorted(result, key=lambda group: (-len(group), group[0])), links


def tracks(edges):
    """Union strongest verified edges first; a 3D track can observe a view only once."""
    parent = {}
    groups = {}

    def root(key):
        while parent[key] != key:
            parent[key] = parent[parent[key]]
            key = parent[key]
        return key

    for edge in sorted(edges, key=lambda edge: -edge.score):
        for a, b in edge.matches:
            left, right = (edge.a, int(a)), (edge.b, int(b))
            for key in (left, right):
                if key not in parent:
                    parent[key] = key
                    groups[key] = {key[0]: key[1]}
            l_root, r_root = root(left), root(right)
            if l_root == r_root or groups[l_root].keys() & groups[r_root].keys():
                continue
            if len(groups[l_root]) < len(groups[r_root]):
                l_root, r_root = r_root, l_root
            parent[r_root] = l_root
            groups[l_root].update(groups.pop(r_root))
    return [track for track in groups.values() if len(track) > 1]
