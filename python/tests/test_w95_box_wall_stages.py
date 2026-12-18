"""W95 ②: the box wall through the stage tools (stage.py 02–04, kinds.py 05), as the app runs them."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

PYTHON = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PYTHON))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import box_wall
from test_w95_box_wall import blue_stone, ground

T = 16


def opaque(rgb):
    return np.dstack([rgb, np.full(rgb.shape[:2], 255, np.uint8)])


def hex_rgba(color):
    return [int(color[i:i + 2], 16) for i in (1, 3, 5)] + [255]


class Tools(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def stage(self, name, picture, **spec):
        """Runs stage.py on `picture`; returns (exit code, checks.json or None, result picture or None)."""
        folder = self.root / name
        folder.mkdir()
        Image.fromarray(picture).save(folder / "input.png")
        (folder / "input.json").write_text(json.dumps({
            "width": 12 * T, "height": 4 * T, "characterHeight": 4 * T, "maxColors": 32, "widen": False, "check": False,
            "palette": None, "outline": "darkest", "fromDesign": False, "fromScene": False, "cells": None, "reason": None,
            "inputs": [], "fit": "box-wall", "skip": [], "requiredColors": [],
            "kindSpec": {"kind": "wall", "wall": {"view": "top-down", "shape": "box", "tileSize": T}}, **spec,
        }))
        run = subprocess.run([sys.executable, "-B", str(PYTHON / "stage.py"), str(folder)], capture_output=True, text=True)
        report = json.loads((folder / "checks.json").read_text()) if (folder / "checks.json").exists() else None
        result = np.asarray(Image.open(folder / "result.png").convert("RGBA")) if (folder / "result.png").exists() else None
        return run, report, result

    def finish(self, name, picture, colors, floor=None, args=None):
        """Runs kinds.py mode `wall`; returns (result.json, checks by id, the out folder)."""
        folder = self.root / name
        folder.mkdir()
        Image.fromarray(picture).save(folder / "picture.png")
        if floor is not None:
            Image.fromarray(floor).save(folder / "floor.png")
        (folder / "in.json").write_text(json.dumps({
            "mode": "wall", "sourceHash": "x", "args": args or {},
            "spec": {"kind": "wall", "char": "walls", "wall": {"view": "top-down", "shape": "box", "tileSize": T},
                     "criteria": {"palette": {"colors": colors}}},
        }))
        subprocess.run([sys.executable, "-B", str(PYTHON / "kinds.py"), str(folder)], capture_output=True, text=True, check=True)
        out = folder / "out"
        checks = json.loads((out / "checks.json").read_text())
        checks = checks["checks"] if isinstance(checks, dict) else checks
        return json.loads((out / "result.json").read_text()), {row["id"]: row for row in checks}, out

    def cleaned(self):
        """The atlas after 02 and 03, with the palette 02 suggested."""
        material = opaque(blue_stone())
        _, report, composed = self.stage("pixel", material, stageId="02-pixel", fromDesign=True)
        _, _, clean = self.stage("clean", composed, stageId="03-clean", palette=report["palette"])
        return material, report, composed, clean


class PixelStageTest(Tools):
    def test_02_composes_the_atlas_in_the_materials_own_colours_and_leaves_the_palette_to_03(self):
        material, report, composed, clean = self.cleaned()
        self.assertTrue(np.array_equal(composed, box_wall.atlas(box_wall.compose(material, T))))
        rows = {row["id"]: row for row in report["checks"]}
        self.assertNotIn("palette", rows)
        self.assertGreater(len(np.unique(composed.reshape(-1, 4), axis=0)), len(report["palette"]))
        for name in ("canvas", "alpha", "materialOpaque", "materialRepeat", "materialTexture"):
            self.assertEqual((rows[name]["ok"], rows[name]["level"]), (True, "block"), name)
        # The light and join checks 05 blocks on are told early, as notices.
        for name in ("boxLight", "boxFaces", "boxRim", "boxSeams"):
            self.assertEqual((rows[name]["ok"], rows[name]["level"]), (True, "notice"), name)
        # The suggested colours come from the composed atlas, so the darkened faces are among them.
        _, after, _ = self.stage("clean-again", composed, stageId="03-clean", palette=report["palette"])
        rows = {row["id"]: row for row in after["checks"]}
        self.assertTrue(rows["palette"]["ok"])
        self.assertTrue(rows["boxFaces"]["ok"])
        self.assertLessEqual(len(np.unique(clean.reshape(-1, 4), axis=0)), len(report["palette"]))

    def test_a_game_palette_is_the_target_of_03_not_of_02(self):
        material = opaque(blue_stone())
        palette = ["#101828", "#1c2a4e", "#2f4a78", "#466eaa", "#5c86c0", "#86a8d8", "#b8cce8"]
        _, report, composed = self.stage("pixel", material, stageId="02-pixel", fromDesign=True, palette=palette)
        self.assertEqual(report["palette"], palette)
        self.assertTrue(np.array_equal(composed, box_wall.atlas(box_wall.compose(material, T))))
        _, _, clean = self.stage("clean", composed, stageId="03-clean", palette=palette)
        used = {tuple(pixel) for pixel in clean.reshape(-1, 4)}
        self.assertLessEqual(used, {tuple(hex_rgba(color)) for color in palette})

    def test_every_variant_of_a_material_reaches_the_atlas(self):
        # Three finished tiles of different colours side by side, as the app joins a material's variants (5-3).
        rng = np.random.default_rng(3)
        tiles = [np.clip(np.array(base) + rng.integers(-14, 15, (T, T, 1)), 0, 255).astype(np.uint8)
                 for base in ((170, 70, 60), (70, 150, 80), (70, 90, 180))]
        _, report, composed = self.stage("pixel", opaque(np.concatenate(tiles, axis=1)), stageId="02-pixel", fromDesign=True)
        self.assertIsNotNone(composed, report)
        top = composed[:, :T, :3].reshape(4, T * T, 3).mean(axis=1)
        strongest = {int(row.argmax()) for row in top}
        self.assertEqual(strongest, {0, 1, 2})

    def test_a_material_that_cannot_be_a_wall_stops_at_the_design(self):
        clear = opaque(blue_stone())
        clear[:8, :8, 3] = 0
        run, _, composed = self.stage("clear", clear, stageId="02-pixel", fromDesign=True)
        self.assertEqual(run.returncode, 1)
        self.assertIsNone(composed)
        failure = json.loads((self.root / "clear" / "failure.json").read_text())
        self.assertEqual(failure["cause"], "design")
        self.assertIn("투명한 칸 64개", failure["reason"])
        self.assertIn("디자인 단계", failure["next"])

    def test_04_check_marks_the_edge_lines_of_a_join_painted_over(self):
        _, report, _, clean = self.cleaned()
        painted = clean.copy()
        painted[0:T, T - 1] = hex_rgba(report["palette"][0])
        _, checked, _ = self.stage("touch", painted, stageId="04-touch", check=True, palette=report["palette"])
        seams = {row["id"]: row for row in checked["checks"]}["boxSeams"]
        self.assertEqual((seams["ok"], seams["level"]), (False, "notice"))
        marks = seams.get("areas") or [{"x": x, "y": y, "width": 1, "height": 1} for x, y in seams["cells"]]
        self.assertTrue(any(mark["x"] <= T - 1 < mark["x"] + mark["width"] and mark["y"] < T for mark in marks))
        self.assertIn("top", seams["text"])


class FinishStageTest(Tools):
    def test_05_writes_the_pieces_the_shade_and_one_picture_of_both_sample_rooms(self):
        _, report, _, clean = self.cleaned()
        result, checks, out = self.finish("finish", clean, report["palette"], ground(T, (120, 96, 70)))
        self.assertEqual(result["wall"], {"high": "walls.png", "shade": "shade.png"})
        self.assertTrue(np.array_equal(np.asarray(Image.open(out / "walls.png").convert("RGBA")), clean))
        shade = np.asarray(Image.open(out / "shade.png").convert("RGBA"))
        self.assertEqual(shade.shape[:2], (T, 4 * T))
        self.assertTrue(np.array_equal(shade, box_wall.shade_atlas(box_wall.shade_pieces(T))))
        self.assertEqual([row["file"] for row in result["review"]], ["review/room.png"])
        self.assertIn("견본 방", result["review"][0]["label"])
        for name in ("palette", "boxLight", "boxFaces", "boxRim", "boxSeams", "boxFloor", "boxFoot"):
            self.assertEqual((checks[name]["ok"], checks[name]["level"]), (True, "block"), name)

    def test_without_a_floor_the_floor_checks_say_they_were_not_made(self):
        _, report, _, clean = self.cleaned()
        result, checks, _ = self.finish("finish", clean, report["palette"])
        self.assertEqual(result["wall"]["shade"], "shade.png")
        for name in ("boxFloor", "boxFoot"):
            self.assertEqual((checks[name]["ok"], checks[name]["level"]), (True, "notice"), name)
            self.assertIn("보지 않음", checks[name]["amount"] + checks[name]["text"])

    def test_a_colour_outside_the_palette_sends_the_person_back_to_touch(self):
        _, report, _, clean = self.cleaned()
        broken = clean.copy()
        broken[0:T, T - 1] = (255, 0, 255, 255)
        result, checks, out = self.finish("finish", broken, report["palette"])
        self.assertFalse(checks["palette"]["ok"])
        self.assertIn("04 손질", checks["palette"]["text"])
        self.assertIsNone(result.get("wall"))
        self.assertFalse((out / "walls.png").exists())

    def test_a_join_painted_over_fails_with_its_pieces_variants_and_edge_cells(self):
        _, report, _, clean = self.cleaned()
        painted = clean.copy()
        painted[0:T, T - 1] = hex_rgba(report["palette"][0])
        _, checks, _ = self.finish("finish", painted, report["palette"])
        seams = checks["boxSeams"]
        self.assertEqual((seams["ok"], seams["level"]), (False, "block"))
        self.assertRegex(seams["text"], r"top 1–\S+ 2")
        marks = seams.get("areas") or [{"x": x, "y": y, "width": 1, "height": 1} for x, y in seams["cells"]]
        self.assertTrue(marks)
        self.assertTrue(any(mark["x"] <= T - 1 < mark["x"] + mark["width"] for mark in marks))

    def test_room_only_draws_the_rooms_without_checks_or_pieces(self):
        _, report, _, clean = self.cleaned()
        result, checks, out = self.finish("room", clean, report["palette"], args={"roomOnly": True})
        self.assertEqual(checks, {})
        self.assertTrue((out / "review" / "room.png").exists())
        self.assertFalse((out / "walls.png").exists())


if __name__ == "__main__":
    unittest.main()
