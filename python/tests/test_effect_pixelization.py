from pathlib import Path

import numpy as np
import pytest


@pytest.mark.parametrize("has_core", [False, True])
def test_effect_shrink_preserves_detached_sparks(monkeypatch, tmp_path, has_core):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    source = np.zeros((512, 512, 4), dtype=np.uint8)
    for y, x in [(20, 40), (100, 460), (470, 220)]:
        source[y:y + 4, x:x + 4] = (255, 136, 0, 255)
    if has_core:
        source[220:280, 200:300] = (68, 51, 34, 255)
    settings = {"width": 32, "height": 32, "characterHeight": 30, "maxColors": 2,
                "palette": ["#ff8800", "#443322"], "fit": "object", "keepSpecks": True}

    fitted, palette, *_ = stage.pixelize(source, settings, tmp_path)

    assert fitted.shape == (32, 32, 4)
    sparks = (fitted == (255, 136, 0, 255)).all(axis=-1)
    assert sparks.sum() == 3
    parts = stage.pixel.components(fitted[..., 3] > 0)
    assert len(parts) == (4 if has_core else 3)
    assert sum(len(part) == 1 for part in parts) == 3
    assert not fitted[[0, -1], :, 3].any()
    assert not fitted[:, [0, -1], 3].any()
    assert stage.pixel.off_palette(fitted, palette) == 0
