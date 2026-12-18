"""Regression cases for non-planar Classic overlap, loop closure and BA."""

from itertools import combinations
from types import SimpleNamespace

import numpy as np
from scipy.spatial.transform import Rotation

from reconstruction.adapters.bae import _sample
from reconstruction.geometry import bridges, enhancement, structure
from reconstruction.geometry import submap_graph as graph
from reconstruction.geometry.features import Edge


def _edge(i, j, count=70):
    ids = np.arange(count)
    return Edge(i, j, np.column_stack((ids, ids)), None, np.zeros(count, bool), float(count))


def _maps():
    rng = np.random.default_rng(47)
    xyz = rng.uniform([-1, -0.8, 3.5], [1, 0.8, 5.4], (70, 3))
    data, models, original = [], [], {}
    k = np.array([460, 460, 320, 240])
    for g in range(3):
        rotation = Rotation.from_rotvec([0.1 * g, 0.23 * g, -0.04 * g]).as_matrix()
        scale = 1.6**g
        offset = np.array([g, 2 * g, -g])
        cameras = {}
        for i in range(3 * g, 3 * g + 3):
            pose = np.eye(4)
            pose[:3, 3] = [0.13 * i - 0.5, (i % 2) * 0.09, 0]
            uv, _ = structure.project(pose, k, xyz)
            data.append(SimpleNamespace(points=uv, width=640, height=480))
            pose[:3, 3] = rotation.T @ (pose[:3, 3] - offset) / scale
            pose[:3, :3] = rotation.T
            cameras[i] = dict(c2w=pose, k=k, depth=np.full((5, 5), 4 / scale))
            original[i] = g
        local = (xyz - offset) @ rotation / scale
        points = [(x, {i: n for i in cameras}) for n, x in enumerate(local)]
        models.append((cameras, points, []))
    edges = [_edge(i * 3 + n, j * 3 + n) for i, j in combinations(range(3), 2) for n in range(3)]
    return models, data, original, edges


def test_real_3d_loop_joins_landmarks_once_and_preserves_depth():
    models, data, original, edges = _maps()
    report = {}
    result, accepted = graph.fuse(models, edges, original, data, report)
    assert len(result) == 1 and len(accepted) == 9
    assert report["loopClosures"] == 1
    assert report["submapGraphs"][0]["checkPairs"] == 3
    cameras, points, _ = result[0]
    assert len(points) == 70
    assert all(len(track) == 9 for _, track in points)
    assert np.max(structure.errors(cameras, points, data)) < 1e-3
    np.testing.assert_allclose(cameras[8]["depth"], 4.0, rtol=1e-4)
    assert len(enhancement._trusted_edges(result[0], accepted, original, data)) == 9
    assert len(models[0][0]) == 3 and len(models[0][1][0][1]) == 3


def test_two_stars_do_not_make_an_independent_camera_witness():
    edges = [_edge(a, b) for a, b in [(0, 3), (1, 3), (0, 4), (2, 3)]]
    assert graph._split(edges, False) == ([], [])
    fit, check = graph._split(edges + [_edge(2, 5)], False)
    assert len(fit) >= 2 and len(check) == 1
    assert not {check[0].a, check[0].b}.intersection(i for e in fit for i in (e.a, e.b))


def test_wrong_held_out_pair_does_not_join_valid_submaps():
    models, data, original, edges = _maps()
    edges[0].matches[:, 1] = np.roll(edges[0].matches[:, 1], 15)
    out, accepted = graph.fuse(models[:2], edges[:3], original, data, {})
    assert len(out) == 2 and not accepted


def test_graph_distributes_loop_drift_and_keeps_root_fixed():
    models, _, _, _ = _maps()
    identity = (1.0, np.eye(3), np.zeros(3))
    poses = {i: identity for i in range(3)}
    drift = (1.02, np.eye(3), np.array([0.04, 0.0, 0.0]))
    links = [
        graph.Constraint(i, j, t, [], [])
        for i, j, t in [(0, 1, identity), (1, 2, identity), (0, 2, drift)]
    ]
    out, stats = graph._optimize(poses, links, 0, models)
    assert stats["finalCost"] < stats["initialCost"]
    assert out[0] is poses[0]
    assert 1.0 < out[1][0] < out[2][0] < 1.02


