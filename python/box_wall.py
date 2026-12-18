"""Compose a top-down 「상자 안」 wall set from one repeating material (W95, docs/contracts/w95-box-wall.md).

aixel decides the shape and the light; the material only brings its pattern and its own colours. Pure functions: no
files, no stage state. The piece rule and the shade rule are read from boxWallRules.json, which game-workbench keeps a
byte-identical copy of; the light and the check limits are aixel's own, in boxWallSynthesis.json.
"""
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image

from colour.colormath import oklab

RULE_FOLDER = Path(__file__).resolve().parents[1] / "resources/rules"
RULES = json.loads((RULE_FOLDER / "boxWallRules.json").read_text(encoding="utf-8"))
SYNTHESIS = json.loads((RULE_FOLDER / "boxWallSynthesis.json").read_text(encoding="utf-8"))
ROLES = tuple(RULES["roles"])
SHADE_ROLES = tuple(RULES["shade"]["roles"])
FACES = ("top", "bottom", "left", "right")
STRAIGHT = FACES
LUMA = np.array([.299, .587, .114])
# N, NE, E, SE, S, SW, W, NW: the floor mask game-workbench's boxWalls.ts uses.
NEIGHBOURS = ((0, -1, 1), (1, -1, 2), (1, 0, 4), (1, 1, 8), (0, 1, 16), (-1, 1, 32), (-1, 0, 64), (-1, -1, 128))
SIDES, NS, EW = 85, 17, 68
IMPLIED = ((8 | 32, 16), (2 | 128, 1), (2 | 8, 4), (32 | 128, 64))

# A room with all twelve pieces, and a rectangle with a door in each wall. `#` wall, `.` floor, `D` exit.
CROSS_ROOM = ("  ####  ", "  #..#  ", "###..###", "#......#", "###..###", "  #..#  ", "  ####  ")
DOOR_ROOM = ("###D###", "#.....#", "D.....D", "#.....#", "###D###")
SAMPLE_ROOMS = (CROSS_ROOM, DOOR_ROOM)
# Long enough that every variant meets the next one, the last meeting the first again.
LONG_ROOM = ("##########", "#........#", "##########")


def whole(value):
    """Round half up, so a width is the same number in every language that reads the rule."""
    return int(value + .5)


def _from_sides(mask):
    exact = RULES["side"].get(str(mask)) or RULES["sides"].get(str(mask))
    if exact:
        return exact
    left = mask & ~(NS if (mask & NS) == NS else 0) & ~(EW if (mask & EW) == EW else 0)
    return RULES["side"].get(str(left)) or RULES["opposite"].get(str(mask))


def box_role(mask):
    """(role, fit) of a wall cell from the floor around it; role None hides it. The same answers as boxWallChoice."""
    sides = mask & SIDES
    if sides:
        return _from_sides(sides), str(sides) in RULES["side"] or str(sides) in RULES["sides"]
    diagonals = mask & ~SIDES & 255
    if not diagonals:
        return None, True
    corner = RULES["diagonal"].get(str(diagonals))
    if corner:
        return corner, True
    implied = sum(bit for both, bit in IMPLIED if (diagonals & both) == both)
    if implied:
        return _from_sides(implied), str(implied) in RULES["side"]
    return RULES["diagonal"][str(next(bit for bit in RULES["diagonalOrder"] if diagonals & bit))], False


def room_cells(rows):
    """{cell: (role, fit)} of the drawn walls of a closed sample room, and its floor cells."""
    floor = {(x, y) for y, row in enumerate(rows) for x, char in enumerate(row) if char == "."}
    cells = {}
    for y, row in enumerate(rows):
        for x, char in enumerate(row):
            if char != "#":
                continue
            role, fit = box_role(sum(bit for dx, dy, bit in NEIGHBOURS if (x + dx, y + dy) in floor))
            if role:
                cells[x, y] = role, fit
    return cells, floor


