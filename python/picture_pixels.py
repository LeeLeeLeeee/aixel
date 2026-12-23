"""One common scale and palette per picture, optional local fit for partial walk redraws."""
from collections import Counter
import json
import re
from pathlib import Path
import sys

import numpy as np
from PIL import Image

import pixel
import sheet_cells
import stage
import steady_cells
from image_ops import N4, connected_components, label_components


def box_slice(box, shape):
    h, w = shape[:2]
    return np.s_[round(h * box["y"]):round(h * (box["y"] + box["height"])),
                 round(w * box["x"]):round(w * (box["x"] + box["width"]))]


def samples(image, quantiles):
    rgb = image[image[..., 3] >= pixel.ALPHA, :3]
    if not len(rgb):
        return []
    order = np.argsort(pixel.oklab(rgb)[:, 0], kind="stable")
    return list(dict.fromkeys("#%02x%02x%02x" % tuple(rgb[order[round(q * (len(rgb)-1))]]) for q in quantiles))


def extract(source, tones, limit, rules):
    if not tones:
        return stage.suggested_palette(source, limit)
    important = [color for i in range(len(rules["tones"])) for colors in tones.values() for color in colors[i:i+1]]
    colors = list(dict.fromkeys(important))[:round(limit * rules["featureShare"])]
    highlights = samples(source, rules["highlights"])
    slots = limit - len(colors) - len(highlights)
    general = stage.suggested_palette(source, slots) if slots > 0 else []
    colors = list(dict.fromkeys(colors + general + highlights))[:limit]
    # Fill duplicate slots from the worst represented original colors.
    pool = list(dict.fromkeys(important + stage.suggested_palette(source, limit)))
    while len(colors) < limit:
        d = pixel.oklab(pixel.rgbs(pool))[:, None] - pixel.oklab(pixel.rgbs(colors))
        errors = (d ** 2).sum(2).min(1)
        if not errors.max():
            break
        colors.append(pool[errors.argmax()])
    return colors


def sample_colors(source, sample, quantiles):
    y, x = box_slice(sample, source.shape)
    patch = source[y, x].copy()
    for erased in sample.get("erase", []):
        ey, ex = box_slice(erased, source.shape)
        patch[max(0, ey.start-y.start):max(0, ey.stop-y.start),
              max(0, ex.start-x.start):max(0, ex.stop-x.start), 3] = 0
    return samples(patch, quantiles)


def contacts(cuts, cells):
    """An edge between visible pixels in the two regions is enough in any cut."""
    pairs = set()
    for cut, cell in zip(cuts, cells):
        regions = [r for r in cut.get("regions", []) if r["part"] != "feature"]
        opaque = cell[..., 3] >= pixel.ALPHA
        for i, a in enumerate(regions):
            y, x = box_slice(a["box"], cell.shape)
            for b in regions[:i]:
                by, bx = box_slice(b["box"], cell.shape)
                for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
                    top, bottom = max(y.start, by.start-dy), min(y.stop, by.stop-dy)
                    left, right = max(x.start, bx.start-dx), min(x.stop, bx.stop-dx)
                    if top >= bottom or left >= right:
                        continue
                    if (opaque[top:bottom, left:right] & opaque[top+dy:bottom+dy, left+dx:right+dx]).any():
                        pairs.add(frozenset((a["id"], b["id"])))
                        break
    return pairs


def choose_colors(spec, source, touching=()):
    rules = spec["rules"]
    tones = {f["id"]: sample_colors(source, f["sample"], rules["tones"])
             for f in spec.get("features", []) if f.get("sample")}
    tones = {key: value for key, value in tones.items() if value}
    palette = spec["palette"]
    colors = palette["colors"] if "colors" in palette else extract(source, tones, palette["maxColors"], rules)
    if not colors:
        raise ValueError("팔레트를 다시 골라 주세요.")
    lab = pixel.oklab(pixel.rgbs(colors))
    assigned = dict(spec.get("featureColors", {}))
    if any(i < 0 or i >= len(colors) for group in assigned.values() for i in group):
        raise ValueError("팔레트를 다시 골라 주세요.")
    entries = [(key, j, color) for key, values in tones.items() for j, color in enumerate(values)]
    originals = pixel.oklab(pixel.rgbs([color for _, _, color in entries]))
    errors = ((originals[:, None] - lab)**2).sum(2)
    choices = []
    for i, (key, tone, _) in enumerate(entries):
        fixed = assigned.get(key)
        if fixed:
            choices.append([fixed[min(len(fixed)-1, tone)]])
            continue
        candidates = np.flatnonzero(errors[i] <= rules["maxColorDistance"]**2)
        choices.append(candidates.tolist() or [int(errors[i].argmin())])
    picked = [min(opts, key=lambda j: errors[i, j]) for i, opts in enumerate(choices)]
    # A region contributes its mean error irrespective of its area. Resolve
    # collisions jointly, preserving the order of dark and light samples.
    def conflicts(i, a, j, b):
        first, second = entries[i][0], entries[j][0]
        if first != second and frozenset((first, second)) not in touching:
            return False
        if first == second and lab[a, 0] < lab[b, 0]:
            return True
        return a == b and np.linalg.norm(originals[i] - originals[j]) >= rules["colorDifference"]

    def cost(i, a):
        return errors[i, a] / len(tones[entries[i][0]])

    # Keep the cheapest ordered sequence ending in each shade. A greedy
    # pair swap can otherwise merge the two darker tones to free a highlight.
    start = 0
    for values in tones.values():
        end = start + len(values)
        paths = {a: (cost(start, a), [a]) for a in choices[start]}
        for i in range(start + 1, end):
            next_paths = {}
            for a in choices[i]:
                previous = [path for b, path in paths.items() if not conflicts(i, a, i-1, b)]
                if previous:
                    total, chain = min(previous)
                    next_paths[a] = (total + cost(i, a), chain + [a])
            paths = next_paths
        if paths:
            picked[start:end] = min(paths.values())[1]
        start = end

    def compatible(i, other):
        peers = [j for j in range(len(entries)) if j != i and j != other]
        return [a for a in choices[i] if all(
            not (conflicts(i, a, j, picked[j]) if j < i else conflicts(j, picked[j], i, a))
            for j in peers)]

    for i in range(len(entries)):
        for j in range(i):
            if not conflicts(i, picked[i], j, picked[j]):
                continue
            left, right = compatible(i, j), compatible(j, i)
            pairs = ((cost(i, a) + cost(j, b), a, b) for a in left for b in right if not conflicts(i, a, j, b))
            _, picked[i], picked[j] = min(pairs, default=(0, picked[i], picked[j]))
    warnings = set()
    for i, (key, tone, _) in enumerate(entries):
        if key not in spec.get("featureColors", {}):
            assigned.setdefault(key, []).append(picked[i])
        if any(conflicts(i, picked[i], j, picked[j]) for j in range(i)):
            warnings.add(key)
    names = {f["id"]: f.get("name", f["id"]) for f in spec.get("features", [])}
    return colors, tones, assigned, [names[key] for key in sorted(warnings)]


