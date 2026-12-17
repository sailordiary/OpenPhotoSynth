"""Local monocular geometry predictions, with atomic per-image caches."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path

import cv2 as cv
import numpy as np
from PIL import Image

from reconstruction.geometry.features import atomic_npz, file_key


def checkpoint():
    override = os.environ.get("PHOTOSYNTH_MOGE_CHECKPOINT")
    if override:
        return Path(override).expanduser()
    root = Path("~/.cache/huggingface/hub/models--Ruicheng--moge-vitl/snapshots").expanduser()
    return next(iter(sorted(root.glob("*/model.pt"))), root / "model.pt")


class Predictor:
    def __init__(self, cache):
        import torch

        self.cache = cache
        self.checkpoint = checkpoint()
        if not self.checkpoint.is_file():
            raise RuntimeError(f"未找到 MoGe 权重（{self.checkpoint}）")
        if not torch.cuda.is_available():
            raise RuntimeError("MoGe 深度推理需要 CUDA")
        self.model = None

    def depth(self, path, feature, focal):
        import torch
        from moge.model.v1 import MoGeModel

        fov = np.rad2deg(2 * np.arctan(feature.width / (2 * focal)))
        key = hashlib.sha256(
            (file_key(self.checkpoint) + file_key(path) + f"{fov:.3f}").encode()
        ).hexdigest()
        destination = self.cache / f"moge-v2-{key}.npz"
        if destination.exists():
            try:
                with np.load(destination) as data:
                    return data["depth"].astype(np.float32)
            except OSError, ValueError, KeyError, EOFError:
                pass
        if self.model is None:
            self.model = MoGeModel.from_pretrained(self.checkpoint).eval().to("cuda")
        with Image.open(path) as original:
            image = original.convert("RGB")
            image.thumbnail((448, 448), Image.Resampling.LANCZOS)
            pixels = np.array(image, dtype=np.uint8)
        tensor = torch.from_numpy(pixels).permute(2, 0, 1).to("cuda").float() / 255
        with torch.inference_mode():
            prediction = self.model.infer(tensor, fov_x=float(fov), resolution_level=3)
            z = prediction["depth"].float().cpu().numpy()
            z[~prediction["mask"].cpu().numpy() | ~np.isfinite(z) | (z <= 0)] = 0
        scale = min(1, 192 / max(z.shape))
        depth = cv.resize(
            z,
            (max(2, round(z.shape[1] * scale)), max(2, round(z.shape[0] * scale))),
            interpolation=cv.INTER_NEAREST,
        )
        atomic_npz(destination, depth=depth.astype(np.float16))
        return depth
