"""쿼터뷰 상자 벽 — synthesis and the same 02–05 tools the editor calls."""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_w95_box_wall_stages import EARTH, Tools, dark_earth, opaque
import quarter_box_synthesis as q
import box_wall


class QuarterStagesTest(Tools):
    def test_transition_and_end_columns_at_every_size(self):
        for size in range(8, 65, 2):
            dim = q.geometry(size)
            for role in q.RULES["transition"]:
                heights = set(q.elevation(role, size, True, *q.plane(size)).flat)
                self.assertTrue({dim["highHeight"], dim["lowHeight"]} <= heights)
                if size == 32:
                    self.assertEqual(heights, {0, 4, 15, 26, 37, 48})
        for size, count in [(8, 1), (10, 2), (14, 3), (32, 4), (64, 4)]:
            image = q.compose(dark_earth(), size, count)
            bands, joins = q.masks(size, count)
            self.assertFalse(q.seam_marks(image, joins).any())
            self.assertTrue(np.array_equal(image[..., 3], (bands > 0) * 255))
            self.assertEqual(box_wall.shade_atlas(q.shade_pieces(size)).shape, (size // 2, size * 4, 4))
            for col in [0, 2, 4, 8]:
                top, low = np.split(image[:, col * size:(col + 1) * size], 2)
                np.testing.assert_array_equal(top, low)

    def test_auto_and_preserve(self):
        source = dark_earth()
        self.assertGreater(q.compose(source, 16, 2)[..., :3].mean(),
                           q.compose(source, 16, 2, "preserve")[..., :3].mean())

    def test_stages_and_broken_sheet(self):
        size, count = 14, 3
        wall = dict(view="quarter", shape="box", tileSize=size, variants=count)
        spec = dict(size=size, kindSpec=dict(kind="wall", wall=wall), height=4 * count * size, palette=EARTH)
        material = image = opaque(dark_earth())
        for stage in ("02-pixel", "03-clean", "04-touch"):
            run, report, image = self.stage(stage, image, stageId=stage, fromDesign=stage == "02-pixel",
                                            material=material, **spec)
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
            self.assertFalse([r["id"] for r in report["checks"] if not r["ok"] and r["level"] == "block"])
        result, checks, out = self.finish("finish", image, EARTH, wall=wall)
        self.assertFalse([r["id"] for r in checks.values() if not r["ok"]])
        self.assertEqual(result["wall"], {"high": "walls.png", "shade": "shade.png"})
        with Image.open(out / "review/room.png") as sheet:
            w, h = sheet.width // 4, sheet.height // 6
            frames = [sheet.crop((x*w, y*h, (x+1)*w, (y+1)*h)).tobytes() for y in range(6) for x in range(4)]
            self.assertGreaterEqual(len(set(frames)), 12)
        guides, _, _ = self.finish("lines", image, EARTH, wall=wall, args={"guidesOnly": True})
        self.assertTrue(guides["guides"]["rim"] and guides["guides"]["foot"])
        bands, joins = q.masks(size, count)
        broken = image.copy()
        y, x = np.argwhere((joins != 0) & (bands == q.EAST))[-1]
        broken[y, x] = image[bands == q.FOOT][0]
        _, checks, _ = self.finish("join", broken, EARTH, wall=wall)
        self.assertFalse(checks["boxSeams"]["ok"])
        self.assertTrue(checks["boxSeams"]["restoreAreas"])
        broken = image.copy()
        broken[bands == q.WEST] = image[bands == q.LIP][0]
        _, checks, _ = self.finish("light", broken, EARTH, wall=wall)
        self.assertFalse(checks["boxLight"]["ok"])
        broken[0, 0] = (255, 0, 255, 255)
        _, checks, _ = self.finish("shape", broken, EARTH, wall=wall)
        self.assertFalse(checks["alpha"]["ok"] or checks["palette"]["ok"])
        _, checks, _ = self.finish("size", image[:-1], EARTH, wall=wall)
        self.assertFalse(checks["fits"]["ok"])
