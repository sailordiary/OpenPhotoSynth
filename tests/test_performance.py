"""Performance changes must preserve coordinate, cache, and visibility invariants."""

from types import SimpleNamespace

import numpy as np
import pytest
from PIL import Image

from apps.api.worker import project_cache
from reconstruction.adapters import cuda_match
from reconstruction.export.scene import package_photo
from reconstruction.geometry import features, structure
from reconstruction.geometry.polish import polish


def test_cuda_pair_search_padded_rows_and_mutual_neighbors():
    torch = pytest.importorskip("torch")
    if not torch.cuda.is_available():
        pytest.skip("CUDA is optional")
    rng = np.random.default_rng(5)
    desc = rng.uniform(size=(96, 128)).astype(np.float32)
    desc = np.sqrt(desc / desc.sum(1, keepdims=True))
    # A duplicate query cannot claim the same target twice.
    inputs = [
        SimpleNamespace(desc=d)
        for d in [np.vstack([desc[:45], desc[0]]), desc[:41], desc, desc[::-1].copy(), desc[:3]]
    ]

    def indices(a, b, keep, target, first):
        assert (keep < len(inputs[a].desc)).all()
        assert (target[keep] < len(inputs[b].desc)).all()
        return np.column_stack([keep, target[keep]])

    left, right = cuda_match.match(inputs, [(0, 1), (2, 3), (0, 4)], indices, lambda _: None)
    assert len(left) == 41
    assert len(set(left[:, 1])) == 41
    assert len(right) == 96
    np.testing.assert_array_equal(right[:, 0] + right[:, 1], 95)


def test_failing_gpu_search_uses_cpu_and_separate_cache(tmp_path, monkeypatch):
    paths = [tmp_path / "a.jpg"] * 64
    paths[0].write_bytes(b"asset")
    monkeypatch.setenv("PHOTOSYNTH_CUDA_MATCH", "1")
    monkeypatch.setattr(features, "_retrieval_pairs", lambda *_: [(0, 1)])

    def fail(*args):
        raise RuntimeError("GPU memory exhausted")

    monkeypatch.setattr(cuda_match, "match", fail)
    item = features.Edge(0, 1, np.array([[1, 2]]), None, np.array([False]), 2.0)
    monkeypatch.setattr(features, "_cpu_matches", lambda *_: [item])
    stats = dict(warnings=[])
    assert features.graph(
        [None] * 64, "classic", lambda _: None, paths, tmp_path, cuda=True, stats=stats
    ) == [item]
    assert stats["matcher"] == "CPU FLANN" and len(stats["warnings"]) == 1
    monkeypatch.setattr(cuda_match, "match", lambda *_: [])
    assert features.graph([None] * 64, "classic", lambda _: None, paths, tmp_path, cuda=True) == []


def test_pose_polish_checks_new_view_and_limits_motion():
    rng = np.random.default_rng(13)
    xyz = rng.uniform([-1, -0.5, 3], [1, 0.5, 5], size=(120, 3))
    k = np.array([480, 480, 320, 240])
    uv, _ = structure.project(np.eye(4), k, xyz)
    cam = np.eye(4)
    cam[0, 3] = 0.03
    models = {0: dict(k=k, c2w=cam)}
    points = [(x, {0: i}) for i, x in enumerate(xyz)]
    adjusted = polish(models, points, [SimpleNamespace(points=uv)])
    np.testing.assert_allclose(adjusted[0]["c2w"], np.eye(4), atol=1e-5)
    assert models[0]["c2w"][0, 3] == 0.03
    inconsistent = uv.copy()
    inconsistent[1::5] = structure.project(cam, k, xyz[1::5])[0]
    assert polish(models, points, [SimpleNamespace(points=inconsistent)])[0] is models[0]
    cam[0, 3] = 1.0
    assert polish(models, points, [SimpleNamespace(points=uv)])[0] is models[0]


def test_same_project_reuses_per_asset_features_and_immutable_tiles(tmp_path):
    legacy = tmp_path / "cache" / ("1" * 24)
    legacy.mkdir(parents=True)
    source = legacy / "sift-v4-test.npz"
    source.write_bytes(b"v1")
    cache = project_cache(tmp_path)
    assert (cache / source.name).samefile(source)
    features.atomic_npz(cache / source.name, payload=np.ones(4))
    assert source.read_bytes() == b"v1"
    inputs = tmp_path / "input"
    inputs.mkdir()
    asset = dict(id="photo", width=1701, height=523)
    Image.new("RGB", (1701, 523), "blue").save(inputs / "photo.jpg")
    Image.new("RGB", (240, 72), "blue").save(inputs / "photo-thumb.jpg")
    previous = None
    for generation in ("v1", "v2", "v3"):
        dest = tmp_path / generation
        (dest / "images").mkdir(parents=True)
        packaged = package_photo(asset, None, inputs, dest, previous)
        tile = dest / "tiles/photo/2/0/0.jpg"
        if generation == "v2":
            assert tile.samefile(previous / "tiles/photo/2/0/0.jpg")
            assert (dest / packaged["preview"]).samefile(previous / packaged["preview"])
            (dest / "tiles/photo/2/1/0.jpg").unlink()
        if generation == "v3":
            assert not tile.samefile(previous / "tiles/photo/2/0/0.jpg")
            assert (dest / "tiles/photo/2/1/0.jpg").exists()
        previous = dest


def test_sparse_cloud_preserves_track_order_and_channel_medians():
    rng = np.random.default_rng(13)
    data = [
        SimpleNamespace(rgb=rng.integers(0, 256, size=(20, 3), dtype=np.uint8)) for _ in range(7)
    ]
    points = [(rng.random(3), {j: i for j in range(2 + i % 6)}) for i in range(20)]
    expected = np.array(
        [
            np.r_[x, np.median([data[j].rgb[k] for j, k in t.items()], axis=0) / 255]
            for x, t in points
        ],
        np.float32,
    )
    np.testing.assert_array_equal(structure.sparse_cloud(points, data), expected)
