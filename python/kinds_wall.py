"""Fit an isolated wall sheet, cut its pieces, and inspect the assembled room.

Ported from game-workbench tools/make/kinds/wall.py and wall.py (M6b) without Aseprite or status files. The sample room
stands the chosen actor (`actor.png`) instead of a character registered in the game.
"""
import numpy as np
from PIL import Image, ImageDraw

from pixel import ALPHA, block_mode, load_rgba, to_palette
from quality import colour_keys
from tile_fit import as_check, failure_picture, sample_foreground, wants_check
from pixel_components import components
from stage import tile_location_check
from wall_geometry import RULES, TOP_ORIGINALS, TOP_RULES, block, expected_solid, faces, low_piece, piece_height, piece_regions, slots, top_piece_regions


def material_pattern(folder, spec, args, review, skips=None):
    """Sample the raw wall bands, one image per variant, before lighting and rims are drawn."""
    import box_wall
    from quarter_box_wall import geometry

    settings = spec["wall"]
    size = settings["tileSize"]
    count = settings.get("variants", box_wall.RULES["variants"]["max"])
    depth = geometry(size)["highHeight"] if settings["view"] == "quarter" else size
    source = load_rgba(folder / "box-material.png")
    strip = box_wall.material_strip(source, size, count, material_tile_size=args["boxMaterialTileSize"], depth=depth)
    tiles = []
    (folder / "out" / "tiles").mkdir(exist_ok=True)
    for index, window in enumerate(np.split(strip, count, axis=1), 1):
        file = f"tiles/{index}.png"
        Image.fromarray(window.astype(np.uint8)).save(folder / "out" / file)
        tiles.append({"file": file, "cut": None})
    return [], {"tiles": tiles}


PIECE_NAMES = (
    "X 직선", "Y 직선", "뒤 모서리", "앞 모서리", "X 끝 마감", "Y 끝 마감",
    "왼쪽 모서리", "오른쪽 모서리", "X 시작 마감", "Y 시작 마감",
)


def alpha_marks(image, settings):
    (w, h), _ = slots(settings)
    if image.shape != (h, w, 4):
        return None
    return image[..., 3] != expected_solid(settings) * 255


def picture_checks(image, settings, skips=None):
    (w, h), boxes = slots(settings)
    fits = image.shape == (h, w, 4)
    rows = [{"id": "fits", "ok": fits, "detail": f"조각 {len(boxes)}장 · 틀 {w}×{h}px"}]
    if not wants_check(skips, "alpha"):
        return rows
    wrong = int(alpha_marks(image, settings).sum()) if fits else 0
    return [*rows, {"id": "alpha", "ok": fits and not wrong,
                    "detail": f"윤곽 안팎의 잘못된 투명 칸 {wrong}개" if fits else "틀 크기를 먼저 맞추세요."}]


def checker_band(edge):
    """Return the two grays and square size when an outer edge alternates regularly."""
    rgb = edge[:, :3]
    gray = (np.ptp(rgb, axis=1) <= 8) & (edge[:, 3] >= ALPHA)
    if gray.mean() < .9:
        return None
    shades, counts = np.unique(rgb[gray, 1], return_counts=True)
    if len(shades) < 2:
        return None
    two = shades[np.argsort(counts)[-2:]]
    line = rgb[:, 1].astype(int)
    line[~gray] = -1000
    distances = abs(line[:, None] - two)
    labels = distances.argmin(axis=1)
    if np.count_nonzero(distances.min(axis=1) <= 3) < len(line) * .9:
        return None
    # Ignore the first and last runs, which may be partial squares at the image edge.
    widths = np.diff(np.flatnonzero(labels[1:] != labels[:-1]))
    if len(widths) < 3:
        return None
    period = int(np.median(widths))
    if period < 2 or np.mean(abs(widths - period) <= 1) < .9:
        return None
    return sorted(two.tolist()), period


def painted_checker(source):
    for row, col in ((source[0], source[:, 0]), (source[-1], source[:, -1])):
        horizontal, vertical = checker_band(row), checker_band(col)
        if horizontal and vertical and horizontal[0] == vertical[0] and abs(horizontal[1] - vertical[1]) <= 1:
            return True
    return False