def recover(cell, pitch, threshold):
    h, w = cell.shape[:2]
    grid = dict(step=pitch, offset=[0, 0], contrast=0, method="area")
    if pitch > 1:
        trial = pixel.trial(cell, pixel.edge_profile(cell, 1), pixel.edge_profile(cell, 0), pitch, pitch)
        ox, oy = trial["ox"], trial["oy"]
        grid.update(offset=[ox, oy], contrast=trial["contrast"])
        if trial["contrast"] >= threshold:
            logical, _ = pixel.block_mode(cell, pitch, ox, pitch, oy)
            grid["method"] = "grid"
            # Project each mode back onto its actual support, including partial edge blocks.
            cols, rows = pixel.block_index(w, pitch, ox), pixel.block_index(h, pitch, oy)
            return logical[rows[:, None], cols], grid
    return cell, grid


def inside_outline(outline, area, shape):
    """Even-odd fill at source pixel centers; no trace grants no edit permission."""
    ys, xs = area
    y = (np.arange(ys.start, ys.stop)[:, None] + .5) / shape[0]
    x = (np.arange(xs.start, xs.stop) + .5) / shape[1]
    inside = np.zeros((y.size, x.size), bool)
    for (ax, ay), (bx, by) in zip(outline, outline[1:] + outline[:1]):
        if ay != by:
            inside ^= ((ay > y) != (by > y)) & (x < ax + (bx-ax)*(y-ay)/(by-ay))
    return inside


def apply_regions(image, mapped, cut, palette, rules):
    colors, tones, assigned, _ = palette
    rgb = pixel.rgbs(colors)
    owner = np.zeros(image.shape[:2], np.int8)
    for region in cut.get("regions", []):
        if region["part"] == "feature":
            continue
        box, key, part = region["box"], region["id"], region["part"]
        area = box_slice(box, image.shape)
        label = {"face": 1, "hand": 1, "foot": 2, "color": -1}[part]
        if label == 1 and box["width"] * box["height"] > rules["maxPartShare"]:
            label = -1
        if label == 1:
            inside = inside_outline(region.get("outline", []), area, image.shape)
            label = np.where(inside, 1, -1)
        owner[area] = np.where(owner[area] == 0, label, -1)
        if key not in assigned or not assigned[key]:
            continue
        ref = pixel.rgbs(tones[key]) if key in tones else rgb[assigned[key]]
        # Restrict the override to related shades. Preserve e.g. a dark eye on skin.
        src = pixel.oklab(image[area][..., :3])
        dist = ((src[..., None, :] - pixel.oklab(ref))**2).sum(-1)
        near = (dist.min(-1) <= rules["maxColorDistance"]**2) & (mapped[area][..., 3] > 0)
        indices = np.take(assigned[key], dist.argmin(-1)[near], mode="clip")
        mapped[area][near, :3] = rgb[indices]
    return owner


def scale_for(spec, source, bodies, cell_step):
    if spec.get("previousScale"):
        previous = spec["previousScale"]
        return cell_step * previous["step"] / previous["cellStep"]
    target = spec["characterHeight"]
    if spec["kind"] == "character":
        return bodies[0][3] / target
    base = stage.source_body(source)
    wide = base and base[2] > base[3]
    ratios = [b[2] / base[2] if wide else b[3] / target for b, c in zip(bodies, spec["cuts"])
              if b and c["grounded"]]
    close = [s for s in ratios if abs(s/cell_step-1) <= spec["rules"]["sizeTolerance"]]
    return float(np.median(close)) if len(close) >= spec["rules"]["minStandingCuts"] else cell_step


