"""Grid density, connected colours and outline checks for the character workflow."""
import numpy as np

from pixel_components import N4, colour_keys, colour_pieces
from colour.color_check import DUP_WARN, ISOLATED_WARN, isolated_pixels, outline_blocks
from colour.colormath import de2000, rgbs

DENSITY_LOW, DENSITY_HIGH = 0.85, 1.25   # recovered / asked height outside this: drawn too coarse or too fine
ISOLATED_MAX = 0.08                     # clusters: mouse 0.136, knight 0.211; bat 0.043, slime 0.011, rock 0.074
MEAN_MIN = 6                            # clusters: mouse 4.0, knight 2.7; bat 8.7, slime 25.9
MEAN_MIN_CELLS = 400                    # smaller pictures have small pieces anyway (rock: 108 cells, 4.3 per piece)
OUTLINE_MIX_MAX = 0.5                   # bat 0.555, slime 0.517; knight 0.452, mouse 0.216, rock 0
VALUE_SPAN_MIN = 0.4                    # bat 0.14-0.45; mouse 0.13-0.67, slime 0.16-0.82, knight, rock wider
THIN_MAX = 0.03                         # mouse whiskers and tail 0.016; a 1-cell sword blade 0.028
CLUMPS_MAX = ISOLATED_WARN              # B6 warns per part on any block; a whole picture gets B7's budget of 8
STRAYS_MAX = ISOLATED_WARN              # B7
CELLS_MAX = 40
LUMA = np.array([0.2126, 0.7152, 0.0722])


def line_key(line):
    """The outline colour as colour_keys gives it; -3 (no cell) without an outline rule."""
    return -3 if line is None else (line[0] << 16) | (line[1] << 8) | line[2]


def density(target, recovered):
    ratio = round(recovered / target, 2)
    return {"target": int(target), "recovered": int(recovered), "ratio": ratio,
            "warning": not DENSITY_LOW <= ratio <= DENSITY_HIGH}


def pattern_mask(shape, cells):
    if not cells:
        return None
    mask = np.zeros(shape, dtype=bool)
    for x, y in cells:
        if 0 <= y < shape[0] and 0 <= x < shape[1]:
            mask[y, x] = True
    return mask


def clusters(img, dither=None):
    """Connected colours and the mask of measured cells with no same-colour neighbour."""
    k = colour_keys(img)
    op = k >= 0
    measured = op if dither is None else op & ~dither
    n = int(measured.sum())
    if not n:
        return {"isolated": 0.0, "mean": 0.0, "warning": False, "mask": measured}
    p = np.pad(k, 1, constant_values=-2)
    h, w = k.shape
    same = np.zeros_like(op)
    for dy, dx in N4:
        same |= p[1 + dy:1 + dy + h, 1 + dx:1 + dx + w] == k
    mask = measured & ~same
    isolated = round(float(mask.sum() / n), 3)
    pieces = colour_pieces(img, N4)
    count = len(pieces) if dither is None else sum(any(measured[y, x] for y, x in piece) for piece in pieces)
    mean = round(n / count, 1)
    return {"isolated": isolated, "mean": mean, "mask": mask,
            "warning": isolated > ISOLATED_MAX or (n >= MEAN_MIN_CELLS and mean < MEAN_MIN)}


def outline_mix(img, line):
    """(outline-colour cells with all 4 neighbours opaque, all outline-colour cells)."""
    k = colour_keys(img)
    p = np.pad(k >= 0, 1)
    inside = p[:-2, 1:-1] & p[2:, 1:-1] & p[1:-1, :-2] & p[1:-1, 2:]
    o = k == line_key(line)
    return int((o & inside).sum()), int(o.sum())


def value_range(img, line):
    """5th and 95th percentile brightness (0-1) of the opaque non-outline cells, None when there are none."""
    k = colour_keys(img)
    cells = img[(k >= 0) & (k != line_key(line))][:, :3] / 255.0 @ LUMA
    if not len(cells):
        return None
    return round(float(np.percentile(cells, 5)), 2), round(float(np.percentile(cells, 95)), 2)


def thin_parts(img):
    """Share of opaque cells in no fully opaque 2x2 block."""
    op = img[..., 3] > 0
    if not op.any():
        return 0.0
    block = op[:-1, :-1] & op[1:, :-1] & op[:-1, 1:] & op[1:, 1:]
    kept = np.zeros_like(op)
    kept[:-1, :-1] |= block
    kept[1:, :-1] |= block
    kept[:-1, 1:] |= block
    kept[1:, 1:] |= block
    return round(float((op & ~kept).sum() / op.sum()), 3)


def cells_of(mask):
    """[[x, y], …] of a mask's cells, row by row, the first CELLS_MAX."""
    return [[int(x), int(y)] for y, x in np.argwhere(mask)[:CELLS_MAX]]


def clump_cells(img, line):
    """The top-left cell of every 2x2 block of the outline colour (B6), a mask."""
    return outline_blocks(colour_keys(img) == line_key(line))


def stray_cells(img, line, dither=None):
    """Non-outline cells whose 8 neighbours all have another colour (B7), a mask."""
    k = colour_keys(img)
    mask = isolated_pixels(k, k >= 0, line_key(line))
    return mask if dither is None else mask & ~dither


def near_colours(img):
    """(hex, hex, dE00) of the used colour pairs closer than DUP_WARN (A2)."""
    k = colour_keys(img)
    used = [f"#{c:06x}" for c in np.unique(k[k >= 0])]
    rgb = rgbs(used)
    de = de2000(rgb[:, None], rgb[None])
    return [(used[i], used[j], round(float(de[i, j]), 1)) for i in range(len(used)) for j in range(i + 1, len(used))
            if de[i, j] < DUP_WARN]
