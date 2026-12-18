"""python/stage.py runs the tile kinds' fit, palette and checks on game-workbench's example pictures (M6b).

Skipped when game-workbench's sprite-lab examples are not beside this checkout (`AIXEL_GW_MAKE` names another
tools/make).
"""
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image

TOOLS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOLS))
GW = Path(os.environ.get("AIXEL_GW_MAKE") or TOOLS.parents[1] / "game-workbench" / "tools" / "make")
EXAMPLES = GW.parents[1] / "examples" / "sprite-lab" / "art" / "make"
STONE, CAVE = EXAMPLES / "draft_cave_stone", EXAMPLES / "draft_cave_tiles"
WALL = {"view": "quarter", "tileSize": 32, "height": 2, "layout": 6}
WALL_COLORS = ["#a0a0a0", "#808080", "#606060", "#3c2d28", "#966e50"]

from kinds_prop import run as finish_prop  # noqa: E402
from kinds_wall import (  # noqa: E402
    TOP_SAMPLE_ROOMS, alpha_marks, extract, normalize, render_top_rooms, run as finish_wall,
    top_room_cells, top_room_role, top_seam_issues,
)
from pixel import load_rgba, to_palette  # noqa: E402
from stage import Skips, tile_inspect  # noqa: E402
from tile_quality import wall_brightness  # noqa: E402
from wall_geometry import TOP_ORIGINALS, TOP_RULES, block, faces, slots  # noqa: E402


def spec_of(folder):
    return json.loads((folder / "spec.json").read_text(encoding="utf-8"))


def wall_logical(mortar_shift=0):
    """game-workbench test_wall `sample` in palette colours, with mortar rows (shifted on piece 3) for the seams."""
    (width, height), boxes = slots(WALL)
    sheet = np.zeros((height, width, 4), np.uint8)
    _, solid = faces(32, 64)
    for i, (x, y) in enumerate(boxes):
        piece = np.array(block(32, 64))
        for yy, xx in np.argwhere(solid):
            if yy > 16:
                piece[yy, xx, :3] = (60, 45, 40) if (yy - (mortar_shift if i == 2 else 0)) % 8 < 2 else (150, 110, 80)
        sheet[y:y + len(piece), x:x + 32] = piece
    return to_palette(sheet, WALL_COLORS)


def top_wall_logical(size, front_height, cap_height):
    settings = {"view": "top-down", "tileSize": size, "frontHeight": front_height, "capHeight": cap_height}
    (width, height), boxes = slots(settings)
    sheet = np.zeros((height, width, 4), dtype=np.uint8)
    for i, (x, y) in enumerate(boxes):
        if i in (0, 3, 5):
            sheet[y:y + cap_height, x:x + size] = (160, 160, 160, 255)
            sheet[y + cap_height:y + size * front_height, x:x + size] = (96, 96, 96, 255)
        else:
            y += size * (front_height - 1)
            sheet[y:y + size, x:x + size] = (160, 160, 160, 255)
    return settings, sheet, boxes


class TopDoorChecks(unittest.TestCase):
    def test_pixel_finish_blocks_door_anchor_and_size(self):
        with tempfile.TemporaryDirectory() as temp:
            work = Path(temp)
            prop = {"view": "top-down", "exitFrame": True, "footprint": [1, 1], "tileSize": 33, "heightAllowance": 1}
            spec = {"prop": prop, "criteria": {"outline": "none", "palette": {"colors": WALL_COLORS}}}
            for anchor, height, anchor_ok, size_ok in (
                ([0, 0], 66, False, True), ([16.5, 66], 66, False, True), ([16, 66], 66, True, True),
                ([16, 99], 99, False, False),
            ):
                image = Image.new("RGBA", (33, height))
                image.putpixel((16, height - 2), (160, 160, 160, 255))
                image.save(work / "picture.png")
                checks, _ = finish_prop(work, spec, {"anchor": anchor}, lambda *_: None)
                rows = {row["id"]: row for row in checks}
                self.assertEqual(rows["exitFrameAnchor"]["ok"], anchor_ok)
                self.assertEqual(rows["exitFrameSize"]["ok"], size_ok)
                self.assertIn(f"[16, {height}]", rows["exitFrameAnchor"]["text"])
                self.assertEqual(rows["exitFrameSize"]["level"], "block")


