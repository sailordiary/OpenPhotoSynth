"""Exercise the failure mode where correct epipolar geometry hides depth separation."""

import numpy as np

from reconstruction.geometry import bridges, structure
from reconstruction.geometry.features import Edge, Features


def test_epipolar_matches_with_inconsistent_depth_cannot_connect_groups():
    rng = np.random.default_rng(71)
    base = rng.uniform([-0.9, -0.55, 3.7], [0.85, 0.55, 5.1], (80, 3))
    displaced = base * rng.uniform(1.55, 1.9, size=(80, 1))
    cameras, groups = {}, {0: 0, 1: 0, 2: 1, 3: 1}
    k = np.array([480, 480, 320, 240], dtype=float)
    indices = np.arange(len(base))
    matches = np.column_stack((indices, indices))
    edges = [
        Edge(a, b, matches, None, np.zeros(len(base), bool), 80.0) for a, b in [(0, 2), (1, 3)]
    ]
    for i, center in enumerate([-0.55, -0.27, 0.41, 0.72]):
        pose = np.eye(4)
        pose[0, 3] = center
        cameras[i] = dict(c2w=pose, k=k)

    def case(right):
        features, points = [], []
        for xyz, group in [(base, (0, 1)), (right, (2, 3))]:
            for view in group:
                uv, _ = structure.project(cameras[view]["c2w"], k, xyz)
                features.append(
                    Features(
                        640, 480, uv, np.empty((0, 128)), np.zeros((len(xyz), 3)), k, np.zeros(1)
                    )
                )
            points += [(xyz[i], {view: i for view in group}) for i in indices]
        return features, points

    true_data, true_points = case(base)
    assert len(bridges.validate(cameras, edges, groups, true_data)) == 2
    assert len(bridges.validate_spatial(cameras, edges, groups, true_data, true_points)) == 2

    false_data, false_points = case(displaced)
    assert len(bridges.validate(cameras, edges, groups, false_data)) == 2
    assert bridges.validate_spatial(cameras, edges, groups, false_data, false_points) == []
