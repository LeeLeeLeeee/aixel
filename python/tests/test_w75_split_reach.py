"""W75 split: a painted cell the 3D model does not cover went to the bone whose line it lay beside, however far: the
seal's head top row went to the far front flipper 34 cells away, the rat's nose tip to the near front foot. Those few
cells made the part's half thickness 32 and 35 cells, and the hidden fill of that thickness took the seal's whole
head and collar into the flipper and the rat's near lower foreleg into the foot. Fixtures: the cut inputs of the W75
써 보기 물개 and 태엽 쥐 (`rig.json`, `base.png`, `model.json` as the app wrote them)."""
from pathlib import Path
import sys
import shutil
import tempfile
import unittest
from unittest import mock

import numpy as np

TOOLS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOLS))

import part_checks  # noqa: E402
import rig2d  # noqa: E402
from rig_io import read_json, write_json  # noqa: E402
import split  # noqa: E402
from split_pkg import hidden_fill, segment  # noqa: E402

FIXTURES = Path(__file__).resolve().parent / "fixtures"


def cut(name):
    with tempfile.TemporaryDirectory() as temp:
        out = Path(temp)
        split.parts_split({"base": "base.png", "skeleton": "rig.json"}, FIXTURES / name, out)
        rig, parts = rig2d.load(out)
        slots, images = split.layout(rig, parts)
    top = np.full(images[0].shape[:2], -1)
    for i, img in enumerate(images):
        top[img[..., 3] > 0] = i
    names = [s["part"] for s in slots]
    return rig, names, images, top


