import json
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

INK, RED, EYE = (40, 30, 30, 255), (200, 40, 40, 255), (8, 8, 8, 255)
DOT, GAP, EYE_CELL, DOUBLE = (3, 3), (12, 6), (13, 9), (15, 7)
PALETTE = ["#080808", "#281e1e", "#c82828"]


@pytest.fixture
def scene(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    image = np.zeros((28, 24, 4), dtype=np.uint8)
    image[7:23, 6:18] = RED
    image[7:23, [6, 17]] = image[[7, 22], 6:18] = INK
    image[DOT] = image[GAP] = RED
    image[EYE_CELL] = EYE
    image[DOUBLE] = INK
    spec = {
        "stageId": "03-clean", "cleanupReview": True, "palette": PALETTE,
        "width": 24, "height": 28, "characterHeight": 16, "cells": None, "outline": "darkest", "fit": "stand",
    }

    def run(selection=None, **overrides):
        Image.fromarray(image).save(tmp_path / "input.png")
        (tmp_path / "input.json").write_text(json.dumps({**spec, **overrides}))
        path = tmp_path / "cleanup-selection.json"
        if selection is None:
            path.unlink(missing_ok=True)
        else:
            path.write_text(json.dumps(selection))
        stage.main(tmp_path)
        return (
            np.asarray(Image.open(tmp_path / "result.png").convert("RGBA")),
            json.loads((tmp_path / "cleanup-plan.json").read_text()),
            json.loads((tmp_path / "checks.json").read_text()),
        )

    return image, run


def find_option(plan, rule, cell):
    y, x = cell
    for group in plan["candidates"]:
        for option in group["options"]:
            spans = [int(value) for value in option["cells"].split(",")]
            if option["rule"] == rule and any(row == y and start <= x < start + width
                                               for start, row, width in zip(spans[::3], spans[1::3], spans[2::3])):
                return group["id"], option["id"]
    return None


def test_candidates_leave_the_picture_untouched_until_selected(scene):
    image, run = scene
    before, plan, checks = run()
    assert np.array_equal(before, image)
    assert plan == run()[1]
    assert plan["outline"] == {"color": "#281e1e", "darkest": "#080808"}
    assert not any(checks["cleaned"].values())
    assert find_option(plan, "dots", DOT)
    assert find_option(plan, "outline", DOUBLE)
    assert find_option(plan, "closedInside", GAP)


def test_applies_only_safe_choices_without_filling_air(scene):
    image, run = scene
    _, plan, _ = run()
    picks = dict(find_option(plan, rule, cell) for rule, cell in [("dots", DOT), ("closedInside", GAP)])
    after, _, checks = run({"outline": True, "options": picks})
    assert not np.any((image[..., 3] == 0) & (after[..., 3] > 0))
    assert after[DOT][3] == 0
    assert tuple(after[GAP]) == INK
    assert tuple(after[EYE_CELL]) == EYE
    assert checks["cleaned"]["dots"] == checks["cleaned"]["closedInside"] == 1
    assert np.count_nonzero(np.any(after != image, axis=2)) == 2
    assert np.array_equal(run({"outline": False, "options": {}})[0], image)


def test_protected_ranges_and_disabled_rules(scene):
    image, run = scene
    _, plan, _ = run(skip=["outlineCleanup"], cells=[{"x": DOT[1], "y": DOT[0]}], dither=[[DOT[1], DOT[0]]])
    assert plan["outline"] is None
    assert not plan["candidates"]
    _, plan, _ = run(skip=["stray"])
    assert find_option(plan, "dots", DOT) is None
    _, plan, _ = run()
    group, option = find_option(plan, "closedInside", GAP)
    with pytest.raises(ValueError):
        run({"outline": False, "options": {group: option}})
    with pytest.raises(ValueError):
        run({"outline": True, "options": {group: "forged"}})
    assert tuple(image[DOT]) == RED


def test_apply_in_range_preserves_outside_and_dither(scene):
    image, run = scene
    marked = [{"x": x, "y": y} for y, x in (DOT, DOUBLE)]
    dither = [[DOUBLE[1], DOUBLE[0]]]
    _, plan, _ = run(cells=marked, dither=dither)
    assert find_option(plan, "closedInside", GAP) is None
    assert find_option(plan, "outline", DOUBLE) is None
    group, option = find_option(plan, "dots", DOT)
    after, _, checks = run({"outline": False, "options": {group: option}}, cells=marked, dither=dither)
    assert checks["cleaned"]["dots"] == 1
    assert after[DOT][3] == 0
    assert np.argwhere(np.any(after != image, axis=2)).tolist() == [list(DOT)]
    assert np.count_nonzero((image[..., 3] == 0) & (after[..., 3] > 0)) == 0


def test_alternative_without_outline_does_not_fill_air(scene):
    image, run = scene
    light_red, dark_red = (225, 65, 65, 255), (176, 32, 32, 255)
    speck = (16, 12)
    image[8:11, 8:11] = light_red
    image[17:20, 10:13] = dark_red
    image[speck] = light_red
    palette = [*PALETTE, "#e14141", "#b02020"]
    _, plan, _ = run(palette=palette)
    group, primary = find_option(plan, "specks", speck)
    candidate = next(candidate for candidate in plan["candidates"] if candidate["id"] == group)
    alternative = next(option for option in candidate["options"] if option["id"] != primary and option["rule"] == "specks")
    assert not alternative["requiresOutline"]
    assert alternative["color"] == "#b02020"
    after, _, checks = run({"outline": False, "options": {group: alternative["id"]}}, palette=palette)
    assert checks["cleaned"]["specks"] == 1
    assert tuple(after[speck]) == dark_red
    assert np.argwhere(np.any(after != image, axis=2)).tolist() == [list(speck)]
    assert np.count_nonzero((image[..., 3] == 0) & (after[..., 3] > 0)) == 0
