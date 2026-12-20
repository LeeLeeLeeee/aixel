import json
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python"))

import box_wall
import quarter_box_wall as quarter

FIXTURE = json.loads((ROOT / "tests/fixtures/quarter-box-wall.json").read_text())


class QuarterBoxWallTest(unittest.TestCase):
    def test_geometry(self):
        wall = FIXTURE["wall"]
        for key, value in quarter.geometry(wall["tileSize"]).items():
            self.assertEqual(wall[key], value)
        self.assertEqual(quarter.geometry(10)["anchor"], [5, 18])
        self.assertEqual(quarter.geometry(12)["lowHeight"], 2)
        for size in (6, 9, 66):
            with self.assertRaises(ValueError):
                quarter.geometry(size)

    def test_joins(self):
        front = set(quarter.RULES["front"])
        back = set(quarter.RULES["clockwise"]) - front
        transitions = {role for role in box_wall.ROLES
                       if front.intersection(role.split("-")) and back.intersection(role.split("-"))}
        self.assertEqual(transitions, set(quarter.RULES["transition"]))
        self.assertEqual(quarter.RULES["cornerSteps"], 4)
        self.assertEqual(quarter.RULES["banks"], ["high", "low"])
        self.assertEqual(quarter.atlas("bottom", 3, 2, 3), (1, 2))
        self.assertEqual(quarter.atlas("bottom", 3, 2, 3, True), (1, 5))

    def test_positions(self):
        for case in FIXTURE["positions"]:
            expected = case["expected"].copy()
            expected["floor"] = expected.pop("shade")
            self.assertEqual(quarter.positions(case["tileSize"], case["rows"], case["u"], case["v"]), expected)

    def test_rotated_rooms(self):
        self.assertEqual([case["name"] for case in FIXTURE["cases"]],
                         ["rect", "L", "cross", "branch", "diagonal", "passage", "thick", "open"])
        for case in FIXTURE["cases"]:
            self.assertEqual(len(case["picks"]), 8)
            for pick in case["picks"]:
                with self.subTest(room=case["name"], r=pick["r"], low=pick["lowFrontWalls"]):
                    result = quarter.room_pieces(case["rows"], pick["r"], pick["lowFrontWalls"])
                    self.assertEqual(list(map(list, result.unfit)), pick["unfit"])
                    self.assertEqual(list(map(list, result.unclosed)), pick["unclosed"])
                    table = [["DD" if c == "D" else "--" for c in row] for row in result.rows]
                    for (x, y), (column, row) in result.pieces.items():
                        table[y][x] = f"{column:x}{row}"
                    expected = [re.sub(r"s[0-3]", "--", line) for line in pick["table"]]
                    self.assertEqual(["".join(line) for line in table], expected)
