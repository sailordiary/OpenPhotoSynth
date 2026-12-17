"""Optional local DINOv2 retrieval. Only verified SIFT correspondences enter SfM."""

import hashlib
import os
from pathlib import Path

import numpy as np
from PIL import Image


def checkpoint():
    return Path(
        os.getenv(
            "PHOTOSYNTH_DINO_CHECKPOINT",
            "~/.cache/torch/hub/checkpoints/dinov2_vitl14_pretrain.pth",
        )
    ).expanduser()


def candidates(paths, cache, weights, progress):
    import torch
    from torch.nn import functional as F

    from reconstruction.geometry.features import atomic_npz, file_key

    if not torch.cuda.is_available():
        raise RuntimeError("DINOv2 检索需要 CUDA")
    signature = hashlib.sha256(
        (file_key(weights) + "".join(map(file_key, paths))).encode()
    ).hexdigest()
    dest = cache / f"retrieval-v1-{signature}.npz"
    if dest.exists():
        with np.load(dest) as data:
            return data["neighbors"]
    from moge.model.dinov2.hub.backbones import dinov2_vitl14

    # Build offline, using only the local, explicitly identified checkpoint.
    with torch.device("meta"):
        encoder = dinov2_vitl14(pretrained=False, drop_path_uniform=True)
    state = torch.load(weights, weights_only=True, map_location="cpu", mmap=True)
    encoder.load_state_dict(state, assign=True)
    encoder = encoder.eval().to(device="cuda", dtype=torch.bfloat16)
    mean = torch.tensor([0.485, 0.456, 0.406], device="cuda")[:, None, None]
    std = torch.tensor([0.229, 0.224, 0.225], device="cuda")[:, None, None]
    with torch.inference_mode():
        vectors = []
        for start in range(0, len(paths), 16):
            images = []
            for path in paths[start : start + 16]:
                with Image.open(path) as image:
                    image.draft("RGB", (280, 280))
                    images.append(
                        np.asarray(
                            image.convert("RGB").resize((280, 280), Image.Resampling.BILINEAR)
                        )
                    )
            batch = torch.as_tensor(np.stack(images), device="cuda").permute(0, 3, 1, 2)
            features = encoder.forward_features(((batch / 255.0 - mean) / std).bfloat16())
            cls = F.normalize(features["x_norm_clstoken"].float())
            pooled = F.normalize(features["x_norm_patchtokens"].float().mean(dim=1))
            vectors.append(torch.cat((cls, pooled), dim=1))
            progress((start + len(images)) / len(paths))
        matrix = torch.cat(vectors)
        # Bounded query blocks avoid storing a quadratic similarity matrix.
        rows = []
        for start in range(0, len(paths), 128):
            scores = matrix[start : start + 128] @ matrix.T
            rows.append(scores.topk(min(len(paths), 25)).indices.cpu().numpy())
    neighbors = np.vstack(rows)
    atomic_npz(dest, neighbors=neighbors)
    return neighbors
