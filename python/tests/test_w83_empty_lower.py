"""W83 E2fix: a 16-piece tileset with 「빈 곳」 below goes through the 픽셀 fit in every view.

The clear lower side of a mixed piece is the empty place, not a hole; a hole in the upper material still fails (E3
리뷰 2: the quarter-view face check took the empty place for holes).
"""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import tile_fit  # noqa: E402
from image_ops import dilate  # noqa: E402
from test_m44_codex_tileset import COLORS, WATER, island, settings_of  # noqa: E402

COLORS_RGB = [[int(c[i:i + 2], 16) for i in (1, 3, 5)] for c in COLORS]
from tileset_geometry import island_size, mask_at, position, sample_mask, sky_sample_masks, tile_mask, tile_size  # noqa: E402
import stage  # noqa: E402
import tempfile  # noqa: E402
from PIL import Image  # noqa: E402


def empty_island(view, size=16, layout=16):
    settings = {**settings_of(layout, view), "tileSize": size, "lower": {"source": "empty"}}
    picture = island(settings)
    water = np.zeros(picture.shape[:2], bool)
    for colour in WATER:
        water |= (picture == colour).all(-1)
    picture[water] = 0
    # The m44 helper paints the upper shape past an odd-sized diamond (18px): the face only.
    picture[~sample_mask(settings)] = 0
    return settings, picture


def magnified(picture, k=4):
    return np.repeat(np.repeat(picture, k, 0), k, 1)


EDGE = {"anchor": 8, "wobble": 40, "round": 50, "jag": 20, "seed": 7, "band": 2, "brush": {}}


def edge_island(view, edge=EDGE):
    """The app's island over 「빈 곳」 by a 경계 모양 (upper material where the shape says, clear below) and its 허용 띠."""
    from tile_edge import edge_allowed_band, edge_shape
    settings = {**settings_of(16, view), "lower": {"source": "empty"}, "edge": edge}
    w, h = tile_size(settings)
    cols, rows = island_size(settings)
    face = sample_mask(settings)
    up = np.zeros(face.shape, bool)
    band = np.zeros(face.shape, bool)
    for y in range(rows):
        for x in range(cols):
            px, py = position(settings, x, y)
            mask = mask_at(16, x, y)
            shape = edge_shape(mask, w, h, view == "quarter", edge)
            up[py:py + h, px:px + w] |= shape
            if mask not in (0, 15):
                band[py:py + h, px:px + w] |= edge_allowed_band(shape, edge["band"]) & tile_mask(settings)
    picture = np.zeros((*face.shape, 4), np.uint8)
    yy, xx = np.mgrid[:face.shape[0], :face.shape[1]]
    picture[up & face] = np.where(((xx * 7 + yy * 3) % 5 == 0)[up & face, None], [*COLORS_RGB[1], 255], [*COLORS_RGB[0], 255])
    return settings, picture, band & face


