"""W126: cells of a sheet drawn from the model. Every cut follows the drawn dots, and its head follows the first cut's."""
import numpy as np

import pixel
import stage


def used_colors(source, colors, least):
    """Palette rows painted on at least `least` cells of the reference picture."""
    painted = source[source[..., 3] >= pixel.ALPHA][:, :3].astype(int)
    counts = np.array([(painted == color).all(1).sum() for color in pixel.rgbs(colors)])
    return np.flatnonzero(counts >= least) if (counts >= least).any() else np.arange(len(colors))


def map_steady(image, source, colors, rules):
    """Nearest used colour, where a colour more vivid than the drawn one costs more."""
    allowed = used_colors(source, colors, rules["minCells"])
    rgb = pixel.rgbs(colors)[allowed].astype(np.uint8)
    lab = pixel.oklab(rgb)
    chroma = np.hypot(lab[:, 1], lab[:, 2])
    out = np.zeros_like(image)
    solid = image[..., 3] >= pixel.ALPHA
    drawn, inverse = np.unique(image[solid][:, :3], axis=0, return_inverse=True)
    choice = np.empty(len(drawn), int)
    for start in range(0, len(drawn), 16384):
        part = pixel.oklab(drawn[start:start + 16384])
        extra = np.maximum(0, chroma - np.hypot(part[:, 1], part[:, 2])[:, None] - rules["vividSlack"])
        cost = ((part[:, None] - lab) ** 2).sum(2) + rules["vividPenalty"] * extra ** 2
        choice[start:start + 16384] = cost.argmin(1)
    out[solid] = np.c_[rgb[choice[inverse.reshape(-1)]], np.full(solid.sum(), 255, np.uint8)]
    return out


def head_patch(cells, head):
    """The head's colours from its own top row, looked for around the expected box. None without a head there."""
    height, width = cells.shape
    left, right = max(0, round(head["x"] * width) - 1), min(width, round((head["x"] + head["width"]) * width) + 1)
    top, tall = round(head["y"] * height), max(1, round(head["height"] * height))
    rows = np.flatnonzero((cells[:, left:right] >= 0).sum(1) > 1)
    rows = rows[(rows >= top - tall // 2) & (rows < top + tall)]
    if not len(rows):
        return None
    return dict(cells=cells[rows[0]:rows[0] + tall, left:right], x=left, y=int(rows[0]))


def best_offset(cells, patch, at, reach):
    """Fewest differing cells as the patch moves around `at` → (difference, y, x)."""
    want = patch["cells"]
    tall, wide = want.shape
    field = np.pad(cells, reach + max(tall, wide), constant_values=-1)
    pad = reach + max(tall, wide)
    best = None
    for dy in range(-reach, reach + 1):
        for dx in range(-reach, reach + 1):
            y, x = at[0] + dy, at[1] + dx
            got = field[y + pad:y + pad + tall, x + pad:x + pad + wide]
            if got.shape != want.shape:
                continue
            key = (int((got != want).sum()), abs(dy) + abs(dx), y, x)
            if best is None or key < best:
                best = key
    return best and (best[0], best[2], best[3])


def steady_cells(mapped, owner, colors, tw, th, head, patch, rules):
    """The draft of one cut, `owner` moved with it and that move (dy, dx). `patch`: the first cut's head, or None for that cut."""
    height, width = mapped.shape[:2]
    rgb = pixel.rgbs(colors).astype(int)
    packed = mapped[..., :3].astype(int) @ [65536, 256, 1]
    names = rgb @ [65536, 256, 1]
    order = np.argsort(names)
    label = order[np.searchsorted(names[order], packed).clip(0, len(names) - 1)]
    label[mapped[..., 3] < pixel.ALPHA] = -1
    present = np.unique(label[label >= 0])
    top, bottom = stage.box_bounds(height, th)
    left, right = stage.box_bounds(width, tw)
    margin = int(np.ceil(max(height / th, width / tw) / 2)) + 1
    field = np.pad(label, margin, constant_values=-1)
    sums = np.zeros((len(present), field.shape[0] + 1, field.shape[1] + 1), np.int32)
    for i, color in enumerate(present):
        sums[i, 1:, 1:] = (field == color).cumsum(0).cumsum(1)
    area = ((bottom - top)[:, None] * (right - left))

    def count(dy, dx):
        t, b, l, r = top + margin + dy, bottom + margin + dy, left + margin + dx, right + margin + dx
        return sums[:, b][:, :, r] - sums[:, t][:, :, r] - sums[:, b][:, :, l] + sums[:, t][:, :, l]

    def vote(votes):
        cells = present[votes.argmax(0)]
        cells[votes.sum(0) * 2 < area] = -1
        return cells

    shifts = np.linspace(-.5, .5, rules["phases"])
    ys = sorted({round(s * height / th) for s in shifts}, key=abs)
    xs = sorted({round(s * width / tw) for s in shifts}, key=abs)
    follow = patch if head else None
    # The head moves as much as the model's head does.
    at = follow and (follow["y"] + round((head["y"] - follow["head"]["y"]) * th), follow["x"] + round((head["x"] - follow["head"]["x"]) * tw))
    best = None
    for dy in ys:
        for dx in xs:
            votes = count(dy, dx)
            cells = vote(votes)
            found = best_offset(cells, follow, at, rules["headReach"]) if follow else None
            # With no first head to follow, the least mixed cells are the drawn dots.
            score = (found[0] if found else 0, -int(votes.max(0).sum()))
            if best is None or score < best[0]:
                best = score, dy, dx, votes, cells, found
    _, dy, dx, votes, cells, found = best
    if found:
        want = np.full((th, tw), -1)
        rows, cols = np.nonzero(follow["cells"] >= 0)
        y, x = rows + found[1], cols + found[2]
        inside = (y >= 0) & (y < th) & (x >= 0) & (x < tw)
        want[y[inside], x[inside]] = follow["cells"][rows[inside], cols[inside]]
        for i, color in enumerate(present):
            keep = (want == color) & (cells >= 0) & (votes[i] >= rules["headKeep"] * votes.max(0))
            cells[keep] = color
    draft = np.zeros((th, tw, 4), np.uint8)
    draft[cells >= 0] = np.c_[rgb[cells[cells >= 0]], np.full((cells >= 0).sum(), 255)]
    moved = np.pad(owner, margin)[margin + dy:margin + dy + height, margin + dx:margin + dx + width]
    return draft, moved, (dy, dx)


def first_head(cells, head):
    patch = head_patch(cells, head) if head else None
    return patch and dict(patch, head=head)


def cells_of(picture, colors):
    """Palette rows of a finished picture; -1 where nothing is painted."""
    cells = np.full(picture.shape[:2], -1)
    for i, color in enumerate(pixel.rgbs(colors)):
        cells[(picture[..., 3] >= pixel.ALPHA) & (picture[..., :3] == color).all(2)] = i
    return cells
