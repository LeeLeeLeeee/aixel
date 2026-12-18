import hashlib
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import box_wall
from pixel import to_palette

SIZES = (8, 12, 16, 24, 32, 48, 64)
N, NE, E, SE, S, SW, W, NW = 1, 2, 4, 8, 16, 32, 64, 128
# Every floor mask 0–255: the piece's index as one hex digit (`-` hidden), and whether it fits. game-workbench's
# box-walls.test.ts holds the same text, so both languages answer every mask alike.
GOLDEN_ROLES = (
    "-1612a2a41212a2a000082820000828251512a2a01812a2a00008282000082823b3b21213b3b212193930000939300003b3b21213b3b21219393000093930000"
    "71112a2a41a12a2a000082820000828231b12a2a91012a2a00008282000082823b3b21213b3b212193930000939300003b3b21213b3b21219393000093930000"
)
GOLDEN_FIT = (
    "11111111111111111010101010101010110111111101111110101010101010101111000011110000101000001010000011110000111100001010000010100000"
    "11111111010111111010101010101010110111110101111110101010101010101111000011110000101000001010000011110000111100001010000010100000"
)


def blue_stone(side=128):
    """Blue-grey stones in courses of 16 with dark mortar; repeats in both directions."""
    rng = np.random.default_rng(7)
    picture = np.zeros((side, side, 3), np.uint8)
    for row in range(side // 16):
        for column in range(side // 32):
            left = (column * 32 + 16 * (row % 2)) % side
            stone = np.clip(np.array([70, 110, 170]) + rng.integers(-18, 19), 0, 255)
            picture[row * 16:row * 16 + 16, (left + np.arange(32)) % side] = stone
            picture[row * 16:row * 16 + 16, left] = (28, 42, 78)
        picture[row * 16] = (28, 42, 78)
    return picture


def brick(side=128):
    """Red, orange and purple bricks with pale mortar; repeats in both directions."""
    colours = [(172, 72, 52), (204, 132, 62), (122, 70, 142), (150, 60, 60), (186, 100, 70)]
    picture = np.zeros((side, side, 3), np.uint8)
    for row in range(side // 8):
        for column in range(side // 16):
            left = (column * 16 + 8 * (row % 2)) % side
            picture[row * 8:row * 8 + 8, (left + np.arange(16)) % side] = colours[(row * (side // 16) + column) * 3 % len(colours)]
            picture[row * 8:row * 8 + 8, left] = (196, 190, 178)
        picture[row * 8] = (196, 190, 178)
    return picture


def ground(size, colour):
    noise = np.random.default_rng(95).normal(0, 2, (size, size, 1))
    return np.clip(np.array(colour) + noise, 0, 255).astype(np.uint8)


DIRT, SAND, GRASS = (61, 44, 34), (176, 156, 118), (86, 132, 70)
MATERIALS = {"blue stone": (blue_stone(), DIRT), "brick": (brick(), SAND)}


def failed(rows):
    return [row["id"] for row in rows if not row["ok"]]


class BoxRoleTest(unittest.TestCase):
    def test_rule_file_is_the_one_game_workbench_reads_byte_for_byte(self):
        rules = (box_wall.RULE_FOLDER / "boxWallRules.json").read_bytes()
        self.assertEqual(hashlib.sha256(rules).hexdigest(), "5368260f75857bb66f0e39471f6617a567407f39fe9eb1c74d9470d397720813")

    def test_answers_every_floor_mask_like_game_workbench(self):
        digits = "0123456789ab"
        choices = [box_wall.box_role(mask) for mask in range(256)]
        self.assertEqual("".join("-" if role is None else digits[box_wall.ROLES.index(role)] for role, _ in choices), GOLDEN_ROLES)
        self.assertEqual("".join("1" if fit else "0" for _, fit in choices), GOLDEN_FIT)

    def test_names_faces_corners_and_cells_no_piece_fits(self):
        self.assertEqual(box_wall.box_role(S), ("top", True))
        self.assertEqual(box_wall.box_role(S | E | SE), ("inner-top-left", True))
        self.assertEqual(box_wall.box_role(SE), ("outer-top-left", True))
        self.assertEqual(box_wall.box_role(SE | SW), ("top", True))
        self.assertEqual(box_wall.box_role(N | S), ("top", False))
        self.assertEqual(box_wall.box_role(E | S | W), ("top", False))
        self.assertEqual(box_wall.box_role(SE | NW), ("outer-top-left", False))
        self.assertEqual(box_wall.box_role(0), (None, True))

    def test_sample_rooms_show_all_twelve_pieces_and_keep_walls_straight_beside_doors(self):
        cross, _ = box_wall.room_cells(box_wall.CROSS_ROOM)
        self.assertEqual({role for role, _ in cross.values()}, set(box_wall.ROLES))
        doors, _ = box_wall.room_cells(box_wall.DOOR_ROOM)
        self.assertEqual([doors[2, 0], doors[4, 0], doors[0, 1], doors[6, 3]], [("top", True), ("top", True), ("left", True), ("right", True)])
        self.assertTrue(all(fit for _, fit in (*cross.values(), *doors.values())))

    def test_shades_fall_south_and_east_of_walls_and_stop_at_a_door(self):
        cells, floor = box_wall.room_cells(box_wall.DOOR_ROOM)
        shades = box_wall.room_shades(cells, floor)
        self.assertEqual([shades.get(cell) for cell in ((1, 1), (2, 1), (3, 1), (4, 1), (1, 2), (1, 3), (3, 3))],
                         ["both", "top", "point", "top", "point", "left", None])


class ComposeTest(unittest.TestCase):
    def test_every_size_gives_opaque_pieces_in_all_variants_without_a_seam(self):
        for name, (material, _) in MATERIALS.items():
            for size in SIZES:
                with self.subTest(material=name, size=size):
                    pieces = box_wall.compose(material, size)
                    self.assertEqual(len(pieces), 4)
                    picture = box_wall.atlas(pieces)
                    self.assertEqual(picture.shape, (4 * size, 12 * size, 4))
                    self.assertTrue((picture[..., 3] == 255).all())
                    issues, pairs = box_wall.seam_issues(pieces)
                    self.assertEqual((issues, pairs), ([], 60))

    def test_light_order_rim_and_foot_hold_for_materials_of_other_colours(self):
        for name, (material, floor) in MATERIALS.items():
            for size in SIZES:
                with self.subTest(material=name, size=size):
                    pieces = box_wall.compose(material, size)
                    self.assertEqual(failed(box_wall.light_checks(pieces, ground(size, floor))), [])

    def test_keeps_the_material_colours_instead_of_repainting_them(self):
        stone = box_wall.face_colours(box_wall.compose(blue_stone(), 32))[0]
        for role in box_wall.ROLES:
            for face, (red, green, blue) in stone[role].items():
                self.assertGreater(blue, green, (role, face))
                self.assertGreater(green, red, (role, face))
        bricks = box_wall.compose(brick(), 32)[0]
        for role in box_wall.STRAIGHT:
            red, green, blue = bricks[role][..., :3].reshape(-1, 3).astype(int).T
            self.assertTrue(((red > blue + 20) & (red > green + 20)).any(), role)
            self.assertTrue(((blue > green + 10) & (red > green + 10)).any(), role)

    def test_never_brightens_past_the_material(self):
        material = np.full((64, 128, 3), (250, 250, 250), np.uint8)
        picture = box_wall.atlas(box_wall.compose(material, 32))
        self.assertEqual(int(picture[..., :3].max()), 250)
        self.assertEqual(sorted({int(v) for v in np.unique(picture[..., 0])})[-1], 250)

    def test_variants_differ_and_touching_cells_draw_consecutive_ones(self):
        pieces = box_wall.compose(blue_stone(), 32)
        self.assertEqual(len({tiles["bottom"].tobytes() for tiles in pieces}), 4)
        self.assertEqual([box_wall.variant_at(x, 0, 4) for x in range(6)], [0, 1, 2, 3, 0, 1])
        self.assertEqual([box_wall.variant_at(5, y, 4) for y in range(3)], [1, 2, 3])

    def test_a_finished_material_tile_repeats_at_its_own_pixels(self):
        tile = blue_stone()[:32, :32]
        strip = box_wall.material_strip(tile, 32, 4)
        self.assertTrue((strip == np.tile(tile, (1, 4, 1))).all())
        wide = box_wall.material_strip(blue_stone(256), 32, 4)
        self.assertEqual(wide.shape, (32, 128, 3))

    def test_corner_faces_follow_the_rims_and_feet(self):
        face, depth, along = box_wall.face_map("outer-top-left", 32)
        self.assertEqual((box_wall.FACES[face[2, 20]], depth[2, 20], along[2, 20]), ("top", 2, 20))
        self.assertEqual((box_wall.FACES[face[20, 2]], depth[20, 2], along[20, 2]), ("left", 2, 20))
        face, depth, _ = box_wall.face_map("inner-bottom-right", 32)
        self.assertEqual((box_wall.FACES[face[1, 20]], depth[1, 20]), ("bottom", 30))
        self.assertEqual((box_wall.FACES[face[20, 1]], depth[20, 1]), ("right", 30))

    def test_band_widths_follow_the_cell_size(self):
        self.assertEqual([box_wall.bands(size) for size in (8, 16, 32, 64)], [(1, 1), (3, 2), (5, 3), (10, 6)])
        self.assertEqual(box_wall.bands(32, {"rimWidth": 3}), (3, 3))
        self.assertEqual([box_wall.seam_limits(size) for size in (8, 16, 32, 64)], [(2, 2), (3, 2), (6, 4), (12, 8)])

    def test_light_setting_scales_the_contrast(self):
        soft = box_wall.face_gain(32, "top", {"light": .5})
        full = box_wall.face_gain(32, "top")
        self.assertAlmostEqual(float(full[10]), .42 * (1 - .12 * 5 / 23))
        self.assertTrue((soft[5:] > full[5:]).all())
        self.assertEqual(float(full[0]), 1.0)


class PaletteTest(unittest.TestCase):
    PALETTE = ["#0c1424", "#182848", "#22386a", "#2c4a86", "#3a5ea0", "#4a74ba", "#5e8ad0", "#1c2a4e", "#10182e"]

    def test_pieces_moved_to_a_game_palette_still_join_and_keep_the_light(self):
        for size in (16, 32):
            with self.subTest(size=size):
                picture = to_palette(box_wall.atlas(box_wall.compose(blue_stone(), size)), self.PALETTE)
                colours = {tuple(colour) for colour in picture[..., :3].reshape(-1, 3)}
                self.assertLessEqual(colours, {tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) for c in self.PALETTE})
                pieces = box_wall.from_atlas(picture, size)
                self.assertEqual(box_wall.seam_issues(pieces)[0], [])
                self.assertEqual(failed(box_wall.light_checks(pieces, ground(size, DIRT))), [])

    def test_a_palette_too_small_for_four_faces_fails_the_light_check(self):
        picture = to_palette(box_wall.atlas(box_wall.compose(blue_stone(), 32)), ["#22386a", "#5e8ad0"])
        self.assertIn("boxLight", failed(box_wall.light_checks(box_wall.from_atlas(picture, 32))))


class CheckTest(unittest.TestCase):
    def test_a_floor_the_colour_of_a_wall_face_is_reported_with_that_face(self):
        pieces = box_wall.compose(blue_stone(), 32)
        left = box_wall.face_colours(pieces)[0]["left"]["left"]
        rows = {row["id"]: row for row in box_wall.light_checks(pieces, ground(32, left))}
        self.assertFalse(rows["boxFloor"]["ok"])
        self.assertIn("left", rows["boxFloor"]["detail"])
        self.assertNotIn("bottom", rows["boxFloor"]["detail"])
        self.assertEqual(failed(box_wall.light_checks(box_wall.compose(brick(), 32), ground(32, DIRT))), ["boxFloor", "boxFoot"])
        self.assertEqual(failed(box_wall.light_checks(pieces, ground(32, GRASS))), [])
        self.assertEqual([row["id"] for row in box_wall.light_checks(pieces)], ["boxLight", "boxFaces", "boxRim"])

    def test_a_floor_darker_than_the_foot_line_is_reported(self):
        self.assertIn("boxFoot", failed(box_wall.light_checks(box_wall.compose(brick(), 32), ground(32, (30, 22, 18)))))

    def test_a_touch_that_breaks_a_join_or_a_face_is_found(self):
        pieces = box_wall.compose(blue_stone(), 32)
        pieces[1]["top"] = pieces[1]["top"].copy()
        pieces[1]["top"][8:20, 31, :3] = (255, 0, 0)
        issues, _ = box_wall.seam_issues(pieces)
        self.assertTrue(issues)
        self.assertTrue(all("top" in issue["pieces"] for issue in issues))
        row = box_wall.seam_check(pieces)
        self.assertEqual((row["id"], row["ok"]), ("boxSeams", False))
        self.assertIn("top", row["detail"])
        self.assertTrue(box_wall.seam_check(box_wall.compose(brick(), 16))["ok"])
        flat = box_wall.compose(blue_stone(), 32)
        for tiles in flat:
            tiles["left"] = tiles["bottom"].transpose(1, 0, 2)[:, ::-1].copy()
        self.assertIn("boxLight", failed(box_wall.light_checks(flat)))

    def test_material_checks_tell_a_repeating_pattern_from_a_drift_and_from_a_flat_colour(self):
        stone = box_wall.material_strip(blue_stone(), 32, 4)
        self.assertEqual(failed(box_wall.strip_checks(stone, 32)), [])
        drift = np.repeat(np.linspace(40, 200, 128)[None, :, None], 32, axis=0).repeat(3, axis=2)
        self.assertEqual(failed(box_wall.strip_checks(drift, 32)), ["materialRepeat"])
        self.assertEqual(failed(box_wall.strip_checks(np.full((32, 128, 3), 90.), 32)), ["materialTexture"])


class ShadeTest(unittest.TestCase):
    def test_shade_is_stepped_darkest_at_the_wall_and_clear_past_its_reach(self):
        shades = box_wall.shade_pieces(32)
        self.assertEqual(list(shades), ["top", "left", "both", "point"])
        top = shades["top"][..., 3]
        self.assertEqual([int(top[y, 9]) for y in (0, 3, 4, 8, 11, 12, 31)], [102, 102, 68, 34, 34, 0, 0])
        self.assertTrue((shades["left"][..., 3] == (shades["top"][..., 3].T * .25 / .4).round()).all())
        self.assertTrue((shades["both"][..., 3] == np.maximum(top, shades["left"][..., 3])).all())
        self.assertTrue((shades["point"][..., 3] == np.minimum(top, shades["left"][..., 3])).all())
        for piece in shades.values():
            self.assertFalse(piece[..., :3].any())
        self.assertEqual(box_wall.shade_atlas(shades).shape, (32, 128, 4))

    def test_shade_fits_a_small_cell(self):
        top = box_wall.shade_pieces(8)["top"][..., 3]
        self.assertEqual([int(top[y, 0]) for y in range(4)], [102, 68, 34, 0])

    def test_room_picture_puts_floor_shade_and_walls_in_that_order(self):
        pieces, shades = box_wall.compose(blue_stone(), 16), box_wall.shade_pieces(16)
        room = box_wall.render_room(pieces, shades, box_wall.DOOR_ROOM, ground(16, SAND))
        self.assertEqual(room.shape, (5 * 16, 7 * 16, 4))
        self.assertTrue((room[:16, :16] == pieces[0]["outer-top-left"]).all())
        lit, shaded = room[3 * 16 + 8, 3 * 16 + 8, :3].astype(int), room[16, 2 * 16 + 8, :3].astype(int)
        self.assertLess(shaded.sum(), lit.sum() * .7)
        self.assertEqual(tuple(room[8, 3 * 16 + 8]), (0x24, 0x28, 0x36, 255))


if __name__ == "__main__":
    unittest.main()
