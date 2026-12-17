"""Dense wide-baseline correspondences from the local EfficientLoFTR checkpoint."""

from __future__ import annotations

import hashlib
import os
from collections import OrderedDict
from pathlib import Path

import numpy as np
from PIL import Image


def checkpoint():
    return Path(
        os.environ.get(
            "PHOTOSYNTH_LOFTR_CHECKPOINT",
            str(Path(__file__).resolve().parents[2] / ".cache" / "models" / "efficientloftr"),
        )
    ).expanduser()


class Matcher:
    def __init__(self, directory, cache):
        self.cache = cache
        self.weights = directory / "model.safetensors"
        self.images = OrderedDict()
        self.model = None

    def _load(self):
        directory = self.weights.parent
        import torch
        from transformers import AutoImageProcessor, AutoModelForKeypointMatching

        if not torch.cuda.is_available():
            raise RuntimeError("EfficientLoFTR 宽基线匹配需要 CUDA")
        self.processor = AutoImageProcessor.from_pretrained(directory, local_files_only=True)
        self.model = (
            AutoModelForKeypointMatching.from_pretrained(directory, local_files_only=True)
            .eval()
            .to("cuda")
        )

    def _image(self, path):
        if path in self.images:
            self.images.move_to_end(path)
            return self.images[path]
        with Image.open(path) as raw:
            size = (raw.height, raw.width)
            image = raw.convert("RGB")
            image.thumbnail((672, 672), Image.Resampling.LANCZOS)
        self.images[path] = (image, size)
        if len(self.images) > 16:
            self.images.popitem(last=False)
        return image, size

    def match(self, paths, rotation=0, crop=None):
        import torch

        from reconstruction.geometry.features import atomic_npz, file_key

        sig = hashlib.sha256(
            (
                str((rotation, crop)) + "".join(file_key(path) for path in (self.weights, *paths))
            ).encode()
        ).hexdigest()
        dest = self.cache / f"loftr-v2-{sig}.npz"
        if dest.exists():
            try:
                with np.load(dest) as saved:
                    return saved["first"], saved["second"]
            except OSError, ValueError, KeyError, EOFError:
                pass
        if self.model is None:
            self._load()
        images, sizes = map(list, zip(*(self._image(path) for path in paths)))
        x0 = y0 = 0
        scale_x = scale_y = 1
        if crop is not None:
            source_width, source_height = images[1].size
            x0, y0, x1, y1 = (
                round(x * source_width if i % 2 == 0 else x * source_height)
                for i, x in enumerate(crop)
            )
            scale_x = sizes[1][1] / source_width
            scale_y = sizes[1][0] / source_height
            images[1] = images[1].crop((x0, y0, x1, y1))
            sizes[1] = images[1].height, images[1].width
        original_height, original_width = sizes[1]
        thumb_width, thumb_height = images[1].size
        arbitrary = bool(rotation % 90)
        if rotation:
            if arbitrary:
                images[1] = images[1].rotate(
                    rotation,
                    resample=Image.Resampling.BILINEAR,
                    expand=True,
                    fillcolor=(127, 127, 127),
                )
                sizes[1] = images[1].height, images[1].width
            else:
                images[1] = images[1].transpose(
                    {
                        90: Image.Transpose.ROTATE_90,
                        180: Image.Transpose.ROTATE_180,
                        270: Image.Transpose.ROTATE_270,
                    }[rotation]
                )
                if rotation in {90, 270}:
                    sizes[1] = original_width, original_height
        inputs = self.processor(images, return_tensors="pt", size={"height": 352, "width": 480}).to(
            "cuda"
        )
        with torch.inference_mode():
            result = self.processor.post_process_keypoint_matching(
                self.model(**inputs),
                [sizes],
                threshold=0.23,
            )[0]
        first = result["keypoints0"].cpu().numpy().astype(np.float32)
        second = result["keypoints1"].cpu().numpy().astype(np.float32)
        x, y = second.T
        if arbitrary:
            angle = np.deg2rad(rotation)
            dx = x - (images[1].width - 1) / 2
            dy = y - (images[1].height - 1) / 2
            first_x = np.cos(angle) * dx - np.sin(angle) * dy + thumb_width / 2
            first_y = np.sin(angle) * dx + np.cos(angle) * dy + thumb_height / 2
            second = np.column_stack(
                (
                    first_x * original_width / thumb_width - 0.5,
                    first_y * original_height / thumb_height - 0.5,
                )
            ).astype(np.float32)
        elif rotation == 90:
            second = np.column_stack((original_width - 1 - y, x))
        elif rotation == 180:
            second = np.column_stack((original_width - 1 - x, original_height - 1 - y))
        elif rotation == 270:
            second = np.column_stack((y, original_height - 1 - x))
        if crop is not None:
            second = ((second + [x0 + 0.5, y0 + 0.5]) * [scale_x, scale_y] - 0.5).astype(np.float32)
        atomic_npz(dest, first=first, second=second)
        return first, second