def room_shades(cells, floor):
    """{floor cell: shade role}: only walls north, west and north-west cast (the light comes from the upper left)."""
    shades = {}
    for x, y in floor:
        mask = sum(bit for dx, dy, bit in NEIGHBOURS if bit in RULES["shade"]["from"] and (x + dx, y + dy) in cells)
        key = (mask & 65) or (mask & 128)
        if key:
            shades[x, y] = RULES["shade"]["cast"][str(key)]
    return shades


def variant_at(x, y, count):
    """wall.json variants.pick "cell-sum": side-by-side cells draw consecutive variants."""
    return (x + y) % count


def bands(size, settings=None):
    """Rows of the bright rim at the wall's top edge and of the dark foot where it meets the floor."""
    rim = (settings or {}).get("rimWidth") or max(1, whole(size * SYNTHESIS["rim"]["width"]))
    return rim, max(1, whole(size * SYNTHESIS["foot"]["width"]))


def join_width(size):
    return max(1, whole(size * SYNTHESIS["join"]))


def face_map(role, size):
    """Per pixel of a piece: which wall face it shows (index into FACES), how deep it is (0 rim, size − 1 floor), and
    how far along the wall. A corner joins the faces of its two walls on a diagonal: an outer corner has both rims on
    its outside edges, an inner corner both feet on its floor edges."""
    y, x = np.indices((size, size))
    depth = {"top": y, "bottom": size - 1 - y, "left": x, "right": size - 1 - x}
    along = {"top": x, "bottom": x, "left": y, "right": y}
    parts = role.split("-")
    if len(parts) == 1:
        return np.full((size, size), FACES.index(role)), depth[role], along[role]
    kind, a, b = parts
    first = depth[a] <= depth[b] if kind == "outer" else depth[a] >= depth[b]
    return (np.where(first, FACES.index(a), FACES.index(b)), np.where(first, depth[a], depth[b]),
            np.where(first, along[a], along[b]))


