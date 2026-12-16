"""Recover a pixel grid, retain small details, fit a character to its canvas."""
import numpy as np
from PIL import Image

from colour.colormath import oklab, rgbs
from pixel_components import N4, colour_keys, colour_pieces, components

ALPHA = 128
FIT_TOL = 16
SQUARE_TOL = 0.05     # x and y block sizes further apart than this are not one square grid
SPECK_PX = 2          # 8-connected pieces this small are dropped before placement
HEIGHT_TOL = 2        # px the figure may be taller than asked (soles to the top of the head)
FIT_MAX = 0.6         # larger reductions use area sampling instead of deleting rows
SHORT_MAX = 0.15      # shorter figures are enlarged when outside this tolerance
FINE_LO = 3.0         # px: the smallest block searched (image_gen draws 3.3 px blocks on a 208-cell-wide character)
THIN_SLACK = 2        # lines removed so far may run this far ahead of or behind an even schedule
SMALL_PIECE = 6       # a same-colour piece this small (eye, rivet, tusk) is detail the thinning keeps
GUARD_C = 0.045       # OKLab chroma below which a source colour is grey
GUARD_K, GUARD_MARGIN = 4.0, 0.02
GAP_DE = 0.1          # OKLab distance from the outline colour beyond which an edge pixel leaves the outer line open


def load_rgba(path):
    return np.array(Image.open(path).convert("RGBA"))


def edge_profile(a, axis):
    """Summed |colour+alpha| step between neighbours; index i = boundary between i and i+1."""
    op = a[..., 3] >= ALPHA
    c = np.concatenate([a[..., :3].astype(np.int32) * op[..., None], (op * 255)[..., None]], -1)
    d = np.abs(np.diff(c, axis=axis)).sum(-1)
    return d.sum(0 if axis == 1 else 1).astype(np.float64)


def spectral_periods(E, k=3, lo=4.0, hi=64.0):
    e = (E - E.mean()) * np.hanning(len(E))
    n = 1 << 16
    p = np.abs(np.fft.rfft(e, n)) ** 2
    f = np.fft.rfftfreq(n)
    idx = np.nonzero((f >= 1 / hi) & (f <= 1 / lo))[0]
    peaks = [i for i in idx if 0 < i < len(p) - 1 and p[i] >= p[i - 1] and p[i] >= p[i + 1]]
    peaks.sort(key=lambda i: (-p[i], i))
    out = []
    for i in peaks:
        s = 1 / f[i]
        if all(abs(s - t) / t > 0.03 for t in out):
            out.append(float(s))
        if len(out) == k:
            break
    # Sharp block boundaries have strong harmonics. Keep the longest strong peak too,
    # otherwise e.g. a 48px grid can contribute only its 3rd/6th/9th harmonics.
    strong = [i for i in peaks if p[i] >= p[peaks[0]] * .5] if peaks else []
    if strong:
        s = float(1 / f[min(strong)])
        if all(abs(s - t) / t > .03 for t in out):
            out.append(s)
    return out


def comb_offset(E, s):
    offs = np.arange(0, s, 0.25)
    k = np.arange(-1, int(len(E) / s) + 2)
    b = np.floor(offs[:, None] + k[None, :] * s + 0.5).astype(int)
    ok = (b >= 1) & (b <= len(E))
    g = np.where(ok, E[np.clip(b - 1, 0, len(E) - 1)], 0.0)
    r = g.sum(1) / np.maximum(ok.sum(1), 1)
    return float(offs[int(np.argmax(r))])


def block_index(n, s, o):
    i = np.floor((np.arange(n) + 0.5 - o) / s).astype(np.int64)
    return i - i.min()


def block_mode(a, sx, ox, sy, oy):
    """Mode colour per block -> (logical rgba, fit score)."""
    logical, fit, _ = _block_mode(a, sx, ox, sy, oy)
    return logical, fit


def mixed_blocks(a, sx, sy):
    """Blocks whose share of opaque pixels agreeing with the mode is below the grid threshold."""
    _, _, mixed = _block_mode(a, sx, 0, sy, 0, diagnose=True)
    return mixed


