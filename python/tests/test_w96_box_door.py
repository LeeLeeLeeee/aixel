import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import box_door
import box_wall
from pixel import rgbs, to_palette
from test_w95_box_wall import blue_stone

SIZES = (8, 12, 16, 24, 32, 48, 64)


def planks(side=96):
    """Brown vertical planks with dark gaps: a door leaf material."""
    picture = np.zeros((side, side, 3), np.uint8)
    for column in range(side):
        picture[:, column] = (120 + 6 * (column // 12 % 3), 72, 40)
        if column % 12 == 0:
            picture[:, column] = (60, 34, 20)
    return picture


def setup(size, material=None):
    pieces = box_wall.compose(material if material is not None else blue_stone(), size)
    return pieces, box_door.compose(pieces, box_door.leaf_sample(planks(), size))


class BoxDoorTest(unittest.TestCase):
    def test_word_drawn_wood_stays_at_its_source_shade_or_one_step_brighter(self):
        browns = ["#3c2c32", "#663931", "#8f563b", "#b57a4c"]
        leaf = rgbs(browns)[None]
        plain, lit = box_door.leaf_shades(leaf, browns + ["#ac3232", "#c98462", "#efc2a3", "#76428a"])
        np.testing.assert_array_equal(plain, leaf)
        np.testing.assert_array_equal(lit, leaf[:, [0, 2, 3, 3]])

    def test_every_size_passes_its_checks(self):
        for size in SIZES:
            pieces, doors = setup(size)
            rows = box_door.checks(doors, pieces)
            self.assertEqual([row["id"] for row in rows if not row["ok"]], [], (size, rows))

    def test_frames_are_opaque_cells_of_the_wall_size(self):
        for size in SIZES:
            _, doors = setup(size)
            for side in box_door.SIDES:
                for state in box_door.STATES:
                    frame = doors[side][state]
                    self.assertEqual(frame.shape, (size, size, 4))
                    self.assertTrue((frame[..., 3] == 255).all())

    def test_four_sides_are_one_shape_turned(self):
        """The passage and the threshold's line sit at the same depth and place along the wall on every side."""
        pieces, doors = setup(32)
        masks = []
        for side in box_door.SIDES:
            face = box_door.FACE_OF[side]
            colours = box_door.wall_colours(pieces, face)
            picture = box_door.to_depth(doors[side]["open"], face)[..., :3]
            masks.append(((picture == colours["foot"]).all(axis=-1), (picture == colours["lip"]).all(axis=-1)))
        for passage, line in masks[1:]:
            self.assertTrue((passage == masks[0][0]).all())
            self.assertTrue((line == masks[0][1]).all())

    def test_ends_match_every_wall_variant(self):
        pieces, doors = setup(32)
        for side in box_door.SIDES:
            face = box_door.FACE_OF[side]
            mine = box_door.to_depth(doors[side]["closed"], face)
            for tiles in pieces:
                theirs = box_door.to_depth(tiles[face], face)
                self.assertTrue((mine[:, 0] == theirs[:, -1]).all())
                self.assertTrue((mine[:, -1] == theirs[:, 0]).all())

    def test_states_differ_only_in_the_passage(self):
        _, doors = setup(24)
        self.assertEqual(box_door.state_changes(doors), [])
        for side in box_door.SIDES:
            self.assertFalse((doors[side]["closed"] == doors[side]["open"]).all())
            self.assertFalse((doors[side]["closed"] == doors[side]["locked"]).all())

    def test_leaf_light_follows_the_wall(self):
        pieces, doors = setup(32)
        light = box_door.leaf_light(doors)
        self.assertGreater(light["down"], light["side-right"])
        self.assertGreater(light["side-right"], light["side"])
        self.assertGreater(light["side"], light["up"])

    def test_one_leaf_lit_apart_is_named(self):
        pieces, doors = setup(32)
        self.assertTrue(next(r for r in box_door.checks(doors, pieces) if r["id"] == "doorLight")["ok"])
        brighter = doors["side"]["closed"].astype(float)
        brighter[..., :3] *= 1.3
        doors["side"]["closed"] = np.clip(brighter, 0, 255).astype(np.uint8)
        self.assertFalse(next(r for r in box_door.checks(doors, pieces) if r["id"] == "doorLight")["ok"])

    def test_closed_and_open_doors_stand_apart_on_any_wall(self):
        """Dark walls (as 「재질 밝기 그대로」 leaves them), lit ones and pale ones, on dark, plain and bright floors: the
        closed leaf stands apart from its wall face and the floor, the open door's lit lines from its passage and the
        floor, and the leaves keep their walls' order."""
        base = box_wall.compose(blue_stone(), 32)
        floors = [None, np.full((32, 32, 3), (30, 26, 22), np.uint8), np.full((32, 32, 3), (70, 52, 38), np.uint8),
                  np.full((32, 32, 3), (190, 180, 168), np.uint8)]
        for scale in (0.45, 1.0, 1.6):
            pieces = [{role: np.concatenate((np.clip(tile[..., :3] * scale, 0, 255), tile[..., 3:]), axis=2).astype(np.uint8)
                       for role, tile in variant.items()} for variant in base]
            for floor in floors:
                doors = box_door.compose(pieces, box_door.leaf_sample(planks(), 32), floor=floor)
                rows = {row["id"]: row for row in box_door.checks(doors, pieces, floor)}
                for name in ("doorLeaf", "doorLines", "doorLight", "doorSeams", "doorStates"):
                    if scale > 1 and floor is not None and floor.mean() > 150 and name == "doorLines":
                        continue  # a lit line cannot stand above a floor this pale; 05 says so (below)
                    self.assertTrue(rows[name]["ok"], (scale, None if floor is None else floor[0, 0], rows[name]))

    def test_a_leaf_lost_in_its_wall_is_named(self):
        pieces, doors = setup(32)
        flat = box_door.compose(pieces, box_door.leaf_sample(planks(), 32))
        face = box_door.wall_light(pieces)
        for side in box_door.SIDES:
            picture = flat[side]["closed"].astype(float)
            picture[..., :3] *= face[box_door.FACE_OF[side]] / box_door.leaf_light(flat)[side]
            flat[side]["closed"] = np.clip(picture, 0, 255).astype(np.uint8)
        rows = {row["id"]: row for row in box_door.checks(flat, pieces)}
        self.assertFalse(rows["doorLeaf"]["ok"], rows["doorLeaf"])

    def test_a_colour_difference_just_short_never_reads_as_the_least(self):
        row = box_door.leaf_check({"up": 0.05996, "down": 0.0712}, 0.06, True)
        self.assertFalse(row["ok"])
        self.assertIn("up 0.059, down 0.071 (최소 0.060)", row["detail"])

    def test_lit_lines_lost_on_a_pale_floor_are_named(self):
        pieces = box_wall.compose(blue_stone(), 32)
        floor = np.full((32, 32, 3), (250, 250, 250), np.uint8)
        doors = box_door.compose(pieces, box_door.leaf_sample(planks(), 32), floor=floor)
        rows = {row["id"]: row for row in box_door.checks(doors, pieces, floor)}
        self.assertFalse(rows["doorLines"]["ok"], rows["doorLines"])

    def test_a_locked_cell_drawn_as_closed_is_named(self):
        """리뷰 7: 잠김 painted over with the 닫힘 picture on every side keeps its frame, yet it is no longer locked."""
        pieces, doors = setup(32)
        for side in box_door.SIDES:
            doors[side]["locked"] = doors[side]["closed"].copy()
        row = next(r for r in box_door.checks(doors, pieces) if r["id"] == "doorStates")
        self.assertFalse(row["ok"], row)
        self.assertIn("up closed=locked", row["detail"])

    def test_checks_after_the_palette(self):
        pieces, doors = setup(16)
        atlas = box_door.atlas(doors)
        palette = sorted({"#%02x%02x%02x" % tuple(c) for c in box_wall.atlas(pieces)[..., :3].reshape(-1, 3)})[:40]
        palette += ["#5a3018", "#8a5030", "#b07040", "#3c200f"]
        walls = to_palette(box_wall.atlas(pieces), palette)
        mapped = box_door.from_atlas(to_palette(atlas, palette), 16)
        rows = box_door.checks(mapped, box_wall.from_atlas(walls, 16))
        self.assertTrue(next(row for row in rows if row["id"] == "doorSeams")["ok"], rows)

    def test_a_broken_end_is_named(self):
        pieces, doors = setup(32)
        doors["up"]["closed"] = doors["up"]["closed"].copy()
        doors["up"]["closed"][:, 0, :3] = (255, 0, 255)
        row = next(row for row in box_door.checks(doors, pieces) if row["id"] == "doorSeams")
        self.assertFalse(row["ok"])
        self.assertIn("up closed", row["detail"])

    def test_atlas_round_trip_and_states_subset(self):
        _, doors = setup(16)
        states = ("closed", "open")
        picture = box_door.atlas(doors, states)
        self.assertEqual(picture.shape, (4 * 16, 2 * 16, 4))
        back = box_door.from_atlas(picture, 16, states)
        self.assertTrue((back["side-right"]["open"] == doors["side-right"]["open"]).all())

    def test_sample_room_puts_a_frame_on_each_door(self):
        pieces, doors = setup(16)
        self.assertEqual(sorted(box_door.room_doors(box_wall.DOOR_ROOM).values()), sorted(box_door.SIDES))
        room = box_door.render_room(pieces, doors, "closed")
        self.assertTrue((room[0:16, 3 * 16:4 * 16] == doors["up"]["closed"]).all())


if __name__ == "__main__":
    unittest.main()
