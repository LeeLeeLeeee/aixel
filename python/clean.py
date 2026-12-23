"""Clean isolated dots, redundant outlines, specks and fragments while protecting accents."""
from collections import Counter

import numpy as np

import material
from image_ops import N4, N8, connected_components
from pixel import darkest, oklab, outline_gaps, rgbs, to_palette
from pixel_components import components

SPECK_PX = 4
FRAGMENT_PX = 2
FRAGMENT_SHARE = 0.5  # of the piece's opaque 4-neighbours outside it
SPECK_DE = 0.17       # one ramp step is about 0.08-0.16 in OKLab, two steps 0.22 or more
ACCENT_SHARE = 0.03


def cell_spans(cells):
    """Encode changed cells as comma-separated x, y, length triples in row order."""
    spans = []
    for y, x in sorted(cells):
        if spans and y == spans[-1][1] and x == spans[-1][0] + spans[-1][2]:
            spans[-1][2] += 1
        else:
            spans.append([x, y, 1])
    return ",".join(str(value) for span in spans for value in span)


def key(px):
    return tuple(int(v) for v in px[:3]) if px[3] else None


def neighbours(img, y, x, offsets):
    h, w = img.shape[:2]
    return [key(img[y + dy, x + dx]) if 0 <= y + dy < h and 0 <= x + dx < w else None for dy, dx in offsets]


def floating_dots(img):
    return [(y, x) for y, x in zip(*np.nonzero(img[..., 3])) if all(n is None for n in neighbours(img, y, x, N8))]


def is_outer(img, y, x, line):
    return key(img[y, x]) == line and None in neighbours(img, y, x, N8)


def inner_doubles(img, line):
    """(y, x, fill colour) of outline pixels lying between the outer line and the fill (outer line on one side, fill on
    the opposite side). A line running inward from the outer line, such as the gap between two feet, is not a double."""
    out = []
    for y, x in zip(*np.nonzero(img[..., 3])):
        if key(img[y, x]) != line or None in neighbours(img, y, x, N8):
            continue
        outer = [(dy, dx) for dy, dx in N4 if is_outer(img, y + dy, x + dx, line)]
        if not any(key(img[y - dy, x - dx]) not in (None, line) for dy, dx in outer):
            continue
        fill = [n for n in neighbours(img, y, x, N8) if n not in (None, line)]
        out.append((y, x, Counter(fill).most_common(1)[0][0]))
    return out


def stair_double(img, y, x, line):
    """Outer corner of an L of 1 px steps: two perpendicular outline neighbours whose lines stop there, transparent on
    the two other sides, the diagonal between the neighbours not outline."""
    h, w = img.shape[:2]

    def at(yy, xx):
        return key(img[yy, xx]) if 0 <= yy < h and 0 <= xx < w else None

    if at(y, x) != line:
        return False
    for vy in (-1, 1):
        for hx in (-1, 1):
            arms = at(y + vy, x) == line and at(y, x + hx) == line
            if not arms or at(y + vy, x + hx) == line:
                continue
            open_sides = at(y - vy, x) is None and at(y, x - hx) is None
            short = at(y + 2 * vy, x) != line and at(y, x + 2 * hx) != line
            if open_sides and short:
                return True
    return False


def specks(img, line, mats):
    """(pixels, new colour) for same-colour 8-connected patches of <= SPECK_PX close to the colour of the same material
    around them (mats: {(r, g, b): material})."""
    h, w = img.shape[:2]
    seen = np.zeros((h, w), bool)
    out = []
    for y0, x0 in zip(*np.nonzero(img[..., 3])):
        c = key(img[y0, x0])
        if seen[y0, x0] or c == line:
            continue
        stack, patch = [(y0, x0)], []
        seen[y0, x0] = True
        while stack:
            y, x = stack.pop()
            patch.append((y, x))
            for dy, dx in N8:
                yy, xx = y + dy, x + dx
                if 0 <= yy < h and 0 <= xx < w and not seen[yy, xx] and key(img[yy, xx]) == c:
                    seen[yy, xx] = True
                    stack.append((yy, xx))
        if len(patch) > SPECK_PX:
            continue
        # never the outline colour: a speck painted as outline makes a 2 px outline
        around = Counter(n for y, x in patch for n in neighbours(img, y, x, N4)
                         if n not in (None, c, line) and mats.get(n) == mats.get(c))
        if not around:
            continue
        sur = around.most_common(1)[0][0]
        if np.linalg.norm(oklab(np.array(c, float)) - oklab(np.array(sur, float))) <= SPECK_DE:
            out.append((patch, sur))
    return out


