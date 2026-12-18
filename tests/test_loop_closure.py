"""Regression checks for independent submap measurements and scene depth."""

from types import SimpleNamespace

import numpy as np
import pytest
from scipy.spatial.transform import Rotation

from reconstruction.geometry import loop_closure as lc
from reconstruction.geometry import sim3, structure


def test_rectified_chart_projects_to_original_pixels_and_rejects_nonplanar_cloud():
    rng = np.random.default_rng(9)
    cameras = {}
    for i in range(5):
        pose = np.eye(4)
        pose[:3, 3] = [0.2 * i, -0.3, 0.1]
        pose[:3, :3] = Rotation.from_rotvec([0.2, -0.12, 0.01]).as_matrix()
        cameras[i] = dict(c2w=pose, k=np.array([500, 510, 250, 170]))
    xyz = rng.uniform(-2, 2, (360, 3))
    assert lc.chart(cameras, [(p, {}) for p in xyz]) is None
    xyz[:300, 2] = 3 + 0.5 * xyz[:300, 0]
    frame = lc.chart(cameras, [(p, {}) for p in xyz])
    assert frame is not None
    uv = rng.uniform(350, 600, (24, 2))
    pix, depth = structure.project(cameras[2]["c2w"], cameras[2]["k"], frame.world(uv))
    assert np.all(depth > 0)
    q = np.column_stack([uv, np.ones(len(uv))]) @ frame.projection(cameras[2]).T
    np.testing.assert_allclose(pix, q[:, :2] / q[:, 2:])


def test_components_keep_separate_gauges_and_do_not_invent_loops():
    def link(i, j, delta):
        return lc.Link(i, j, (1.0, np.eye(3), np.array([delta, 0.0, 0.0])), [], [])

    links = [link(1, 0, -2), link(1, 2, 1), link(2, 0, -3), link(4, 5, 4)]
    graphs = list(sim3.components(links))
    assert len(graphs) == 2
    assert [len(e) - len(p) + 1 for _, p, e in graphs] == [1, 0]
    for root, poses, edges in graphs:
        np.testing.assert_allclose(poses[root][2], 0)
        for edge in edges:
            np.testing.assert_allclose(
                sim3.compose(poses[edge.i], edge.transform)[2], poses[edge.j][2]
            )


def test_graph_solver_distributes_a_real_closure_error_with_fixed_gauge():
    frames = {i: lc.Chart(np.array([i * 0.1, 0.2, 1.0]), 1.0, np.eye(3)) for i in range(3)}
    links = [
        lc.Link(i, j, (1.0, np.eye(3), np.array([d, 0.0, 0.0])), [], [])
        for i, j, d in [(0, 1, 1.0), (1, 2, 1.0), (0, 2, 2.04)]
    ]
    root, poses, edges = next(sim3.components(links))
    try:
        adjusted, meta = lc._optimize(poses, edges, root, frames)
    except ModuleNotFoundError as exc:
        if exc.name != "aeh_standalone":
            raise
        pytest.skip("optional local aeh_mwe checkout is unavailable")
    assert meta["accepted"]
    assert meta["final_cost"] < meta["initial_cost"]
    np.testing.assert_allclose(adjusted[root][2], 0, atol=1e-10)
    assert 2.0 < adjusted[2][2][0] < 2.04


def test_inconsistent_holdout_rejects_superficially_exact_fit(monkeypatch):
    frame = lc.Chart(np.zeros(3), 1.0, np.eye(3))
    xy = np.array([[300.0, 420.0], [740.0, 315.0], [620.0, 845.0]])
    check = [(0, 1, xy, xy + 60)]
    identity = (1.0, np.eye(3), np.zeros(3))
    link = lc.Link(0, 1, identity, [(0, 1, xy, xy)], check)
    monkeypatch.setattr(lc, "chart", lambda *_: frame)
    monkeypatch.setattr(lc, "_views", lambda *_: {})
    monkeypatch.setattr(lc, "_measure", lambda *_: link)
    models = [({i: {}}, [], []) for i in (0, 1)]
    out, verified = lc.close(models, [], [], {0: 0, 1: 1}, {}, lambda _: None)
    assert out == models
    assert verified == []


def test_dense_support_requires_parallax_and_depth_agreement():
    target = dict(c2w=np.eye(4), k=np.array([180, 180, 160, 120]), depth=np.full((24, 32), 4.0))
    features = [SimpleNamespace(width=320, height=240)]
    xyz = np.array([[0.0, 0.0, 4.0], [0.0, 0.0, 7.0], [9.0, 0.0, 4.0]])

    def support():
        return structure._surface_support(xyz, np.zeros(3), [(0, target)], features)

    assert not support().any()
    target["c2w"][0, 3] = 0.5
    assert support().tolist() == [True, False, False]
