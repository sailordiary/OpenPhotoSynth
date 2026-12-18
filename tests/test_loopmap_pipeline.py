"""LoopMap remains opt-in and must retain the common multi-window camera conventions."""

from types import SimpleNamespace

import numpy as np
import pytest

from reconstruction.adapters import loopmap, solv3r
from reconstruction.geometry import features, solve, windows


def test_loopmap_window_alignment_rescales_camera_centers_and_depth(tmp_path, monkeypatch):
    calls = []

    class Predictor:
        def __init__(self, cache):
            assert cache == tmp_path

        def predict(self, paths, data, progress):
            calls.append(paths)
            self.stats = {"executedSteps": len(calls) + 2, "cacheHit": False}
            cameras = []
            for i in paths:
                pose = np.eye(4)
                pose[0, 3] = (i - paths[0]) / len(calls)
                cameras.append(
                    dict(
                        c2w=pose,
                        k=np.array([200, 200, 120, 90]),
                        depth=np.full((12, 16), 10 / len(calls), np.float32),
                    )
                )
            progress(1)
            return cameras

    monkeypatch.setattr(loopmap, "Predictor", Predictor)
    monkeypatch.setattr(solv3r, "Predictor", lambda *_: pytest.fail("Unexpected Solv3R"))
    data = [SimpleNamespace(width=240, height=180)] * 40
    ids = list(range(40))
    stages = []
    result, counts = windows.solve(
        ids,
        data,
        [ids],
        [{}] * 40,
        "walk",
        tmp_path,
        lambda f, m: stages.append((f, m)),
        backend="loopmap",
    )
    assert calls == [ids[:32], ids[24:]]
    assert counts["loopmapWindows"] == 2 and "solv3rWindows" not in counts
    assert counts["alignedWindows"] == 1
    assert [r["executedSteps"] for r in counts["loopmapStats"]] == [3, 4]
    assert all("LoopMap" in msg for _, msg in stages)
    assert stages[-1][0] == 1
    assert len(result) == 1 and len(result[0]) == 40
    assert result[0][39]["c2w"][0, 3] == pytest.approx(39)
    np.testing.assert_allclose(result[0][39]["depth"], 10)


def test_inference_failure_is_not_reported_as_a_loopmap_success(tmp_path, monkeypatch):
    edge = features.Edge(0, 1, np.empty((0, 2), int), None, np.empty(0, bool), 1)
    monkeypatch.setattr(features, "extract", lambda *_: [None, None])
    monkeypatch.setattr(features, "graph", lambda *a, **kw: [edge])
    engines = []

    def fail(*args, backend):
        engines.append(backend)
        raise RuntimeError("checkpoint failed")

    monkeypatch.setattr(windows, "solve", fail)
    with pytest.raises(RuntimeError, match="LoopMap 推理失败.*checkpoint failed"):
        solve([None, None], "classic", "loopmap", False, tmp_path, lambda *_: None)
    assert engines == ["loopmap"]


def test_auto_does_not_enable_loopmap_implicitly(tmp_path, monkeypatch):
    edge = features.Edge(0, 1, np.empty((0, 2), int), None, np.empty(0, bool), 1)
    monkeypatch.setattr(features, "extract", lambda *_: [None, None])
    monkeypatch.setattr(features, "graph", lambda *a, **kw: [edge])

    def stop(*args, backend):
        assert backend == "solv3r"
        raise InterruptedError

    monkeypatch.setattr(windows, "solve", stop)
    with pytest.raises(InterruptedError):
        solve([None, None], "classic", "auto", False, tmp_path, lambda *_: None)


def _solve_sequence(monkeypatch, tmp_path, mode, groups, *, fail_at=None):
    calls, stages = [], []

    class Predictor:
        def __init__(self, cache):
            self.stats = {}

        def predict(self, paths, data, progress):
            calls.append(paths)
            progress(0.7)
            if len(calls) == fail_at:
                raise loopmap.WindowTooLarge()
            cameras = []
            for i in paths:
                pose = np.eye(4)
                pose[0, 3] = i
                cameras.append(
                    dict(
                        c2w=pose,
                        k=np.array([200, 200, 120, 90]),
                        depth=np.ones((12, 16), np.float32),
                    )
                )
            progress(1)
            return cameras

    monkeypatch.setattr(loopmap, "Predictor", Predictor)
    ids = list(range(sum(map(len, groups))))
    links = [{} for _ in ids]
    for group in groups:
        for i, j in zip(group, group[1:]):
            links[i][j] = links[j][i] = SimpleNamespace(score=i + 1)
    result, stats = windows.solve(
        ids,
        [SimpleNamespace(width=240, height=180)] * len(ids),
        groups,
        links,
        mode,
        tmp_path,
        lambda f, _: stages.append(f),
        backend="loopmap",
    )
    assert stages == sorted(stages) and stages[-1] == 1
    assert list(map(list, result)) == [windows.connected_order(g, links, mode) for g in groups]
    return calls, stats


@pytest.mark.parametrize("mode", ["walk", "classic"])
def test_large_window_is_default_per_connected_group(tmp_path, monkeypatch, mode):
    groups = [list(range(1000)), list(range(1000, 1041))]
    calls, stats = _solve_sequence(monkeypatch, tmp_path, mode, groups)
    assert list(map(len, calls)) == [96] * 11 + [76, 32, 17]
    assert calls[0][-12:] == calls[1][:12]
    assert stats["loopmapWindowLimit"] == 96
    assert stats["alignedWindows"] == 12
    assert stats["loopmapWindowRetries"] == 0


@pytest.mark.parametrize("mode", ["spin", "wall"])
def test_other_capture_modes_keep_short_windows(tmp_path, monkeypatch, mode):
    calls, _ = _solve_sequence(monkeypatch, tmp_path, mode, [list(range(96))])
    assert list(map(len, calls)) == [32, 32, 32, 24]


def test_oom_retries_same_span_without_losing_overlap(tmp_path, monkeypatch):
    ids = list(range(200))
    calls, stats = _solve_sequence(monkeypatch, tmp_path, "walk", [ids], fail_at=2)
    assert calls[:3] == [ids[:96], ids[84:180], ids[88:120]]
    assert stats["loopmapWindowRetries"] == 1
    assert stats["loopmapWindows"] == len(calls) - 1
