import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
from PIL import Image


TOOLS = Path(__file__).resolve().parents[1]
COLORS = {"a": (48, 48, 48, 255), "b": (167, 115, 85, 255), "c": (235, 153, 153, 255)}


def run_rig(test, root, mode, *, requested=None, error=None, **args):
    (root / "in.json").write_text(json.dumps({"mode": requested or mode, "sourceHash": "test-version", "args": args}),
                                  encoding="utf-8")
    process = subprocess.run([sys.executable, "-B", str(TOOLS / "rig.py"), mode, str(root)],
                             capture_output=True, text=True, check=False)
    result = json.loads((root / "out/result.json").read_text(encoding="utf-8"))
    test.assertEqual(process.returncode, int(error is not None), (result, process.stderr))
    test.assertEqual(result["ok"], error is None)
    test.assertEqual(result["sourceHash"], "test-version")
    test.assertEqual(result["error"], error)
    files = sorted(p.relative_to(root / "out").as_posix() for p in (root / "out").rglob("*")
                   if p.is_file() and p != root / "out/result.json")
    test.assertEqual(result["files"], files)
    return files


class RigToolsTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        (self.root / "parts").mkdir()
        self.parts = {"torso": {"at": [2, 2], "rows": ["aaaaa", "abbbb", "abbbb", "aaaaa"]},
                      "hand": {"at": [5, 3], "rows": ["ccc"]}}
        self.rig = {
            "version": 1, "char": "시험", "body": None, "canvas": [11, 9], "ground_y": 5,
            "height": 4, "base": "base.png", "ik": {}, "tips": {},
            "bones": [{"name": "torso", "parent": None, "pivot": [3, 3], "radius": 2, "part": "torso"},
                      {"name": "hand", "parent": "torso", "pivot": [5, 3], "radius": 1, "part": "hand"}],
            "slots": [{"name": n, "part": n, "bone": n} for n in self.parts],
            "symbols": {".": None, **{key: "#" + bytes(rgb[:3]).hex() for key, rgb in COLORS.items()}},
        }
        self.write("rig.json", self.rig)
        self.base = Image.new("RGBA", (11, 9))
        for name, part in self.parts.items():
            self.write(f"parts/{name}.json", part)
            left, top = part["at"]
            for y, row in enumerate(part["rows"], top):
                for x, cell in enumerate(row, left):
                    self.base.putpixel((x, y), COLORS[cell])
        self.base.save(self.root / "base.png")

    def write(self, name, data):
        (self.root / name).write_text(json.dumps(data), encoding="utf-8")

    def read(self, name):
        return json.loads((self.root / name).read_text(encoding="utf-8"))

    def run_tool(self, tool, operation, output, *, success=True, **options):
        self.write("request.json", options)
        process = subprocess.run([sys.executable, "-B", str(TOOLS / f"{tool}.py"), operation,
                                  str(self.root / "request.json"), str(self.root / output)],
                                 capture_output=True, text=True, check=False)
        if success:
            self.assertEqual(process.returncode, 0, process.stderr)
            return self.read(f"{output}/result.json")
        self.assertNotEqual(process.returncode, 0)
        self.assertFalse((self.root / output).exists())

    def test_direction_fit_trims_transparent_padding(self):
        padded = Image.new("RGBA", (17, 9))
        padded.paste(self.base, (3, 0))
        padded.save(self.root / "candidate.png")
        run_rig(self, self.root, "direction-fit", direction="e", candidate="candidate.png",
                targetHeight=4, targetBottom=8, targetCx=5)
        with Image.open(self.root / "out/e.png") as image:
            self.assertEqual(image.size, (11, 9))
            self.assertEqual(image.getbbox(), (2, 4, 8, 8))

    def test_direction_fit_reads_a_large_picture_without_a_pixel_grid(self):
        # A large drawing whose edges fall between cells: 60 px for 4 rows, with stray colours and a soft edge.
        large = Image.new("RGBA", (200, 150))
        large.paste((50, 44, 52, 255), (47, 31, 137, 91))
        large.paste((170, 110, 90, 255), (63, 45, 121, 77))
        large.paste((50, 44, 52, 100), (45, 29, 47, 91))
        large.save(self.root / "candidate.png")
        run_rig(self, self.root, "direction-fit", direction="e", candidate="candidate.png",
                targetHeight=4, targetBottom=8, targetCx=5)
        with Image.open(self.root / "out/e.png") as image:
            self.assertEqual(image.size, (11, 9))
            self.assertEqual(image.getbbox(), (2, 4, 8, 8))
            used = {color for _, color in image.getcolors() if color[3]}
            self.assertEqual(used, {COLORS["a"], COLORS["b"]})

    def test_direction_fit_keeps_same_canvas_scale_above_the_requested_height(self):
        candidate = Image.new("RGBA", (11, 9))
        candidate.paste(COLORS["a"], (4, 1, 7, 8))
        candidate.save(self.root / "candidate.png")
        run_rig(self, self.root, "direction-fit", direction="e", candidate="candidate.png",
                targetHeight=6, targetBottom=7, targetCx=5)
        with Image.open(self.root / "out/e.png") as image:
            self.assertEqual(image.getbbox(), (4, 1, 7, 8))

    def test_quarter_direction_keeps_same_canvas_art_and_asymmetric_equipment_in_place(self):
        base = Image.new("RGBA", (64, 64))
        base.paste(COLORS["a"], (26, 1, 38, 31))
        base.paste(COLORS["b"], (27, 8, 33, 11))
        base.save(self.root / "base.png")
        candidate = Image.new("RGBA", (64, 64))
        candidate.paste(COLORS["a"], (12, 8, 24, 34))
        candidate.paste(COLORS["b"], (23, 15, 38, 18))
        candidate.save(self.root / "candidate.png")
        target = {"height": 30, "bottom": 31, "cx": 32}
        run_rig(self, self.root, "direction-fit", direction="ne", candidate="candidate.png",
                targetHeight=target["height"], targetBottom=target["bottom"], targetCx=target["cx"])
        with Image.open(self.root / "out/ne.png") as image:
            self.assertEqual(image.getbbox(), (12, 8, 38, 34))
            self.assertEqual(image.tobytes(), candidate.tobytes())
            image.save(self.root / "ne.png")
        self.write("targets.json", {"ne": target})
        run_rig(self, self.root, "direction-check")
        checks = {check["id"]: check["ok"] for check in self.read("out/checks.json")}
        self.assertTrue(checks["ne-canvas"])
        self.assertFalse(checks["ne-ground"])
        self.assertFalse(checks["ne-height"])

    def test_direction_fit_does_not_upscale_body_because_of_a_speck(self):
        candidate = Image.new("RGBA", (11, 9))
        candidate.paste(COLORS["a"], (3, 3, 8, 8))
        candidate.putpixel((5, 1), COLORS["a"])
        candidate.save(self.root / "candidate.png")
        run_rig(self, self.root, "direction-fit", direction="e", candidate="candidate.png",
                targetHeight=6, targetBottom=7, targetCx=5)
        with Image.open(self.root / "out/e.png") as image:
            self.assertEqual(image.getbbox(), (3, 3, 8, 8))
            self.assertEqual(image.getchannel("A").histogram()[255], 25)

    def test_direction_fit_explains_painted_overflow(self):
        candidate = Image.new("RGBA", (13, 9))
        candidate.paste(COLORS["a"], (1, 2, 12, 6))
        candidate.save(self.root / "candidate.png")
        run_rig(self, self.root, "direction-fit", direction="e", candidate="candidate.png",
                targetHeight=4, targetBottom=8, targetCx=5,
                error="기준 키에 맞춘 그림 폭이 11픽셀입니다. 9픽셀 이하로 줄여 다시 그려 주세요.")
        candidate.paste(COLORS["a"], (0, 2, 1, 6))
        candidate.save(self.root / "candidate.png")
        run_rig(self, self.root, "direction-fit", direction="e", candidate="candidate.png",
                error="그림이 가장자리에 닿습니다. 둘레에 1픽셀씩 투명 여백을 두고 다시 그려 주세요.")

    def test_part_review_skips_effects_but_checks_weapon_attachments(self):
        self.rig["bones"].extend([
            {"name": "flash", "parent": "hand", "pivot": [6, 3], "part": "flash"},
            {"name": "sword", "parent": "flash", "pivot": [7, 3], "part": "sword"},
        ])
        self.rig["slots"].extend([
            {"name": "flash", "part": "flash", "bone": "flash", "fx": True},
            {"name": "sword", "part": "sword", "bone": "sword"},
        ])
        self.write("rig.json", self.rig)
        self.write("parts/flash.json", {"at": [6, 2], "rows": ["b"]})
        self.write("parts/sword.json", {"at": [7, 3], "rows": ["bb"]})
        run_rig(self, self.root, "look-input")
        review = next(check for check in self.read("out/checks.json") if check["id"] == "joints")
        self.assertEqual([(row["part"], row["parent"]) for row in review["joints"]],
                         [("hand", "torso"), ("sword", "hand")])

    def test_build_keeps_timing_order_and_touched_anchors(self):
        self.write("poses.json", {"tag": "attack", "poses": [
            {"frame": 1, "ms": 75}, {"frame": 2, "ms": 145, "order": {"hand": -1}},
        ]})
        self.run_tool("rig_ops", "rigbuild", "build", rig=".", plan="poses.json")
        self.assertEqual([f["ms"] for f in self.read("build/frames.json")], [75, 145])
        for frame, visible in [(1, ["hand", "torso"]), (2, ["torso", "hand"])]:
            found = self.run_tool("rig_ops", "rigwhere", f"where{frame}", build="build", frame=frame, x=5, y=3)
            self.assertEqual([found["front"]["part"], found["under"][0]["part"]], visible)
        with Image.open(self.root / "build/frames/0001.png") as image:
            self.assertEqual(image.tobytes(), self.base.tobytes())
        torso_path = "build/parts/torso.base.json"
        torso = self.read(torso_path)
        torso["anchors"]["hand"][0] += 2
        self.write(torso_path, torso)
        rebuilt = self.run_tool("rig_ops", "rigbuild", "rebuilt", rig=".", plan="poses.json", previous="build")
        self.assertIn("torso.base", rebuilt["kept"])
        self.assertEqual(self.read("rebuilt/parts/torso.base.json")["anchors"], torso["anchors"])
        moved = self.run_tool("rig_ops", "rigwhere", "moved", build="rebuilt", frame=1, x=8, y=3)
        self.assertEqual(moved["front"]["part"], "hand")
        self.run_tool("rig_ops", "rigbuild", "invalid", success=False, rig=".", plan="poses.json", durations=[75])
        self.assertEqual(self.read(torso_path), torso)

    def test_hidden_cells_follow_the_drawn_colours_at_45_degrees(self):
        sys.path.insert(0, str(TOOLS))
        self.addCleanup(sys.path.pop, 0)
        import rig2d
        import rig_partrig
        # Nearest-neighbour inverse rotation counts 43. Scale2x leaves 39 of the red cells.
        rows = ["a" * 20] * 20
        rows[4:7] = ["a" + "c" * 12 + "a" * 7] * 3
        self.write("parts/torso.json", {"at": [0, 0], "rows": rows})
        self.write("hidden.json", {"torso": [[1, y, 12] for y in range(4, 7)]})
        rig, parts = rig2d.load(self.root)
        plane = np.zeros((44, 44, 4), np.uint8)
        rig2d.draw(plane, "torso", parts["torso"], [0, 0], [22, 22], 45, cache={})
        expected = np.argwhere((plane == COLORS["c"]).all(-1))[:, ::-1].tolist()
        self.assertEqual(len(expected), 39)
        shape = {"rows": ["." * 44] * 44, "ref": [22, 22], "angle": 45}
        result = rig_partrig.turned_fill(self.root, rig, [{"part": "torso", "pivot": [0, 0]}],
                                         {"torso": {"turn": shape}}, {("torso", "turn")})
        self.assertEqual(result["torso.turn"], expected)

    def test_dither_survives_build_and_rotates_with_pixels(self):
        self.parts["torso"]["dither"] = [[1, 1]]
        self.write("parts/torso.json", self.parts["torso"])
        self.write("poses.json", {"tag": "motion", "poses": [
            {"frame": 1, "ms": 75}, {"frame": 2, "ms": 145, "rot": {"torso": 90}},
        ]})
        self.run_tool("rig_ops", "rigbuild", "build", rig=".", plan="poses.json")
        for variant in ("base", "p090_0"):
            tile = self.read(f"build/parts/torso.{variant}.json")
            self.assertEqual(len(tile["dither"]), 1)
            x, y = tile["dither"][0]
            self.assertEqual(tile["rows"][y][x], "b")

    def test_hidden_draw_only_writes_painted_cells_under_another_part(self):
        drawn = self.run_tool("split", "draw-hidden", "drawn", base="base.png", rig=".", parts=["torso"])
        self.assertEqual(len(drawn["draw"]), 1)
        name = drawn["draw"][0]["name"]
        metadata = f"drawn/draw/{name}.in.json"
        keyed = f"drawn/draw/{name}.in.png"
        taken = self.run_tool("split", "take-drawn", "untouched", base="base.png", rig=".", name=name,
                              metadata=metadata, candidate=keyed)
        self.assertEqual(taken["take"]["cells"], 0)
        with Image.open(self.root / keyed) as source:
            cells = np.array(source)
            key = next(p for p in cells.reshape(-1, 4) if p[3] and tuple(p) not in COLORS.values())
            cells[(cells == key).all(-1)] = COLORS["a"]
            Image.fromarray(cells).save(self.root / "painted.png")
        taken = self.run_tool("split", "take-drawn", "taken", base="base.png", rig=".", name=name,
                              metadata=metadata, candidate="painted.png")
        self.assertEqual(taken["take"]["cells"], 2)
        self.assertEqual(self.read("taken/parts/torso.json")["rows"][1], "abbaa")
        self.assertEqual(self.read("parts/torso.json"), self.parts["torso"])
        self.run_tool("split", "review", "reviewed", base="base.png", rig="taken")
        with Image.open(self.root / "reviewed/recompose.png") as actual:
            self.assertEqual(actual.tobytes(), self.base.tobytes())

    def test_hidden_draw_adds_the_model_outline_when_there_is_a_model(self):
        plain = self.run_tool("split", "draw-hidden", "plain", base="base.png", rig=".", parts=["torso"])
        name = plain["draw"][0]["name"]
        self.assertFalse((self.root / f"plain/draw/{name}.shape.png").exists())
        outline = [[x, y] for y in range(2, 6) for x in range(2, 9)]
        self.write("model.json", {"parts": ["torso"], "mask": [[-1] * 11 for _ in range(9)], "silhouettes": {"torso": outline}})
        drawn = self.run_tool("split", "draw-hidden", "drawn", base="base.png", rig=".", parts=["torso"])
        name = drawn["draw"][0]["name"]
        with Image.open(self.root / f"drawn/draw/{name}.in.png") as keyed, \
                Image.open(self.root / f"drawn/draw/{name}.shape.png") as shape:
            self.assertEqual(shape.size, keyed.size)
            grey = (np.array(shape)[..., :3] == 150).all(-1)
            self.assertTrue(grey.any())
        self.assertIn("The third image", self.read(f"drawn/draw/{name}.in.json")["prompt"])

    def test_rig_draw_hidden_hands_over_the_model_outline_with_its_prompt(self):
        # M29 (M27 A ⑤): the prompt named a third image that rig.py never handed over, so the app wrote "null".
        outline = [[x, y] for y in range(2, 6) for x in range(2, 9)]
        self.write("model.json", {"parts": ["torso"], "mask": [[-1] * 11 for _ in range(9)], "silhouettes": {"torso": outline}})
        files = run_rig(self, self.root, "draw-hidden", parts=["torso"])
        name = next(f[len("draw/"):-len(".in.png")] for f in files if f.endswith(".in.png"))
        self.assertIn("The third image", (self.root / f"out/draw/{name}.prompt.txt").read_text(encoding="utf-8"))
        self.assertIn(f"draw/{name}.shape.png", files)

    def test_fill_hidden_gives_an_empty_part_the_model_outline_under_the_parts_in_front(self):
        """M10c review 4: a part the cut left empty (a far upper arm behind the torso) gets the model's outline of it
        where the parts in front hide it, so it is not an empty part; the picture stays the same."""
        self.rig["bones"].append({"name": "arm", "parent": "torso", "pivot": [3, 3], "radius": 1, "part": "arm"})
        self.rig["slots"].insert(0, {"name": "arm", "part": "arm", "bone": "arm"})
        self.write("rig.json", self.rig)
        self.write("parts/arm.json", {"at": [0, 0], "rows": ["."]})
        outline = [[3, y] for y in range(2, 7)]   # down the torso and one row below it (not painted: stays empty)
        self.write("model.json", {"parts": ["arm"], "mask": [[-1] * 11 for _ in range(9)], "silhouettes": {"arm": outline}})
        filled = self.run_tool("split", "fill-hidden", "filled", base="base.png", rig=".")
        self.assertGreater(filled["changed"].get("arm", 0), 0)
        arm = self.read("filled/parts/arm.json")
        cells = {(arm["at"][0] + x, arm["at"][1] + y) for y, row in enumerate(arm["rows"]) for x, c in enumerate(row) if c != "."}
        self.assertEqual(cells, {(3, y) for y in range(2, 6)})

    def test_turn_starts_from_the_whole_cut_pose(self):
        pose = {"move": {"torso": [1, 0]}, "rot": {"hand": 0}}
        run_rig(self, self.root, "turn", bone="hand", degrees=["0", "90"], pose=json.dumps(pose))
        moved = np.roll(np.array(self.base), 1, axis=1)
        with Image.open(self.root / "out/turn/0.png") as still, Image.open(self.root / "out/turn/1.png") as turned:
            self.assertTrue((np.array(still) == moved).all())
            self.assertFalse((np.array(turned) == moved).all())
        run_rig(self, self.root, "turn", error="미리보기 각도와 컷 자세를 확인해 주세요.",
                bone="hand", degrees=["0"], pose=json.dumps({"rot": {"nope": 5}}))

    def test_outline_uses_the_composite_and_respects_registered_drawing(self):
        self.write("poses.json", {"tag": "motion", "poses": [{"frame": 1, "cut": "rest", "ms": 75}]})
        self.run_tool("rig_ops", "rigbuild", "native", rig=".", plan="poses.json")
        (self.root / "shapes").mkdir()
        self.write("shapes/parts.json", {"layers": [
            {"part": part, "base_variant": "base", "variants": ["base"]} for part in self.parts
        ]})
        for part in self.parts:
            shutil.copyfile(self.root / f"native/parts/{part}.base.json", self.root / f"shapes/{part}.base.json")
        run_rig(self, self.root, "outline")
        self.assertEqual(self.read("out/proposals.json"), [])

    def prepare_inspect(self, *poses):
        self.write("poses.json", {"tag": "motion", "poses": [
            {"frame": i, "cut": f"cut-{i}", "ms": 75, **pose} for i, pose in enumerate(poses, 1)
        ]})
        self.run_tool("rig_ops", "rigbuild", "native", rig=".", plan="poses.json")
        (self.root / "shapes").mkdir()
        self.write("shapes/parts.json", {"layers": [
            {"part": part, "base_variant": "base", "variants": ["base"]} for part in self.parts
        ]})
        for part in self.parts:
            shutil.copyfile(self.root / f"native/parts/{part}.base.json", self.root / f"shapes/{part}.base.json")
        self.write("draft-placements.json", [frame["parts"] for frame in self.read("native/motion.json")["frames"]])

    def test_generated_height_has_no_plan_top_when_guide_reaches_canvas_top(self):
        self.prepare_inspect({})
        guide = self.base.copy()
        for y in range(5):
            guide.putpixel((4, y), COLORS["a"])
        guide.save(self.root / "guide.png")
        self.base.save(self.root / "paint.png")
        run_rig(self, self.root, "inspect", profile="generated", frames=["paint.png"], poseFrames=["guide.png"])
        self.assertIsNone(self.read("out/drawn-check.json")[0]["planTop"])
        self.assertNotIn("height", self.read("out/check.json")["failRules"])

    def test_inspect_generated_cuts_against_the_saved_guide(self):
        self.prepare_inspect({})

        # The saved guide can differ from the plan after hand placement or cut cleanup.
        guide = self.base.copy()
        guide.putpixel((4, 1), COLORS["a"])
        guide.save(self.root / "guide.png")
        args = {"frames": ["paint.png"], "poseFrames": ["guide.png"], "keep": ["#eb9999"]}

        def inspect(paint, **options):
            paint.save(self.root / "paint.png")
            run_rig(self, self.root, "inspect", profile="generated", **args, **options)
            return self.read("out/check.json")

        report = inspect(guide)
        self.assertEqual(report["failures"], [])
        self.assertEqual(report["warningDetails"], [])
        self.assertEqual(self.read("out/drawn-check.json")[0]["planTop"], 1)
        self.assertNotIn("outline", report)

        raised = Image.new("RGBA", guide.size)
        raised.paste(self.base, (0, -2))
        report = inspect(raised)
        self.assertEqual(report["failRules"], ["ground"])
        self.assertIn("placement", {issue["rule"] for issue in report["warningDetails"]})
        # Lower the guide by one cell. The same paint now differs by two rows at the top.
        self.base.save(self.root / "guide.png")
        self.assertEqual(inspect(raised)["failRules"], ["ground", "height"])

        changed = self.base.copy()
        for x in range(5, 8):
            changed.putpixel((x, 3), COLORS["b"])
        changed.putpixel((4, 4), (1, 2, 3, 255))
        self.assertEqual(inspect(changed)["failRules"], ["keep", "palette"])

        rough = Image.new("RGBA", guide.size)
        rough.paste(COLORS["a"], (1, 1, 10, 6))
        rough.paste(COLORS["c"], (5, 3, 8, 4))
        report = inspect(rough)
        self.assertTrue(report["pass"])
        warnings = [issue["text"] for issue in report["warningDetails"] if issue["rule"] == "clean"]
        self.assertTrue(any("몸 안쪽 외곽선 색" in text for text in warnings), warnings)
        self.assertTrue(any("외곽선 덩어리" in text for text in warnings), warnings)
        self.assertNotIn("outline", report)

        report = inspect(rough, skip=["plan.reach", "drawn.clean", "drawn.ground"])
        self.assertEqual({issue["id"]: issue["level"] for issue in report["skipped"]}, {
            "plan.reach": "notice", "drawn.clean": "notice", "drawn.ground": "block",
        })

        open_gap = self.base.copy()
        open_gap.putpixel((3, 5), (0, 0, 0, 0))
        open_gap.putpixel((3, 4), (0, 0, 0, 0))
        open_gap.save(self.root / "guide.png")
        closed_gap = self.base.copy()
        closed_gap.putpixel((3, 4), (0, 0, 0, 0))
        gaps = [issue["text"] for issue in inspect(closed_gap)["warningDetails"] if issue["rule"] == "gaps"]
        self.assertEqual(len(gaps), 1, gaps)
        self.assertIn("그림에서 이 틈이 자세에 맞게 보이는지 확인해 주세요.", gaps[0])

    def test_generated_ground_keeps_the_foot_next_to_a_weapon(self):
        self.parts["torso"]["rows"][-1] = "....a"
        self.parts["sword"] = {"at": [7, 4], "rows": ["c", "c", "c"]}
        for name in ("torso", "sword"):
            self.write(f"parts/{name}.json", self.parts[name])
        self.rig["bones"].append({"name": "sword", "parent": "hand", "pivot": [7, 3], "radius": 0, "part": "sword"})
        self.rig["slots"].append({"name": "sword", "part": "sword", "bone": "sword"})
        self.write("rig.json", self.rig)
        self.prepare_inspect({})
        frame = "native/frames/0001.png"
        with Image.open(self.root / frame) as image:
            self.assertEqual(image.getpixel((6, 5)), COLORS["a"])
            self.assertEqual(image.getpixel((7, 6)), COLORS["c"])
            image.save(self.root / "base.png")
        run_rig(self, self.root, "inspect", profile="generated", frames=[frame], poseFrames=[frame])
        self.assertEqual(self.read("out/drawn-check.json")[0]["bottom"], 5)
        self.assertNotIn("ground", self.read("out/check.json")["failRules"])

    def test_generated_ground_combines_matching_rows_in_the_same_cut(self):
        raised = {"move": {"torso": [0, -1]}}
        self.prepare_inspect(raised, raised, {**raised, "air": True})
        guides = [f"native/frames/{i:04}.png" for i in range(1, 4)]
        with Image.open(self.root / guides[1]) as guide:
            higher = Image.new("RGBA", guide.size)
            higher.paste(guide, (0, -1))
            higher.save(self.root / "higher.png")
        run_rig(self, self.root, "inspect", profile="generated",
                frames=[guides[0], "higher.png", guides[2]], poseFrames=guides)
        ground = [issue for issue in self.read("out/check.json")["failures"] if issue["rule"] == "ground"]
        self.assertEqual([(issue["frame"], issue["check"]) for issue in ground],
                         [(2, "plan"), (1, "drawn"), (2, "drawn")])
        self.assertIn("공중에 떠 있는 컷인지 확인해 주세요.", ground[0]["text"])

    def test_generated_inspect_says_nothing_of_a_cut_not_drawn_yet(self):
        """W74f 리뷰: a cut left empty by a drawing run has no finding, and no cut is compared with it."""
        self.prepare_inspect({}, {}, {})
        guides = [f"native/frames/{i:04}.png" for i in range(1, 4)]
        with Image.open(self.root / guides[0]) as guide:
            Image.new("RGBA", guide.size).save(self.root / "empty.png")
        frames = ["empty.png", guides[1], guides[2]]

        def drawn_issues(**options):
            run_rig(self, self.root, "inspect", profile="generated", frames=frames, poseFrames=guides, **options)
            report = self.read("out/check.json")
            return [issue for issue in report["failures"] + report["warningDetails"] if issue.get("check") == "drawn"]

        self.assertTrue(any(issue["frame"] == 1 for issue in drawn_issues()))
        self.assertTrue(any(issue["rule"] in ("same", "shimmer") and issue["frame"] > 1 for issue in drawn_issues()))
        self.assertEqual(drawn_issues(undrawn=["1"]), [])

    def test_generated_inspect_skips_part_outline_check(self):
        sys.path.insert(0, str(TOOLS))
        self.addCleanup(sys.path.pop, 0)
        import rig_partrig
        from rig_ops import outline_rules

        self.prepare_inspect({})
        args = {"frames": ["native/frames/0001.png"]}
        for profile in ("generated", "repaint"):
            with self.subTest(profile=profile), patch.object(outline_rules, "check", wraps=outline_rules.check) as check:
                out = self.root / f"out-{profile}"
                scratch = self.root / f"scratch-{profile}"
                out.mkdir()
                scratch.mkdir()
                rig_partrig.inspect(self.root, out, scratch, {**args, "profile": profile})
                if profile == "generated":
                    check.assert_not_called()
                else:
                    self.assertEqual(check.call_count, 2)

    def test_repaint_inspect_matches_the_pre_w71b_result(self):
        self.prepare_inspect({})
        paint = Image.new("RGBA", self.base.size)
        paint.paste(COLORS["a"], (1, 1, 10, 6))
        paint.paste(COLORS["c"], (5, 3, 8, 4))
        paint.save(self.root / "paint.png")

        # The inspect report for this fixture at 634022c, before the generated profile.
        expected = {
            "pass": False, "failRules": ["outline", "rigid"], "warningDetails": [],
            "fails": [
                "1번: 몸통은 돌지 않는 부위인데 원본 색과 83%만 같음(가장자리를 외곽선으로 바꾼 칸은 같음으로 침) → 원본 칸 그대로",
                "1번: 외곽선 기준 두께(외곽선이 두 칸 두께) 1곳 — 칸(x,y): (5,4)",
                "1번: 외곽선 기준 위치(돌린 부위 안쪽에 남은 선) 3곳 — 칸(x,y): (3,3), (3,4), (4,4)",
            ],
        }
        for options in ({}, {"profile": "repaint"}):
            with self.subTest(options=options):
                run_rig(self, self.root, "inspect", frames=["paint.png"], keep=["#eb9999"], **options)
                report = self.read("out/check.json")
                self.assertEqual({key: report[key] for key in expected}, expected)
                self.assertTrue(report["outline"]["checked"])

    def test_post_build_checks_keep_the_editable_motion(self):
        self.write("poses.json", {"tag": "motion", "poses": [
            {"frame": 1, "cut": "rest", "ms": 75},
            {"frame": 2, "cut": "turn", "ms": 145, "rot": {"hand": 90}},
        ]})
        args = {"keep": ["#eb9999"]}
        run_rig(self, self.root, "plan", **args)
        self.assertTrue(self.read("out/check.json")["pass"])

        self.run_tool("rig_ops", "rigbuild", "native", rig=".", plan="poses.json")
        (self.root / "shapes").mkdir()
        self.write("shapes/parts.json", {"layers": [
            {"part": "hand", "base_variant": "base", "variants": ["base", "p090_0"]},
        ]})
        for variant in ("base", "p090_0"):
            file = f"hand.{variant}.json"
            shutil.copyfile(self.root / "native/parts" / file, self.root / "shapes" / file)
        turned = "shapes/hand.p090_0.json"
        original = self.read(turned)
        self.write(turned, {**original, "rows": ["b..", *original["rows"][1:]]})
        files = run_rig(self, self.root, "build", **args)
        report = self.read("out/check.json")
        self.assertFalse(report["pass"])
        self.assertEqual(report["failRules"], ["keep", "outline"])
        self.assertIn("drawn-check.json", files)
        self.assertIn("cleanup.json", files)
        self.assertIn("motions/motion.json", files)
        motion = self.read("out/motions/motion.json")
        self.assertEqual([frame["ms"] for frame in motion["frames"]], [75, 145])

        hand = next(part for part in motion["frames"][1]["parts"] if part["part"] == "hand")
        x, y = hand["pos"]
        run_rig(self, self.root, "build", cutCleanup=True)
        patches = self.read("out/cut-cleanup.json")
        self.assertIn({"x": x, "y": y, "before": "#a77355", "after": "#303030"}, patches["turn"])
        run_rig(self, self.root, "build", cutCleanup=True, touchedShapes=["hand.p090_0"])
        protected = self.read("out/cut-cleanup.json")
        self.assertFalse(any((cell["x"], cell["y"]) == (x, y) for cell in protected["turn"]))
        self.assertEqual(protected["rest"], patches["rest"])

        self.write(turned, original)
        run_rig(self, self.root, "outline", shapes=["hand.p090_0"])
        self.assertEqual(self.read("out/proposals.json"), [{
            "shapeId": "hand.p090_0", "part": "hand", "variant": "p090_0",
            "cells": [{"x": 0, "y": 0, "before": "#eb9999", "after": "#303030"}],
        }])

    def test_ground_check_keeps_contact_between_fixed_cuts(self):
        self.write("poses.json", {"tag": "motion", "ground": "none", "poses": [
            {"frame": 1, "cut": "fixed-a", "ms": 75},
            {"frame": 2, "cut": "fixed-b", "ms": 75, "move": {"torso": [2, 0]}},
            {"frame": 3, "cut": "change", "ms": 145},
        ]})
        run_rig(self, self.root, "plan")
        self.assertNotIn("contact", self.read("out/check.json")["failRules"])
        for mode in ("plan", "build"):
            with self.subTest(mode=mode):
                run_rig(self, self.root, mode, cuts=["change"])
                report = self.read("out/check.json")
                self.assertFalse(report["pass"])
                self.assertIn([1, 2], [issue["transition"] for issue in report["failures"]
                                       if issue["rule"] == "contact"])

    def test_ground_failures_identify_plan_and_drawn_checks(self):
        self.write("poses.json", {"tag": "motion", "poses": [{"frame": 1, "ms": 75}]})
        Image.fromarray(np.roll(np.array(self.base), -1, axis=0)).save(self.root / "lifted.png")
        self.run_tool("rig_ops", "rigplan", "drawn", rig=".", plan="poses.json", frames=["lifted.png"])
        drawn = self.read("drawn/check.json")["failures"]
        self.assertIn("drawn", [issue["check"] for issue in drawn if issue["rule"] == "ground"])
        self.assertNotIn("plan", [issue["check"] for issue in drawn if issue["rule"] == "ground"])

        self.write("poses.json", {"tag": "motion", "poses": [{"frame": 1, "ms": 75, "move": {"torso": [0, -1]}}]})
        self.run_tool("rig_ops", "rigplan", "planned", rig=".", plan="poses.json", frames=["lifted.png"])
        planned = self.read("planned/check.json")["failures"]
        self.assertIn("plan", [issue["check"] for issue in planned if issue["rule"] == "ground"])

    def test_plan_reports_bottom_before_clipping_for_floor_fit(self):
        self.write("poses.json", {"tag": "motion", "poses": [
            {"frame": 1, "ms": 75, "move": {"torso": [0, 6]}},
            {"frame": 2, "ms": 75},
        ]})
        run_rig(self, self.root, "plan")
        report = self.read("out/check.json")
        self.assertEqual([(row["bottom"], row["unclippedBottom"]) for row in report["rows"]], [(8, 11), (5, 5)])
        self.assertEqual([issue["frame"] for issue in report["failures"] if issue["rule"] == "ground"], [1])

    def test_loop_distinguishes_scheduled_wheel_patterns(self):
        plan = {"tag": "motion", "loop": True, "poses": [{"frame": i, "ms": 75} for i in range(1, 4)]}
        plan["poses"][1]["wheelPatterns"] = {"hand": 1}
        self.write("poses.json", plan)
        run_rig(self, self.root, "plan")
        self.assertIn("loop", self.read("out/check.json")["failRules"])
        plan["poses"][2]["wheelPatterns"] = {"hand": 2}
        self.write("poses.json", plan)
        run_rig(self, self.root, "plan")
        self.assertNotIn("loop", self.read("out/check.json")["failRules"])

    def test_sliding_part_can_bear_weight_without_being_a_planted_contact(self):
        plan = {"tag": "motion", "support": ["hand"], "poses": [
            {"frame": 1, "ms": 75, "move": {"hand": [1, 2]}},
            {"frame": 2, "ms": 75, "move": {"hand": [3, 2]}},
        ]}
        for fields, expected in [({}, {"contact", "weight"}), ({"slide": ["hand"]}, {"weight"}), ({"support": []}, set())]:
            with self.subTest(fields=fields):
                self.write("poses.json", {**plan, **fields})
                run_rig(self, self.root, "plan")
                self.assertEqual(set(self.read("out/check.json")["failRules"]) & {"contact", "weight"}, expected)

    def test_weight_counts_sliding_contacts_only_on_the_floor(self):
        for raised_first, raised_next, unsupported in [(False, False, False), (True, False, False), (True, True, True)]:
            with self.subTest(raised_first=raised_first, raised_next=raised_next):
                self.write("poses.json", {"tag": "motion", "support": ["hand"], "slide": ["torso"], "poses": [
                    {"frame": 1, "ms": 75, "move": {"torso": [0, -int(raised_first)], "hand": [1, 2 + int(raised_first)]}},
                    {"frame": 2, "ms": 75, "move": {"torso": [0, -int(raised_next)], "hand": [3, 2 + int(raised_next)]}},
                ]})
                run_rig(self, self.root, "plan")
                report = self.read("out/check.json")
                self.assertIn("contact", report["failRules"])
                self.assertEqual("weight" in report["failRules"], unsupported)

    def test_weight_checks_the_balance_of_a_body_with_only_sliding_contacts(self):
        self.write("poses.json", {"tag": "motion", "slide": ["hand"], "support": ["hand"], "poses": [
            {"frame": 1, "ms": 75, "move": {"hand": [1, 2]}},
            {"frame": 2, "ms": 75, "move": {"hand": [3, 2]}},
        ]})
        run_rig(self, self.root, "plan", checkBody={"names": {"hand": "배"}, "slides": True})
        self.assertEqual(set(self.read("out/check.json")["failRules"]) & {"contact", "weight"}, {"weight"})

    def test_ends_ignore_parts_already_hidden_in_the_base_of_another_body_plan(self):
        parts = {"upper": {"at": [4, 4], "rows": ["aaa"] * 2},
                 "far": {"at": [3, 4], "rows": ["c" * 10] * 4},
                 "near": {"at": [12, 4], "rows": ["b" * 9] * 4},
                 "torso": {"at": [2, 2], "rows": ["a" * 15] * 10}}
        self.rig.update(canvas=[24, 16], bones=[
            {"name": "torso", "parent": None, "pivot": [5, 5], "part": "torso"},
            {"name": "upper", "parent": "torso", "pivot": [4, 5], "part": "upper"},
            {"name": "far", "parent": "upper", "pivot": [6, 5], "part": "far"},
            {"name": "near", "parent": "upper", "pivot": [13, 5], "part": "near"},
        ], slots=[{"name": n, "part": n, "bone": n} for n in parts])
        self.write("rig.json", self.rig)
        base = Image.new("RGBA", (24, 16))
        for name, part in parts.items():
            self.write(f"parts/{name}.json", part)
            left, top = part["at"]
            for y, row in enumerate(part["rows"], top):
                for x, cell in enumerate(row, left):
                    base.putpixel((x, y), COLORS[cell])
        base.save(self.root / "base.png")
        self.write("poses.json", {"tag": "motion", "ground": "none", "poses": [
            {"frame": 1, "ms": 75, "move": {"near": [-5, 0]}},
            {"frame": 2, "ms": 75, "move": {"near": [-5, 0]}},
        ]})
        run_rig(self, self.root, "plan", checkBody={"names": {"far": "먼 끝", "near": "가까운 끝"}, "slides": False})
        ends = " ".join(note["text"] for note in self.read("out/check.json")["warningDetails"] if note["rule"] == "end")
        self.assertIn("가까운 끝", ends)
        self.assertNotIn("먼 끝", ends)
        run_rig(self, self.root, "plan")
        legacy_ends = " ".join(note["text"] for note in self.read("out/check.json")["warningDetails"] if note["rule"] == "end")
        self.assertIn("먼 2번 0%·0%", legacy_ends)

    def test_sliding_body_uses_part_labels_and_keeps_its_planted_contact_check(self):
        self.write("poses.json", {"tag": "motion", "support": ["hand"], "slide": ["torso"], "poses": [
            {"frame": 1, "ms": 75, "move": {"hand": [1, 2]}},
            {"frame": 2, "ms": 75, "move": {"hand": [3, 2]}},
        ]})
        run_rig(self, self.root, "plan", checkBody={"names": {"hand": "앞 지느러미", "torso": "몸통"}, "slides": True})
        report = self.read("out/check.json")
        self.assertNotIn("weight", report["failRules"])
        self.assertTrue(any("앞 지느러미" in entry["text"] for entry in report["failures"] if entry["rule"] == "contact"))


