import json
import tempfile
import unittest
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

    def test_support_foot_above_weapon_and_mask_exclusions(self):
        a = np.zeros((64, 64, 4), np.uint8)
        a[12:55, 16:32] = a[20:57, 36:40] = [75, 100, 125, 255]
        regions = [region("hand", .25, "hand"), region("sleeve", .375),
                   dict(id="support", part="foot", box=dict(x=.25, y=.75, width=.25, height=.125))]
        args = dict(cuts=[dict(cell=1, cutId="left", grounded=True, regions=regions)])
        cut = self.run_sheet(a, groundY=57, **args)["cuts"][0]
        self.assertEqual(cut["y"], 3)
        self.assertEqual(cut["belowFloor"], 2)
        self.assertIn(30*64+20, cut["allowed"])
        self.assertNotIn(30*64+25, cut["allowed"])
        clipped = self.run_sheet(a, **args)["cuts"][0]
        self.assertEqual(clipped["clipped"], 4)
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
