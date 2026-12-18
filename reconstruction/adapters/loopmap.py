"""Local LoopMap inference for overlapping OpenPhotoSynth windows."""

from __future__ import annotations

import gc
import hashlib
import os
from pathlib import Path
from zipfile import BadZipFile

import numpy as np
from PIL import Image

from reconstruction.geometry.features import atomic_npz, file_key

_PATCH = 16
_MAX_STEPS = 32
_SCHEDULES = ((512, "auto"), (384, "low_vram"), (256, "low_vram"))
_CACHE_VERSION = "v1"


STANDARD_VIEWS = 32
LARGE_VIEWS = 96


class WindowTooLarge(RuntimeError):
    """Retry a large group with fewer views before reducing image resolution."""


def _checkpoint():
    override = os.environ.get("PHOTOSYNTH_LOOPMAP_CHECKPOINT")
    if override:
        return Path(override).expanduser()
    return (
        Path(__file__).resolve().parents[2] / ".cache" / "models" / "loopmap" / "model.safetensors"
    )


def _layout(dimensions, long_side):
    """Choose one patch-aligned tensor grid and a content rectangle per view."""
    ratios = [width / height for width, height in dimensions]
    if max(ratios) / min(ratios) <= 1.01:
        width, height = dimensions[0]
        scale = long_side / max(width, height)
        h, w = (max(_PATCH, int(side * scale / _PATCH + 0.5) * _PATCH) for side in (height, width))
        return (h, w), [(0, 0, h, w)] * len(dimensions)

    sizes = []
    for width, height in dimensions:
        scale = long_side / max(width, height)
        sizes.append((max(1, round(height * scale)), max(1, round(width * scale))))
    h, w = ((max(sides) + _PATCH - 1) // _PATCH * _PATCH for sides in zip(*sizes))
    return (h, w), [((h - ih) // 2, (w - iw) // 2, ih, iw) for ih, iw in sizes]


def _prepare(paths, dimensions, size, rectangles):
    import torch

    h, w = size
    frames = np.empty((len(paths), h, w, 3), dtype=np.uint8)
    for index, (path, original, rectangle) in enumerate(zip(paths, dimensions, rectangles)):
        top, left, height, width = rectangle
        with Image.open(path) as image:
            # OpenPhotoSynth features and input files share the stored pixel grid.
            if image.size != original:
                raise ValueError(f"LoopMap 图像尺寸与特征不一致（{path}）")
            rgb = np.asarray(image.convert("RGB").resize((width, height), Image.Resampling.BICUBIC))
        frames[index] = np.pad(
            rgb, ((top, h - height - top), (left, w - width - left), (0, 0)), mode="edge"
        )
    return torch.from_numpy(frames).permute(0, 3, 1, 2).contiguous().float().div_(255)


def _cameras(values, rectangles):
    poses, ks = values["poses"], values["ks"]
    count = len(rectangles)
    if poses.shape != (count, 4, 4) or ks.shape != (count, 4):
        raise ValueError("LoopMap 相机结果尺寸不正确")
    cameras = []
    for i, (_, _, height, width) in enumerate(rectangles):
        depth = values[f"depth_{i}"]
        if depth.shape != (height, width):
            raise ValueError("LoopMap 深度结果尺寸不正确")
        cameras.append(dict(c2w=poses[i], k=ks[i], depth=depth))
    return cameras


class Predictor:
    def __init__(self, cache):
        self.cache = Path(cache)
        self.checkpoint = _checkpoint()
        if not self.checkpoint.is_file():
            raise RuntimeError(f"未找到 LoopMap 权重（{self.checkpoint}）")
        import torch

        if not torch.cuda.is_available():
            raise RuntimeError("LoopMap 需要支持 CUDA 的 GPU")
        self.model = None
        self.stats = {}

    def predict(self, paths, features, progress):
        import torch

        self.stats = {}
        paths = tuple(map(Path, paths))
        dimensions = tuple((int(img.width), int(img.height)) for img in features)
        if not paths or len(paths) != len(dimensions) or min(map(min, dimensions)) <= 0:
            raise ValueError("LoopMap 需要非空图像及对应的有效特征尺寸")
        identity = (file_key(self.checkpoint), tuple(map(file_key, paths)), dimensions, _MAX_STEPS)
        plans = []
        for side, schedule in _SCHEDULES:
            key = hashlib.sha256(repr((identity, side, schedule)).encode()).hexdigest()
            dest = self.cache / f"loopmap-{_CACHE_VERSION}-{key}.npz"
            size, rectangles = _layout(dimensions, side)
            plans.append((side, schedule, dest, size, rectangles))
            if dest.is_file():
                try:
                    with np.load(dest, allow_pickle=False) as data:
                        cameras = _cameras(data, rectangles)
                        loop = data["loop"]
                        if loop.shape != (3,) or not 1 <= loop[1] <= loop[0] <= _MAX_STEPS:
                            raise ValueError("LoopMap 迭代缓存不正确")
                except ValueError, TypeError, OSError, KeyError, EOFError, BadZipFile:
                    continue
                self._set_stats(loop, side, schedule, cache_hit=True, oom_retries=0)
                progress(1.0)
                return cameras

        last_progress = 0.0

        def report(fraction):
            nonlocal last_progress
            last_progress = max(last_progress, fraction)
            progress(last_progress)

        report(0.0)
        for retries, (side, schedule, dest, size, rectangles) in enumerate(plans):
            try:
                values = self._infer(paths, dimensions, size, rectangles, schedule, report)
            except torch.cuda.OutOfMemoryError:
                pass
            else:
                cameras = _cameras(values, rectangles)
                self.cache.mkdir(parents=True, exist_ok=True)
                atomic_npz(dest, **values)
                self._set_stats(
                    values["loop"], side, schedule, cache_hit=False, oom_retries=retries
                )
                report(1.0)
                return cameras
            gc.collect()
            torch.cuda.empty_cache()
            if len(paths) > STANDARD_VIEWS:
                raise WindowTooLarge("LoopMap 大窗口超出 GPU 显存")
        raise RuntimeError("LoopMap 在三个输入分辨率下均超出 GPU 显存")

    def _infer(self, paths, dimensions, size, rectangles, schedule, progress):
        from loopmap import LoopMapper

        if self.model is None:
            self.model = LoopMapper.from_checkpoint(self.checkpoint, device="cuda")
        progress(0.04)
        images = _prepare(paths, dimensions, size, rectangles)
        progress(0.08)

        result = self.model.loop(
            images, max_steps=_MAX_STEPS, accelerate=schedule, memory_efficient=schedule
        )
        progress(0.9)

        primary = result.primary
        poses = primary.camera_to_world.cpu().numpy().astype(np.float64)
        intrinsics = primary.intrinsics.cpu().numpy().astype(np.float64)
        depth = primary.depth.cpu().numpy().astype(np.float32, copy=False)
        if intrinsics.shape != (len(paths), 3, 3) or depth.shape != (len(paths), *size):
            raise ValueError("LoopMap 输出与输入栅格不一致")

        ks = intrinsics[:, (0, 1, 0, 1), (0, 1, 2, 2)]
        values = dict(
            poses=poses,
            ks=ks,
            loop=np.array([result.executed_steps, result.stop_step, result.stopped]),
        )
        for i, ((source_w, source_h), (top, left, height, width)) in enumerate(
            zip(dimensions, rectangles)
        ):
            scale = np.array([source_w / width, source_h / height])
            ks[i, :2] *= scale
            ks[i, 2:] = (ks[i, 2:] - [left, top] + 0.5) * scale - 0.5
            z = depth[i, top : top + height, left : left + width].copy()
            # The released weights have no trained depth-confidence head.
            z[~np.isfinite(z) | (z <= 0)] = 0
            values[f"depth_{i}"] = z
        return values

    def _set_stats(self, loop, side, schedule, *, cache_hit, oom_retries):
        self.stats = dict(
            executedSteps=int(loop[0]),
            stopStep=int(loop[1]),
            stopped=bool(loop[2]),
            maxSteps=_MAX_STEPS,
            cacheHit=cache_hit,
            longSide=side,
            schedule=schedule,
            oomRetries=oom_retries,
            depthConfidence="unavailable",
        )
