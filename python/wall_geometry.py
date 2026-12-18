"""Wall sheet geometry shared with the app’s reference sheet."""
import json
from pathlib import Path

import numpy as np
from PIL import Image

RULE_FOLDER = Path(__file__).resolve().parents[1] / "resources/rules"
RULES = json.loads((RULE_FOLDER / "wallRules.json").read_text(encoding="utf-8"))
TOP_RULES = json.loads((RULE_FOLDER / "topWallRules.json").read_text(encoding="utf-8"))
TOP_ORIGINALS = [role for role in TOP_RULES["pieces"][:TOP_RULES["required"]] if role not in TOP_RULES["mirrors"]]


def piece_height(settings):
    size = settings["tileSize"]
    if settings.get("view") == "top-down":
        return size * settings["frontHeight"]
    return size * settings["height"] + size // 2


def slots(settings):
    size = settings["tileSize"]
    height = piece_height(settings)
    if settings.get("view") == "top-down":
        cols = (len(TOP_ORIGINALS) + 1) // 2
        boxes = [(size + i % cols * 2 * size, size + i // cols * (height + size))
                 for i in range(len(TOP_ORIGINALS))]
        return ((2 * cols + 1) * size, 2 * height + 3 * size), boxes
    count = settings["layout"]
    cols = count // 2
    width = (cols * 5 + 1) * size // 2
    top = size * 7 // 8
    stride = height + (3 * size - 2 * top)
    boxes = [(size + i % cols * (5 * size // 2), top + i // cols * stride) for i in range(count)]
    return (width, 2 * height + 3 * size), boxes


def faces(size, height):
    """Diamond rows have two pixels per step and remain symmetric at both tips."""
    yy, xx = np.indices((height + size // 2, size))
    rows = size // 2
    inset = 2 * np.maximum((rows - 1) // 2 - np.minimum(yy, rows - 1 - yy), 0)
    top = (yy < size // 2) & (xx >= inset) & (xx < size - inset)
    solid = np.zeros_like(top)
    for x in range(size):
        rows = np.flatnonzero(top[:, x])
        solid[:, x] = (yy[:, x] >= rows[0]) & (yy[:, x] <= rows[-1] + height)
    return top, solid



def top_piece_regions(settings, role):
    size, height = settings["tileSize"], piece_height(settings)
    raised = role in TOP_RULES["raised"]
    start = 0 if raised else height - size
    yy, xx = np.indices((height, size))
    solid = yy >= start
    parts = role.split("-")
    if len(parts) == 3:
        corner, vertical, horizontal = parts
        cut = size // (2 if corner == "outer" else 4)
        from_floor_x = size - 1 - xx if horizontal == "left" else xx
        from_floor_y = height - 1 - yy if vertical == "top" else yy - start
        solid &= ~((from_floor_x < cut) & (from_floor_y < cut))
    cap = solid & (yy < settings.get("capHeight", size * 3 // 8)) if raised else solid
    return cap, solid & ~cap, np.zeros_like(solid)


def piece_regions(settings, i):
    size = settings["tileSize"]
    if settings.get("view") == "top-down":
        return top_piece_regions(settings, TOP_ORIGINALS[i])
    cap, solid = faces(size, settings["height"] * size)
    left = np.indices(solid.shape)[1] < size // 2
    return cap, solid & ~cap & left, solid & ~cap & ~left


def expected_solid(settings):
    (width, height), boxes = slots(settings)
    size, rows = settings["tileSize"], piece_height(settings)
    expected = np.zeros((height, width), bool)
    for i, (x, y) in enumerate(boxes):
        expected[y:y + rows, x:x + size] = np.logical_or.reduce(piece_regions(settings, i))
    return expected


def block(size, height):
    top, solid = faces(size, height)
    result = np.zeros((*solid.shape, 4), dtype=np.uint8)
    result[solid & (np.indices(solid.shape)[1] < size // 2)] = (128, 128, 128, 255)
    result[solid & (np.indices(solid.shape)[1] >= size // 2)] = (96, 96, 96, 255)
    result[top] = (160, 160, 160, 255)
    return Image.fromarray(result)


def low_piece(piece, size, low):
    """Keep the cap and the foot, removing an even band from the wall face."""
    foot = low // 2
    if foot < size // 4:
        raise ValueError("낮은 벽의 밑단은 칸 너비의 1/4 이상이어야 합니다.")
    cap_rows = size // 2 + low - foot
    return np.concatenate((piece[:cap_rows], piece[-foot:]))
