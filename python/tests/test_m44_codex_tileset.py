"""M44: a Codex tileset picture goes through 02 (flat margin cut, palette, boundary snap) and passes 05's mask check.

Pictures are painted here from the reference shape, so nothing outside this checkout is needed.
"""
from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import kinds_tileset as kt  # noqa: E402
import stage  # noqa: E402
import tile_fit  # noqa: E402
from tileset_geometry import RULES, island_size, mask_at, patch_positions, position, sample_canvas, sample_mask, tile_size  # noqa: E402

GRASS = [(60, 140, 60, 255), (90, 160, 80, 255)]
WATER = [(40, 80, 160, 255), (60, 100, 180, 255)]
PINK = (255, 0, 255, 255)
COLORS = ["#3c8c3c", "#5aa050", "#2850a0", "#3c64b4"]


def settings_of(layout, view="top-down"):
    return {"tileSize": 16, "view": view, "layout": layout, "variantPatch": layout == 47,
            "upper": {"source": "words", "description": "풀밭"}, "lower": {"source": "words", "description": "호수"}}


def upper_shape(mask, layout, w, h):
    """The reference shape, written out again so the test does not lean on the code under test."""
    yy, xx = np.mgrid[:h, :w]
    u, v = (xx + .5) / w, (yy + .5) / h
    if mask is None:
        return np.zeros((h, w), bool)
    if layout == 16:
        weight = sum(wt for bit, wt in ((1, (1 - u) * (1 - v)), (2, u * (1 - v)), (4, u * v), (8, (1 - u) * v)) if mask & bit)
        return np.broadcast_to(np.asarray(weight) >= .5, (h, w)).copy()
    dx, dy = np.where(u < .25, -1, np.where(u > .75, 1, 0)), np.where(v < .25, -1, np.where(v > .75, 1, 0))
    result = (dx == 0) & (dy == 0)
    for bit in RULES["neighbors"]:
        if mask & bit["bit"]:
            result |= (dx == bit["dx"]) & (dy == bit["dy"])
    return result


def island(settings, *, grow=0, grass=GRASS, water=WATER):
    """The sample canvas painted from the reference: upper material where the shape says so, lower elsewhere."""
    w, h = tile_size(settings)
    cols, rows = island_size(settings)
    width, height = sample_canvas(settings)
    up = np.zeros((height, width), bool)
    for y in range(rows):
        for x in range(cols):
            px, py = position(settings, x, y)
            up[py:py + h, px:px + w] = upper_shape(mask_at(settings["layout"], x, y), settings["layout"], w, h)
    for px, py in patch_positions(settings):
        up[py:py + h, px:px + w] = True
    face = sample_mask(settings)
    for _ in range(grow):  # the generator's even bloat of the upper material
        grown = up.copy()
        grown[1:] |= up[:-1]; grown[:-1] |= up[1:]; grown[:, 1:] |= up[:, :-1]; grown[:, :-1] |= up[:, 1:]
        up = grown & face
    yy, xx = np.mgrid[:height, :width]
    pick = (xx * 7 + yy * 3) % 5 == 0
    picture = np.zeros((height, width, 4), np.uint8)
    picture[up] = np.where(pick[up, None], grass[1], grass[0])
    picture[face & ~up] = np.where(pick[face & ~up, None], water[1], water[0])
    return picture


def on_canvas(picture, scale, margin, colour=PINK):
    """A picture as image_gen returns it: scaled up, on an opaque canvas with a flat margin (its own gaps too)."""
    big = np.repeat(np.repeat(picture, scale, 0), scale, 1)
    big[big[..., 3] == 0] = colour
    h, w = big.shape[:2]
    canvas = np.zeros((h + 2 * margin, w + 2 * margin, 4), np.uint8)
    canvas[:] = colour
    canvas[margin:margin + h, margin:margin + w] = big
    return canvas


def masks_after_05(placed, settings):
    """05 as the app runs it on a confirmed island: first cut, edge harmony, then the mask and neighbour checks."""
    with tempfile.TemporaryDirectory() as folder:
        Image.fromarray(placed).save(Path(folder) / "island.png")
        tiles, lower = kt.extract(placed, settings)
        tiles = kt.split(kt.sheet(tiles), settings)
        kt.harmonize(tiles, lower, settings)
        check = kt.masks_check(tiles, lower, settings, Path(folder))
        mismatched, _ = kt.check_neighbours(tiles, lower, settings)
    return check, mismatched


