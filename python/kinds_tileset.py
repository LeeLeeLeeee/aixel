"""05 of a tileset: the first cut and the checks (game-workbench tools/make/tileset.py and tileset_edit.py, M6b).

No Aseprite, status files, attempts, manual variant strips or saved weights: the core keeps the tiles as the
document's cuts and the weights in `finish.weights`. Same numbers as game-workbench for the same pictures.
"""
from collections import Counter, defaultdict
from hashlib import sha256
from functools import lru_cache
import json
import math
from shutil import copyfile

import numpy as np
from PIL import Image

from material_geometry import variant_difference, variant_minimum
from pixel import load_rgba, off_palette
from tile_fit import as_check, wants_check
from tile_edge import band_width, edge_allowed_band, edge_shape
from tileset_geometry import (ISLAND, RULES, alpha_check, canvas, entries, fits_check, island_size, mask_at, neighbour_pairs,
                              has_empty_lower, patch_positions, permits_transparent_sky, position, sample_has_transparent_sky, sky_cell_alpha,
                              tile_mask, tile_size, valid_variant_weights)

# How many variants per side the app cuts by itself; a person may add more, up to RULES["variants"]["limit"].
AUTO_VARIANTS = 4


def palette_check(colors, *images):
    bad = sum(off_palette(img, colors) for img in images)
    return {"id": "palette", "ok": bad == 0, "detail": f"팔레트 밖 색 {bad}개"}


def material_colours(tiles, lower, settings, folder, interior):
    """Colours of each side: the plain tiles of the confirmed island, plus a chosen material's colours it lacks."""
    def registered(part):
        path = folder / "materials" / f"{part}.png"
        size = settings["tileSize"]
        return set(pixel_colours(load_rgba(path)[:size, :size])) if path.is_file() else set()

    confirmed = folder / "island.png"
    if confirmed.exists():
        upper, bottom = island_colours(load_rgba(confirmed), settings, interior)
    else:
        upper, bottom = pixel_colours(tiles[-1][interior]), pixel_colours(lower[interior])
    return split_colours(upper, bottom, registered("upper"), registered("lower"))


def pixel_colours(pixels):
    return Counter(map(tuple, pixels[pixels[..., 3] == 255, :3].tolist()))


def pure_cells(settings):
    """Island cells of one material only: {"upper": [(x, y)…], "lower": [(x, y)…]}."""
    cols, rows = island_size(settings)
    layout = settings["layout"]
    full, empty = RULES["layouts"][str(layout)][-1], 0 if layout == 16 else None
    cells = {"upper": [], "lower": []}
    for y in range(rows):
        for x in range(cols):
            mask = mask_at(layout, x, y)
            if mask in (full, empty):
                cells["upper" if mask == full else "lower"].append((x, y))
    return cells


def island_colours(image, settings, interior):
    w, h = tile_size(settings)
    counts = {}
    for side, cells in pure_cells(settings).items():
        counts[side] = Counter()
        for x, y in cells:
            px, py = position(settings, x, y)
            counts[side].update(pixel_colours(image[py:py + h, px:px + w][interior]))
    return counts["upper"], counts["lower"]


def split_colours(upper, bottom, ref_upper, ref_bottom):
    seen = upper.keys() | bottom.keys()
    # Compare shares because the sample can contain very different numbers of pixels of each material.
    upper_colours = (upper.keys() - bottom.keys()) | (ref_upper - ref_bottom - seen)
    lower_colours = (bottom.keys() - upper.keys()) | (ref_bottom - ref_upper - seen)
    shared = upper.keys() & bottom.keys()
    upper_total, lower_total = sum(upper.values()), sum(bottom.values())
    return (upper_colours | {c for c in shared if upper[c] * lower_total > bottom[c] * upper_total},
            lower_colours | {c for c in shared if bottom[c] * upper_total > upper[c] * lower_total})


def extract(sample, settings):
    w, h = tile_size(settings)
    mask = tile_mask(settings)
    def crop(x, y):
        px, py = position(settings, x, y)
        tile = sample[py:py + h, px:px + w].copy()
        tile[~mask] = 0
        return tile
    tiles = [crop(*entry["source"]) for entry in entries(settings)]
    if has_empty_lower(settings):
        lower = np.zeros_like(tiles[0])
        if settings["layout"] == 16:
            tiles[0] = lower.copy()
        return tiles, lower
    cols, rows = island_size(settings)
    lower = next((crop(x, y) for y in range(rows) for x in range(cols) if mask_at(settings["layout"], x, y) is None), tiles[0].copy())
    return tiles, lower


