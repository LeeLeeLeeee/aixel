"""Shared mask table, ascending atlas order and sample-island geometry (no file mutations).

Ported from game-workbench tools/make/tileset_geometry.py (M6b). The rules table is resources/rules/tilesetRules.json,
read by TypeScript too. The spec, fix and weight validators stay in TypeScript."""
import json
import math
import re
from functools import lru_cache
from pathlib import Path

import numpy as np

RULES = json.loads((Path(__file__).resolve().parents[1] / "resources/rules/tilesetRules.json").read_text(encoding="utf-8"))
ISLAND = RULES["island"]


def valid_variant_weights(weights, count):
    return (isinstance(weights, list) and len(weights) == count + 1
            and all(type(weight) is int and weight >= 0 for weight in weights)
            and 0 < sum(weights) <= RULES["variants"]["maxWeightSum"])


def normalize_blob(mask):
    result = mask & 255
    for corner in RULES["diagonals"]:
        if any(not result & side for side in corner["sides"]):
            result &= ~corner["bit"]
    return result


def mask_at(layout, x, y, rows=ISLAND):
    def filled(xx, yy):
        return 0 <= yy < len(rows) and 0 <= xx < len(rows[yy]) and rows[yy][xx] == "1"
    if layout == 47 and not filled(x, y):
        return None
    bits = RULES["corners" if layout == 16 else "neighbors"]
    mask = sum(bit["bit"] for bit in bits if filled(x + bit["dx"], y + bit["dy"]))
    return normalize_blob(mask) if layout == 47 else mask


def island_size(s, grid=ISLAND):
    subtract = int(s["layout"] == 16)
    return len(grid[0]) - subtract, len(grid) - subtract


def tile_size(s):
    return s["tileSize"], math.ceil(s["tileSize"] / 2) if s["view"] == "quarter" else s["tileSize"]


def canvas(s, grid=ISLAND):
    cols, rows = island_size(s, grid)
    w, h = tile_size(s)
    return (math.ceil((cols + rows) * w / 2), math.ceil((cols + rows) * h / 2)) if s["view"] == "quarter" else (cols * w, rows * h)


def position(s, x, y, grid=ISLAND):
    _, rows = island_size(s, grid)
    w, h = tile_size(s)
    return (math.floor((x - y + rows - 1) * w / 2 + .5), math.floor((x + y) * h / 2 + .5)) if s["view"] == "quarter" else (x * w, y * h)


def sample_canvas(s):
    width, height = canvas(s)
    if not s.get("variantPatch"):
        return width, height
    w, h = tile_size(s)
    size = RULES["variants"]["patchSize"]
    return width + (size + 1) * w, max(height, size * h)


def patch_positions(s):
    if not s.get("variantPatch"):
        return
    width, _ = canvas(s)
    w, h = tile_size(s)
    size = RULES["variants"]["patchSize"]
    for y in range(size):
        for x in range(size):
            px, py = ((x - y + size - 1) * w / 2, (x + y) * h / 2) if s["view"] == "quarter" else (x * w, y * h)
            yield width + w + math.floor(px + .5), math.floor(py + .5)


def tile_mask(s):
    w, h = tile_size(s)
    if s["view"] != "quarter":
        return np.ones((h, w), dtype=bool)
    y, x = np.mgrid[:h, :w]
    return np.abs(2 * x + 1 - w) * h + np.abs(2 * y + 1 - h) * w <= w * h


def sample_mask(s):
    w, h = sample_canvas(s)
    tw, th = tile_size(s)
    cols, rows = island_size(s)
    result = np.zeros((h, w), dtype=bool)
    tile = tile_mask(s)
    for y in range(rows):
        for x in range(cols):
            px, py = position(s, x, y)
            result[py:py + th, px:px + tw] |= tile
    for px, py in patch_positions(s):
        result[py:py + th, px:px + tw] |= tile
    return result