class FlatMarginCut(unittest.TestCase):
    def test_16_on_a_pink_margin_is_cut_back_to_the_island(self):
        settings = settings_of(16)
        drawn = island(settings)
        result = tile_fit.fit("tileset", on_canvas(drawn, 4, 84), settings, COLORS)
        self.assertIsNone(result["failure"])
        self.assertTrue(result["ok"], result.get("message"))
        self.assertEqual(result["grid"]["sourceBounds"], [84, 84, 84 + 832, 84 + 832])
        np.testing.assert_array_equal(result["placed"], drawn)

    def test_16_filling_the_canvas_with_flat_water_is_not_cut(self):
        settings = settings_of(16)
        drawn = island(settings, water=[WATER[0], WATER[0]])  # the outer ring is all one water colour
        result = tile_fit.fit("tileset", on_canvas(drawn, 4, 0), settings, COLORS)
        self.assertTrue(result["ok"], result.get("message"))
        self.assertEqual(result["grid"]["sourceBounds"], [0, 0, 832, 832])
        np.testing.assert_array_equal(result["placed"], drawn)

    def test_16_whose_outer_water_is_partly_margin_colour_is_still_cut(self):
        # Seen in the app (M44 end-to-end): Codex painted stretches of the outer water ring in the margin colour.
        settings = settings_of(16)
        drawn = island(settings)
        drawn[:6, 40:120] = PINK
        drawn[60:150, :5] = PINK
        result = tile_fit.fit("tileset", on_canvas(drawn, 4, 84), settings, COLORS + ["#ff00ff"])
        self.assertTrue(result["ok"], result.get("message"))
        self.assertEqual(result["grid"]["sourceBounds"], [84, 84, 84 + 832, 84 + 832])
        np.testing.assert_array_equal(result["placed"], drawn)

    def test_47_on_a_pink_margin_keeps_the_patch_and_its_gaps(self):
        settings = settings_of(47)
        drawn = island(settings)
        source = on_canvas(drawn, 3, 60)
        source[5, 7] = (250, 10, 240, 255)  # a stray speck in the margin does not move the cut
        result = tile_fit.fit("tileset", source, settings, COLORS)
        self.assertTrue(result["ok"], result.get("message"))
        np.testing.assert_array_equal(result["placed"], drawn)

    def test_side_view_sky_painted_opaque_stays_as_drawn(self):
        # M52: a side view whose lower side is the sky, painted in one opaque colour without a margin. The flat outer
        # ring is that sky, not a margin, so it keeps its colour instead of turning transparent.
        sky = (120, 180, 230, 255)
        for layout in (16, 47):
            settings = settings_of(layout, "side")
            settings["lower"] = {"source": "words", "description": "하늘"}
            drawn = island(settings, water=[sky, sky])
            logical, grid = tile_fit.tileset_grid(on_canvas(drawn, 3, 0, sky), settings)
            self.assertTrue(grid["ok"], grid.get("problem"))
            np.testing.assert_array_equal(logical[sample_mask(settings)], drawn[sample_mask(settings)])

    def test_side_view_painted_sky_passes_02_with_the_outside_clear(self):
        # M52 review: the sky stays as painted inside the faces, and the 47 sample's area outside them is still cut.
        sky = (120, 180, 230, 255)
        for layout in (16, 47):
            settings = settings_of(layout, "side")
            settings["lower"] = {"source": "words", "description": "하늘"}
            drawn = island(settings, water=[sky, sky])
            spec = {"fit": "island", "kindSpec": {"kind": "tileset", "tileset": settings}, "palette": None, "maxColors": 16}
            with tempfile.TemporaryDirectory() as run_dir:
                placed, colors, _, _ = stage.tile_pixelize(on_canvas(drawn, 3, 0, sky), spec, Path(run_dir))
            faces = sample_mask(settings)
            np.testing.assert_array_equal(placed[faces], drawn[faces])
            self.assertTrue((placed[~faces][..., 3] == 0).all())
            self.assertIn("#78b4e6", colors)

    def test_transparent_sky_keeps_its_shape_from_pixel_to_finish(self):
        for layout in (16, 47):
            with self.subTest(layout=layout), tempfile.TemporaryDirectory() as tmp:
                work = Path(tmp)
                settings = settings_of(layout, "side")
                settings["lower"]["description"] = "하늘"
                drawn = island(settings, water=[(0, 0, 0, 0)] * 2)
                spec = {"fit": "island", "kindSpec": {"kind": "tileset", "tileset": settings}, "palette": None, "maxColors": 16}
                placed, colors, _, _ = stage.tile_pixelize(drawn, spec, work)
                aligned, changes = stage.prepare_tile_contacts(placed, spec, work)
                self.assertTrue(changes[0]["areas"])
                tiles, lower = kt.extract(aligned, settings)
                self.assertTrue((lower[..., 3] == 0).all())
                self.assertTrue((tiles[-1][..., 3] == 255).all())
                self.assertTrue(kt.alpha_check(aligned, settings)["ok"])
                Image.fromarray(aligned).save(work / "picture.png")
                checks, output = kt.start(work, {"tileset": settings, "criteria": {"palette": {"colors": colors}}},
                                          {"keepContacts": True}, lambda *_: None)
                self.assertTrue(all(row["ok"] for row in checks), checks)
                self.assertEqual(output["sheet"]["harmonized"]["changedPixels"], 0)

    def test_side_view_sky_on_a_pink_margin_keeps_the_margin_out(self):
        # M52 review: a painted sky inside a pink margin; the margin is cut away, not read into the sample or palette.
        sky = (120, 180, 230, 255)
        for layout in (16, 47):
            settings = settings_of(layout, "side")
            settings["lower"] = {"source": "words", "description": "하늘"}
            drawn = island(settings, water=[sky, sky])
            spec = {"fit": "island", "kindSpec": {"kind": "tileset", "tileset": settings}, "palette": None, "maxColors": 16}
            with tempfile.TemporaryDirectory() as run_dir:
                placed, colors, _, _ = stage.tile_pixelize(on_canvas(drawn, 3, 60), spec, Path(run_dir))
            self.assertNotIn("#ff00ff", colors)
            faces = sample_mask(settings)
            np.testing.assert_array_equal(placed[faces], drawn[faces])

    def test_02_palette_comes_from_the_island_not_the_margin(self):
        settings = settings_of(16)
        spec = {"fit": "island", "kindSpec": {"kind": "tileset", "tileset": settings}, "palette": None, "maxColors": 16}
        with tempfile.TemporaryDirectory() as run_dir:
            placed, colors, _, _ = stage.tile_pixelize(on_canvas(island(settings), 4, 84), spec, Path(run_dir))
        self.assertNotIn("#ff00ff", colors)
        self.assertEqual(sorted(colors), sorted(COLORS))
        self.assertFalse((placed[..., :3] == (255, 0, 255)).all(-1).any())