def reversed_wall_foot(foreground, logical_height):
    """The rear piece's front bottom edges should meet downwards in the center."""
    # Only the wall body determines its projection. Detached marks can still be repaired by the outline check.
    ys, xs = np.asarray(max(components(foreground), key=len)).T
    height, width = int(ys.max() - ys.min() + 1), int(xs.max() - xs.min() + 1)
    bottoms = np.full(width, -1)
    np.maximum.at(bottoms, xs - xs.min(), ys - ys.min())
    bands = [bottoms[width * start // 16:width * end // 16] for start, end in ((3, 5), (7, 9), (11, 13))]
    if any(not len(band) or np.any(band < 0) for band in bands):
        return False
    left, center, right = [np.median(band) for band in bands]
    return min(left, right) - center >= 2 * height / logical_height


def normalize(source, settings, colors):
    """Apply the shared tileset foreground and block sampling to each reference slot."""
    (w, h), boxes = slots(settings)
    size = settings["tileSize"]
    is_top = settings.get("view") == "top-down"
    cols = (len(boxes) + 1) // 2
    slot_height = piece_height(settings)
    sx, sy = source.shape[1] / w, source.shape[0] / h
    if painted_checker(source):
        message = "배경에 그려진 회색 체커 무늬가 있습니다. 단색 자홍 배경으로 다시 그려 주세요."
        checks = [{"id": "background", "ok": False, "detail": message}]
        return {
            "grid": {"blockSize": [sx, sy], "logicalSize": [w, h], "pieces": [], "ok": False, "problem": message},
            "logical": np.zeros((h, w, 4), np.uint8),
            "failure": {"message": message, "cause": "design", "checks": checks},
        }
    mask, flat = sample_foreground(source)
    if np.all(source[..., 3] > 127) and flat:
        # Let the shared border sampler handle arbitrary solid backgrounds.
        # Strong magenta edges can vary more than its flat-colour tolerance.
        red, green, blue = source[..., :3].transpose(2, 0, 1).astype(int)
        chroma = (red - green > 100) & (blue - green > 100)
        if chroma[0].mean() > .7:
            mask &= ~chroma
    transparent = source.copy()
    transparent[~mask] = 0
    logical = np.zeros((h, w, 4), np.uint8)
    design = np.zeros_like(logical)
    ylimit = round((boxes[0][1] + slot_height + boxes[cols][1]) * sy / 2)
    xlimits = [0, *[round((boxes[i - 1][0] + size + boxes[i][0]) * sx / 2) for i in range(1, cols)],
               source.shape[1]]
    problems, details, outline_pieces, wide_pieces = [], [], [], []
    failure = None
    marks = np.zeros((h, w), bool)
    if not flat:
        problems.append("투명하거나 한 가지 색인 배경을 찾지 못했습니다.")
    if sx < 1 or sy < 1:
        problems.append("원본이 조각 틀보다 작습니다.")
    for i, (x, y) in enumerate(boxes):
        row, col = divmod(i, cols)
        top, bottom = (0, ylimit) if row == 0 else (ylimit, source.shape[0])
        left, right = xlimits[col:col + 2]
        sample = transparent[top:bottom, left:right]
        yy, xx = np.nonzero(sample[..., 3] >= ALPHA)
        role = TOP_ORIGINALS[i] if is_top else RULES["pieces"][i][0]
        label = f"{i + 1}번 {role if is_top else PIECE_NAMES[i]}"
        if not len(xx):
            problems.append(f"{label} 조각이 비었습니다.")
            continue
        solid = np.logical_or.reduce(piece_regions(settings, i))
        start = slot_height - size if is_top and role not in TOP_RULES["raised"] else 0
        y += start
        solid = solid[start:]
        ph = len(solid)
        # Align one logical pixel at an edge. Interior gaps stay visible to the check.
        padded = np.pad(solid, 1)
        nearby = [padded[dy:dy + ph, dx:dx + size] for dy, dx in ((0, 1), (1, 0), (1, 2), (2, 1))]
        inner = solid & np.logical_and.reduce(nearby)
        outer = solid | np.logical_or.reduce(nearby)
        x0, x1, y0, y1 = int(xx.min()), int(xx.max()) + 1, int(yy.min()), int(yy.max()) + 1
        pw, height = x1 - x0, y1 - y0
        xshift = abs((left + (x0 + x1) / 2) / sx - (x + size / 2))
        yshift = abs((top + (y0 + y1) / 2) / sy - (y + ph / 2))
        width_ratio = pw / sx / size
        misplaced = xshift > size / 3 or yshift > size / 3 or abs(height / sy / ph - 1) > .3
        oversized = not misplaced and width_ratio > 1.3 and sx >= 1
        if misplaced or width_ratio < .7:
            problems.append(f"{label} 조각의 자리 또는 크기가 틀과 다릅니다.")
        if oversized:
            # Keep the original scale of the texture inside the reference slot.
            x0, x1 = round(x * sx) - left, round((x + size) * sx) - left
            wide_pieces.append(f"{label} · 틀보다 {width_ratio:.2f}배 넓게 그렸습니다. 틀 가운데만 잘라 넘깁니다. 조각을 다시 칠하세요.")
        crop = sample[y0:y1, x0:x1]
        crop_width = crop.shape[1]
        if crop_width >= size and height >= ph:
            piece, fit = block_mode(crop, crop_width / size, 0, height / ph, 0)
        else:
            piece = np.array(Image.fromarray(crop).resize((size, ph), Image.Resampling.NEAREST))
            fit = 0.0
        seen = piece[..., 3] >= ALPHA
        mismatch = (inner & ~seen) | (seen & ~outer)
        marks[y:y + ph, x:x + size] = mismatch
        bad = int(np.count_nonzero(mismatch))
        if (role == "back-corner" and not misplaced and not oversized
                and (inner & ~seen).any() and reversed_wall_foot(crop[..., 3] >= ALPHA, ph)):
            message = "뒤 모서리의 밑단이 가운데에서 위로 꺾였습니다. 참조 틀의 밑면은 가운데로 내려옵니다."
            failure = {
                "message": message, "cause": "design", "code": "frame-mismatch",
                "projection": {"message": message, "x": x, "y": y, "width": size, "height": ph},
                "next": "디자인 단계에서 뒤 모서리의 두 앞면을 바닥까지 채우고, 밑단이 가운데 아래쪽에서 만나게 다시 요청해 주세요.",
                "picture": failure_picture((left + x0, top + y0, left + x1, top + y1), inner & ~seen),
            }
        if bad and not oversized:
            outline_pieces.append(f"{label} ({bad}칸)")
        details.append({"role": role, "fit": round(fit, 4), "edgePixels": int(np.count_nonzero(seen ^ solid)),
                        "badPixels": bad})
        design[y:y + ph, x:x + size] = np.where((solid & seen)[..., None], piece, 0)
        # Align small silhouette jitter. Diagnostic crops retain any larger interior gaps.
        opaque = np.argwhere(seen)
        if len(opaque):
            for py, px in np.argwhere(solid & ~seen & ~inner):
                yy0, xx0 = opaque[np.argmin(np.square(opaque - [py, px]).sum(axis=1))]
                piece[py, px] = piece[yy0, xx0]
        piece[~solid] = 0
        logical[y:y + ph, x:x + size] = piece
    placed = to_palette(logical, colors)
    checks = picture_checks(placed, settings)
    if problems:
        checks.append({"id": "grid", "ok": False, "detail": " ".join(problems)})
    if wide_pieces:
        checks.append({"id": "wallWidth", "ok": False, "detail": " ".join(wide_pieces)})
    if outline_pieces:
        checks.append({"id": "wallOutline", "ok": False, "detail": "윤곽 손질 · " + ", ".join(outline_pieces)})
    outline = placed.copy()
    outline[marks] = (255, 76, 148, 255)
    ok = all(check["ok"] for check in checks)
    repairable = bool(outline_pieces or wide_pieces) and not problems
    guidance = "표시된 조각을 손질하세요." if repairable else "조각 틀에 맞춰 다시 그려 주세요."
    message = None if ok else guidance + " " + " ".join(check["detail"] for check in checks if not check["ok"])
    return {
        "grid": {"blockSize": [sx, sy], "logicalSize": [w, h], "pieces": details, "ok": ok, "problem": message},
        "logical": logical, "failure": failure, "placed": placed, "design": design, "size": [w, h], "checks": checks,
        "ok": ok, "message": message, "cause": None if ok else "design",
        "repairable": repairable, "outline": outline if marks.any() else None,
    }


def extract(image, settings):
    size = settings["tileSize"]
    height = piece_height(settings)
    return [image[y:y + height, x:x + size].copy() for x, y in slots(settings)[1]]


def room_pieces(image, settings):
    size = settings["tileSize"]
    high = extract(image, settings)
    return high, [low_piece(piece, size, size // 2) for piece in high]


def manifest(settings, low):
    size, count = settings["tileSize"], settings["layout"]
    return {
        "version": 1, "tileSize": size, "view": "quarter", "tileWidth": size, "tileHeight": size // 2,
        "columns": count, "high": {"file": "walls.png", "height": settings["height"] * size},
        "low": {"file": "walls-low.png", "height": low},
        "pieces": [{"index": i, "role": role, "mask": mask, "atlas": [i, 0]}
                   for i, (role, mask) in enumerate(RULES["pieces"][:count])],
        "fallback": RULES["fallback"],
    }


def room_layout(count):
    """Keyed by map cell, with (piece index, is low) values."""
    walls = {(1, 1): (2, False), (6, 1): (4, False), (1, 6): (5, False), (6, 6): (3, True),
             (3, 3): (0, False), (4, 3): (4, False)}
    for i in range(2, 6):
        walls.update({(i, 1): (0, False), (1, i): (1, False), (i, 6): (0, True), (6, i): (1, True)})
    if count == 10:
        walls.update({(6, 1): (7, False), (1, 6): (6, False), (3, 3): (8, False),
                      (6, 2): (5, False), (2, 6): (4, False), (6, 3): (9, True), (3, 6): (8, True)})
    return walls


def rgb_difference(a, b):
    return np.abs(a[..., :3].astype(np.int16) - b[..., :3]).max(axis=-1)


def surface_variation(tile, top, last):
    """Measure adjacent opaque pixels within the cap and each exposed face."""
    half = len(last) // 2
    opaque = tile[..., 3] >= ALPHA
    face = opaque & (np.arange(len(tile))[:, None] > last)
    variations = []
    for region, valid in (
        (tile[:half], opaque[:half] & top),
        (tile[:, :half], face[:, :half]),
        (tile[:, half:], face[:, half:]),
    ):
        vertical = rgb_difference(region[1:], region[:-1])[valid[1:] & valid[:-1]]
        horizontal = rgb_difference(region[:, 1:], region[:, :-1])[valid[:, 1:] & valid[:, :-1]]
        differences = np.concatenate((vertical, horizontal))
        variations.append(np.percentile(differences, 90) if differences.size else 0)
    return variations


def mortar_rows(tile, x, last, rise):
    columns = np.arange(max(0, x - 1), min(tile.shape[1], x + 2))
    rows = np.arange(1, rise + 1)
    strip = tile[last[columns] + rows[:, None], columns]
    light = strip[..., :3] @ np.array([.2126, .7152, .0722])
    # A mortar row should be darker than the nearby stone across the narrow edge strip.
    padded = np.pad(light, ((3, 3), (0, 0)), mode="edge")
    ceiling = np.maximum.reduce([padded[offset:offset + rise] for offset in range(7)])
    dark = np.all((ceiling - light >= 32) & (strip[..., 3] >= ALPHA), axis=1)
    runs = np.flatnonzero(np.diff(np.r_[False, dark, False])).reshape(-1, 2)
    starts = runs[(runs[:, 0] > 2) & (runs[:, 1] < rise - 2) & (np.diff(runs, axis=1)[:, 0] <= 3), 0]
    gaps = np.diff(starts)
    if len(gaps) < 2 or np.median(gaps) < 5 or np.mean(abs(gaps - np.median(gaps)) <= 1) < .75:
        return np.array([], dtype=int)
    return starts


def mortar_jumps(a, b, fa, fb, last, rise):
    first, second = mortar_rows(a, fa, last, rise), mortar_rows(b, fb, last, rise)
    jumps = np.zeros(rise, bool)
    if not len(first) or not len(second):
        return jumps
    distances = abs(first[:, None] - second)
    unmatched_a = distances.min(axis=1) > 1
    unmatched_b = distances.min(axis=0) > 1
    if unmatched_a.mean() >= .5 and unmatched_b.mean() >= .5:
        jumps[first[unmatched_a]] = True
        jumps[second[unmatched_b]] = True
    return jumps


def seam_issues(high, lows, walls, size):
    """Compare like-height contacts along the cap and the face exposed in the room."""
    top, _ = faces(size, 0)
    first = top.argmax(axis=0)
    last = len(top) - 1 - top[::-1].argmax(axis=0)
    half, issues, pairs = size // 2, [], 0
    variations = [[surface_variation(tile, top, last) for tile in tiles] for tiles in (high, lows)]
    for (x, y), (index, low) in walls.items():
        tiles = lows if low else high
        for direction, neighbour, xa, xb, fa, fb, face in (
            ("x", (x + 1, y), np.arange(half, size), np.arange(half), half - 1, 0, 1),
            ("y", (x, y + 1), np.arange(half), np.arange(half, size), half, size - 1, 2),
        ):
            other = walls.get(neighbour)
            if other is None or other[1] != low:
                continue
            pairs += 1
            a, b = tiles[index], tiles[other[0]]
            a_y, b_y = last[xa], first[xb]
            rise = len(a) - half
            for surface, region, ay, ax, by, bx in (
                ("cap", 0, a_y, xa, b_y, xb),
                ("face", face, last[fa] + np.arange(1, rise + 1), np.full(rise, fa),
                 last[fb] + np.arange(1, rise + 1), np.full(rise, fb)),
            ):
                a_edge, b_edge = a[ay, ax], b[by, bx]
                opaque = (a_edge[:, 3] >= ALPHA) & (b_edge[:, 3] >= ALPHA)
                limit = max(16, variations[low][index][region], variations[low][other[0]][region])
                jumps = opaque & (rgb_difference(a_edge, b_edge) > limit)
                if not jumps.any() or jumps.sum() < .6 * opaque.sum():
                    jumps = mortar_jumps(a, b, fa, fb, last, rise) & opaque if surface == "face" else np.zeros_like(jumps)
                if jumps.any():
                    issues.append({"type": surface, "height": "low" if low else "high", "direction": direction,
                                   "cells": [[x, y], list(neighbour)], "pieces": [index, other[0]],
                                   "pixels": np.column_stack((ax[jumps], ay[jumps], bx[jumps], by[jumps])).tolist()})
    # A dark rectangle entirely within a corner cap is visible even if the edge colours match.
    for i in (2, 3, 6, 7):
        if i >= len(high):
            continue
        cap = high[i][:half, :, :3]
        light = cap @ np.array([.2126, .7152, .0722])
        dark = top & (light < np.median(light[top]) - 24)
        for component in components(dark):
            points = np.asarray(component)
            y0, x0 = points.min(axis=0)
            y1, x1 = points.max(axis=0)
            area = (y1 - y0 + 1) * (x1 - x0 + 1)
            if x1 <= x0 or y1 <= y0 or len(points) < area * .8:
                continue
            if y0 == 0 or x0 == 0 or y1 + 1 >= half or x1 + 1 >= size or not top[y0 - 1:y1 + 2, x0 - 1:x1 + 2].all():
                continue
            issues.append({"type": "dark-cap-rectangle", "height": "high", "pieces": [i],
                           "pixels": points[:, ::-1].tolist()})
    return issues, pairs


def sample_actor(size):
    half = size // 2
    actor = Image.new("RGBA", (half, size))
    draw = ImageDraw.Draw(actor)
    draw.ellipse((half // 4, 0, half * 3 // 4, size // 3), fill="#c8ced7")
    draw.polygon([(half // 4, size // 3), (half * 3 // 4, size // 3), (half - 1, size - 1), (0, size - 1)], fill="#8c97a8")
    return actor


def render_room(high, lows, walls, size, actor=None):
    half = size // 2
    rise = len(high[0]) - half
    if actor is None:
        actor = sample_actor(size)
    room = Image.new("RGBA", (size * 10, rise + size * 6), "#242836")
    origin = room.width // 2 - half, rise + size // 2

    def pos(x, y):
        return origin[0] + (x - y) * half, origin[1] + (x + y) * size // 4

    tile = block(size, 0)
    base = np.array(tile)
    base[base[..., 3] != 0] = (106, 98, 89, 255)
    floor = Image.fromarray(base)
    for y in range(1, 7):
        for x in range(1, 7):
            room.alpha_composite(floor, pos(x, y))
    draws = [(x, y, Image.fromarray((lows if low else high)[i]), 1) for (x, y), (i, low) in walls.items()]
    draws += [(2, 0, actor, 0), (2, 3, actor, 0), (5, 5, actor, 0)]
    # The Godot room draws walls before actors when their feet share the same depth.
    for x, y, art, wall in sorted(draws, key=lambda entry: (entry[0] + entry[1], -entry[3], entry[0])):
        px, py = pos(x, y)
        room.alpha_composite(art, (px + (size - art.width) // 2, py + (half if wall else half // 2) - art.height))
    return room


TOP_SAMPLE_ROOMS = (
    ("#########", "#...#...#", "#...#...#", "#########", "#...#...#", "#########"),
    ("###   ###", "#.#   #.#", "#.#####.#", "#.......#", "####.####", "   ###   "),
)


def top_room_role(x, y, walls, floor):
    # N, E, S, W bits are shared with the wall mask used by the game.
    sides = ((0, -1, 1), (1, 0, 4), (0, 1, 16), (-1, 0, 64))
    neighbors = [(dx, dy, bit) for dx, dy, bit in sides if (x + dx, y + dy) in walls]
    mask = sum(bit for _, _, bit in neighbors)

    def straight(first, second, preferred, other):
        if first in floor:
            return preferred
        if second in floor or (second in walls and first not in walls):
            return other
        return preferred

    horizontal = straight((x, y + 1), (x, y - 1), "top", "bottom")
    vertical = straight((x + 1, y), (x - 1, y), "left", "right")
    if not mask:
        return "top", "?"
    if not mask & (1 | 16):
        return horizontal, ""
    if not mask & (4 | 64):
        return vertical, ""
    corner = TOP_RULES["corners"].get(str(mask))
    if corner:
        diagonal = (x + sum(dx for dx, _, _ in neighbors), y + sum(dy for _, dy, _ in neighbors))
        return corner[0 if diagonal in floor else 1], ""
    if mask == TOP_RULES["cross"]:
        return horizontal, "+"
    tee = TOP_RULES["tees"][str(mask)]
    return (vertical if tee.endswith(("-left", "-right")) else horizontal), "T"


def top_room_cells(sample):
    walls = {(x, y) for y, row in enumerate(sample) for x, c in enumerate(row) if c == "#"}
    floor = {(x, y) for y, row in enumerate(sample) for x, c in enumerate(row) if c == "."}
    return {cell: top_room_role(*cell, walls, floor) for cell in sorted(walls)}, floor


def top_room_art(pieces):
    art = dict(zip(TOP_ORIGINALS, pieces))
    for role, original in TOP_RULES["mirrors"].items():
        if original in art:
            art[role] = art[original][:, ::-1]
    return art


def top_seam_issues(pieces, settings):
    size, height = settings["tileSize"], piece_height(settings)
    art = top_room_art(pieces)
    regions = {role: top_piece_regions(settings, role) for role in art}
    variations = {}
    for role, tile in art.items():
        for surface, valid in enumerate(regions[role][:2]):
            vertical = rgb_difference(tile[1:], tile[:-1])[valid[1:] & valid[:-1]]
            horizontal = rgb_difference(tile[:, 1:], tile[:, :-1])[valid[:, 1:] & valid[:, :-1]]
            differences = np.concatenate((vertical, horizontal))
            variations[role, surface] = np.percentile(differences, 90) if differences.size else 0
    issues, pairs = [], 0
    edge_run = max(2, size // 4)
    for room, sample in enumerate(TOP_SAMPLE_ROOMS):
        cells, _ = top_room_cells(sample)
        for (x, y), (role, substitute) in cells.items():
            for direction, neighbour in (("x", (x + 1, y)), ("y", (x, y + 1))):
                other, other_substitute = cells.get(neighbour, (None, None))
                if other is None or substitute or other_substitute:
                    continue
                if direction == "x":
                    ae, be = (slice(None), -1), (slice(None), 0)
                else:
                    # Compare where the next piece starts, including cap-only pieces aligned at the bottom.
                    start = 0 if other in TOP_RULES["raised"] else height - size
                    ae, be = (start + size - 1, slice(None)), (start, slice(None))
                contacts = [a[ae] & b[be] for a, b in zip(regions[role][:2], regions[other][:2])]
                pairs += any(contact.any() for contact in contacts)
                for surface, contact in enumerate(contacts):
                    limit = max(16, variations[role, surface], variations[other, surface])
                    jumps = contact & (rgb_difference(art[role][ae], art[other][be]) > limit)
                    if not jumps.any():
                        continue
                    # A local break stays visible even when a taller piece adds matching pixels.
                    local_break = np.lib.stride_tricks.sliding_window_view(jumps, edge_run).all(axis=-1).any()
                    if local_break or jumps.sum() >= .6 * contact.sum():
                        issues.append({"type": ("cap", "face")[surface], "room": room, "direction": direction,
                                       "cells": [[x, y], list(neighbour)], "pieces": [role, other]})
    return issues, pairs


def render_top_rooms(pieces, settings, actor=None):
    size = settings["tileSize"]
    rise = (settings["frontHeight"] - 1) * size
    if actor is None:
        actor = sample_actor(size)
    rooms = Image.new("RGBA", (21 * size, 8 * size + rise), "#242836")
    art = {role: Image.fromarray(piece) for role, piece in top_room_art(pieces).items()}
    draw = ImageDraw.Draw(rooms)
    for index, sample in enumerate(TOP_SAMPLE_ROOMS):
        cells, floor = top_room_cells(sample)
        left = (1 + 10 * index) * size
        top = size + rise

        def pos(x, y):
            return left + x * size, top + y * size

        for x, y in floor:
            px, py = pos(x, y)
            draw.rectangle((px, py, px + size - 1, py + size - 1), fill="#6a6259")
        labels = []
        actor_cell = (2, 2) if index == 0 else (6, 3)
        for y in range(len(sample)):
            for x in range(len(sample[y])):
                px, py = pos(x, y)
                if (x, y) not in cells:
                    continue
                role, substitute = cells[x, y]
                rooms.alpha_composite(art[role], (px, py - rise))
                if substitute:
                    labels.append((px + size // 2, py + size // 2, substitute))
            if actor_cell[1] == y:
                px, py = pos(*actor_cell)
                rooms.alpha_composite(actor, (px + (size - actor.width) // 2, py + size - actor.height))
        for px, py, label in labels:
            draw.text((px, py), label, anchor="mm", fill="#ffe085", stroke_width=1, stroke_fill="#242836")
    return rooms


# ── W95 「상자 안」 (docs/contracts/w95-box-wall.md): the pieces are composed by box_wall.py; files are read and written here.

BOX_LABELS = {
    "materialOpaque": "재질 불투명", "materialRepeat": "재질 반복", "materialTexture": "재질 무늬",
    "boxLight": "면 밝기 순서", "boxFaces": "모서리 면 밝기", "boxRim": "윗단과 벽 밑 줄", "boxSeams": "조각 이음",
    "boxDiagonal": "모서리 대각선", "boxFloor": "바닥 대비", "boxFoot": "벽 밑 줄과 바닥",
}
BOX_ROOM_LABEL = "견본 방 · 十자 방과 네 방향 문 방"


def is_box(settings):
    return settings.get("view") in ("top-down", "quarter") and settings.get("shape") == "box"


def box_size(settings):
    import box_wall
    size = settings["tileSize"]
    if settings["view"] == "quarter":
        count = settings.get("variants", box_wall.RULES["variants"]["max"])
        return len(box_wall.ROLES) * size, len(box_wall.RULES["quarter"]["banks"]) * count * size * 2
    return len(box_wall.ROLES) * size, box_wall.RULES["variants"]["max"] * size


def box_check(row, level="block"):
    from stage import check
    return check(row["id"], BOX_LABELS[row["id"]], row["ok"], row["detail"], "맞음" if row["ok"] else "확인 필요", level=level)


def box_seam_marks(issues, size, shape):
    """The two edge lines of every broken join on the atlas: the last column of the first piece and the first column
    of the next for a pair side by side, the last row and the first row for a pair one above the other."""
    import box_wall
    marks = np.zeros(shape, bool)
    column = {role: i * size for i, role in enumerate(box_wall.ROLES)}
    for issue in issues:
        (ax, bx), (ay, by) = (column[role] for role in issue["pieces"]), (variant * size for variant in issue["variants"])
        if issue["direction"] == "x":
            marks[ay:ay + size, ax + size - 1] = True
            marks[by:by + size, bx] = True
        else:
            marks[ay + size - 1, ax:ax + size] = True
            marks[by, bx:bx + size] = True
    return marks


def box_seam_group(issues, size, shape, count):
    """Every edge line that goes back with the broken joins: theirs, and in turn every edge that touches one of those
    in a join (`box_wall.PAIRS`, each variant with the next). An edge put back to the 정리 판 only matches edges that
    are as that picture has them, so the whole group goes back together; an edge nobody painted stays as it is."""
    import box_wall
    ends = {"x": ("right", "left"), "y": ("bottom", "top")}
    joined = {}
    for direction, role, other in box_wall.PAIRS:
        for variant in range(count):
            first, second = (role, variant, ends[direction][0]), (other, (variant + 1) % count, ends[direction][1])
            joined.setdefault(first, set()).add(second)
            joined.setdefault(second, set()).add(first)
    waiting = [(role, variant, side) for issue in issues
               for role, variant, side in zip(issue["pieces"], issue["variants"], ends[issue["direction"]])]
    group = set()
    while waiting:
        edge = waiting.pop()
        if edge not in group:
            group.add(edge)
            waiting.extend(joined.get(edge, ()))
    marks = np.zeros(shape, bool)
    column = {role: i * size for i, role in enumerate(box_wall.ROLES)}
    for role, variant, side in group:
        x, y = column[role], variant * size
        if side in ("left", "right"):
            marks[y:y + size, x + (size - 1 if side == "right" else 0)] = True
        else:
            marks[y + (size - 1 if side == "bottom" else 0), x:x + size] = True
    return marks


def box_bands(size, count):
    """(rim, foot) on the atlas: the cells of the bright rim at each piece's top edge and of the dark foot where it
    meets the floor (`box_wall.bands` rows deep in `box_wall.face_map`)."""
    import box_wall
    rim_rows, foot_rows = box_wall.bands(size)
    rim, foot = (np.zeros((count * size, len(box_wall.ROLES) * size), bool) for _ in range(2))
    for index, role in enumerate(box_wall.ROLES):
        depth = box_wall.face_map(role, size)[1]
        for variant in range(count):
            where = (slice(variant * size, (variant + 1) * size), slice(index * size, (index + 1) * size))
            rim[where] = depth < rim_rows
            foot[where] = depth >= size - foot_rows
    return rim, foot


def box_guides(size, count, quarter=False, image=None):
    """Guide lines for 손질: where the rim ends and where the foot begins in every piece, as [x1, y1, x2, y2] between
    cell corners of the atlas."""
    from kinds_tileset import mask_spans
    lines = {}
    if quarter:
        import quarter_box_synthesis as q
        labels, _ = q.masks(size, count, image)
        bands = ((labels == q.RIM) | (labels == q.LIP), labels == q.FOOT)
    else:
        bands = box_bands(size, count)
    for name, band in zip(("rim", "foot"), bands):
        across = np.zeros(band.shape, bool)
        across[1:] = band[1:] != band[:-1]
        down = np.zeros(band.shape, bool)
        down[:, 1:] = band[:, 1:] != band[:, :-1]
        # A piece's own edge is no guide: the next piece's band begins there.
        across[::(size * 2 if quarter else size)] = False
        down[:, ::size] = False
        lines[name] = ([[x1, y, x2, y] for y, x1, x2 in mask_spans(across)]
                       + [[x, y1, x, y2] for x, y1, y2 in mask_spans(down.T)])
    if quarter:
        h, w = labels.shape
        lines["pieces"] = ([[x, 0, x, h] for x in range(size, w, size)]
                           + [[0, y, w, y] for y in range(2 * size, h, 2 * size)])
    return lines


def box_texture_check(marks, count):
    return tile_location_check("boxTexture", "벽면의 줄눈과 돌 명암",
                               "줄눈과 돌의 밝기 두 단계를 포함해 벽면에 세 색 이상을 남겨 주세요.",
                               marks, level="notice", amount=f"{count}면" if count else "맞음")


def box_piece_checks(picture, size, floor=None, *, level="block", skips=None, palette=None, readable=False):
    """The light, diagonal and join checks on the atlas as it is, plus floor checks when there is a floor."""
    import box_wall
    pieces = box_wall.from_atlas(picture, size)
    def wanted(check_id, severity=level):
        return skips is None or skips.wants(check_id, BOX_LABELS[check_id], severity)

    checks = []
    for row in box_wall.light_checks(pieces, floor, palette=palette):
        severity = "notice" if readable and row["id"] == "boxLight" else level
        if wanted(row["id"], severity):
            checks.append(box_check(row, severity))
    for index, row in enumerate(checks):
        if row["id"] == "boxRim" and not row["ok"]:
            # The rim and the foot the check measured: where to look in 손질.
            rim, foot = box_bands(size, len(pieces))
            checks[index] = tile_location_check("boxRim", row["label"], row["text"], rim | foot, level=level, amount=row["amount"])
    if skips is None or skips.wants("boxTexture", "벽면의 줄눈과 돌 명암", "notice"):
        lip, foot = box_wall.line_rows(size)
        slope = slice(lip.stop, foot.start)
        marks = np.zeros(picture.shape[:2], bool)
        count = 0
        for index, variant in enumerate(pieces):
            for face in box_wall.FACES:
                area = variant[face][slope]
                opaque = area[..., 3] == 255
                if box_wall.shade_count(area[opaque, :3]) < 3:
                    col = box_wall.ROLES.index(face) * size
                    marks[index * size:(index + 1) * size, col:col + size][slope] = opaque
                    count += 1
        checks.append(box_texture_check(marks, count))
    if wanted("boxDiagonal"):
        lip, foot = box_wall.line_rows(size)
        slope = slice(lip.stop, foot.start)
        marks = np.zeros(picture.shape[:2], bool)
        mixed = []
        for column, role in enumerate(box_wall.ROLES):
            face, depth, _, mate = box_wall.face_map(role, size)
            diagonal = box_wall.diagonal_cells(face, depth, mate, slope)
            if not diagonal.any():
                continue
            for variant, tiles in enumerate(pieces):
                colors = tiles[role][diagonal, :3]
                if np.any(colors != colors[0]):
                    marks[variant * size:(variant + 1) * size, column * size:(column + 1) * size] = diagonal
                    mixed.append(f"{role} {variant + 1}")
        detail = f"대각선에 색이 섞인 조각: {box_wall.named(mixed)}" if mixed else "모서리 대각선마다 한 색을 썼습니다."
        checks.append(tile_location_check("boxDiagonal", BOX_LABELS["boxDiagonal"], detail, marks, level=level, amount=f"{len(mixed)}곳"))
    if not wanted("boxSeams"):
        return checks
    issues, _ = box_wall.seam_issues(pieces)
    row = box_wall.seam_check(pieces)
    if not issues:
        return [*checks, box_check(row, level)]
    from kinds_tileset import mask_spans
    marks = box_seam_marks(issues, size, picture.shape[:2])
    seams = tile_location_check("boxSeams", BOX_LABELS["boxSeams"], row["detail"], marks, level=level, amount=f"{len(issues)}곳")
    seams["restoreAreas"] = [{"x": x1, "y": y, "width": x2 - x1, "height": 1}
                             for y, x1, x2 in mask_spans(box_seam_group(issues, size, picture.shape[:2], len(pieces)))]
    return [*checks, seams]


def quarter_checks(image, size, count, *, level="block", skips=None, material=None, material_scale=None, reference=None, readable=False):
    import box_wall
    import quarter_box_synthesis as q
    from stage import check
    bands, joins = q.masks(size, count, image)
    rows = []
    lights = q.face_lights(image, bands, size, count)
    dark = (image[bands == q.FOOT, :3] @ box_wall.LUMA).max()
    bright = (image[bands == q.LIP, :3] @ box_wall.LUMA).min()
    light_level = "notice" if readable else level
    if skips is None or skips.wants("boxLight", BOX_LABELS["boxLight"], light_level):
        ok = q.ordered(lights, dark, bright)
        rows.append(check("boxLight", BOX_LABELS["boxLight"], ok,
                          "벽 밑 줄, 어두운 면, 밝은 면, 윗단 끝 순으로 밝아져야 합니다.",
                          "맞음" if ok else "밝기 확인", level=light_level))
    if skips is None or skips.wants("boxSeams", BOX_LABELS["boxSeams"], level):
        side_joins = ((joins > 0) & ((bands == q.EAST) | (bands == q.WEST))
                      if material_scale is not None else None)
        marks = q.seam_marks(image, joins, side_joins, reference)
        heights = q.height_marks(image, bands, size, count)
        row = tile_location_check("boxSeams", BOX_LABELS["boxSeams"],
                                  "모서리와 벽이 맞닿는 높이와 끝 열의 색을 확인해 주세요.", marks | heights, level=level)
        row["restoreAreas"] = [] if heights.any() else row["areas"]
        if material is not None and material_scale is not None:
            repeat = next(row for row in q.material_checks(material, size, material_scale) if row["id"] == "materialRepeat")
            if not repeat["ok"]:
                row["ok"] = False
                row["amount"] = "재질 이음 확인"
                row["text"] = f'{repeat["detail"]} · 디자인 단계에서 재질을 확인해 주세요.'
        rows.append(row)
    if skips is None or skips.wants("boxTexture", "벽면의 줄눈과 돌 명암", "notice"):
        marks = np.zeros(image.shape[:2], bool)
        thin = 0
        for at, face, _ in q.face_regions(size, count):
            area = (bands[at] == face) & (image[at, :, 3] == 255)
            if box_wall.shade_count(image[at][area, :3]) < 3:
                marks[at] |= area
                thin += 1
        rows.append(box_texture_check(marks, thin))
    return rows


def box_alpha(image, settings, fits):
    if settings["view"] != "quarter" or not fits:
        return image[..., 3] != 255
    import quarter_box_synthesis as q
    bands, _ = q.masks(settings["tileSize"], settings.get("variants", q.box.RULES["variants"]["max"]), image)
    return image[..., 3] != (bands > 0) * 255


def box_to_palette(image, colors, size=None, floor=None, material=None, quarter_count=None, material_scale=None, *, readable=False):
    """`pixel.to_palette` on the atlas's own colours once each: the same answer for every cell with less memory."""
    rgb, inverse = np.unique(image[..., :3].reshape(-1, 3), axis=0, return_inverse=True)
    samples = np.full((len(rgb), 1, 4), 255, np.uint8)
    samples[:, 0, :3] = rgb
    mapped = image.copy()
    mapped[..., :3] = to_palette(samples, colors)[:, 0, :3][inverse.reshape(-1)].reshape(image.shape[0], image.shape[1], 3)
    if quarter_count is not None:
        import quarter_box_synthesis as q
        mapped[image[..., 3] == 0] = 0
        if size is None:
            return mapped
        return q.palette_pieces(image, mapped, size, quarter_count, colors, floor, material, material_scale, readable=readable)
    if size is not None:
        import box_wall
        return box_wall.palette_pieces(image, mapped, size, colors, floor, material, material_scale=material_scale, readable=readable)
    return mapped


def box_room_sheet(plans, render, size, actor, extent=0):
    """Draw top-down room plans with the actor on the middle cell and a one-cell margin."""
    rooms = [Image.fromarray(render(rows)) for rows in plans]
    if actor is None:
        actor = sample_actor(size)
    width = max(extent, sum(room.width for room in rooms)) + (len(rooms) + 1) * size
    height = max(extent, max(room.height for room in rooms)) + 2 * size
    sheet = Image.new("RGBA", (width, height), "#242836")
    left = (width - sum(room.width for room in rooms) - (len(rooms) - 1) * size) // 2
    for room, rows in zip(rooms, plans):
        top = (sheet.height - room.height) // 2
        sheet.paste(room, (left, top))
        x, y = len(rows[0]) // 2, len(rows) // 2
        sheet.alpha_composite(actor, (left + x * size + (size - actor.width) // 2, max(0, top + (y + 1) * size - actor.height)))
        left += room.width + size
    return sheet


def box_rooms(picture, size, floor, actor, review):
    import box_wall
    pieces = box_wall.from_atlas(picture, size)
    sheet = box_room_sheet(box_wall.SAMPLE_ROOMS, lambda rows: box_wall.render_room(pieces, rows, floor),
                           size, actor)
    review("room.png", BOX_ROOM_LABEL, sheet)


def run_box(folder, settings, colors, args, review, skips):
    """05 of a box wall: the 04 picture as walls.png, sample rooms and the last checks."""
    import box_wall
    from stage import check
    size = settings["tileSize"]
    source = load_rgba(folder / "picture.png")
    floor_file = folder / "floor.png"
    floor = load_rgba(floor_file) if floor_file.exists() else None
    width, height = box_size(settings)
    fits = source.shape == (height, width, 4)
    quarter = settings["view"] == "quarter"
    count = settings.get("variants", box_wall.RULES["variants"]["max"])

    def samples():
        actor = room_actor(folder)
        if not quarter:
            box_rooms(source, size, floor, actor, review)
            return []
        import quarter_box_synthesis as q
        sheet, unfit = q.rooms(source, size, count, floor, actor or sample_actor(size))
        review("room.png", "견본 방 · 사각·ㄱ자·십자 방", sheet)
        return unfit

    if args.get("guidesOnly"):
        return [], {"guides": box_guides(size, count, quarter, source)}
    if args.get("roomOnly"):
        if fits:
            samples()
        return [], {}
    readable = settings.get("directArt", False)
    scale = args.get("boxMaterialScale") if quarter else None
    quarter_input = {
        "material_scale": scale,
        "readable": readable,
        "material": load_rgba(folder / "box-material.png") if scale is not None else None,
        "reference": load_rgba(folder / "box-reference.png") if scale is not None and (folder / "box-reference.png").exists() else None,
    }
    holes = box_alpha(source, settings, fits)
    off = (source[..., 3] == 255) & ~np.isin(colour_keys(source), [int(color[1:], 16) for color in colors])
    checks = [
        check("fits", "크기", fits, f"조각 {len(box_wall.ROLES)}개 × 변형 {count}장 · {width}×{height}px",
              f"{source.shape[1]}×{source.shape[0]}", level="block"),
        tile_location_check("alpha", "빈 칸", f"투명도가 맞지 않는 칸 {int(holes.sum())}개", holes, level="block"),
        tile_location_check("palette", "팔레트", f"팔레트 밖 색 {int(off.sum())}개", off, level="block"),
    ]
    if not all(row["ok"] for row in checks):
        for row in checks:
            if not row["ok"]:
                row["text"] += " 04 손질에서 고쳐 주세요."
        if quarter and fits and holes.any():
            checks.extend(quarter_checks(source, size, count, skips=skips, **quarter_input))
        return checks, {}
    if quarter:
        checks.extend(quarter_checks(source, size, count, skips=skips, **quarter_input))
    else:
        checks.extend(box_piece_checks(source, size, floor, skips=skips, palette=colors, readable=readable))
    if not quarter and floor is None:
        checks.extend(check(check_id, BOX_LABELS[check_id], True, "바닥을 고르지 않아 보지 않음", "보지 않음")
                      for check_id in ("boxFloor", "boxFoot"))
    unfit = samples()
    if unfit:
        checks.append(check("boxUnfit", "견본 방", False, f"그릴 수 없는 벽 칸 {len(unfit)}칸 · 소품으로", f"{len(unfit)}칸"))
    out = folder / "out"
    Image.fromarray(source).save(out / "walls.png")
    return checks, {"wall": {"high": "walls.png"}}


def room_actor(folder):
    actor_file = folder / "actor.png"
    actor = None
    if actor_file.is_file():
        with Image.open(actor_file) as picture:
            actor = picture.convert("RGBA")
        bbox = actor.getbbox()
        actor = actor.crop(bbox) if bbox else None
    return actor


def run(folder, spec, args, review, *, skips=None):
    """wall: picture checks, the atlas strips, the seam list and the sample room (game-workbench wall.py)."""
    settings, colors = spec["wall"], spec["criteria"]["palette"]["colors"]
    if is_box(settings):
        return run_box(folder, settings, colors, args, review, skips)
    size = settings["tileSize"]
    source = load_rgba(folder / "picture.png")
    is_top = settings.get("view") == "top-down"
    if args.get("roomOnly"):
        marks = alpha_marks(source, settings)
        if marks is None:
            return [], {}
        source[marks & (source[..., 3] != 255)] = (255, 76, 148, 255)
        if is_top:
            review("room.png", "견본 방 · 사각 방과 꺾인 방", render_top_rooms(extract(source, settings), settings, room_actor(folder)))
            return [], {}
        high, lows = room_pieces(source, settings)
        review("room.png", "인물을 세운 견본 방", render_room(high, lows, room_layout(settings["layout"]), size, room_actor(folder)))
        return [], {}
    off = (source[..., 3] > 0) & ~np.isin(colour_keys(source), [int(color[1:], 16) for color in colors])
    bad = int(off.sum())
    rows = [*picture_checks(source, settings, skips), {"id": "palette", "ok": bad == 0, "detail": f"팔레트 밖 색 {bad}개"}]
    marks = alpha_marks(source, settings)
    checks = []
    for row in rows:
        if row["id"] == "alpha" and marks is not None:
            checks.append(tile_location_check("alpha", "조각 윤곽", row["detail"], marks, level="block"))
        elif row["id"] == "palette" and bad:
            checks.append(tile_location_check("palette", "팔레트", row["detail"], off, level="block"))
        else:
            checks.append(as_check(row))
    if not all(row["ok"] for row in checks):
        for row in checks:
            if not row["ok"]:
                row["text"] += " 손질에서 고쳐 주세요."
        return checks, {}
    if is_top:
        pieces = extract(source, settings)
        review("room.png", "견본 방 · 사각 방과 꺾인 방", render_top_rooms(pieces, settings, room_actor(folder)))
        Image.fromarray(np.concatenate(pieces, axis=1)).save(folder / "out" / "walls.png")
        issues, pairs = [], 0
        if wants_check(skips, "seams"):
            issues, pairs = top_seam_issues(pieces, settings)
            bad_pairs = len({(issue["room"], tuple(map(tuple, issue["cells"]))) for issue in issues})
            checks.append(as_check({"id": "seams", "ok": not issues,
                                    "detail": f"견본 방 이음 {pairs}곳 중 {bad_pairs}곳의 윗면 또는 앞면 색이 어긋납니다."},
                                   f"{bad_pairs}곳"))
        return checks, {"wall": {"high": "walls.png", "seams": {"pairs": pairs, "issues": issues}}}
    high, lows = room_pieces(source, settings)
    walls = room_layout(settings["layout"])
    issues, pairs = [], 0
    if wants_check(skips, "seams"):
        issues, pairs = seam_issues(high, lows, walls, size)
        bad_pairs = len({tuple(map(tuple, issue["cells"])) for issue in issues if "cells" in issue})
        rectangles = sum(issue["type"] == "dark-cap-rectangle" for issue in issues)
        checks.append(as_check({"id": "seams", "ok": not issues,
                                "detail": f"이음 {pairs}곳 중 {bad_pairs}곳에 색 또는 줄눈 차이 · 모서리 윗면 어두운 네모 {rectangles}곳"},
                               f"{bad_pairs}곳 · 네모 {rectangles}곳"))
    review("room.png", "인물을 세운 견본 방", render_room(high, lows, walls, size, room_actor(folder)))
    out = folder / "out"
    Image.fromarray(np.concatenate(high, axis=1)).save(out / "walls.png")
    Image.fromarray(np.concatenate(lows, axis=1)).save(out / "walls-low.png")
    return checks, {"wall": {"high": "walls.png", "low": "walls-low.png", "seams": {"pairs": pairs, "issues": issues}}}
