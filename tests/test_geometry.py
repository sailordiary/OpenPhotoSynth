import cv2 as cv
import numpy as np
import pytest
from scipy.spatial.transform import Rotation

from reconstruction.adapters.solv3r import _checkpoint
from reconstruction.geometry.features import Features, _retrieval_pairs, _verify
from reconstruction.geometry.windows import similarity


def test_checkpoint_adapter_has_no_geometry_import_cycle():
    assert _checkpoint().suffix == ".safetensors"


def test_degenerate_fundamental_fit_preserves_homography(monkeypatch):
    rng = np.random.default_rng(12)
    points = rng.uniform((15, 15), (470, 350), size=(64, 2)).astype(np.float32)
    desc = rng.uniform(size=(64, 128)).astype(np.float32)
    colors = np.zeros((64, 3), np.uint8)
    k = np.array([380, 380, 240, 180])
    f = [
        Features(480, 360, points + np.array([offset, 0], np.float32), desc, colors, k, np.zeros(5))
        for offset in (0, 15)
    ]
    matcher = cv.flann_Index(desc, {"algorithm": 1, "trees": 1})

    def degenerate(*args, **kwargs):
        raise cv.error("degenerate USAC sample")

    monkeypatch.setattr(cv, "findFundamentalMat", degenerate)
    edge = _verify(0, 1, f, "walk", matcher)
    assert edge is not None
    assert edge.homography is not None
    assert len(edge.matches) == len(points)

    monkeypatch.setattr(cv, "findHomography", degenerate)
    assert _verify(0, 1, f, "walk", matcher) is None


def test_classic_retrieval_is_bounded_and_reaches_shuffled_views():
    rng = np.random.default_rng(71)
    features = []
    xy, rgb, k = np.zeros((24, 2)), np.zeros((24, 3)), np.ones(4)
    for _ in range(1000):
        desc = rng.uniform(size=(24, 128)).astype(np.float32)
        global_desc = rng.uniform(size=8).astype(np.float32)
        global_desc /= np.linalg.norm(global_desc)
        features.append(Features(480, 360, xy, desc, rgb, k, global_desc))
    features[827] = features[16]
    pairs = _retrieval_pairs(features, "classic")
    assert (16, 827) in pairs
    assert len(pairs) <= 25000
    assert len(pairs) == len(set(pairs))


def test_sim3_transforms_overlapping_cameras():
    rng = np.random.default_rng(22)
    old, new = {}, {}
    scale, offset = 2.3, np.array([3.0, -0.2, 1.4])
    transform = Rotation.from_rotvec([0.12, -0.31, 0.25]).as_matrix()
    for i in range(8):
        target = np.eye(4)
        target[:3, :3] = Rotation.from_rotvec(0.3 * rng.standard_normal(3)).as_matrix()
        target[:3, 3] = rng.standard_normal(3)
        source = target.copy()
        source[:3, :3] = transform.T @ target[:3, :3]
        source[:3, 3] = transform.T @ (target[:3, 3] - offset) / scale
        old[i] = {"c2w": target}
        new[i] = {"c2w": source}
    estimate = similarity(old, new)
    assert estimate is not None
    assert estimate[0] == pytest.approx(scale)
    np.testing.assert_allclose(estimate[1], transform)
    np.testing.assert_allclose(estimate[2], offset)


def test_cross_group_fusion_scales_depth_and_checks_sparse_tracks():
    from reconstruction.geometry import bridges, structure
    from reconstruction.geometry.features import Edge

    rng = np.random.default_rng(18)
    xyz = rng.uniform([-1, -0.7, 3.5], [1, 0.7, 5.0], size=(65, 3))
    scale, shift = 2.3, np.array([1.3, -2.0, 2.3])
    rotation = Rotation.from_rotvec([0.3, -0.17, 0.08]).as_matrix()
    intrinsics = np.array([480, 480, 320, 240])
    left, right, data = {}, {}, []
    for i, center in enumerate(
        ([-0.4, 0.04, 0.1], [0, -0.1, 0.2], [0.5, 0.20, 0.25], [0.9, -0.22, 0.15])
    ):
        pose = np.eye(4)
        pose[:3, 3] = center
        uv, _ = structure.project(pose, intrinsics, xyz)
        data.append(
            Features(
                640, 480, uv, np.empty((0, 128)), np.zeros((len(uv), 3)), intrinsics, np.zeros(1)
            )
        )
        if i >= 2:
            pose[:3, 3] = rotation.T @ (pose[:3, 3] - shift) / scale
            pose[:3, :3] = rotation.T
            right[i] = {"c2w": pose, "k": intrinsics, "depth": np.full((3, 3), 4 / scale)}
        else:
            left[i] = {"c2w": pose, "k": intrinsics, "depth": np.full((3, 3), 4.0)}
    points_left = [(point, {0: i, 1: i}) for i, point in enumerate(xyz)]
    points_right = [
        (point, {2: i, 3: i}) for i, point in enumerate((xyz - shift) @ rotation / scale)
    ]
    match = np.column_stack((np.arange(len(xyz)), np.arange(len(xyz))))
    pairs = [Edge(a, b, match, None, np.zeros(len(match), bool), 60) for a, b in [(0, 2), (1, 3)]]
    origin = {0: 0, 1: 0, 2: 1, 3: 1}
    assert not bridges.validate(left | right, pairs, origin, data)
    registered, count = bridges.fuse(
        [(left, points_left, []), (right, points_right, [])], pairs, origin, data
    )
    assert count == 2
    cameras, points, _ = registered[0]
    assert len(cameras) == 4
    assert any(len({origin[i] for i in track}) == 2 for _, track in points)
    np.testing.assert_allclose(cameras[2]["depth"], 4, rtol=1e-4)


def test_depth_consensus_removes_duplicate_planes_but_respects_occlusion():
    from types import SimpleNamespace

    from reconstruction.geometry.structure import depth_consensus

    data = [SimpleNamespace(width=160, height=120)] * 12
    cameras = {}
    for i in range(12):
        pose = np.eye(4)
        pose[0, 3] = (i + 1) * 0.14
        cameras[i] = dict(
            c2w=pose,
            k=np.array([100, 100, 80, 60]),
            depth=np.full((60, 80), 3.75 if i < 2 else 4.0, np.float32),
        )
    xyz = np.array([[0, 0, 4.0], [0, 0, 3.75], [0, 0, 4.35], [0, 0, 8.0]])
    # The last point is behind all observed surfaces and should not be voted out.
    keep = depth_consensus(xyz, np.zeros_like(xyz), cameras, data)
    assert keep.tolist() == [True, False, False, True]
    for camera in cameras.values():
        camera["c2w"] = np.eye(4)
    # Repeated views with no baseline cannot confirm or contradict a depth.
    assert depth_consensus(xyz, np.zeros_like(xyz), cameras, data).all()