def support_row(coverage, draft, unobstructed):
    """Recover a short missing sole edge, never a thin or long attached object."""
    visible = draft[..., 3] > 0
    marked = coverage == 255
    contact = marked & visible
    if not contact.any():
        return None
    bottom = int(np.nonzero(contact)[0].max())
    result = bottom
    # A gap in a column breaks contact. Outside the box only a full-width continuation counts.
    edges = np.flatnonzero(np.diff(np.r_[False, marked[bottom], False]))
    for left, right in edges.reshape(-1, 2):
        width = right - left
        columns = contact[bottom, left:right].copy()
        row = bottom
        while row + 1 < len(visible):
            columns &= unobstructed[row+1, left:right] & visible[row+1, left:right]
            partial = coverage[row+1, left:right] > 0
            marked_edge = (columns & partial).sum() * 2 > width
            same_edge = columns.all() and np.array_equal(draft[row, left:right], draft[row+1, left:right])
            if not marked_edge and not same_edge:
                break
            row += 1
            if (row - bottom) * 2 > width:
                row = bottom
                break
        result = max(result, row)
    return result


def shades(rgb, rules):
    """Return one narrow range of tones, darkest first, or no safe match."""
    unique, counts = np.unique(rgb, axis=0, return_counts=True)
    lab = pixel.oklab(unique)
    if np.ptp(lab[:, 0]) > rules["maxLightnessSpread"]:
        return None
    if np.linalg.norm(np.ptp(lab[:, 1:], axis=0)) > rules["maxChromaDistance"]:
        return None
    order = np.argsort(lab[:, 0])
    return unique[order], counts[order]


def material_interior(rgb, mask, rules):
    # Every cell needs a solid 2x2 patch in the outline, even for a low-contrast stroke.
    square = mask[:-1, :-1] & mask[1:, :-1] & mask[:-1, 1:] & mask[1:, 1:]
    p = np.pad(square, 1)
    supported = p[:-1, :-1] | p[1:, :-1] | p[:-1, 1:] | p[1:, 1:]
    if not supported[mask].all():
        return False
    # Wider strokes can be opaque too. Check the surrounding material before recoloring.
    p = np.pad(mask, 1)
    neighbors = p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:]
    return shades(rgb[mask | neighbors], rules) is not None


def reference_accents(reference, colors):
    """Find small interior swatches with a strong contrast to the surrounding paint."""
    body = stage.source_body(reference)
    if not body:
        return []
    _, _, width, height = body
    rgb = reference[..., :3]
    opaque = reference[..., 3] >= pixel.ALPHA
    packed = rgb.astype(np.int32) @ np.array([65536, 256, 1])
    lightness = pixel.oklab(rgb[opaque])[:, 0]
    lights = dict(zip(packed[opaque].tolist(), lightness.tolist()))
    accents = []
    for group in connected_components(opaque, values=packed):
        if len(group) > max(2, .015 * width * height):
            continue
        ys, xs = zip(*group)
        if max(xs) - min(xs) + 1 > width / 4 or max(ys) - min(ys) + 1 > height / 4:
            continue
        neighbors = {(y + dy, x + dx) for y, x in group for dy, dx in N4} - set(group)
        if any(not (0 <= y < opaque.shape[0] and 0 <= x < opaque.shape[1] and opaque[y, x]) for y, x in neighbors):
            continue
        y, x = group[0]
        value = packed[y, x]
        if sum(abs(lights[value] - lights[packed[ny, nx]]) >= .18 for ny, nx in neighbors) * 2 < len(neighbors):
            continue
        color = "#%02x%02x%02x" % tuple(rgb[y, x])
        if color not in colors:
            continue
        h, w = opaque.shape
        accents.append((color, (min(xs) / w, min(ys) / h, (max(xs) + 1) / w, (max(ys) + 1) / h),
                        len(group) / (w * h)))
    return accents


def accent_checks(accents, cut, spec):
    width, height = spec["width"], spec["height"]
    samples = [feature["sample"] for feature in spec.get("features", []) if feature.get("sample")]
    samples += [region["sample"] for region in cut.get("regions", []) if region.get("sample")]
    checks = []
    for color, (left, top, right, bottom), density in accents:
        cx, cy = (left + right) / 2, (top + bottom) / 2
        if any(b["x"] <= cx < b["x"] + b["width"] and b["y"] <= cy < b["y"] + b["height"] for b in samples):
            continue
        # Anchor the match to the reference canvas. A swinging tail must not move a stationary face.
        checks.append(dict(color=color, minCount=max(1, round(density * width * height / 2)),
                           cx=cx * width, cy=cy * height,
                           left=max(0, round(left * width) - 2), top=max(0, round(top * height) - 2),
                           right=min(width, round(right * width) + 2), bottom=min(height, round(bottom * height) + 2)))
    return checks


def preserve_eye(region, reference, image, draft, palette, coverage, moved, locked):
    """Keep one painted eye cell when its small swatch lost the palette or area vote."""
    sample = reference[box_slice(region["sample"], reference.shape)].reshape(-1, 4)
    if not len(sample) or sample[0, 3] != 255 or not (sample == sample[0]).all():
        return None
    color = sample[0, :3]
    if not (palette == color).all(axis=1).any():
        return None
    shape = image.shape[:2]
    outline = inside_outline(region["outline"], np.s_[0:shape[0], 0:shape[1]], shape)
    rows, cols = np.nonzero(outline & (image[..., 3] >= pixel.ALPHA))
    if not len(rows):
        return None
    ink = pixel.oklab(image[rows, cols, :3])
    distance = ((ink[:, None] - pixel.oklab(palette)) ** 2).sum(2)
    nearest = distance.argmin(1)
    matches = (palette[nearest] == color).all(1) & (distance.min(1) <= .08 ** 2)
    rows, cols = rows[matches] - moved[0], cols[matches] - moved[1]
    inside = (rows >= 0) & (rows < shape[0]) & (cols >= 0) & (cols < shape[1])
    evidence = np.zeros(shape, bool)
    evidence[rows[inside], cols[inside]] = True
    votes = coverage(evidence)
    choices = (votes > 0) & (draft[..., 3] == 255) & ~locked
    if not choices.any():
        return None
    present = (draft[..., :3] == color).all(2) & choices
    row, col = np.unravel_index(np.where(present if present.any() else choices, votes, 0).argmax(), votes.shape)
    draft[row, col, :3] = color
    locked[row, col] = True
    return dict(name=region["name"], mode="detail", colors=["#%02x%02x%02x" % tuple(color)]), row, col