def material_strip(source, size, variants, band=.5):
    """The material as one strip `size` deep and `variants × size` long, in its own colours.

    A source narrower than the strip (a finished material tile) repeats at its own pixels. A wider one (a drawn
    swatch) is scaled so its full width is the strip, and a band of matching height is cut at `band` (0 top, 1
    bottom): the pattern keeps its proportions and its left and right ends still meet.
    """
    rgb = np.asarray(source)[..., :3]
    length = size * variants
    if rgb.shape[1] < length:
        rgb = np.tile(rgb, (1, -(-length // rgb.shape[1]), 1))[:, :length]
    rows = max(1, whole(size * rgb.shape[1] / length))
    if rgb.shape[0] < rows:
        rgb = np.tile(rgb, (-(-rows // rgb.shape[0]), 1, 1))
    top = whole((rgb.shape[0] - rows) * band)
    cut = np.ascontiguousarray(rgb[top:top + rows])
    if cut.shape[:2] == (size, length):
        return cut.astype(float)
    return np.asarray(Image.fromarray(cut).resize((length, size), Image.Resampling.BOX), float)


def strip_checks(strip, size):
    """Checks on the material as soon as it arrives: its two ends meet, and the pattern survives the reduction.

    The ends meet when the jump from the last column back to the first is no worse than a jump between two columns
    inside the material (a mortar line is such a jump). The pieces join without a seam either way (`face_samples`);
    ends that do not meet only repeat as an odd spot once every `variants` cells.
    """
    limits = SYNTHESIS["checks"]
    rows = np.abs(strip - np.roll(strip, 1, axis=1)).sum(axis=2) > limits["seam"]["difference"]
    wrap, inside = int(rows[:, 0].sum()), int(rows[:, 1:].sum(axis=0).max())
    spread = float((strip @ LUMA).std())
    return [
        {"id": "materialRepeat", "ok": wrap < seam_limits(size)[0] or wrap <= inside,
         "detail": f"재질 왼쪽과 오른쪽 끝 {size}줄 중 {wrap}줄의 색이 다릅니다 (재질 안쪽 최대 {inside}줄)."},
        {"id": "materialTexture", "ok": spread >= limits["texture"], "detail": f"줄인 재질의 밝기 차이 {spread:.1f} (기준 {limits['texture']} 이상)"},
    ]


def face_samples(strip, size, settings=None):
    """One (depth, along) picture of the material per variant, for a wall face before the light.

    The pattern narrows toward the floor (`taper` at the rim, 1 at the foot) around the middle of each piece. That
    breaks the pattern at the piece's two ends, so the outermost columns of every variant are drawn toward one shared
    line of colours: any piece then meets any other without a seam, whatever the material and the order of variants.
    """
    taper = (settings or {}).get("taper", SYNTHESIS["taper"])
    depth, along = np.indices((size, size))
    middle = (size - 1) / 2
    column = np.rint((along - middle) * (taper + (1 - taper) * depth / max(1, size - 1)) + middle).astype(int)
    samples = [strip[depth, (start + column) % strip.shape[1]] for start in range(0, strip.shape[1], size)]
    edge = np.median(np.stack([sample[:, [0, -1]] for sample in samples]), axis=(0, 2))
    width = join_width(size)
    for sample in samples:
        for step in range(width):
            weight = 1 - step / width
            for column_index in (step, size - 1 - step):
                sample[:, column_index] = weight * edge + (1 - weight) * sample[:, column_index]
    return samples


def face_gain(size, face, settings=None):
    """Brightness of a face per depth row, as a share of the material's own colour.

    The rim is the wall's flat top, lit the same on every wall. Below it each face has its own share (light from the
    upper left: the top wall's face is darkest, then left, right, and the bottom wall's brightest), sloping a little
    darker toward the floor, and ends in the dark foot line. Nothing is brighter than the material, so no colour clips
    and its hue stays.
    """
    spec = SYNTHESIS
    rim, foot = bands(size, settings)
    depth = np.arange(size)
    inner = np.clip((depth - rim) / max(1, size - foot - rim - 1), 0, 1)
    gain = spec["faces"][face] * (1 + (spec["slope"] - 1) * inner)
    gain[depth >= size - foot] *= spec["foot"]["gain"]
    gain[:rim] = spec["rim"]["gain"]
    return 1 - (settings or {}).get("light", 1) * (1 - gain)


def compose(material, size, variants=None, settings=None):
    """The wall pieces: a list with one {role: RGBA piece} per variant, every pixel opaque."""
    variants = variants or RULES["variants"]["max"]
    strip = material_strip(material, size, variants, (settings or {}).get("band", .5))
    gains = np.stack([face_gain(size, face, settings) for face in FACES])
    opaque = np.full((size, size, 1), 255.)
    pieces = []
    for sample in face_samples(strip, size, settings):
        tiles = {}
        for role in ROLES:
            face, depth, along = face_map(role, size)
            rgb = np.rint(sample[depth, along] * gains[face, depth][..., None])
            tiles[role] = np.concatenate((np.clip(rgb, 0, 255), opaque), axis=2).astype(np.uint8)
        pieces.append(tiles)
    return pieces


def atlas(pieces):
    """walls.png: one column per role, one row per variant."""
    return np.concatenate([np.concatenate([tiles[role] for role in ROLES], axis=1) for tiles in pieces])


def from_atlas(picture, size):
    """The pieces of a walls.png again, after the palette step or a person's touch."""
    return [{role: picture[row:row + size, i * size:(i + 1) * size] for i, role in enumerate(ROLES)}
            for row in range(0, picture.shape[0], size)]


def shade_pieces(size):
    """shade.png pieces: black with a stepped alpha, darkest at the casting wall. `both` takes the darker of the two
    bands where they cross, `point` the lighter, so the shade keeps one outline around a wall corner."""
    spec = SYNTHESIS["shade"]
    reach = max(1, whole(size * spec["depth"]))
    steps = min(spec["steps"], reach)
    distance = np.arange(size)

    def ramp(strength):
        step = np.minimum(distance * steps // reach, steps - 1)
        return np.where(distance < reach, np.rint(255 * strength * (steps - step) / steps), 0)

    top = np.repeat(ramp(spec["top"])[:, None], size, axis=1)
    left = np.repeat(ramp(spec["left"])[None, :], size, axis=0)
    alphas = {"top": top, "left": left, "both": np.maximum(top, left), "point": np.minimum(top, left)}
    pieces = {}
    for role in SHADE_ROLES:
        piece = np.zeros((size, size, 4), np.uint8)
        piece[..., 3] = alphas[role]
        pieces[role] = piece
    return pieces


def shade_atlas(shades):
    return np.concatenate([shades[role] for role in SHADE_ROLES], axis=1)


def render_room(pieces, shades, rows, floor=None):
    """A sample room put together the way the game draws it: floor, shade, then walls. Exits stay empty."""
    size = pieces[0][ROLES[0]].shape[0]
    cells, floor_cells = room_cells(rows)
    room = Image.new("RGBA", (max(map(len, rows)) * size, len(rows) * size), "#242836")
    tile = Image.fromarray(floor_tile(floor, size))
    for x, y in floor_cells:
        room.paste(tile, (x * size, y * size))
    for (x, y), role in room_shades(cells, floor_cells).items():
        room.alpha_composite(Image.fromarray(shades[role]), (x * size, y * size))
    for (x, y), (role, _) in cells.items():
        room.paste(Image.fromarray(pieces[variant_at(x, y, len(pieces))][role]), (x * size, y * size))
    return np.asarray(room)


def floor_tile(floor, size):
    """One opaque floor cell: the given tile's top-left cell, or a plain grey when no floor was chosen."""
    if floor is None:
        return np.full((size, size, 4), (106, 98, 89, 255), np.uint8)
    rgb = np.asarray(floor)[:size, :size, :3]
    return np.concatenate((rgb, np.full((*rgb.shape[:2], 1), 255, np.uint8)), axis=2)


def longest_run(flags):
    edges = np.flatnonzero(np.diff(np.r_[False, flags, False]))
    return int((edges[1::2] - edges[::2]).max()) if len(edges) else 0


def seam_limits(size):
    """How many of the `size` touching pixel pairs may differ before a join counts as broken: a share of the edge
    (6 of 32, the drawing test's limit), or a shorter unbroken run (4 of 32)."""
    spec = SYNTHESIS["checks"]["seam"]
    return max(1, math.ceil(size * spec["share"])), max(2, int(size * spec["run"]))


def seam_issues(pieces, rooms=(*SAMPLE_ROOMS, LONG_ROOM)):
    """Joins between touching wall cells whose edge colours differ, over the sample rooms and one long wall."""
    size = pieces[0][ROLES[0]].shape[0]
    difference = SYNTHESIS["checks"]["seam"]["difference"]
    count, run = seam_limits(size)
    issues, pairs = [], 0
    for index, rows in enumerate(rooms):
        cells, _ = room_cells(rows)
        for (x, y), (role, _) in cells.items():
            a = pieces[variant_at(x, y, len(pieces))][role]
            for direction, other in (("x", (x + 1, y)), ("y", (x, y + 1))):
                if other not in cells:
                    continue
                b = pieces[variant_at(*other, len(pieces))][cells[other][0]]
                first, second = (a[:, -1], b[:, 0]) if direction == "x" else (a[-1], b[0])
                jumps = np.abs(first[:, :3].astype(int) - second[:, :3]).sum(axis=1) > difference
                pairs += 1
                if int(jumps.sum()) >= count or longest_run(jumps) >= run:
                    issues.append({"room": index, "direction": direction, "cells": [[x, y], list(other)],
                                   "pieces": [role, cells[other][0]], "pixels": int(jumps.sum())})
    return issues, pairs


def seam_check(pieces):
    """The `boxSeams` check row: no join between touching wall cells is broken."""
    issues, pairs = seam_issues(pieces)
    where = ", ".join(f"{a}–{b}" for a, b in sorted({tuple(issue["pieces"]) for issue in issues}))
    return {"id": "boxSeams", "ok": not issues, "detail": f"이음 {pairs}곳 중 끊긴 곳 {len(issues)}곳" + (f" · {where}" if where else "")}


def face_colours(pieces, settings=None):
    """{role: {face: mean RGB}} of each face's sloping part (no rim, foot or joined end columns), over the variants,
    and the same for the rim and the foot of the straight pieces."""
    size = pieces[0][ROLES[0]].shape[0]
    rim, foot = bands(size, settings)
    ends = join_width(size)
    faces, rims, feet = {}, {}, {}
    for role in ROLES:
        face, depth, along = face_map(role, size)
        inside = (along >= ends) & (along < size - ends)
        stack = np.stack([tiles[role][..., :3] for tiles in pieces]).astype(float)
        faces[role] = {}
        for index, name in enumerate(FACES):
            part = (face == index) & (depth >= rim) & (depth < size - foot) & inside
            if part.any():
                faces[role][name] = stack[:, part].mean(axis=(0, 1))
        if role in STRAIGHT:
            rims[role] = stack[:, (depth < rim) & inside].mean(axis=(0, 1))
            feet[role] = stack[:, (depth >= size - foot) & inside].mean(axis=(0, 1))
    return faces, rims, feet


def light_checks(pieces, floor=None, settings=None):
    """The checks on finished pieces (after the palette step and a person's touch): the faces keep the order of the
    light, a face looks the same in a corner as on its own wall, the rim and the foot read, and the wall stands apart
    from the floor. `floor` is the floor tile the room will have, or None to skip what needs it."""
    limits = SYNTHESIS["checks"]
    faces, rims, feet = face_colours(pieces, settings)
    light = {role: float(faces[role][role] @ LUMA) for role in STRAIGHT}
    order = ("bottom", "right", "left", "top")
    gaps = [light[a] - light[b] for a, b in zip(order, order[1:])]
    uneven = [f"{role} {name} {abs(float(colour @ LUMA) - light[name]):.0f}" for role in ROLES if role not in STRAIGHT
              for name, colour in faces[role].items() if abs(float(colour @ LUMA) - light[name]) > limits["sameFace"]]
    flat = [role for role in STRAIGHT if float(rims[role] @ LUMA) - light[role] < limits["rim"]
            or light[role] - float(feet[role] @ LUMA) < limits["foot"]]
    rows = [
        {"id": "boxLight", "ok": min(gaps) >= limits["order"],
         "detail": "면 밝기 " + " > ".join(f"{role} {light[role]:.0f}" for role in order) + f" (차이 {limits['order']} 이상)"},
        {"id": "boxFaces", "ok": not uneven, "detail": "모서리와 곧은 면의 밝기 차이 · " + (", ".join(uneven) or "없음")},
        {"id": "boxRim", "ok": not flat, "detail": "윗단이나 벽 밑 줄이 면과 구별되지 않는 면 · " + (", ".join(flat) or "없음")},
    ]
    if floor is None:
        return rows
    ground = np.asarray(floor)[..., :3].reshape(-1, 3).astype(float).mean(axis=0)
    near = [role for role in STRAIGHT if float(np.linalg.norm(oklab(faces[role][role]) - oklab(ground))) < limits["floor"]]
    light_feet = [role for role in STRAIGHT if float(feet[role] @ LUMA) >= float(ground @ LUMA)]
    return [*rows,
            {"id": "boxFloor", "ok": not near, "detail": "바닥과 색이 가까운 면 · " + (", ".join(near) or "없음")},
            {"id": "boxFoot", "ok": not light_feet, "detail": "벽 밑 줄이 바닥보다 어둡지 않은 면 · " + (", ".join(light_feet) or "없음")}]
