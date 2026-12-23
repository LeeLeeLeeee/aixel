import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import stage
from test_m44_codex_tileset import COLORS, GRASS, island, on_canvas, settings_of
from test_m54_band_restore import band_of, run_dir_with
from test_tile_kinds_gw import WALL, WALL_COLORS, wall_logical


def run_pixel(tmp_path, source, fit, width, height, palette, **options):
    spec = {"stageId": "02-pixel", "fromDesign": True, "width": width, "height": height,
            "characterHeight": height, "fit": fit, "palette": palette, **options}
    Image.fromarray(source).save(tmp_path / "input.png")
    (tmp_path / "input.json").write_text(json.dumps(spec), encoding="utf-8")
    stage.main(tmp_path)
    report = json.loads((tmp_path / "checks.json").read_text(encoding="utf-8"))
    return np.array(Image.open(tmp_path / "result.png")), report


def assert_match(report, before, after, cells):
    count = len(cells)
    assert count > 0
    row = next((row for row in report["checks"] if row["id"] == f"paletteMatch-{before}-{after}"), None)
    assert row is not None
    assert (row["label"], row["level"], row["ok"]) == ("팔레트 맞춤", "notice", False)
    assert row["text"].startswith(f"디자인 #{before} → 팔레트 #{after} · {count}칸.")
    assert row["amount"] == f"{count}칸"
    assert row["cellCount"] == count
    assert row["cells"] == [{"x": int(x), "y": int(y)} for y, x in cells[:40]]


@pytest.mark.parametrize("fit", ["tile", "island", "wall"])
def test_disabled_palette_match_does_not_compare_colours(tmp_path, monkeypatch, fit):
    def unexpected_comparison(*args):
        pytest.fail("palette_matches called with paletteMatch turned off")

    monkeypatch.setattr(stage, "palette_matches", unexpected_comparison)
    options = {"skip": ["paletteMatch-*"]}
    palette = ["#101010"]
    width = height = 8
    if fit == "tile":
        source = np.full((8, 8, 4), (36, 42, 48, 255), np.uint8)
        options.update(kindSpec={"material": {"tileSize": 8, "view": "side", "repeat": "both", "variants": 1}},
                       logicalSize={"width": 8, "height": 8})
    elif fit == "island":
        settings = settings_of(16)
        source = island(settings, grass=[(61, 141, 61, 255), GRASS[1]])
        height, width = source.shape[:2]
        palette = COLORS
        options["kindSpec"] = {"tileset": settings}
    else:
        source = wall_logical()
        source[(source == (150, 110, 80, 255)).all(-1), :3] += 1
        height, width = source.shape[:2]
        palette = WALL_COLORS
        options["kindSpec"] = {"wall": WALL}

    result, report = run_pixel(tmp_path, source, fit, width, height, palette, **options)

    assert result.shape[:2] == (height, width)
    assert not any(row["id"].startswith("paletteMatch-") for row in report["checks"])
    assert report["skipped"] == [{"id": "paletteMatch-all", "label": "팔레트 맞춤", "level": "notice"}]


def test_reduced_material_swatch_marks_the_winning_colour_in_the_tile(tmp_path):
    swatch = np.random.default_rng(67).integers(0, 2, (16, 16))
    # Give the tile at (x=4, y=3) matching edges inside the asymmetric swatch.
    window = np.s_[3:11, 4:12]
    swatch[3:11, 11] = swatch[3:11, 4]
    swatch[10, 4:12] = swatch[3, 4:12]
    # In each 2x2 block, the first sample already matches the winning palette colour.
    blocks = np.array([[[0, 32], [32, 255]], [[255, 224], [224, 0]]], np.uint8)
    shades = blocks[swatch].transpose(0, 2, 1, 3).reshape(32, 32)
    source = np.full((32, 32, 4), 255, np.uint8)
    source[..., :3] = shades[..., None]
    settings = {"tileSize": 8, "view": "side", "repeat": "both", "variants": 1}
    result, report = run_pixel(tmp_path, source, "tile", 8, 8, ["#000000", "#ffffff"],
                               kindSpec={"material": settings}, logicalSize={"width": 32, "height": 32})

    reduced = np.full((16, 16, 4), 255, np.uint8)
    reduced[..., :3] = swatch[..., None] * 255
    np.testing.assert_array_equal(np.array(Image.open(tmp_path / "swatch.png")), reduced)
    np.testing.assert_array_equal(result, reduced[window])
    assert_match(report, "202020", "000000", np.argwhere(swatch[window] == 0))
    assert_match(report, "e0e0e0", "ffffff", np.argwhere(swatch[window] == 1))


def test_tileset_marks_mapped_cells_after_the_margin_crop_and_snap(tmp_path):
    settings = settings_of(16)
    original = (61, 141, 61, 255)
    drawn = island(settings, grow=3, grass=[original, GRASS[1]])
    h, w = drawn.shape[:2]
    result, report = run_pixel(tmp_path, on_canvas(drawn, 3, 40), "island", w, h, COLORS,
                               kindSpec={"tileset": settings})

    mapped = (drawn == original).all(-1)
    kept = mapped & (result == GRASS[0]).all(-1)
    assert np.any(mapped & ~kept)
    assert_match(report, "3d8d3d", "3c8c3c", np.argwhere(kept))


def test_tileset_does_not_mark_cells_restored_from_the_base(tmp_path):
    settings = settings_of(16)
    joined = island(settings)
    band = band_of(joined)
    run_dir_with(tmp_path, joined, band, settings)
    drawn = joined.copy()
    changed = (drawn == GRASS[0]).all(-1)
    drawn[changed] = (61, 141, 61, 255)
    h, w = drawn.shape[:2]
    result, report = run_pixel(tmp_path, drawn, "island", w, h, COLORS, kindSpec={"tileset": settings})

    kept = changed & (result == GRASS[0]).all(-1)
    assert np.any(kept & ~band)
    assert_match(report, "3d8d3d", "3c8c3c", np.argwhere(kept & band))


def test_wall_marks_only_the_changed_colour_in_the_piece_slots(tmp_path):
    expected = wall_logical()
    h, w = expected.shape[:2]
    changed = (expected == (150, 110, 80, 255)).all(-1)
    drawn = expected.copy()
    drawn[changed, :3] += 1
    source = np.repeat(np.repeat(drawn, 2, axis=0), 2, axis=1)
    result, report = run_pixel(tmp_path, source, "wall", w, h, WALL_COLORS, kindSpec={"wall": WALL})

    np.testing.assert_array_equal(result, expected)
    assert_match(report, "976f51", "966e50", np.argwhere(changed))
