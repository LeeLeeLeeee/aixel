"""W82: a text-requested tileset as image_gen draws it reaches 02.

image_gen draws the reference frame at a scale like 2.35 with soft cell edges, and the 4×4 variant patch as a piece of its
own a little off the island's grid (lower, wider, with lines between its tiles). Pictures are painted here from the
reference shape (test_m44_codex_tileset), so nothing outside this checkout is needed.
"""
from pathlib import Path
import sys
import unittest

import numpy as np
from PIL import Image, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import tile_fit  # noqa: E402
from test_m44_codex_tileset import COLORS, GRASS, PINK, WATER, island, settings_of  # noqa: E402
from tileset_geometry import canvas, patch_positions, sample_canvas, tile_size  # noqa: E402

SCALE = 2.35
MARGIN = 20


def textured(big, swap):
    """image_gen's texture finer than a logical pixel: each drawn pixel takes the material's other colour by chance."""
    rng = np.random.default_rng(7)
    flip = rng.random(big.shape[:2]) < swap
    out = big.copy()
    for a, b in (GRASS, WATER):
        for x, y in ((a, b), (b, a)):
            at = flip & (big == x).all(-1)
            out[at] = y
    return out


def ai_canvas(picture, settings, *, swap=.25, blur=0, patch_shift=(0, 0), patch_grow=0, gap_lines=False, patch_island=False,
              water_all_over=False):
    """`picture` drawn as image_gen does: the island at a fractional scale with texture finer than its cells (`swap`),
    the patch a separate piece `patch_shift` logical px off its slot and `patch_grow` px wider and taller, on a flat
    margin; or, `water_all_over`, with no margin and textured water painted over the whole frame round them."""
    width, height = sample_canvas(settings)
    island_w, _ = canvas(settings)
    tw, th = tile_size(settings)
    slots = list(patch_positions(settings))
    x0, y0 = min(x for x, _ in slots), min(y for _, y in slots)
    x1, y1 = max(x for x, _ in slots) + tw, max(y for _, y in slots) + th
    big_w, big_h = round(width * SCALE), round(height * SCALE)
    margin = 0 if water_all_over else MARGIN
    out = np.zeros((big_h + 2 * margin, big_w + 2 * margin, 4), np.uint8)
    out[:] = WATER[0] if water_all_over else PINK
    if water_all_over:
        out = textured(out, swap)
    body = picture.copy()
    body[:, island_w:] = 0
    drawn = textured(np.asarray(Image.fromarray(body).resize((big_w, big_h), Image.Resampling.NEAREST)), swap)
    if blur:
        drawn = np.asarray(Image.fromarray(drawn).filter(ImageFilter.GaussianBlur(blur)))
    painted = np.asarray(Image.fromarray(body[..., 3]).resize((big_w, big_h), Image.Resampling.NEAREST)) > 0
    out[margin:margin + big_h, margin:margin + big_w][painted] = drawn[painted]
    patch = picture[y0:y1, x0:x1].copy()
    if patch_island:  # drawn as a small island: grass with a ring of water round it
        ring = np.zeros((patch.shape[0] + 12, patch.shape[1] + 12, 4), np.uint8)
        ring[:] = WATER[0]
        ring[6:-6, 6:-6] = patch
        patch = ring
    pw, ph = round((patch.shape[1] + patch_grow) * SCALE), round((patch.shape[0] + patch_grow) * SCALE)
    piece = np.asarray(Image.fromarray(patch).resize((pw, ph), Image.Resampling.NEAREST)).copy()
    if gap_lines:  # lines between the patch's tiles in the margin colour
        for i in range(1, 4):
            piece[round(i * ph / 4) - 1:round(i * ph / 4) + 1] = PINK
            piece[:, round(i * pw / 4) - 1:round(i * pw / 4) + 1] = PINK
    left = margin + round((x0 + patch_shift[0] - (patch.shape[1] - (x1 - x0)) / 2) * SCALE)
    top = margin + max(0, round((y0 + patch_shift[1]) * SCALE))
    out[top:top + ph, left:left + pw] = piece
    return out


class AiDrawnTileset(unittest.TestCase):
    def test_a_soft_fractional_island_is_read_on_its_frame(self):
        settings = settings_of(47)
        drawn = island(settings)
        result = tile_fit.fit("tileset", ai_canvas(drawn, settings), settings, COLORS)
        self.assertIsNone(result["failure"], result["failure"])
        self.assertLess(result["grid"]["fitScore"], .85)
        self.assertTrue(result["ok"], result.get("message"))
        # Each cell keeps its material (grass or water); the texture inside it is image_gen's.
        grass = lambda picture: np.isin(picture[..., 1], [c[1] for c in GRASS]) & (picture[..., 3] > 0)
        self.assertGreater((grass(result["placed"]) == grass(drawn)).mean(), .97)

    def test_a_patch_drawn_lower_and_wider_with_lines_is_read_into_its_slot(self):
        settings = settings_of(47)
        drawn = island(settings)
        source = ai_canvas(drawn, settings, patch_shift=(-1, 3), patch_grow=3, gap_lines=True)
        result = tile_fit.fit("tileset", source, settings, COLORS)
        self.assertTrue(result["ok"], result.get("message"))
        self.assertIn("patchFit", result["grid"])
        island_w, _ = canvas(settings)
        right = result["placed"][:, island_w:]
        grass = {tuple(c) for c in GRASS}
        colours = {tuple(c) for c in right[right[..., 3] > 0]}
        self.assertTrue(colours <= grass, colours)

    def test_water_painted_round_the_island_and_a_small_patch_are_read(self):
        # The real Codex designs (W82): no margin, the lower material over the whole frame, the patch about 12% small.
        settings = settings_of(47)
        drawn = island(settings)
        source = ai_canvas(drawn, settings, water_all_over=True, patch_shift=(4, 4), patch_grow=-8)
        result = tile_fit.fit("tileset", source, settings, COLORS)
        self.assertTrue(result["ok"], result.get("message"))
        self.assertIn("patchFit", result["grid"])
        island_w, _ = canvas(settings)
        right = result["placed"][:, island_w:]
        self.assertTrue({tuple(c) for c in right[right[..., 3] > 0]} <= {tuple(c) for c in GRASS})
        tw, th = tile_size(settings)
        self.assertEqual(int((right[..., 3] > 0).sum()), (4 * tw) * (4 * th))

    def test_a_patch_drawn_as_a_small_island_is_said_to_spill(self):
        settings = settings_of(47)
        drawn = island(settings)
        result = tile_fit.fit("tileset", ai_canvas(drawn, settings, patch_island=True, patch_grow=0), settings, COLORS)
        self.assertFalse(result["ok"])
        self.assertIn("변형 견본이 4×4칸 밖으로", result["message"])

    def test_a_blurred_picture_still_fails_its_grid(self):
        settings = settings_of(47)
        drawn = island(settings)
        source = ai_canvas(drawn, settings).astype(int)
        # Colour noise in every drawn pixel: no colour holds most of a cell.
        painted = (source[..., :3] != PINK[:3]).any(-1)
        source[..., :3][painted] += np.random.default_rng(3).integers(-16, 17, (int(painted.sum()), 3))
        result = tile_fit.fit("tileset", np.clip(source, 0, 255).astype(np.uint8), settings, COLORS)
        self.assertIsNotNone(result["failure"])
        self.assertIn("격자를 읽지 못했습니다", result["failure"]["message"])


if __name__ == "__main__":
    unittest.main()
