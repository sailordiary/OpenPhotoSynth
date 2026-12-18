"""Sparse CUDA bundle adjustment for the selected feature tracks."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import numpy as np
from scipy.spatial.transform import Rotation

from reconstruction.geometry.structure import errors, observations


def _sample(points, groups, limit=18000):
    """Protect scarce inter-map constraints within the existing CUDA point budget."""
    if len(points) <= limit:
        return points
    local, shared = [], []
    for point in points:
        cross = groups is not None and len({groups[i] for i in point[1]}) > 1
        (shared if cross else local).append(point)

    def take(rows, count):
        return [rows[i] for i in np.linspace(0, len(rows) - 1, count, dtype=int)]

    keep = max(limit - len(local), min(len(shared), limit // 3))
    return take(local, limit - keep) + take(shared, keep)


def solve(cameras, points, features, progress, *, groups=None):
    import torch

    if not torch.cuda.is_available():
        raise RuntimeError("BAE 稀疏优化需要 CUDA")
    extension = os.environ.get("PHOTOSYNTH_BAE_PATH")
    if extension:
        path = Path(extension).expanduser()
        if path.is_dir() and str(path) not in sys.path:
            sys.path.insert(0, str(path))
    import pypose as pp
    from bae.autograd.function import TrackingTensor, map_transform
    from bae.optim import LM
    from bae.utils.pypose_ambient_grad import install_pypose_ambient_grad_monkeypatch
    from bae.utils.pysolvers import PCG

    install_pypose_ambient_grad_monkeypatch()

    balances = {}
    for _, track in points:
        for i in track:
            balances[i] = balances.get(i, 0) + 1
    active = {i: c for i, c in cameras.items() if balances.get(i, 0) >= 6}
    if len(active) < 3 or len(points) < 25:
        return cameras, points, None

    selected = []
    for xyz, track in points:
        observed = {i: j for i, j in track.items() if i in active}
        if len(observed) >= 2:
            selected.append((xyz, observed))
    if not selected:
        return cameras, points, None
    selected = _sample(selected, groups)

    keys, ci, pi, px = observations(active, selected, features)
    present = set(ci.tolist())
    if len(present) != len(keys):
        active = {key: active[key] for n, key in enumerate(keys) if n in present}
        keys, ci, pi, px = observations(active, selected, features)
    if len(active) < 3 or len(selected) < 25:
        return cameras, points, None

    def tensor(value, dtype=torch.float64):
        return torch.as_tensor(value, dtype=dtype, device="cuda").contiguous()

    @map_transform
    def residual(points, poses, k, pixels, weight):
        xyz = pp.SE3(poses).Act(points)
        y = xyz[..., :2] / xyz[..., 2:].clamp_min(1e-6)
        return (y * k[..., :2] + k[..., 2:] - pixels) * weight

    class Adjustment(torch.nn.Module):
        def __init__(self, pose, xyz):
            super().__init__()
            self.pose = torch.nn.Parameter(TrackingTensor(pose[1:].clone()))
            self.pose.trim_SE3_grad = True
            self.xyz = torch.nn.Parameter(TrackingTensor(xyz))
            self.register_buffer("fixed", pose[:1].clone())

        def forward(self, cidx, pidx, k, pixels, weight):
            pose = torch.cat((self.fixed, self.pose), dim=0)
            return residual(self.xyz[pidx], pose[cidx], k, pixels, weight)

    initial = np.stack([active[i]["c2w"] for i in keys])
    initial_w2c = np.linalg.inv(initial)
    params = np.column_stack(
        (initial_w2c[:, :3, 3], Rotation.from_matrix(initial_w2c[:, :3, :3]).as_quat())
    )
    model = Adjustment(tensor(params), tensor(np.stack([xyz for xyz, _ in selected])))
    old_error = errors(active, selected, features)
    weight = np.sqrt(np.minimum(1.0, 3.0 / np.maximum(old_error, 0.01)))[:, None]
    input_data = dict(
        cidx=tensor(ci, torch.int32),
        pidx=tensor(pi, torch.int32),
        k=tensor(np.stack([active[i]["k"] for i in keys])[ci]),
        pixels=tensor(px),
        weight=tensor(weight),
    )
    strategy = pp.optim.strategy.TrustRegion(up=2.0, down=0.5**4)
    optimizer = LM(
        model,
        strategy=strategy,
        solver=PCG(tol=3e-5, maxiter=100),
        reject=5,
        matrix_free_normal=True,
    )
    for step in range(8):
        optimizer.step(input_data)
        progress((step + 1) / 8)

    with torch.no_grad():
        camera_params = torch.cat((model.fixed, model.pose.tensor()), dim=0)
        final = pp.SE3(camera_params).Inv().matrix().cpu().numpy()
        xyz = model.xyz.tensor().cpu().numpy()

    if not np.isfinite(final).all() or not np.isfinite(xyz).all():
        return cameras, points, None
    # The first camera is fixed above. Preserve the original scale about that center.
    reference = initial[0, :3, 3]
    start_baseline = np.linalg.norm(initial[:, :3, 3] - reference, axis=1)
    end_baseline = np.linalg.norm(final[:, :3, 3] - reference, axis=1)
    keep = (start_baseline > start_baseline.max() * 0.10) & (end_baseline > 1e-7)
    if not np.any(keep):
        return cameras, points, None
    scale = np.median(start_baseline[keep] / end_baseline[keep])
    if not 0.5 < scale < 2.0:
        return cameras, points, None
    final[:, :3, 3] = reference + scale * (final[:, :3, 3] - reference)
    xyz = reference + scale * (xyz - reference)
    adjusted = {i: dict(c) for i, c in cameras.items()}
    for i, pose in zip(keys, final):
        adjusted[i]["c2w"] = pose
    updated = [(x, track) for x, (_, track) in zip(xyz, selected)]
    new_error = errors(adjusted, updated, features)
    if np.median(new_error) > 1.05 * np.median(old_error) or np.mean(
        np.minimum(new_error, 15)
    ) > 1.025 * np.mean(np.minimum(old_error, 15)):
        return cameras, points, None
    # Keep the optimized sparse points. Other points use the original poses and
    # should be re-triangulated rather than merged into the adjusted model.
    return (
        adjusted,
        updated,
        dict(
            baPoints=len(updated),
            baCameras=len(keys),
            baMedianBeforePx=float(np.median(old_error)),
            baMedianAfterPx=float(np.median(new_error)),
        ),
    )
