"""The ported tile-kind tools give game-workbench's results for the same pictures (M6b).

game-workbench's tools/make runs in a child process (its modules share names with ours); aixel's run here. Skipped
when game-workbench is not beside this checkout (`AIXEL_GW_MAKE` names another tools/make).
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import textwrap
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

import kinds  # noqa: E402
import tile_fit  # noqa: E402
from pixel import load_rgba, to_palette  # noqa: E402
from wall_geometry import block, faces, slots  # noqa: E402


def gw(work, script):
    """Run `script` with game-workbench tools/make first on the path; it reads and writes files under `work`."""
    code = f"import sys; sys.path.insert(0, {str(GW)!r}); WORK = {str(work)!r}\n" + textwrap.dedent(script)
    process = subprocess.run([sys.executable, "-B", "-c", code], cwd=work, capture_output=True, text=True, check=False)
    if process.returncode:
        raise AssertionError(process.stderr)


def spec_of(folder):
    return json.loads((folder / "spec.json").read_text(encoding="utf-8"))


def rows(checks):
    return [(row["id"], bool(row["ok"]), row["detail"]) for row in checks]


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


def wall_design(scale):
    """The logical sheet drawn `scale` times bigger on a flat magenta background, as a design picture."""
    picture = Image.fromarray(wall_logical())
    picture = picture.resize((picture.width * scale, picture.height * scale), Image.Resampling.NEAREST)
    background = Image.new("RGBA", picture.size, (255, 0, 255, 255))
    background.alpha_composite(picture)
    return np.array(background)


def run_kind(folder, mode, spec, args=None):
    (folder / "in.json").write_text(json.dumps({"mode": mode, "sourceHash": "h", "spec": spec, "args": args or {}}),
                                    encoding="utf-8")
    kinds.main(folder)
    result = json.loads((folder / "out/result.json").read_text(encoding="utf-8"))
    checks = json.loads((folder / "out/checks.json").read_text(encoding="utf-8"))
    return result, {row["id"]: row for row in checks}


@unittest.skipUnless((GW / "pixel.py").is_file() and STONE.is_dir() and CAVE.is_dir(), "game-workbench not found")
class SameAsGameWorkbench(unittest.TestCase):
    def setUp(self):
        self.work = Path(tempfile.mkdtemp())

    def tearDown(self):
        shutil.rmtree(self.work)

    # ── 02 맞춤 ─────────────────────────────────────────────

    def fit_both(self, spec, source, kind):
        np.save(self.work / "source.npy", source)
        (self.work / "spec.json").write_text(json.dumps(spec), encoding="utf-8")
        gw(self.work, """
            import json, numpy as np
            from pixel import convert, to_palette
            spec = json.load(open(WORK + "/spec.json"))
            r = convert(spec, None, np.load(WORK + "/source.npy"))
            np.save(WORK + "/placed.npy", r["placed"])
            np.save(WORK + "/swatch.npy", to_palette(r["logical"], spec["criteria"]["palette"]["colors"]))
            json.dump({"checks": r["checks"], "ok": r["ok"]}, open(WORK + "/gw.json", "w"))
        """)
        theirs = json.loads((self.work / "gw.json").read_text(encoding="utf-8"))
        ours = tile_fit.fit(kind, source, spec[kind], spec["criteria"]["palette"]["colors"])
        np.testing.assert_array_equal(ours["placed"], np.load(self.work / "placed.npy"))
        # game-workbench's own `size` row is aixel's `canvas` check (stage.py tile_inspect).
        self.assertEqual(rows(ours["checks"]), [row for row in rows(theirs["checks"]) if row[0] != "size"])
        self.assertEqual(ours["ok"], theirs["ok"])
        return ours

    def test_material_fit(self):
        spec = spec_of(STONE)
        ours = self.fit_both(spec, load_rgba(STONE / "01-design/design-v2.png"), "material")
        self.assertEqual(ours["placed"].shape, (16, 16, 4))
        np.testing.assert_array_equal(ours["swatch"], np.load(self.work / "swatch.npy"))

    def test_tileset_fit(self):
        spec = spec_of(CAVE)
        ours = self.fit_both(spec, load_rgba(CAVE / "01-design/design-v4.png"), "tileset")
        self.assertNotIn("swatch", ours)

    def test_wall_fit(self):
        spec = {"kind": "wall", "wall": WALL, "criteria": {"palette": {"colors": WALL_COLORS}}}
        ours = self.fit_both(spec, wall_design(3), "wall")
        self.assertTrue(ours["ok"])

    # ── 05 재질 ─────────────────────────────────────────────

    def material_folder(self, picture, swatch=None):
        folder = self.work / "run"
        folder.mkdir()
        Image.fromarray(picture).save(folder / "picture.png")
        if swatch is not None:
            Image.fromarray(swatch).save(folder / "swatch.png")
        return folder

    def test_material_drafts(self):
        spec = spec_of(STONE)
        spec["material"]["variants"] = 3
        base = load_rgba(STONE / "04-touch/base.png")
        colors = spec["criteria"]["palette"]["colors"]
        np.save(self.work / "base.npy", base)
        gw(self.work, f"""
            import json, numpy as np
            from material_tile import make_variants, variants_check, identical_edges
            from material_geometry import seam_scores
            row = make_variants(np.load(WORK + "/base.npy"), 3, {colors!r})
            tiles = [row[:, i * 16:(i + 1) * 16] for i in range(3)]
            np.save(WORK + "/row.npy", row)
            json.dump({{"seams": [seam_scores(t, "both") for t in tiles], "variants": variants_check(tiles),
                        "edges": identical_edges(tiles, "both")}}, open(WORK + "/gw.json", "w"))
        """)
        theirs = json.loads((self.work / "gw.json").read_text(encoding="utf-8"))
        folder = self.material_folder(base)
        result, checks = run_kind(folder, "material-start", spec, {"variants": 3})
        row = np.load(self.work / "row.npy")
        for i in range(3):
            np.testing.assert_array_equal(load_rgba(folder / "out/tiles" / f"{i + 1}.png"), row[:, i * 16:(i + 1) * 16])
        self.assertEqual([tile["cut"] for tile in result["tiles"]], [None, None, None])
        self.assertEqual(result["material"]["seams"], theirs["seams"])
        self.assertEqual(checks["variants"]["text"], theirs["variants"]["detail"])
        self.assertEqual(checks["edges"]["ok"], theirs["edges"])

        # material-check on the same tiles gives the same material.json
        check_folder = self.work / "check"
        (check_folder / "tiles").mkdir(parents=True)
        for i in range(3):
            shutil.copy(folder / "out/tiles" / f"{i + 1}.png", check_folder / "tiles" / f"{i + 1}.png")
        again, _ = run_kind(check_folder, "material-check", spec, {"swatch": None})
        self.assertEqual(again["material"], result["material"])

    def test_material_swatch(self):
        spec = spec_of(STONE)
        colors = spec["criteria"]["palette"]["colors"]
        fitted = tile_fit.fit("material", load_rgba(STONE / "01-design/design-v2.png"), spec["material"], colors)
        picture, swatch = fitted["placed"], fitted["swatch"]
        np.save(self.work / "picture.npy", picture)
        np.save(self.work / "swatch.npy", swatch)
        gw(self.work, f"""
            import json, numpy as np
            from material_tile import pick_swatch_tiles
            from material_geometry import mixed_seams, seam_profiles, seam_scores
            from pixel import to_palette
            picture, swatch = np.load(WORK + "/picture.npy"), to_palette(np.load(WORK + "/swatch.npy"), {colors!r})
            anchor = next(((x, y) for y in range(swatch.shape[0] - 15) for x in range(swatch.shape[1] - 15)
                           if np.array_equal(swatch[y:y + 16, x:x + 16], picture)), None)
            settings = {{"tileSize": 16, "repeat": "both", "variants": 2}}
            tiles, crops, complete, rejected = pick_swatch_tiles(swatch, picture, settings, anchor)
            np.save(WORK + "/tiles.npy", np.array(tiles))
            json.dump({{"crops": [list(map(int, c)) for c in crops], "complete": complete,
                        "seams": [seam_scores(t, "both") for t in tiles],
                        "mixed": mixed_seams([seam_profiles(t, "both") for t in tiles])}}, open(WORK + "/gw.json", "w"))
        """)
        theirs = json.loads((self.work / "gw.json").read_text(encoding="utf-8"))
        result, checks = run_kind(self.material_folder(picture, swatch), "material-start", spec, {"variants": 2})
        expected = np.load(self.work / "tiles.npy")
        self.assertEqual(len(result["tiles"]), len(expected))
        for i, tile in enumerate(expected):
            np.testing.assert_array_equal(load_rgba(self.work / "run/out/tiles" / f"{i + 1}.png"), tile)
        self.assertEqual([[c["x"], c["y"]] for c in (t["cut"] for t in result["tiles"][1:])], theirs["crops"])
        self.assertEqual(result["material"]["seams"], theirs["seams"])
        self.assertEqual(result["material"]["mixedSeams"], theirs["mixed"])
        self.assertIn("mixedSeams", checks)

    def test_material_swatch_shortfall(self):
        spec = spec_of(STONE)
        colors = spec["criteria"]["palette"]["colors"]
        picture = load_rgba(STONE / "04-touch/base.png")
        # Two flat halves: a window is either flat (too little contrast) or wraps a hard edge (seam over 1).
        halves = np.zeros((48, 48, 4), np.uint8)
        halves[:, :24] = (0x25, 0x30, 0x40, 255)
        halves[:, 24:] = (0x9a, 0xa5, 0xb8, 255)
        result, checks = run_kind(self.material_folder(picture, halves), "material-start", spec,
                                  {"variants": 3})
        self.assertFalse(result["ok"])
        self.assertEqual(result["tiles"], [])
        self.assertEqual(result["failure"]["cause"], "design")
        self.assertFalse(checks["swatchVariants"]["ok"])
        self.assertTrue(checks["swatchVariants"]["text"].startswith("요청 3장 중 함께 쓸 수 있는 타일 1장"))

    # ── 05 타일셋 ───────────────────────────────────────────

    def test_tileset_start_and_check(self):
        spec = spec_of(CAVE)
        base = load_rgba(CAVE / "04-touch/base.png")
        gw_dir = self.work / "make" / "draft_cave_tiles"
        (gw_dir / "04-touch").mkdir(parents=True)
        (gw_dir / "05-tileset").mkdir()
        shutil.copy(CAVE / "04-touch/base.png", gw_dir / "04-touch/base.png")
        (self.work / "make" / "draft_cave_stone").mkdir()
        shutil.copy(STONE / "tiles.png", self.work / "make" / "draft_cave_stone" / "tiles.png")
        (self.work / "spec.json").write_text(json.dumps(spec), encoding="utf-8")
        gw(self.work, """
            import json, numpy as np
            from pathlib import Path
            from pixel import load_rgba
            import tileset as t
            spec = json.load(open(WORK + "/spec.json"))
            s, colors = spec["tileset"], spec["criteria"]["palette"]["colors"]
            d = Path(WORK) / "make" / "draft_cave_tiles"
            sample = load_rgba(d / "04-touch/base.png")
            extracted, lower = t.extract(sample, s)
            atlas = t.sheet(extracted)
            if s["layout"] == 16:
                lower = t.split(atlas, s)[0]
            tiles = t.split(atlas, s)
            audit = t.harmonize(tiles, lower, s)
            if s["layout"] == 16:
                lower = tiles[0].copy()
            mismatches, pairs = t.check_neighbours(tiles, lower, s)
            variants, _ = t.extra_tiles(sample, tiles, lower, s, d / "05-tileset", colors)
            np.save(WORK + "/tiles.npy", np.array(tiles))
            np.save(WORK + "/island.npy", t.assemble(tiles, lower, s))
            json.dump({"changed": audit["changedPixels"], "pairs": pairs, "mismatches": mismatches,
                       "variants": {k: len(v) for k, v in variants.items()},
                       "masks": t.masks_check(tiles, lower, s, d),
                       "atlas": t.atlas_checks(atlas, lower, s, colors)}, open(WORK + "/gw.json", "w"))
        """)
        theirs = json.loads((self.work / "gw.json").read_text(encoding="utf-8"))
        folder = self.work / "run"
        (folder / "materials").mkdir(parents=True)
        Image.fromarray(base).save(folder / "picture.png")
        Image.fromarray(base).save(folder / "island.png")
        Image.fromarray(load_rgba(STONE / "tiles.png")[:16, :16]).save(folder / "materials/upper.png")
        result, checks = run_kind(folder, "tileset-start", spec)
        tiles = np.load(self.work / "tiles.npy")
        self.assertEqual(len(result["sheet"]["tiles"]), len(tiles))
        for i, tile in enumerate(tiles):
            np.testing.assert_array_equal(load_rgba(folder / "out/sheet" / f"{i}.png"), tile)
        self.assertEqual(result["sheet"]["harmonized"]["changedPixels"], theirs["changed"])
        self.assertEqual({k: len(v) for k, v in result["sheet"]["variants"].items() if v},
                         {k: v for k, v in theirs["variants"].items() if v})
        np.testing.assert_array_equal(load_rgba(folder / "out/review/island.png"), np.load(self.work / "island.npy"))
        self.assertEqual(checks["masks"]["text"], theirs["masks"]["detail"])
        self.assertEqual(checks["neighbours"]["text"], f"이웃 {theirs['pairs']}쌍 중 경계가 다른 {len(theirs['mismatches'])}쌍")
        self.assertEqual([checks[row["id"]]["ok"] for row in theirs["atlas"]], [row["ok"] for row in theirs["atlas"]])

        # tileset-check on the start's own output gives the same tileset.json numbers
        check_folder = self.work / "check"
        shutil.copytree(folder / "out/sheet", check_folder / "sheet")
        if (folder / "out/variants").is_dir():
            shutil.copytree(folder / "out/variants", check_folder / "variants")
        shutil.copytree(folder / "materials", check_folder / "materials")
        shutil.copy(folder / "island.png", check_folder / "island.png")
        again, again_checks = run_kind(check_folder, "tileset-check", spec,
                                       {"transforms": [{"tile": 3, "rotate": 0, "flipX": True, "flipY": False}]})
        self.assertEqual(again["tileset"]["pairs"], theirs["pairs"])
        self.assertEqual(again["tileset"]["mismatches"], theirs["mismatches"])
        self.assertEqual(again_checks["masks"]["text"], theirs["masks"]["detail"])
        self.assertEqual(list(again["maskTransforms"]), ["3:0:1:0"])

    # ── 05 벽 세트 ──────────────────────────────────────────

    def test_wall(self):
        sheet = wall_logical(mortar_shift=3)
        np.save(self.work / "sheet.npy", sheet)
        gw(self.work, f"""
            import json, numpy as np
            from kinds import wall
            sheet, settings = np.load(WORK + "/sheet.npy"), {WALL!r}
            high, lows = wall.room_pieces(sheet, settings)
            walls = wall.room_layout(settings["layout"])
            issues, pairs = wall.seam_issues(high, lows, walls, 32)
            np.save(WORK + "/high.npy", np.concatenate(high, axis=1))
            np.save(WORK + "/low.npy", np.concatenate(lows, axis=1))
            np.save(WORK + "/room.npy", np.array(wall.render_room(high, lows, walls, 32)))
            json.dump({{"issues": issues, "pairs": pairs, "picture": wall.picture_checks(sheet, settings)}}, open(WORK + "/gw.json", "w"))
        """)
        theirs = json.loads((self.work / "gw.json").read_text(encoding="utf-8"))
        folder = self.work / "run"
        folder.mkdir()
        Image.fromarray(sheet).save(folder / "picture.png")
        spec = {"kind": "wall", "char": "walls", "wall": WALL, "criteria": {"palette": {"colors": WALL_COLORS}}}
        result, checks = run_kind(folder, "wall", spec)
        np.testing.assert_array_equal(load_rgba(folder / "out/walls.png"), np.load(self.work / "high.npy"))
        np.testing.assert_array_equal(load_rgba(folder / "out/walls-low.png"), np.load(self.work / "low.npy"))
        np.testing.assert_array_equal(load_rgba(folder / "out/review/room.png"), np.load(self.work / "room.npy"))
        self.assertEqual(result["wall"]["seams"], {"pairs": theirs["pairs"], "issues": theirs["issues"]})
        self.assertTrue(theirs["issues"])
        self.assertFalse(checks["seams"]["ok"])
        self.assertEqual([checks[row["id"]]["ok"] for row in theirs["picture"]], [row["ok"] for row in theirs["picture"]])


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
        self.assertEqual({row["id"] for row in report["checks"]}, {"body", "canvas", "palette", "alpha"})
        self.assertTrue(all(row["ok"] for row in report["checks"]))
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