class TileWallChecks(unittest.TestCase):
    def test_quarter_wall_atlas_bytes_stay_unchanged(self):
        with tempfile.TemporaryDirectory() as temp:
            work = Path(temp)
            out = work / "out"
            out.mkdir()
            Image.fromarray(wall_logical()).save(work / "picture.png")
            spec = {"wall": WALL, "criteria": {"palette": {"colors": WALL_COLORS}}}
            finish_wall(work, spec, {}, lambda *_: None)
            # Compare bytes from ba9f51db using this same picture and Pillow 13.
            self.assertEqual(sha256((out / "walls.png").read_bytes()).hexdigest(),
                             "e15ca7dac31db7b9de3e260d78d07cd70b09713d179debddb5ee3665cd5f87b8")
            self.assertEqual(sha256((out / "walls-low.png").read_bytes()).hexdigest(),
                             "a639f69d757c711577d79fe88f899c061b27d342eb8325657025c3e13d898a20")

    def test_top_wall_fit_alpha_and_cut(self):
        for front_height in (1, 2):
            with self.subTest(front_height=front_height), tempfile.TemporaryDirectory() as temp:
                settings, sheet, boxes = top_wall_logical(16, front_height, 6)
                height, width = sheet.shape[:2]
                self.assertEqual((width, height, len(boxes)), (144, (2 * front_height + 3) * 16, 7))
                self.assertFalse(alpha_marks(sheet, settings).any())
                cx, cy = boxes[3]
                quadrant = (slice(cy + 16 * front_height - 8, cy + 16 * front_height), slice(cx + 8, cx + 16))
                cut = sheet.copy()
                cut[quadrant] = 0
                self.assertEqual(int(alpha_marks(cut, settings).sum()), 64)
                source = np.repeat(np.repeat(sheet, 3, axis=0), 3, axis=1)
                source[source[..., 3] == 0] = (250, 0, 250, 255)
                fitted = normalize(source, settings, WALL_COLORS)
                self.assertTrue(fitted["ok"], fitted["checks"])
                np.testing.assert_array_equal(fitted["placed"], sheet)

                x, y = boxes[0]
                bad = sheet.copy()
                bad[y + 2, x + 2, 3] = 128
                bad[0, 0, 3] = 255
                self.assertEqual(np.argwhere(alpha_marks(bad, settings)).tolist(), [[0, 0], [y + 2, x + 2]])
                if front_height == 2:
                    x, y = boxes[1]
                    bad[y, x] = (160, 160, 160, 255)
                    self.assertTrue(alpha_marks(bad, settings)[y, x])

                work = Path(temp)
                (work / "out").mkdir()
                previews = {}
                def review(name, label, image):
                    previews[name] = (label, image)

                spec = {"wall": settings, "criteria": {"palette": {"colors": WALL_COLORS}}}
                Image.fromarray(bad).save(work / "picture.png")
                checks, result = finish_wall(work, spec, {}, review)
                self.assertFalse(next(row for row in checks if row["id"] == "alpha")["ok"])
                self.assertFalse(result)
                Image.fromarray(sheet).save(work / "picture.png")
                checks, result = finish_wall(work, spec, {}, review)
                self.assertTrue(all(row["ok"] for row in checks))
                self.assertEqual(result["wall"]["high"], "walls.png")
                self.assertNotIn("low", result["wall"])
                self.assertEqual([file.name for file in (work / "out").iterdir()], ["walls.png"])
                strip = load_rgba(work / "out/walls.png")
                self.assertEqual(strip.shape, (16 * front_height, 112, 4))
                self.assertEqual(int(strip[0, 16, 3]), 255 if front_height == 1 else 0)
                self.assertTrue((strip[-16:, :, 3] == 255).all())
                self.assertEqual(previews["room.png"][1].size, (336, (7 + front_height) * 16))
                preview = np.asarray(previews["room.png"][1])
                self.assertTrue(((preview[..., 0] > 160) & (preview[..., 1] > 160) & (preview[..., 2] < 160)).any())
                required = set(TOP_RULES["pieces"][:TOP_RULES["required"]])
                seen = set()
                for i, sample in enumerate(TOP_SAMPLE_ROOMS):
                    cells, _ = top_room_cells(sample)
                    for (x, y), (role, substitute) in cells.items():
                        if not substitute:
                            seen.add(role)
                        if role.startswith(("outer-", "inner-")):
                            px, py = (1 + 10 * i + x) * 16, (front_height + y) * 16
                            corner = preview[py:py + 16, px:px + 16]
                            self.assertTrue(np.isin(corner[..., 0], [96, 160]).all(), (role, x, y))

                self.assertEqual(seen, required)

    def test_top_wall_seams_at_both_heights(self):
        for front_height in (1, 2):
            with self.subTest(front_height=front_height), tempfile.TemporaryDirectory() as temp:
                settings, sheet, boxes = top_wall_logical(32, front_height, 12)
                work = Path(temp)
                (work / "out").mkdir()
                spec = {"wall": settings, "criteria": {"palette": {"colors": WALL_COLORS + ["#404040"]}}}
                for directions in ((), ("x",), ("y",)):
                    image = sheet.copy()
                    if "x" in directions:
                        x, y = boxes[0]
                        image[y:y + 12, x, :3] = 64
                    if "y" in directions:
                        x, y = boxes[2]
                        image[y + (front_height - 1) * 32, x:x + 32, :3] = 64
                    Image.fromarray(image).save(work / "picture.png")
                    checks, result = finish_wall(work, spec, {}, lambda *_: None)
                    seams = result["wall"]["seams"]
                    self.assertGreater(seams["pairs"], 0)
                    seam_check = next(row for row in checks if row["id"] == "seams")
                    self.assertEqual(seam_check["ok"], not directions)
                    self.assertEqual(seam_check["level"], "block")
                    self.assertEqual({issue["direction"] for issue in seams["issues"]}, set(directions))

    def test_top_wall_seam_detects_a_short_run_on_a_wide_contact(self):
        for front_height in (1, 2):
            with self.subTest(front_height=front_height):
                settings, sheet, boxes = top_wall_logical(16, front_height, 6)
                x, y = boxes[TOP_ORIGINALS.index("outer-top-left")]
                edge = x + 15
                start = y + 16 * front_height - (5 if front_height == 1 else 11)
                sheet[start, edge, :3] = 64
                self.assertEqual(top_seam_issues(extract(sheet, settings), settings)[0], [])
                sheet[start:y + 16 * front_height, edge, :3] = 64
                issues, _ = top_seam_issues(extract(sheet, settings), settings)
                self.assertTrue(any(issue["direction"] == "x" and issue["type"] == "face"
                                    and "outer-top-left" in issue["pieces"] for issue in issues), issues)

    def test_top_wall_seams_cover_every_required_role(self):
        required = TOP_RULES["pieces"][:TOP_RULES["required"]]
        for front_height in (1, 2):
            settings, sheet, _ = top_wall_logical(16, front_height, 6)
            pieces = extract(sheet, settings)
            for role in required:
                with self.subTest(front_height=front_height, role=role):
                    original = TOP_RULES["mirrors"].get(role, role)
                    i = TOP_ORIGINALS.index(original)
                    start = 0 if role in TOP_RULES["raised"] else (front_height - 1) * 16
                    affected = set()
                    for row, col in ((start, slice(None)), (-1, slice(None)),
                                     (slice(start, None), 0), (slice(start, None), -1)):
                        changed = pieces.copy()
                        changed[i] = pieces[i].copy()
                        changed[i][row, col, :3] = 64
                        issues, _ = top_seam_issues(changed, settings)
                        affected.update(piece for issue in issues for piece in issue["pieces"])
                    self.assertIn(role, affected)

    def test_top_wall_room_shows_newly_filled_inner_top_corners(self):
        for front_height in (1, 2):
            with self.subTest(front_height=front_height):
                settings, sheet, boxes = top_wall_logical(16, front_height, 6)
                x, y = boxes[TOP_ORIGINALS.index("inner-top-left")]
                sheet[y + 16 * front_height - 4:y + 16 * front_height, x + 12:x + 16, :3] = 64
                preview = np.asarray(render_top_rooms(extract(sheet, settings), settings))
                patch_offsets = {"inner-top-left": 12, "inner-top-right": 0}
                seen = set()
                for i, sample in enumerate(TOP_SAMPLE_ROOMS):
                    cells, _ = top_room_cells(sample)
                    for (cell_x, cell_y), (role, _) in cells.items():
                        if role in patch_offsets:
                            px = (1 + 10 * i + cell_x) * 16 + patch_offsets[role]
                            py = (front_height + cell_y + 1) * 16 - 4
                            self.assertTrue((preview[py:py + 4, px:px + 4, 0] == 64).all(), role)
                            seen.add(role)
                self.assertEqual(seen, set(patch_offsets))

    def test_top_wall_brightness_uses_configured_six_pixel_cap(self):
        settings, sheet, boxes = top_wall_logical(32, 1, 6)
        x, y = boxes[0]
        sheet[y + 6:y + 32, x:x + 32, :3] = 64
        marks = wall_brightness(sheet, settings)
        self.assertTrue(marks[y + 6:y + 32, x:x + 32].all())
        self.assertFalse(marks[:y + 6].any())
        self.assertEqual(int(marks.sum()), 26 * 32)

    def test_top_wall_room_corner_and_substitution(self):
        walls = {(1, 0), (1, 1), (0, 1)}
        self.assertEqual(top_room_role(0, 0, walls, {(1, 1)}), ("outer-top-left", ""))
        self.assertEqual(top_room_role(0, 0, walls, set()), ("inner-bottom-right", ""))
        walls.add((-1, 0))
        self.assertEqual(top_room_role(0, 0, walls, set()), ("top", "T"))
        walls.add((0, -1))
        self.assertEqual(top_room_role(0, 0, walls, set()), ("top", "+"))

    def test_wall_brightness_is_a_notice_and_a_missing_pixel_blocks(self):
        for layout in (6, 10):
            with self.subTest(layout=layout):
                settings = {**WALL, "layout": layout}
                (width, height), boxes = slots(settings)
                sheet = np.zeros((height, width, 4), dtype=np.uint8)
                piece = np.array(block(32, 64))
                for x, y in boxes:
                    sheet[y:y + len(piece), x:x + 32] = piece
                x, y = boxes[-1]
                left = (piece[..., 0] == 128)
                sheet[y:y + len(piece), x:x + 32][left, :3] = 134
                spec = {"fit": "wall", "kindSpec": {"wall": settings}, "width": width, "height": height}
                colors = WALL_COLORS + ["#868686"]
                rows = {row["id"]: row for row in tile_inspect(sheet, spec, colors, Skips())}
                self.assertTrue(all(row["ok"] for row in rows.values() if row["level"] == "block"))
                brightness = rows["wallBrightness"]
                self.assertEqual(brightness["level"], "notice")
                self.assertTrue(all(box["x"] >= x and box["y"] >= y for box in brightness["areas"]))
                missing = {"x": x + 7, "y": y + 24}
                sheet[missing["y"], missing["x"]] = 0
                alpha = next(row for row in tile_inspect(sheet, spec, colors, Skips()) if row["id"] == "alpha")
                self.assertEqual((alpha["ok"], alpha["level"], alpha["cells"]), (False, "block", [missing]))