def motion_features(spec, regions, reference, draft, colors, coverage, image, offset, result, moved, locked):
    """Compare after resampling. Recovered eye dots are locked during touch-up."""
    shape = image.shape[:2]
    def unverified(feature):
        name = feature.get("name", feature["id"])
        result.setdefault("featureChecks", []).append(dict(id=feature["id"], name=name, status="unverified", cells=[]))

    features = [r for r in regions if r["part"] == "feature"]
    ids = Counter(r["id"] for r in features)
    for feature in spec.get("features", []):
        if feature["id"] not in ids:
            unverified(feature)

    masks = []
    used = np.zeros(draft.shape[:2], np.int32)
    for region in features:
        if ids[region["id"]] > 1 or region["visibility"] == "uncertain":
            warning = "특징 미확인 · " + region["name"]
            if warning not in result["warnings"]:
                result["warnings"].append(warning)
            continue
        if region["visibility"] == "hidden":
            continue
        mask = coverage(inside_outline(region["outline"], np.s_[0:shape[0], 0:shape[1]], shape)) == 255
        masks.append((region, mask))
        used += mask
    if not masks:
        return

    rules = spec["rules"]["motionFeatures"]
    x, y = offset
    registered = {c.lower() for c in colors}
    original = draft[..., :3].copy()
    palette = pixel.rgbs(colors)
    opaque = draft[..., 3] == 255
    padded = np.pad(opaque, 1)
    inner = opaque & padded[:-2, 1:-1] & padded[2:, 1:-1] & padded[1:-1, :-2] & padded[1:-1, 2:]
    for region, mask in masks:
        name, mode = region["name"], region["mode"]
        sample = reference[box_slice(region["sample"], reference.shape)]
        warning = "특징 미확인 · " + name
        if "steady" in spec and mode == "detail" and ("눈" in name or re.search(r"(?:^|[-_])eye(?:$|[-_])", region["id"])):
            saved = preserve_eye(region, reference, image, draft, palette, coverage, moved, locked)
            if saved:
                check, row, col = saved
                result.setdefault("featureChecks", []).append(dict(check, cells=[(int(row) + y) * spec["width"] + int(col) + x]))
                continue
        mask &= ~locked
        if mode == "detail" and (mask.sum() != 1 or not opaque[mask].all()):
            unverified(region)
            continue
        if (not sample.size or sample.size > reference.size * rules["maxSampleShare"]
                or not (sample[..., 3] == 255).all() or mask.mean() > rules["maxRegionShare"]
                or (used[mask] != 1).any()):
            result["warnings"].append(warning)
            continue
        tones = shades(sample[..., :3].reshape(-1, 3), rules)
        mask &= inner if mode == "tone" else opaque
        if not tones or not mask.any() or (mode == "detail" and len(tones[0]) != 1):
            result["warnings"].append(warning)
            continue
        target, counts = tones
        expected = ["#%02x%02x%02x" % tuple(c) for c in target]
        if not registered.issuperset(expected):
            result["warnings"].append(warning)
            continue
        remap = False
        if mode == "tone":
            current = original[mask]
            actual = shades(current, rules)
            if not actual or len(actual[0]) > len(target):
                result["warnings"].append(warning)
                continue
            source = actual[0]
            remap = any(not (target == c).all(axis=1).any() for c in source)
        if remap and not material_interior(original, mask, rules):
            result["warnings"].append(warning)
            continue
        rows, cols = np.nonzero(mask)
        cells = ((rows + y) * spec["width"] + cols + x).tolist()
        result.setdefault("featureChecks", []).append(dict(name=name, mode=mode, colors=expected, cells=cells))
        if not remap:
            continue
        ranks = np.rint(np.linspace(0, len(target)-1, len(source))).astype(int) if len(source) > 1 else [counts.argmax()]
        for old, rank in zip(source, ranks):
            select = (current == old).all(axis=1)
            draft[rows[select], cols[select], :3] = target[rank]


def unpack_colors(colors):
    return np.stack((colors >> 16, (colors >> 8) & 255, colors & 255), axis=-1)


def preserve_crossing_strokes(swatches, footprint, lower, upper, chosen):
    """An end of a one-pixel stroke in one footprint must meet the stroke in another."""
    eligible = (lower >= 0) | (upper >= 0)
    if not eligible.any():
        return
    h, w = swatches.shape
    padded = np.pad(swatches, 1, constant_values=-2)

    def neighbor(dy, dx):
        return padded[1+dy:1+dy+h, 1+dx:1+dx+w]

    ridge = np.zeros((h, w), bool)
    directions = [(0, 1), (1, 0), (1, 1), (1, -1)]
    for dy, dx in directions:
        # A color boundary has same-colored material on one of the transverse sides.
        ridge |= ((neighbor(dx, -dy) != swatches) & (neighbor(-dx, dy) != swatches) &
                  ((neighbor(dy, dx) == swatches) | (neighbor(-dy, -dx) == swatches)))
    ridge &= swatches >= 0

    crossed = np.zeros((h, w), bool)
    for dy, dx in directions:
        a = np.s_[:h-dy, max(0, -dx):w-max(0, dx)]
        b = np.s_[dy:, max(0, dx):w-max(0, -dx)]
        seen = (ridge[a] & ridge[b] & (swatches[a] == swatches[b]) &
                (footprint[a] != footprint[b]) & (eligible[footprint[a]] | eligible[footprint[b]]))
        crossed[a] |= seen
        crossed[b] |= seen
    indexes, colors = footprint[crossed], swatches[crossed]
    has_lower = np.zeros(chosen.size, bool)
    has_upper = np.zeros(chosen.size, bool)
    has_lower[indexes[colors == lower[indexes]]] = True
    has_upper[indexes[colors == upper[indexes]]] = True
    # If two candidates compete, keep the original area vote.
    chosen[has_lower & ~has_upper] = lower[has_lower & ~has_upper]
    chosen[has_upper & ~has_lower] = upper[has_upper & ~has_lower]


