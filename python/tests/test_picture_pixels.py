import json
import tempfile
import unittest
from time import process_time
from pathlib import Path

import numpy as np
from PIL import Image

import picture_pixels as pp
import pixel
import stage

HERE = Path(__file__).parent
RULES = json.loads((HERE.parents[1] / 'resources/stages/picture-pixels.json').read_text())


def region(name, x, part="color"):
    return dict(id=name, part=part, box=dict(x=x, y=.25, width=.25, height=.5))


class PicturePixels(unittest.TestCase):
    def run_sheet(self, picture, source=None, **options):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        spec = dict(kind="motion", width=64, height=64, characterHeight=48, groundY=62,
                    rows=1, columns=1, cuts=[dict(cell=1, cutId="a", grounded=False)],
                    palette=dict(maxColors=24), draftMethod="area", rules=RULES)
        spec.update(options)
        return pp.process(spec, picture if source is None else source, picture, Path(root.name))

    def test_hands_land_on_the_drawn_hand(self):
        """Two blue hands on a body, one of them found in two pieces: each middle is where its colour ends up."""
        for steady in (None, {}):
            sheet = np.zeros((640, 640, 4), np.uint8)
            sheet[100:600, 220:420] = 200, 60, 50, 255
            sheet[303:363, 423:483] = 40, 80, 220, 255
            piece = lambda name, x, y, w, h: dict(id=name, part="hand", box=dict(x=x/640, y=y/640, width=w/640, height=h/640))
            regions = [piece("a", 423, 303, 30, 60), piece("a", 453, 303, 30, 60), dict(id="face", part="face", box=dict(x=.4, y=.2, width=.1, height=.1))]
            options = dict(steady=steady) if steady is not None else {}
            cut = self.run_sheet(sheet, palette=dict(colors=["#c83c32", "#2850dc"]), **options,
                                 cuts=[dict(cell=1, cutId="a", grounded=False, regions=regions)])["cuts"][0]
            ys, xs = np.nonzero(np.array(Image.open(cut["draft"]))[..., 2] == 220)
            (hand,) = cut["hands"]
            self.assertLess(abs(hand["x"] - xs.mean() - .5), .6)
            self.assertLess(abs(hand["y"] - ys.mean() - .5), .6)

    def test_a_wider_canvas_holds_the_same_picture_where_it_was_drawn(self):
        """A bar from the middle past the right edge, and a body near it: both ask for the same cells on each side."""
        sheet = np.zeros((640, 640, 4), np.uint8)
        sheet[100:600, 280:360] = 200, 60, 50, 255
        aside, past = sheet.copy(), np.zeros((640, 1280, 4), np.uint8)
        past[:, :640] = sheet
        past[300:340, 60:740] = 200, 60, 50, 255
        options = dict(source=sheet, palette=dict(colors=["#c83c32"]), columns=2)
        cuts = [dict(cell=1, cutId="a", grounded=False)]
        cut = self.run_sheet(past, cuts=cuts, **options)["cuts"][0]
        self.assertEqual((cut["over"], cut["lack"], cut["pulled"]), ([4, 0], 10, 0))
        wide = self.run_sheet(past, cuts=cuts, **options, width=84, sheetWidth=64)["cuts"][0]
        self.assertEqual((wide["clipped"], wide.get("lack")), (0, None))
        drawn = np.array(Image.open(wide["draft"]))
        self.assertEqual((np.ptp(np.nonzero(drawn[..., 3])[1]) + 1, np.nonzero(drawn[:20, :, 3])[1].min()), (68, 38))

        aside[300:340, 340:640] = 200, 60, 50, 255
        past[:, :] = 0
        past[:, :640] = aside
        past[300:340, 640:700] = 200, 60, 50, 255
        cut = self.run_sheet(past, cuts=cuts, **options)["cuts"][0]
        self.assertEqual((cut["clipped"], cut["lack"], cut["pulled"]), (0, 6, -6))

    def test_common_period_local_phase_retains_both_eyes(self):
        sheet = np.array(Image.open(HERE / 'fixtures/picture-grid.png').convert("RGBA"))
        old, fit = pixel.block_mode(sheet[418:836, :418], 340/48, 0, 340/48, 0)
        self.assertLess(fit, .70)
        self.assertFalse((old[17:19, 27:29, :3].mean(2) < 50).any())
        base = np.array(Image.open(HERE / 'fixtures/picture-base.png').convert("RGBA"))
        result = self.run_sheet(sheet, source=base, rows=3, columns=3, palette=dict(colors=stage.suggested_palette(base, 32)),
                                cuts=[dict(cell=i, cutId=str(i), grounded=True) for i in range(1, 10)])
        cut = result["cuts"][3]
        self.assertFalse(result["cuts"][-1]["drawn"])
        self.assertEqual(cut["grid"]["offset"], [.5, 4.75])
        self.assertAlmostEqual(cut["grid"]["step"], 6.897)
        final = np.array(Image.open(cut["draft"]))
        dark = (final[..., :3].mean(2) < 60) & (final[..., 3] == 255)
        for x in [27, 31]:
            self.assertGreaterEqual(dark[cut["y"]+17:cut["y"]+21, cut["x"]+x:cut["x"]+x+2].sum(), 3)

    def test_area_uses_locally_supported_colors_and_keeps_a_thin_stroke(self):
        source = np.full((16, 16, 4), 255, np.uint8)
        source[..., :3] = 232
        source[0, :, :3] = 20
        source[4:6, [0, 3], :3] = 20
        source[8:12, :2, :3] = 20
        source[8:, 12:, 3] = 0
        cut = dict(regions=[])
        spec = dict(kind="motion", rules=RULES, draftMethod="area")
        colors = ["#141414", "#6b6b6b", "#acacac", "#e8e8e8"]
        draft, _, _, _ = pp.sample_cell(spec, cut, source, np.zeros(source.shape[:2]), colors,
                                        dict(method="area"), 1, 4, 4)
        self.assertTrue((draft[0, :, :3] == 20).all())
        self.assertEqual(tuple(draft[1, 0, :3]), (232, 232, 232))
        self.assertIn(tuple(draft[2, 0, :3]), [(20,)*3, (232,)*3])
        self.assertEqual(draft[3, 3, 3], 0)

    def test_area_does_not_break_a_thick_band_at_a_stepped_edge(self):
        source = np.full((8, 8, 4), 255, np.uint8)
        source[3:7, :4, :3] = 0
        source[4:, 4:, :3] = 0
        draft = np.array([[[255]*4, [255]*4], [[0, 0, 0, 255], [0, 0, 0, 255]]], np.uint8)
        pp.keep_area_colors(source, draft)
        np.testing.assert_array_equal(draft[..., 0], [[255, 255], [0, 0]])

    def test_area_preserves_one_pixel_lines_between_eight_pixel_footprints(self):
        source = np.full((32, 32, 4), 255, np.uint8)
        source[11, :, :3] = 0
        source[19, [2, 5, 12, 13], :3] = 0
        draft = np.full((4, 4, 4), 255, np.uint8)
        pp.keep_area_colors(source, draft)
        np.testing.assert_array_equal(draft[..., 0], [[255]*4, [0]*4, [255]*4, [255]*4])

    def test_area_batches_large_image_color_counts(self):
        source = np.full((1024, 1024, 4), 255, np.uint8)
        source[:, 1::2, :3] = 100
        draft = np.full((512, 512, 4), 255, np.uint8)
        start = process_time()
        pp.keep_area_colors(source, draft)
        self.assertLess(process_time() - start, .8)

    def test_area_uses_exact_box_bounds_for_fractional_scale(self):
        source = np.full((1, 13, 4), 255, np.uint8)
        source[0, 6, :3] = 240  # BOX rounds this source column out of both footprints.
        draft = np.full((1, 6, 4), 255, np.uint8)
        draft[0, 3, :3] = 240
        pp.keep_area_colors(source, draft)
        np.testing.assert_array_equal(draft, 255)

    def test_reference_includes_one_and_two_pixel_accents(self):
        reference = np.zeros((64, 64, 4), np.uint8)
        reference[8:56, 20:44] = [34, 51, 68, 255]
        reference[23, 27, :3] = 255
        reference[23, 35:37, :3] = 255
        reference[36:38, 31:33, :3] = 255
        result = self.run_sheet(reference, palette=dict(colors=["#223344", "#ffffff"]))
        self.assertEqual(sorted(c["minCount"] for c in result["cuts"][0]["accentChecks"]), [1, 1, 2])

    def test_reference_accent_stays_at_the_face_when_the_tail_extends(self):
        reference = np.zeros((64, 64, 4), np.uint8)
        reference[8:56, 20:44] = [34, 51, 68, 255]
        reference[28:30, 30:32, :3] = 255
        moved = reference.copy()
        moved[43:45, 8:20] = [34, 51, 68, 255]
        result = self.run_sheet(moved, source=reference, palette=dict(colors=["#223344", "#ffffff"]))
        cut = result["cuts"][0]
        image = np.array(Image.open(cut["draft"]))
        ys, xs = np.where((image == 255).all(2))
        [check] = cut["accentChecks"]
        self.assertTrue(len(xs) > 0)
        self.assertTrue(np.all((check["left"] <= xs) & (xs < check["right"]) &
                               (check["top"] <= ys) & (ys < check["bottom"])), (check, xs, ys))

    def test_color_collision_and_bounded_extraction(self):
        a = np.zeros((64, 64, 4), np.uint8)
        a[16:48, 16:32] = [240, 180, 140, 255]
        a[16:48, 32:48] = [240, 200, 90, 255]
        regions = [region("a", .25, "face"), region("b", .5)]
        args = dict(features=[dict(id=r["id"], sample=r["box"]) for r in regions],
                    cuts=[dict(cell=1, cutId="a", grounded=False, regions=regions)])
        palette = ['#f0be70', '#de9976', '#121111']
        self.assertEqual(len(np.unique(pixel.to_palette(a, palette)[16, 16:48], axis=0)), 1)
        result = self.run_sheet(a, palette=dict(colors=palette), **args)
        self.assertEqual(result["palette"], palette)
        self.assertNotEqual(result["featureColors"]["a"], result["featureColors"]["b"])
        self.assertEqual(len(np.unique(np.array(Image.open(result["cuts"][0]["draft"]))[16, 16:48], axis=0)), 2)
        limited = self.run_sheet(a, palette=dict(colors=palette[:1]), **args)
        self.assertIn("색 구분 어려움", str(limited["cuts"][0]["warnings"]))
        extracted = self.run_sheet(a, palette=dict(maxColors=2), **args)
        self.assertEqual(set(extracted["palette"]), {"#f0b48c", "#f0c85a"})

    def test_transparent_sample_and_invalid_palette_reference(self):
        image = np.zeros((64, 64, 4), np.uint8)
        image[12:48, 30:48] = [90, 75, 50, 255]
        sample = dict(id="a", sample=region("a", 0)["box"])
        result = self.run_sheet(image, features=[sample])
        self.assertEqual(result["featureColors"], {})
        self.assertEqual(result["palette"], ["#5a4b32"])
        with self.assertRaisesRegex(ValueError, "팔레트"):
            self.run_sheet(image, featureColors={"a": [1]}, palette=dict(colors=["#5a4b32"]))

    def test_three_distinct_tones_keep_order_when_two_compete_for_lightest(self):
        image = np.full((10, 10, 4), 255, np.uint8)
        image[:6, :, :3] = 70
        image[6:9, :, :3] = 85
        image[9:, :, :3] = 100
        spec = dict(rules=RULES, features=[dict(id="a", sample=dict(x=0, y=0, width=1, height=1))],
                    palette=dict(colors=["#505050", "#3c3c3c", "#464646"]))
        _, _, assigned, warnings = pp.choose_colors(spec, image)
        self.assertEqual(assigned["a"], [1, 2, 0])
        self.assertFalse(warnings)

    def test_recover_each_support_before_selecting_lowest(self):
        image = np.zeros((64, 64, 4), np.uint8)
        image[14:63, 16:22] = image[14:61, 30:36] = [75, 100, 125, 255]
        feet = [dict(id=str(x), part="foot", box=dict(x=x/64, y=54/64, width=6/64, height=(end-54)/64))
                for x, end in ((16, 60), (30, 61))]
        cut = self.run_sheet(image, groundY=57, cuts=[dict(cell=1, cutId="a", grounded=True, regions=feet)])["cuts"][0]
        self.assertEqual((cut["y"], cut["footY"], cut["belowFloor"]), (-5, 57, 0))

    def test_unmarked_hem_below_exact_support_does_not_move_foot(self):
        image = np.zeros((64, 64, 4), np.uint8)
        image[14:60, 16:22] = [75, 100, 125, 255]
        foot = dict(id="shoe", part="foot", box=dict(x=16/64, y=54/64, width=6/64, height=6/64))
        for width, color in ((4, [75, 100, 125, 255]), (6, [230, 50, 40, 255])):
            image[60:62, 16:16+width] = color
            cut = self.run_sheet(image, groundY=61, cuts=[dict(cell=1, cutId="a", grounded=True, regions=[foot])])["cuts"][0]
            with self.subTest(width=width):
                self.assertEqual((cut["y"], cut["footY"], cut["belowFloor"]), (2, 61, 2))

    def test_short_support_box_never_clips_shoe(self):
        # Same 5-pixel sole, with the foot box ending 0, 1 or 2 rows above it.
        image = np.zeros((64, 64, 4), np.uint8)
        image[14:62, 24:29] = [75, 100, 125, 255]
        for short in (2, 1, 0):
            foot = dict(id="shoe", part="foot", box=dict(x=24/64, y=54/64, width=5/64, height=(8-short)/64))
            cut = self.run_sheet(image, cuts=[dict(cell=1, cutId="a", grounded=True, regions=[foot])])["cuts"][0]
            with self.subTest(short=short):
                self.assertEqual(cut["clipped"], 0)
                self.assertEqual(cut["footY"], 62)
                self.assertEqual(cut["belowFloor"], 0)
                ys = np.nonzero(np.array(Image.open(cut["draft"]))[..., 3])[0]
                self.assertEqual((ys.max(), len(ys)), (62, 48*5))

    def test_sole_stops_at_a_gap_a_narrow_blade_or_another_region(self):
        foot = dict(id="shoe", part="foot", box=dict(x=24/64, y=54/64, width=5/64, height=6/64))
        for kind in ("gap", "blade", "color"):
            image = np.zeros((64, 64, 4), np.uint8)
            image[14:61, 24:29] = image[62, 24:29] = [75, 100, 125, 255]
            regions = [foot]
            if kind == "blade":
                image[61, 24:26] = [75, 100, 125, 255]
            if kind == "color":
                image[61, 24:29] = [75, 100, 125, 255]
                regions.append(dict(id="coat", part="color", box=dict(x=24/64, y=61/64, width=5/64, height=1/64)))
            cut = self.run_sheet(image, groundY=57, cuts=[dict(cell=1, cutId="a", grounded=True, regions=regions)])["cuts"][0]
            with self.subTest(kind=kind):
                self.assertEqual((cut["y"], cut["footY"], cut["belowFloor"]), (-3, 57, 2))

    def test_reduced_supports_are_separate_and_ignore_a_long_attachment(self):
        image = np.zeros((128, 128, 4), np.uint8)
        image[26:122, 48:56] = image[26:124, 72:80] = [75, 100, 125, 255]
        # Both marks end at row 58 after reduction. Only the left shoe ends within half its width.
        feet = [dict(id=str(x), part="foot", box=dict(x=x/128, y=110/128, width=8/128, height=9/128))
                for x in (48, 72)]
        cut = self.run_sheet(image, cuts=[dict(cell=1, cutId="a", grounded=True, regions=feet)])["cuts"][0]
        self.assertEqual((cut["y"], cut["footY"], cut["belowFloor"]), (2, 62, 1))

    def test_taller_than_canvas_cannot_be_placed(self):
        image = np.zeros((64, 64, 4), np.uint8)
        image[2:62, 24:29] = [75, 100, 125, 255]
        cut = self.run_sheet(image, previousScale=dict(step=.75, cellStep=1))["cuts"][0]
        self.assertGreater(cut["clipped"], 0)

    def test_support_foot_above_weapon_and_mask_exclusions(self):
        a = np.zeros((64, 64, 4), np.uint8)
        a[12:55, 16:32] = a[20:57, 36:40] = [75, 100, 125, 255]
        regions = [region("hand", .25, "hand"), region("sleeve", .375),
                   dict(id="support", part="foot", box=dict(x=.25, y=.75, width=.25, height=.125))]
        regions[0]["outline"] = [[.25,.25],[.5,.25],[.5,.75],[.25,.75]]
        args = dict(cuts=[dict(cell=1, cutId="left", grounded=True, regions=regions)])
        cut = self.run_sheet(a, groundY=57, **args)["cuts"][0]
        self.assertEqual(cut["y"], 3)
        self.assertEqual(cut["belowFloor"], 2)
        self.assertIn(30*64+20, cut["allowed"])
        self.assertNotIn(30*64+25, cut["allowed"])
        clipped = self.run_sheet(a, **args)["cuts"][0]
        self.assertEqual(clipped["clipped"], 0)
        self.assertEqual(clipped["footY"], 61)
        self.assertEqual(clipped["belowFloor"], 1)
        # A blade that touches the support foot inside its columns.
        a[55:57, 26:28] = [75, 100, 125, 255]
        attached = self.run_sheet(a, groundY=57, **args)["cuts"][0]
        self.assertEqual(attached["y"], 2)
        self.assertEqual(attached["belowFloor"], 1)
        prior = self.run_sheet(a, previousScale=dict(step=3, cellStep=2), **args)
        self.assertEqual(prior["step"], 1.5)

    def test_odd_sheet_air_offsets_and_alpha(self):
        a = np.zeros((101, 203, 4), np.uint8)
        a[20:80, 40:50] = a[10:70, 162:172] = [35, 70, 93, 255]
        args = dict(columns=2, cuts=[dict(cell=i, cutId=str(i), grounded=False) for i in [1, 2]])
        first, second = self.run_sheet(a, **args)["cuts"]
        self.assertEqual(first["grid"]["method"], "area")
        def bounds(cut):
            y, x = np.nonzero(np.array(Image.open(cut["draft"]))[..., 3])
            return y.min(), x.min()
        self.assertLess(bounds(second)[0], bounds(first)[0])
        self.assertGreater(bounds(second)[1], bounds(first)[1])
        for method in ["area", "dominant"]:
            cut = self.run_sheet(a[:, :102], kind="character", draftMethod=method)["cuts"][0]
            self.assertEqual(bounds(cut)[0], 15)
            self.assertEqual(np.array(Image.open(cut["draft"]))[..., 3].nonzero()[0].max(), 62)
        with self.assertRaises(ValueError):
            self.run_sheet(a, kind="character", width=12)

    def figure(self, spear=True, touching=False, **options):
        """A 100x400 body with a face, and a spear 40 taller than the head that stands beside it."""
        a = np.zeros((500, 300, 4), np.uint8)
        a[60:460, 60:160] = 200, 60, 50, 255
        if spear:
            a[20:460, 150 if touching else 180:200] = 40, 80, 220, 255
            a[250:270, 150:190] = 200, 60, 50, 255
        face = dict(id="face", part="face", box=dict(x=80/300, y=80/500, width=50/300, height=40/500))
        options = dict(kind="character", characterHeight=40, palette=dict(colors=["#c83c32", "#2850dc"])) | options
        cuts = [dict(cell=1, cutId="a", grounded=True, regions=options.pop("regions", [face]))]
        cut = self.run_sheet(a, cuts=cuts, **options)["cuts"][0]
        draft = np.array(Image.open(cut["draft"]))
        rows = lambda channel, value: np.flatnonzero((draft[..., channel] == value).any(1))
        return cut, rows(0, 200), rows(2, 220)

    def test_a_weapon_above_the_head_does_not_shrink_the_body(self):
        cut, body, spear = self.figure()
        self.assertEqual((np.ptp(body) + 1, body.max()), (40, 62))
        self.assertEqual((np.ptp(spear) + 1, cut["fit"]["result"]["height"], cut["warnings"]), (44, 44, []))
        self.assertFalse(cut["sizeOff"])

    def test_the_height_check_accepts_the_weapon_the_picture_was_drawn_with(self):
        image = np.zeros((64, 64, 4), np.uint8)
        image[17:63, 20:40] = 200, 60, 50, 255
        spec = dict(width=64, height=64, characterHeight=40, stageId="03-clean")
        height = lambda **more: next(c for c in stage.inspect(image, spec | more, ["#c83c32"]) if c["id"] == "height")
        self.assertEqual((height()["ok"], height(drawnHeight=46)["ok"]), (False, True))

    def test_the_whole_picture_is_fitted_when_the_head_is_not_sure(self):
        plain = self.figure(spear=False)
        self.assertEqual((np.ptp(plain[1]) + 1, plain[0]["warnings"]), (40, []))
        joined = self.figure(touching=True)
        self.assertEqual((np.ptp(joined[2]) + 1, joined[0]["warnings"]), (40, []))
        faceless = self.figure(regions=[])
        self.assertEqual(np.ptp(faceless[2]) + 1, 40)
        self.assertIn("머리를 찾지 못해", faceless[0]["warnings"][0])

    def test_a_canvas_too_low_for_the_weapon_keeps_the_old_size_and_says_how_much_it_needs(self):
        cut, body, spear = self.figure(height=45)
        self.assertEqual(np.ptp(spear) + 1, 40)
        self.assertIn("캔버스 세로가 46px 이상", cut["warnings"][0])

    @staticmethod
    def checker(pitch, shift):
        y, x = np.indices((64, 64))
        col = (x-shift)//pitch
        a = np.zeros((64, 64, 4), np.uint8)
        mask = (col >= 1) & (col <= 5) & (y >= pitch) & (y < 6*pitch)
        a[mask, 3] = 255
        a[mask, 0] = ((col+y//pitch) % 2)[mask]*230
        return a

    def test_phase_preserves_partial_block_width_and_shift(self):
        cells = [self.checker(8, shift) for shift in [1, 7]]
        for method in ["area", "dominant"]:
            cuts = self.run_sheet(np.hstack(cells), columns=2, width=8, height=8, characterHeight=5,
                                  draftMethod=method, cuts=[dict(cell=i, cutId=str(i), grounded=False)
                                                           for i in (1, 2)])["cuts"]
            for cut, cell in zip(cuts, cells):
                self.assertEqual(cut["grid"]["method"], "grid")
                draft = np.array(Image.open(cut["draft"]))
                expected = np.array(Image.fromarray(cell).resize((8, 8), Image.Resampling.BOX))
                np.testing.assert_array_equal(draft[..., 3] > 0, expected[..., 3] >= pixel.ALPHA)

    def test_outlier_pitch_uses_area(self):
        cells = [self.checker(p, 0) for p in [8, 9, 9]]
        cells[0][24:] = 0
        cells[0][:, 24:] = 0
        cuts = self.run_sheet(np.hstack(cells), columns=3, characterHeight=5,
                              cuts=[dict(cell=i, cutId=str(i), grounded=False) for i in (1, 2, 3)])["cuts"]
        self.assertEqual([c["grid"]["method"] for c in cuts], ["area", "grid", "grid"])
        np.testing.assert_array_equal(np.array(Image.open(cuts[0]["draft"])), cells[0])

    def test_touching_boxes_separated_by_transparency_can_share_color(self):
        a = np.zeros((64, 64, 4), np.uint8)
        a[16:48, 16:30] = [240, 180, 140, 255]
        a[16:48, 34:48] = [240, 200, 90, 255]
        regions = [region("a", .25), region("b", .5)]
        result = self.run_sheet(a, features=[dict(id=r["id"], sample=r["box"]) for r in regions],
                                cuts=[dict(cell=1, cutId="a", grounded=False, regions=regions)],
                                palette=dict(colors=["#f0be70", "#de9976"]))
        self.assertEqual(result["featureColors"], {"a": [0], "b": [0]})
        self.assertFalse(result["cuts"][0]["warnings"])

    def test_hand_contour_excludes_unreported_sleeve_and_grip(self):
        a = np.zeros((64, 64, 4), np.uint8)
        a[16:48, 16:32] = [230, 160, 100, 255]
        a[16:24, 16:32] = [30, 60, 90, 255]
        a[30:48, 26:32] = [100, 75, 55, 255]
        hand = region("h", .25, "hand")
        cuts = [dict(cell=1, cutId="a", grounded=False, regions=[hand])]
        self.assertFalse(self.run_sheet(a, cuts=cuts)["cuts"][0]["allowed"])
        hand["outline"] = [[x/64, y/64] for x, y in [(16,24),(32,24),(32,30),(26,30),(26,48),(16,48)]]
        allowed = self.run_sheet(a, cuts=cuts)["cuts"][0]["allowed"]
        self.assertIn(29*64+28, allowed)
        self.assertNotIn(20*64+28, allowed)
        self.assertNotIn(32*64+28, allowed)

    def test_small_eye_sample_excludes_erased_skin(self):
        image = np.zeros((512, 512, 4), np.uint8)
        image[20:24, 20:24] = [230, 160, 100, 255]
        image[20:24, 20] = [10, 20, 30, 255]
        sample = dict(x=20/512, y=20/512, width=4/512, height=4/512,
                      erase=[dict(x=21/512, y=20/512, width=3/512, height=4/512)])
        spec = dict(rules=RULES, features=[dict(id="eye", sample=sample)],
                    palette=dict(colors=["#0a141e", "#e6a064"]))
        self.assertEqual(pp.choose_colors(spec, image)[1]["eye"], ["#0a141e"])
