"""W169 app-owned preview for a tile pack at final cell resolution."""
import json
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from PIL import Image
import draw_code


def swatches(spec):
    size = spec["size"]
    count = spec.get("variants", 1)
    grid = 4 if count > 1 else 3
    parts = Image.new("RGBA", (size * count * len(spec["swatches"]), size), "#16161f")
    material = spec.get("material")
    width = (5 * count if material else grid) * size
    height = (3 * count if material else grid) * size
    seams = Image.new("RGBA", (width * len(spec["swatches"]), height), "#16161f")
    for i, name in enumerate(spec["swatches"]):
        path = Path("out") / f"{name}.png"
        if path.is_symlink() or not path.is_file():
            continue
        with Image.open(path) as source:
            if source.size != (size * count, size):
                continue
            image = source.convert("RGBA")
        parts.alpha_composite(image, (i * size * count, 0))
        cells = [image.crop((j * size, 0, (j + 1) * size, size)) for j in range(count)]
        if material:
            for a, first in enumerate(cells):
                for b, second in enumerate(cells):
                    x, y = i * width + b * 5 * size, a * 3 * size
                    seams.alpha_composite(first, (x, y))
                    seams.alpha_composite(second, (x + size, y))
                    seams.alpha_composite(first, (x + 3 * size, y))
                    seams.alpha_composite(second, (x + 3 * size, y + size))
        else:
            for y in range(grid):
                for x in range(grid):
                    seams.alpha_composite(cells[(x + y) % count], (i * width + x * size, y * size))
    view = Path("view")
    view.mkdir(exist_ok=True)
    for name, image in (("parts", parts), ("seams", seams)):
        image.resize((image.width * 3, image.height * 3), Image.Resampling.NEAREST).save(view / f"{name}.png")


