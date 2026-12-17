"""Regression coverage for cached, independently validated orthographic matches."""

from types import SimpleNamespace

import numpy as np

from reconstruction.geometry import loop_closure as lc


def test_cache_uses_exact_projection_and_file_identity(tmp_path):
    path = tmp_path / "photo.jpg"
    path.write_bytes(b"original input")
    camera = dict(c2w=np.eye(4), k=np.array([500.0, 510.0, 245.0, 170.0]))
    frame = lc.Chart(np.array([0.0, 0.0, 5.0]), 1.0, np.eye(3))
    identity = lc._chart_key(frame, {0: camera}, [path])
    assert identity == lc._chart_key(frame, {0: camera}, [path])
    camera["k"][0] += 0.001
    assert identity != lc._chart_key(frame, {0: camera}, [path])
    camera["k"][0] = 500.0
    path.write_bytes(b"a different image")
    assert identity != lc._chart_key(frame, {0: camera}, [path])


def test_cache_reuses_matches_but_revalidates_held_out_pairs(tmp_path, monkeypatch):
    camera = dict(c2w=np.eye(4), k=np.array([500.0, 510.0, 245.0, 170.0]))
    frames = lc.Chart(np.array([0.0, 0.0, 5.0]), 1.0, np.eye(3))
    paths = [tmp_path / f"{i}.jpg" for i in range(8)]
    for path in paths:
        path.write_bytes(b"input asset")
    models = [({i: camera for i in range(start, start + 4)}, [], []) for start in (0, 4)]
    original = {i: i // 4 for i in range(8)}
    xy = np.random.default_rng(12).uniform(200, 740, (32, 2))
    fit = [(i, i + 4, xy, xy, xy, xy) for i in (0, 2)]
    check = [(1, 5, xy, xy, xy, xy)]
    counts = dict(view=0, holdout=0, original=0)

    def views(*_):
        counts["view"] += 1
        return {}

    def match(i, j, chart, _):
        return lc._fit_link(i, j, chart, fit, check)

    held_out = lc._held_out

    def validate_holdout(link, *args):
        counts["holdout"] += 1
        assert link.check[0][:2] == (1, 5)
        np.testing.assert_array_equal(link.check[0][2], xy)
        return held_out(link, *args)

    def validate_original(*_):
        counts["original"] += 1
        return []

    monkeypatch.setattr(lc, "chart", lambda *_: frames)
    monkeypatch.setattr(lc, "_views", views)
    monkeypatch.setattr(lc, "_measure", match)
    monkeypatch.setattr(lc, "_held_out", validate_holdout)
    monkeypatch.setattr(lc, "_append_pairs", lambda *_: [])
    monkeypatch.setattr(lc.bridges, "validate_spatial", lambda *args: args[1])
    monkeypatch.setattr(lc.bridges, "validate", validate_original)

    cache = tmp_path / "cache"
    for _ in range(2):
        solved, edges = lc.close(models, [], paths, original, {}, lambda _: None, cache=cache)
        assert solved == models
        assert not edges
    assert counts == dict(view=2, holdout=4, original=2)
    entry = next(cache.glob("*.npz"))
    entry.write_bytes(b"PK\x03\x04truncated")
    assert lc._read_matches(entry) is None


def test_append_pairs_reads_each_photo_once_and_preserves_tracking_order(monkeypatch):
    paths = ["p0", "p1", "p2"]
    features = [
        SimpleNamespace(
            width=4,
            height=4,
            points=np.zeros((1, 2), dtype=np.float32),
            rgb=np.zeros((1, 3), dtype=np.uint8),
        )
        for _ in paths
    ]
    calls = []

    def read(path):
        calls.append(path)
        image = np.arange(48, dtype=np.uint8).reshape(4, 4, 3)
        return image + 50 * paths.index(path)

    monkeypatch.setattr(lc.cv, "imread", read)
    u = np.array([[0.0, 3.0], [1.0, 2.0]])
    v = np.array([[2.0, 1.0], [3.0, 0.0]])
    edges = lc._append_pairs([(1, 0, u, v, u, v), (2, 1, u, v, u, v)], features, paths)
    assert calls == ["p1", "p0", "p2"]
    assert [(e.a, e.b, e.matches.tolist()) for e in edges] == [
        (0, 1, [[1, 1], [2, 2]]),
        (1, 2, [[3, 1], [4, 2]]),
    ]
    np.testing.assert_array_equal(features[1].points[1:], np.concatenate([u, v]))
    np.testing.assert_array_equal(features[1].rgb[1], [88, 87, 86])
