from pathlib import Path

import numpy as np
import pytest


def test_redraw_requires_grid_while_quick_fit_can_shrink(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    source = np.zeros((96, 64, 4), dtype=np.uint8)
    source[8:88, 16:48] = (44, 48, 59, 255)
    settings = {"characterHeight": 24, "width": 32, "height": 32, "maxColors": 8, "palette": ["#2c303b"]}
    monkeypatch.setattr(stage.pixel, "detect_grid", lambda image, want: (image, {"gridContrast": 0.01}))

    assert stage.design_palette(source, settings) == ["#2c303b"]
    fitted, *_ = stage.pixelize(source, settings, tmp_path)
    assert fitted.shape == (32, 32, 4)
    with pytest.raises(stage.StageFailure, match="격자를 찾지 못했습니다"):
        stage.pixelize(source, {**settings, "requireGrid": True}, tmp_path)


def test_redraw_recovers_pixel_blocks_and_uses_the_asset_palette(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    cells = np.zeros((32, 32, 4), dtype=np.uint8)
    colors = ((10, 20, 30, 255), (150, 60, 20, 255), (200, 140, 35, 255))
    for y in range(4, 28):
        for x in range(8 + y % 4, 24 - y % 4):
            cells[y, x] = colors[(x + y) % 3]
    source = np.repeat(np.repeat(cells, 8, axis=0), 8, axis=1)
    settings = {"characterHeight": 24, "width": 32, "height": 32, "maxColors": 8,
                "palette": ["#0a141e", "#963c14"], "requireGrid": True}
    fitted, palette, grid, *_ = stage.pixelize(source, settings, tmp_path)

    assert grid["gridContrast"] >= 0.06
    assert fitted.shape == (32, 32, 4)
    assert palette == settings["palette"]
    assert set(map(tuple, fitted[fitted[:, :, 3] > 0, :3])) == {(10, 20, 30), (150, 60, 20)}
    assert not fitted[0, :, 3].any()
    assert not fitted[-1, :, 3].any()
    assert not fitted[:, [0, -1], 3].any()



def test_direct_pixelization_keeps_the_height_of_a_thin_tip(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    source = np.zeros((128, 128, 4), dtype=np.uint8)
    source[20:108, 40:88] = (44, 48, 59, 255)
    source[12:20, 60:61] = (44, 48, 59, 255)
    settings = {"width": 32, "height": 32, "characterHeight": 24, "maxColors": 8,
                "palette": ["#2c303b"], "directHeight": True}
    monkeypatch.setattr(stage.pixel, "detect_grid", lambda *_: pytest.fail("픽셀화 초안은 격자를 찾지 않습니다."))

    fitted, palette, grid, *_ = stage.pixelize(source, settings, tmp_path)

    rows = np.where(fitted[..., 3].any(axis=1))[0]
    assert tuple(rows[[0, -1]]) == (7, 30)
    assert not fitted[:, [0, -1], 3].any()
    assert stage.pixel.off_palette(fitted, palette) == 0
    assert grid is None
