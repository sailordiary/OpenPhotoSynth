"""A repeatable, multi-depth camera sweep for the CPU browser suite."""

import sys
from pathlib import Path

import cv2
import numpy as np


def make_views(folder):
    folder.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(103)
    # Three textured surfaces parallel to the sensor. Each disparity is
    # proportional to inverse depth under horizontal camera translation.
    layers = []
    for width, height, x, y, disparity in [
        (1024, 480, -192, 0, 8),
        (264, 240, 40, 55, 17),
        (214, 280, 382, 142, 26),
    ]:
        noise = rng.integers(0, 256, (height, width, 3), np.uint8)
        texture = cv2.GaussianBlur(noise, (5, 5), 0.9)
        layers.append((texture, x, y, disparity))
    for frame in range(8):
        rgb = np.zeros((480, 640, 3), np.uint8)
        for texture, x, y, disparity in layers:
            start = x + (frame - 4) * disparity
            left = max(start, 0)
            right = min(start + texture.shape[1], rgb.shape[1])
            rgb[y : y + texture.shape[0], left:right] = texture[:, left - start : right - start]
        if not cv2.imwrite(str(folder / f"frame-{frame}.jpg"), rgb):
            raise OSError("Could not write test image")


if __name__ == "__main__":
    make_views(Path(sys.argv[1]))
