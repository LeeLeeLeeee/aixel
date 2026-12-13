"""Clean isolated dots, redundant outlines, specks and fragments while protecting accents."""
from collections import Counter

import numpy as np

import material
from pixel import N4, darkest, oklab, outline_gaps, to_palette
from pixel_components import N8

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