def _block_mode(a, sx, ox, sy, oy, *, source=None, final=None, diagnose=False):
    h, w = a.shape[:2]
    bx, by = block_index(w, sx, ox), block_index(h, sy, oy)
    nbx, nby = int(bx.max()) + 1, int(by.max()) + 1
    bid = (by[:, None] * nbx + bx[None, :]).ravel()
    rgb = a[..., :3].reshape(-1, 3).astype(np.int64)
    op = a[..., 3].ravel() >= ALPHA
    nblocks = nbx * nby
    total = np.bincount(bid, minlength=nblocks)
    nop = np.bincount(bid[op], minlength=nblocks)
    ob, oc = bid[op], rgb[op]
    key = (oc[:, 0] >> 3) * 1024 + (oc[:, 1] >> 3) * 32 + (oc[:, 2] >> 3)
    comb = ob * 32768 + key
    u, cnt = np.unique(comb, return_counts=True)
    ub = u // 32768
    order = np.lexsort((u, -cnt, ub))
    first = np.ones(len(order), bool)
    first[1:] = ub[order][1:] != ub[order][:-1]
    sel = order[first]
    mode_key = np.full(nblocks, -1, np.int64)
    mode_key[ub[sel]] = u[sel] % 32768
    in_mode = key == mode_key[ob]
    sums = np.zeros((nblocks, 3))
    for ch in range(3):
        sums[:, ch] = np.bincount(ob[in_mode], weights=oc[in_mode, ch], minlength=nblocks)
    cm = np.bincount(ob[in_mode], minlength=nblocks)
    mean = np.floor(sums / np.maximum(cm, 1)[:, None] + 0.5).astype(np.int64)
    agrees = np.abs(oc - mean[ob]).max(1) <= FIT_TOL
    fit = float(agrees.mean()) if len(oc) else 0.0
    alpha = (nop * 2 > total) & (cm > 0)
    logical = np.zeros((nby * nbx, 4), np.uint8)
    logical[alpha, :3] = mean[alpha]
    logical[alpha, 3] = 255
    reference = None
    if diagnose:
        matching = np.bincount(ob[agrees], minlength=nblocks)
        reference = (matching < nop * .85).reshape(nby, nbx)
    if source is not None:
        reference = final.copy().reshape(-1, 4)
        original = source[..., :3].reshape(-1, 3)[op].astype(np.int64)
        # A reported original must contribute to the winning mode and map to the final palette colour.
        matches = in_mode & alpha[ob] & (oc == reference[ob, :3]).all(1) & (original != oc).any(1)
        colors = (original[:, 0] << 16) | (original[:, 1] << 8) | original[:, 2]
        pairs, counts = np.unique((ob[matches] << 24) | colors[matches], return_counts=True)
        blocks = pairs >> 24
        by_frequency = np.lexsort((pairs, -counts, blocks))
        _, first = np.unique(blocks[by_frequency], return_index=True)
        chosen = pairs[by_frequency[first]]
        reference[chosen >> 24, :3] = (chosen[:, None] >> [16, 8, 0]) & 255
        reference = reference.reshape(final.shape)
    return logical.reshape(nby, nbx, 4), fit, reference


def trial(a, ex, ey, sx, sy):
    """Grid contrast of block sizes (sx, sy): fit on the comb offsets minus fit half a block off."""
    ox, oy = comb_offset(ex, sx), comb_offset(ey, sy)
    fit = block_mode(a, sx, ox, sy, oy)[1]
    half = block_mode(a, sx, (ox + sx / 2) % sx, sy, (oy + sy / 2) % sy)[1]
    return {"sx": sx, "sy": sy, "ox": ox, "oy": oy, "contrast": fit - half, "fit": fit}


def detect_grid(a, target_height=None):
    ex, ey = edge_profile(a, 1), edge_profile(a, 0)
    # Blocks of 3-4 px are searched apart and added: in the same search their peaks would push a real 4+ px grid out of
    # the top k (2026-11-22 spider on a 208-cell canvas: 3.3 px blocks were never tried and an 11.1 px grid won).
    cx = spectral_periods(ex) + [s for s in spectral_periods(ex, 2, FINE_LO, 4.0) if s < 4.0]
    cy = spectral_periods(ey) + [s for s in spectral_periods(ey, 2, FINE_LO, 4.0) if s < 4.0]
    # Integer periods also matter: FFT estimates drift on large blocks and transparent margins.
    sizes = {(sx, sy) for sx in cx for sy in cy
             if abs(sx - sy) <= SQUARE_TOL * min(sx, sy)}
    sizes |= {(s, s) for s in cx + cy}
    sizes |= {(float(round(s)), float(round(s))) for s in cx + cy if abs(s - round(s)) < .15}
    if not sizes:
        return a.copy(), {"blockSize": [1, 1], "squareSearch": False, "fitScore": 0,
                          "gridContrast": 0, "logicalSize": list(a.shape[1::-1]), "candidates": []}
    trials = [trial(a, ex, ey, sx, sy) for sx, sy in sorted(sizes)]
    for t in trials:
        # A half-period can fit almost as well as the real grid. Height is only a weak tie-breaker;
        # a strong regular grid still wins even when it needs substantial resizing afterwards.
        height = int(np.count_nonzero((a[..., 3] >= ALPHA).any(1)) / t["sy"] + .5)
        penalty = .025 * abs(np.log2(max(height, 1) / target_height)) if target_height else 0
        t["score"] = t["contrast"] - penalty
        t["height"] = height
    trials.sort(key=lambda t: (-round(t["score"], 9),
                               abs(t["sx"] - round(t["sx"])) + abs(t["sy"] - round(t["sy"])),
                               -t["sx"] - t["sy"]))
    best = trials[0]
    sx, sy = best["sx"], best["sy"]
    ref = []
    for dx in np.arange(-1, 1.01, 0.25):
        for dy in np.arange(-1, 1.01, 0.25):
            ox, oy = (best["ox"] + dx) % sx, (best["oy"] + dy) % sy
            ref.append((block_mode(a, sx, ox, sy, oy)[1], -abs(dx) - abs(dy), ox, oy))
    _, _, ox, oy = max(ref)
    logical, fit = block_mode(a, sx, ox, sy, oy)
    half = block_mode(a, sx, (ox + sx / 2) % sx, sy, (oy + sy / 2) % sy)[1]
    return logical, {"blockSize": [round(sx, 3), round(sy, 3)], "offset": [ox, oy], "squareSearch": sx == sy,
                     "fitScore": round(fit, 4), "gridContrast": round(fit - half, 4),
                     "logicalSize": [int(logical.shape[1]), int(logical.shape[0])],
                     "candidates": [{k: round(float(t[k]), 4) for k in ("sx", "sy", "ox", "oy", "contrast", "fit", "score", "height")}
                                    for t in trials[:5]]}


