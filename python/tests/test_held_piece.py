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


if __name__ == "__main__":
    unittest.main()