def entries(s):
    cols, rows = island_size(s)
    sources = {}
    for y in range(rows):
        for x in range(cols):
            sources.setdefault(mask_at(s["layout"], x, y), [x, y])
    return [{"index": i, "bitmask": mask, "atlas": [i % 8, i // 8], "source": sources[mask]}
            for i, mask in enumerate(RULES["layouts"][str(s["layout"])])]


def fits_check(img, s):
    w, h = sample_canvas(s)
    return {"id": "fits", "ok": img.shape[:2] == (h, w), "detail": f"견본 {w}×{h}px"}


def has_empty_lower(s):
    return (s.get("lower") or {}).get("source") == "empty"


def permits_transparent_sky(s):
    lower = s.get("lower") or {"source": "asset"}
    return has_empty_lower(s) or (s["view"] == "side" and lower["source"] == "words" and not lower.get("opaque")
            and re.search(r"하늘|빈\s*곳|\b(?:sky|empty|transparent)\b", lower["description"], re.IGNORECASE) is not None)


def sky_sample_masks(s):
    """Clear-only pixels and pixels that a solid tile or variant must cover."""
    width, height = sample_canvas(s)
    w, h = tile_size(s)
    clear, covered, solid = (np.zeros((height, width), dtype=bool) for _ in range(3))
    face = tile_mask(s)
    lower = 0 if s["layout"] == 16 else None
    upper = RULES["layouts"][str(s["layout"])][-1]
    cols, rows = island_size(s)
    for y in range(rows):
        for x in range(cols):
            mask = mask_at(s["layout"], x, y)
            px, py = position(s, x, y)
            target = clear if mask == lower else covered
            target[py:py + h, px:px + w] |= face
            if mask == upper:
                solid[py:py + h, px:px + w] |= face
    for x, y in patch_positions(s):
        solid[y:y + h, x:x + w] |= face
    # W83 E2fix2: over 「빈 곳」 with a 경계 모양, a mixed piece's upper material outside the 허용 띠 must be opaque too.
    if has_empty_lower(s) and s.get("edge"):
        for y in range(rows):
            for x in range(cols):
                sure = sure_upper(mask_at(s["layout"], x, y), s)
                if sure is not None:
                    px, py = position(s, x, y)
                    solid[py:py + h, px:px + w] |= sure
    # Rounded diamond placements can share a pixel with the next tile.
    return clear & ~covered, solid


def sure_upper(mask, s):
    """The piece's upper material that must stay opaque (`kinds_tileset.tile_sure_upper`), or None."""
    from kinds_tileset import tile_sure_upper
    return tile_sure_upper(mask, s) if has_empty_lower(s) else None


def sample_has_transparent_sky(alpha, s):
    if not permits_transparent_sky(s):
        return False
    width, height = sample_canvas(s)
    source_h, source_w = alpha.shape
    if source_w < width or source_h < height:
        return False
    clear, _ = sky_sample_masks(s)
    # Match the logical cell containing each source pixel's center.
    xs = ((np.arange(source_w) * 2 + 1) * width) // (2 * source_w)
    ys = ((np.arange(source_h) * 2 + 1) * height) // (2 * source_h)
    return not alpha[clear[ys[:, None], xs]].any()


def sky_cell_alpha(alpha, mask, s):
    lower_only = 0 if s["layout"] == 16 else None
    if mask == lower_only:
        return (alpha == 0).all()
    if mask == RULES["layouts"][str(s["layout"])][-1]:
        return (alpha == tile_mask(s) * 255).all()
    sure = sure_upper(mask, s)
    if sure is not None and (alpha[sure] != 255).any():
        return False
    return ((alpha == 0) | (alpha == 255)).all()


def alpha_check(img, s):
    marks, detail = alpha_marks(img, s)
    return {"id": "alpha", "ok": marks is not None and not marks.any(), "detail": detail}


def alpha_marks(img, s):
    expected = sample_mask(s)
    detail = "면은 불투명, 마름모 밖은 투명" if s["view"] == "quarter" else "면은 불투명, 바깥은 투명"
    if img.shape[:2] != expected.shape:
        return None, detail
    alpha = img[..., 3]
    explicit = has_empty_lower(s)
    if explicit or sample_has_transparent_sky(alpha, s):
        clear, solid = sky_sample_masks(s)
        marks = ((alpha != 0) & ((alpha != 255) | ~expected | clear)) | (solid & (alpha != 255))
        return marks, "빈 곳은 투명, 위 재질은 불투명" if explicit else "아래 하늘은 투명, 위 재질은 불투명"
    return alpha != expected * 255, detail


@lru_cache(maxsize=8)
def neighbour_pairs(layout, direction):
    """All realizable adjacencies, by enumerating the union of the two tiles' input cells.

    Gated diagonals cannot be compared as raw bits: an absent diagonal bit can be either material.
    A lower-only cell in the 47 layout has index -1 and is stored separately from the 47 upper tiles.
    """
    dx, dy = {"right": (1, 0), "bottom": (0, 1), "cornerRight": (1, 1), "cornerLeft": (-1, 1)}[direction]
    bits = RULES["corners" if layout == 16 else "neighbors"]
    coordinates = {(bit["dx"] + ox, bit["dy"] + oy) for ox, oy in ((0, 0), (dx, dy)) for bit in bits}
    if layout == 47:
        coordinates.update(((0, 0), (dx, dy)))
    coordinates = sorted(coordinates)
    lookup = {mask: i for i, mask in enumerate(RULES["layouts"][str(layout)])}
    def tile_index(filled, ox, oy):
        if layout == 47 and (ox, oy) not in filled:
            return -1
        mask = sum(bit["bit"] for bit in bits if (bit["dx"] + ox, bit["dy"] + oy) in filled)
        return lookup[normalize_blob(mask) if layout == 47 else mask]
    pairs = set()
    for value in range(1 << len(coordinates)):
        filled = {point for i, point in enumerate(coordinates) if value & (1 << i)}
        pairs.add((tile_index(filled, 0, 0), tile_index(filled, dx, dy)))
    return sorted(pairs)
