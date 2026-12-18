"""Check EfficientLoFTR's pixel correspondence without loading a checkpoint."""

import pytest

from reconstruction.adapters.loftr import _fine_pairs, _pair_indices


def test_reciprocal_maps_are_gathered_in_the_same_order():
    torch = pytest.importorskip("torch")
    # The same three points appear in different raster order. Discard the
    # fourth point, whose target already matches source zero.
    indices = torch.tensor([[[1, 2, 0, -1], [2, 0, 1, 2]]])
    scores = torch.tensor([[[0.7, 0.8, 0.9, 0.0], [0.9, 0.7, 0.8, 0.4]]])
    paired, confidence = _pair_indices(indices, scores)
    assert paired.tolist() == [[[0, 1, 2, -1], [2, 0, 1, -1]]]
    torch.testing.assert_close(confidence[0, 0], torch.tensor([0.9, 0.7, 0.8, 0.0]))
    torch.testing.assert_close(confidence[:, 0], confidence[:, 1])
    again, _ = _pair_indices(paired, confidence)
    assert torch.equal(again, paired)


def test_fine_offset_uses_winning_pixels_from_each_window():
    torch = pytest.importorskip("torch")
    confidence = torch.zeros(1, 2, 64, 64)
    confidence[0, 0, 0, 63] = 1
    confidence[0, 1, 22, 33] = 1
    indices, xy = _fine_pairs(confidence, torch.ones(1, 2, 2, 2) * 10, 64, 1.0)
    assert indices.shape == (1, 2, 2, 1)
    torch.testing.assert_close(
        xy, torch.tensor([[[[6.5, 6.5], [12.5, 8.5]], [[13.5, 13.5], [7.5, 10.5]]]])
    )