def footprint_samples(starts, ends):
    # Keep BOX's rounded gaps and overlaps when laying the footprints end to end.
    sizes = ends - starts
    offsets = np.cumsum(sizes) - sizes
    return (np.repeat(np.arange(len(sizes)), sizes),
            np.repeat(starts - offsets, sizes) + np.arange(sizes.sum()))


def keep_area_colors(source, draft):
    """Keep the BOX mask and choose RGB only from swatches in each source footprint."""
    height, width = source.shape[:2]
    rows, cols = draft.shape[:2]
    left, right = stage.box_bounds(width, cols)
    top, bottom = stage.box_bounds(height, rows)
    row_bin, ys = footprint_samples(top, bottom)
    col_bin, xs = footprint_samples(left, right)
    footprint = row_bin[:, None] * cols + col_bin
    opaque = source[..., 3] >= pixel.ALPHA
    swatches = source[..., :3].astype(np.int32) @ np.array([65536, 256, 1], np.int32)
    current = (draft[..., :3].astype(np.int32) @ np.array([65536, 256, 1], np.int32)).ravel()
    active = draft[..., 3].ravel() != 0
    valid = opaque[ys[:, None], xs] & active[footprint]
    if not valid.any():
        return

    # Sort compact (cell, RGB) keys once for the entire canvas. Ties keep the lower packed RGB.
    color_range = 1 << 24
    keys, counts = np.unique(footprint[valid] * color_range + swatches[ys[:, None], xs][valid],
                             return_counts=True)
    bins, colors = np.divmod(keys, color_range)
    starts = np.r_[0, np.flatnonzero(np.diff(bins)) + 1]
    cells = bins[starts]
    chosen = current.copy()
    present = np.logical_or.reduceat(colors == current[bins], starts)
    vote = counts * color_range + (color_range - 1 - colors)
    modal = color_range - 1 - np.maximum.reduceat(vote, starts) % color_range
    chosen[cells] = np.where(present, current[cells], modal)

    ends = np.r_[starts[1:], len(keys)]
    pair = ends - starts == 2
    if pair.any():
        first = starts[pair]
        pairs = cells[pair]
        y, x = np.divmod(pairs, cols)
        solid = counts[first] + counts[first + 1] == (bottom[y] - top[y]) * (right[x] - left[x])
        first, pairs = first[solid], pairs[solid]
        if first.size:
            palette, indices = np.unique(np.stack((colors[first], colors[first + 1])), return_inverse=True)
            light = pixel.oklab(unpack_colors(palette))[:, 0][indices.reshape(2, -1)]
            contrast = np.abs(light[0] - light[1]) >= .35
            first, pairs = first[contrast], pairs[contrast]
            lower = np.full(chosen.size, -1, np.int32)
            upper = lower.copy()
            select = counts[first] <= counts[first + 1]
            lower[pairs[select]] = colors[first[select]]
            select = counts[first] >= counts[first + 1]
            upper[pairs[select]] = colors[first[select] + 1]
            if first.size:
                source_y, source_x = np.arange(height), np.arange(width)
                row = np.searchsorted(bottom, source_y, side="right")
                col = np.searchsorted(right, source_x, side="right")
                covered = (source_y >= top[row])[:, None] & (source_x >= left[col])
                preserve_crossing_strokes(np.where(opaque & covered, swatches, -1),
                                          row[:, None] * cols + col, lower, upper, chosen)
    draft[..., :3] = unpack_colors(chosen).reshape(rows, cols, 3)


def hand_centres(cut, shape):
    """The middle of each hand found in the sheet cell, in source pixels. Pieces under one id are one hand."""
    masks = {}
    for region in cut.get("regions", []):
        if region["part"] != "hand":
            continue
        area = box_slice(region["box"], shape)
        mask = masks.setdefault(region["id"], np.zeros(shape, bool))
        inside = inside_outline(region.get("outline", []), area, shape)
        mask[area] |= inside if inside.any() else True
    return [(xs.mean() + .5, ys.mean() + .5) for ys, xs in map(np.nonzero, masks.values()) if len(ys)]


