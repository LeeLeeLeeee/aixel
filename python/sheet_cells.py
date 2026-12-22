"""W137: the cells of a drawn sheet. What a cut draws past its cell edge stays with that cut."""
import numpy as np

import pixel
from image_ops import label_components


def gap(a, b):
    """The distance between two pieces, each given as its outline's (y, x) pixels."""
    return min(float(((b - a[i:i + 256, None]) ** 2).sum(2).min()) for i in range(0, len(a), 256)) ** .5


def owners(opaque, tops, lefts, used, dot):
    """The cell each pixel belongs to, and the cells whose bodies are drawn into each other.
    None when everything stays in its own cell but for less than one output dot."""
    columns = len(lefts) - 1
    place = (np.searchsorted(tops, np.arange(opaque.shape[0]), side="right") - 1)[:, None] * columns + \
        np.searchsorted(lefts, np.arange(opaque.shape[1]), side="right") - 1
    labels, count = label_components(opaque, 8)
    cells = (len(tops) - 1) * columns
    areas = np.bincount(labels[opaque] * cells + place[opaque], minlength=count * cells).reshape(count, cells)
    home = areas.argmax(1)
    pieces = {cell: np.flatnonzero(home == cell) for cell in used}
    bodies = {cell: own[areas[own, cell].argmax()] for cell, own in pieces.items() if len(own)}
    # Half of the usual body is a second body, not a weapon that reached over.
    half = np.median([areas[body, cell] for cell, body in bodies.items()]) / 2 if bodies else 0
    padded = np.pad(opaque, 1)
    outline = opaque & ~(padded[:-2, 1:-1] & padded[2:, 1:-1] & padded[1:-1, :-2] & padded[1:-1, 2:])
    outlined = np.where(outline, labels, -1)
    owner, joined, moved = place.copy(), set(), False
    for piece in range(count):
        at = int(home[piece])
        crosses = (areas[piece] > 0).sum() > 1
        body = bodies.get(at) == piece
        if not crosses and (body or areas[piece].sum() <= pixel.SPECK_PX):
            continue
        points = np.argwhere(labels == piece)
        if crosses:
            y, x = divmod(at, columns)
            (top, left), (bottom, right) = points.min(0), points.max(0) + 1
            if max(tops[y] - top, bottom - tops[y + 1], lefts[x] - left, right - lefts[x + 1]) < dot:
                continue
            shared = {cell for cell in used if areas[piece, cell] >= half and
                      (cell == at or cell not in bodies or areas[bodies[cell], cell] < half)}
            if len(shared) > 1:
                joined |= shared
                continue
        target = at
        if not body and bodies:
            rim = np.argwhere(outlined == piece)
            gaps = {cell: gap(rim, np.argwhere(outlined == other)) for cell, other in bodies.items()}
            near = min(gaps, key=gaps.get)
            # A loose piece inside a cell is that cut's, unless it all but touches another cut's body.
            if crosses or gaps[near] <= dot:
                target = near
        if crosses or target != at:
            owner[tuple(points.T)] = target
            moved = True
    return (owner, joined) if moved or joined else None


def moved_box(box, frame):
    left, top, width, height = frame
    return dict(box, x=(box["x"] - left) / width, y=(box["y"] - top) / height, width=box["width"] / width, height=box["height"] / height)


def moved_cut(cut, frame):
    """The cut's places in the sheet cell, measured on the widened cell. A `sample` is on the reference picture."""
    left, top, width, height = frame
    cut = dict(cut)
    if cut.get("head"):
        cut["head"] = moved_box(cut["head"], frame)
    if cut.get("regions"):
        cut["regions"] = [{**region, **({"box": moved_box(region["box"], frame)} if "box" in region else {}),
                           **({"outline": [[(x - left) / width, (y - top) / height] for x, y in region["outline"]]} if "outline" in region else {})}
                          for region in cut["regions"]]
    return cut


def split(picture, rows, columns, cuts, dot):
    """Each cut's (cell, cut with its places on that cell, joined, edge). A cell grows evenly on both sides, so its middle
    stays where the sheet put it. `joined`: drawn into another cut's body, so the cell is as the sheet has it. `edge`:
    whether the drawing runs off the sheet, or None for a cell as it was, whose own edges tell."""
    height, width = picture.shape[:2]
    tops = [round(y * height / rows) for y in range(rows + 1)]
    lefts = [round(x * width / columns) for x in range(columns + 1)]
    opaque = picture[..., 3] >= pixel.ALPHA
    found = owners(opaque, tops, lefts, [cut["cell"] - 1 for cut in cuts], dot)
    result = []
    for cut in cuts:
        index = cut["cell"] - 1
        y, x = divmod(index, columns)
        area = np.s_[tops[y]:tops[y + 1], lefts[x]:lefts[x + 1]]
        cell = picture[area]
        if not found:
            result.append((cell, cut, False, None))
            continue
        owner, joined = found
        own = opaque & (owner == index)
        foreign = opaque[area] & ~own[area]
        ys, xs = np.nonzero(own)
        grow_y = max(0, tops[y] - ys.min(), ys.max() + 1 - tops[y + 1]) if len(ys) else 0
        grow_x = max(0, lefts[x] - xs.min(), xs.max() + 1 - lefts[x + 1]) if len(xs) else 0
        edge = None
        if foreign.any() or grow_y or grow_x:
            edge = bool(len(ys) and (ys.min() == 0 or xs.min() == 0 or ys.max() == height - 1 or xs.max() == width - 1))
            h, w = cell.shape[:2]
            wide = np.zeros((h + 2 * grow_y, w + 2 * grow_x, 4), np.uint8)
            wide[grow_y:grow_y + h, grow_x:grow_x + w] = np.where(foreign[..., None], 0, cell)
            wide[ys - tops[y] + grow_y, xs - lefts[x] + grow_x] = picture[ys, xs]
            cell = wide
            cut = moved_cut(cut, (-grow_x / w, -grow_y / h, wide.shape[1] / w, wide.shape[0] / h))
        result.append((cell, cut, index in joined, edge))
    return result
