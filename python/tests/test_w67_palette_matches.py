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


@pytest.mark.parametrize(("fit", "top"), [("object", 1), ("floor", 2)])
def test_thinned_picture_marks_the_final_cells(tmp_path, fit, top):
    source = np.zeros((22, 24, 4), np.uint8)
    source[1:19, 2:20] = (36, 42, 48, 255)
    result, report = run_pixel(tmp_path, source, fit, 8, 8, ["#101010"])

    cells = [(y, x) for y in range(top, top + 6) for x in range(1, 7)]
    np.testing.assert_array_equal(np.argwhere(result[..., 3]), cells)
    assert (result[result[..., 3] > 0, :3] == 16).all()
    assert_match(report, "242a30", "101010", cells)


def test_reduced_material_swatch_marks_the_winning_colour_in_the_tile(tmp_path):
    block = np.array([[(255, 255, 255, 255), (224, 224, 224, 255)],
                      [(224, 224, 224, 255), (20, 20, 20, 255)]], np.uint8)
    source = np.tile(block, (16, 16, 1))
    settings = {"tileSize": 8, "view": "side", "repeat": "both", "variants": 1}
    result, report = run_pixel(tmp_path, source, "tile", 8, 8, ["#000000", "#ffffff"],
                               kindSpec={"material": settings}, logicalSize={"width": 32, "height": 32})

    assert (result == 255).all()
    assert_match(report, "e0e0e0", "ffffff", np.argwhere(result[..., 3]))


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
