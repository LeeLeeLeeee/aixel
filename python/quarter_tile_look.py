"""Inspect native quarter-view tile art on its pixel grid."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from PIL import Image

import draw_code

draw_code.run()
spec = json.loads(Path("quarter.json").read_text())
w, h = spec["width"], spec["height"]
parts = spec["parts"]
pictures = {}
for part in parts:
    name = part["id"] + ".png"
    path = Path("out" if part["draw"] else "previous") / name
    if path.parent.is_symlink() or path.is_symlink() or not path.is_file():
        continue
    with Image.open(path) as source:
        if source.size == (w, h):
            pictures[part["id"]] = source.convert("RGBA")

view = Path("view")
view.mkdir(exist_ok=True)
background = "#2a2731"
grid = Image.new("RGBA", (6 * (w + 4), ((len(parts) + 5) // 6) * (h + 4)), background)
for i, part in enumerate(parts):
    picture = pictures.get(part["id"])
    if picture is not None:
        grid.alpha_composite(picture, (i % 6 * (w + 4) + 2, i // 6 * (h + 4) + 2))
grid.resize((grid.width * 4, grid.height * 4), Image.Resampling.NEAREST).save(view / "parts.png")

room = spec["room"]
preview = Image.new("RGBA", (max(p["x"] for p in room) + w, max(p["y"] for p in room) + h), background)
for placement in room:
    picture = pictures.get(placement["id"])
    if picture is not None:
        preview.alpha_composite(picture, (placement["x"], placement["y"]))
preview.resize((preview.width * 2, preview.height * 2), Image.Resampling.NEAREST).save(view / "room.png")