def main():
    draw_code.run()
    band = Path("tile-band.json")
    if band.is_file():
        spec = json.loads(band.read_text())
        view = Path("view")
        view.mkdir(exist_ok=True)
        for n in range(1, spec["count"] + 1):
            path = Path("out") / f"candidate-{n}.png"
            if path.is_symlink() or not path.is_file():
                continue
            with Image.open(path) as image:
                if image.size == (spec["width"], spec["height"]):
                    image.resize((image.width * 3, image.height * 3), Image.Resampling.NEAREST).save(view / path.name)
        return
    box = Path("box-swatch.json")
    if box.is_file():
        swatches(json.loads(box.read_text()))
        return
    spec = json.loads(Path("tiles.json").read_text())
    size = spec["size"]
    layout = spec.get("fixedLayout")
    if not layout and Path("out/layout.json").is_file():
        layout = json.loads(Path("out/layout.json").read_text()).get("layout")
    assembled = layout == "assembled"
    pictures = {}
    for part in spec["parts"]:
        if part.get("assembledOnly") and not assembled or part.get("continuousOnly") and assembled:
            continue
        src = Path("out") / f'{part["id"]}.png' if part["draw"] else Path(part.get("previous", ""))
        if src.is_symlink() or not src.is_file():
            continue
        with Image.open(src) as image:
            if image.width > part["limit"][0] + size or image.height > part["limit"][1] + size:
                continue
            pictures[part["id"]] = image.convert("RGBA")

    view = Path("view")
    view.mkdir(exist_ok=True)
    room = spec["assembledRoom"] if assembled else spec["room"]
    board = Image.new("RGBA", (room["cols"] * size, room["rows"] * size), "#16161f")

    def paint(part, x, y):
        if part in pictures:
            board.alpha_composite(pictures[part], (x * size, y * size))

    for y, row in enumerate(room["backdrop"][5:], 5):
        for x, part in enumerate(row):
            paint(part, x, y)
    ledges = {(x + i, y) for _, x, y, *cells in room["pieces"] if cells and y < 5
              for i in range(cells[0])}
    rim = (size + 7) // 8 + 1

    def exposed(x, y):
        return 0 <= x < room["cols"] and 0 <= y < 5 and (x, y) not in ledges

    def grounded(px, py):
        # Rounded ledge ends of the 16-corner tiles, as in legacyShape: the corner weights add up to at least a half.
        x, u = divmod(2 * px + 1 + size, 2 * size)
        y, v = divmod(2 * py + 1 + size, 2 * size)
        weight = sum(wide * tall for cx, wide in ((x - 1, 2 * size - u), (x, u)) for cy, tall in ((y - 1, 2 * size - v), (y, v))
                     if cy >= 5 or (min(room["cols"] - 1, max(0, cx)), cy) in ledges)
        return weight * 2 >= 4 * size * size

    for part, x, y, *cells in room["pieces"]:
        cover = not assembled and part.startswith(("surface-", "trim-"))
        if (assembled or cover) and cells and y < 5:
            for i in range(cells[0]):
                paint(room["backdrop"][y][x + i], x + i, y)
        if part in pictures:
            paint(part, x, y)
            image = pictures[part]
            if cover:
                for sx in range(min(image.width, size * int(part[-1]))):
                    first = next((sy for sy in range(min(rim, image.height)) if image.getpixel((sx, sy))[3]), 0)
                    for sy in range(first):
                        board.putpixel((x * size + sx, y * size + sy), image.getpixel((sx, first)))
                for py in range(y * size, y * size + image.height) if y < 5 else ():
                    for px in range(x * size, min(board.width, x * size + image.width)):
                        if not grounded(px, py):
                            board.putpixel((px, py), (22, 22, 31, 255))
            if not assembled or not cells:
                continue
            end = x + cells[0]
            for sy in range(min(image.height, size)):
                for sx in range(min(image.width, size * cells[0])):
                    if image.getpixel((sx, sy))[3]:
                        continue
                    col = x + sx // size
                    if (sx < rim and exposed(x - 1, y) or sx >= size * cells[0] - rim and exposed(end, y)
                            or sy < rim and exposed(col, y - 1) or sy >= size - rim and exposed(col, y + 1)):
                        board.putpixel((x * size + sx, y * size + sy), (22, 22, 31, 255))
        elif cells:
            for i in range(cells[0]):
                paint(room["backdrop"][y][x + i], x + i, y)
    board.resize((board.width * 2, board.height * 2), Image.Resampling.NEAREST).save(view / "room.png")

    parts = Image.new("RGBA", (size * 17, size * (6 if assembled else 8 if "deep-b" in pictures else 5)), "#16161f")
    for i, part in enumerate(spec["parts"]):
        if part["id"] in pictures:
            parts.alpha_composite(pictures[part["id"]], (i % 5 * size * 17 // 5, i // 5 * size * 3 // 2))
    parts.resize((parts.width * 2, parts.height * 2), Image.Resampling.NEAREST).save(view / "parts.png")

    seams = Image.new("RGBA", (size * 4, size * 9), "#16161f")
    base_rows = ((1, 2, 3, 4), (3, 1, 4, 2), (2, 4, 1, 3), (4, 3, 2, 1))
    for y, row in enumerate(base_rows):
        for x, number in enumerate(row):
            image = pictures.get(f"base-{number}")
            if image:
                seams.alpha_composite(image, (x * size, y * size))
    for part, start in (("near", 5), ("deep", 7)):
        images = [pictures[name] for name in (part, f"{part}-b", f"{part}-c", f"{part}-d") if name in pictures]
        if images:
            for y in range(start, start + 2):
                for x in range(4):
                    seams.alpha_composite(images[(x + (y - start) * 2) % len(images)], (x * size, y * size))
    seams.resize((seams.width * 2, seams.height * 2), Image.Resampling.NEAREST).save(view / "seams.png")

    if "deep-b" in pictures and not assembled:
        rules = {part["id"]: part.get("rule") or {} for part in spec["parts"]}
        mix = random.Random(1)
        depth = Image.new("RGBA", (size * 24, size * 13), "#16161f")

        def lay(names, x, y):
            names = [name for name in names if name in pictures]
            if names:
                name = mix.choices(names, [rules[name].get("weight", 1) for name in names])[0]
                depth.alpha_composite(pictures[name], (x * size, y * size))

        # 가운데 구덩이(가로 10~13칸, 세로 8칸)로 벽 옆의 속도 보인다
        for y in range(13):
            for x in range(24):
                pit = max(10 - x, 0, x - 13) + max(y - 7, 0)
                deep = min(y + 1, pit)
                if deep:
                    lay([f"base-{n}" for n in range(1, 5)] if deep == 1 else ["near", "near-b", "near-c"] if deep == 2
                        else ["deep", "deep-b", "deep-c", "deep-d"], x, y)
        for x in range(0, 24, 2):
            top = 8 if 10 <= x < 14 else 0
            for y, name in enumerate(("surface-2", "inside-2")):
                if name in pictures and (y == 0 or x % 6):
                    depth.alpha_composite(pictures[name].crop((0, 0, size * 2, size)), (x * size, (top + y) * size))
        depth.resize((depth.width * 2, depth.height * 2), Image.Resampling.NEAREST).save(view / "depth.png")


if __name__ == "__main__":
    main()
