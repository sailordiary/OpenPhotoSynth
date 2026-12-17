import numpy as np
from scipy.spatial.transform import Rotation

from reconstruction.geometry.features import Edge, Features
from reconstruction.geometry.resection import recover
from reconstruction.geometry.structure import project


def scene(ambiguous=False, misleading=False):
    rng = np.random.default_rng(11)
    points = rng.uniform([-1.3, -0.9, 3.6], [1.3, 0.9, 6.0], size=(108, 3))
    desc = rng.uniform(size=(len(points), 128)).astype(np.float32)
    desc = np.sqrt(desc / desc.sum(axis=1, keepdims=True))
    lens = np.array([510, 510, 320, 240], dtype=float)
    cameras, features = {}, []
    for i, offset in enumerate(([-0.65, 0.15, 0], [0.61, -0.19, 0.15], [0.22, 0.06, -0.25])):
        pose = np.eye(4)
        pose[:3, 3] = offset
        if i == 2:
            pose[:3, :3] = Rotation.from_rotvec([0.03, 0.13, -0.04]).as_matrix()
            original = pose
        else:
            cameras[i] = dict(c2w=pose, k=lens.copy())
        pixels, _ = project(pose, lens, points)
        descriptors = desc[rng.permutation(len(desc))] if i == 2 and misleading else desc
        features.append(
            Features(
                640,
                480,
                pixels,
                descriptors,
                np.zeros((len(points), 3), np.uint8),
                lens.copy(),
                np.ones(12, dtype=np.float32),
            )
        )
    tracks = [(xyz, {0: key, 1: key}) for key, xyz in enumerate(points)]
    models = [(cameras, tracks, [])]
    if ambiguous:
        offset = np.array([6, 2, -3])
        other = {}
        for i, c in cameras.items():
            pose = c["c2w"].copy()
            pose[:3, 3] += offset
            other[i + 3] = dict(c2w=pose, k=lens.copy())
            features.append(features[i])
        tracks = [(xyz + offset, {3: key, 4: key}) for key, xyz in enumerate(points)]
        models.append((other, tracks, []))
    visual = np.tile(np.arange(len(features)), (len(features), 1))
    links = [{} for _ in features]
    for ref in [0, 1, 3, 4] if ambiguous else [0, 1]:
        ids = np.arange(len(points))
        other = rng.permutation(ids) if misleading else ids
        matches = np.column_stack((other, ids) if ref < 2 else (ids, other))
        a, b = sorted((ref, 2))
        edge = Edge(a, b, matches, None, np.zeros(len(points), bool), 90)
        links[2][ref] = links[ref][2] = edge
    return models, features, links, visual, original


def test_pnp_recovers_unregistered_camera_and_holds_out_observations():
    models, features, links, visual, expected = scene()
    result, report = recover(models, features, links, visual)
    assert report["resectionRegistered"] == 1
    assert report["resectionHeldOutInliers"] >= 12
    cameras, points, edges = result[0]
    np.testing.assert_allclose(cameras[2]["c2w"], expected, atol=1e-5)
    assert len(cameras) == 3 and len(edges) == 2
    assert 2 in points[0][1]
    assert 2 not in models[0][1][0][1]


def test_pnp_rejects_false_and_competing_landmark_assignments():
    for options in ({"misleading": True}, {"ambiguous": True}):
        models, features, links, visual, _ = scene(**options)
        result, report = recover(models, features, links, visual)
        assert report["resectionRegistered"] == 0
        assert all(2 not in entry[0] for entry in result)


def test_without_verified_overlap_the_landmark_index_is_not_built(monkeypatch):
    from reconstruction.geometry import resection

    models, features, _, visual, _ = scene()

    def ignored(*args):
        raise AssertionError("an unlinked image does not trigger landmark construction")

    monkeypatch.setattr(resection, "_landmarks", ignored)
    result, report = recover(models, features, [{} for _ in features], visual)
    assert result is models
    assert report["resectionRetested"] == 0


def test_new_pose_does_not_reactivate_discarded_observations():
    models, data, links, visual, _ = scene()
    # This earlier track has no valid descriptor candidate in image 2.
    models[0][1].append((np.array([0.0, 0.0, 4.0]), {0: 1, 2: 0}))
    recovered, report = recover(models, data, links, visual)
    assert report["resectionRegistered"] == 1
    assert all(len(t) >= 2 for _, t in recovered[0][1])
    assert len(recovered[0][1]) == 108