class RebuildShapeTest(unittest.TestCase):
    """흠 24: rebuilding one cut takes the turned drawing a kept cut already shows at that angle."""

    def test_rebuilt_cut_takes_the_kept_cut_drawing(self):
        sys.path.insert(0, str(TOOLS))
        import rig_ops
        rig = {"slots": [{"name": "head", "part": "head", "bone": "head"}],
               "bones": [{"name": "head", "parent": None, "pivot": [8, 8]}]}
        plan = {"poses": [{"frame": n, "rot": {"head": deg}} for n, deg in ((1, 0), (2, 4), (3, 7), (4, 3))]}
        layers = [{"layer": 0, "part": "head", "parent": None, "pivot": [8, 8], "radius": 2, "fx": False}]
        # The first build gave the 4° cut and the 3° cut one drawing at 4°; cut 2 is rebuilt, the others stay.
        known = [("head", "head", 0.0), ("head", "head", 4.0), ("head", "head", 7.0)]
        _, poses = rig_ops.collect_poses(rig, plan, layers, 2.5, {1, 3, 4}, known)
        self.assertEqual(poses[1]["head"]["angle"], 4.0)
        # Without the kept drawings the rebuilt cut snaps to the kept cut's exact 3° and gets a new drawing.
        _, poses = rig_ops.collect_poses(rig, plan, layers, 2.5, {1, 3, 4})
        self.assertEqual(poses[1]["head"]["angle"], 3.0)


class MouseRigBoundaryTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        fixture = Path(__file__).resolve().parent / "fixtures/mouse_2"
        self.root = Path(temporary.name) / "mouse_2"
        ignore = shutil.ignore_patterns("expected.json", "README.md")
        shutil.copytree(fixture, self.root, ignore=ignore)
        self.expected = json.loads((fixture / "expected.json").read_text(encoding="utf-8"))

    def read(self, name):
        return json.loads((self.root / name).read_text(encoding="utf-8"))

    def assert_checks(self, mode):
        self.assertEqual({c["id"]: c["ok"] for c in self.read("out/checks.json")}, self.expected[mode]["checks"])

    def assert_cells(self, mode):
        counts = {p.stem: sum(cell != "." for row in self.read(f"out/parts/{p.name}")["rows"] for cell in row)
                  for p in (self.root / "out/parts").glob("*.json") if p.name != "parts.json"}
        self.assertEqual(counts, self.expected[mode]["cells"])

    def assert_motion_report(self, mode):
        report = self.read("out/check.json")
        self.assertEqual(report["pass"], self.expected[mode]["pass"], report["fails"])
        self.assertEqual([[w["frame"], w["rule"]] for w in report["warningDetails"]], self.expected[mode]["warnings"])

    def test_joints_and_recut(self):
        (self.root / "skeleton.json").replace(self.root / "rig.json")
        files = run_rig(self, self.root, "joints")
        self.assertEqual(files, ["checks.json", "review/joints-8x.png"])
        self.assert_checks("joints")
        files = run_rig(self, self.root, "recut")
        self.assertIn("recompose.png", files)
        self.assert_checks("recut")
        self.assert_cells("recut")

    def test_fill_hidden(self):
        run_rig(self, self.root, "fill-hidden")
        self.assert_checks("fill-hidden")
        self.assert_cells("fill-hidden")

    def test_plan_and_partial_build(self):
        args = {"keep": ["#e8c45a", "#dde3ec"], "cuts": ["rest-b"]}
        files = run_rig(self, self.root, "plan", **args)
        self.assertEqual(files, ["check.json", "feedback.md", "sheet.png"])
        self.assert_motion_report("plan")
        feedback = (self.root / "out/feedback.md").read_text(encoding="utf-8")
        self.assertIn("## 프레임별 계획", feedback)
        for duration in self.expected["plan"]["ms"]:
            self.assertIn(f"{duration}ms · 맨 위 {self.expected['plan']['top']}행, 바닥 닿는 곳", feedback)
        files = run_rig(self, self.root, "build", **args)
        self.assertIn("motions/motion.json", files)
        self.assert_motion_report("build")
        self.assert_cells("build")
        self.assertEqual([f["keep"] for f in self.read("out/drawn-check.json")], self.expected["build"]["keep"])
        frames = self.read("out/motions/motion.json")["frames"]
        self.assertEqual([(f["label"], f["ms"]) for f in frames], [("rest-b", self.expected["plan"]["ms"][1])])

    def test_wrong_mode_and_canvas_report_korean_error(self):
        self.assertEqual(run_rig(self, self.root, "joints", requested="recut",
                                 error="리그 작업 이름이 맞지 않습니다."), [])
        self.assertEqual(run_rig(self, self.root, "unknown", error="리그 작업 이름이 맞지 않습니다."), [])
        Image.new("RGBA", (1, 1), COLORS["a"]).save(self.root / "base.png")
        self.assertEqual(run_rig(self, self.root, "joints", error="기준 그림과 관절의 캔버스가 다릅니다."), [])