@unittest.skipUnless(STONE.is_dir(), "game-workbench examples not found")
class StageTileFits(unittest.TestCase):
    """python/stage.py with `fit` tile, island or wall: the kind's 02 fit, 03 palette only, kind checks."""

    def setUp(self):
        self.work = Path(tempfile.mkdtemp())

    def tearDown(self):
        shutil.rmtree(self.work)

    def stage(self, source, **spec):
        Image.fromarray(source).save(self.work / "input.png")
        base = {"stageId": "02-pixel", "fromDesign": True, "check": False, "cells": None, "maxColors": 16,
                "characterHeight": spec["height"]}
        (self.work / "input.json").write_text(json.dumps({**base, **spec}), encoding="utf-8")
        process = subprocess.run([sys.executable, "-B", str(TOOLS / "stage.py"), str(self.work)],
                                 capture_output=True, text=True, check=False)
        report = json.loads((self.work / ("checks.json" if process.returncode == 0 else "failure.json")).read_text(encoding="utf-8"))
        return process.returncode, report

    def test_material_02_writes_the_swatch_and_no_outline_checks(self):
        material = spec_of(STONE)
        colors = material["criteria"]["palette"]["colors"]
        code, report = self.stage(load_rgba(STONE / "01-design/design-v2.png"), width=16, height=16, palette=colors,
                                  fit="tile", kindSpec={"kind": "material", "material": material["material"]})
        self.assertEqual(code, 0, report)
        palette_matches = [row for row in report["checks"] if row["id"].startswith("paletteMatch-")]
        self.assertTrue(palette_matches)
        self.assertTrue(all(row["level"] == "notice" for row in palette_matches))
        repeat = [row for row in report["checks"] if row["id"] == "tileRepeatMark"]
        self.assertTrue(all(row["level"] == "notice" and row["areas"] for row in repeat))
        other_checks = [row for row in report["checks"] if row not in palette_matches + repeat]
        self.assertEqual({row["id"] for row in other_checks}, {"body", "canvas", "palette", "alpha"})
        self.assertTrue(all(row["ok"] for row in other_checks))
        self.assertEqual(load_rgba(self.work / "swatch.png").shape, (32, 32, 4))

    def test_03_maps_to_the_palette_only(self):
        colors = WALL_COLORS
        sheet = wall_logical()
        sheet[sheet[..., 3] > 0, :3] += 1  # off-palette by one step everywhere
        (width, height), _ = slots(WALL)
        code, report = self.stage(sheet, stageId="03-clean", fromDesign=False, width=width, height=height,
                                  palette=colors, fit="wall", kindSpec={"kind": "wall", "wall": WALL})
        self.assertEqual(code, 0, report)
        np.testing.assert_array_equal(load_rgba(self.work / "result.png"), wall_logical())
        self.assertEqual(report["proposals"], [])
        self.assertNotIn("outlineClumps", {row["id"] for row in report["checks"]})

    def test_check_finds_a_hole_in_a_material(self):
        material = spec_of(STONE)
        picture = load_rgba(STONE / "04-touch/base.png")
        picture[3, 4] = 0
        code, report = self.stage(picture, stageId="04-touch", fromDesign=False, check=True, width=16, height=16,
                                  palette=material["criteria"]["palette"]["colors"], fit="tile",
                                  kindSpec={"kind": "material", "material": material["material"]})
        self.assertEqual(code, 0, report)
        alpha = next(row for row in report["checks"] if row["id"] == "alpha")
        self.assertEqual((alpha["ok"], alpha["level"], alpha["cells"]), (False, "block", [{"x": 4, "y": 3}]))

    def test_a_design_off_the_frame_fails_as_design(self):
        code, report = self.stage(np.zeros((40, 40, 4), np.uint8) + 255, width=16, height=16, palette=None,
                                  fit="island", kindSpec={"kind": "tileset", "tileset": {**spec_of(CAVE)["tileset"]}})
        self.assertEqual(code, 1)
        self.assertEqual(report["cause"], "design")


if __name__ == "__main__":
    unittest.main()
