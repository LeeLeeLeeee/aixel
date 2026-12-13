import json
from pathlib import Path

import numpy as np
from PIL import Image

DARK, RED = (40, 30, 30, 255), (200, 40, 40, 255)
DOT = (6, 4)  # (y, x): a lone dot well clear of the body
DOUBLE = (18, 9)
GAP = (20, 8)
OUTSIDE = (20, 7)
BOTTOM_GAP = (29, 12)
STAIR = (9, 11)


def run_clean(monkeypatch, tmp_path, skip, outlined=False):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    image = np.zeros((32, 24, 4), dtype=np.uint8)
    image[12:30, 8:16] = RED
    image[12:30, 8] = image[12:30, 15] = image[29, 8:16] = image[12, 8:16] = DARK
    image[DOT] = RED
    if outlined:
        image[DOUBLE] = DARK
        image[GAP] = image[BOTTOM_GAP] = RED
        image[STAIR] = image[10, 11] = image[9, 12] = DARK
    Image.fromarray(image).save(tmp_path / "input.png")
    (tmp_path / "input.json").write_text(json.dumps({
        "stageId": "03-clean", "palette": ["#281e1e", "#c82828"], "cells": None, "outline": "darkest",
        "width": 24, "height": 32, "characterHeight": 18, "fit": "stand", "skip": skip,
    }), encoding="utf-8")
    stage.main(tmp_path)
    result = np.asarray(Image.open(tmp_path / "result.png").convert("RGBA"))
    return result, json.loads((tmp_path / "checks.json").read_text(encoding="utf-8"))


def test_clean_keeps_the_lone_dot_when_stray_is_off(monkeypatch, tmp_path):
    result, checks = run_clean(monkeypatch, tmp_path, ["stray"])
    assert tuple(result[DOT]) == RED
    assert checks["cleaned"]["dots"] == 0
    assert checks["skipped"] == []  # the app works 떨어진 점 out itself


def test_clean_removes_the_lone_dot_when_stray_is_on(monkeypatch, tmp_path):
    result, checks = run_clean(monkeypatch, tmp_path, [])
    assert result[DOT][3] == 0
    assert checks["cleaned"]["dots"] == 1


SPOTS = [(y, x) for y in range(2, 48, 4) for x in range(2, 48, 4)]  # 144 one-cell spots on a red field


def run_spots(monkeypatch, tmp_path, skip, spot):
    """The review's scene: 48×48 red field with 144 spots of another red, each alone among 8 red neighbours."""
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    image = np.zeros((48, 48, 4), dtype=np.uint8)
    image[:] = RED
    for cell in SPOTS:
        image[cell] = spot
    Image.fromarray(image).save(tmp_path / "input.png")
    (tmp_path / "input.json").write_text(json.dumps({
        "stageId": "03-clean", "palette": ["#281e1e", "#c82828", "#%02x%02x%02x" % spot[:3]], "cells": None,
        "outline": "darkest", "width": 48, "height": 48, "characterHeight": 48, "fit": "stand", "skip": skip,
    }), encoding="utf-8")
    stage.main(tmp_path)
    result = np.asarray(Image.open(tmp_path / "result.png").convert("RGBA"))
    return [tuple(result[cell]) for cell in SPOTS], json.loads((tmp_path / "checks.json").read_text(encoding="utf-8"))


NEAR, FAR = (180, 40, 40, 255), (120, 20, 20, 255)  # close enough for the speck pass / only the fragment pass


def test_clean_keeps_the_spots_when_stray_pixels_is_off(monkeypatch, tmp_path):
    spots, checks = run_spots(monkeypatch, tmp_path, ["strayPixels"], NEAR)
    assert spots == [NEAR] * len(SPOTS)
    assert (checks["cleaned"]["specks"], checks["cleaned"]["fragments"]) == (0, 0)
    assert [s["id"] for s in checks["skipped"]] == ["strayPixels"]


def test_clean_keeps_the_pieces_when_clusters_is_off(monkeypatch, tmp_path):
    spots, checks = run_spots(monkeypatch, tmp_path, ["clusters"], FAR)
    assert spots == [FAR] * len(SPOTS)
    assert checks["cleaned"]["fragments"] == 0
    assert [s["id"] for s in checks["skipped"]] == ["clusters"]


def test_clean_still_evens_out_the_spots_with_every_check_on(monkeypatch, tmp_path):
    (tmp_path / "near").mkdir()
    (tmp_path / "far").mkdir()
    near, near_checks = run_spots(monkeypatch, tmp_path / "near", [], NEAR)
    far, far_checks = run_spots(monkeypatch, tmp_path / "far", [], FAR)
    assert near == far == [RED] * len(SPOTS)
    assert (near_checks["cleaned"]["specks"], far_checks["cleaned"]["fragments"]) == (len(SPOTS), len(SPOTS))


def test_outline_setting_keeps_double_stair_and_gap_cells(monkeypatch, tmp_path):
    result, checks = run_clean(monkeypatch, tmp_path, ["outlineCleanup"], outlined=True)
    assert tuple(result[DOUBLE]) == tuple(result[STAIR]) == DARK
    assert tuple(result[GAP]) == tuple(result[BOTTOM_GAP]) == RED
    assert result[OUTSIDE][3] == 0
    assert all(checks["cleaned"][key] == 0 for key in ("outline", "stairs", "closed", "closedInside"))
    assert result[DOT][3] == 0


def test_clean_reports_exact_cells_for_each_rule(monkeypatch, tmp_path):
    result, checks = run_clean(monkeypatch, tmp_path, [], outlined=True)
    assert tuple(result[DOUBLE]) == RED
    assert result[STAIR][3] == 0
    assert tuple(result[OUTSIDE]) == tuple(result[BOTTOM_GAP]) == DARK
    assert "cleanedCells" not in checks
    cells = json.loads((tmp_path / "cleaned-cells.json").read_text(encoding="utf-8"))
    assert cells == {
        "dots": f"{DOT[1]},{DOT[0]},1",
        "outline": f"{DOUBLE[1]},{DOUBLE[0]},1",
        "stairs": f"{STAIR[1]},{STAIR[0]},1",
        "closed": f"{OUTSIDE[1]},{OUTSIDE[0]},1",
        "closedInside": f"{BOTTOM_GAP[1]},{BOTTOM_GAP[0]},1",
    }


def test_clean_groups_only_adjacent_cells_in_the_same_row(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    from clean import cell_spans

    assert cell_spans({(3, 2), (2, 3), (2, 1), (2, 5), (2, 2), (3, 1)}) == "1,2,3,5,2,1,1,3,2"


def test_restored_accent_is_only_reported_as_a_restoration(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    image = np.full((32, 32, 4), RED, dtype=np.uint8)
    image[16, 16] = NEAR
    Image.fromarray(image).save(tmp_path / "input.png")
    (tmp_path / "input.json").write_text(json.dumps({
        "stageId": "03-clean", "palette": ["#281e1e", "#c82828", "#b42828"], "cells": None, "outline": "none",
        "width": 32, "height": 32, "characterHeight": 32, "fit": "stand",
    }), encoding="utf-8")
    stage.main(tmp_path)

    result = np.asarray(Image.open(tmp_path / "result.png").convert("RGBA"))
    checks = json.loads((tmp_path / "checks.json").read_text(encoding="utf-8"))
    assert np.array_equal(result, image)
    assert checks["cleaned"]["specks"] == 0
    assert checks["cleaned"]["accents"] == 1
    assert json.loads((tmp_path / "cleaned-cells.json").read_text(encoding="utf-8")) == {"accents": "16,16,1"}
