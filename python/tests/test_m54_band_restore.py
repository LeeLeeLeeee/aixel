"""M54: 02 of a tileset joined from two materials puts the materials back outside the band where they meet.

The AI may only redraw the band (경계 다듬기), but image_gen shifts colours all over the island; outside the band the
joined island goes back in before the boundary snap, so plain tiles stay the materials' and two tilesets of the same
material join without a seam.
"""
from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import kinds_tileset as kt  # noqa: E402
import stage  # noqa: E402
import tile_fit  # noqa: E402
from test_m44_codex_tileset import COLORS, GRASS, WATER, island, on_canvas, settings_of  # noqa: E402
from tileset_geometry import entries  # noqa: E402


def band_of(picture, reach=3):
    """Pixels within `reach` of where the two materials meet (the app draws it from the shape, not from colours)."""
    up = np.zeros(picture.shape[:2], bool)
    for colour in GRASS:
        up |= (picture == colour).all(-1)
    face = picture[..., 3] == 255
    edge = np.zeros_like(up)
    edge[1:] |= up[1:] != up[:-1]; edge[:-1] |= up[1:] != up[:-1]
    edge[:, 1:] |= up[:, 1:] != up[:, :-1]; edge[:, :-1] |= up[:, 1:] != up[:, :-1]
    band = edge & face
    for _ in range(reach - 1):
        grown = band.copy()
        grown[1:] |= band[:-1]; grown[:-1] |= band[1:]; grown[:, 1:] |= band[:, :-1]; grown[:, :-1] |= band[:, 1:]
        band = grown & face
    return band


def shifted(picture, band):
    """What image_gen does outside the band: the same materials, their shades swapped in a pattern of its own."""
    out = picture.copy()
    yy, xx = np.mgrid[:picture.shape[0], :picture.shape[1]]
    swap = ~band & ((xx + 2 * yy) % 3 == 0)
    for a, b in (GRASS, WATER):
        first, second = (out[..., :3] == a[:3]).all(-1), (out[..., :3] == b[:3]).all(-1)
        out[swap & first], out[swap & second] = b, a
    return out


def plain_tiles(placed, settings):
    tiles, lower = kt.extract(placed, settings)
    tiles = kt.split(kt.sheet(tiles), settings)
    kt.harmonize(tiles, lower, settings)
    full = 15 if settings["layout"] == 16 else 255
    upper = next(e["index"] for e in entries(settings) if e["bitmask"] == full)
    return tiles[upper], tiles[0] if settings["layout"] == 16 else lower


def run_dir_with(folder, joined, band, settings):
    Image.fromarray(joined).save(folder / "island-base.png")
    Image.fromarray((band * 255).astype(np.uint8)).save(folder / "island-band.png")
    (folder / "materials").mkdir()
    for side, tile in zip(("upper", "lower"), plain_tiles(joined, settings)):
        Image.fromarray(tile).save(folder / "materials" / f"{side}.png")
    return folder


class BandRestore(unittest.TestCase):
    def test_outside_the_band_goes_back_to_the_joined_island(self):
        for layout in (16, 47):
            settings = settings_of(layout)
            joined = island(settings)
            band = band_of(joined)
            drawn = shifted(joined, band)
            kept = tile_fit.fit("tileset", on_canvas(drawn, 4, 40), settings, COLORS, (joined, band, None))
            self.assertTrue(kept["ok"], kept.get("message"))
            outside = (joined[..., 3] == 255) & ~band
            np.testing.assert_array_equal(kept["placed"][outside], joined[outside])
            self.assertGreater(int(kept["restored"].sum()), 0)
            for got, want in zip(plain_tiles(kept["placed"], settings), plain_tiles(joined, settings)):
                np.testing.assert_array_equal(got, want)
            # Without the joined island (old 02) the plain tiles follow the shifted picture.
            loose = tile_fit.fit("tileset", on_canvas(drawn, 4, 40), settings, COLORS)
            self.assertFalse(all((got == want).all() for got, want in zip(plain_tiles(loose["placed"], settings), plain_tiles(joined, settings))))

    def test_a_colour_drawn_where_the_island_is_clear_goes_back_too(self):
        # W83 E2: outside the band every pixel is the island's again, a clear one too (here a corner of the quarter
        # island, outside the diamond), and counted as put back.
        settings = settings_of(16, "quarter")
        joined = island(settings)
        band = band_of(joined)
        clear = joined[..., 3] == 0
        self.assertTrue(clear[10:12, 10:12].all())
        drawn = joined.copy()
        drawn[10:12, 10:12] = GRASS[0]
        kept = tile_fit.fit("tileset", on_canvas(drawn, 4, 40), settings, COLORS, (joined, band, None))
        self.assertTrue(kept["ok"], kept.get("message"))
        self.assertEqual(int((kept["placed"][..., 3][clear] > 0).sum()), 0)
        self.assertEqual(int(kept["restored"].sum()), 4)
        self.assertTrue(kept["restored"][10:12, 10:12].all())
        # The island itself puts nothing back, clear pixels of any colour included.
        same = tile_fit.fit("tileset", on_canvas(joined, 4, 40), settings, COLORS, (joined, band, None))
        self.assertEqual(int(same["restored"].sum()), 0)

    def test_02_says_how_many_pixels_went_back(self):
        settings = settings_of(16)
        joined = island(settings)
        band = band_of(joined)
        spec = {"fit": "island", "kindSpec": {"kind": "tileset", "tileset": settings}, "palette": COLORS, "maxColors": 16}
        with tempfile.TemporaryDirectory() as folder:
            run_dir = run_dir_with(Path(folder), joined, band, settings)
            _, _, _, notes = stage.tile_pixelize(on_canvas(shifted(joined, band), 4, 40), spec, run_dir)
            note = next(row for row in notes if row["id"] == "restore")
            self.assertEqual(note["level"], "notice")
            self.assertIn("경계 띠 밖", note["text"])
            self.assertIn("재질 그대로 되돌렸습니다", note["text"])
            # The joined island itself changes nothing and says nothing.
            placed, _, _, notes = stage.tile_pixelize(joined, spec, run_dir)
            np.testing.assert_array_equal(placed, joined)
            self.assertEqual([row for row in notes if row["id"] == "restore"], [])

    def test_a_tileset_described_in_words_is_not_restored(self):
        settings = settings_of(16)
        joined = island(settings)
        drawn = shifted(joined, band_of(joined))
        spec = {"fit": "island", "kindSpec": {"kind": "tileset", "tileset": settings}, "palette": COLORS, "maxColors": 16}
        with tempfile.TemporaryDirectory() as folder:
            placed, _, _, notes = stage.tile_pixelize(on_canvas(drawn, 4, 40), spec, Path(folder))
        self.assertEqual([row for row in notes if row["id"] == "restore"], [])
        self.assertTrue((placed != joined).any())


if __name__ == "__main__":
    unittest.main()