def sheet(tiles):
    h, w = tiles[0].shape[:2]
    result = np.zeros((math.ceil(len(tiles) / 8) * h, 8 * w, 4), dtype=np.uint8)
    for i, tile in enumerate(tiles):
        result[i // 8 * h:(i // 8 + 1) * h, i % 8 * w:(i % 8 + 1) * w] = tile
    return result


def split(atlas, settings):
    w, h = tile_size(settings)
    return [atlas[i // 8 * h:(i // 8 + 1) * h, i % 8 * w:(i % 8 + 1) * w].copy() for i in range(settings["layout"])]


def seam_directions(settings):
    sides = ("right", "bottom")
    return (*sides, "cornerRight", "cornerLeft") if settings["view"] == "quarter" and not settings.get("legacyContacts") else sides


@lru_cache(maxsize=128)
def diamond_contacts(w, layout, direction, legacy):
    settings = {"view": "quarter", "tileSize": w, "layout": layout, "legacyContacts": legacy}
    return shared_pixels(settings, direction)


def shared_pixels(settings, direction):
    """Pixel pairs that touch across a seam, including stair steps and odd-size overlaps."""
    w, h = tile_size(settings)
    mask = tile_mask(settings)
    nx, ny = {"right": (1, 0), "bottom": (0, 1), "cornerRight": (1, 1), "cornerLeft": (-1, 1)}[direction]
    steps = ((0, 0), (1, 0), (-1, 0), (0, 1), (0, -1))
    if nx and ny:
        steps += ((1, 1), (-1, 1), (1, -1), (-1, -1))
    pairs = set()
    active = [(int(py), int(px)) for py, px in np.argwhere(mask)]
    for x, y in ((0, 0), (1, 0), (0, 1), (1, 1)):
        ax, ay = position(settings, x, y)
        bx, by = position(settings, x + nx, y + ny)
        phase, nearest_a, nearest_b = [], {}, {}
        for py, px in active:
            for dx, dy in steps:
                qx, qy = px + ax - bx + dx, py + ay - by + dy
                if 0 <= qx < w and 0 <= qy < h and mask[qy, qx]:
                    a, b = (py, px), (qy, qx)
                    distance = dx * dx + dy * dy
                    phase.append((a, b, distance))
                    nearest_a[a] = min(nearest_a.get(a, 3), distance)
                    nearest_b[b] = min(nearest_b.get(b, 3), distance)
        # An overlap already joins the two pixels at this rounding phase.
        legacy = settings.get("legacyContacts")
        pairs.update((*a, *b) for a, b, distance in phase
                     if legacy or distance == nearest_a[a] == nearest_b[b])
    return np.array(sorted(pairs), dtype=int).reshape(-1, 4).T


def check_neighbours(tiles, lower, settings, *, moving=None, expected_motion=None,
                     directions=("right", "bottom"), locations=False):
    """Compare neighbour edges, filtering static pixels or intended changes in material."""
    mismatches, count = [], 0
    for direction in directions:
        ay, ax, by, bx = edge_pairs(settings, direction)
        if not len(ay):
            continue
        boundary = {i: tile[ay, ax] for i, tile in enumerate(tiles)}
        other = {i: tile[by, bx] for i, tile in enumerate(tiles)}
        boundary[-1], other[-1] = lower[ay, ax], lower[by, bx]
        if moving is not None:
            stationary_a = {i: mask[ay, ax, 0] == 0 for i, mask in moving.items()}
            stationary_b = {i: mask[by, bx, 0] == 0 for i, mask in moving.items()}
        for a, b in neighbour_pairs(settings["layout"], direction):
            different = np.any(boundary[a] != other[b], axis=1)
            if expected_motion is not None:
                different &= ((boundary[a][:, 0] != expected_motion[a][ay, ax]) |
                              (other[b][:, 0] != expected_motion[b][by, bx]))
            if moving is not None:
                stationary = stationary_a[a] & stationary_b[b]
                if not stationary.any():
                    continue
                different &= stationary
            count += 1
            pixels = int(different.sum())
            if pixels:
                row = {"a": a, "b": b, "direction": direction, "pixels": pixels}
                if locations:
                    row["locations"] = {"a": np.c_[ax[different], ay[different]].tolist(),
                                        "b": np.c_[bx[different], by[different]].tolist()}
                mismatches.append(row)
    return mismatches, count


def edge_pairs(settings, direction):
    w, h = tile_size(settings)
    if settings["view"] == "quarter":
        return diamond_contacts(w, settings["layout"], direction, bool(settings.get("legacyContacts")))
    if direction == "right":
        return np.arange(h), np.full(h, w - 1), np.arange(h), np.zeros(h, int)
    return np.full(w, h - 1), np.arange(w), np.zeros(w, int), np.arange(w)


def tile_interior(settings):
    interior = tile_mask(settings)
    for direction in seam_directions(settings):
        ay, ax, by, bx = edge_pairs(settings, direction)
        interior[ay, ax] = False
        interior[by, bx] = False
    return interior


def extra_tiles(sample, tiles, lower, settings):
    if settings["layout"] == 47 and not settings.get("variantPatch"):
        return {}
    w, h = tile_size(settings)
    cols, rows = island_size(settings)
    layout = settings["layout"]
    positions = {side: [] for side in ("upper", "lower")}
    for y in range(rows):
        for x in range(cols):
            mask = mask_at(layout, x, y)
            if layout == 16 and mask == 15:
                positions["upper"].append(position(settings, x, y))
            elif mask == (0 if layout == 16 else None):
                positions["lower"].append(position(settings, x, y))
    size = RULES["variants"]["patchSize"]
    positions["upper"].extend(px for i, px in enumerate(patch_positions(settings))
                              if 0 < i % size < size - 1 and 0 < i // size < size - 1)
    interior = tile_interior(settings)
    minimum = variant_minimum(int(interior.sum()))
    variants = {}
    for side, base in (("upper", tiles[-1]), ("lower", lower)):
        if side == "lower" and permits_transparent_sky(settings) and (lower[..., 3] == 0).all():
            continue
        candidates = [sample[y:y + h, x:x + w] for x, y in positions[side]]
        base_colors = base[interior, :3]
        accepted = []
        for candidate in candidates:
            candidate_colors = candidate[interior, :3]
            if variant_difference(candidate_colors, base_colors) < minimum:
                continue
            if any(variant_difference(candidate_colors, old[interior, :3]) < minimum for old in accepted):
                continue
            tile = base.copy()
            tile[interior] = candidate[interior]
            accepted.append(tile)
            if len(accepted) == AUTO_VARIANTS:
                break
        variants[side] = accepted
    return variants


def default_variant_weights(count):
    # The base receives three fifths of the weight. Double the units for odd counts.
    variant_weight = 1 if count % 2 == 0 else 2
    return [max(1, 3 * count * variant_weight // 2)] + [variant_weight] * count


def harmonize(tiles, lower, settings, *, preserve_alpha=False, pinned=()):
    """Union touching edge pixels; keep the most frequent existing palette colour in each class."""
    arrays = {**dict(enumerate(tiles)), -1: lower}
    parent = {}
    def find(node):
        parent.setdefault(node, node)
        while parent[node] != node:
            parent[node] = parent[parent[node]]
            node = parent[node]
        return node
    for direction in seam_directions(settings):
        coords = edge_pairs(settings, direction)
        if not len(coords[0]):
            continue
        for a, b in neighbour_pairs(settings["layout"], direction):
            for ay, ax, by, bx in zip(*coords):
                if preserve_alpha and arrays[a][ay, ax, 3] != arrays[b][by, bx, 3]:
                    continue
                first = find((a, int(ay), int(ax)))
                second = find((b, int(by), int(bx)))
                parent[first] = second
    groups = defaultdict(list)
    for node in parent:
        groups[find(node)].append(node)
    changed = []
    for nodes in groups.values():
        preferred = [(i, y, x) for i, y, x in nodes if i in pinned]
        colour = Counter(tuple(arrays[i][y, x]) for i, y, x in (preferred or nodes)).most_common(1)[0][0]
        for i, y, x in nodes:
            before = arrays[i][y, x].tolist()
            if before == list(colour):
                continue
            arrays[i][y, x] = colour
            changed.append({"tile": i, "x": x, "y": y, "before": before, "after": [int(c) for c in colour]})
    return {"version": 1, "changedPixels": len(changed), "pixels": changed}


def align_sample(sample, settings, folder=None):
    """Put canonical contact colours back into all island occurrences; keep each occurrence's interior."""
    tiles, lower = extract(sample, settings)
    if settings["layout"] == 16:
        lower = tiles[0]
    sky = sample_has_transparent_sky(sample[..., 3], settings)
    pinned = [index for side, index in (("upper", len(tiles) - 1), ("lower", 0 if settings["layout"] == 16 else -1))
              if sky or (folder is not None and (folder / "materials" / f"{side}.png").is_file())]
    harmonize(tiles, lower, settings, preserve_alpha=not sky, pinned=pinned)
    w, h = tile_size(settings)
    edge = tile_mask(settings) & ~tile_interior(settings)
    lookup = {entry["bitmask"]: tiles[entry["index"]] for entry in entries(settings)}
    aligned = sample.copy()
    cols, rows = island_size(settings)
    full = RULES["layouts"][str(settings["layout"])][-1]
    positions = [(position(settings, x, y), mask_at(settings["layout"], x, y)) for y in range(rows) for x in range(cols)]
    positions += [(point, full) for point in patch_positions(settings)]
    for (px, py), mask in positions:
        target = aligned[py:py + h, px:px + w]
        tile = lower if mask is None else lookup[mask]
        selected = edge if sky else edge & (target[..., 3] == tile[..., 3])
        target[selected] = tile[selected]
    changed = (aligned != sample).any(-1)
    return aligned, changed


def contact_problems(sample, settings, *, tiles=None, lower=None, groups=None):
    """Locations are in the island, using each mask's canonical occurrence."""
    if tiles is None:
        tiles, lower = extract(sample, settings)
    rows = list(entries(settings))
    if settings["layout"] == 47:
        rows.append({"index": -1, "source": pure_cells(settings)["lower"][0]})
    anchors = {row["index"]: position(settings, *row["source"]) for row in rows}
    directions = seam_directions(settings)
    groups = groups if groups is not None else (directions[:2], directions[2:])
    results = []
    for group in groups:
        mismatch, total = check_neighbours(tiles, lower, settings, directions=group, locations=True)
        marks = np.zeros(sample.shape[:2], bool)
        links = []
        for row in mismatch:
            pair = []
            for side in ("a", "b"):
                ox, oy = anchors[row[side]]
                locations = row["locations"][side]
                x, y = locations[len(locations) // 2]
                pair.append({"x": ox + x, "y": oy + y})
                for x, y in locations:
                    marks[oy + y, ox + x] = True
            if len(links) < 200:
                links.append(pair)
        results.append((len(mismatch), total, marks, links))
    return results


def plain_tile_drift(sample, settings, folder):
    """Compare the basic pieces with the pinned materials in the same face projection."""
    w, h = tile_size(settings)
    shape = tile_mask(settings)
    changed = np.zeros(sample.shape[:2], bool)
    for side, cells in pure_cells(settings).items():
        path = folder / "materials" / f"{side}.png"
        if not path.is_file():
            continue
        projected = project_material(load_rgba(path), settings)
        for x, y in cells:
            px, py = position(settings, x, y)
            changed[py:py + h, px:px + w] |= shape & (sample[py:py + h, px:px + w] != projected).any(-1)
    return changed


def project_material(material, settings):
    w, h = tile_size(settings)
    y, x = np.mgrid[:h, :w]
    mh, mw = material.shape[:2]
    if settings["view"] != "quarter":
        return material[y % mh, x % mw]
    u, v = (x + .5) / w + (y + .5) / h - .5, (y + .5) / h - (x + .5) / w + .5
    mx = np.clip(np.floor(u * (mw - 1) + .5).astype(int), 0, mw - 1)
    my = np.clip(np.floor(v * (mh - 1) + .5).astype(int), 0, mh - 1)
    return material[my, mx]


MASK_COLOURS_UNKNOWN = "위·아래 재질의 색을 구별할 수 없어 판정할 수 없습니다"


def oriented_tile(tile, rotate, flip_x, flip_y):
    rotated = np.rot90(tile, -(rotate // 90))
    return rotated[::(-1 if flip_y else 1), ::(-1 if flip_x else 1)]


def mask_spans(pixels):
    spans = []
    for y, row in enumerate(pixels):
        boundaries = np.flatnonzero(np.diff(np.r_[False, row, False]))
        spans.extend([y, int(x1), int(x2)] for x1, x2 in zip(boundaries[::2], boundaries[1::2]))
    return spans


def tile_shape(mask, settings):
    """Where a tile's upper material belongs (the reference's shape) and the nine corner and side regions 05 judges:
    inside the tile's own face, away from the shared edges and the band where the shape may bend."""
    w, h = tile_size(settings)
    yy, xx = np.mgrid[:h, :w]
    u = (xx + .5) / w + (yy + .5) / h - .5 if settings["view"] == "quarter" else (xx + .5) / w
    v = (yy + .5) / h - (xx + .5) / w + .5 if settings["view"] == "quarter" else (yy + .5) / h
    if mask is None:
        expected, confident = np.zeros((h, w), bool), np.ones((h, w), bool)
    elif settings["layout"] == 16 and settings.get("edge"):
        # W83 E1: the tileset's 경계 모양; outside the 허용 띠 the material is sure.
        expected = edge_shape(mask, w, h, settings["view"] == "quarter", settings["edge"])
        # W83 E2: the 허용 띠 the request chose (`band`), else the size's own width; the outer ring left out (E1).
        confident = ~edge_allowed_band(expected, settings["edge"].get("band") or band_width(w))
    elif settings["layout"] == 16:
        weight = sum(weight for bit, weight in ((1, (1-u)*(1-v)), (2, u*(1-v)), (4, u*v), (8, (1-u)*v)) if mask & bit)
        expected = np.broadcast_to(np.asarray(weight) >= .5, (h, w))
        confident = np.broadcast_to(np.abs(np.asarray(weight) - .5) >= .12, (h, w))
    else:
        dx, dy = np.where(u < .25, -1, np.where(u > .75, 1, 0)), np.where(v < .25, -1, np.where(v > .75, 1, 0))
        expected = (dx == 0) & (dy == 0)
        for bit in RULES["neighbors"]:
            if mask & bit["bit"]:
                expected |= (dx == bit["dx"]) & (dy == bit["dy"])
        confident = (np.minimum(abs(u - .25), abs(u - .75)) >= .04) & (np.minimum(abs(v - .25), abs(v - .75)) >= .04)
    region_x = np.clip((u * 3).astype(int), 0, 2)
    region_y = np.clip((v * 3).astype(int), 0, 2)
    interior = tile_interior(settings)
    return expected, [interior & confident & (region_x == cx) & (region_y == cy) for cy in range(3) for cx in range(3)]


def tile_sure_upper(mask, settings):
    """W83 E2fix2: where piece `mask`'s upper material must stay, by the tileset's 경계 모양 (붓 고침 included): its
    upper side outside the 허용 띠, on the face. None without a 경계 모양 (an AI drawing's boundary is not known)."""
    if settings["layout"] != 16 or not settings.get("edge") or mask is None:
        return None
    w, h = tile_size(settings)
    expected = edge_shape(mask, w, h, settings["view"] == "quarter", settings["edge"])
    sure = expected & ~edge_allowed_band(expected, settings["edge"].get("band") or band_width(w))
    return sure & tile_mask(settings)


def failed_pixels(classified_upper, expected, regions):
    """The wrong pixels of the regions that fail: more than 40% of a region on the wrong material."""
    wrong = classified_upper != expected
    wrong_pixels = np.zeros(wrong.shape, bool)
    # Test regions separately so the majority material cannot hide a wrong corner or side.
    for region in regions:
        if region.any() and wrong[region].mean() > .4:
            wrong_pixels |= region & wrong
    return wrong_pixels


def material_sides(folder, settings):
    """M54: the two chosen materials' first tiles (`materials/upper.png`, `materials/lower.png`) as a side test, or None.

    A tileset joined from two materials repeats each from every tile's own corner, so a pixel that equals one material's
    pixel at the same place and not the other's is that material, even where the two share colours. Returns
    sides(tile) -> (known, upper, both): the pixels told apart this way, which of them are the upper material, and the
    pixels both materials have there (either side is right)."""
    paths = [folder / "materials" / f"{side}.png" for side in ("upper", "lower")]
    if not all(path.is_file() for path in paths):
        return None
    up, down = (project_material(load_rgba(path), settings) for path in paths)

    def sides(tile):
        th, tw = tile.shape[:2]
        is_up, is_down = (tile == up[:th, :tw]).all(-1), (tile == down[:th, :tw]).all(-1)
        return is_up != is_down, is_up, is_up & is_down
    return sides


def classifier(upper, bottom, sky, sides=None):
    """True where a tile's pixel is the upper material: by alpha over a transparent sky, by the materials themselves
    (`material_sides`), then by colour. `classify(tile, expected)` counts a pixel nothing tells apart as expected."""
    upper_rgb, lower_rgb = np.array(sorted(upper), float), np.array(sorted(bottom), float)

    def classify(tile, expected=None):
        if sky:
            return tile[..., 3] == 255
        if len(upper_rgb) and len(lower_rgb):
            rgb = tile[..., :3].astype(float)
            up = ((rgb[..., None, :] - upper_rgb) ** 2).sum(axis=-1).min(axis=-1)
            down = ((rgb[..., None, :] - lower_rgb) ** 2).sum(axis=-1).min(axis=-1)
            by_colour = up < down
        else:
            by_colour = np.zeros(tile.shape[:2], bool) if expected is None else expected
        if sides is None:
            return by_colour
        known, is_up, both = sides(tile)
        either = by_colour if expected is None else expected
        return np.where(known, is_up, np.where(both, either, by_colour))
    return classify


def snap_island(picture, settings, sides=None, only=None):
    """02 of a tileset (M44): put the drawn boundary on the reference's shape where 05's mask check would fail.

    Only the wrong pixels of failing regions change, so a cell that already passes, the band where the shape may bend
    (rounded corners, a shore line) and a hand-drawn island stay as drawn. A changed pixel takes the pixel at the same
    place of a plain cell of the wanted material, so the drawn texture goes on. Returns (picture, changed pixels);
    nothing changes when the two materials' colours cannot be told apart (05 says so).

    M54, a joined island: `sides` tells the materials apart where they share colours (`material_sides`), and only the
    pixels of `only` (the band) may change, so plain tiles and tile edges stay the materials'."""
    w, h = tile_size(settings)
    cols, rows = island_size(settings)
    pure = pure_cells(settings)
    changed = np.zeros(picture.shape[:2], bool)
    if not pure["upper"] or not pure["lower"]:
        return picture, changed
    crop = lambda pic, x, y: pic[position(settings, x, y)[1]:][:h, position(settings, x, y)[0]:][:, :w]
    sky = permits_transparent_sky(settings) and all((crop(picture, x, y)[tile_mask(settings), 3] == 0).all() for x, y in pure["lower"])
    upper, bottom = split_colours(*island_colours(picture, settings, tile_interior(settings)), set(), set())
    if not sky and (not upper or not bottom) and sides is None:
        return picture, changed
    classify = classifier(upper, bottom, sky, sides)
    sources = {side: [(crop(picture, x, y).copy(), classify(crop(picture, x, y), np.full((h, w), side == "upper")))
                      for x, y in cells] for side, cells in pure.items()}
    counts = island_colours(picture, settings, tile_interior(settings))
    fallback = {side: (*max(count, key=count.get), 255) if count else (0, 0, 0, 0) for side, count in zip(("upper", "lower"), counts)}
    if sky:
        fallback["lower"] = (0, 0, 0, 0)
    result = picture.copy()
    for y in range(rows):
        for x in range(cols):
            expected, regions = tile_shape(mask_at(settings["layout"], x, y), settings)
            tile = crop(result, x, y)
            wrong = failed_pixels(classify(tile, expected), expected, regions)
            if only is not None:
                wrong &= crop(only, x, y)
            if not wrong.any():
                continue
            for side, want in (("upper", wrong & expected), ("lower", wrong & ~expected)):
                left = want.copy()
                plain = sources[side]
                for i in range(len(plain)):
                    source, is_upper = plain[(x + y + i) % len(plain)]
                    take = left & (is_upper if side == "upper" else ~is_upper)
                    tile[take] = source[take]
                    left &= ~take
                    if not left.any():
                        break
                tile[left] = fallback[side]
            px, py = position(settings, x, y)
            changed[py:py + h, px:px + w] |= wrong
    return result, changed


def masks_check(tiles, lower, settings, folder, failures=None, *, preview_tile=None, previews=None):
    """Classify by the two materials (`material_sides`) and their colours, then inspect confident corner/side regions."""
    w, h = tile_size(settings)
    interior = tile_interior(settings)
    upper, bottom = material_colours(tiles, lower, settings, folder, interior)
    sky = permits_transparent_sky(settings) and (lower[..., 3] == 0).all()
    sides = material_sides(folder, settings)
    if not sky and (not upper or not bottom) and sides is None:
        return {"id": "masks", "ok": False, "detail": MASK_COLOURS_UNKNOWN + ". 위·아래 재질을 다른 색으로 그리세요."}
    classify = classifier(upper, bottom, sky, sides)

    bad, issues = [], []
    samples = [(entry["index"], entry["bitmask"], tile) for entry, tile in zip(entries(settings), tiles)]
    if settings["layout"] == 47:
        samples.append((-1, None, lower))
    for index, mask, tile in samples:
        expected, regions = tile_shape(mask, settings)
        classified_upper = classify(tile, expected)
        wrong_pixels = failed_pixels(classified_upper, expected, regions)
        if index == preview_tile and previews is not None:
            # Only the classified pixels move. The expected regions and confidence stay in atlas coordinates.
            for rotate in ((0,) if settings["view"] == "quarter" else (0, 90, 180, 270)):
                for flip_x, flip_y in ((False, False), (True, False), (False, True), (True, True)):
                    key = f"{rotate}:{int(flip_x)}:{int(flip_y)}"
                    moved = oriented_tile(classified_upper, rotate, flip_x, flip_y)
                    previews[key] = mask_spans(failed_pixels(moved, expected, regions))
        if not wrong_pixels.any():
            continue
        if failures is not None:
            failures.append({"tile": index, "spans": mask_spans(wrong_pixels)})
        bad.append("아래 바탕" if index == -1 else str(index + 1))
        for material, pixels in (("upper", wrong_pixels & classified_upper), ("lower", wrong_pixels & ~classified_upper)):
            for red, green, blue in np.unique(tile[pixels, :3], axis=0):
                issues.append({"tile": index, "color": f"#{red:02x}{green:02x}{blue:02x}", "material": material})
    if bad:
        return {"id": "masks", "ok": False, "detail": f"모서리·변의 재질이 연결값과 다른 타일 {', '.join(bad)}", "issues": issues}
    return {"id": "masks", "ok": True, "detail": "타일의 모서리·변 재질이 연결값과 맞음"}


def harmonized_picture(tiles, lower, settings, audit):
    marked = [tile.copy() for tile in tiles]
    bottom = lower.copy()
    for pixel in audit["pixels"]:
        tile = bottom if pixel["tile"] == -1 else marked[pixel["tile"]]
        tile[pixel["y"], pixel["x"]] = (255, 0, 255, 255)
    return assemble(marked, bottom, settings)


def assemble(tiles, lower, settings, grid=ISLAND):
    result = Image.new("RGBA", canvas(settings, grid))
    lookup = {entry["bitmask"]: tiles[entry["index"]] for entry in entries(settings)}
    cols, rows = island_size(settings, grid)
    for y in range(rows):
        for x in range(cols):
            mask = mask_at(settings["layout"], x, y, grid)
            result.alpha_composite(Image.fromarray(lower if mask is None else lookup[mask]), position(settings, x, y, grid))
    return np.array(result)


def sample_checks(img, settings, colors, skips=None):
    rows = [fits_check(img, settings)]
    if wants_check(skips, "alpha"):
        rows.append(alpha_check(img, settings))
    return [*rows, palette_check(colors, img)]


def atlas_checks(atlas, lower, settings, colors, skips=None, extra=()):
    w, h = tile_size(settings)
    fits = atlas.shape == (math.ceil(settings["layout"] / 8) * h, 8 * w, 4) and lower.shape == (h, w, 4)
    rows = [{"id": "fits", "ok": fits, "detail": "타일 모음과 아래 재질의 크기"}]
    if wants_check(skips, "alpha"):
        alpha = False
        if fits:
            expected = sheet([np.repeat((tile_mask(settings).astype(np.uint8) * 255)[..., None], 4, axis=2)] * settings["layout"])[..., 3]
            alpha = np.array_equal(atlas[..., 3], expected) and np.array_equal(lower[..., 3], tile_mask(settings).astype(np.uint8) * 255)
            if has_empty_lower(settings) or (not alpha and permits_transparent_sky(settings) and (lower[..., 3] == 0).all()):
                alpha = (lower[..., 3] == 0).all() and (atlas[..., 3][expected == 0] == 0).all() and all(
                    sky_cell_alpha(tile[..., 3], entry["bitmask"], settings)
                    for entry, tile in zip(entries(settings), split(atlas, settings)))
        detail = "빈 곳은 투명, 위 재질은 불투명" if has_empty_lower(settings) else "면은 불투명, 타일 밖은 투명"
        rows.append({"id": "alpha", "ok": bool(alpha), "detail": detail})
    return [*rows, palette_check(colors, atlas, lower, *extra)]


def meta_of(tiles, lower, settings, mismatches, pairs):
    """tileset.json as tileset.py writes it, without `materials` (export.json carries them) and the harmonize list."""
    w, h = tile_size(settings)
    bits = RULES["corners" if settings["layout"] == 16 else "neighbors"]
    return {"version": 1, **{k: settings[k] for k in ("layout", "tileSize", "view")}, "tileWidth": w,
            "tileHeight": h, "columns": 8, "tiles": entries(settings), "pairs": pairs, "mismatches": mismatches,
            "godot": {"mode": "MATCH_CORNERS" if settings["layout"] == 16 else "MATCH_CORNERS_AND_SIDES",
                      "usage": "dual-grid" if settings["layout"] == 16 else "per-cell-terrain",
                      "layerOffset": [-w / 2, -h / 2] if settings["layout"] == 16 else [0, 0],
                      "shape": "ISOMETRIC" if settings["view"] == "quarter" else "SQUARE",
                      "layout": "DIAMOND_DOWN" if settings["view"] == "quarter" else "STACKED",
                      "terrain": 0, "emptyTerrain": -1,
                      "peeringBits": [{"bit": b["bit"], "name": b["godotQuarter" if settings["view"] == "quarter" else "godot"]} for b in bits]},
            "lower": "lower.png" if settings["layout"] == 47 else None}


def neighbours_row(mismatches, pairs):
    return {"id": "neighbours", "ok": not mismatches, "detail": f"이웃 {pairs}쌍 중 경계가 다른 {len(mismatches)}쌍"}


def save(image, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.ascontiguousarray(image)).save(path)


def start(folder, spec, args, review, *, skips=None):
    """tileset-start: cut every mask from the confirmed island, even out shared edges, find plain-inside variants."""
    settings = {**spec["tileset"], "legacyContacts": not args.get("keepContacts")}
    colors = spec["criteria"]["palette"]["colors"]
    sample = load_rgba(folder / "picture.png")
    confirmed = [as_check(row) for row in sample_checks(sample, settings, colors, skips)]
    if not all(row["ok"] for row in confirmed):
        for row in confirmed:
            if not row["ok"]:
                row["text"] += " 손질에서 고쳐 주세요."
        return confirmed, {}
    tiles, lower = extract(sample, settings)
    if settings["layout"] == 16:
        lower = tiles[0]
    if args.get("keepContacts"):
        from stage import tile_location_check
        _, changed = align_sample(sample, settings, folder)
        problems = contact_problems(sample, settings)
        marks = changed | problems[0][2] | problems[1][2]
        if marks.any():
            diff = sample.copy()
            diff[marks] = (255, 0, 255, 255)
            review("join-drift.png", "마무리 접합 차이", Image.fromarray(diff))
            return [*confirmed, tile_location_check("tileJoinDrift", "마무리 접합 차이",
                                                    "마무리에서 접합 칸이 달라집니다. 픽셀부터 다시 계산해 주세요.",
                                                    marks, level="block")], {}
        audit = {"changedPixels": 0, "pixels": []}
    else:
        audit = harmonize(tiles, lower, settings)
    if settings["layout"] == 16:
        lower = tiles[0].copy()
    variants = extra_tiles(sample, tiles, lower, settings)
    interior = tile_interior(settings)
    for side, base in (("upper", tiles[-1]), ("lower", lower)):
        paths = sorted((folder / "variants").glob(f"{side}-*.png"))
        if not paths:
            continue
        variants[side] = []
        for path in paths:
            variant = base.copy()
            variant[interior] = load_rgba(path)[interior]
            variants[side].append(variant)
    out = folder / "out"
    names = []
    for i, tile in enumerate(tiles):
        save(tile, out / "sheet" / f"{i}.png")
        names.append(f"sheet/{i}.png")
    if settings["layout"] == 47:
        save(lower, out / "sheet" / "lower.png")
    found = {"upper": [], "lower": []}
    for side, side_tiles in variants.items():
        for n, tile in enumerate(side_tiles, 1):
            save(tile, out / "variants" / f"{side}-{n}.png")
            found[side].append(f"variants/{side}-{n}.png")
    checks = [*atlas_checks(sheet(tiles), lower, settings, colors, skips), masks_check(tiles, lower, settings, folder)]
    if wants_check(skips, "neighbours"):
        checks.append(neighbours_row(*check_neighbours(tiles, lower, settings)))
    review("island.png", "이어 붙인 섬", Image.fromarray(assemble(tiles, lower, settings)))
    review("harmonized.png", "맞춘 경계 표시", Image.fromarray(harmonized_picture(tiles, lower, settings, audit)))
    return [as_check(row) for row in checks], {
        "sheet": {"tiles": names, "lower": "sheet/lower.png" if settings["layout"] == 47 else None,
                  "variants": found, "harmonized": {"changedPixels": audit["changedPixels"]}}}


def variant_rows(variants, tiles, lower, settings, skips=None, bedding=None, calm=None):
    """Hand-drawn or added variants keep the base tile's transparent area and border and differ enough inside."""
    sides = [(side, base) for side, base in (("upper", tiles[-1]), ("lower", lower))
             if variants[side] and wants_check(skips, f"variants-{side}")]
    if not sides:
        return []
    interior = tile_interior(settings)
    normal_minimum = variant_minimum(int(interior.sum()))
    border = tile_mask(settings) & ~interior
    rows = []
    for side, base in sides:
        bad = []
        bedding_count = (bedding or {}).get(side, 0)
        calm_count = (calm or {}).get(side, 0)
        for n, tile in enumerate(variants[side], 1):
            same_shape = tile.shape == base.shape
            minimum = 0 if n <= bedding_count else normal_minimum
            if (not same_shape or not np.array_equal(tile[..., 3], base[..., 3]) or not np.array_equal(tile[border], base[border])
                    # Continuous ground is drawn calm on purpose, so any change of color counts there.
                    or ((tile[interior, :3] != base[interior, :3]).any(-1).sum() if n <= calm_count
                        else variant_difference(tile[interior, :3], base[interior, :3])) < minimum):
                bad.append(f"{n}번")
        name = "위" if side == "upper" else "아래"
        rule = f"테두리 같음, 안쪽 {normal_minimum}칸 이상 다름"
        if bedding_count:
            rule = "줄눈 바탕은 테두리 같음" if bedding_count >= len(variants[side]) else f"{rule} (줄눈 바탕은 테두리만 같음)"
        rows.append({"id": f"variants-{side}", "ok": not bad,
                     "detail": f"{name} 변형 {', '.join(bad)}: "
                     + (rule if bedding_count else f"투명 영역과 테두리는 기본 타일과 같게, 안쪽은 {normal_minimum}칸 이상 다르게 그려 주세요.")
                     if bad else f"{name} 변형 {len(variants[side])}장 · {rule}"})
    return rows


def read_tiles(folder, settings):
    tiles = [load_rgba(folder / "sheet" / f"{i}.png") for i in range(settings["layout"])]
    lower = load_rgba(folder / "sheet" / "lower.png") if settings["layout"] == 47 else tiles[0].copy()
    w, h = tile_size(settings)
    if any(tile.shape != (h, w, 4) for tile in [*tiles, lower]):
        raise ValueError(f"타일 크기가 {w}×{h}px가 아닙니다.")
    variants = {side: [load_rgba(path) for path in sorted((folder / "variants").glob(f"{side}-*.png"),
                                                          key=lambda path: int(path.stem.rsplit("-", 1)[1]))]
                for side in ("upper", "lower")}
    return tiles, lower, variants


def check_tiles(folder, spec, args, review, *, skips=None):
    """tileset-check: size, alpha, palette, masks, neighbours, variants and weights of the 05 draft as it is now."""
    settings = {**spec["tileset"], "legacyContacts": not args.get("keepContacts")}
    colors = spec["criteria"]["palette"]["colors"]
    tiles, lower, variants = read_tiles(folder, settings)
    atlas = sheet(tiles)
    extra = [tile for side in ("upper", "lower") for tile in variants[side]]
    checks = [*atlas_checks(atlas, lower, settings, colors, skips, extra), masks_check(tiles, lower, settings, folder)]
    mismatches, pairs = [], 0
    if args.get("keepContacts"):
        from stage import tile_location_check
        directions = seam_directions(settings)
        mismatches, pairs = check_neighbours(tiles, lower, settings)
        actual = assemble(tiles, lower, settings)
        for check_id, label, group in (("tileContacts", "맞닿는 칸", directions[:2]), ("tileDiagonal", "사선 꼭짓점", directions[2:])):
            rows, total, marks, links = contact_problems(actual, settings, tiles=tiles, lower=lower, groups=(group,))[0]
            if total:
                row = tile_location_check(check_id, label, f"{total}쌍 중 색이 다른 {rows}쌍", marks, level="block", amount=f"{rows}쌍")
                checks.append({**row, "tilePairs": links})
        island = folder / "island.png"
        if island.is_file():
            before, bottom = extract(load_rgba(island), settings)
            contact = tile_mask(settings) & ~tile_interior(settings)
            # Compare every stored cut against its accepted contact pixels, including ones hidden by an overlap.
            for n, (old, now) in enumerate(zip([*before, bottom], [*tiles, lower])):
                if n == len(tiles) and settings["layout"] == 16:
                    continue
                marks = contact & (old != now).any(axis=-1)
                if marks.any():
                    row = tile_location_check("tileJoinDrift", "마무리 접합 차이", "손질에서 받은 접합 칸과 다릅니다.", marks, level="block")
                    row["frameId"] = f"f{n + 1}"
                    checks.append(row)
    elif wants_check(skips, "neighbours"):
        mismatches, pairs = check_neighbours(tiles, lower, settings)
        checks.append(neighbours_row(mismatches, pairs))
    checks.extend(variant_rows(variants, tiles, lower, settings, skips, args.get("beddingVariants"), args.get("calmVariants")))
    meta = meta_of(tiles, lower, settings, mismatches, pairs)
    counts = {side: len(variants[side]) for side in ("upper", "lower")}
    if extra:
        asked = args.get("weights")
        weights = {side: asked[side] if asked else default_variant_weights(count) for side, count in counts.items()}
        if wants_check(skips, "weights"):
            valid = all(valid_variant_weights(weights[side], count) for side, count in counts.items())
            checks.append({"id": "weights", "ok": valid, "detail": "변형 비율이 장수와 맞음" if valid
                           else "재질마다 하나 이상의 타일에 1 이상을 입력하세요. 비율의 합은 4,294,967,295 이하여야 합니다."})
        meta["variants"] = {"file": "variants.png", **counts, "weights": weights}
    previews = {}
    for tile in sorted({t["tile"] for t in args.get("transforms") or []}):
        moved = {}
        masks_check(tiles, lower, settings, folder, preview_tile=tile, previews=moved)
        previews.update({f"{tile}:{key}": spans for key, spans in moved.items()})
    asked = {f"{t['tile']}:{t['rotate']}:{int(t['flipX'])}:{int(t['flipY'])}" for t in args.get("transforms") or []}
    review("island.png", "이어 붙인 섬", Image.fromarray(assemble(tiles, lower, settings)))
    fields = {"tileset": meta}
    if asked:
        fields["maskTransforms"] = {key: previews.get(key, []) for key in sorted(asked)}
    return [as_check(row) if "level" not in row else row for row in checks], fields


SQUARE_SHIFT = {"down": (0, 1), "up": (0, -1), "left": (-1, 0), "right": (1, 0)}
QUARTER_SHIFT = {"down": (1, 1), "up": (-1, -1), "left": (-1, 1), "right": (1, -1),
                 "down-right": (1, 0), "down-left": (0, 1), "up-right": (0, -1), "up-left": (-1, 0)}


def motion_pattern(pattern, settings, direction, cuts, k):
    """One cut, in local tile coordinates (contract 2; matches shared/tileMotion.ts)."""
    w, h = tile_size(settings)
    y, x = np.ogrid[:h, :w]
    quarter = settings["view"] == "quarter"
    du, dv = (QUARTER_SHIFT if quarter else SQUARE_SHIFT)[direction]
    u, v = ((2 * x + 4 * y + 3) // 4, (4 * y - 2 * x + 1) // 4) if quarter else (x, y)
    size = len(pattern)
    step = k % cuts * size // cuts
    return pattern[(v - step * dv) % size, (u - step * du) % size]


def initial_motion_mask(atlas, colours):
    rgb = atlas[..., :3].astype(np.uint32) @ np.array([65536, 256, 1], dtype=np.uint32)
    selected = np.isin(rgb, [r * 65536 + g * 256 + b for r, g, b in colours]) & (atlas[..., 3] == 255)
    # The editor uses white over black. Only alpha carries the mask.
    return np.repeat((selected.astype(np.uint8) * 255)[..., None], 4, axis=-1)


def motion_input(path, ref):
    data = path.read_bytes()
    if ref != {"hash": sha256(data).hexdigest(), "ext": "png"}:
        raise ValueError(f"{path.name}의 내용이 움직임 값의 해시와 다릅니다.")
    return load_rgba(path)


def motion_blob(path):
    return {"hash": sha256(path.read_bytes()).hexdigest(), "ext": "png"}


def bake_motion(folder, spec, args, review, *, skips=None):
    """tileset-motion: bake 05 tiles through one lattice-aligned pattern and check both kinds of edge."""
    from stage import check

    settings = {**spec["tileset"], "legacyContacts": not args.get("keepContacts")}
    motion = args["motion"]
    side, direction, cuts, loop_ms = (motion[key] for key in ("side", "direction", "cuts", "loopMs"))
    w, h = tile_size(settings)
    quarter = settings["view"] == "quarter"
    if quarter and w % 4:
        raise ValueError("쿼터뷰는 칸 크기가 4의 배수일 때만 물결을 켤 수 있습니다.")
    if (motion["version"] != 1 or side not in ("upper", "lower") or type(cuts) is not int or cuts not in (4, 8, 16)
            or type(loop_ms) is not int or not 20 * cuts <= loop_ms <= 10000 * cuts
            or direction not in (QUARTER_SHIFT if quarter else SQUARE_SHIFT)):
        raise ValueError("움직이는 쪽, 방향, 컷 수와 시간을 확인해 주세요.")

    tiles, lower, variants = read_tiles(folder, settings)
    layout = settings["layout"]
    atlas = sheet(tiles)
    extra_row = atlas.shape[0]
    extras = ([lower] if layout == 47 else []) + variants["upper"] + variants["lower"]
    if any(len(group) > RULES["variants"]["limit"] for group in variants.values()):
        raise ValueError("재질별 변형은 5장까지 넣을 수 있습니다.")
    if any(tile.shape != (h, w, 4) for tile in extras):
        raise ValueError(f"타일과 변형의 크기는 {w}×{h}px여야 합니다.")
    if extras:
        atlas = np.concatenate((atlas, sheet(extras)))

    out = folder / "out"
    mask_path = out / "motion-mask.png"
    if motion["mask"] is None:
        upper, bottom = material_colours(tiles, lower, settings, folder, tile_interior(settings))
        colours = upper - bottom if side == "upper" else bottom - upper
        mask = initial_motion_mask(atlas, colours)
        save(mask, mask_path)
    else:
        source = folder / "motion-mask.png"
        mask = motion_input(source, motion["mask"])
        if mask.shape != atlas.shape or not np.isin(mask[..., 3], [0, 255]).all():
            raise ValueError("움직임 마스크의 크기와 진하기(0 또는 255)를 확인해 주세요.")
        for count, y in ((layout, 0), (len(extras), extra_row)):
            if count % 8 and mask[y + count // 8 * h:y + (count // 8 + 1) * h, count % 8 * w:, 3].any():
                raise ValueError("타일이 없는 칸은 움직임 마스크에서 비워 주세요.")
        copyfile(source, mask_path)
    mask_ref = motion_blob(mask_path)

    pattern = None
    clamped_alpha = 0
    seams = {"vertical": 0, "horizontal": 0}
    checks = []
    if motion["pattern"] is not None:
        pattern = motion_input(folder / "motion-pattern.png", motion["pattern"])
        size = h
        if pattern.shape != (size, size, 4):
            raise ValueError(f"무늬 크기는 {size}×{size}px여야 합니다.")
        alpha = pattern[..., 3]
        clamped_alpha = int(((alpha != 0) & (alpha != 255)).sum())
        pattern[alpha < 128] = 0
        alpha[alpha >= 128] = 255
        seams = {"vertical": int(np.any(pattern[0] != pattern[-1], axis=-1).sum()),
                 "horizontal": int(np.any(pattern[:, 0] != pattern[:, -1], axis=-1).sum())}
        checks.append(as_check(palette_check(spec["criteria"]["palette"]["colors"], pattern)))

    def extra_at(image, index):
        y, x = extra_row + index // 8 * h, index % 8 * w
        return image[y:y + h, x:x + w]

    def pieces(image):
        cells = split(image, settings)
        return cells, extra_at(image, 0) if layout == 47 else cells[0]

    masks, lower_mask = pieces(mask[..., 3:4])
    expected_motion = None
    if args.get("nativeQuarterMask"):
        geometry = {**settings, "edge": None}
        diamond = tile_mask(geometry)
        expected_motion = {}
        for index, raw_mask in enumerate([*RULES["layouts"][str(layout)], None]):
            upper = tile_shape(raw_mask, geometry)[0]
            expected_motion[-1 if raw_mask is None else index] = (diamond & (upper if side == "upper" else ~upper)) * 255
    mask_mismatches, mask_pairs = check_neighbours(masks, lower_mask, settings, expected_motion=expected_motion)
    moving = {**dict(enumerate(masks)), -1: lower_mask}
    still_mismatches, still_pairs = [], 0
    variants_same = {part: [True] * len(group) for part, group in variants.items()}
    frames, sheets, island, river = [], [], [], []
    river_grid = RULES["motionRiver"]
    if side == "lower":
        river_grid = [row.translate(str.maketrans("01", "10")) for row in river_grid]
    for k in range(cuts):
        frame = atlas.copy()
        if pattern is not None:
            stamp = np.tile(motion_pattern(pattern, settings, direction, cuts, k), (atlas.shape[0] // h, 8, 1))
            paint = (mask[..., 3] == 255) & (stamp[..., 3] == 255)
            frame[paint] = stamp[paint]
        frame_tiles, frame_lower = pieces(frame)
        if k == 0:
            still_mismatches, still_pairs = check_neighbours(frame_tiles, frame_lower, settings, moving=moving)
        index = int(layout == 47)
        for part, base in (("upper", frame_tiles[-1]), ("lower", frame_lower)):
            for i in range(len(variants_same[part])):
                variants_same[part][i] &= np.array_equal(extra_at(frame, index), base)
                index += 1
        path = out / "motion-cuts" / f"{k}.png"
        save(frame, path)
        frames.append(motion_blob(path))
        sheets.append(frame)
        island.append(assemble(frame_tiles, frame_lower, settings))
        river.append(assemble(frame_tiles, frame_lower, settings, river_grid))

    save(np.concatenate(sheets), out / "motion-cuts.png")
    review("island-frames.png", "섬 움직임", Image.fromarray(np.concatenate(island)))
    review("river-frames.png", "꺾인 강 움직임", Image.fromarray(np.concatenate(river)))
    drop = {part: [i for i, same in enumerate(group) if same] for part, group in variants_same.items()}
    for name, label, pairs, mismatches in (
        ("maskNeighbours", "움직임 경계", mask_pairs, mask_mismatches),
        ("stillNeighbours", "멈춘 경계", still_pairs, still_mismatches),
    ):
        checks.append(check(name, label, not mismatches, f"{pairs}쌍 중 다른 쌍 {len(mismatches)}",
                            "확인 필요" if mismatches else "맞음", level="block"))
    key = {"side": side, "pattern": motion["pattern"]["hash"] if motion["pattern"] is not None else None,
           "direction": direction, "cuts": cuts, "loopMs": loop_ms, "mask": mask_ref["hash"]}
    return checks, {"motion": {
        "motionKey": sha256(json.dumps(key, separators=(",", ":")).encode()).hexdigest(), "mask": mask_ref,
        "maskPairs": mask_pairs, "maskMismatches": mask_mismatches, "stillPairs": still_pairs,
        "stillMismatches": still_mismatches, "dropVariants": drop, "patternSeams": seams, "clampedAlpha": clamped_alpha,
        "cuts": frames, "review": {"island": "review/island-frames.png", "river": "review/river-frames.png"},
    }}