def to_palette(img, colors):
    """Each opaque pixel -> nearest palette colour (OKLab), with the grey guard. Alpha becomes 0/255."""
    pal = rgbs(colors)
    lab = oklab(pal)
    chroma = np.hypot(lab[:, 1], lab[:, 2])
    op = img[..., 3] >= ALPHA
    src = oklab(img[op][:, :3].astype(np.float64))
    grey = np.hypot(src[:, 1], src[:, 2])[:, None]
    d = ((src[:, None] - lab[None]) ** 2).sum(-1)
    d += GUARD_K * np.maximum(0, chroma[None] - grey - GUARD_MARGIN) ** 2 * (grey < GUARD_C)
    out = np.zeros_like(img)
    out[op, :3] = pal[np.argmin(d, 1)].astype(np.uint8)
    out[op, 3] = 255
    return out


def darkest(colors):
    rgb = rgbs(colors)
    return tuple(int(v) for v in rgb[np.argmin(rgb @ [0.299, 0.587, 0.114])])


def outline_gaps(img, line):
    """(y, x) of opaque pixels touching transparency or the image edge (4 sides) in a colour clearly lighter than the
    outline: the outer line is open there. The next-darkest colour (one ramp step) counts as outline, as in the
    approved squad goblins."""
    op = img[..., 3] > 0
    p = np.pad(op, 1)
    edge = op & ~(p[:-2, 1:-1] & p[2:, 1:-1] & p[1:-1, :-2] & p[1:-1, 2:])
    far = np.linalg.norm(oklab(img[..., :3].astype(np.float64)) - oklab(np.array(line, np.float64)), axis=-1) > GAP_DE
    ys, xs = np.nonzero(edge & far)
    return list(zip(ys.tolist(), xs.tolist()))


def drop_specks(fig):
    fig = fig.copy()
    for piece in components(fig[..., 3] > 0):
        if len(piece) <= SPECK_PX:
            for y, x in piece:
                fig[y, x] = 0
    return fig


def figure_height(fig):
    """Opaque rows from the top of the head to the soles, specks dropped."""
    rows = np.nonzero(drop_specks(fig)[..., 3].any(1))[0]
    return int(rows[-1] - rows[0] + 1) if len(rows) else 0


def line_costs(a, line):
    """Cost of deleting each row of a: 3 per cell that differs from the rows above and below (lost), 4 per cell of a
    small colour piece, 6 per outer-line gap the deletion opens (line = outline colour, None = no outline rule). The
    first and last rows are the silhouette and never chosen."""
    k = colour_keys(a)
    n, w = k.shape
    up = np.vstack([np.full((1, w), -1), k[:-1]])
    down = np.vstack([k[1:], np.full((1, w), -1)])
    lost = ((k != up) & (k != down) & (k >= 0)).sum(1)
    small = np.zeros(k.shape, int)
    for piece in colour_pieces(a, N4):
        if len(piece) <= SMALL_PIECE:
            small[tuple(np.array(piece).T)] = 1
    gaps = np.zeros(n)
    for i in range(n if line is not None else 0):
        lo, hi = max(0, i - 3), min(n, i + 4)
        win = a[lo:hi]
        gaps[i] = max(0, len(outline_gaps(np.delete(win, i - lo, 0), line)) - len(outline_gaps(win, line)))
    cost = 3.0 * lost + 4.0 * small.sum(1) + 6.0 * gaps
    cost[[0, -1]] = 1e9
    return cost