def fragments(img, keep, mats):
    """(pixels, new colour) for same-colour pieces of <= FRAGMENT_PX (8-connected) whose 4-neighbours mostly share one
    colour of the same material (mats: {(r, g, b): material}). keep: colours never changed nor painted."""
    h, w = img.shape[:2]
    seen = np.zeros((h, w), bool)
    out = []
    for y0, x0 in zip(*np.nonzero(img[..., 3])):
        c = key(img[y0, x0])
        if seen[y0, x0] or c in keep:
            continue
        stack, piece = [(y0, x0)], []
        seen[y0, x0] = True
        while stack:
            y, x = stack.pop()
            piece.append((y, x))
            for dy, dx in N8:
                yy, xx = y + dy, x + dx
                if 0 <= yy < h and 0 <= xx < w and not seen[yy, xx] and key(img[yy, xx]) == c:
                    seen[yy, xx] = True
                    stack.append((yy, xx))
        if len(piece) > FRAGMENT_PX:
            continue
        around = Counter(n for y, x in piece for n in neighbours(img, y, x, N4) if n not in (None, c))
        same = Counter({n: k for n, k in around.items() if n not in keep and mats.get(n) == mats.get(c)})
        if not same:
            continue
        sur, k = same.most_common(1)[0]
        if k >= FRAGMENT_SHARE * sum(around.values()):
            out.append((piece, sur))
    return out


def joins(img, y, x):
    """Painting (y, x) would join two pieces or fill a 1 px channel (the gap between the legs): opaque on two opposite
    sides, or its opaque 8-neighbours fall into more than one 8-connected group."""
    h, w = img.shape[:2]
    cells = {(dy, dx) for dy, dx in N8 if 0 <= y + dy < h and 0 <= x + dx < w and img[y + dy, x + dx, 3]}
    if {(-1, 0), (1, 0)} <= cells or {(0, -1), (0, 1)} <= cells:
        return True
    groups = 0
    while cells:
        groups += 1
        stack = [cells.pop()]
        while stack:
            cy, cx = stack.pop()
            near = {c for c in cells if abs(c[0] - cy) <= 1 and abs(c[1] - cx) <= 1}
            cells -= near
            stack += near
    return groups > 1


def close_outline(img, line, protected_cells=None):
    """(image, set of cells painted outside, set of cells painted inside): every gap in the outer line closed (rule 6)."""
    img = img.copy()
    h, w = img.shape[:2]
    rows = np.nonzero(img[..., 3].any(1))[0]
    outside, inside = set(), set()
    for y, x in outline_gaps(img, line):
        out = [(y + dy, x + dx) for dy, dx in N4 if not (0 <= y + dy < h and 0 <= x + dx < w) or not img[y + dy, x + dx, 3]]
        if not out:
            continue
        if all(1 <= yy < h - 1 and 1 <= xx < w - 1 and rows[0] <= yy <= rows[-1] and not joins(img, yy, xx) for yy, xx in out):
            for yy, xx in out:
                if protected_cells is not None and protected_cells[yy, xx]:
                    continue
                img[yy, xx] = (*line, 255)
                outside.add((yy, xx))
            continue
        if protected_cells is not None and protected_cells[y, x]:
            continue
        img[y, x] = (*line, 255)
        inside.add((y, x))
    return img, outside, inside


