import numpy as np
import pytest
from scipy.spatial.transform import Rotation

from scripts.validation.check_trajectory import evaluate


def test_tum_compares_shared_stamps_with_one_similarity_per_trajectory(tmp_path):
    truth = np.array(
        [
            [1, 0, 0, 0, 0, 0, 0, 1],
            [2, 1, 0, 0, 0, 0, 0, 1],
            [3, 2, 2, 0, 0, 0, 0, 1],
            [4, 1, 1, 1, 0, 0, 0, 1],
            [5, 3, 3, 5, 0, 0, 0, 1],
        ],
        dtype=float,
    )
    rotation = Rotation.from_euler("z", 40, degrees=True).as_matrix()
    exact = {}
    for stamp, x, y, z, *_ in truth:
        camera = np.eye(4)
        camera[:3, :3] = rotation
        camera[:3, 3] = rotation @ np.array([x, y, z]) * 2 + np.array([1, -2, 3])
        exact[stamp + 0.001] = camera
    other = {stamp: camera.copy() for stamp, camera in exact.items() if stamp < 5}
    other[4.001][:3, 3] += [0.0, 1.0, 0.0]
    other[7.0] = exact[7.0] = np.eye(4)
    html = tmp_path / "result.html"
    result = evaluate({"solv3r": exact, "loopmap": other}, truth, html=html)
    assert result["commonPhotos"] == 5 and result["matchedPhotos"] == 4
    metrics = result["methods"]
    assert metrics["solv3r"]["positionMeters"]["rmse"] < 1e-10
    assert metrics["solv3r"]["rotationDegrees"]["rmse"] < 1e-10
    assert metrics["loopmap"]["positionMeters"]["rmse"] > 0.05
    assert "/*DATA*/" not in html.read_text()
    with pytest.raises(ValueError, match="Insufficient shared timestamps"):
        evaluate({"solv3r": exact, "loopmap": other}, truth, tolerance=0.0001)
