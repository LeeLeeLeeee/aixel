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


def test_dominant_draft_votes_on_palette_colors_and_keeps_the_area_mask(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    source = np.zeros((11, 11, 4), dtype=np.uint8)
    source[1:10, 1:10] = (255, 0, 0, 255)
    source[1:10, 3:10:3] = (0, 0, 255, 255)
    settings = {"width": 8, "height": 8, "characterHeight": 3, "maxColors": 8,
                "palette": ["#ff0000", "#0000ff", "#aa0055"], "directHeight": True}
    default = stage.pixelize(source, settings.copy(), tmp_path)[0]
    area = stage.pixelize(source, {**settings, "draftMethod": "area"}, tmp_path)[0]
    dominant = stage.pixelize(source, {**settings, "draftMethod": "dominant"}, tmp_path)[0]

    np.testing.assert_array_equal(default, area)
    np.testing.assert_array_equal(area[..., 3], dominant[..., 3])
    assert tuple(area[4, 2]) == (170, 0, 85, 255)
    assert tuple(dominant[4, 2]) == (255, 0, 0, 255)


def test_dominant_draft_falls_back_to_area_when_source_cell_is_empty(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    source = np.zeros((4, 4, 4), dtype=np.uint8)
    source[1:3, 1:3] = 255
    settings = {"width": 8, "height": 8, "characterHeight": 6, "maxColors": 8,
                "palette": ["#ffffff"], "directHeight": True}
    area = stage.pixelize(source, settings.copy(), tmp_path)[0]
    dominant = stage.pixelize(source, {**settings, "draftMethod": "dominant"}, tmp_path)[0]

    np.testing.assert_array_equal(area, dominant)


@pytest.mark.parametrize('axis', [0, 1])
def test_dominant_draft_votes_over_the_same_half_cell_boundary_as_area(monkeypatch, axis):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    source = np.full((25, 25, 4), (255, 0, 0, 255), dtype=np.uint8)
    source.swapaxes(0, axis)[0] = (0, 0, 255, 255)
    settings = {"width": 12, "height": 12, "characterHeight": 10, "maxColors": 8,
                "palette": ["#ff0000", "#0000ff", "#aa0055"], "directHeight": True}
    area = stage.direct_pixelize(source, settings.copy())[0]
    dominant = stage.direct_pixelize(source, {**settings, "draftMethod": "dominant"})[0]

    assert tuple(area[1, 1]) == (170, 0, 85, 255)
    assert tuple(dominant[1, 1]) == (255, 0, 0, 255)


def test_dominant_draft_matches_area_at_an_enlarged_cell_edge(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    source = np.full((2, 2, 4), (255, 0, 0, 255), dtype=np.uint8)
    source[:, 1] = (0, 0, 255, 255)
    settings = {"width": 51, "height": 51, "characterHeight": 49,
                "maxColors": 8, "palette": ["#ff0000", "#0000ff"]}
    area = stage.direct_pixelize(source, settings.copy())[0]
    dominant = stage.direct_pixelize(source, {**settings, "draftMethod": "dominant"})[0]

    assert tuple(area[25, 25]) == (255, 0, 0, 255)
    np.testing.assert_array_equal(area, dominant)
