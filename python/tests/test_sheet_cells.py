"""W137: a drawing that reaches over its sheet cell goes to its own cut."""
import tempfile
import unittest
from pathlib import Path

import numpy as np

import picture_pixels as pp
import sheet_cells
from test_picture_pixels import RULES

RED, BLUE, GREY = (200, 60, 50, 255), (40, 80, 220, 255), (120, 120, 120, 255)
CUTS = [dict(cutId="a", cell=1, grounded=False), dict(cutId="b", cell=2, grounded=False)]


def bodies():
    """Two 320 px cells of a 64-cell canvas (5 px to a dot), a body in the middle of each."""
    sheet = np.zeros((320, 640, 4), np.uint8)
    sheet[50:290, 110:210] = RED
    sheet[50:290, 430:530] = BLUE
    return sheet


def cells(sheet, cuts=CUTS):
    return sheet_cells.split(sheet, 1, 2, cuts, 5)


class SheetCells(unittest.TestCase):
    def assert_as_drawn(self, sheet):
        for index, (cell, cut, joined, edge) in enumerate(cells(sheet)):
            np.testing.assert_array_equal(cell, sheet[:, 320 * index:320 * (index + 1)])
            self.assertIs(cut, CUTS[index])
            self.assertEqual((joined, edge), (False, None))

    def test_a_weapon_over_the_edge_stays_with_its_body(self):
        sheet = bodies()
        sheet[100:120, 280:430] = GREY  # 40 px into the first cell
        cuts = [CUTS[0], dict(CUTS[1], head=dict(x=.5, y=.25, width=.25, height=.5), regions=[
            dict(id="hand", part="hand", box=dict(x=0, y=.25, width=.125, height=.125), outline=[[0, .25], [.125, .25], [0, .375]]),
            dict(id="eye", part="feature", visibility="visible", sample=dict(x=.1, y=.1, width=.1, height=.1), outline=[[0, 0], [1, 0], [0, 1]])])]
        (first, _, _, _), (second, cut, joined, edge) = cells(sheet, cuts)
        self.assertFalse((first == GREY).all(2).any())
        self.assertEqual(second.shape, (320, 400, 4))  # 40 px on both sides, so the middle stays
        self.assertEqual((second == GREY).all(2).sum(), 20 * 150)
        self.assertEqual((joined, edge), (False, False))
        self.assertEqual(cut["head"], dict(x=.5, y=.25, width=.2, height=.5))
        hand, eye = cut["regions"]
        self.assertEqual(hand["box"], dict(x=.1, y=.25, width=.1, height=.125))
        self.assertEqual(hand["outline"][1], [.2, .25])
        self.assertEqual(eye["sample"], dict(x=.1, y=.1, width=.1, height=.1))

    def test_a_weapon_over_the_lower_edge(self):
        sheet = np.rot90(bodies(), axes=(1, 0)).copy()
        sheet[280:430, 100:120] = GREY
        (first, *_), (second, *_) = sheet_cells.split(sheet, 2, 1, CUTS, 5)
        self.assertEqual((first.shape[0], second.shape[0]), (320, 400))
        self.assertFalse((first == GREY).all(2).any())

    def test_nothing_changes_for_less_than_a_dot(self):
        self.assert_as_drawn(bodies())
        sheet = bodies()
        sheet[100:120, 316:430] = GREY
        self.assert_as_drawn(sheet)

    def test_a_loose_piece_over_the_edge_goes_to_the_nearest_body(self):
        sheet = bodies()
        sheet[100:140, 290:410] = GREY
        (first, *_), (second, *_) = cells(sheet)
        self.assertFalse((first == GREY).all(2).any())
        self.assertEqual((second == GREY).all(2).sum(), 40 * 120)

    def test_a_loose_piece_inside_a_cell_stays_unless_it_all_but_touches_another_body(self):
        sheet = bodies()
        sheet[100:140, 270:310] = GREY  # nearer to its own body
        sheet[200:240, 330:350] = GREY  # nearer to its own cell's body too
        self.assert_as_drawn(sheet)
        sheet = bodies()
        sheet[100:120, 210:318] = RED
        sheet[90:130, 321:361] = GREY  # the head of the first body's weapon, a thin gap past the edge
        (first, *_), (second, *_) = cells(sheet)
        self.assertEqual((first == GREY).all(2).sum(), 40 * 40)
        self.assertFalse((second == GREY).all(2).any())

    def test_bodies_drawn_into_each_other_are_left_and_named(self):
        sheet = bodies()
        sheet[100:120, 210:430] = GREY
        for index, (cell, _, joined, _) in enumerate(cells(sheet)):
            np.testing.assert_array_equal(cell, sheet[:, 320 * index:320 * (index + 1)])
            self.assertTrue(joined)

    def test_a_weapon_into_an_empty_cell_leaves_it_empty(self):
        sheet = bodies()
        sheet[:, 320:] = 0
        sheet[100:120, 210:400] = GREY
        (first, _, joined, _), (second, *_) = cells(sheet)
        self.assertFalse(joined)
        self.assertEqual((first == GREY).all(2).sum(), 20 * 190)
        self.assertFalse(second[..., 3].any())

    def test_the_canvas_gets_the_whole_weapon(self):
        sheet = bodies()
        sheet[100:120, 280:430] = GREY
        with tempfile.TemporaryDirectory() as folder:
            spec = dict(kind="motion", width=64, height=64, characterHeight=48, groundY=62, rows=1, columns=2, cuts=CUTS,
                        palette=dict(colors=["#c83c32", "#2850dc", "#787878"]), draftMethod="area", rules=RULES)
            first, second = pp.process(spec, sheet, sheet, Path(folder))["cuts"]
            self.assertEqual((first["clipped"], second["clipped"], first["touches"], second["touches"]), (0, 0, False, False))
            draft = pp.pixel.load_rgba(second["draft"])
            self.assertEqual((draft[..., :3] == 120).all(2).sum(), 4 * 30)
            sheet[100:120, 260:640] = GREY
            wide = pp.process(spec, sheet, sheet, Path(folder))["cuts"][1]
            self.assertEqual(wide["over"], [12, 0])
            self.assertTrue(wide["touches"])


if __name__ == "__main__":
    unittest.main()