def clean(img, colors, outline, mats=None, texture=False, keep=(), protected_cells=None, skip=()):
    """(cleaned image, changed cells by rule). mats: {(r, g, b): material}, by default from the palette's hues (material.py).
    A rule reports cells that still differ from the input, except accents reports the cells it restores.
    keep: (r, g, b) colours the fragment pass never changes (꼭 남길 디테일).
    protected_cells: mask of touched cells to leave in place during sprite clean-up.
    skip: fixes to leave out because the asset turned their check off: "dots" keeps lone dots, outline closing included
    (떨어진 점), "outline" (외곽선 정리), "specks" (둘레와 색이 다른 칸), "fragments" (색 덩어리)."""
    changed_cells = {rule: set() for rule in ("dots", "outline", "stairs", "specks", "fragments", "accents", "closed", "closedInside")}
    if texture:
        return to_palette(img, colors), changed_cells
    mats = mats or material.by_colour(colors)
    src = img.copy()
    img = img.copy()
    if protected_cells is None:
        protected_cells = np.zeros(img.shape[:2], dtype=bool)
    if "dots" in skip:
        protected_cells = protected_cells.copy()
        for y, x in floating_dots(img):
            protected_cells[y, x] = True
    for y, x in floating_dots(img):
        if protected_cells[y, x]:
            continue
        img[y, x] = 0
        changed_cells["dots"].add((y, x))
    line = darkest(colors) if outline == "darkest" else None
    if line is not None and "outline" not in skip:
        for _ in range(3):
            found = [(y, x, fill) for y, x, fill in inner_doubles(img, line) if not protected_cells[y, x]]
            for y, x, fill in found:
                img[y, x] = (*fill, 255)
                changed_cells["outline"].add((y, x))
            if not found:
                break
        for y, x in zip(*np.nonzero(img[..., 3])):
            if not protected_cells[y, x] and stair_double(img, y, x, line):
                img[y, x] = 0
                changed_cells["stairs"].add((y, x))
    for patch, sur in ([] if "specks" in skip else specks(img, line, mats)):
        for y, x in patch:
            if protected_cells[y, x]:
                continue
            img[y, x] = (*sur, 255)
            changed_cells["specks"].add((y, x))
    used = Counter(key(p) for p in src[src[..., 3] > 0])
    rare = {c for c, k in used.items() if k <= ACCENT_SHARE * sum(used.values())}
    protected = {tuple(c) for c in keep} | rare | ({line} if line is not None else set())
    for _ in range(0 if "fragments" in skip else 2):
        found = fragments(img, protected, mats)
        for piece, sur in found:
            for y, x in piece:
                if protected_cells[y, x]:
                    continue
                img[y, x] = (*sur, 255)
                changed_cells["fragments"].add((y, x))
        if not found:
            break
    changed = (img != src).any(-1) & (img[..., 3] > 0) & (src[..., 3] > 0)
    for y, x in zip(*np.nonzero(changed)):
        if key(src[y, x]) in rare:
            img[y, x] = src[y, x]
            changed_cells["accents"].add((y, x))
    if line is not None and "outline" not in skip:
        img, changed_cells["closed"], changed_cells["closedInside"] = close_outline(img, line, protected_cells)
    changed = (img != src).any(-1)
    for rule, cells in changed_cells.items():
        if rule != "accents":
            changed_cells[rule] = {cell for cell in cells if changed[cell]}
    return img, changed_cells


def review_outline(img, colors, outline, skip):
    if outline != "darkest" or "outline" in skip:
        return None
    opaque = img[..., 3] > 0
    p = np.pad(opaque, 1)
    edge = opaque & ~(p[:-2, 1:-1] & p[2:, 1:-1] & p[1:-1, :-2] & p[1:-1, 2:])
    usage = Counter(key(px) for px in img[edge])
    palette = [tuple(map(int, rgb)) for rgb in rgbs(colors)]
    return max(palette, key=usage.__getitem__) if usage else None


def review_groups(patches):
    """Options that touch the same cell compete in one group. An option always changes its whole patch."""
    groups = {}
    owners = {}
    for index, patch in enumerate(patches):
        cells = patch[1]
        shared = sorted({owners[cell] for cell in cells if cell in owners})
        group = shared[0] if shared else index
        group_cells, options = groups.setdefault(group, (set(), []))
        for other in shared[1:]:
            other_cells, other_options = groups.pop(other)
            group_cells.update(other_cells)
            options.extend(other_options)
            owners.update(dict.fromkeys(other_cells, group))
        group_cells.update(cells)
        owners.update(dict.fromkeys(cells, group))
        options.append((index, patch))
    return groups.values()


def review_patches(img, line, mats, protected, skip, body_extremes, kept_colors):
    def patch(rule, cells, color=None, requires_outline=False):
        cells = tuple(sorted(cells))
        if any(protected[cell] or key(img[cell]) == color for cell in cells):
            return None
        if color is None and any(cell in body_extremes for cell in cells):
            return None
        if not requires_outline and rule != "dots" and any(key(img[cell]) == line for cell in cells):
            return None
        return rule, cells, color, requires_outline

    found = []
    if "dots" not in skip:
        found.extend(patch("dots", (cell,)) for cell in floating_dots(img))
    if line is not None:
        found.extend(patch("outline", ((y, x),), fill, True) for y, x, fill in inner_doubles(img, line))
        found.extend(patch("stairs", ((y, x),), requires_outline=True)
                     for y, x in zip(*np.nonzero(img[..., 3]))
                     if stair_double(img, y, x, line) and not joins(img, y, x))
    if "specks" not in skip:
        for cells, fill in specks(img, line, mats):
            found.append(patch("specks", cells, fill))
            original = key(img[cells[0]])
            around = Counter(n for y, x in cells for n in neighbours(img, y, x, N4)
                             if n not in (None, original, line, fill) and mats.get(n) == mats.get(original))
            for alternative, _ in around.most_common():
                if np.linalg.norm(oklab(np.array(original, float)) - oklab(np.array(alternative, float))) <= SPECK_DE:
                    found.append(patch("specks", cells, alternative))
                    break
    if "fragments" not in skip:
        found.extend(patch("fragments", cells, fill) for cells, fill in fragments(img, kept_colors, mats))
    if line is not None:
        gaps = np.zeros(img.shape[:2], dtype=bool)
        for cell in outline_gaps(img, line):
            if not protected[cell]:
                gaps[cell] = True
        found.extend(patch("closedInside", cells, line, True) for cells in connected_components(gaps, 4))
    return list(dict.fromkeys(candidate for candidate in found if candidate is not None))