class KeptFaultTest(unittest.TestCase):
    def test_thin_fault_is_old_only_on_an_unchanged_shape(self):
        sys.path.insert(0, str(TOOLS))
        import rig_ops
        now = np.zeros((6, 6, 4), np.uint8)
        now[2, 2] = (48, 48, 48, 255)
        earlier = now.copy()
        earlier[0, 5] = (48, 48, 48, 255)  # a cell cut away far from the faults' own cells
        fault = lambda kind, key, x, y: {"rule": kind, "kind": kind, "x": x, "y": y, "cell": [key, -1, -1], "fix": None}
        outline = {"rule": "darkest", "checked": True, "frames": [{"frame": 1, "faults": [
            fault("thin", "arm.base", 2, 2), fault("thin", "arm.p010_0", 2, 2), fault("closed", "arm.base", 2, 2)]}]}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "before.png"
            Image.fromarray(earlier).save(path)
            new, kept = rig_ops.split_kept_faults(outline, [now], [str(path)], ["arm.base"])
        self.assertEqual([f["cell"][0] for f in new["frames"][0]["faults"]], ["arm.p010_0"])
        self.assertEqual([(f["kind"], f["cell"][0]) for f in kept["frames"][0]["faults"]], [("thin", "arm.base"), ("closed", "arm.base")])