def sample_cell(spec, cut, mapped, owner, colors, grid, pitch, tw, th):
    rules = spec["rules"]
    character = spec["kind"] == "character"
    steady = spec.get("steady")
    moved = (0, 0)
    if steady is not None:
        draft, owner, moved = steady_cells.steady_cells(mapped, owner, colors, tw, th, cut.get("head"), steady.get("patch"), rules["steady"])
    else:
        # Preserve one-block details when each destination cell represents one grid block.
        native = grid["method"] == "grid" and all(abs(n / (target * pitch) - 1) <= rules["gridTolerance"]
                                                   for n, target in zip(mapped.shape[:2], (th, tw)))
        sampling = Image.Resampling.NEAREST if native else Image.Resampling.BOX
        reduced = np.array(Image.fromarray(mapped).resize((tw, th), sampling))
        if character:
            for row in (reduced[0], reduced[-1]):
                a = row[:, 3]
                if not a.max():
                    raise ValueError("본체의 끝이 사라졌습니다. 키를 높여 주세요.")
                a[a.argmax()] = max(pixel.ALPHA, a.max())
        draft = stage.map_palette(reduced, colors)
        if spec["draftMethod"] == "dominant":
            stage.apply_dominant_colors(mapped, draft)
        elif not native and mapped.shape[0] >= th and mapped.shape[1] >= tw and mapped.shape[:2] != (th, tw):
            keep_area_colors(mapped, draft)
    # Only wholly covered output cells may be edited. Other parts win ties.
    def coverage(area):
        part = Image.fromarray(area.astype(np.uint8)*255)
        return np.array(part.resize((tw, th), Image.Resampling.BOX))
    feet = []
    if not character and (owner == 2).any():
        unobstructed = coverage((owner == 0) | (owner == 2)) == 255
        for region in cut["regions"]:
            if region["part"] != "foot":
                continue
            area = box_slice(region["box"], owner.shape)
            foot = np.zeros_like(owner, bool)
            foot[area] = owner[area] == 2
            marked = coverage(foot)
            bottom = support_row(marked, draft, unobstructed)
            if bottom is None:
                continue
            columns = np.nonzero((marked == 255) & (draft[..., 3] > 0))[1]
            center = int(np.median(columns))
            if steady is not None and cut["grounded"] and bottom + 1 < th:
                # A sole can cross one cell past the trace's edge after sampling.
                near = slice(max(0, center - 1), center + 2)
                if np.count_nonzero((draft[bottom:bottom + 2, near, 3] > 0).all(axis=0)) >= 2:
                    bottom += 1
            feet.append((center, bottom))
    foot_y = max((row for _, row in feet), default=None)
    hands = [((cx - moved[1]) * tw / owner.shape[1], (cy - moved[0]) * th / owner.shape[0])
             for cx, cy in hand_centres(cut, owner.shape)]
    return draft, coverage, foot_y, (feet, hands, moved)


def fit_redraw(spec, target, mapped, step, sample):
    """Try sizes on the recovered source, before placement, feature checks and touch-up."""
    if "step" in target:  # Reuse the exact choice when filling a failed touch-up.
        return sample(target["step"]), target
    rules = spec["rules"]["redrawFit"]
    floor = target.get("floor", spec["groundY"])
    original = sample(step)
    draft, _, foot, _ = original
    record = dict(target, step=step, groundY=spec["groundY"])

    def defer(reason):
        return original, dict(record, warning="이웃 컷 보정 보류 · " + reason)

    if "area" in target:
        # A pose changes the height, not how much is painted: the area is held to the cuts beside it (W145).
        ratio = np.count_nonzero(draft[..., 3]) ** .5 / target["area"]
        if abs(ratio - 1) <= rules["areaTolerance"]:
            return original, record
        if not 1 / rules["areaReach"] <= ratio <= rules["areaReach"]:
            return defer("이웃 컷과 크기 차이가 너무 큽니다.")
        step = float(step * ratio)
        return sample(step), dict(record, step=step)
    rows, cols = np.nonzero(draft[..., 3])
    if foot is None or floor is None or int(rows.max()) - foot > rules["footTolerance"]:
        return defer("디딤발 위치를 확인해 주세요.")
    height = target["height"]
    resize = abs(int(rows.max() - rows.min()) + 1 - height) > rules["heightTolerance"]

    def fits(ys, xs, top):
        return xs.max() - xs.min() < spec["width"] and ys.min() + top >= 0 and ys.max() + top < spec["height"]

    base = spec["groundY"]
    if (not resize and base is not None and abs(base - floor) <= rules["footTolerance"]
            and fits(rows, cols, base - foot)):
        return original, record

    steps = [step]
    body = stage.source_body(mapped) if resize else None
    if resize and not body:
        return defer("몸의 크기를 확인해 주세요.")
    if body:
        side = round(len(mapped) * height / body[3])
        radius = rules["searchRadiusPx"]
        steps = [len(mapped) / n for n in range(side - radius, side + radius + 1) if 0 < n <= len(mapped)]
    best = None
    for scale in steps:
        trial = sample(scale) if resize else original
        image, _, sole, _ = trial
        if sole is None:
            continue
        ys, xs = np.nonzero(image[..., 3])
        if int(ys.max()) - sole > rules["footTolerance"]:
            continue
        if not fits(ys, xs, floor - sole):
            continue
        error = abs(int(ys.max() - ys.min()) + 1 - height)
        if error <= rules["heightTolerance"] and (best is None or error < best[0]):
            best = error, trial, scale
    if best is None:
        return defer("잘림 없이 키와 발 위치를 맞출 수 없습니다.")
    return best[1], dict(target, step=best[2], groundY=floor)