def review(img, colors, outline, protected_cells, skip, select=None):
    """Build choices against one untouched raster and apply only edits from that plan."""
    opaque = img[..., 3] > 0
    pieces = components(opaque)
    body = max(pieces, key=len, default=[])
    bounds = np.asarray(body)
    extremes = set()
    if len(body):
        for axis in (0, 1):
            for edge in (bounds[:, axis].min(), bounds[:, axis].max()):
                cells = [tuple(cell) for cell in bounds[bounds[:, axis] == edge]]
                if len(cells) == 1:
                    extremes.add(cells[0])
    used = Counter(key(px) for px in img[opaque])
    rare_limit = ACCENT_SHARE * int(opaque.sum())
    rare = {c for c, n in used.items() if n <= rare_limit}
    protected = protected_cells.copy()
    for cell in zip(*np.nonzero(opaque)):
        if key(img[cell]) in rare:
            protected[cell] = True
    if "dots" in skip:
        for cell in floating_dots(img):
            protected[cell] = True
    line = review_outline(img, colors, outline, skip)
    kept_colors = rare | ({line} if line is not None else set())
    patches = review_patches(img, line, material.by_colour(colors), protected, skip, extremes, kept_colors)
    plan = {
        "schemaVersion": 1, "width": img.shape[1], "height": img.shape[0], "palette": colors,
        "protected": cell_spans(zip(*np.nonzero(protected))),
        "outline": {"color": hex_color(line), "darkest": hex_color(darkest(colors))} if line is not None else None,
        "manualGaps": cell_spans({
            (y + dy, x + dx) for y, x in outline_gaps(img, line) for dy, dx in N4
            if 0 <= y + dy < img.shape[0] and 0 <= x + dx < img.shape[1] and not opaque[y + dy, x + dx]
        }) if line is not None else "",
        "candidates": [],
    }
    choices = {}
    for index, (cells, options) in enumerate(review_groups(patches), 1):
        candidate_id = f"c{index}"
        serialized = []
        for number, (_, option) in enumerate(sorted(options), 1):
            rule, positions, color, needs_line = option
            option_id = f"o{number}"
            choices[candidate_id, option_id] = option
            serialized.append({"id": option_id, "rule": rule, "cells": cell_spans(positions),
                               "color": hex_color(color), "requiresOutline": needs_line})
        plan["candidates"].append({"id": candidate_id, "cells": cell_spans(cells), "options": serialized})

    out = img.copy()
    changed = {rule: set() for rule in ("dots", "outline", "stairs", "specks", "fragments", "accents", "closed", "closedInside")}
    if select is None:
        return plan, out, changed
    selected = select["options"]
    use_line = select["outline"]
    if not isinstance(selected, dict) or not isinstance(use_line, bool) or (use_line and line is None):
        raise ValueError("정리 선택을 읽을 수 없습니다.")
    for candidate, option_id in selected.items():
        option = choices.get((candidate, option_id))
        if option is None or (option[3] and not use_line):
            raise ValueError("이 판에서 적용할 수 없는 정리 선택입니다.")
        rule, cells, color, _ = option
        for cell in cells:
            out[cell] = (*color, 255) if color is not None else 0
        changed[rule].update(cells)
    erased = changed["dots"] | changed["stairs"]
    if erased:
        if not preserves_shape(out, body, pieces, erased):
            raise ValueError("고른 수정안이 본체 범위를 바꾸거나 조각을 끊습니다.")
    return plan, out, changed


def preserves_shape(out, body, pieces, erased):
    mask = out[..., 3] > 0
    remaining = [cell for cell in body if mask[cell]]
    if not remaining:
        return False
    original, kept = np.asarray(body), np.asarray(remaining)
    if not (np.array_equal(original.min(0), kept.min(0)) and np.array_equal(original.max(0), kept.max(0))):
        return False
    for piece in pieces:
        if len(piece) == 1 or erased.isdisjoint(piece):
            continue
        bounds = np.asarray(piece)
        y, x = bounds.min(0)
        h, w = bounds.max(0) - (y, x) + 1
        cropped = np.zeros((h, w), dtype=bool)
        for row, col in piece:
            cropped[row - y, col - x] = mask[row, col]
        if len(components(cropped)) != 1:
            return False
    return True


def hex_color(color):
    return "#%02x%02x%02x" % color if color is not None else None
