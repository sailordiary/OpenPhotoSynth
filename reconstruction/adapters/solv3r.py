"""Local Solv3R inference with independently restartable overlapping windows."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

from reconstruction.geometry.features import atomic_npz, file_key


def _checkpoint():
    override = os.environ.get("PHOTOSYNTH_SOLV3R_CHECKPOINT")
    if override:
        return Path(override).expanduser()
    search = (
        Path(__file__).resolve().parents[2] / "checkpoints" / "solv3r.safetensors",
        *Path("~/.cache/huggingface/hub/models--jgkwak--solv3r/snapshots")
        .expanduser()
        .glob("*/solv3r.safetensors"),
    )
    return next((path for path in search if path.is_file()), search[0])


def _prepare(paths, size, preserve_aspect):
    import torch
    from solv3r.images import resize

    h, w = size
    frames, crops = [], []
    for path in paths:
        with Image.open(path) as raw:
            pixels = np.asarray(ImageOps.exif_transpose(raw).convert("RGB")).copy()
        original_h, original_w = pixels.shape[:2]
        if preserve_aspect:
            scale = min(h / original_h, w / original_w)
            height = max(1, min(h, round(original_h * scale)))
            width = max(1, min(w, round(original_w * scale)))
        else:
            height, width = h, w
        top, left = (h - height) // 2, (w - width) // 2
        frame = torch.from_numpy(pixels).permute(2, 0, 1).float()[None] / 255
        frame = resize(frame, (height, width))
        if height != h or width != w:
            frame = torch.nn.functional.pad(
                frame, (left, w - width - left, top, h - height - top), mode="replicate"
            )
        frames.append(frame)
        crops.append((top, left, height, width))
    return torch.cat(frames), crops


class Predictor:
    def __init__(self, cache):
        import torch

        self.cache = cache
        self.checkpoint = _checkpoint()
        if not self.checkpoint.is_file():
            raise RuntimeError(f"未找到 Solv3R 权重（{self.checkpoint}）")
        if not torch.cuda.is_available():
            raise RuntimeError("Solv3R 需要支持 CUDA 的 GPU")
        self.model = None

    def predict(self, paths, features, progress):
        import torch
        from solv3r import Solv3R, cameras_from_pose_enc, cameras_from_rays
        from solv3r.images import model_size
        from solv3r.model import autocast

        calls = 16
        source_side = max(max(image.width, image.height) for image in features)
        sizes = (504, 392, 336) if source_side > 448 else (336, 280, 224)
        aspects = np.array([image.width / image.height for image in features])
        preserve_aspect = aspects.max() / aspects.min() > 1.10
        anchor = (
            features[np.argmin(np.abs(aspects - np.median(aspects)))]
            if preserve_aspect
            else features[0]
        )
        revision = "v6" if preserve_aspect else "v5"
        for side in sizes:
            images = context = state = pred = None
            key = hashlib.sha256(
                (
                    file_key(self.checkpoint)
                    + str(calls)
                    + str(side)
                    + "".join(file_key(p) for p in paths)
                ).encode()
            ).hexdigest()
            dest = self.cache / f"solv3r-{revision}-{key}.npz"
            if dest.exists():
                try:
                    with np.load(dest) as data:
                        progress(1)
                        return self._cameras(data)
                except ValueError, OSError, KeyError, EOFError:
                    pass
            is_oom = False
            try:
                progress(0)
                if self.model is None:
                    self.model = Solv3R.from_pretrained(str(self.checkpoint))
                size = model_size(anchor.height, anchor.width, side)
                images, crops = _prepare(paths, size, preserve_aspect)
                with torch.inference_mode():
                    context = self.model.encode(images, chunk=8)
                    state = self.model.start(context)
                    with autocast():
                        for i in range(calls):
                            state = self.model.step(state, context)
                            progress(0.12 + 0.75 * (i + 1) / calls)
                    poses, ks, depths = [], [], []
                    # Decoding and fitting rays in small batches keeps peak memory bounded.
                    for start in range(0, len(paths), 4):
                        selection = slice(start, start + 4)
                        pred = self.model.decode(state[selection], context.subset(selection))
                        c2w, k = cameras_from_rays(pred["rays"], pred["depth_conf"])
                        head_c2w, head_k = cameras_from_pose_enc(pred["pose_enc"], size)
                        c2w, k = c2w.cpu().numpy(), k.cpu().numpy()
                        z_world = pred["world_points"].float().cpu().numpy()
                        conf = pred["depth_conf"].float().cpu().numpy()
                        for j, (pose, k_mat, img) in enumerate(zip(c2w, k, features[selection])):
                            h, w = size
                            if (
                                not np.isfinite(pose).all()
                                or not np.isfinite(k_mat).all()
                                or np.min(np.diag(k_mat)[:2]) < min(h, w) * 0.18
                                or np.max(np.diag(k_mat)[:2]) > max(h, w) * 8
                                or not -0.1 * w <= k_mat[0, 2] <= 1.1 * w
                                or not -0.1 * h <= k_mat[1, 2] <= 1.1 * h
                            ):
                                pose, k_mat = head_c2w[j].numpy(), head_k[j].numpy()
                            top, left, height, width = crops[start + j]
                            area = np.s_[top : top + height, left : left + width]
                            local_confidence = conf[j][area]
                            z = (z_world[j][area] - pose[:3, 3]) @ pose[:3, 2]
                            valid = np.isfinite(z) & (z > 0) & np.isfinite(local_confidence)
                            if np.any(valid):
                                good = z[valid]
                                valid &= (
                                    local_confidence >= np.quantile(local_confidence[valid], 0.23)
                                ) & (z < np.quantile(good, 0.996) * 1.8)
                            z[~valid] = 0
                            poses.append(pose)
                            k_vec = np.array([k_mat[0, 0], k_mat[1, 1], k_mat[0, 2], k_mat[1, 2]])
                            k_vec[2:] += [0.5 - left, 0.5 - top]
                            k_vec *= [
                                img.width / width,
                                img.height / height,
                                img.width / width,
                                img.height / height,
                            ]
                            k_vec[2:] -= 0.5
                            ks.append(k_vec)
                            depths.append(z.astype(np.float16))
                        progress(0.87 + 0.12 * min(1, (start + 4) / len(paths)))
                        pred = None
                # Use a fixed archive shape even when the RGB inputs had different aspect ratios.
                import cv2

                values = dict(
                    poses=np.asarray(poses),
                    ks=np.asarray(ks),
                    depths=np.asarray(
                        [
                            cv2.resize(
                                z.astype(np.float32), (192, 192), interpolation=cv2.INTER_NEAREST
                            ).astype(np.float16)
                            for z in depths
                        ]
                    )
                    if preserve_aspect
                    else np.asarray(depths),
                )
                atomic_npz(dest, **values)
                progress(1)
                return self._cameras(values)
            except torch.cuda.OutOfMemoryError:
                is_oom = True
            if is_oom:
                import gc

                del images, context, state, pred
                gc.collect()
                torch.cuda.empty_cache()
        raise RuntimeError("Solv3R 在三个输入分辨率下均超出 GPU 显存")

    @staticmethod
    def _cameras(values):
        return [
            dict(c2w=pose.astype(np.float64), k=k.astype(np.float64), depth=z.astype(np.float32))
            for pose, k, z in zip(values["poses"], values["ks"], values["depths"])
        ]