def above_head(body, regions, top):
    """W160: how many rows of the body rise above its head, and the warning when that is not sure.
    The head is what joins the one face mark upwards. A weapon beside it does not join it above the chin; one that
    does cannot be told from a horn or a hat, so it stays part of the head."""
    faces = [region["box"] for region in regions if region["part"] == "face"]
    area = box_slice(faces[0], body.shape) if len(faces) == 1 else None
    upper = body[:area[0].stop] if area else None
    if area is None or not upper[area].any():
        return 0, "머리를 찾지 못해 그림 전체 높이를 키에 맞췄습니다. 무기가 머리보다 높으면 몸이 작아집니다."
    labels, _ = label_components(upper)
    head = np.isin(labels, np.unique(labels[area][upper[area]]))
    rows, cols = (np.flatnonzero(head.any(axis)) for axis in (1, 0))
    rise = int(rows[0]) - top
    if rise > 0 and np.count_nonzero(upper[top:rows[0]].any(0)) >= np.ptp(cols) + 1:
        return 0, "머리보다 높은 부분이 머리보다 넓어 무기인지 알 수 없습니다. 그림 전체 높이를 키에 맞췄습니다."
    return max(0, rise), None


def render(spec, cell, cut, step, pitch, palette, folder, result, reference, accents):
    rules = spec["rules"]
    steady = spec.get("steady")
    image, grid = recover(cell, pitch if steady is None else 1, rules["gridContrast"])
    if grid["method"] == "grid" and not stage.source_body(image):
        image, grid = recover(cell, 1, rules["gridContrast"])
    colors = palette[0]
    mapped = steady_cells.map_steady(image, reference, colors, rules["steady"]) if steady is not None else stage.map_palette(image, colors)
    owner = apply_regions(image, mapped, cut, palette, rules)
    def sample(scale):
        tw, th = (max(1, round(n / scale)) for n in mapped.shape[1::-1])
        return sample_cell(spec, cut, mapped, owner, colors, grid, pitch, tw, th)

    floor = spec["groundY"]
    width, height = spec["width"], spec["height"]
    character = spec["kind"] == "character"
    if character:
        x, y, w, h = stage.source_body(mapped)
        source = dict(x=x, y=y, width=w, height=h)
        th = want = spec["characterHeight"]
        rise, unsure = above_head(mapped[..., 3] > 0, cut.get("regions", []), y)
        if unsure:
            result["warnings"].append(unsure)
        tall = round(h * want / (h - rise))
        wide = max(1, round(w * tall / h))
        if tall <= height - 2 and wide <= width - 2:
            th = tall
        elif tall > want:
            result["warnings"].append(f"무기 끝까지 키 {want}px에 맞춰 몸이 {round((h - rise) * want / h)}px입니다. "
                                      f"몸을 {want}px로 그리려면 캔버스 " + ", ".join(
                                          f"{name} {size + 2}px 이상" for name, size, room in
                                          (("세로가", tall, height), ("가로가", wide, width)) if size > room - 2) + "이어야 합니다.")
        tw = max(1, round(w * th / h))
        if tw > width - 2:
            raise ValueError("본체가 들어가지 않습니다. 캔버스를 넓히거나 키를 낮춰 주세요.")
        mapped, owner = mapped[y:y+h, x:x+w], owner[y:y+h, x:x+w]
        reduced = sample_cell(spec, cut, mapped, owner, colors, grid, pitch, tw, th)
    elif cut.get("redrawFit"):
        reduced, fit_record = fit_redraw(spec, cut["redrawFit"], mapped, step, sample)
        result["redrawFit"] = fit_record
        floor = fit_record["groundY"]
        if fit_record.get("warning"):
            result["warnings"].append(fit_record["warning"])
    else:
        reduced = sample(step)
    draft, coverage, foot_y, (feet, hands, moved) = reduced
    if steady is not None and not steady.get("patch"):
        steady["patch"] = steady_cells.first_head(steady_cells.cells_of(draft, colors), cut.get("head"))
    th, tw = draft.shape[:2]
    sy, sx = np.nonzero(draft[..., 3])
    if not len(sy):
        result["warnings"].append("축소한 그림이 비었습니다.")
        return
    x, y = (width-tw)//2, (height-th)//2
    if character:
        x = (width-int(sx.max()-sx.min()+1))//2-int(sx.min())
        y = height-th-1
        result["fit"] = dict(source=source,
                             result=dict(x=x+int(sx.min()), y=y, width=int(sx.max()-sx.min()+1), height=th))
    elif cut["grounded"] and floor is not None:
        if steady is not None and (foot_y is None or cut.get("bodyContact")):
            visible = draft[..., 3] > 0
            support = np.flatnonzero((visible[:, :-1] & visible[:, 1:]).any(axis=1))
            foot_y = int(support[-1] if support.size else sy.max())
            feet = []
        if foot_y is not None:
            y = floor - foot_y
        elif "height" not in (cut.get("redrawFit") or {}):
            if cut["cutId"] in spec.get("editCuts", []):
                y = floor - int(sy.max())
            result["warnings"].append("지지발 위치를 확인해 주세요.")
    if not character:
        # Stay as close to the requested position as the painted bounds allow.
        # Oversized cuts keep their clipping count so the caller can reject them.
        def fit(offset, coords, size):
            low, high = -int(coords.min()), size-1-int(coords.max())
            return min(high, max(low, offset)) if low <= high else offset
        wanted = x
        x, y = fit(x, sx, width), fit(y, sy, height)
        # Cells the canvas lacks on its worse side for the cut to stay where it was drawn.
        lack = max(0, -wanted-int(sx.min()), wanted+int(sx.max())-width+1)
        if lack:
            result["lack"] = lack
            result["pulled"] = x - wanted
    dx, dy = sx+x, sy+y
    inside = (dx >= 0) & (dy >= 0) & (dx < width) & (dy < height)
    locked = np.zeros((th, tw), bool)
    if not character and inside.all():
        motion_features(spec, cut.get("regions", []), reference, draft, colors,
                        coverage, image, (x, y), result, moved, locked)
        if accents:
            result["accentChecks"] = accent_checks(accents, cut, spec)
    canvas = np.zeros((height, width, 4), np.uint8)
    canvas[dy[inside], dx[inside]] = draft[sy[inside], sx[inside]]
    allowed = inside & ~locked[sy, sx] & (coverage(owner == 1)[sy, sx] == 255)
    path = folder / ("draft-%d.png" % cut["cell"])
    Image.fromarray(canvas).save(path)
    result.update(drawn=True, draft=str(path), grid=grid, x=x, y=y, clipped=int((~inside).sum()),
                  belowFloor=max(0, int(dy.max())-floor) if floor is not None else 0,
                  sizeOff=bool(abs((int(sy.max()-sy.min())+1)/(result["fit"]["result"]["height"] if character else spec["characterHeight"])-1) > rules["sizeTolerance"]),
                  allowed=(dy[allowed]*width+dx[allowed]).tolist())
    if not inside.all():
        result["over"] = [max(0, int(np.ptp(sx))+1-width), max(0, int(np.ptp(sy))+1-height)]
    if spec["kind"] == "motion":
        result["hands"] = [dict(x=round(cx+x, 2), y=round(cy+y, 2)) for cx, cy in hands]
    if foot_y is not None:
        result["footY"] = foot_y + y
        result["feet"] = [dict(x=cx+x, y=row+y) for cx, row in feet]


