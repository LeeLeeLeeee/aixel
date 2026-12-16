import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import kinds_wall
import pixel
from stage import StageFailure, fit_tile_design, preview_tile_palette
from tile_palette import preview
from wall_geometry import block, slots


class TilePaletteTest(unittest.TestCase):
    def test_previews_and_applies_a_selected_source_color(self):
        source = np.zeros((32, 32, 4), np.uint8)
        source[:, :16] = (35, 97, 221, 255)
        source[:, 16:] = (100, 98, 147, 255)
        base = ["#646293"]
        spec = {
            "fit": "tile", "palette": base, "maxColors": 18, "logicalSize": {"width": 32, "height": 32},
            "kindSpec": {"material": {"tileSize": 32, "view": "top-down", "repeat": "both", "variants": 1}},
        }
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder)
            review = preview_tile_palette(source, spec, work)
            self.assertEqual(review["changes"], [{"source": "#2361dd", "target": "#646293", "cells": 512}])
            self.assertEqual(review["suggestions"], ["#2361dd"])
            self.assertEqual(tuple(pixel.load_rgba(work / "after.png")[2, 2]), (100, 98, 147, 255))
            selected = {**spec, "reviewedPalette": base, "paletteAdditions": review["suggestions"]}
            preview_tile_palette(source, selected, work)
            result, colors, _ = fit_tile_design(source, selected, work)
            self.assertEqual(colors, ["#646293", "#2361dd"])
            self.assertEqual(spec["palette"], ["#646293"])
            np.testing.assert_array_equal(pixel.load_rgba(work / "after.png"), result["placed"])
            self.assertEqual(tuple(result["placed"][2, 2]), (35, 97, 221, 255))
            with self.assertRaisesRegex(ValueError, "팔레트가 바뀌었습니다"):
                fit_tile_design(source, {**selected, "palette": ["#000000"]}, work)

    def test_pinned_material_outside_blend_band_is_not_reviewed(self):
        source = np.full((16, 16, 4), (35, 97, 221, 255), np.uint8)
        pinned = np.full_like(source, (22, 56, 70, 255))
        band = np.zeros((16, 16), bool)
        band[8, 8] = True
        base = ["#646293"]
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder)
            review = preview(source, base, base, (pinned, band, None), work)
            self.assertFalse(review["changes"])
            self.assertEqual(tuple(pixel.load_rgba(work / "before.png")[0, 0]), tuple(pinned[0, 0]))
            self.assertEqual(tuple(pixel.load_rgba(work / "after.png")[0, 0]), tuple(pinned[0, 0]))


class WallProjectionTest(unittest.TestCase):
    def test_reversed_bottom_is_a_design_failure_and_an_inside_hole_is_repairable(self):
        wall = {"tileSize": 32, "view": "quarter", "height": 2, "layout": 6}
        (width, height), boxes = slots(wall)
        sheet = np.zeros((height, width, 4), np.uint8)
        piece = np.array(block(32, 64))
        for x, y in boxes:
            sheet[y:y + len(piece), x:x + 32] = piece
        x, y = boxes[2]
        spec = {"fit": "wall", "kindSpec": {"wall": wall}, "palette": ["#808080"], "maxColors": 18}
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder)
            hole = sheet.copy()
            hole[y + 35, x + 16] = 0
            _, _, repairable = fit_tile_design(hole, spec, work)
            self.assertTrue(repairable)

            reversed_corner = sheet.copy()
            reversed_corner[y + 58:y + len(piece), x + 10:x + 22] = 0
            review = preview_tile_palette(reversed_corner, spec, work)
            self.assertEqual((review["projection"]["x"], review["projection"]["y"]), (x, y))
            with self.assertRaises(StageFailure) as failed:
                fit_tile_design(reversed_corner, spec, work)
            self.assertEqual(failed.exception.report["code"], "frame-mismatch")
            self.assertTrue(failed.exception.report["picture"]["cells"])

            normal = kinds_wall.normalize(sheet, wall, spec["palette"])
            self.assertIsNone(normal["failure"])

            speckled = sheet.copy()
            bottom = y + len(piece) + 3
            speckled[bottom, x + 6:x + 9] = (128, 128, 128, 255)
            speckled[bottom, x + 23:x + 26] = (96, 96, 96, 255)
            review = preview_tile_palette(speckled, spec, work)
            self.assertIsNone(review["projection"])
            _, _, repairable = fit_tile_design(speckled, spec, work)
            self.assertTrue(repairable)
