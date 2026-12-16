"""W83 E2fix: a 16-piece tileset with 「빈 곳」 below goes through the 픽셀 fit in every view.

The clear lower side of a mixed piece is the empty place, not a hole; a hole in the upper material still fails (E3
리뷰 2: the quarter-view face check took the empty place for holes).
"""
from pathlib import Path
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import tile_fit  # noqa: E402
from test_m44_codex_tileset import COLORS, WATER, island, settings_of  # noqa: E402
from tileset_geometry import island_size, mask_at, position, sky_sample_masks, tile_size  # noqa: E402


def empty_island(view, size=16):
    settings = {**settings_of(16, view), "tileSize": size, "lower": {"source": "empty"}}
    picture = island(settings)
    water = np.zeros(picture.shape[:2], bool)
    for colour in WATER:
        water |= (picture == colour).all(-1)
    picture[water] = 0
    return settings, picture


def magnified(picture, k=4):
    return np.repeat(np.repeat(picture, k, 0), k, 1)


class EmptyLowerFit(unittest.TestCase):
    def test_the_empty_place_is_not_a_hole_in_any_view(self):
        for view, size in (("quarter", 16), ("quarter", 32), ("top-down", 16), ("side", 16)):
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
        for view in ("quarter", "top-down"):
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


if __name__ == "__main__":
    unittest.main()
