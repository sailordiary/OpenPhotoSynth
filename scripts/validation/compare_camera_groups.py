#!/usr/bin/env python3
"""Compare relative camera similarities between two exports of one collection."""

import argparse
import json
from pathlib import Path

import numpy as np
from check_landmarks import DEFAULT_FIXTURE, get, original_groups
from scipy.spatial.transform import Rotation


def poses(manifest):
    return {
        photo["name"]: np.asarray(photo["c2w"]).reshape(4, 4)
        for photo in json.loads(get(manifest))["photos"]
        if photo.get("c2w")
    }


def align(source, target):
    relatives = target[:, :3, :3] @ source[:, :3, :3].transpose(0, 2, 1)
    turn = Rotation.from_matrix(relatives).mean().as_matrix()
    a = source[:, :3, 3] @ turn.T
    b = target[:, :3, 3]
    centered_a = a - a.mean(axis=0)
    centered_b = b - b.mean(axis=0)
    scale = float(np.sum(centered_a * centered_b) / np.sum(centered_a**2))
    offset = b.mean(axis=0) - scale * a.mean(axis=0)
    delta = np.linalg.norm(scale * a + offset - b, axis=1)
    angles = np.degrees(Rotation.from_matrix(relatives @ turn.T).magnitude())
    return turn, scale, offset, delta, angles


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", help="Scene to inspect.")
    parser.add_argument("reference", help="Reference scene manifest with the same photos.")
    parser.add_argument(
        "--fixture",
        type=Path,
        default=DEFAULT_FIXTURE,
        help="Fixture defining original camera groups.",
    )
    parser.add_argument(
        "--anchor", type=int, default=0, help="Original group used to register the two frames."
    )
    args = parser.parse_args()
    original = original_groups(json.loads(args.fixture.read_text()))
    source, reference = poses(args.source), poses(args.reference)
    groups = {}
    for group in sorted(set(original.values())):
        names = [
            name
            for name, label in original.items()
            if label == group and name in source and name in reference
        ]
        if len(names) > 2:
            groups[group] = (
                np.array([source[name] for name in names]),
                np.array([reference[name] for name in names]),
            )
    anchor_rotation, anchor_scale, anchor_offset, _, _ = align(*groups[args.anchor])
    for group, (a, b) in groups.items():
        turn, scale, _, residuals, angles = align(a, b)
        project = anchor_scale * a[:, :3, 3] @ anchor_rotation.T + anchor_offset
        offset_error = np.linalg.norm(project - b[:, :3, 3], axis=1)
        turn_error = np.degrees(Rotation.from_matrix(turn @ anchor_rotation.T).magnitude())
        print(f"Original group {group}, {len(a)} cameras")
        print(
            f"  Within-group registration. Camera center median {np.median(residuals):.4f}, rotation median {np.median(angles):.2f}°"
        )
        print(
            f"  After fixing group {args.anchor}. Additional rotation {turn_error:.2f}°, scale {scale / anchor_scale:.3f}×, camera center median {np.median(offset_error):.4f}"
        )


if __name__ == "__main__":
    main()
