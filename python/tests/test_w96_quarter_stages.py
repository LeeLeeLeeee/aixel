"""쿼터뷰 상자 벽 — synthesis and the same 02–05 tools the editor calls."""
import sys
from functools import partial
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_w95_box_wall_stages import EARTH, Tools, dark_earth, opaque
from test_w96_quarter_box_wall import FIXTURE
import quarter_box_synthesis as q
import box_wall


class QuarterStagesTest(Tools):
    def test_transition_and_end_columns_at_every_size(self):
        for size in range(8, 65, 2):
            dim = q.geometry(size)
            n = size // 2
            along = np.arange(.25, n, .5)
            start, end = np.zeros_like(along), np.full_like(along, n - 1e-6)
            for role in q.RULES["transition"]:
                high, low = (start, end) if role.startswith("outer") else (end, start)
                top = "top" in role
                high_edge = (high, along) if top else (along, high)
                low_edge = (along, low) if top else (low, along)
                np.testing.assert_array_equal(q.elevation(role, size, True, *high_edge),
                                              (along >= n / 2) * dim["highHeight"])
                np.testing.assert_array_equal(q.elevation(role, size, True, *low_edge),
                                              (along < n / 2) * dim["lowHeight"])
                heights = set(q.elevation(role, size, True, *q.plane(size)).flat)
                self.assertTrue({dim["highHeight"], dim["lowHeight"]} <= heights)
                if role.startswith("outer"):
                    self.assertEqual(heights, {0, dim["highHeight"], dim["lowHeight"]})
                elif size == 32:
                    self.assertEqual(heights, {0, 4, 15, 26, 37, 48})
        for size, count in [(8, 1), (10, 2), (14, 3), (32, 4), (64, 4)]:
            image = q.compose(dark_earth(), size, count)
            bands, joins = q.masks(size, count)
            self.assertFalse(q.seam_marks(image, joins, (joins > 0) & np.isin(bands, (q.EAST, q.WEST))).any())
            self.assertFalse(q.height_marks(image, bands, size, count).any())
            self.assertTrue(np.array_equal(image[..., 3], (bands > 0) * 255))
            for col in [0, 2, 4, 8]:
                top, low = np.split(image[:, col * size:(col + 1) * size], 2)
                np.testing.assert_array_equal(top, low)

    def test_only_low_outer_corners_change_and_old_sheets_still_pass(self):
        from kinds_wall import box_alpha
        size, count = 32, 2
        wall = dict(view="quarter", tileSize=size, variants=count)
        with patch.object(q, "layers", partial(q.layers, stepped=True)):
            old = q.compose(dark_earth(), size, count)
        new = q.compose(dark_earth(), size, count)
        changed = (old != new).any(axis=2)
        high, low = np.split(changed, 2)
        self.assertFalse(high.any())
        self.assertEqual(set(np.where(low)[1] // size), {5, 6})
        self.assertFalse(box_alpha(old, wall, True).any())
        old[0, 0, 3] = 255
        self.assertTrue(box_alpha(old, wall, True)[0, 0])

    def test_seams_reject_steps_along_low_contact_even_when_colours_match(self):
        from kinds_wall import quarter_checks
        size = 32
        image = q.compose(dark_earth(), size, 1)
        elevation = q.elevation

        def stepped(role, size, low, u, v, **kwargs):
            heights = elevation(role, size, low, u, v, **kwargs)
            if low and role == "outer-bottom-left":
                return np.where((u > size / 2 - .01) & (v < size / 8), 48, heights)
            return heights

        with patch.object(q, "elevation", stepped):
            checks = {row["id"]: row for row in quarter_checks(image, size, 1)}
        self.assertFalse(checks["boxSeams"]["ok"])
        self.assertFalse(checks["boxSeams"]["restoreAreas"])

    def test_rounded_origins_leave_no_holes_in_rooms(self):
        from kinds_wall import sample_actor
        for size in (10, 14):
            image = q.compose(dark_earth(), size, 1)
            sheet, _ = q.rooms(image, size, 1, None, sample_actor(size))
            solid = np.asarray(sheet)[..., 3] > 0
            holes = (~solid[1:-1, 1:-1] & solid[:-2, 1:-1] & solid[2:, 1:-1]
                     & solid[1:-1, :-2] & solid[1:-1, 2:])
            self.assertEqual(holes.sum(), 0, size)

    def test_unfit_cells_count_once_across_all_views(self):
        cases = FIXTURE["cases"]
        rows = [case["rows"] for case in cases]
        expected = [(plan, tuple(cell)) for plan, case in enumerate(cases) for cell in case["picks"][0]["unfit"]]
        with patch.dict(q.LIGHT, rooms=rows):
            _, unfit = q.rooms(q.compose(dark_earth(), 16, 1), 16, 1, None, Image.new("RGBA", (1, 1)))
        self.assertEqual(unfit, expected)

    def test_confirmed_material_keeps_its_pixel_width_on_the_projected_face(self):
        size = 32
        y, x = np.indices((size, 4 * size))
        red = np.minimum(x, 4 * size - 1 - x) + 32
        green = np.minimum(y, size - 1 - y) * 4 + 32
        material = opaque(np.stack([red, green, np.full_like(x, 112)], axis=-1).astype(np.uint8))
        for count in (1, 4):
            wall = dict(view="quarter", shape="box", tileSize=size, variants=count)
            run, report, image = self.stage(
                f"pixel-{count}", material, stageId="02-pixel", size=size, height=4 * count * size,
                kindSpec=dict(kind="wall", wall=wall), fromDesign=True,
                boxMaterialTileSize=size, wallTone="preserve",
            )
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
            self.assertEqual(report["boxMaterialScale"], 1)
            self.assertTrue(next(row["ok"] for row in report["checks"] if row["id"] == "boxSeams"))
            for at, tile, variant in q.layers(size, count):
                x = np.indices(tile.band.shape)[1]
                for face, columns in ((q.EAST, x), (q.WEST, size - 1 - x)):
                    mask = tile.band == face
                    if not mask.any():
                        continue
                    start = variant * (4 * size) // count
                    expected = material[tile.depth[mask] % size, start + columns[mask], :3]
                    np.testing.assert_array_equal(
                        image[at][mask, :3], box_wall.half_up(box_wall.scaled(expected, tile.gain[mask])),
                    )

    def test_both_stages_report_the_same_material_break_through_height_h(self):
        size, count = 32, 4
        wall = dict(view="quarter", shape="box", tileSize=size, variants=count)
        spec = dict(size=size, kindSpec=dict(kind="wall", wall=wall), height=4 * count * size)
        y, x = np.indices((64, 64))
        vertical_break = opaque(np.repeat((16 + 2 * y)[..., None], 3, axis=2).astype(np.uint8))
        y, x = np.indices((96, 96))
        horizontal_break = np.where((32 <= y) & (y < 64), 60 + np.minimum(x, 95 - x), 20 + 2 * x)
        horizontal_break = opaque(np.repeat(horizontal_break[..., None], 3, axis=2).astype(np.uint8))

        for label, material, scale, direction in [
            ("vertical", vertical_break, .5, "위쪽과 아래쪽"),
            ("horizontal", horizontal_break, 1, "왼쪽과 오른쪽"),
        ]:
            with self.subTest(label=label):
                ordinary = box_wall.material_checks(material, size, scale=scale)
                self.assertTrue(next(row["ok"] for row in ordinary if row["id"] == "materialRepeat"))
                run, _, _ = self.stage(f"{label}-pixel", material, stageId="02-pixel", fromDesign=True,
                                       boxMaterialTileSize=64 if label == "vertical" else None, **spec)
                self.assertNotEqual(run.returncode, 0)
                self.assertIn(direction, run.stderr)
                image = q.compose(material, size, count, scale=scale)
                colors = [f"#{r:02x}{g:02x}{b:02x}" for r, g, b in np.unique(image[image[..., 3] > 0, :3], axis=0)]
                run, report, _ = self.stage(f"{label}-check", image, stageId="04-touch", check=True,
                                            material=material, boxMaterialScale=scale, palette=colors, **spec)
                self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
                early = next(row for row in report["checks"] if row["id"] == "boxSeams")
                _, checks, _ = self.finish(f"{label}-finish", image, colors, wall=wall, material=material,
                                           args={"boxMaterialScale": scale})
                self.assertFalse(early["ok"])
                self.assertFalse(checks["boxSeams"]["ok"])
                self.assertIn(direction, early["text"])
                self.assertEqual(early["text"], checks["boxSeams"]["text"])
                self.assertFalse(early["restoreAreas"])

    def test_auto_and_preserve(self):
        source = dark_earth()
        self.assertGreater(q.compose(source, 16, 2)[..., :3].mean(),
                           q.compose(source, 16, 2, "preserve")[..., :3].mean())

    def test_stages_and_broken_sheet(self):
        size, count = 14, 3
        wall = dict(view="quarter", shape="box", tileSize=size, variants=count)
        spec = dict(size=size, kindSpec=dict(kind="wall", wall=wall), height=4 * count * size, palette=EARTH)
        material = image = opaque(dark_earth())
        scale = reference = None
        for stage in ("02-pixel", "03-clean", "04-touch"):
            run, report, image = self.stage(stage, image, stageId=stage, fromDesign=stage == "02-pixel",
                                            material=material, boxMaterialScale=scale, reference=reference, **spec)
            scale = report["boxMaterialScale"]
            if stage == "03-clean":
                reference = image
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
            self.assertFalse([r["id"] for r in report["checks"] if not r["ok"] and r["level"] == "block"])
        inputs = dict(wall=wall, material=material, reference=reference, args={"boxMaterialScale": scale})
        result, checks, out = self.finish("finish", image, EARTH, **inputs)
        self.assertFalse([r["id"] for r in checks.values() if not r["ok"]])
        self.assertEqual(result["wall"], {"high": "walls.png"})
        self.assertFalse((out / "shade.png").exists())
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
        _, checks, _ = self.finish("join", broken, EARTH, **inputs)
        self.assertFalse(checks["boxSeams"]["ok"])
        self.assertTrue(checks["boxSeams"]["restoreAreas"])
        broken = image.copy()
        corner = broken[size * 2 * count:size * 2 * (count + 1), 5 * size:6 * size]
        y, x = np.argwhere(corner[..., 3])[0]
        corner[y, x] = 0
        _, checks, _ = self.finish("height", broken, EARTH, **inputs)
        self.assertFalse(checks["boxSeams"]["ok"])
        self.assertFalse(checks["alpha"]["ok"])
        broken = image.copy()
        at = (slice(size * 2 * count, size * 2 * (count + 1)), slice(10 * size, 11 * size))
        broken[at][(bands[at] == q.WEST) & (joins[at] == 0)] = image[bands == q.LIP][0]
        _, checks, _ = self.finish("corner-light", broken, EARTH, **inputs)
        self.assertTrue(checks["boxSeams"]["ok"])
        self.assertFalse(checks["boxLight"]["ok"])
        broken = image.copy()
        low = slice(size * 2 * count, None)
        broken[low][bands[low] == q.WEST] = image[bands == q.LIP][0]
        _, checks, _ = self.finish("light", broken, EARTH, **inputs)
        self.assertFalse(checks["boxLight"]["ok"])
        broken[0, 0] = (255, 0, 255, 255)
        _, checks, _ = self.finish("shape", broken, EARTH, **inputs)
        self.assertFalse(checks["alpha"]["ok"] or checks["palette"]["ok"])
        _, checks, _ = self.finish("size", image[:-1], EARTH, **inputs)
        self.assertFalse(checks["fits"]["ok"])
