"""05 of a tileset: the first cut and the checks (game-workbench tools/make/tileset.py and tileset_edit.py, M6b).

No Aseprite, status files, attempts, manual variant strips or saved weights: the core keeps the tiles as the
document's cuts and the weights in `finish.weights`. Same numbers as game-workbench for the same pictures.
"""
from collections import Counter, defaultdict
import math

import numpy as np
from PIL import Image

from material_geometry import variant_difference, variant_minimum
from pixel import load_rgba, off_palette
from tile_fit import as_check, wants_check
from tileset_geometry import (RULES, alpha_check, canvas, entries, fits_check, island_size, mask_at, neighbour_pairs,
                              patch_positions, permits_transparent_sky, position, sky_cell_alpha, tile_mask, tile_size,
                              valid_variant_weights)


def palette_check(colors, *images):
    bad = sum(off_palette(img, colors) for img in images)
    return {"id": "palette", "ok": bad == 0, "detail": f"팔레트 밖 색 {bad}개"}


def material_colours(tiles, lower, settings, folder, interior):
    """Colours of each side: the plain tiles of the confirmed island, plus a chosen material's colours it lacks."""
    def colours(pixels):
        return Counter(map(tuple, pixels[pixels[..., 3] == 255, :3].tolist()))

    def registered(part):
        path = folder / "materials" / f"{part}.png"
        size = settings["tileSize"]
        return set(colours(load_rgba(path)[:size, :size])) if path.is_file() else set()

    confirmed = folder / "island.png"
    if confirmed.exists():
        image = load_rgba(confirmed)
        w, h = tile_size(settings)
        cols, rows = island_size(settings)
        layout = settings["layout"]
        full, empty = RULES["layouts"][str(layout)][-1], 0 if layout == 16 else None
        pure = {full: Counter(), empty: Counter()}
        for y in range(rows):
            for x in range(cols):
                mask = mask_at(layout, x, y)
                if mask not in pure:
                    continue
                px, py = position(settings, x, y)
                pure[mask].update(colours(image[py:py + h, px:px + w][interior]))
        upper, bottom = pure[full], pure[empty]
    else:
        upper, bottom = colours(tiles[-1][interior]), colours(lower[interior])
    ref_upper, ref_bottom = registered("upper"), registered("lower")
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


def shared_pixels(settings, direction):
    """Pixel pairs that touch across a seam, including stair steps and odd-size overlaps."""
    w, h = tile_size(settings)
    mask = tile_mask(settings)
    nx, ny = (1, 0) if direction == "right" else (0, 1)
    pairs = set()
    for x, y in ((0, 0), (1, 0), (0, 1), (1, 1)):
        ax, ay = position(settings, x, y)
        bx, by = position(settings, x + nx, y + ny)
        for py, px in np.argwhere(mask):
            for dx, dy in ((0, 0), (1, 0), (-1, 0), (0, 1), (0, -1)):
                qx, qy = px + ax - bx + dx, py + ay - by + dy
                if 0 <= qx < w and 0 <= qy < h and mask[qy, qx]:
                    pairs.add((int(py), int(px), int(qy), int(qx)))
    return np.array(sorted(pairs)).T


def check_neighbours(tiles, lower, settings):
    mismatches, count = [], 0
    for direction in ("right", "bottom"):
        if settings["view"] == "quarter":
            ay, ax, by, bx = shared_pixels(settings, direction)
        elif direction == "right":
            ay = by = np.arange(tiles[0].shape[0])
            ax, bx = -1, 0
        else:
            ax = bx = np.arange(tiles[0].shape[1])
            ay, by = -1, 0
        boundary = {i: tile[ay, ax] for i, tile in enumerate(tiles)}
        other = {i: tile[by, bx] for i, tile in enumerate(tiles)}
        boundary[-1], other[-1] = lower[ay, ax], lower[by, bx]
        for a, b in neighbour_pairs(settings["layout"], direction):
            count += 1
            pixels = int(np.any(boundary[a] != other[b], axis=1).sum())
            if pixels:
                mismatches.append({"a": a, "b": b, "direction": direction, "pixels": pixels})
    return mismatches, count


def edge_pairs(settings, direction):
    if settings["view"] == "quarter":
        return shared_pixels(settings, direction)
    w, h = tile_size(settings)
    if direction == "right":
        return np.arange(h), np.full(h, w - 1), np.arange(h), np.zeros(h, int)
    return np.full(w, h - 1), np.arange(w), np.zeros(w, int), np.arange(w)


def tile_interior(settings):
    interior = tile_mask(settings)
    for direction in ("right", "bottom"):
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
    limit = RULES["variants"]["limit"]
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
            if len(accepted) == limit:
                break
        variants[side] = accepted
    return variants


