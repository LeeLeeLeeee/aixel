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
from test_w95_box_wall import EARTH, PaletteTest, blue_stone, dark_earth, ground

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

    def stage(self, name, picture, *, floor=None, material=None, reference=None, size=T, **spec):
        """Runs stage.py on `picture`; returns (exit code, checks.json or None, result picture or None)."""
        folder = self.root / name
        folder.mkdir()
        Image.fromarray(picture).save(folder / "input.png")
        if floor is not None:
            Image.fromarray(floor).save(folder / "floor.png")
        if material is not None:
            Image.fromarray(material).save(folder / "box-material.png")
        if reference is not None:
            Image.fromarray(reference).save(folder / "box-reference.png")
        (folder / "input.json").write_text(json.dumps({
            "width": 12 * size, "height": 4 * size, "characterHeight": 4 * size, "maxColors": 32, "widen": False, "check": False,
            "palette": None, "outline": "darkest", "fromDesign": False, "fromScene": False, "cells": None, "reason": None,
            "inputs": [], "fit": "box-wall", "skip": [], "requiredColors": [], "boxFloor": floor is not None,
            "boxLines": spec.get("stageId") == "03-clean", "boxMaterial": material is not None,
            "boxReference": reference is not None,
            "kindSpec": {"kind": "wall", "wall": {"view": "top-down", "shape": "box", "tileSize": size}}, **spec,
        }))
        run = subprocess.run([sys.executable, "-B", str(PYTHON / "stage.py"), str(folder)], capture_output=True, text=True)
        report = json.loads((folder / "checks.json").read_text()) if (folder / "checks.json").exists() else None
        result = np.asarray(Image.open(folder / "result.png").convert("RGBA")) if (folder / "result.png").exists() else None
        return run, report, result

    def finish(self, name, picture, colors, floor=None, args=None, wall=None, *, material=None, reference=None):
        """Runs kinds.py mode `wall`; returns (result.json, checks by id, the out folder)."""
        folder = self.root / name
        folder.mkdir()
        Image.fromarray(picture).save(folder / "picture.png")
        if floor is not None:
            Image.fromarray(floor).save(folder / "floor.png")
        if material is not None:
            Image.fromarray(material).save(folder / "box-material.png")
        if reference is not None:
            Image.fromarray(reference).save(folder / "box-reference.png")
        (folder / "in.json").write_text(json.dumps({
            "mode": "wall", "sourceHash": "x", "args": args or {},
            "spec": {"kind": "wall", "char": "walls", "wall": wall or {"view": "top-down", "shape": "box", "tileSize": T},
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
        _, _, clean = self.stage("clean", composed, stageId="03-clean", palette=report["palette"], material=material,
                                  boxMaterialScale=report["boxMaterialScale"])
        return material, report, composed, clean


class PixelStageTest(Tools):
    def test_the_only_8px_rim_row_uses_the_material_family(self):
        size = 8
        stripe = ["#92772a", "#f05252", "#c06862", "#92772a", "#92772a", "#466233", "#50832a", "#92772a"]
        material = np.tile(np.array([hex_rgba(color) for color in stripe], np.uint8), (size, 4, 1))
        palette = ["#231b09", "#473715", "#654f1b", "#806326", "#d3776f", "#dbb23f"]
        _, pixel_report, raw = self.stage("pixel", material, stageId="02-pixel", fromDesign=True, size=size, palette=palette,
                                           boxMaterialTileSize=size)
        _, report, clean = self.stage("clean", raw, stageId="03-clean", size=size, palette=palette, material=material,
                                      boxMaterialScale=pixel_report["boxMaterialScale"])
        self.assertEqual(np.unique(clean[0, :size], axis=0).tolist(), [hex_rgba("#806326")])
        checks = {row["id"]: row for row in report["checks"]}
        for name in ("boxRim", "boxSeams"):
            self.assertTrue(checks[name]["ok"], name)

    def test_low_saturation_is_classified_before_the_foot_is_rounded(self):
        stripe = ["#625656", "#7e6d6d", "#443f3f", "#625656"]
        material = np.tile(np.array([hex_rgba(color) for color in stripe], np.uint8), (T, 1, 1))
        palette = ["#080707", "#1a1717", "#272222", "#342e2e", "#473e3e", "#534949", "#807070", "#808080"]
        _, pixel_report, raw = self.stage("pixel", material, stageId="02-pixel", fromDesign=True, palette=palette)
        lip, foot = box_wall.line_rows(T)
        self.assertEqual(raw[foot.start, T // 2].tolist(), hex_rgba("#1a1717"))
        _, _, clean = self.stage("clean", raw, stageId="03-clean", palette=palette, material=material,
                                  boxMaterialScale=pixel_report["boxMaterialScale"])
        self.assertEqual(clean[lip.start, T // 2].tolist(), hex_rgba("#807070"))

    def test_03_uses_the_recorded_scale_or_the_old_band_rule(self):
        import quarter_box_synthesis as quarter

        size, count = 32, 4
        y, x = np.indices((64, 64))
        rgb = np.where(((y >= 16) & (y < 48))[..., None], [64, 64, 208], [225, 136, 136])
        material = opaque((rgb + (np.minimum(x, 63 - x) % 8 * 2)[..., None]).astype(np.uint8))
        palette = ["#070718", "#101034", "#191953", "#26267c", "#3333a6", "#4040d0", "#4c4cf9", "#6060ff",
                   "#180f0f", "#342020", "#533333", "#7c4c4c", "#a66666", "#d08080", "#f99999", "#ffc0c0",
                   "#eeeeee"]
        lip, _ = box_wall.line_rows(size)
        for view, raw, lip_pixel in [
            ("top-down", box_wall.atlas(box_wall.compose(material, size, scale=.5)), (lip.start, size // 2)),
            ("quarter", quarter.compose(material, size, count, scale=.5),
             tuple(np.argwhere(quarter.masks(size, count)[0] == quarter.LIP)[0])),
        ]:
            spec = dict(stageId="03-clean", size=size, palette=palette, material=material,
                        height=raw.shape[0], kindSpec=dict(kind="wall",
                            wall=dict(view=view, shape="box", tileSize=size, variants=count)))
            for label, recorded, expected in [("old", {}, "#6060ff"), ("saved", {"boxMaterialScale": .5}, "#d08080")]:
                with self.subTest(view=view, label=label):
                    run, _, clean = self.stage(f"{view}-{label}", raw, **spec, **recorded)
                    self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
                    self.assertEqual(clean[lip_pixel].tolist(), hex_rgba(expected))

    def test_03_draws_a_legacy_diagonal_in_one_color(self):
        material = opaque(dark_earth())
        palette = [f"#{value:02x}{value:02x}{value:02x}" for value in range(0, 256, 8)]
        _, _, raw = self.stage("pixel", material, stageId="02-pixel", fromDesign=True, palette=palette)
        role = "outer-top-left"
        face, depth, _, mate = box_wall.face_map(role, T)
        lip, foot = box_wall.line_rows(T)
        diagonal = (face != mate) & (depth >= lip.stop) & (depth < foot.start)
        # Old 02 atlases had a depth gradient along the crease.
        legacy = raw.copy()
        tile = box_wall.from_atlas(legacy, T)[0][role]
        tile[diagonal, :3] = np.linspace(8, 36, diagonal.sum(), dtype=np.uint8)[:, None]

        _, report, clean = self.stage("clean", legacy, stageId="03-clean", palette=palette, material=material)
        tile = box_wall.from_atlas(clean, T)[0][role]
        self.assertEqual(len(np.unique(tile[diagonal], axis=0)), 1)
        self.assertTrue(next(row for row in report["checks"] if row["id"] == "boxDiagonal")["ok"])

    def test_a_bright_orange_in_the_palette_does_not_replace_the_earth_coloured_lip(self):
        material = opaque(dark_earth())
        palette = [*EARTH, "#b5622f"]
        _, _, composed = self.stage("pixel", material, stageId="02-pixel", fromDesign=True, palette=palette)
        _, _, clean = self.stage("clean", composed, stageId="03-clean", palette=palette)
        lip, _ = box_wall.line_rows(T)
        self.assertEqual(clean[lip.start, T // 2].tolist(), hex_rgba("#a8845a"))

    def test_an_unavailable_colour_family_falls_back_to_the_nearest_eligible_hue(self):
        material = opaque(dark_earth())
        palette = PaletteTest.PALETTE
        _, _, composed = self.stage("pixel", material, stageId="02-pixel", fromDesign=True, palette=palette)
        _, _, clean = self.stage("clean", composed, stageId="03-clean", palette=palette)
        lip, foot = box_wall.line_rows(T)
        pieces = box_wall.from_atlas(clean, T)
        brightest = box_wall.straight_lights(pieces, T, slice(lip.stop, foot.start)).max()
        self.assertEqual(clean[lip.start, T // 2].tolist(), hex_rgba("#2c4a86"))
        self.assertGreaterEqual(float(clean[lip.start, T // 2, :3] @ box_wall.LUMA), brightest * 1.10)

    def test_clean_without_a_composed_input_keeps_existing_palette_colours(self):
        _, report, _, clean = self.cleaned()
        painted = clean.copy()
        lip, _ = box_wall.line_rows(T)
        painted[lip.start, T // 2] = hex_rgba(report["palette"][0])
        _, _, repeated = self.stage("clean-painted", painted, stageId="03-clean", palette=report["palette"], boxLines=False)
        np.testing.assert_array_equal(repeated, painted)

    def test_preserving_dark_material_keeps_the_faces_darker_and_passes_through_finish(self):
        material = opaque(dark_earth())
        palette = ["#080403", "#17100d", *EARTH, "#b5622f"]
        floor = ground(T, (88, 70, 52))
        lip, foot = box_wall.line_rows(T)
        faces = slice(lip.stop, foot.start)
        brightness = {}
        for mode in ("auto", "preserve"):
            run, pixel, raw = self.stage(f"pixel-{mode}", material, stageId="02-pixel", fromDesign=True,
                                         wallTone=mode, palette=palette)
            self.assertEqual(run.returncode, 0, run.stderr)
            _, clean, picture = self.stage(f"clean-{mode}", raw, stageId="03-clean", palette=palette, floor=floor)
            _, touch, _ = self.stage(f"touch-{mode}", picture, stageId="04-touch", check=True, palette=palette)
            _, finish, _ = self.finish(f"finish-{mode}", picture, palette, floor)
            for report in (pixel["checks"], clean["checks"], touch["checks"], finish.values()):
                self.assertEqual([row["id"] for row in report if row["level"] == "block" and not row["ok"]], [])
            brightness[mode] = [box_wall.straight_lights(box_wall.from_atlas(atlas, T), T, faces).mean()
                                for atlas in (raw, picture)]
        self.assertTrue(all(dark < auto for dark, auto in zip(brightness["preserve"], brightness["auto"])), brightness)

    def test_02_composes_the_atlas_in_the_materials_own_colours_and_leaves_the_palette_to_03(self):
        material, report, composed, clean = self.cleaned()
        self.assertTrue(np.array_equal(composed, box_wall.atlas(box_wall.compose(material, T))))
        rows = {row["id"]: row for row in report["checks"]}
        self.assertNotIn("palette", rows)
        self.assertGreater(len(np.unique(composed.reshape(-1, 4), axis=0)), len(report["palette"]))
        for name in ("canvas", "alpha", "materialOpaque", "materialRepeat", "materialTexture"):
            self.assertEqual((rows[name]["ok"], rows[name]["level"]), (True, "block"), name)
        # The light and join checks 05 blocks on are told early, as notices.
        for name in ("boxLight", "boxFaces", "boxRim", "boxDiagonal", "boxSeams"):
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
        # The face of the top piece: the lip and the foot are lines in one colour of the material for every variant.
        lip, foot = box_wall.line_rows(T)
        ends = box_wall.join_width(T)
        top = composed[:, :T, :3].reshape(4, T, T, 3)[:, lip.stop:foot.start, ends:T - ends].mean(axis=(1, 2))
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

    def test_putting_a_join_back_takes_every_edge_that_touches_it_along(self):
        """리뷰 3: the side joins repainted alike in a new colour, one edge of them wrongly. Putting back only the two
        lines of the broken joins leaves that edge against its other neighbours; the whole group goes back."""
        _, report, _, clean = self.cleaned()
        colours = np.array([hex_rgba(color) for color in report["palette"]])
        far = np.abs(colours[:, None, :3].astype(int) - colours[None, :, :3]).sum(axis=2)
        new, wrong = (colours[i] for i in np.unravel_index(far.argmax(), far.shape))
        broken = lambda picture: box_wall.seam_issues(box_wall.from_atlas(picture, T))[0]
        painted = clean.copy()
        painted[:, T - 1::T] = new
        painted[:, ::T] = new
        self.assertEqual(broken(painted), [])
        painted[0:T, T - 1] = wrong
        _, checked, _ = self.stage("touch", painted, stageId="04-touch", check=True, palette=report["palette"])
        seams = {row["id"]: row for row in checked["checks"]}["boxSeams"]
        before = len(broken(painted))
        self.assertGreater(before, 0)

        def put_back(areas):
            picture = painted.copy()
            for area in areas:
                where = (slice(area["y"], area["y"] + area["height"]), slice(area["x"], area["x"] + area["width"]))
                picture[where] = clean[where]
            return picture

        self.assertGreater(len(broken(put_back(seams["areas"]))), before)
        self.assertEqual(broken(put_back(seams["restoreAreas"])), [])
        # The joins one above the other were not part of it: their rows stay as painted, but for the cells the side edges cross.
        back = put_back(seams["restoreAreas"])
        self.assertTrue((back[T - 1, 1:T - 1] == painted[T - 1, 1:T - 1]).all())

    def test_a_rim_or_foot_that_does_not_show_marks_the_two_bands(self):
        """리뷰 7: 윗단과 벽 밑 줄 fails with the cells of the rim and the foot, where 손질 has to look."""
        _, report, _, clean = self.cleaned()
        flat = clean.copy()
        flat[..., :3] = hex_rgba(report["palette"][0])[:3]
        _, checked, _ = self.stage("touch", flat, stageId="04-touch", check=True, palette=report["palette"])
        rim = {row["id"]: row for row in checked["checks"]}["boxRim"]
        self.assertFalse(rim["ok"])
        rim_rows, foot_rows = box_wall.bands(T)
        top = box_wall.ROLES.index("top") * T
        rows = {area["y"] for area in rim["areas"] if area["x"] <= top + T // 2 < area["x"] + area["width"] and area["y"] < T}
        self.assertEqual(rows, {*range(rim_rows), *range(T - foot_rows, T)})


class FinishStageTest(Tools):
    def test_05_blocks_a_diagonal_painted_with_a_second_palette_color(self):
        _, report, _, clean = self.cleaned()
        palette = report["palette"]
        painted = clean.copy()
        role = "outer-top-left"
        lip, _ = box_wall.line_rows(T)
        y, x = lip.stop, box_wall.ROLES.index(role) * T + lip.stop
        painted[y, x] = next(hex_rgba(color) for color in palette if hex_rgba(color) != clean[y, x].tolist())
        _, checks, _ = self.finish("finish-painted", painted, palette)
        self.assertTrue(checks["palette"]["ok"])
        self.assertIn("boxDiagonal", checks)
        row = checks["boxDiagonal"]
        self.assertEqual((row["ok"], row["level"]), (False, "block"))
        self.assertIn(f"{role} 1", row["text"])
        self.assertIn({"x": x, "y": y, "width": 1, "height": 1}, row["areas"])

    def test_the_foot_check_explains_when_the_palette_has_no_colour_darker_than_the_floor(self):
        _, report, _, clean = self.cleaned()
        _, checks, _ = self.finish("dark-floor", clean, report["palette"], ground(T, (0, 0, 0)))
        self.assertEqual((checks["boxFoot"]["ok"], checks["boxFoot"]["level"]), (False, "block"))
        self.assertEqual(checks["boxFoot"]["text"], "팔레트에 바닥보다 어두운 색이 없습니다.")

    def test_guides_only_gives_the_lines_where_the_rim_ends_and_the_foot_begins(self):
        """리뷰 7: 손질 draws them over the atlas. A straight top piece has one line under its rim and one over its foot."""
        _, report, _, clean = self.cleaned()
        result, checks, out = self.finish("guides", clean, report["palette"], args={"guidesOnly": True})
        self.assertEqual(checks, {})
        self.assertFalse((out / "walls.png").exists())
        rim_rows, foot_rows = box_wall.bands(T)
        left = box_wall.ROLES.index("top") * T
        self.assertIn([left, rim_rows, left + T, rim_rows], result["guides"]["rim"])
        self.assertIn([left, T - foot_rows, left + T, T - foot_rows], result["guides"]["foot"])
        for x1, y1, x2, y2 in result["guides"]["rim"] + result["guides"]["foot"]:
            self.assertTrue(0 <= x1 <= x2 <= 12 * T and 0 <= y1 <= y2 <= 4 * T and (x1 == x2) != (y1 == y2))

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
        for name in ("palette", "boxLight", "boxFaces", "boxRim", "boxDiagonal", "boxSeams", "boxFloor", "boxFoot"):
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