def pose_size_off(spec, source, results):
    """Model poses bend, and the drawing bends further than its model, so a cut's height is not its scale (W133).
    The painted area keeps it: a cut is off when its height and its area against the reference, or against
    the sheet's usual cut, are both off the same way. A body lying flat is as long as it stands tall.
    Stored lying cuts are 1.6 to 3.3 times as wide as tall, bent and lunging ones up to 1.47 (W145)."""
    limit = spec["rules"]["sizeTolerance"]
    base = np.count_nonzero(source[..., 3])
    drawn = []
    for result in results:
        if result["drawn"]:
            alpha = pixel.load_rgba(result["draft"])[..., 3]
            if alpha.any():
                height, width = (np.ptp(np.flatnonzero(alpha.any(axis))) + 1 for axis in (1, 0))
                drawn.append((result, (width if width > height * 1.5 else height) / spec["characterHeight"], (np.count_nonzero(alpha) / base) ** .5))
    usual = float(np.median([area for _, _, area in drawn])) if drawn else 1
    for result, height, area in drawn:
        result["sizeOff"] = any(min(height, scale) > 1 + limit or max(height, scale) < 1 - limit
                                for scale in (area, area / usual))


def process(spec, source, picture, folder):
    h, w = picture.shape[:2]
    rows, columns = spec["rows"], spec["columns"]
    # A saved sheet keeps the cells it was drawn with when the motion's canvas was widened after it.
    cell_step = w / columns / max(spec.get("sheetWidth", spec["width"]), spec["height"])
    cuts, cells, bodies, periods = [], [], [], []
    split = sheet_cells.split(picture, rows, columns, spec["cuts"], cell_step)
    for cell, cut, _, _ in split:
        cuts.append(cut)
        cells.append(cell)
        bodies.append(stage.source_body(cell))
        grid = pixel.detect_grid(cell, spec["characterHeight"])[1] if bodies[-1] else None
        periods.append(grid["blockSize"] if grid and grid["gridContrast"] >= spec["rules"]["gridContrast"] else [])
    strong = [s for sizes in periods for s in sizes]
    pitch = float(np.median(strong)) if strong else 1
    if spec["kind"] == "character" and not bodies[0]:
        raise ValueError("불투명한 본체가 없습니다.")
    step = scale_for(spec, source, bodies, cell_step)
    print("palette", flush=True)
    palette = choose_colors(spec, source, contacts(cuts, cells))
    first = (spec.get("steady") or {}).get("first")
    if first:
        spec["steady"]["patch"] = steady_cells.first_head(steady_cells.cells_of(pixel.load_rgba(first["path"]), palette[0]), first["head"])
    accents = reference_accents(source, palette[0]) if spec["kind"] == "motion" else []
    results = []
    for (cell, cut, joined, edge), body, sizes in zip(split, bodies, periods):
        result = dict(cutId=cut["cutId"], cell=cut["cell"], drawn=False, touches=False, sizeOff=False,
                      clipped=0, changed=0, reverted=0, warnings=[], allowed=[])
        results.append(result)
        if not body:
            result["warnings"].append("빈 칸입니다.")
            continue
        x, y, bw, bh = body
        result["touches"] = edge if edge is not None else x == 0 or y == 0 or x+bw == cell.shape[1] or y+bh == cell.shape[0]
        if joined:
            result["joined"] = True
        result["warnings"].extend("색 구분 어려움 · " + key for key in palette[3])
        aligned = sizes and all(abs(s/pitch - 1) <= spec["rules"]["gridTolerance"] for s in sizes)
        render(spec, cell, cut, step, pitch if aligned else 1, palette, folder, result, source, accents)
    if spec.get("steady") is not None:
        pose_size_off(spec, source, results)
    return dict(palette=palette[0], featureColors=palette[2], cuts=results, step=step, cellStep=cell_step)


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    spec = json.loads((folder / "picture-input.json").read_text())
    try:
        output = process(spec, pixel.load_rgba(spec["source"]["path"]), pixel.load_rgba(spec["picture"]), folder)
        (folder / "picture-output.json").write_text(json.dumps(output))
    except ValueError as error:
        sys.exit(str(error))
