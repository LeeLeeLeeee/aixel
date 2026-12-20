import json
import unittest
from pathlib import Path

from PIL import Image

from motion_board import board, detail, select_regions


template = (Path(__file__).resolve().parents[2] / 'resources/stages/motion-sheet.md').read_text(encoding='utf8')
rules = json.loads(template.split('<!-- feature-board')[1].split('-->')[0])


class MotionBoardTest(unittest.TestCase):
    def setUp(self):
        self.image = Image.new('RGBA', (64, 64))
        for y in range(10, 60):
            for x in range(18, 48):
                self.image.putpixel((x, y), (x, y, 55, 255))

    def test_names_before_notes_and_gear_extends_to_top(self):
        features = [{'name': '허리 주머니', 'note': '머리와 같은 색'},
                    {'name': '금빛 장식', 'note': '등짐 기둥'}, {'name': '상투', 'note': ''}]
        head, feet, waist, gear = select_regions(rules['regions'], features)
        self.assertEqual([r['label'] for r in (head, feet, waist, gear)], ['상투', '신발·종아리', '허리 주머니', '금빛 장식'])
        self.assertEqual(detail(self.image, self.image.getbbox(), gear, []).getpixel((0, 0))[1], 10)
        self.assertGreater(detail(self.image, self.image.getbbox(), rules['regions'][3], []).getpixel((0, 0))[1], 10)

    def test_anchors_and_fallback_stay_inside_visible_bounds(self):
        bounds = self.image.getbbox()
        head = rules['regions'][0]
        anchored = detail(self.image, bounds, head, [{'id': 'head', 'anchor': {'x': 47, 'y': 40}}])
        self.assertEqual(anchored.getpixel((anchored.width - 1, 0))[:2], (47, 24))
        for region in rules['regions']:
            cut = detail(self.image, bounds, region, [])
            self.assertLess(cut.height, 50)
            self.assertIsNone(cut.getchannel('A').point(lambda a: 255 - a).getbbox())
        self.assertEqual(detail(self.image, bounds, rules['regions'][1], []).getpixel((0, 14))[1], 59)

    def test_nearest_pixels_and_canvas_margin_independence(self):
        result = board(self.image, [], [], rules)
        self.assertEqual(result.size, (768, 640))
        self.assertEqual(result.tobytes(), board(self.image.crop(self.image.getbbox()), [], [], rules).tobytes())
        # Feet are 30 x 15 at 11x, centred in the 352 x 256 slot.
        self.assertEqual(result.getpixel((411, 93)), (18, 45, 55))
        self.assertEqual(result.getpixel((421, 103)), (18, 45, 55))
        self.assertEqual(result.getpixel((422, 104)), (19, 46, 55))
