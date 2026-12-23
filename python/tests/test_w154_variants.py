"""W154 E6: a material may have five variants, by both routes of material-start; up to four come out as before."""
from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import kinds_material  # noqa: E402

COLORS = ["#203040", "#607080", "#a0b0c0"]


def picture(size):
    y, x = np.mgrid[:size, :size]
    rgb = np.array([[int(c[i:i + 2], 16) for i in (1, 3, 5)] for c in COLORS], np.uint8)[(x + y) % 2]
    return np.dstack([rgb, np.full((size, size), 255, np.uint8)])


def start(count, size, swatch=None):
    with tempfile.TemporaryDirectory() as folder:
        folder = Path(folder)
        tile = picture(size) if swatch is None else swatch[:size, :size]
        Image.fromarray(tile).save(folder / "picture.png")
        if swatch is not None:
            Image.fromarray(swatch).save(folder / "swatch.png")
        spec = {"material": {"tileSize": size, "view": "top-down", "repeat": "both", "variants": count},
                "criteria": {"palette": {"colors": COLORS}}}
        checks, result = kinds_material.start(folder, spec, {}, lambda *_: None)
        tiles = [np.asarray(Image.open(folder / "out" / row["file"])) for row in result["tiles"]]
        return checks, result, tiles


class FiveVariants(unittest.TestCase):
    def test_drafts(self):
        for size in (8, 16, 64):
            with self.subTest(size=size):
                checks, result, tiles = start(5, size)
                self.assertEqual(len(tiles), 5)
                self.assertEqual(result["material"]["variants"], 5)
                self.assertEqual([row["id"] for row in checks if not row["ok"]], [])
                _, _, four = start(4, size)
                for before, after in zip(four, tiles):
                    np.testing.assert_array_equal(before, after)

    def test_swatch(self):
        rng = np.random.default_rng(3)
        size, side = 16, 64
        rgb = np.array([[int(c[i:i + 2], 16) for i in (1, 3, 5)] for c in COLORS], np.uint8)
        swatch = np.dstack([rgb[rng.integers(0, 2, (side, side))], np.full((side, side), 255, np.uint8)])
        _, result, tiles = start(5, size, swatch)
        self.assertEqual(len(tiles), 5)
        self.assertEqual(sum(row["cut"] is not None for row in result["tiles"]), 4)


if __name__ == "__main__":
    unittest.main()
