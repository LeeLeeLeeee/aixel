import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image


TOOLS = Path(__file__).resolve().parents[1]
COLORS = {"a": (48, 48, 48, 255), "b": (167, 115, 85, 255), "c": (235, 153, 153, 255)}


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

    def run_rig(self, mode, args):
        self.write("in.json", {"sourceHash": "h", "mode": mode, "args": args})
        process = subprocess.run([sys.executable, "-B", str(TOOLS / "rig.py"), mode, str(self.root)],
                                 capture_output=True, text=True, check=False)
        return process.returncode, self.read("out/result.json")

    def test_turn_starts_from_the_whole_cut_pose(self):
        pose = {"move": {"torso": [1, 0]}, "rot": {"hand": 0}}
        code, result = self.run_rig("turn", {"bone": "hand", "degrees": ["0", "90"], "pose": json.dumps(pose)})
        self.assertEqual(code, 0, result["error"])
        moved = np.roll(np.array(self.base), 1, axis=1)
        with Image.open(self.root / "out/turn/0.png") as still, Image.open(self.root / "out/turn/1.png") as turned:
            self.assertTrue((np.array(still) == moved).all())
            self.assertFalse((np.array(turned) == moved).all())
        code, result = self.run_rig("turn", {"bone": "hand", "degrees": ["0"], "pose": json.dumps({"rot": {"nope": 5}})})
        self.assertNotEqual(code, 0)
        self.assertEqual(result["error"], "미리보기 각도와 컷 자세를 확인해 주세요.")


if __name__ == "__main__":
    unittest.main()