def default_variant_weights(count):
    # The base receives three fifths of the weight. Double the units for odd counts.
    variant_weight = 1 if count % 2 == 0 else 2
    return [max(1, 3 * count * variant_weight // 2)] + [variant_weight] * count


def harmonize(tiles, lower, settings):
    """Union touching edge pixels; keep the most frequent existing palette colour in each class."""
    arrays = {**dict(enumerate(tiles)), -1: lower}
    parent = {}
    def find(node):
        parent.setdefault(node, node)
        while parent[node] != node:
            parent[node] = parent[parent[node]]
            node = parent[node]
        return node
    for direction in ("right", "bottom"):
        coords = edge_pairs(settings, direction)
        for a, b in neighbour_pairs(settings["layout"], direction):
            for ay, ax, by, bx in zip(*coords):
                first = find((a, int(ay), int(ax)))
                second = find((b, int(by), int(bx)))
                parent[first] = second
    groups = defaultdict(list)
    for node in parent:
        groups[find(node)].append(node)
    changed = []
    for nodes in groups.values():
        colour = Counter(tuple(arrays[i][y, x]) for i, y, x in nodes).most_common(1)[0][0]
        for i, y, x in nodes:
            before = arrays[i][y, x].tolist()
            if before == list(colour):
                continue
            arrays[i][y, x] = colour
            changed.append({"tile": i, "x": x, "y": y, "before": before, "after": [int(c) for c in colour]})
    return {"version": 1, "changedPixels": len(changed), "pixels": changed}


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


def masks_check(tiles, lower, settings, folder, failures=None, *, preview_tile=None, previews=None):
    """Classify by the two materials' colours, then inspect confident corner/side regions."""
    w, h = tile_size(settings)
    yy, xx = np.mgrid[:h, :w]
    u = (xx + .5) / w + (yy + .5) / h - .5 if settings["view"] == "quarter" else (xx + .5) / w
    v = (yy + .5) / h - (xx + .5) / w + .5 if settings["view"] == "quarter" else (yy + .5) / h
    interior = tile_interior(settings)
    upper, bottom = material_colours(tiles, lower, settings, folder, interior)
    sky = permits_transparent_sky(settings) and (lower[..., 3] == 0).all()
    if not sky and (not upper or not bottom):
        return {"id": "masks", "ok": False, "detail": MASK_COLOURS_UNKNOWN + ". 위·아래 재질을 다른 색으로 그리세요."}
    upper_rgb, lower_rgb = np.array(sorted(upper), float), np.array(sorted(bottom), float)
    region_x = np.clip((u * 3).astype(int), 0, 2)
    region_y = np.clip((v * 3).astype(int), 0, 2)

    def classify(tile):
        if sky:
            return tile[..., 3] == 255
        rgb = tile[..., :3].astype(float)
        up = ((rgb[..., None, :] - upper_rgb) ** 2).sum(axis=-1).min(axis=-1)
        down = ((rgb[..., None, :] - lower_rgb) ** 2).sum(axis=-1).min(axis=-1)
        return up < down

    def failed_pixels(classified_upper, expected, regions):
        wrong = classified_upper != expected
        wrong_pixels = np.zeros((h, w), bool)
        # Test regions separately so the majority material cannot hide a wrong corner or side.
        for region in regions:
            if region.any() and wrong[region].mean() > .4:
                wrong_pixels |= region & wrong
        return wrong_pixels

    bad, issues = [], []
    samples = [(entry["index"], entry["bitmask"], tile) for entry, tile in zip(entries(settings), tiles)]
    if settings["layout"] == 47:
        samples.append((-1, None, lower))
    for index, mask, tile in samples:
        if mask is None:
            expected, confident = np.zeros((h, w), bool), np.ones((h, w), bool)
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
        regions = [interior & confident & (region_x == cx) & (region_y == cy) for cy in range(3) for cx in range(3)]
        classified_upper = classify(tile)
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


def assemble(tiles, lower, settings):
    result = Image.new("RGBA", canvas(settings))
    lookup = {entry["bitmask"]: tiles[entry["index"]] for entry in entries(settings)}
    cols, rows = island_size(settings)
    for y in range(rows):
        for x in range(cols):
            mask = mask_at(settings["layout"], x, y)
            result.alpha_composite(Image.fromarray(lower if mask is None else lookup[mask]), position(settings, x, y))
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
            if not alpha and permits_transparent_sky(settings) and (lower[..., 3] == 0).all():
                alpha = (atlas[..., 3][expected == 0] == 0).all() and all(
                    sky_cell_alpha(tile[..., 3], entry["bitmask"], settings)
                    for entry, tile in zip(entries(settings), split(atlas, settings)))
        rows.append({"id": "alpha", "ok": bool(alpha), "detail": "면은 불투명, 타일 밖은 투명"})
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
    settings, colors = spec["tileset"], spec["criteria"]["palette"]["colors"]
    sample = load_rgba(folder / "picture.png")
    confirmed = [as_check(row) for row in sample_checks(sample, settings, colors, skips)]
    if not all(row["ok"] for row in confirmed):
        for row in confirmed:
            if not row["ok"]:
                row["text"] += " 04 손질에서 고쳐 주세요."
        return confirmed, {}
    extracted, lower = extract(sample, settings)
    atlas = sheet(extracted)
    if settings["layout"] == 16:
        lower = split(atlas, settings)[0]
    tiles = split(atlas, settings)
    audit = harmonize(tiles, lower, settings)
    if settings["layout"] == 16:
        lower = tiles[0].copy()
    variants = extra_tiles(sample, tiles, lower, settings)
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
    checks = [*atlas_checks(atlas, lower, settings, colors, skips), masks_check(tiles, lower, settings, folder)]
    if wants_check(skips, "neighbours"):
        checks.append(neighbours_row(*check_neighbours(tiles, lower, settings)))
    review("island.png", "이어 붙인 섬", Image.fromarray(assemble(tiles, lower, settings)))
    review("harmonized.png", "맞춘 경계 표시", Image.fromarray(harmonized_picture(tiles, lower, settings, audit)))
    return [as_check(row) for row in checks], {
        "sheet": {"tiles": names, "lower": "sheet/lower.png" if settings["layout"] == 47 else None,
                  "variants": found, "harmonized": {"changedPixels": audit["changedPixels"]}}}


def variant_rows(variants, tiles, lower, settings, skips=None):
    """Hand-drawn or added variants keep the base tile's transparent area and border and differ enough inside."""
    sides = [(side, base) for side, base in (("upper", tiles[-1]), ("lower", lower))
             if variants[side] and wants_check(skips, f"variants-{side}")]
    if not sides:
        return []
    interior = tile_interior(settings)
    minimum = variant_minimum(int(interior.sum()))
    border = tile_mask(settings) & ~interior
    rows = []
    for side, base in sides:
        bad = []
        for n, tile in enumerate(variants[side], 1):
            same_shape = tile.shape == base.shape
            if (not same_shape or not np.array_equal(tile[..., 3], base[..., 3]) or not np.array_equal(tile[border], base[border])
                    or variant_difference(tile[interior, :3], base[interior, :3]) < minimum):
                bad.append(f"{n}번")
        name = "위" if side == "upper" else "아래"
        rows.append({"id": f"variants-{side}", "ok": not bad,
                     "detail": f"{name} 변형 {', '.join(bad)}: 투명 영역과 테두리는 기본 타일과 같게, 안쪽은 {minimum}칸 이상 다르게 그려 주세요."
                     if bad else f"{name} 변형 {len(variants[side])}장 · 테두리 같음, 안쪽 {minimum}칸 이상 다름"})
    return rows


def check_tiles(folder, spec, args, review, *, skips=None):
    """tileset-check: size, alpha, palette, masks, neighbours, variants and weights of the 05 draft as it is now."""
    settings, colors = spec["tileset"], spec["criteria"]["palette"]["colors"]
    tiles = [load_rgba(folder / "sheet" / f"{i}.png") for i in range(settings["layout"])]
    lower = load_rgba(folder / "sheet" / "lower.png") if settings["layout"] == 47 else tiles[0].copy()
    w, h = tile_size(settings)
    if any(tile.shape != (h, w, 4) for tile in [*tiles, lower]):
        raise ValueError(f"타일 크기가 {w}×{h}px가 아닙니다.")
    variants = {side: [load_rgba(path) for path in sorted((folder / "variants").glob(f"{side}-*.png"),
                                                          key=lambda path: int(path.stem.rsplit("-", 1)[1]))]
                for side in ("upper", "lower")}
    atlas = sheet(tiles)
    extra = [tile for side in ("upper", "lower") for tile in variants[side]]
    checks = [*atlas_checks(atlas, lower, settings, colors, skips, extra), masks_check(tiles, lower, settings, folder)]
    mismatches, pairs = [], 0
    if wants_check(skips, "neighbours"):
        mismatches, pairs = check_neighbours(tiles, lower, settings)
        checks.append(neighbours_row(mismatches, pairs))
    checks.extend(variant_rows(variants, tiles, lower, settings, skips))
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
    return [as_check(row) for row in checks], fields