def test_retrieval_scores_late_reciprocal_hits_before_truncating():
    groups = [list(range(20)), list(range(20, 40))]
    visual = [[i, i + 20] if i < 20 else [i] for i in range(40)]
    for i in [37, 38, 39]:
        visual[i].append(i - 20)
    [(key, pairs)] = bridges._retrieved(groups, visual)
    assert key == (0, 1) and len(pairs) == 12
    assert set(pairs[:3]) == {(17, 37), (18, 38), (19, 39)}


def test_ba_preserves_sparse_bridges_under_budget():
    local = [(n, {0: n, 1: n}) for n in range(60)]
    shared = [(60, {0: 1, 2: 2}), (61, {1: 3, 2: 4})]
    labels = {0: 0, 1: 0, 2: 1}
    batch = _sample(local + shared, labels, limit=12)
    assert len(batch) == 12 and batch[-2:] == shared
    assert len(_sample(local, None, limit=12)) == 12


def test_repeat_retrieval_requires_mutual_votes_and_caps_work():
    from reconstruction.geometry import repeated_views as repeat

    models = [(dict.fromkeys(range(k, k + 12)), [], []) for k in (0, 12, 24)]
    labels = {i: i // 12 for i in range(36)}
    visual = [list(range(12, 36)) if i < 12 else [] for i in range(36)]
    batches = {(0, 1): [None] * 3, (0, 2): [None] * 3}
    assert repeat._target(models, batches, visual, labels) is None
    for i in range(12, 36):
        visual[i] = list(range(6 if i < 24 else 12))
    votes, key, pairs, sides = repeat._target(models, batches, visual, labels)
    assert votes == 144 and key == (0, 2) and len(pairs) == 56
    assert all(len(set(side)) == 12 for side in sides)


def test_mixed_window_requires_unseen_cameras_on_both_sides():
    from reconstruction.geometry import repeated_views as repeat

    models, data, labels, edges = _maps()
    transform = (1.6, Rotation.from_rotvec([0.1, 0.23, -0.04]).as_matrix(), np.array([1, 2, -1]))

    def check(views, batch):
        return repeat._check((0, 1), transform, views, batch, models, labels, data)

    selected = {0, 1, 3, 4}
    assert check(selected | {2}, edges[:3]) is None
    assert check(selected, [edges[0], edges[0], edges[2]]) is None
    link = check(selected, edges[:3] * 2)
    assert len(link.fit) == 2 and len(link.check) == 1
    assert (link.check[0].a, link.check[0].b) == (2, 5)


def test_similarity_agreement_rejects_aliases_and_scale_drift():
    from reconstruction.geometry import repeated_views as repeat

    models, *_ = _maps()
    identity = (1.0, np.eye(3), np.zeros(3))

    def agrees(scale=1.0, angle=0.0, shift=0.0):
        other = (
            scale,
            Rotation.from_euler("y", angle, degrees=True).as_matrix(),
            np.array([shift, 0.0, 0.0]),
        )
        return repeat._consistent(identity, other, models[0])

    assert agrees(1.01, 1.0, 0.02)
    assert not agrees(scale=1.4)
    assert not agrees(angle=60.0)
    assert not agrees(shift=1.0)


def test_failed_retry_preserves_valid_component():
    models, data, labels, edges = _maps()
    report = {"mixedWindowRetry": {"accepted": False}}
    broken = graph.Constraint(
        1, 2, (1.0, np.eye(3), np.array([10.0, 0.0, 0.0])), edges[6:8], edges[8:]
    )
    out, accepted = graph.fuse(
        models, edges[:3] + edges[6:7], labels, data, report, retry=lambda _: broken
    )
    assert [len(m[0]) for m in out] == [6, 3]
    assert len(accepted) == 3
    assert not report["mixedWindowRetry"]["accepted"]
