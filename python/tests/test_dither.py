from pathlib import Path

import numpy as np


def test_pattern_excludes_only_the_marked_colour_stray(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import quality

    image = np.full((7, 7, 4), (210, 140, 60, 255), dtype=np.uint8)
    image[2, 2] = image[4, 4] = (100, 80, 70, 255)
    marks = quality.pattern_mask(image.shape[:2], [[2, 2]])
    assert quality.cells_of(quality.stray_cells(image, None)) == [[2, 2], [4, 4]]
    assert quality.cells_of(quality.stray_cells(image, None, marks)) == [[4, 4]]
    assert quality.clusters(image)["isolated"] == round(2 / 49, 3)
    assert quality.clusters(image, marks)["isolated"] == round(1 / 48, 3)
