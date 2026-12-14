"""W55a: a held item's pixels off the hand's own bone go to the hand, not to the nearest bone (the shin beside it)."""
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest import mock

import numpy as np

TOOLS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOLS))

import split  # noqa: E402
from rig_io import read_json  # noqa: E402
from split_pkg import segment  # noqa: E402

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "hero_sword"
# The wooden sword below the right hand of the guide's 모험가 (72×72), away from the legs.
SWORD = (slice(44, 57), slice(13, 21))


class HeldPieceTest(unittest.TestCase):
    def setUp(self):
        rig = split.with_model(read_json(FIXTURE / "rig.json"), FIXTURE)
        self.base, self.colors, self.line, self.mats = split.inputs({"base": "base.png"}, FIXTURE, rig)
        self.rig = rig
        self.slots = [s for s in rig["slots"] if s["part"] is not None and not s.get("fx")]
        self.names = [s["part"] for s in self.slots]

    def owner(self):
        return segment.assign(self.base, self.rig, self.slots, self.line, self.mats, self.rig.get("edits", []))

    def test_the_whole_sword_goes_to_the_hand_holding_it(self):
        owner = self.owner()
        sword = owner[SWORD][self.base[SWORD][..., 3] > 0]
        self.assertGreater(len(sword), 30)
        self.assertEqual({self.names[i] for i in np.unique(sword)}, {"hand_r"})

    def test_only_cells_touching_a_hand_move(self):
        # The pelvis's cells lie off its bone line too but touch no hand: every part but the sword's keeps its cells.
        # W75: the cells past the model's outline (astray()) now give the blade to the hand before this step, so the
        # step is measured on the nearest bone's cut, as a rig without a 3D model is cut.
        with mock.patch.object(segment, "astray", lambda owner, *_: owner):
            with mock.patch.object(segment, "held_pieces", lambda *args: None, create=True):
                before = self.owner()
            after = self.owner()
        moved = before != after
        self.assertTrue(moved.any())
        self.assertEqual(set(np.unique(after[moved]).tolist()), {self.names.index("hand_r")})
        self.assertEqual(set(np.unique(before[moved]).tolist()), {self.names.index("leg_r_lo")})

    def test_the_shin_is_not_measured_with_the_blade(self):
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp)
            segment.cut(self.base, out, self.rig, self.colors, self.line, self.mats, self.rig.get("edits", []), "base.png")
            split.save_base(self.base, out, read_json(out / "rig.json"))
            shutil.copy(FIXTURE / "model.json", out / "model.json")
            (out / "fill").mkdir()
            split.parts_fill({"rig": ".", "base": "base.png"}, out, out / "fill")
            thickness = read_json(out / "fill" / "rig.json")["thickness"]
        self.assertLess(thickness["leg_r_lo"], 6)


class HeldPieceLimitsTest(unittest.TestCase):
    """W55a review: a cape or tail piece beside a hand stays its own; the hand gets only what it plainly holds."""

    SKELETON = {
        "bones": [{"name": "arm_r_lo", "parent": None}, {"name": "hand_r", "parent": "arm_r_lo"},
                  {"name": "arm_l_lo", "parent": None}, {"name": "hand_l", "parent": "arm_l_lo"}],
        "ground_y": 13,
        "ik": {"arm_r": {"bones": ["arm_r_lo"]}, "arm_l": {"bones": ["arm_l_lo"]}},
    }

    def moved(self, names, boxes, cores, locked_cells=()):
        """{(from, to): cells} after held_pieces on a 14×18 split of (part, (x0, y0, x1, y1)) boxes."""
        slots = [{"part": n, "bone": n} for n in names]
        owner = np.full((14, 18), -1)
        for part, (x0, y0, x1, y1) in boxes:
            owner[y0:y1, x0:x1] = names.index(part)
        keep = np.zeros((len(names), *owner.shape), bool)
        for part, x, y in cores:
            keep[names.index(part), y, x] = True
        locked = np.zeros(owner.shape, bool)
        for x, y in locked_cells:
            locked[y, x] = True
        before = owner.copy()
        segment.held_pieces(owner, self.SKELETON, slots, locked, keep)
        changed = before != owner
        return {(names[a], names[b]): int(((before == a) & (owner == b)).sum())
                for a, b in set(zip(before[changed].tolist(), owner[changed].tolist()))}

    def test_a_cape_piece_as_much_beside_the_trunk_as_the_hand_stays(self):
        boxes = [("torso", (1, 1, 8, 4)), ("torso", (4, 4, 5, 9)), ("cape", (5, 1, 8, 4)), ("cape", (5, 6, 8, 9)),
                 ("hand_r", (8, 6, 10, 9))]
        self.assertEqual(self.moved(["torso", "cape", "hand_r"], boxes, [("cape", 6, 2)]), {})

    def test_a_grounded_tail_piece_stays(self):
        boxes = [("tail", (2, 11, 5, 14)), ("tail", (9, 11, 12, 14)), ("hand_r", (12, 10, 14, 13))]
        self.assertEqual(self.moved(["tail", "hand_r"], boxes, [("tail", 3, 12)]), {})

    def test_of_two_hands_the_one_along_its_edge_takes_it_in_any_order(self):
        boxes = [("hand_l", (10, 7, 12, 8)), ("hand_r", (5, 4, 6, 7)), ("torso", (6, 4, 10, 7)), ("torso", (10, 0, 14, 3))]
        for names in (["torso", "hand_l", "hand_r"], ["torso", "hand_r", "hand_l"]):
            self.assertEqual(self.moved(names, boxes, [("torso", 11, 1)]), {("torso", "hand_r"): 12})

    def test_one_cell_the_person_set_keeps_the_whole_piece(self):
        boxes = [("tail", (2, 1, 5, 4)), ("tail", (9, 9, 12, 12)), ("hand_r", (12, 9, 14, 12))]
        self.assertEqual(self.moved(["tail", "hand_r"], boxes, [("tail", 3, 2)], locked_cells=[(10, 10)]), {})

    def test_a_moved_piece_pulls_no_other(self):
        # The cape piece is the hand's; the tail piece touches only the cape piece and stays a tail.
        boxes = [("cape", (0, 0, 4, 3)), ("tail", (10, 0, 14, 3)), ("cape", (4, 6, 7, 9)), ("hand_r", (7, 5, 9, 10)),
                 ("tail", (4, 9, 5, 11))]
        self.assertEqual(self.moved(["cape", "tail", "hand_r"], boxes, [("cape", 1, 1), ("tail", 11, 1)]),
                         {("cape", "hand_r"): 9})


if __name__ == "__main__":
    unittest.main()
