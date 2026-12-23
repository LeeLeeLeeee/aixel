"""W96 quarter door sets (docs/contracts/w96-box-door.md, 「쿼터뷰」): frames drawn by rule for a quarter box wall set."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import box_door
import quarter_box_door as door
import quarter_box_synthesis as q
from quarter_box_wall import geometry
from test_w95_box_wall import blue_stone
from test_w96_box_door import planks

PYTHON = Path(__file__).resolve().parents[1]
SIZES = (8, 10, 14, 18, 32, 64)


def setup(size, count=2, material=None, floor=None, states=door.STATES):
    atlas = q.compose(material if material is not None else blue_stone(), size, count)
    return atlas, door.compose(atlas, box_door.leaf_sample(planks(), size), size, states, floor)


def failed(rows):
    return [row["id"] for row in rows if not row["ok"]]


class QuarterDoorTest(unittest.TestCase):
    def test_every_size_passes_its_checks(self):
        for size in SIZES:
            for count in (1, 4) if size == 32 else (2,):
                atlas, doors = setup(size, count)
                self.assertEqual(failed(door.checks(doors, atlas, size)), [], (size, count))

    def test_a_drawn_leaf_is_measured_before_it_is_confirmed(self):
        """01's report names every frame's wall and gives a leaf the same row 05 will."""
        import stage
        size = 16
        atlas = q.compose(blue_stone(), size, 2)
        with tempfile.TemporaryDirectory() as folder:
            run = Path(folder)
            (run / "out").mkdir()
            Image.fromarray(atlas).save(run / "wall.png")
            spec = {"palette": None, "maxColors": 16, "candidates": ["candidate-1", "candidate-2", "empty", "missing"],
                    "kindSpec": {"kind": "door", "door": {"view": "quarter", "tileSize": size, "states": list(door.STATES), "directArt": True}}}
            wall = stage.door_leaf_report({**spec, "candidates": []}, run)["walls"]
            self.assertEqual(set(wall), {door.frame_name(*key) for key in door.FRAMES})
            for name, colour in (("candidate-1", wall["up 높게"]), ("candidate-2", "#d06020"), ("empty", (0, 0, 0, 0))):
                Image.new("RGBA", (size, size), colour).save(run / "out" / f"{name}.png")
            leaves = stage.door_leaf_report(spec, run)["leaves"]
            self.assertEqual({name: row["ok"] for name, row in leaves.items()}, {"candidate-1": False, "candidate-2": True}, leaves)
            image, _ = stage.box_door_pixelize(np.asarray(Image.open(run / "out" / "candidate-2.png")), spec, run)
            rows = door.checks(door.from_atlas(image, size, door.STATES), atlas, size, bounded=True)
            self.assertEqual(next(row["detail"] for row in rows if row["id"] == "doorLeaf"), leaves["candidate-2"]["text"])

    def test_frames_are_wall_cells_with_the_wall_anchor(self):
        self.assertEqual(door.FRAMES, (("up", "high"), ("down", "high"), ("side", "high"), ("side-right", "high"),
                                       ("down", "low"), ("side-right", "low")))
        for size in (10, 32):
            _, doors = setup(size)
            for key, frames in doors.items():
                for state, picture in frames.items():
                    self.assertEqual(picture.shape, (2 * size, size, 4), (size, key, state))
                    self.assertTrue(set(np.unique(picture[..., 3])) <= {0, 255})
                    np.testing.assert_array_equal(picture[..., 3] == 255, door.regions(*key, size, state)["opaque"])

    def test_low_frames_stay_at_the_low_wall_height(self):
        for size in SIZES:
            dim = geometry(size)
            _, doors = setup(size)
            floor_top = dim["highHeight"]  # the floor diamond's first row in a T × 2T cell
            for (side, bank), frames in doors.items():
                rows = np.flatnonzero((np.concatenate(list(frames.values()), axis=1)[..., 3] == 255).any(axis=1))
                lowest_allowed = floor_top - (dim["lowHeight"] if bank == "low" else dim["highHeight"])
                self.assertGreaterEqual(rows.min(), lowest_allowed, (size, side, bank))
                if bank == "low":
                    self.assertLess(rows.max() - rows.min(), dim["lowHeight"] + size // 2 + 1)

    def test_a_small_low_lock_keeps_its_plate_and_hole(self):
        """Review 2: at T=8 the low doors' lock plate is clipped by the leaf's top; it keeps a hole all the same."""
        for size in range(8, 66, 2):
            _, doors = setup(size)
            for key, frames in doors.items():
                part = door.regions(*key, size, "locked")
                self.assertTrue(part["lock"].any() and part["hole"].any(), (size, key))
                picture = frames["locked"].astype(int)
                self.assertGreaterEqual(door.distance(picture[part["lock"], :3].mean(0), picture[part["hole"], :3].mean(0)),
                                        door.RULES["stateApart"], (size, key))

    def test_locked_must_differ_from_closed_by_colour_not_by_any_change(self):
        """Review 3: a locked frame that is the closed one with a few pixels nudged by one level is named, as is one
        whose plate is there but whose hole is the plate's colour."""
        atlas, doors = setup(32)
        nudged = {key: {state: picture.copy() for state, picture in frames.items()} for key, frames in doors.items()}
        picture = nudged["down", "low"]["closed"].copy()
        leaf = door.regions("down", "low", 32, "closed")["leaf"]
        ys, xs = np.nonzero(leaf)
        picture[ys[:6], xs[:6], 0] = np.where(picture[ys[:6], xs[:6], 0] > 0, picture[ys[:6], xs[:6], 0] - 1, 1)
        nudged["down", "low"]["locked"] = picture
        row = next(row for row in door.checks(nudged, atlas, 32) if row["id"] == "doorStates")
        self.assertFalse(row["ok"])
        self.assertIn("down 낮게 closed=locked", row["detail"])
        self.assertIn("구멍이 없는 잠김 · down 낮게", row["detail"])
        filled = {key: {state: picture.copy() for state, picture in frames.items()} for key, frames in doors.items()}
        part = door.regions("up", "high", 32, "locked")
        locked = filled["up", "high"]["locked"]
        locked[part["hole"]] = locked[part["lock"]][0]
        row = next(row for row in door.checks(filled, atlas, 32) if row["id"] == "doorStates")
        self.assertFalse(row["ok"])
        self.assertIn("구멍이 없는 잠김 · up 높게", row["detail"])

    def test_the_jamb_line_lies_on_a_neighbouring_wall_wherever_the_room_puts_the_door(self):
        """Review 5: rooms round each cell's place once, so a T=14 piece beside a door sits a pixel up or down by
        the door's place; the lit jamb line is drawn only where a neighbour's end covers it either way."""
        from quarter_box_wall import positions
        for size in (10, 14, 18, 32):
            atlas, doors = setup(size)
            for (side, bank), frames in doors.items():
                role = door.ROLE_OF[side]
                wall = door.wall_surface(role, size, bank).band > 0
                line = door.regions(side, bank, size, "open")["jambLine"]
                for start in range(4):
                    cells = [(start + i, 0) for i in range(3)] if role in ("top", "bottom") else [(0, start + i) for i in range(3)]
                    at = {cell: positions(size, 8, *cell)["wall"] for cell in cells}
                    covered = np.zeros((12 * size, 12 * size), bool)
                    for cell in (cells[0], cells[2]):
                        x, y = at[cell][0] + 2 * size, at[cell][1] + 2 * size
                        covered[y:y + 2 * size, x:x + size] |= wall
                    x, y = at[cells[1]][0] + 2 * size, at[cells[1]][1] + 2 * size
                    self.assertTrue(covered[y:y + 2 * size, x:x + size][line].all(), (size, side, bank, start))

    def test_the_whole_cell_is_the_doorway_and_a_narrow_passage_is_named(self):
        """The frame draws none of the wall: the neighbouring pieces' own ends are its jambs, so the passage between
        them is as wide as a cell with no wall (the research's one-cell threshold), high and low."""
        atlas, doors = setup(32, 4)
        for (side, bank), frames in doors.items():
            part = door.regions(side, bank, 32, "open")
            self.assertFalse((frames["open"][..., 3] == 255)[~(part["line"] | part["jambLine"])].any(), (side, bank))
            # The open frame between its walls: the passage shows as the wall's band leaves it, n − band of n.
            self.assertGreaterEqual(door.passage_width(atlas, frames, 32, side, bank), 0.5, (side, bank))
        narrow = {key: {state: picture.copy() for state, picture in frames.items()} for key, frames in doors.items()}
        leaf = door.regions("up", "high", 32, "closed")["leaf"]
        picture = narrow["up", "high"]["open"]
        picture[leaf] = narrow["up", "high"]["closed"][leaf]
        picture[leaf, 3] = 255
        row = next(row for row in door.checks(narrow, atlas, 32) if row["id"] == "doorPassage")
        self.assertFalse(row["ok"])
        self.assertIn("up 높게 0.00", row["detail"])

    def test_states_differ_only_in_the_opening_and_a_lock_drawn_closed_is_named(self):
        atlas, doors = setup(32)
        for key, frames in doors.items():
            opening = np.zeros(frames["closed"].shape[:2], bool)
            for state in frames:
                part = door.regions(*key, 32, state)
                opening |= part["leaf"] | part["threshold"] | part["jambLine"]
            self.assertTrue((frames["closed"] != frames["open"]).any(axis=-1)[opening].mean() > .5, key)
        doors["down", "low"]["locked"] = doors["down", "low"]["closed"].copy()
        row = next(row for row in door.checks(doors, atlas, 32) if row["id"] == "doorStates")
        self.assertFalse(row["ok"])
        self.assertIn("down 낮게 closed=locked", row["detail"])

    def test_closed_leaves_stand_apart_from_wall_and_floor(self):
        for floor in (None, np.full((8, 8, 4), (40, 34, 30, 255), np.uint8), np.full((8, 8, 4), (150, 140, 120, 255), np.uint8)):
            atlas, doors = setup(32, floor=floor)
            rows = {row["id"]: row for row in door.checks(doors, atlas, 32, floor)}
            self.assertTrue(rows["doorLeaf"]["ok"], rows["doorLeaf"]["detail"])
            self.assertTrue(rows["doorLight"]["ok"], rows["doorLight"]["detail"])
        atlas, doors = setup(32)
        lost = {key: dict(frames) for key, frames in doors.items()}
        picture = lost["side", "high"]["closed"].copy()
        leaf = door.regions("side", "high", 32, "closed")["leaf"]
        picture[leaf, :3] = door.wall_piece(atlas, 32, "left", "high")[leaf, :3]
        lost["side", "high"]["closed"] = picture
        row = next(row for row in door.checks(lost, atlas, 32) if row["id"] == "doorLeaf")
        self.assertFalse(row["ok"])

    def test_lit_lines_lost_on_a_pale_floor_are_named(self):
        atlas, doors = setup(32)
        pale = np.full((8, 8, 4), 250, np.uint8)
        row = next(row for row in door.checks(doors, atlas, 32, pale) if row["id"] == "doorLines")
        self.assertFalse(row["ok"])

    def test_atlas_round_trip_and_alpha(self):
        states = ["closed", "open"]
        atlas, doors = setup(14, states=states)
        picture = door.to_atlas(doors, states)
        self.assertEqual(picture.shape[1::-1], door.canvas(14, states))
        back = door.from_atlas(picture, 14, states)
        for key in door.FRAMES:
            for state in states:
                np.testing.assert_array_equal(back[key][state], doors[key][state])
        np.testing.assert_array_equal(picture[..., 3] == 255, door.alpha(14, states))

    def test_sample_rooms_put_a_frame_on_each_door(self):
        atlas, doors = setup(16)
        sheet = door.review(atlas, doors, 16)
        closed, opened = door.rooms(atlas, doors, 16, "closed"), door.rooms(atlas, doors, 16, "open")
        locked = door.rooms(atlas, doors, 16, "locked")
        self.assertEqual(sheet.size, (3 * closed.width, closed.height))
        width = closed.width // 4
        for turn in range(4):
            for state, room in enumerate((closed, opened, locked)):
                x = (turn * 3 + state) * width
                np.testing.assert_array_equal(np.asarray(sheet)[:, x:x + width],
                                              np.asarray(room)[:, turn * width:(turn + 1) * width])
        self.assertFalse(np.array_equal(np.asarray(closed), np.asarray(opened)))
        self.assertFalse(np.array_equal(np.asarray(closed), np.asarray(locked)))
        # Turning the room and lowering its front walls changes which frames stand where.
        height = closed.height // (2 * len(q.LIGHT["rooms"]))
        first = np.asarray(closed)[:height, :width]
        self.assertFalse(np.array_equal(first, np.asarray(closed)[height:2 * height, :width]))
        self.assertFalse(np.array_equal(first, np.asarray(closed)[:height, width:2 * width]))