if __name__ == "__main__":
    unittest.main()


class LimbNamesTest(unittest.TestCase):
    def test_front_view_keeps_four_limbs(self):
        """M10c review 1: a model rig seen from the front stores every limb as centre; the limbs still come out as
        the four IK chains by their l and r names, not one arm_l holding the whole body."""
        sys.path.insert(0, str(TOOLS))
        from split_pkg.joints import limb_names
        bones = [("pelvis", None, "centre"), ("torso", "pelvis", "centre"), ("head", "torso", "centre")]
        for limb, parent, end in (("arm", "torso", "hand"), ("leg", "pelvis", "foot")):
            for s in ("l", "r"):
                bones += [(f"{limb}_{s}_up", parent, "centre"), (f"{limb}_{s}_lo", f"{limb}_{s}_up", "centre"),
                          (f"{end}_{s}", f"{limb}_{s}_lo", "centre")]
        sk = {"bones": [{"name": n, "parent": p, "side": s, "pivot": [0, 0]} for n, p, s in bones],
              "ik": {f"{l}_{s}": {"bones": [f"{l}_{s}_up", f"{l}_{s}_lo"]} for l in ("arm", "leg") for s in ("l", "r")}}
        limb = limb_names(sk)
        self.assertEqual({limb[n] for n in ("pelvis", "torso", "head")}, {"body"})
        for l, end in (("arm", "hand"), ("leg", "foot")):
            for s in ("l", "r"):
                self.assertEqual({limb[f"{l}_{s}_up"], limb[f"{l}_{s}_lo"], limb[f"{end}_{s}"]}, {f"{l}_{s}"})
        side = {**{n: "near" if "_l" in n else "far" for n, _, _ in bones}, "pelvis": "centre", "torso": "centre",
                "head": "centre"}
        for b in sk["bones"]:
            b["side"] = side[b["name"]]
        self.assertEqual(limb_names(sk), limb)