class EmptyLowerFit(unittest.TestCase):
    def test_the_empty_place_is_not_a_hole_in_any_view(self):
        for view, size in (("quarter", 16), ("quarter", 18), ("quarter", 32), ("top-down", 16), ("side", 16)):
            with self.subTest(view=view, size=size):
                settings, picture = empty_island(view, size)
                result = tile_fit.fit("tileset", magnified(picture), settings, COLORS)
                self.assertTrue(result["ok"], (result.get("failure") or result).get("message"))
                # The empty-only places stay clear and the upper material opaque (the boundary snap may move mixed
                # pieces' edges: no joined island here).
                clear, solid = sky_sample_masks(settings)
                alpha = result["placed"][..., 3]
                self.assertTrue((alpha[clear] == 0).all())
                self.assertTrue((alpha[solid] == 255).all())

    def test_a_hole_in_the_upper_material_still_fails(self):
        for view in ("quarter", "top-down", "side"):
            with self.subTest(view=view):
                settings, picture = empty_island(view)
                w, h = tile_size(settings)
                cols, rows = island_size(settings)
                solid = next(position(settings, x, y) for y in range(rows) for x in range(cols) if mask_at(16, x, y) == 15)
                px, py = solid
                picture[py + h // 2 - 1:py + h // 2 + 2, px + w // 2 - 2:px + w // 2 + 2] = 0
                result = tile_fit.fit("tileset", magnified(picture), settings, COLORS)
                self.assertFalse(result.get("ok"))
                failure = result.get("failure") or result
                self.assertEqual(failure["code"], "face-empty")
                if view != "quarter":
                    self.assertIn("위 재질 자리만 불투명하게 채우고 빈 곳은 투명하게 남겨 주세요.", failure["message"])

    def test_a_painted_empty_place_says_so_with_the_same_code(self):
        # W84 써 보기: a 시안 that fills the 빈 곳 with the upper material failed as 「견본 면에 빈 칸」 while the error
        # list named it 「참조 틀과 어긋남」. Both now say the 빈 곳 was painted.
        for view, layout in (("top-down", 16), ("side", 16), ("quarter", 16), ("quarter", 47)):
            with self.subTest(view=view, layout=layout):
                settings, picture = empty_island(view, layout=layout)
                clear, _ = sky_sample_masks(settings)
                picture[clear] = [*COLORS_RGB[0], 255]
                result = tile_fit.fit("tileset", magnified(picture), settings, COLORS)
                self.assertFalse(result.get("ok"))
                failure = result.get("failure") or result
                self.assertEqual(failure["code"], "empty-painted")
                self.assertIn(f"빈 곳 자리에 칠한 칸이 {int(clear.sum())}개 있습니다. 빈 곳은 투명하게 비워 주세요.", failure["message"])

    def test_outside_the_band_the_clear_place_comes_back(self):
        # The joined island as 02 keeps it: a colour drawn on the empty place outside the band goes back to clear.
        settings, picture = empty_island("quarter")
        band = np.zeros(picture.shape[:2], bool)
        drawn = picture.copy()
        # A corner outside the diamond (a colour inside the clear pieces moves the grid the fit reads: noted, not here).
        drawn[5, 5] = picture[picture[..., 3] == 255][0]
        result = tile_fit.fit("tileset", magnified(drawn), settings, COLORS, (picture, band, None))
        self.assertTrue(result["ok"], (result.get("failure") or result).get("message"))
        self.assertEqual(int(result["restored"].sum()), 1)
        np.testing.assert_array_equal(result["placed"][..., 3], picture[..., 3])

    def design_fit(self, settings, picture, drawn, band):
        """02's design fit (`stage.tile_design_fit`) with the joined island, its band and the two sides as the app
        writes them (「빈 곳」 below: a clear tile)."""
        with tempfile.TemporaryDirectory() as folder:
            run = Path(folder)
            Image.fromarray(picture).save(run / "island-base.png")
            Image.fromarray(np.where(band, 255, 0).astype(np.uint8)).save(run / "island-band.png")
            (run / "materials").mkdir()
            Image.fromarray(np.full((16, 16, 4), [*COLORS_RGB[0], 255], np.uint8)).save(run / "materials" / "upper.png")
            Image.fromarray(np.zeros((16, 16, 4), np.uint8)).save(run / "materials" / "lower.png")
            spec = {"fit": "island", "kindSpec": {"tileset": settings}, "palette": COLORS, "maxColors": 16}
            return stage.tile_design_fit(magnified(drawn), spec, run)[0]

    def test_a_mark_in_the_middle_of_the_empty_place_is_cleared_not_the_island_put_back(self):
        # E2 남은 문제: a colour on the empty place in the island's middle moved the grid (4px read as 3.26px) and
        # the whole island went back to the app's picture. The 경계 모양 knows the place is empty (outside the band):
        # it is cleared before the fit and said (지운 픽셀), and nothing else is put back.
        for view, size in (("quarter", 16), ("quarter", 18), ("top-down", 16), ("side", 16)):
            with self.subTest(view=view, size=size):
                settings, picture = empty_island(view, size)
                clear, _ = sky_sample_masks(settings)
                band = np.zeros(picture.shape[:2], bool)
                ys, xs = np.nonzero(clear)
                cy, cx = (np.asarray(picture.shape[:2]) - 1) / 2
                k = int(np.argmin((ys - cy) ** 2 + (xs - cx) ** 2))
                drawn = picture.copy()
                drawn[ys[k], xs[k]] = picture[picture[..., 3] == 255][0]
                result = self.design_fit(settings, picture, drawn, band)
                self.assertTrue(result["ok"], (result.get("failure") or result).get("message"))
                restored = result.get("restored")
                self.assertEqual(int(restored.sum()) if restored is not None else 0, 0)
                self.assertEqual(int(result["cleared"].sum()), 1)
                self.assertTrue(result["cleared"][ys[k], xs[k]])
                np.testing.assert_array_equal(result["placed"][..., 3], picture[..., 3])

    def test_a_flat_background_on_the_empty_place_is_cleared_without_counting(self):
        settings, picture = empty_island("top-down")
        clear, _ = sky_sample_masks(settings)
        drawn = picture.copy()
        drawn[picture[..., 3] == 0] = [255, 0, 255, 255]
        drawn[np.nonzero(clear)[0][0], np.nonzero(clear)[1][0]] = picture[picture[..., 3] == 255][0]
        _, cleared = stage.clear_known_empty(magnified(drawn), (picture, np.zeros(picture.shape[:2], bool), None), settings)
        self.assertEqual(int(cleared.sum()), 1)

    def test_nothing_is_cleared_without_the_empty_place_or_at_another_size(self):
        settings, picture = empty_island("top-down")
        keep = (picture, np.zeros(picture.shape[:2], bool), None)
        both = {**settings, "lower": {"source": "asset", "assetId": "b"}}
        self.assertIsNone(stage.clear_known_empty(magnified(picture), keep, both)[1])
        self.assertIsNone(stage.clear_known_empty(magnified(picture)[:-1], keep, settings)[1])

    def test_the_review_input_a_dot_in_the_empty_place_of_the_app_island_4x(self):
        # 2차 리뷰 ②: the app's quarter island by a 경계 모양 at 4×, a dot inside the empty place (outside the 2px band):
        # the grid moved, 4,451 pixels outside the band went back and 1,453 inside it changed. Now the dot is cleared
        # (1, 알림) and nothing else moves.
        for view in ("quarter", "top-down", "side"):
            with self.subTest(view=view):
                settings, picture, band = edge_island(view)
                clear = (picture[..., 3] == 0) & ~band & sample_mask(settings)
                ys, xs = np.nonzero(clear)
                cy, cx = (np.asarray(picture.shape[:2]) - 1) / 2
                k = int(np.argmin((ys - cy) ** 2 + (xs - cx) ** 2))
                drawn = picture.copy()
                drawn[ys[k], xs[k]] = [*COLORS_RGB[0], 255]
                result = self.design_fit(settings, picture, drawn, band)
                self.assertTrue(result["ok"], (result.get("failure") or result).get("message"))
                restored = result.get("restored")
                self.assertEqual(int(restored.sum()) if restored is not None else 0, 0)
                self.assertEqual(int((result["placed"] != picture).any(-1)[band].sum()), 0)
                np.testing.assert_array_equal(result["placed"], picture)
                self.assertEqual(int(result["cleared"].sum()), 1)

    def test_a_hole_in_the_upper_material_of_a_mixed_piece_fails_by_the_edge_shape(self):
        # 2차 리뷰: over 「빈 곳」 the upper side of a mixed piece was not asked to be opaque. With a 경계 모양 it is
        # (outside the 허용 띠): the fit, the 02–04 alpha check and 05's per-piece check all see the hole.
        from kinds_tileset import tile_sure_upper
        from tile_edge import edge_shape
        from tileset_geometry import alpha_check, sky_cell_alpha
        edge = {"anchor": 8, "wobble": 40, "round": 50, "jag": 20, "seed": 7, "band": 2, "brush": {}}
        for view in ("quarter", "top-down"):
            with self.subTest(view=view):
                settings = {**settings_of(16, view), "lower": {"source": "empty"}, "edge": edge}
                w, h = tile_size(settings)
                cols, rows = island_size(settings)
                face = sample_mask(settings)
                up = np.zeros(face.shape, bool)
                for y in range(rows):
                    for x in range(cols):
                        px, py = position(settings, x, y)
                        up[py:py + h, px:px + w] |= edge_shape(mask_at(16, x, y), w, h, view == "quarter", edge)
                picture = np.zeros((*face.shape, 4), np.uint8)
                picture[up & face] = [*COLORS_RGB[0], 255]
                self.assertTrue(alpha_check(picture, settings)["ok"])
                self.assertTrue(tile_fit.fit("tileset", magnified(picture), settings, COLORS)["ok"])
                mixed = next((x, y) for y in range(rows) for x in range(cols) if mask_at(16, x, y) == 3)
                sure = tile_sure_upper(3, settings)
                self.assertTrue(sure.any())
                sy, sx = np.argwhere(sure)[len(np.argwhere(sure)) // 2]
                px, py = position(settings, *mixed)
                holed = picture.copy()
                holed[py + sy, px + sx] = 0
                self.assertFalse(alpha_check(holed, settings)["ok"])
                self.assertFalse(tile_fit.fit("tileset", magnified(holed), settings, COLORS).get("ok"))
                tile = holed[py:py + h, px:px + w, 3]
                self.assertFalse(sky_cell_alpha(tile, 3, settings))
                self.assertTrue(sky_cell_alpha(picture[py:py + h, px:px + w, 3], 3, settings))

    def test_closing_a_one_pixel_channel_creates_a_hole(self):
        island = np.zeros((11, 11, 4), dtype=np.uint8)
        island[3:8, 3:8] = 255
        island[4:7, 4:7] = 0
        island[3, 5] = 0
        band = np.zeros((11, 11), dtype=bool)
        band[3, 5] = True
        drawn = island.copy()
        drawn[3, 5] = 255
        specks, holes = tile_fit.empty_lower_band(drawn, island, band)
        self.assertFalse(specks.any())
        self.assertEqual(holes.sum(), 9)

    def test_old_pocket_cannot_hide_a_newly_closed_channel(self):
        island = np.full((9, 9, 4), 255, dtype=np.uint8)
        island[4, 2] = 0
        island[4, 4:] = 0
        band = np.zeros((9, 9), dtype=bool)
        band[4, [3, 6]] = True
        drawn = island.copy()
        drawn[4, 3] = 0
        drawn[4, 6] = 255
        _, holes = tile_fit.empty_lower_band(drawn, island, band)
        self.assertFalse(holes[4, 2])
        self.assertTrue(holes[4, 4:6].all())

    def test_source_only_enclosure_survives_quarter_fit_diagnostics(self):
        settings, picture, band = edge_island("quarter")
        drawn = magnified(picture)
        # A one-source-pixel outline encloses 36 pixels but all four logical cells stay clear.
        square = drawn[28:36, 360:368]
        self.assertFalse(square[..., 3].any())
        square[:] = [*COLORS_RGB[0], 255]
        square[1:-1, 1:-1] = 0
        result = tile_fit.fit("tileset", drawn, settings, COLORS, keep=(picture, band, None))
        self.assertFalse(result["logical"][7:9, 90:92, 3].any())
        self.assertIsNotNone(result["failure"])
        self.assertIn("4개", result["failure"]["message"])

    def test_sealing_only_the_source_channel_loses_no_required_pixels(self):
        a = np.full((10, 10), 255, dtype=np.uint8)
        a[4, 5:] = 0
        mask = Image.fromarray(a)
        source = magnified(a)
        source[16:20, 22] = 255
        defects = tile_fit.tileset_source_holes(Image.fromarray(source), mask, Image.new("L", mask.size), cover_shape=mask)
        self.assertIsNotNone(defects)
        self.assertTrue(defects[4, 5])
        self.assertEqual(defects.sum(), 1)

    def test_only_source_needs_full_resolution_connectivity(self):
        a = np.full((10, 10), 255, dtype=np.uint8)
        a[4, 5] = 0
        mask = Image.fromarray(a)
        source = magnified(a)
        source[16, 19] = 0
        with patch.object(tile_fit, "exterior_transparency", wraps=tile_fit.exterior_transparency) as flood:
            defects = tile_fit.tileset_source_holes(Image.fromarray(source), mask, Image.new("L", mask.size), cover_shape=mask)
        self.assertIsNone(defects)
        self.assertEqual(sum(call.args[0].size == (40, 40) for call in flood.call_args_list), 1)

    def test_isolated_opaque_side_pixel_is_also_marked(self):
        for view in ("top-down", "side", "quarter"):
            with self.subTest(view=view):
                settings, picture, band = edge_island(view)
                solid = picture[..., 3] == 255
                edge = band & solid & ~dilate(solid & ~band, connectivity=8) & dilate(~solid, connectivity=4)
                y, x = np.argwhere(edge[1:-1, 1:-1])[0] + 1
                drawn = picture.copy()
                drawn[y-1:y+2, x-1:x+2] = 0
                drawn[y, x] = picture[y, x]
                result = self.design_fit(settings, picture, drawn, band)
                self.assertEqual(result["placed"][y, x, 3], 255)
                self.assertTrue(result["specks"][y, x])

    def test_source_hole_touching_a_blocked_reference_channel(self):
        a = np.full((10, 10), 255, dtype=np.uint8)
        a[4, 5:] = 0
        mask = Image.fromarray(a)
        source = a.repeat(4, 0).repeat(4, 1)
        source[16, 19] = 0

        def holes():
            return tile_fit.tileset_source_holes(Image.fromarray(source), mask, Image.new('L', mask.size), cover_shape=mask)

        self.assertIsNone(holes())
        source[16:20, 22] = 255
        defects = holes()
        self.assertIsNotNone(defects)
        self.assertTrue(defects[4, 4])
        self.assertTrue(defects[4, 5])
        self.assertEqual(defects.sum(), 2)

    def test_reference_pocket_does_not_hide_a_deeper_cut(self):
        a = np.full((10, 10), 255, dtype=np.uint8)
        a[4, 5] = 0
        mask = Image.fromarray(a)
        source = a.repeat(4, 0).repeat(4, 1)
        source[16, 18:20] = 0
        defects = tile_fit.tileset_source_holes(Image.fromarray(source), mask, Image.new("L", mask.size), cover_shape=mask)
        self.assertIsNotNone(defects)
        self.assertTrue(defects[4, 4])

    def test_empty_lower_band_thresholds_keep_an_open_contour_and_a_speck(self):
        for view in ("top-down", "side", "quarter"):
            with self.subTest(view=view):
                settings, picture, band = edge_island(view)
                solid = picture[..., 3] == 255
                opens = tuple(np.argwhere(band & solid & dilate(~solid, connectivity=4))[0])
                keeps = tuple(np.argwhere(band & solid & ~dilate(~solid))[0])
                speck = tuple(np.argwhere(band & ~dilate(solid))[0])
                drawn = picture.copy()
                drawn[opens][3] = 127
                drawn[keeps][3] = 128
                drawn[speck] = [*COLORS_RGB[0], 255]
                result = self.design_fit(settings, picture, drawn, band)
                self.assertTrue(result["ok"], (result.get("failure") or result).get("message"))
                placed = result["placed"]
                self.assertEqual(placed[opens][3], 0)
                self.assertEqual(placed[keeps][3], 255)
                self.assertEqual(placed[speck][3], 255)
                self.assertTrue(result["specks"][speck])
                self.assertEqual(int(result["specks"].sum()), 1)
                np.testing.assert_array_equal(placed[~band], picture[~band])

    def test_empty_lower_band_keeps_an_enclosed_gap_as_a_blocking_hole(self):
        for view in ("top-down", "side", "quarter"):
            with self.subTest(view=view):
                settings, picture, band = edge_island(view)
                solid = picture[..., 3] == 255
                hole = tuple(np.argwhere(band & solid & ~dilate(~solid))[0])
                drawn = picture.copy()
                drawn[hole] = 0
                result = self.design_fit(settings, picture, drawn, band)
                self.assertFalse(result["ok"])
                self.assertEqual(result["code"], "face-empty")
                self.assertTrue(result["bandHoles"][hole])
                self.assertEqual(int(result["bandHoles"].sum()), 1)

    def test_a_gap_outside_the_band_must_reach_the_exterior_by_cardinal_steps(self):
        for view, y, x in (("top-down", 2, 18), ("side", 2, 18), ("quarter", 7, 108)):
            with self.subTest(view=view):
                settings, picture, _ = edge_island(view)
                band = np.zeros(picture.shape[:2], bool)
                band[y - 1:y + 2, x - 1:x + 2] = True
                band[y, x] = band[y - 1, x - 1] = False
                drawn = picture.copy()
                drawn[band] = [*COLORS_RGB[0], 255]
                closed = self.design_fit(settings, picture, drawn, band)
                self.assertFalse(closed["ok"])
                self.assertEqual(closed["code"], "face-empty")
                self.assertTrue(closed["bandHoles"][y, x])
                self.assertEqual(int(closed["bandHoles"].sum()), 1)

                drawn[y, x + 1] = 0
                opened = self.design_fit(settings, picture, drawn, band)
                self.assertTrue(opened["ok"], (opened.get("failure") or opened).get("message"))
                self.assertFalse(opened["bandHoles"].any())


if __name__ == "__main__":
    unittest.main()