class QuarterDoorStageTest(unittest.TestCase):
    """02 → 03 → 05 through stage.py and kinds.py, as the app runs them."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.size, self.states = 16, ["closed", "open", "locked"]
        self.walls = q.compose(blue_stone(), self.size, 2)

    def tearDown(self):
        self.temp.cleanup()

    def spec(self):
        return {"view": "quarter", "tileSize": self.size, "wall": "w", "leaf": "l", "states": self.states, "exitSet": "test_doors"}

    def stage(self, name, picture, **spec):
        folder = self.root / name
        folder.mkdir()
        Image.fromarray(picture).save(folder / "input.png")
        Image.fromarray(self.walls).save(folder / "wall.png")
        width, height = door.canvas(self.size, self.states)
        (folder / "input.json").write_text(json.dumps({
            "width": width, "height": height, "characterHeight": height, "maxColors": 32, "widen": False, "check": False,
            "palette": None, "outline": "darkest", "fromDesign": False, "fromScene": False, "cells": None, "reason": None,
            "inputs": [], "fit": "box-door", "skip": [], "requiredColors": [], "kindSpec": {"kind": "door", "door": self.spec()}, **spec,
        }))
        run = subprocess.run([sys.executable, "-B", str(PYTHON / "stage.py"), str(folder)], capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr[-2000:])
        report = json.loads((folder / "checks.json").read_text())
        result = folder / "result.png"
        return report, np.asarray(Image.open(result).convert("RGBA")) if result.exists() else None

    def test_pixel_clean_and_finish(self):
        report, composed = self.stage("pixel", planks(), stageId="02-pixel", fromDesign=True)
        self.assertEqual(composed.shape[1::-1], door.canvas(self.size, self.states))
        self.assertEqual([row["id"] for row in report["checks"] if not row["ok"]], [])
        report, clean = self.stage("clean", composed, stageId="03-clean", palette=report["palette"])
        self.assertEqual([row["id"] for row in report["checks"] if not row["ok"]], [])
        # A pixel painted outside a frame's outline is named on 04's checks.
        stray = clean.copy()
        stray[0, 0] = (10, 10, 10, 255)
        bad, _ = self.stage("check", stray, stageId="04-touch", palette=report["palette"], check=True)
        self.assertIn("alpha", [row["id"] for row in bad["checks"] if not row["ok"]])
        folder = self.root / "finish"
        folder.mkdir()
        Image.fromarray(clean).save(folder / "picture.png")
        Image.fromarray(self.walls).save(folder / "wall.png")
        (folder / "in.json").write_text(json.dumps({
            "mode": "door", "sourceHash": "x", "args": {},
            "spec": {"kind": "door", "char": "doors", "door": self.spec(), "criteria": {"palette": {"colors": report["palette"]}}},
        }))
        subprocess.run([sys.executable, "-B", str(PYTHON / "kinds.py"), str(folder)], capture_output=True, text=True, check=True)
        checks = json.loads((folder / "out/checks.json").read_text())
        checks = checks["checks"] if isinstance(checks, dict) else checks
        self.assertEqual([row["id"] for row in checks if not row["ok"]], [])
        self.assertTrue({"doorPassage", "doorLight", "doorLeaf", "doorLines", "doorStates"} <= {row["id"] for row in checks})
        room = next((folder / "out").rglob("room.png"))
        with Image.open(room) as image:
            self.assertEqual(image.width % 8, 0)


if __name__ == "__main__":
    unittest.main()