class BoundarySnap(unittest.TestCase):
    def test_a_bloated_16_island_passes_05_after_02(self):
        settings = settings_of(16)
        source = on_canvas(island(settings, grow=3), 4, 84)
        before, _ = masks_after_05(island(settings, grow=3), settings)
        self.assertFalse(before["ok"])  # what the generator's picture does to 05 without the snap
        spec = {"fit": "island", "kindSpec": {"kind": "tileset", "tileset": settings}, "palette": COLORS, "maxColors": 16}
        with tempfile.TemporaryDirectory() as run_dir:
            placed, _, _, notes = stage.tile_pixelize(source, spec, Path(run_dir))
        check, mismatched = masks_after_05(placed, settings)
        self.assertTrue(check["ok"], check["detail"])
        self.assertFalse(mismatched)
        note = next(row for row in notes if row["id"] == "snap")
        self.assertEqual(note["level"], "notice")
        self.assertIn("참조 모양에 맞췄습니다", note["text"])
        # One marked cell per changed island cell, spread over the island rather than its first rows.
        self.assertGreater(len({cell["y"] // 16 for cell in note["cells"]}), 3)

    def test_a_bloated_47_island_passes_05_after_02(self):
        settings = settings_of(47)
        result = tile_fit.fit("tileset", on_canvas(island(settings, grow=3), 3, 60), settings, COLORS)
        self.assertTrue(result["ok"], result.get("message"))
        check, _ = masks_after_05(result["placed"], settings)
        self.assertTrue(check["ok"], check["detail"])

    def test_a_reference_island_is_left_as_drawn(self):
        for layout in (16, 47):
            settings = settings_of(layout)
            drawn = island(settings, grow=1)  # inside the band 05 does not judge: passes already
            self.assertTrue(masks_after_05(drawn, settings)[0]["ok"])
            spec = {"fit": "island", "kindSpec": {"kind": "tileset", "tileset": settings}, "palette": COLORS, "maxColors": 16}
            with tempfile.TemporaryDirectory() as run_dir:
                placed, _, _, notes = stage.tile_pixelize(on_canvas(drawn, 3, 30), spec, Path(run_dir))
            np.testing.assert_array_equal(placed, drawn)
            self.assertEqual([row for row in notes if row["id"] == "snap"], [])

    def test_materials_of_one_colour_are_left_for_05(self):
        settings = settings_of(16)
        drawn = island(settings, grow=3, grass=[GRASS[0]] * 2, water=[GRASS[0]] * 2)
        result = tile_fit.fit("tileset", on_canvas(drawn, 4, 84), settings, COLORS)
        self.assertTrue(result["ok"], result.get("message"))
        np.testing.assert_array_equal(result["placed"], drawn)


if __name__ == "__main__":
    unittest.main()
