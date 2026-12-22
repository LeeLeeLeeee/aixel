"""W133: a bent cut of a motion drawn from the model is not a size error; a body drawn too small or large still is.

fixtures/w133-attack: the base picture and the four reduced cuts of real 「공격」 sheets (W129, W131). Cut 3 bends down.
roll28 is a real 「구르기」 of the same character: every cut is curled up, 0.54 to 0.61 of its height.
fall42 is a real 「쓰러지기」 (W129): cut 5 lies flat, 0.29 of its height and 0.88 of its length.
"""
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

import picture_pixels as pp
import stage

HERE = Path(__file__).parent
RULES = json.loads((HERE.parents[1] / 'resources/stages/picture-pixels.json').read_text())
HEIGHTS = dict(hero28=28, knight100=100, hooded43=43)
ZOOM = 4


def picture(name):
    return Image.open(HERE / f'fixtures/w133-attack/{name}.png').convert("RGBA")


class PoseSize(unittest.TestCase):
    def size_off(self, name, scales=(1, 1, 1, 1), cuts=(1, 2, 3, 4), steady=True):
        return [cut["sizeOff"] for cut in self.sheet(name, scales, cuts, steady)]

    def sheet(self, name, scales, cuts, steady=True, area=None):
        """The sheet with each cut's body drawn at its scale, on the row it stood on. `area`: what the cuts beside it are painted with."""
        base = picture(f'{name}-base')
        w, h = base.size
        sheet = Image.new("RGBA", (w * ZOOM * len(cuts), h * ZOOM))
        for i, (cut, scale) in enumerate(zip(cuts, scales)):
            drawn = picture(f'{name}-{cut}')
            body = drawn.crop(drawn.getbbox())
            body = body.resize([round(n * ZOOM * scale) for n in body.size], Image.Resampling.NEAREST)
            sheet.paste(body, (w * ZOOM * i + (w * ZOOM - body.width) // 2, drawn.getbbox()[3] * ZOOM - body.height))
        source = np.array(base)
        spec = dict(kind="motion", width=w, height=h, characterHeight=dict(HEIGHTS, fall42=42, back46=46).get(name, 28), groundY=None, rows=1, columns=len(cuts),
                    cuts=[dict(cell=i + 1, cutId=str(cut), grounded=True) for i, cut in enumerate(cuts)],
                    palette=dict(colors=stage.suggested_palette(source, 32)), draftMethod="area", rules=RULES)
        if steady:
            spec["steady"] = {}
        if area:
            spec["cuts"][0]["redrawFit"] = dict(area=area)
        with tempfile.TemporaryDirectory() as folder:
            result = pp.process(spec, source, np.array(sheet), Path(folder))
            for cut in result["cuts"]:
                cut["area"] = np.count_nonzero(np.array(Image.open(cut["draft"]))[..., 3]) ** .5
        return result["cuts"]

    def test_bent_cut_passes(self):
        for name in HEIGHTS:
            with self.subTest(name):
                self.assertEqual(self.size_off(name), [False] * 4)

    def test_rolling_cuts_pass_and_a_small_roll_is_caught(self):
        self.assertEqual(self.size_off('roll28', steady=False), [True] * 4)
        self.assertEqual(self.size_off('roll28'), [False] * 4)
        self.assertEqual(self.size_off('roll28', (.8,) * 4), [True] * 4)

    def test_lying_cut_passes_and_a_small_one_is_caught(self):
        cuts = (1, 2, 3, 4, 5)
        self.assertEqual(self.size_off('fall42', (1,) * 5, cuts), [False] * 5)
        self.assertEqual(self.size_off('fall42', (1, 1, 1, 1, .75), cuts), [False] * 4 + [True])

    def test_body_with_its_legs_still_up_is_lying(self):
        # W145: 44x24 cells, painted like the cuts beside it, and stopped as 24 cells tall.
        cuts = (1, 2, 3, 4, 5)
        self.assertEqual(self.size_off('back46', (1,) * 5, cuts), [False] * 5)
        self.assertEqual(self.size_off('back46', (1, 1, 1, .75, 1), cuts), [False] * 3 + [True, False])

    def test_bent_cut_drawn_again_alone_passes(self):
        for name in HEIGHTS:
            with self.subTest(name):
                self.assertEqual(self.size_off(name, (1,), (3,)), [False])

    def test_one_cut_drawn_too_small_or_large_is_caught(self):
        # Too large is tried where the canvas has the room, on an upright cut: a bent one stands as tall as the character.
        for name, cut, scale in (('hero28', 1, .75), ('hero28', 3, .75), ('hooded43', 1, .75), ('hooded43', 2, 1.3), ('hooded43', 3, .75)):
            scales = [1] * 4
            scales[cut - 1] = scale
            with self.subTest(name, cut=cut, scale=scale):
                self.assertEqual(self.size_off(name, scales), [i == cut - 1 for i in range(4)])

    def test_one_cut_drawn_again_takes_the_size_of_the_cuts_beside_it(self):
        for name, cut in (('hero28', 3), ('hooded43', 1), ('hooded43', 3), ('fall42', 5)):
            with self.subTest(name, cut=cut):
                [own] = self.sheet(name, (1,), (cut,))
                [small] = self.sheet(name, (.75,), (cut,), area=own["area"])
                self.assertAlmostEqual(small["area"] / own["area"], 1, delta=.04)
                self.assertFalse(small["sizeOff"])
                # A pose may paint a little more or less than the cuts beside it: that is not its size.
                [near] = self.sheet(name, (1,), (cut,), area=own["area"] * 1.1)
                self.assertEqual(near["area"], own["area"])
                # Too far off to be the same drawing at another size: left as it is, and stopped.
                [far] = self.sheet(name, (.5,), (cut,), area=own["area"])
                self.assertTrue(far["sizeOff"])
                self.assertIn("이웃 컷 보정 보류", " ".join(far["warnings"]))

    def test_whole_sheet_drawn_too_small_is_caught(self):
        for name in ('hero28', 'hooded43'):
            with self.subTest(name):
                self.assertTrue(all(self.size_off(name, (.7,) * 4)))

    def test_motion_without_a_model_keeps_the_height_rule(self):
        for name in HEIGHTS:
            with self.subTest(name):
                self.assertEqual(self.size_off(name, steady=False), [False, False, True, False])


if __name__ == '__main__':
    unittest.main()