def choose_lines(cost, n, slack=THIN_SLACK):
    """The n lines to delete with the least total cost: never two side by side, and after every line the count deleted
    so far within slack of n spread evenly."""
    best = {(0, False): (0.0, ())}
    for i, c in enumerate(cost):
        ideal = (i + 1) * n / len(cost)
        nxt = {}
        for (r, prev), (total, path) in best.items():
            for cut in (False, True):
                if (cut and prev) or abs(r + cut - ideal) > slack or r + cut > n:
                    continue
                state, value = (r + cut, cut), (total + c * cut, path + (i,) if cut else path)
                if state not in nxt or value[0] < nxt[state][0]:
                    nxt[state] = value
        best = nxt
    return list(min(v for (r, _), v in best.items() if r == n)[1])


def shrink(fig, want, line, keep_width=False, keep_specks=False):
    """The figure cropped and thinned to want rows tall, columns in the same ratio."""
    if not keep_specks:
        fig = drop_specks(fig)
    ys, xs = np.nonzero(fig[..., 3])
    crop = fig[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    fh, fw = crop.shape[:2]
    crop = np.delete(crop, choose_lines(line_costs(crop, line), fh - want), 0).transpose(1, 0, 2)
    width = max(1 if keep_width else 0, round(fw * want / fh))
    return np.delete(crop, choose_lines(line_costs(crop, line), fw - width), 0).transpose(1, 0, 2)


def place(fig, canvas, ground_y, root_x, centre_x=None, *, center_bounds=False):
    """Figure on a transparent canvas: lowest row on ground_y, lower half's mean x on root_x. When that does not fit
    inside the 1 px transparent ring and centre_x is given: the lower half's mean x on centre_x, then the figure's
    middle on centre_x. Quarter bounds use the closest horizontal position inside the ring. None if none fits."""
    w, h = canvas
    fig = drop_specks(fig)
    ys, xs = np.nonzero(fig[..., 3])
    if len(ys) == 0:
        return None
    crop = fig[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    fh, fw = crop.shape[:2]
    y0 = ground_y - fh + 1
    if y0 < 1 or ground_y > h - 2:
        return None
    if center_bounds:
        starts = [max(1, min(w - fw - 1, round(root_x - fw / 2)))]
    else:
        low = np.nonzero(crop[fh // 2:, :, 3])[1]
        starts = [root_x - low.mean()] + ([centre_x - low.mean(), centre_x - fw / 2] if centre_x is not None else [])
    starts = [int(round(x)) for x in starts]
    x0 = next((x for x in starts if 1 <= x and x + fw <= w - 1), None)
    if x0 is None:
        return None
    out = np.zeros((h, w, 4), np.uint8)
    out[y0:y0 + fh, x0:x0 + fw] = crop
    return out


def off_palette(img, colors):
    pal = {tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) for c in colors}
    return sum(1 for p in img[img[..., 3] > 0][:, :3] if tuple(int(v) for v in p) not in pal)


def fits(img):
    """Nonempty drawing inside a 1 px transparent ring."""
    return bool(img[..., 3].any() and not (img[0, :, 3].any() or img[-1, :, 3].any()
                                         or img[:, 0, 3].any() or img[:, -1, 3].any()))


def resize_character(fig, want, line, method="area", *, exact=False):
    """Small corrections remove repeated lines; large ones resample without a DP deletion limit."""
    fig = drop_specks(fig)
    ys, xs = np.nonzero(fig[..., 3])
    if not len(ys):
        return fig, "empty"
    crop = fig[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    h, w = crop.shape[:2]
    if h == want or (not exact and want * (1 - SHORT_MAX) <= h <= want + HEIGHT_TOL):
        return fig, "unchanged"
    if want < h <= want * (1 + FIT_MAX):
        return shrink(fig, want, line, keep_width=exact), "line-removal"
    width = max(1, round(w * want / h))
    if h < want or method == "nearest":
        return np.array(Image.fromarray(crop).resize((width, want), Image.Resampling.NEAREST)), "nearest"
    return block_mode(crop, w / width, 0, h / want, 0)[0], "area"


def area_palette_source(fig, source, final):
    """Source colour per output cell, using the same crop and blocks as area resizing."""
    fig = drop_specks(fig)
    ys, xs = np.nonzero(fig[..., 3])
    bounds = np.s_[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    crop = fig[bounds]
    h, w = crop.shape[:2]
    height, width = final.shape[:2]
    return _block_mode(crop, w / width, 0, h / height, 0, source=source[bounds], final=final)[2]
