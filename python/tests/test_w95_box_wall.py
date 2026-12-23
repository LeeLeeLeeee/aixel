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
    "11111111101011111000101010001010100000001000000010001010100010101101000000000000100000001000000011010000000000001000000010000000"
    "11110101000001010000000000000000100000000000000000000000000000001101000000000000100000001000000011010000000000001000000010000000"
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


def speckle(side=128):
    """Hard black and white specks: the worst a material can do to two rows of pixels that must meet."""
    return np.random.default_rng(3).choice(np.array([20, 235], np.uint8), (side, side, 1)).repeat(3, axis=2)


def dark_earth(side=128):
    """Patches of dark brown earth, about a fifth as bright as white, like the root walls an AI draws; repeats."""
    patches = np.random.default_rng(11).uniform(.55, 2.1, (side // 8, side // 8, 1))
    return np.clip(np.kron(patches, np.ones((8, 8, 1))) * (44, 32, 25), 0, 255).astype(np.uint8)


def streaked(size):
    """A finished material tile, one wall deep, with a dark streak where the rim reads it and a bright one at the
    foot: the pattern works against the light."""
    rim, foot = box_wall.bands(size)
    tile = np.random.default_rng(5).integers(100, 141, (size, 4 * size, 1)).repeat(3, axis=2).astype(float)
    tile[:rim] *= .4
    tile[size - foot:] *= 1.8
    return tile.astype(np.uint8)


def luma(colours):
    return np.asarray(colours, float)[..., :3] @ box_wall.LUMA


def edges(a, b, direction):
    """The touching pixels of a piece and the one to its right (`x`) or below it (`y`)."""
    first, second = (a[:, -1], b[:, 0]) if direction == "x" else (a[-1], b[0])
    return first[:, :3].astype(int), second[:, :3].astype(int)


def room_roles(rows):
    """Like box_wall.room_cells, for a room with open ground around it."""
    return box_wall.room_cells(rows)[0]


DIRT, SAND, GRASS = (61, 44, 34), (176, 156, 118), (86, 132, 70)
MATERIALS = {"blue stone": (blue_stone(), DIRT), "brick": (brick(), SAND)}
# The room of the W95 contract review: a block of wall inside it, joined to the outer wall at one corner.
REVIEW_ROOM = ("######", "#....#", "#.##.#", "#.##.#", "#..###", "######")
# A game palette whose darkest colour is a dark brown, not black: nothing drawn can be darker than that.
EARTH = ["#1e1614", "#2f251d", "#413026", "#5a432e", "#7a5a3a", "#a8845a"]


def failed(rows):
    return [row["id"] for row in rows if not row["ok"]]


class BoxRoleTest(unittest.TestCase):
    def test_rule_file_is_the_one_game_workbench_reads_byte_for_byte(self):
        rules = (box_wall.RULE_FOLDER / "boxWallRules.json").read_bytes()
        self.assertEqual(hashlib.sha256(rules).hexdigest(), "e5998876e2e00223e7d1da82f38b9fac9a725a8459ea72387dcd8efc0a69f52c")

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

    def test_floor_at_a_diagonal_away_from_the_floor_beside_the_cell_fits_no_piece(self):
        self.assertEqual(box_wall.box_role(S | SE), ("top", True))
        self.assertEqual(box_wall.box_role(S | SE | NW), ("top", False))
        self.assertEqual(room_roles(REVIEW_ROOM)[3, 3], ("left", False))

    def test_pairs_are_the_pieces_that_touch_in_rooms_where_both_fit(self):
        self.assertEqual(len(box_wall.PAIRS), 50)
        self.assertIn(("x", "right", "left"), box_wall.PAIRS)
        self.assertNotIn(("x", "inner-top-right", "left"), box_wall.PAIRS)
        rng, seen = np.random.default_rng(95), set()
        for _ in range(300):
            rows = ["".join(row) for row in rng.choice(np.array(["#", "."]), (7, 7), p=(.6, .4))]
            cells = room_roles(rows)
            for (x, y), (role, fit) in cells.items():
                for direction, other in (("x", (x + 1, y)), ("y", (x, y + 1))):
                    if fit and cells.get(other, (None, False))[1]:
                        seen.add((direction, role, cells[other][0]))
        self.assertEqual(sorted(seen), box_wall.PAIRS)

    def test_sample_rooms_show_all_twelve_pieces_and_keep_walls_straight_beside_doors(self):
        cross, _ = box_wall.room_cells(box_wall.CROSS_ROOM)
        self.assertEqual({role for role, _ in cross.values()}, set(box_wall.ROLES))
        doors, _ = box_wall.room_cells(box_wall.DOOR_ROOM)
        self.assertEqual([doors[2, 0], doors[4, 0], doors[0, 1], doors[6, 3]], [("top", True), ("top", True), ("left", True), ("right", True)])
        self.assertTrue(all(fit for _, fit in (*cross.values(), *doors.values())))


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
                    self.assertEqual((issues, pairs), ([], 200))

    def test_every_two_pieces_that_can_touch_meet_pixel_for_pixel_in_every_variant(self):
        # Review 1, 12. The foot line is the same on every wall, so the end of an outer corner's diagonal meets both.
        for name, material in (("blue stone", blue_stone()), ("brick", brick()), ("speckle", speckle()), ("dark earth", dark_earth())):
            for size in SIZES:
                pieces = box_wall.compose(material, size)
                for direction, role, other in box_wall.PAIRS:
                    for variant in range(4):
                        with self.subTest(material=name, size=size, pair=(direction, role, other), variant=variant):
                            first, second = edges(pieces[variant][role], pieces[(variant + 1) % 4][other], direction)
                            self.assertTrue((first == second).all())

    def test_the_review_room_and_a_wall_two_cells_thick_have_no_broken_join(self):
        thick = ("#######", "#..#..#", "#..##.#", "#..##.#", "#######")
        pieces = box_wall.compose(speckle(), 32)
        for rows in (REVIEW_ROOM, thick):
            cells = room_roles(rows)
            joins = 0
            for (x, y), (role, fit) in cells.items():
                for direction, other in (("x", (x + 1, y)), ("y", (x, y + 1))):
                    if not fit or not cells.get(other, (None, False))[1]:
                        continue
                    first, second = edges(pieces[box_wall.variant_at(x, y, 4)][role],
                                          pieces[box_wall.variant_at(*other, 4)][cells[other][0]], direction)
                    joins += 1
                    self.assertTrue((first == second).all(), (rows, (x, y), other))
            self.assertGreater(joins, 15)

    def test_the_lip_and_the_foot_are_plain_lines_the_same_on_every_wall(self):
        for name, material in (("brick", brick()), ("dark earth", dark_earth())):
            for size in SIZES:
                with self.subTest(material=name, size=size):
                    pieces = box_wall.compose(material, size)
                    lip, foot = box_wall.line_rows(size)
                    line = pieces[0]["top"][size - 1, 0]
                    for tiles in pieces:
                        self.assertTrue((tiles["top"][foot] == line).all())
                        self.assertTrue((tiles["bottom"][::-1][foot] == line).all())
                        self.assertTrue((tiles["left"][:, foot] == line).all())
                        self.assertTrue((tiles["right"][:, ::-1][:, foot] == line).all())
                        self.assertEqual(len({tuple(pixel) for pixel in tiles["top"][lip].reshape(-1, 4)}), min(1, lip.stop - lip.start))
                        self.assertTrue((tiles["outer-top-right"][size - 1, 0] == line).all())
        self.assertEqual([box_wall.lip_rows(size, box_wall.bands(size)[0]) for size in SIZES], [0, 1, 1, 2, 2, 3, 4])
        top = luma(box_wall.compose(brick(), 32)[0]["top"]).mean(axis=1)
        self.assertGreater(top[3:5].min(), top[:3].mean() * 1.2)
        self.assertGreater(top[5:29].min(), top[29:].max() * 1.2)

    def test_a_corners_diagonal_is_a_line_darker_than_its_faces_in_a_crease_and_brighter_on_an_edge(self):
        for name, material in (("blue stone", blue_stone()), ("dark earth", dark_earth())):
            for size in SIZES:
                with self.subTest(material=name, size=size):
                    tiles = box_wall.compose(material, size)[0]
                    lip, foot = box_wall.line_rows(size)
                    steps = np.arange(lip.stop, foot.start)
                    crease = luma(tiles["outer-bottom-right"][size - 1 - steps, size - 1 - steps])
                    edge = luma(tiles["inner-top-left"][steps, steps])
                    right, left = luma(tiles["right"])[:, size - 1 - steps].mean(), luma(tiles["left"])[:, steps].mean()
                    self.assertLess(luma(tiles["right"]).mean(), luma(tiles["bottom"]).mean())
                    self.assertLess(crease.mean(), right * .8)
                    self.assertGreater(edge.mean(), left * 1.05)
                    straight = tiles["bottom"][size - 1 - steps]
                    self.assertFalse((tiles["outer-bottom-right"][size - 1 - steps, size - 1 - steps][:, None] == straight).all(axis=2).all())

    def test_every_pixel_keeps_a_colour_the_material_has(self):
        # Review 3: red and blue stripes must not turn purple where the piece ends are joined.
        red, blue = (255, 90, 90), (90, 90, 255)
        stripes = np.zeros((64, 128, 3), np.uint8)
        stripes[:] = red
        stripes[:, (np.arange(128) // 5) % 2 == 1] = blue
        stripes[(np.arange(64) // 7) % 2 == 1] = stripes[(np.arange(64) // 7) % 2 == 1][:, ::-1]
        for name, material in (("stripes", stripes), ("brick", brick()), ("blue stone", blue_stone())):
            for size in (8, 16, 32):
                with self.subTest(material=name, size=size):
                    strip = box_wall.material_strip(material, size, 4)
                    for sample in box_wall.face_samples(strip, size):
                        for depth in range(size):
                            own = {tuple(colour) for colour in strip[depth]}
                            self.assertLessEqual({tuple(colour) for colour in sample[depth]}, own)
        picture = box_wall.atlas(box_wall.compose(stripes, 32))[..., :3].astype(int)
        self.assertFalse(((picture[..., 0] > picture[..., 1] * 1.5) & (picture[..., 2] > picture[..., 1] * 1.5)).any())

    def test_sample_columns_round_half_up(self):
        # Review 16: at 17px, depth 6, the 14th pixel reads column 12.5 of the material.
        strip = np.zeros((17, 17, 3))
        strip[..., 0] = np.arange(17)
        self.assertEqual(float(box_wall.face_samples(strip, 17)[0][6, 13, 0]), 13.)
        self.assertEqual([box_wall.whole(value) for value in (.5, 1.5, 2.5, 2.4999)], [1, 2, 3, 2])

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

    def test_a_material_bright_enough_is_not_lifted_and_its_lip_pales_toward_white_in_its_own_hue(self):
        # Review 8: a pattern 02 accepts (a plain colour is refused there as `materialTexture`).
        material = np.full((64, 128, 3), (250, 200, 150), np.uint8)
        material[:, ::4] = (200, 160, 120)
        self.assertEqual(failed(box_wall.material_checks(material, 32)), [])
        strip = box_wall.material_strip(material, 32, 4)
        self.assertIs(box_wall.toned(strip), strip)
        top = box_wall.compose(material, 32)[0]["top"][..., :3].astype(int)
        lip, _ = box_wall.line_rows(32)
        red, green, blue = top[lip.start, 9]
        self.assertGreater(luma(top[lip]).min(), luma(top[:lip.start]).mean() * 1.1)
        self.assertEqual(red, 255)
        self.assertGreater(blue, 150)
        # Mixed with white the three channels keep their order and their spacing: the hue of (250, 200, 150).
        self.assertLessEqual(abs((red - green) - (green - blue)), 2)
        self.assertGreater(green - blue, 4)

    def test_a_strong_colour_lifted_past_its_brightest_channel_pales_and_keeps_its_pattern(self):
        # Review 3: two blues that both reached (0, 0, 255), a quarter as bright as asked, and became one colour.
        material = np.zeros((32, 128, 3), np.uint8)
        material[..., 2] = 160
        material[:, ::4, 2] = material[::4, :, 2] = 200
        self.assertEqual(failed(box_wall.material_checks(material, 32)), [])
        lifted = box_wall.toned(box_wall.material_strip(material, 32, 4))
        colours = np.unique(lifted.reshape(-1, 3).round(3), axis=0)
        self.assertEqual(len(colours), 2)
        self.assertGreater(luma(lifted).mean(), 255 * box_wall.SYNTHESIS["tone"]["floor"] * .95)
        self.assertTrue((lifted[..., 0] == lifted[..., 1]).all())
        self.assertTrue((lifted[..., 2] > lifted[..., 0] * 3).all())
        dark, light = lifted[1, 1], lifted[0, 0]
        self.assertGreater(luma(light), luma(dark) * 1.05)
        self.assertEqual(failed(box_wall.light_checks(box_wall.compose(material, 32))), [])

    def test_a_dark_material_is_lifted_to_the_brightness_the_light_needs_in_its_own_hue(self):
        strip = box_wall.material_strip(dark_earth(), 32, 4)
        lifted = box_wall.toned(strip)
        floor = 255 * box_wall.SYNTHESIS["tone"]["floor"]
        self.assertLess(luma(strip).mean(), floor / 2)
        self.assertGreater(luma(lifted).mean(), floor * .9)
        self.assertLessEqual(luma(lifted).mean(), floor)
        self.assertLessEqual(float(lifted.max()), 255)
        self.assertTrue(np.allclose(lifted[..., 1] / lifted[..., 0], strip[..., 1] / strip[..., 0]))
        self.assertTrue(np.allclose(lifted[..., 2] / lifted[..., 0], strip[..., 2] / strip[..., 0]))
        order = luma(strip).ravel().argsort()
        self.assertTrue((np.diff(luma(lifted).ravel()[order]) >= -1e-9).all())
        black = np.zeros((32, 128, 3))
        self.assertIs(box_wall.toned(black), black)

    def test_the_rim_is_brighter_and_the_foot_darker_than_the_face_whatever_streaks_the_material_has(self):
        # W95 look: the rim, the face and the foot read different depths of the material.
        for size in SIZES:
            with self.subTest(size=size):
                pieces = box_wall.compose(streaked(size), size)
                self.assertEqual(failed(box_wall.light_checks(pieces)), [])
                _, rims, feet, _ = box_wall.face_colours(pieces)
                for role in box_wall.STRAIGHT:
                    face = luma(box_wall.face_colours(pieces)[0][role][role])
                    self.assertGreater(luma(rims[role]), face * 1.25, role)
                    self.assertGreater(face, luma(feet[role]) * 1.4, role)

    def test_variants_differ_and_touching_cells_draw_consecutive_ones(self):
        pieces = box_wall.compose(blue_stone(), 32)
        self.assertEqual(len({tiles["bottom"].tobytes() for tiles in pieces}), 4)
        self.assertEqual([box_wall.variant_at(x, 0, 4) for x in range(6)], [0, 1, 2, 3, 0, 1])
        self.assertEqual([box_wall.variant_at(5, y, 4) for y in range(3)], [1, 2, 3])

    def test_a_finished_material_tile_uses_its_own_scale_and_repeats(self):
        tile = blue_stone()[:32, :32]
        strip = box_wall.material_strip(tile, 32, 4, material_tile_size=32)
        for start, window in zip(range(0, 32, 8), np.split(strip, 4, axis=1)):
            np.testing.assert_array_equal(window, np.roll(tile, -start, axis=1))
        wide = box_wall.material_strip(blue_stone(256), 32, 4)
        self.assertEqual(wide.shape, (32, 128, 3))
        np.testing.assert_array_equal(box_wall.material_period(tile, 32, 32, 32), tile)
        half = tile[::2, ::2]
        np.testing.assert_array_equal(box_wall.material_period(half.repeat(2, axis=0).repeat(2, axis=1), 16, 16, 32), half)
        small = tile[:24, :24]
        period = box_wall.material_period(small, 32, 32, 24)
        np.testing.assert_array_equal(period, small[np.arange(32) % 24])
        doubled = small.repeat(2, axis=0).repeat(2, axis=1)
        np.testing.assert_array_equal(box_wall.material_period(small, 48, 48, 24), doubled)

    def test_corner_faces_follow_the_rims_and_feet(self):
        face, depth, along, mate = box_wall.face_map("outer-top-left", 32)
        self.assertEqual((box_wall.FACES[face[2, 20]], depth[2, 20], along[2, 20]), ("top", 2, 20))
        self.assertEqual((box_wall.FACES[face[20, 2]], depth[20, 2], along[20, 2]), ("left", 2, 20))
        self.assertEqual([box_wall.FACES[mate[y, x]] for y, x in ((2, 20), (20, 2), (9, 9))], ["top", "left", "left"])
        face, depth, _, _ = box_wall.face_map("inner-bottom-right", 32)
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
        self.assertEqual([float(full[row]) for row in (0, 2, 3, 4, 29, 31)], [1., 1., 1.25, 1.25, .25, .25])
        self.assertEqual(float(box_wall.face_gain(32, "bottom")[31]), .25)


class PaletteTest(unittest.TestCase):
    PALETTE = ["#0c1424", "#182848", "#22386a", "#2c4a86", "#3a5ea0", "#4a74ba", "#5e8ad0", "#1c2a4e", "#10182e"]

    def test_box_wall_shades_use_one_family_in_both_views(self):
        import quarter_box_synthesis as quarter
        from kinds_wall import box_to_palette
        from pixel import rgbs

        gray = ["#242424", "#464646", "#646464", "#858585", "#a5a5a5", "#c6c6c6"]
        palette = gray + ["#4b692f", "#76428a", "#3f3f74"]
        size = 32
        material = np.full((size, size, 4), 255, np.uint8)
        material[..., :3] = rgbs(gray)[3]
        material[6:20, 8:24, :3] = rgbs(gray)[4]
        material[::5, :, :3] = rgbs(gray)[1]
        shades = {tuple(color) for color in rgbs(gray)}

        top = box_wall.atlas(box_wall.compose(material, size, scale=1))
        top = box_to_palette(top, palette, size, material=material, material_scale=1, readable=True)
        lip, foot = box_wall.line_rows(size)
        for row in box_wall.from_atlas(top, size):
            for face in box_wall.FACES:
                pixels = row[face][lip.stop:foot.start, :, :3]
                colors = {tuple(color) for color in pixels.reshape(-1, 3)}
                self.assertLessEqual(colors, shades)
                self.assertGreaterEqual(len(colors), 3)

        count = 4
        side = quarter.compose(material, size, count, scale=1)
        side = box_to_palette(side, palette, size, material=material, quarter_count=count, material_scale=1, readable=True)
        bands, _ = quarter.masks(size, count)
        for at, face, name in quarter.face_regions(size, count):
            colors = {tuple(color) for color in side[at][bands[at] == face, :3]}
            self.assertLessEqual(colors, shades, name)
            self.assertGreaterEqual(len(colors), 3, name)

    def test_wall_texture_check_marks_flat_faces_in_both_views(self):
        import quarter_box_synthesis as quarter
        from kinds_wall import box_piece_checks, quarter_checks

        size = 32
        material = np.full((size, size, 4), 255, np.uint8)
        material[..., :3] = 64
        top = box_wall.atlas(box_wall.compose(material, size, scale=1))
        sides = quarter.compose(material, size, 1, scale=1)
        for picture in (top, sides):
            picture[..., :3] = 64
        rows = [box_piece_checks(top, size), quarter_checks(sides, size, 1)]
        for checks in rows:
            thin = next(row for row in checks if row["id"] == "boxTexture")
            self.assertFalse(thin["ok"])
            self.assertEqual(thin["level"], "notice")

    def test_shades_keep_the_brightness_order_when_levels_merge(self):
        palette = np.array([[82, 82, 82], [45, 45, 45]])
        shades = box_wall.shade_levels(np.array([[50, 46, 48], [52, 54, 52], [76, 74, 77]]), palette)
        np.testing.assert_array_equal(shades, palette[[1, 1, 0]])

    def test_pieces_moved_to_a_game_palette_still_join_and_keep_the_light(self):
        for size in (16, 32):
            with self.subTest(size=size):
                picture = to_palette(box_wall.atlas(box_wall.compose(blue_stone(), size)), self.PALETTE)
                colours = {tuple(colour) for colour in picture[..., :3].reshape(-1, 3)}
                self.assertLessEqual(colours, {tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) for c in self.PALETTE})
                pieces = box_wall.from_atlas(picture, size)
                self.assertEqual(box_wall.seam_issues(pieces)[0], [])
                self.assertEqual(failed(box_wall.light_checks(pieces, ground(size, DIRT))), [])

    def test_a_dark_material_keeps_the_light_in_a_game_palette_whose_darkest_colour_is_not_black(self):
        # W95 look: unlifted, the top and left faces of the AI root walls fell onto the palette's darkest colour, so
        # the foot line could not be darker than the face and a person had to repaint it.
        for size in SIZES:
            with self.subTest(size=size):
                picture = to_palette(box_wall.atlas(box_wall.compose(dark_earth(), size)), EARTH)
                pieces = box_wall.from_atlas(picture, size)
                self.assertEqual(box_wall.seam_issues(pieces)[0], [])
                self.assertEqual(failed(box_wall.light_checks(pieces, ground(size, DIRT))), [])
                light = [luma(box_wall.face_colours(pieces)[0][role][role]) for role in ("top", "bottom")]
                self.assertGreater(light[1], light[0] * 1.5)

    def test_a_palette_too_small_for_four_faces_fails_the_light_check(self):
        picture = to_palette(box_wall.atlas(box_wall.compose(blue_stone(), 32)), ["#22386a", "#5e8ad0"])
        self.assertIn("boxLight", failed(box_wall.light_checks(box_wall.from_atlas(picture, 32))))


class CheckTest(unittest.TestCase):
    def test_a_face_the_colour_of_the_floor_stands_apart_by_its_foot_line(self):
        # W95 look: the target room has a left face as bright as its floor, with the dark foot line between them.
        pieces = box_wall.compose(blue_stone(), 32)
        left = box_wall.face_colours(pieces)[0]["left"]["left"]
        self.assertEqual(failed(box_wall.light_checks(pieces, ground(32, left))), [])
        self.assertEqual(failed(box_wall.light_checks(pieces, ground(32, GRASS))), [])
        self.assertEqual([row["id"] for row in box_wall.light_checks(pieces)], ["boxLight", "boxFaces", "boxRim"])

    def test_a_face_the_colour_of_the_floor_with_no_foot_line_is_reported_with_that_face(self):
        pieces = box_wall.compose(blue_stone(), 32)
        left = box_wall.face_colours(pieces)[0]["left"]["left"]
        for tiles in pieces:
            tiles["left"] = tiles["left"].copy()
            tiles["left"][:, 29:] = tiles["left"][:, 26:29]
        rows = {row["id"]: row for row in box_wall.light_checks(pieces, ground(32, left))}
        self.assertFalse(rows["boxFloor"]["ok"])
        self.assertIn("left", rows["boxFloor"]["detail"])
        self.assertNotIn("bottom", rows["boxFloor"]["detail"])
        self.assertIn("left", rows["boxRim"]["detail"])

    def test_the_floor_checks_use_the_floor_cell_the_sample_room_draws(self):
        # Review 6: the first cell is as dark as the foot line, the other three are white.
        pieces = box_wall.compose(blue_stone(), 32)
        floor = np.full((64, 64, 3), 255, np.uint8)
        floor[:32, :32] = ground(32, box_wall.face_colours(pieces)[2]["left"] * .8)
        rows = {row["id"]: row for row in box_wall.light_checks(pieces, floor)}
        self.assertFalse(rows["boxFoot"]["ok"])
        self.assertIn("left", rows["boxFoot"]["detail"])
        room = box_wall.render_room(pieces, box_wall.DOOR_ROOM, floor)
        self.assertTrue((room[2 * 32:3 * 32, 3 * 32:4 * 32, :3] == floor[:32, :32]).all())

    def test_a_floor_picture_smaller_than_a_cell_repeats_to_fill_it(self):
        # Review 14.
        small = ground(8, SAND)
        tile = box_wall.floor_tile(small, 32)
        self.assertEqual(tile.shape, (32, 32, 4))
        self.assertTrue((tile[..., :3] == np.tile(small, (4, 4, 1))).all())
        self.assertTrue((box_wall.floor_tile(ground(12, SAND), 32)[..., 3] == 255).all())
        pieces = box_wall.compose(blue_stone(), 32)
        room = box_wall.render_room(pieces, box_wall.DOOR_ROOM, small)
        self.assertTrue((room[2 * 32:3 * 32, 3 * 32:4 * 32, :3] == tile[..., :3]).all())
        self.assertEqual(failed(box_wall.light_checks(pieces, small)), failed(box_wall.light_checks(pieces, tile)))

    def test_every_variant_is_checked_on_its_own(self):
        # Review 1: the foot line of the left wall painted over in two variants, the floor the colour of that wall.
        # The four variants together still had a foot line dark enough.
        picture = to_palette(box_wall.atlas(box_wall.compose(blue_stone(), 32)), PaletteTest.PALETTE)
        pieces = box_wall.from_atlas(picture, 32)
        left = box_wall.face_colours(pieces)[0]["left"]["left"]
        self.assertEqual(failed(box_wall.light_checks(pieces, ground(32, left))), [])
        for variant in (1, 2):
            pieces[variant]["left"] = pieces[variant]["left"].copy()
            pieces[variant]["left"][:26, 29:] = pieces[variant]["left"][:26, 26:29]
        rows = {row["id"]: row for row in box_wall.light_checks(pieces, ground(32, left))}
        self.assertEqual(failed(rows.values()), ["boxRim", "boxFloor"])
        for name in ("boxRim", "boxFloor"):
            self.assertTrue(rows[name]["detail"].endswith("· left 2, left 3"), rows[name]["detail"])
        # Review 2: two faces of one variant the same colour; over the four variants the order of the light holds.
        pieces = box_wall.compose(blue_stone(), 32)
        pieces[2]["left"] = pieces[2]["top"].transpose(1, 0, 2).copy()
        together = box_wall.face_colours(pieces)[0]
        self.assertGreater(luma(together["left"]["left"]), luma(together["top"]["top"]) * 1.1)
        row = box_wall.light_checks(pieces)[0]
        self.assertEqual((row["id"], row["ok"]), ("boxLight", False))
        self.assertIn("변형 3", row["detail"])
        self.assertTrue(row["detail"].endswith("순서가 무너진 변형 3"), row["detail"])

    def test_a_dark_stretch_of_the_material_does_not_darken_one_variant(self):
        # Review 2: the first variant reads a stretch a tenth as bright as the rest. Levelled only over the four
        # variants together, its top and left faces fell onto one colour of a coarse palette.
        material = np.full((32, 128, 3), 100, np.uint8)
        material[:, :32] = material[:, -4:] = 10
        self.assertEqual(failed(box_wall.material_checks(material, 32)), [])
        pieces = box_wall.compose(material, 32)
        tops = [luma(box_wall.face_colours([tiles])[0]["top"]["top"]) for tiles in pieces]
        self.assertLess(max(tops), min(tops) * 1.1)
        greys = ["#%02x%02x%02x" % (v, v, v) for v in (*range(8, 65, 8), 80, 96, 112, 128, 160, 192, 224, 255)]
        pieces = box_wall.from_atlas(to_palette(box_wall.atlas(pieces), greys), 32)
        self.assertEqual(failed(box_wall.light_checks(pieces, np.full((32, 32, 3), 255, np.uint8))), [])
        self.assertEqual(box_wall.seam_issues(pieces)[0], [])

    def test_a_dark_material_is_held_to_the_same_rule_as_a_light_one(self):
        # Review 2: the real root materials are a quarter as bright as the test stone.
        for name, (material, _) in MATERIALS.items():
            for size in SIZES:
                with self.subTest(material=name, size=size):
                    dark = material // 4
                    self.assertEqual(failed(box_wall.material_checks(dark, size)), [])
                    self.assertEqual(failed(box_wall.light_checks(box_wall.compose(dark, size))), [])

    def test_a_corner_face_is_compared_with_the_same_depths_of_its_wall(self):
        # A material with bright bands across the wall: a corner shows more of the rim side than a straight piece.
        bands = np.full((128, 128, 3), 60, np.uint8)
        bands[(np.arange(128) // 16) % 2 == 1] = 180
        bands[:, ::8] //= 2
        self.assertEqual(failed(box_wall.light_checks(box_wall.compose(bands, 32))), [])
        wrong = box_wall.compose(blue_stone(), 32)
        for tiles in wrong:
            tiles["outer-bottom-right"] = tiles["inner-top-left"]
        self.assertEqual(failed(box_wall.light_checks(wrong)), ["boxFaces"])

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
        self.assertIn("top 2–top 3", row["detail"])
        self.assertTrue(box_wall.seam_check(box_wall.compose(brick(), 16))["ok"])
        flat = box_wall.compose(blue_stone(), 32)
        for tiles in flat:
            tiles["left"] = tiles["bottom"].transpose(1, 0, 2)[:, ::-1].copy()
        self.assertIn("boxLight", failed(box_wall.light_checks(flat)))

    def test_a_join_broken_in_one_variant_of_one_corner_is_found(self):
        # Review 5: the sample rooms never drew this corner in this variant.
        pieces = box_wall.compose(blue_stone(), 32)
        pieces[1]["outer-top-left"] = pieces[1]["outer-top-left"].copy()
        pieces[1]["outer-top-left"][:, 31, :3] = 255
        issues, _ = box_wall.seam_issues(pieces)
        self.assertEqual({(issue["direction"], *issue["pieces"], *issue["variants"]) for issue in issues},
                         {("x", "outer-top-left", "top", 1, 2), ("x", "outer-top-left", "inner-top-left", 1, 2)})

    def test_material_checks_tell_a_repeating_pattern_from_a_drift_and_from_a_flat_colour(self):
        self.assertEqual(failed(box_wall.material_checks(blue_stone(), 32)), [])
        drift = np.repeat(np.linspace(40, 200, 128)[None, :, None], 32, axis=0).repeat(3, axis=2).astype(np.uint8)
        self.assertEqual(failed(box_wall.material_checks(drift, 32)), ["materialRepeat"])
        self.assertEqual(failed(box_wall.material_checks(np.full((32, 128, 3), 90, np.uint8), 32)), ["materialTexture"])
        self.assertEqual([row["id"] for row in box_wall.material_checks(blue_stone(), 32)],
                         ["materialOpaque", "materialRepeat", "materialTexture"])

    def test_a_material_that_repeats_is_not_judged_by_where_the_strip_is_cut(self):
        # Review 4: a 24px tile whose ends meet, on walls of other cell sizes.
        tile = np.zeros((24, 24, 3), np.uint8)
        tile[:] = (np.sin(np.arange(24) * 2 * np.pi / 24) * 60 + 120)[None, :, None]
        tile[::6] //= 2
        for size in SIZES:
            with self.subTest(size=size):
                self.assertEqual(failed(box_wall.material_checks(tile, size)), [])
                self.assertEqual(box_wall.seam_issues(box_wall.compose(tile, size))[0], [])

    def test_a_line_inside_the_material_does_not_hide_ends_that_do_not_meet(self):
        # Review 13.
        broken = np.repeat(np.linspace(40, 200, 128)[None, :, None], 32, axis=0).repeat(3, axis=2).astype(np.uint8)
        broken[::4] //= 2
        self.assertIn("materialRepeat", failed(box_wall.material_checks(broken, 32)))
        lined = broken.copy()
        lined[:, 60] = 0
        self.assertIn("materialRepeat", failed(box_wall.material_checks(lined, 32)))
        mortar = np.full((32, 128, 3), 150, np.uint8)
        mortar[::8] = 40
        mortar[:, 0] = 40
        self.assertEqual(failed(box_wall.material_checks(mortar, 32)), [])

    def test_a_material_with_clear_pixels_is_refused(self):
        # Review 15.
        stone = blue_stone()
        clear = np.dstack((stone, np.zeros(stone.shape[:2], np.uint8)))
        self.assertEqual(failed(box_wall.material_checks(clear, 32)), ["materialOpaque"])
        solid = np.dstack((stone, np.full(stone.shape[:2], 255, np.uint8)))
        self.assertEqual(failed(box_wall.material_checks(solid, 32)), [])
        solid[5, 5, 3] = 254
        self.assertIn("1개", box_wall.material_checks(solid, 32)[0]["detail"])


class RoomTest(unittest.TestCase):
    def test_room_picture_draws_floor_and_walls_and_leaves_exits_empty(self):
        pieces = box_wall.compose(blue_stone(), 16)
        floor = ground(16, SAND)
        room = box_wall.render_room(pieces, box_wall.DOOR_ROOM, floor)
        self.assertEqual(room.shape, (5 * 16, 7 * 16, 4))
        self.assertTrue((room[:16, :16] == pieces[0]["outer-top-left"]).all())
        np.testing.assert_array_equal(room[16:32, 16:32, :3], floor)
        self.assertTrue((room[16:32, 16:32, 3] == 255).all())
        self.assertEqual(tuple(room[8, 3 * 16 + 8]), (0x24, 0x28, 0x36, 255))


if __name__ == "__main__":
    unittest.main()
