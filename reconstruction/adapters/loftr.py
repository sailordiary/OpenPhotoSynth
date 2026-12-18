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


def _pair_indices(indices, scores):
    """Align reciprocal coarse maps before the network gathers fine features."""
    import torch

    # Transformers 5.14 returns source[target] and target[source]. Feeding
    # these to the fine matcher row by row compares unrelated image patches.
    reverse, forward = indices.unbind(dim=1)
    source = torch.arange(forward.shape[1], device=forward.device).expand_as(forward)
    target = forward.clamp_min(0)
    mutual = (forward >= 0) & (reverse.gather(1, target) == source)
    confidence = torch.minimum(scores[:, 1], scores[:, 0].gather(1, target))
    aligned = torch.stack((source, forward), dim=1).masked_fill(~mutual[:, None], -1)
    weights = confidence.masked_fill(~mutual, 0)[:, None].expand_as(scores)
    # Other versions may already return aligned pairs.
    paired = (scores[:, 0] == scores[:, 1]).all(dim=1)[:, None, None]
    return torch.where(paired, indices, aligned), torch.where(paired, scores, weights)


def _fine_pairs(confidence, coarse, window, scale):
    """Decode the winning in-window indices on the pixel axis, not the view axis."""
    from math import isqrt

    import torch

    # Each window stores a flattened square of candidate pixel positions.
    side = isqrt(window)
    winner = confidence.flatten(-2).argmax(-1)
    indices = torch.stack((winner // window, winner % window), dim=1)
    xy = torch.stack((indices % side, indices // side), dim=-1)
    return indices.unsqueeze(-1), coarse + (xy - (side - 1) * 0.5) * scale


class Matcher:
    def __init__(self, directory, cache):
        self.cache = cache
        self.weights = directory / "model.safetensors"
        self.images = OrderedDict()
        self.model = None

    def _load(self):
        directory = self.weights.parent
        import torch
        from transformers import AutoImageProcessor, EfficientLoFTRForKeypointMatching

        class AlignedLoFTR(EfficientLoFTRForKeypointMatching):
            def _get_matches_from_scores(self, scores):
                return _pair_indices(*super()._get_matches_from_scores(scores))

            _get_first_stage_fine_matching = staticmethod(_fine_pairs)

        if not torch.cuda.is_available():
            raise RuntimeError("EfficientLoFTR 宽基线匹配需要 CUDA")
        self.processor = AutoImageProcessor.from_pretrained(directory, local_files_only=True)
        self.model = (
            AlignedLoFTR.from_pretrained(directory, local_files_only=True).eval().to("cuda")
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

    def match(self, paths, rotation=0, crop=None, *, size=(480, 352)):
        import torch

        from reconstruction.geometry.features import atomic_npz, file_key

        sig = hashlib.sha256(
            (
                str((rotation, crop)) + "".join(file_key(path) for path in (self.weights, *paths))
            ).encode()
        ).hexdigest()
        width, height = size
        tag = "" if size == (480, 352) else f"{width}x{height}-"
        dest = self.cache / f"loftr-v4-{tag}{sig}.npz"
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
        inputs = self.processor(
            images, return_tensors="pt", size={"height": height, "width": width}
        ).to("cuda")
        with torch.inference_mode():
            output = self.model(**inputs)
            valid = ((output.matching_scores[0] > 0.23) & (output.matches[0] >= 0)).all(dim=0)
            # Preserve subpixel offsets in original image coordinates.
            coords = output.keypoints[0, :, valid].float().cpu().numpy()
        first, second = coords * np.asarray(sizes, dtype=np.float32)[:, None, ::-1]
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