class BodyEdgeTest(unittest.TestCase):
    def test_joint_report_moves_descendants(self):
        names = ["base", "turn", "tip"]
        slots = [{"name": n, "bone": n, "part": n} for n in names]
        rig = {"slots": slots, "canvas": [32, 24], "bones": [
            {"name": "base", "parent": None, "pivot": [12, 18]},
            {"name": "turn", "parent": "base", "pivot": [12, 10]},
            {"name": "tip", "parent": "turn", "pivot": [9, 8]}]}
        images = [np.zeros((24, 32, 4), np.uint8) for _ in names]
        images[0][11:21, 4:22] = (20, 30, 40, 255)
        images[1][4:10, 4:22] = (100, 110, 120, 255)
        images[2][10, 4:22] = (150, 160, 170, 255)
        parts = {n: {"at": [0, 0], "img": img} for n, img in zip(names, images)}
        rest = rig2d.compose(rig, parts, rig2d.SETUP, cache={})[0]
        with tempfile.TemporaryDirectory() as temp:
            report = part_checks.connection_check(rig, parts, names, images, Path(temp))
        joint = next(row for row in report if row["part"] == "turn")
        y, x = np.indices(rest.shape[:2])
        near = ((x - 12) ** 2 + (y - 10) ** 2 <= joint["radius"] ** 2) & part_checks.grow(images[0][..., 3] > 0, 2)
        gaps = []
        for row in joint["poses"]:
            pose = {**rig2d.SETUP, "rot": {"turn": row["angle"]}}
            turned = rig2d.compose(rig, parts, pose, cache={})[0]
            expected = part_checks.cell_list(near & (rest[..., 3] > 0) & (turned[..., 3] == 0))
            gaps.extend(expected)
            self.assertEqual(row["gapCells"], expected)
        self.assertTrue(gaps)

    def test_seam_fills_a_rotating_layer_behind_its_parent(self):
        names = ["turn", "base"]
        slots = [{"name": n, "bone": n, "part": n} for n in names]
        rig = {"slots": slots, "canvas": [32, 24], "bones": [
            {"name": "base", "parent": None, "pivot": [12, 18]},
            {"name": "turn", "parent": "base", "pivot": [10, 10]}]}
        images = [np.zeros((24, 32, 4), np.uint8) for _ in names]
        images[0][4:11, 5:22] = (120, 130, 140, 255)
        images[1][11:21, 5:22] = (20, 30, 40, 255)
        parts = {n: {"at": [0, 0], "img": img.copy()} for n, img in zip(names, images)}

        def draw(angle=0):
            return rig2d.compose(rig, parts, {**rig2d.SETUP, "rot": {"turn": angle}}, cache={})[0]

        rest, before = draw(), draw(-15)
        locked = np.zeros((24, 32), bool)
        locked[11, 15] = True
        rig["edits"] = [{"part": "base", "cells": [], "clearHidden": [{"part": "turn", "cells": [[16, 11]]}]}]
        count = hidden_fill.seam_underpaint(rig, slots, images, parts, locked)
        self.assertGreater(count, 0)
        self.assertEqual(count, int(np.count_nonzero(parts["turn"]["img"][..., 3]) - np.count_nonzero(images[0][..., 3])))
        self.assertFalse(parts["turn"]["img"][locked, 3].any())
        self.assertFalse(parts["turn"]["img"][11, 16, 3])
        np.testing.assert_array_equal(draw(), rest)
        np.testing.assert_array_equal(parts["base"]["img"], images[1])
        self.assertGreater(((rest[..., 3] > 0) & (before[..., 3] == 0)).sum(),
                           ((rest[..., 3] > 0) & (draw(-15)[..., 3] == 0)).sum())

    def test_extra_underpaint_does_not_leave_a_crumb_when_cover_is_hidden(self):
        back = np.zeros((12, 16, 4), np.uint8)
        front = np.zeros_like(back)
        back[4:8, 2:7] = (20, 30, 40, 255)
        front[4:8, 6:14] = (120, 130, 140, 255)
        painted = back.copy()
        painted[5, 7] = painted[5, 11] = (20, 30, 40, 255)
        layers = [back, front]

        kept, count = split.keep_seam_without_crumbs(layers, 0, painted, None)

        self.assertEqual(count, 1)
        self.assertEqual(kept[5, 7, 3], 255)
        self.assertEqual(kept[5, 11, 3], 0)
        np.testing.assert_array_equal(part_checks.compose(layers), part_checks.compose([back, front]))
        self.assertFalse(any(cells.any() for cells in split.crumbs(layers, None)))

    def test_setup_seam_only_fills_newly_exposed_unedited_cells(self):
        for x0 in (5, 9, 12):
            with self.subTest(x0=x0):
                slots = [{"name": n, "bone": n, "part": n} for n in ("base", "turn")]
                rig = {"slots": slots, "canvas": [32, 24], "bones": [
                    {"name": "base", "parent": None, "pivot": [x0 + 3, 18]},
                    {"name": "turn", "parent": "base", "pivot": [x0 + 2, 10]}]}
                images = [np.zeros((24, 32, 4), np.uint8) for _ in slots]
                images[0][11:21, x0:x0 + 10] = [20, 30, 40, 255]
                images[1][4:11, x0 - 1:x0 + 11] = [120, 130, 140, 255]
                if x0 == 12:
                    # The thin connector does not reach the gap at the outer seam.
                    slots.insert(1, {"name": "connector", "bone": "connector", "part": "connector"})
                    rig["bones"][1]["parent"] = "connector"
                    rig["bones"].insert(1, {"name": "connector", "parent": "base", "pivot": [x0 + 2, 12]})
                    connector = np.zeros_like(images[0])
                    connector[10:14, x0 + 2] = [60, 70, 80, 255]
                    images.insert(1, connector)
                parts = {s["part"]: {"at": [0, 0], "img": img.copy()} for s, img in zip(slots, images)}
                def draw(angle=0):
                    return rig2d.compose(rig, parts, {**rig2d.SETUP, "rot": {"turn": angle}}, cache={})[0]
                rest = draw()
                before = draw(-15)
                locked = np.zeros((24, 32), bool)
                locked[10, x0:x0 + 4] = True
                rig["edits"] = [{"part": "turn", "cells": [], "clearHidden": [{"part": "base", "cells": [[x0 + 8, 10]]}]}]
                count = hidden_fill.seam_underpaint(rig, slots, images, parts, locked)
                self.assertGreater(count, 0)
                self.assertEqual(count, int(np.count_nonzero(parts["base"]["img"][..., 3]) - np.count_nonzero(images[0][..., 3])))
                self.assertFalse(parts["base"]["img"][locked, 3].any())
                self.assertFalse(parts["base"]["img"][10, x0 + 8, 3])
                np.testing.assert_array_equal(draw(), rest)
                self.assertGreater(np.count_nonzero(draw(-15)[..., 3]), np.count_nonzero(before[..., 3]))
                np.testing.assert_array_equal(parts["turn"]["img"], images[-1])

    def test_turning_a_wide_joint_keeps_the_exposed_strip_but_not_the_whole_cover(self):
        slots = [{"bone": name, "part": name} for name in ("body", "arm")]
        rig = {"slots": slots, "model": {"parts": ["body"], "silhouettes": {"body": [[0, 0]]}},
               "bones": [{"name": "body", "parent": None, "pivot": [8, 14]},
                         {"name": "arm", "parent": "body", "pivot": [8, 8]}]}
        images = [np.zeros((16, 16, 4), np.uint8) for _ in slots]
        images[0][8:, :, 3] = 255
        images[1][:9, 2:15, 3] = 255
        limits = hidden_fill.fill_limits(rig, slots, images, segment.model_silhouettes(rig, slots, (16, 16)))
        self.assertEqual(set(limits), {0})
        self.assertTrue(limits[0][0, 0])
        self.assertTrue(limits[0][8, 3])
        self.assertTrue(limits[0][8, 13])
        self.assertFalse(limits[0][6, 8])
        self.assertFalse(limits[0][0, 3])
        del rig["model"]
        self.assertFalse(hidden_fill.fill_limits(rig, slots, images, segment.model_silhouettes(rig, slots, (16, 16))))

    def test_only_a_new_cut_trims_an_oversized_fill_and_review_does_not_ask_for_it_back(self):
        slots = [{"bone": name, "part": name} for name in ("arm", "body")]
        rig = {"slots": slots, "model": {"parts": ["arm"], "silhouettes": {"arm": [[3, 3], [4, 3]]}},
               "bones": [{"name": name, "parent": None, "pivot": [3, 3]} for name in ("arm", "body")]}
        images = [np.zeros((16, 16, 4), np.uint8) for _ in slots]
        images[0][3, 3, 3] = 255
        images[1][:, 4:, 3] = 255
        fill = images[1][..., 3] > 0
        images[0][fill] = images[1][fill]
        hidden_fill.limit_fill(rig, slots, images, [None, None], cutting=True)
        self.assertEqual(int((images[0][..., 3] > 0).sum()), 2)
        before = images[0].copy()
        additions = [fill & (images[0][..., 3] == 0), None]
        hidden_fill.limit_fill(rig, slots, images, additions)
        self.assertFalse(additions[0].any())
        np.testing.assert_array_equal(images[0], before)
        rig["symbols"] = {".": None, "a": "#000000"}
        rig["ik"] = {}
        with tempfile.TemporaryDirectory() as temp, mock.patch.object(hidden_fill, "whole", return_value=[fill & (images[0][..., 3] == 0), None]):
            for slot in slots:
                (Path(temp) / (slot["part"] + ".json")).touch()
            self.assertEqual(hidden_fill.complete(rig, slots, images, None, Path(temp)), {})

    def test_vote_cannot_take_a_connected_body_edge_past_the_arm_reach(self):
        skeleton = {"bones": [{"name": "head", "side": "centre"}, {"name": "arm", "side": "near"}]}
        slots = [{"bone": "head"}, {"bone": "arm"}]
        model = np.array([[-1] * 10 + [1]])
        found = np.array([[0] * 10 + [1]])
        owner = np.array([[1] * 7 + [0, 1, 0, 1]])
        before = owner.copy()
        before[0, :2] = 0
        segment.restore_body_edges(owner, before, model, found, skeleton, slots)
        # The separate arm cell at x=8 and the model itself stay with the arm.
        self.assertEqual(owner.tolist(), [[0] * 8 + [1, 0, 1]])


class SealFlipperTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rig, cls.names, cls.images, cls.top = cut("w75_seal")

    def cells(self, part):
        return self.images[self.names.index(part)][..., 3] > 0

    def test_the_neck_top_row_goes_to_the_body_not_the_far_flipper(self):
        row = self.top[22, 102:112]
        self.assertTrue((row >= 0).all())
        self.assertLessEqual({self.names[i] for i in row}, {"head", "body_1"})

    def test_the_front_flippers_stay_under_the_shoulder(self):
        # The flippers hang from the shoulder (104, 46); the head runs from row 18 and column 112 to the nose at 150.
        # They held boxes of 70x44 cells from row 19 to column 149 over the head and collar.
        for part in ("flip_l_lo", "flip_l_up"):
            ys, xs = np.nonzero(self.cells(part))
            self.assertGreaterEqual(int(ys.min()), 36, part)
            self.assertLessEqual(int(xs.max()), 130, part)

    def test_the_detached_flipper_projection_cannot_trim_its_drawing(self):
        i = self.names.index("flip_l_lo")
        slots = [s for s in self.rig["slots"] if s["part"] in self.names]
        model = segment.model_silhouettes(self.rig, slots, self.top.shape)[i]
        self.assertFalse((segment.grow(model) & (self.top == i)).any())
        self.assertEqual(int((self.cells("flip_l_lo") & (self.top != i)).sum()), 253)

    def test_the_far_flipper_is_no_longer_half_the_seal(self):
        # 1,943 cells before, with a half thickness of 32 cells.
        self.assertLess(int(self.cells("flip_l_lo").sum()), 400)
        self.assertLess(self.rig["thickness"]["flip_l_lo"], 8)


