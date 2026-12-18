"""LoopMap geometry, local checkpoint, cache, and OOM coverage without CUDA."""

import json
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from PIL import Image

from reconstruction.adapters import loopmap


@pytest.fixture
def backend(tmp_path, monkeypatch):
    torch = pytest.importorskip("torch")
    checkpoint = tmp_path / "model.safetensors"
    checkpoint.write_bytes(b"local checkpoint")
    monkeypatch.setenv("PHOTOSYNTH_LOOPMAP_CHECKPOINT", str(checkpoint))
    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    monkeypatch.setattr(loopmap, "_SCHEDULES", ((96, "auto"), (64, "low_vram"), (32, "low_vram")))
    fake = SimpleNamespace(loads=[], calls=[], cleanups=[], oom_above=96)
    monkeypatch.setattr(torch.cuda, "empty_cache", lambda: fake.cleanups.append(True))

    class LoopMapper:
        @classmethod
        def from_checkpoint(cls, path, *, device):
            fake.loads.append((path, device))
            return cls()

        def loop(self, images, *, max_steps, accelerate, memory_efficient):
            views, _, h, w = images.shape
            fake.calls.append((tuple(images.shape), max_steps, accelerate, memory_efficient))
            if max(h, w) > fake.oom_above:
                raise torch.cuda.OutOfMemoryError("simulated CUDA OOM")
            assert images.dtype == torch.float32 and images.is_contiguous()
            assert images.min().item() >= 0 and images.max().item() <= 1
            poses = torch.eye(4).repeat(views, 1, 1)
            poses[1, :3, 3] = torch.tensor([1.0, -2.0, 3.0])
            intrinsics = torch.tensor([[70, 0, 34.25], [0, 60, 36.75], [0, 0, 1]])
            depths = torch.full((views, h, w), 4.5)
            depths[:, h // 2, w // 2 + 1] = -1
            depths[:, h // 2, w // 2 + 2] = torch.nan
            primary = SimpleNamespace(
                camera_to_world=poses,
                intrinsics=intrinsics.repeat(views, 1, 1),
                depth=depths,
            )
            return SimpleNamespace(primary=primary, executed_steps=3, stop_step=3, stopped=True)

    monkeypatch.setitem(sys.modules, "loopmap", SimpleNamespace(LoopMapper=LoopMapper))
    fake.checkpoint = checkpoint
    return fake


def _inputs(tmp_path, sizes):
    paths, features = [], []
    for index, (width, height) in enumerate(sizes):
        path = tmp_path / f"{index}.png"
        Image.new("RGB", (width, height), (20, 80, 150)).save(path)
        paths.append(path)
        features.append(SimpleNamespace(width=width, height=height))
    return paths, features


def test_mixed_aspect_keeps_pixel_centers_and_crops_depth(tmp_path, backend):
    paths, features = _inputs(tmp_path, [(900, 600), (240, 480)])
    predictor = loopmap.Predictor(tmp_path / "cache")
    progress = []
    wide, tall = predictor.predict(paths, features, progress.append)

    assert backend.loads == [(backend.checkpoint, "cuda")]
    assert backend.calls == [((2, 3, 96, 96), 32, "auto", "auto")]
    np.testing.assert_array_equal(wide["c2w"], np.eye(4))
    np.testing.assert_array_equal(tall["c2w"][:3, 3], [1, -2, 3])
    np.testing.assert_allclose(
        wide["k"], [70 * 9.375, 60 * 9.375, 34.75 * 9.375 - 0.5, 21.25 * 9.375 - 0.5]
    )
    np.testing.assert_allclose(tall["k"], [350, 300, 10.75 * 5 - 0.5, 37.25 * 5 - 0.5])
    assert wide["depth"].shape == (64, 96)
    assert tall["depth"].shape == (96, 48)
    for camera in (wide, tall):
        depth = camera["depth"]
        assert depth.dtype == np.float32
        assert np.count_nonzero(depth == 0) == 2
        assert set(np.unique(depth)) == {0, 4.5}
    assert progress[0] == 0 and progress[-1] == 1 and progress == sorted(progress)
    assert json.loads(json.dumps(predictor.stats)) == predictor.stats
    assert predictor.stats["executedSteps"] == 3
    assert predictor.stats["depthConfidence"] == "unavailable"


def test_oom_falls_back_and_reuses_independent_cache(tmp_path, backend):
    paths, features = _inputs(tmp_path, [(120, 80), (240, 160)])
    cache = tmp_path / "cache"
    backend.oom_above = 64
    predictor = loopmap.Predictor(cache)
    fresh = predictor.predict(paths, features, lambda _: None)

    assert [call[0][-2:] for call in backend.calls] == [(64, 96), (48, 64)]
    assert backend.calls[-1][2:] == ("low_vram", "low_vram")
    assert backend.cleanups == [True]
    assert predictor.stats["oomRetries"] == 1
    assert predictor.stats["longSide"] == 64
    assert predictor.stats["cacheHit"] is False
    (entry,) = cache.glob("loopmap-v1-*.npz")

    restarted = loopmap.Predictor(cache)
    progress = []
    reused = restarted.predict(paths, features, progress.append)
    for left, right in zip(fresh, reused):
        for key in ("k", "c2w", "depth"):
            np.testing.assert_array_equal(left[key], right[key])
    assert progress == [1.0]
    assert restarted.stats["cacheHit"] is True
    assert restarted.stats["executedSteps"] == 3
    assert restarted.stats["oomRetries"] == 0
    assert len(backend.loads) == 1 and len(backend.calls) == 2

    entry.write_bytes(b"PK\x03\x04truncated")
    restarted.predict(paths, features, lambda _: None)
    assert restarted.stats["cacheHit"] is False
    assert len(backend.loads) == 2 and len(backend.calls) == 4

    backend.checkpoint.write_bytes(b"a different checkpoint")
    loopmap.Predictor(cache).predict(paths, features, lambda _: None)
    assert len(list(cache.glob("loopmap-v1-*.npz"))) == 2


def test_checkpoint_override_and_missing_weights(tmp_path, monkeypatch):
    monkeypatch.delenv("PHOTOSYNTH_LOOPMAP_CHECKPOINT", raising=False)
    assert loopmap._checkpoint() == (
        Path(loopmap.__file__).resolve().parents[2] / ".cache/models/loopmap/model.safetensors"
    )
    missing = tmp_path / "missing.safetensors"
    monkeypatch.setenv("PHOTOSYNTH_LOOPMAP_CHECKPOINT", str(missing))
    assert loopmap._checkpoint() == missing
    with pytest.raises(RuntimeError, match="未找到 LoopMap 权重"):
        loopmap.Predictor(tmp_path)


def test_oversized_window_requests_split_before_downsampling(tmp_path, backend):
    paths, features = _inputs(tmp_path, [(120, 80)] * 96)
    backend.oom_above = 64
    predictor = loopmap.Predictor(tmp_path / "cache")
    with pytest.raises(loopmap.WindowTooLarge):
        predictor.predict(paths, features, lambda _: None)
    assert [call[0][-2:] for call in backend.calls] == [(64, 96)]
    assert backend.cleanups == [True]
    assert not list((tmp_path / "cache").glob("*.npz"))
