from pathlib import Path

import numpy as np


def test_colour_clusters_supply_locations_except_dither(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    image = np.zeros((8, 8, 4), dtype=np.uint8)
    image[3, 3:5] = image[5, 1] = image[6, 6] = (40, 30, 30, 255)
    spec = {
        "stageId": "02-pixel", "width": 8, "height": 8, "characterHeight": 4,
        "fit": "canvas", "dither": [(6, 6)],
    }
    row = next(row for row in stage.inspect(image, spec, ["#281e1e"]) if row["id"] == "clusters")
    assert row["cells"] == [{"x": 1, "y": 5}]
    assert row["cellCount"] == 1