class SealBellTest(unittest.TestCase):
    """W75real2-04: the collar's bell hangs under the neck where the model's far front flipper lies, so 25 of its
    cells went to that flipper and broke off with it in the pose pictures. A patch of one colour shared by a far side
    part and the head or body, in a colour that is not that far limb's own, goes to the head or body."""

    @classmethod
    def setUpClass(cls):
        cls.rig, cls.names, cls.images, cls.top = cut("w75_seal")
        from PIL import Image
        cls.base = np.array(Image.open(FIXTURES / "w75_seal" / "base.png").convert("RGBA"))

    def test_the_bell_stays_with_the_collar(self):
        brass = {(94, 44, 30), (138, 63, 34), (176, 106, 82), (58, 30, 26)}
        bell = [(y, x) for y in range(46, 56) for x in range(112, 128)
                if self.base[y, x, 3] and tuple(int(v) for v in self.base[y, x, :3]) in brass]
        self.assertGreater(len(bell), 40)
        owners = {self.names[self.top[y, x]] for y, x in bell}
        self.assertLessEqual(owners, {"head", "body_1"})

    def test_the_far_flipper_keeps_its_own_colour(self):
        ys, xs = np.nonzero(self.top == self.names.index("flip_l_up"))
        self.assertGreater(len(ys), 60)


class RatForelegTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rig, cls.names, cls.images, cls.top = cut("w75_rat")

    def test_the_nose_tip_stays_in_the_head(self):
        nose = self.top[28:36, 90:96]
        owners = {self.names[i] for i in nose[nose >= 0]}
        self.assertEqual(owners, {"head"})

    def test_the_near_front_foot_stays_at_the_foot(self):
        ys, _ = np.nonzero(self.images[self.names.index("fl_r_foot")][..., 3])
        self.assertGreaterEqual(int(ys.min()), 55)
        self.assertLess(self.rig["thickness"]["fl_r_foot"], 6)

    def test_the_near_lower_foreleg_shows(self):
        self.assertGreater(int((self.top == self.names.index("fl_r_lo")).sum()), 10)


