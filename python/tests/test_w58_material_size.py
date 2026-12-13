"""W58: a material design without crisp pixel cells (an image_gen swatch) fails 02's grid search; with the 그림 칸 크기
picked (`logicalSize`) 02 shrinks it to that size and goes on to the tile and the swatch.

The swatch is painted here, smooth and noisy like image_gen's, so nothing outside this checkout is needed.
"""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image

TOOLS = Path(__file__).resolve().parents[1]
MATERIAL = {"kind": "material", "material": {"tileSize": 16, "view": "side", "repeat": "both", "variants": 1}}


def smooth_swatch(size=1254, seed=7):
    """Bricks with mortar lines, scaled up smoothly and with noise: no grid of flat cells anywhere."""
    rng = np.random.default_rng(seed)
    small = np.zeros((40, 40, 3), np.uint8)
    small[...] = (120, 105, 90)
    small[::5] = (60, 70, 50)
    for row in range(0, 40, 5):
        shift = 0 if row % 10 == 0 else 4
        small[row:row + 5, shift::8] = (60, 70, 50)
    small = (small.astype(int) + rng.integers(-20, 20, small.shape)).clip(0, 255).astype(np.uint8)
    big = np.asarray(Image.fromarray(small).resize((size, size), Image.Resampling.BICUBIC)).astype(int)
    big = (big + rng.integers(-12, 12, big.shape)).clip(0, 255).astype(np.uint8)
    return np.dstack([big, np.full((size, size), 255, np.uint8)])


class MaterialSize(unittest.TestCase):
    def setUp(self):
        self.work = Path(tempfile.mkdtemp())

    def tearDown(self):
        shutil.rmtree(self.work)

    def stage(self, source, **spec):
        Image.fromarray(source).save(self.work / "input.png")
        base = {"stageId": "02-pixel", "fromDesign": True, "check": False, "cells": None, "maxColors": 32, "palette": None,
                "characterHeight": 16, "width": 16, "height": 16, "fit": "tile", "kindSpec": MATERIAL}
        (self.work / "input.json").write_text(json.dumps({**base, **spec}), encoding="utf-8")
        process = subprocess.run([sys.executable, "-B", str(TOOLS / "stage.py"), str(self.work)],
                                 capture_output=True, text=True, check=False)
        report = json.loads((self.work / ("checks.json" if process.returncode == 0 else "failure.json")).read_text(encoding="utf-8"))
        return process.returncode, report

    def test_the_grid_search_fails_and_says_to_pick_the_size(self):
        code, report = self.stage(smooth_swatch())
        self.assertNotEqual(code, 0)
        self.assertIn("그림 칸 크기", json.dumps(report, ensure_ascii=False))

    def test_a_picked_size_makes_the_tile_and_the_swatch(self):
        for size, swatch in ((64, 32), (32, 32)):
            with self.subTest(size=size):
                code, report = self.stage(smooth_swatch(), logicalSize={"width": size, "height": size})
                self.assertEqual(code, 0, report)
                self.assertTrue(all(row["ok"] for row in report["checks"] if row["level"] == "block"), report["checks"])
                result = np.asarray(Image.open(self.work / "result.png"))
                self.assertEqual(result.shape[:2], (16, 16))
                self.assertTrue((result[..., 3] == 255).all())
                self.assertEqual(np.asarray(Image.open(self.work / "swatch.png")).shape[:2], (swatch, swatch))

    def test_a_size_bigger_than_the_design_is_refused(self):
        code, report = self.stage(smooth_swatch(200), logicalSize={"width": 256, "height": 256})
        self.assertNotEqual(code, 0)
        self.assertIn("원본", json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    unittest.main()
