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
from tileset_geometry import canvas, island_size, mask_at, patch_positions, position, sample_canvas, sample_mask, tile_size  # noqa: E402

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


def ai_canvas(picture, settings, *, swap=.15, blur=0, patch_shift=(0, 0), patch_grow=0, gap_lines=False, patch_island=False,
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
        self.assertLess(result["grid"]["fitScore"], .9)  # as soft as the real designs (0.86-0.94)
        self.assertTrue(result["ok"], result.get("message"))
        # Each cell keeps its material (grass or water); the texture inside it is image_gen's.
        grass = lambda picture: np.isin(picture[..., 1], [c[1] for c in GRASS]) & (picture[..., 3] > 0)
        self.assertGreater((grass(result["placed"]) == grass(drawn)).mean(), .97)

    def test_a_patch_drawn_lower_and_wider_with_lines_is_read_into_its_slot(self):
        settings = settings_of(47)
        drawn = island(settings)
        # The wider patch widens the found frame a little too; lighter texture keeps the island readable.
        source = ai_canvas(drawn, settings, swap=.1, patch_shift=(-1, 3), patch_grow=3, gap_lines=True)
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


class ReviewCases(unittest.TestCase):
    """W82 review: readings the first fix got wrong."""

    def slot(self, settings):
        tw, th = tile_size(settings)
        slots = list(patch_positions(settings))
        x0, y0 = min(x for x, _ in slots), min(y for _, y in slots)
        return x0, y0, x0 + 4 * tw, y0 + 4 * th

    def test_texture_that_flips_cells_fails_its_grid(self):
        # Texture so heavy the cells' colour flips (fit about 0.76) misread thousands of pixels as the other material.
        settings = settings_of(47)
        result = tile_fit.fit("tileset", ai_canvas(island(settings), settings, swap=.45), settings, COLORS)
        self.assertIsNotNone(result["failure"])
        self.assertIn("격자를 읽지 못했습니다", result["failure"]["message"])

    def test_an_empty_tile_in_a_patch_read_on_its_own_area_stays_empty(self):
        settings = settings_of(47)
        drawn = island(settings)
        x0, y0, _, _ = self.slot(settings)
        tw, th = tile_size(settings)
        drawn[y0 + th:y0 + 2 * th, x0 + tw:x0 + 2 * tw] = 0
        source = ai_canvas(drawn, settings, swap=.1, patch_shift=(-1, 3), patch_grow=3, gap_lines=True)
        result = tile_fit.fit("tileset", source, settings, COLORS)
        self.assertFalse(result["ok"])
        self.assertIn("견본 면에 빈 칸이", result["message"])

    def test_only_gap_lines_between_patch_tiles_are_filled(self):
        patch = np.zeros((64, 64, 4), np.uint8)
        patch[:] = GRASS[0]
        patch[:, 31:33] = 0  # a gap line between the tiles
        patch[:16, 32:48] = 0  # a whole tile left empty
        tile_fit.fill_patch_gaps(patch, 16, 16)
        self.assertTrue((patch[16:, 31:33, 3] == 255).all())
        inner = patch[:14, 35:45, 3]  # the empty tile away from the lines round it
        self.assertTrue((inner == 0).all())

    def test_a_patch_on_its_grid_is_read_as_the_frame_reads_it(self):
        settings = settings_of(47)
        drawn = island(settings)
        width, height = sample_canvas(settings)
        big = np.asarray(Image.fromarray(drawn).resize((round(width * SCALE), round(height * SCALE)), Image.Resampling.NEAREST))
        source = np.zeros((big.shape[0] + 2 * MARGIN, big.shape[1] + 2 * MARGIN, 4), np.uint8)
        source[:] = PINK
        painted = big[..., 3] > 0
        source[MARGIN:-MARGIN, MARGIN:-MARGIN][painted] = big[painted]
        result = tile_fit.fit("tileset", source, settings, COLORS)
        self.assertTrue(result["ok"], result.get("message"))
        self.assertNotIn("patchFit", result["grid"])
        x0, y0, x1, y1 = self.slot(settings)
        self.assertTrue((result["placed"][y0:y1, x0:x1] == drawn[y0:y1, x0:x1]).all())

    def test_upper_sharing_the_background_colour_keeps_the_patch_edge(self):
        # The upper material uses the water's colour too (in the island and round the patch's edge): no cut.
        settings = settings_of(47)
        drawn = island(settings)
        upper = (drawn[..., :3] == GRASS[0][:3]).all(-1)
        yy, xx = np.mgrid[:drawn.shape[0], :drawn.shape[1]]
        drawn[upper & ((xx + yy) % 5 == 0)] = WATER[0]
        x0, y0, x1, y1 = self.slot(settings)
        edge = np.zeros(drawn.shape[:2], bool)
        edge[y0:y1, x0:x1] = True
        edge[y0 + 3:y1 - 3, x0 + 3:x1 - 3] = False
        drawn[edge] = WATER[0]
        result = tile_fit.fit("tileset", ai_canvas(drawn, settings, swap=0, water_all_over=True), settings, COLORS)
        self.assertTrue(result["ok"], result.get("message"))
        self.assertNotIn("patchFit", result["grid"])
        self.assertTrue((result["placed"][edge][:, 3] == 255).all())

    def test_upper_paint_in_the_painted_corner_is_said(self):
        settings = settings_of(47)
        drawn = island(settings)
        source = ai_canvas(drawn, settings, water_all_over=True, patch_shift=(4, 4), patch_grow=-8)
        source[-60:-20, -60:-20] = GRASS[0]
        result = tile_fit.fit("tileset", source, settings, COLORS)
        self.assertFalse(result["ok"])
        self.assertIn("변형 견본이 4×4칸 밖으로", result["message"])

    def test_a_side_sky_left_empty_is_not_said_to_be_holes(self):
        settings = {**settings_of(47, "side"), "lower": {"source": "words", "description": "하늘"}}
        alpha = sample_mask(settings).astype(np.uint8) * 255
        tw, th = tile_size(settings)
        cols, rows = island_size(settings)
        for y in range(rows):
            for x in range(cols):
                if mask_at(47, x, y) is None:
                    px, py = position(settings, x, y)
                    alpha[py:py + th, px:px + tw] = 0
        _, _, x1, y1 = self.slot(settings)
        alpha[y1 + 2, x1 - 2] = 255
        detail = tile_fit.flat_alpha_detail(alpha, settings)
        self.assertNotIn("빈 칸", detail)
        self.assertIn("1칸 넘칩니다", detail)


if __name__ == "__main__":
    unittest.main()
