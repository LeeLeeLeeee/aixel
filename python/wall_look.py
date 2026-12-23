"""W185: what a wall drawn piece by piece on its 1x frame looks like, with the problems 05 would find."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import numpy as np
from PIL import Image

import draw_code
import kinds_wall as walls

draw_code.run()
spec = json.loads(Path("wall-pieces.json").read_text())
settings, size = spec["wall"], spec["wall"]["tileSize"]
top = settings["view"] == "top-down"
view = Path("view")
view.mkdir(exist_ok=True)
problems = []


def save(image, name, scale):
    board = Image.new("RGBA", image.size, "#16161f")
    board.alpha_composite(image)
    board.resize((board.width * scale, board.height * scale), Image.Resampling.NEAREST).save(view / name)


for n in range(1, spec["count"] + 1):
    path = Path("out") / f"candidate-{n}.png"
    if path.parent.is_symlink() or path.is_symlink() or not path.is_file():
        problems.append(f"candidate-{n}: missing")
        continue
    with Image.open(path) as source:
        picture = np.array(source.convert("RGBA"))
    marks = walls.alpha_marks(picture, settings)
    if marks is None:
        problems.append(f"candidate-{n}: the sheet must be {spec['width']}x{spec['height']}")
        continue
    for piece in spec["pieces"]:
        x, y = piece["x"], piece["y"]
        wrong = int(marks[y:y + walls.piece_height(settings), x:x + size].sum())
        if wrong:
            problems.append(f"candidate-{n}, {piece['name']}: {wrong} pixels differ from mask.png")
    save(Image.fromarray(picture), f"parts-{n}.png", 3)
    if marks.any():
        problems.append(f"candidate-{n}: {int(marks.sum())} pixels differ from mask.png in all")
        continue
    if top:
        pieces = walls.extract(picture, settings)
        issues, _ = walls.top_seam_issues(pieces, settings)
        room = walls.render_top_rooms(pieces, settings)
    else:
        high, lows = walls.room_pieces(picture, settings)
        layout = walls.room_layout(settings["layout"])
        issues, _ = walls.seam_issues(high, lows, layout, size)
        room = walls.render_room(high, lows, layout, size)
    save(room, f"room-{n}.png", 2)
    seen = {(issue["type"], issue.get("direction"), *map(str, issue["pieces"])) for issue in issues}
    problems.extend(f"candidate-{n}: {kind} colors do not meet ({direction}) between {' and '.join(names)}"
                    for kind, direction, *names in sorted(seen, key=str))
(view / "problems.txt").write_text("\n".join(problems) or "none", encoding="utf-8")
