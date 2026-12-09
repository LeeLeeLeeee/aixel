import json
from pathlib import Path

import numpy as np
from PIL import Image

DARK, RED = (40, 30, 30, 255), (200, 40, 40, 255)
DOT = (6, 4)  # (y, x): a lone dot well clear of the body


def run_clean(monkeypatch, tmp_path, skip):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    image = np.zeros((32, 24, 4), dtype=np.uint8)
    image[12:30, 8:16] = RED
    image[12:30, 8] = image[12:30, 15] = image[29, 8:16] = image[12, 8:16] = DARK
    image[DOT] = RED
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