def reach_check(name, old_cut=False):
    """The 「모형보다 넓은 부위」 check on the fixture cut; old_cut: as it was cut before W75 (the nearest bone for every
    cell the model does not cover)."""
    with tempfile.TemporaryDirectory() as temp:
        out = Path(temp) / "cut"
        out.mkdir()
        with (mock.patch.object(segment, "astray", (lambda owner, *_: owner) if old_cut else segment.astray),
              mock.patch.object(hidden_fill, "fill_limits", (lambda *_: {}) if old_cut else hidden_fill.fill_limits)):
            split.parts_split({"base": "base.png", "skeleton": "rig.json"}, FIXTURES / name, out)
        shutil.copy(FIXTURES / name / "model.json", out / "model.json")
        (out / "review").mkdir()
        checks = split.parts_review({"base": "base.png", "rig": "."}, out, out / "review")["checks"]
    return next(c for c in checks if c["id"] == "partReach")


class PartReachCheckTest(unittest.TestCase):
    def test_the_old_seal_cut_is_stopped_by_its_flippers(self):
        check = reach_check("w75_seal", old_cut=True)
        self.assertFalse(check["ok"])
        self.assertEqual(set(check["parts"]), {"flip_l_lo", "flip_l_up"})
        self.assertTrue(check["detail"].startswith("flip_l_lo 가려진 칸 "), check["detail"])

    def test_the_new_seal_and_rat_cuts_pass(self):
        for name in ("w75_seal", "w75_rat"):
            self.assertTrue(reach_check(name)["ok"], name)

    def review_ids(self, keep_model):
        # The cut's rig.json carries the model; a folder checked again (or filled) has no separate model.json.
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp)
            split.parts_split({"base": "base.png", "skeleton": "rig.json"}, FIXTURES / "w75_rat", out)
            rig = read_json(out / "rig.json")
            self.assertIn("mask", rig["model"])
            if not keep_model:
                write_json(out / "rig.json", {k: v for k, v in rig.items() if k != "model"})
            (out / "review").mkdir()
            return [c["id"] for c in split.parts_review({"base": "base.png", "rig": "."}, out, out / "review")["checks"]]

    def test_the_model_inside_the_rig_is_judged_too(self):
        self.assertIn("partReach", self.review_ids(keep_model=True))

    def test_no_model_no_check(self):
        self.assertNotIn("partReach", self.review_ids(keep_model=False))


class EmptyAndTinyWordsTest(unittest.TestCase):
    def test_the_two_checks_say_which_cells_they_count(self):
        # The far upper foreleg hides whole behind the chest: it has hidden cells but shows none. 「빈 부위 통과 · 칸이
        # 하나도 없는 부위 없음」 beside 「작은 부위 · 왼 앞다리 위 0칸」 read as a contradiction.
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp)
            split.parts_split({"base": "base.png", "skeleton": "rig.json"}, FIXTURES / "w75_rat", out)
            (out / "review").mkdir()
            checks = {c["id"]: c for c in split.parts_review({"base": "base.png", "rig": "."}, out, out / "review")["checks"]}
        self.assertEqual(checks["emptyParts"]["detail"], "가려진 칸까지 세면 모든 부위에 칸이 있음")
        self.assertIn("fl_l_up 보이는 칸 0칸(가려진 칸만 있음)", checks["tinyParts"]["detail"])
        self.assertTrue(checks["tinyParts"]["detail"].startswith("보이는 칸이 적은 부위: "))

    def test_a_part_with_no_cell_at_all_is_not_said_to_have_hidden_cells(self):
        # W75 리뷰: a folded wing drawn without cells was 「칸이 하나도 없는 부위」 under 빈 부위 and 「가려진 칸만 있음」
        # under 작은 부위.
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp)
            split.parts_split({"base": "base.png", "skeleton": "rig.json"}, FIXTURES / "w75_rat", out)
            write_json(out / "parts" / "fl_l_up.json", {"at": [0, 0], "rows": ["."]})
            (out / "review").mkdir()
            checks = {c["id"]: c for c in split.parts_review({"base": "base.png", "rig": "."}, out, out / "review")["checks"]}
        self.assertEqual(checks["emptyParts"]["parts"], ["fl_l_up"])
        self.assertNotIn("fl_l_up 보이는 칸 0칸(가려진 칸만 있음)", checks["tinyParts"]["detail"])
        self.assertIn("fl_l_up 칸 없음(가려진 칸도 없음)", checks["tinyParts"]["detail"])


if __name__ == "__main__":
    unittest.main()
