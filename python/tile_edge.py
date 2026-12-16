"""W83 E1: the 경계 모양 of a 16-piece tileset, the same rules as `src/shared/tileEdgeShape.ts` pixel for pixel
(tests/unit/w83EdgeShape.test.ts compares them).

A piece number's bits are its corners: 왼위 1 · 오위 2 · 오아 4 · 왼아 8, 1 = the upper material there. The anchor
(고정점) is where the boundary crosses a piece side, in px from that side's upper-material corner, one value for all 16
pieces. The outer 1px ring is set from a side's two corners and the anchor only, so pieces that can touch share it;
구불거림 · 둥글기 · 삐져나옴 · 무늬 번호 bend the inside only. Diamond pieces (quarter) bend the inside of the face
(their u, v) and lock no ring.

`settings["edge"]` holds the values: anchor (px), wobble, round, jag (whole percent), seed, and optionally `brush`
(piece number as a string → one character a pixel: '.' computed, '1' upper, '0' lower)."""
import math

import numpy as np

M32 = 0xFFFFFFFF


def rng(seed):
    """mulberry32, as `edgeRng`."""
    state = seed & M32

    def imul(a, b):
        return (a * b) & M32

    def draw():
        nonlocal state
        state = (state + 0x6D2B79F5) & M32
        a = state
        t = imul(a ^ (a >> 15), a | 1)
        t = ((t + imul(t ^ (t >> 7), t | 61)) & M32) ^ t
        return ((t ^ (t >> 14)) & M32) / 4294967296
    return draw


def band_width(tile_size):
    return 2 if tile_size <= 16 else max(2, math.floor(tile_size * 3 / 32 + .5))


def lock_radius(tile_size):
    return min(4, tile_size / 8)


def corners(mask):
    return [1 if mask & bit else 0 for bit in (1, 2, 4, 8)]


def face(w, h, quarter):
    yy, xx = np.mgrid[:h, :w]
    fx, fy = (xx + .5) / w, (yy + .5) / h
    if quarter:
        return fx + fy - .5, fy - fx + .5
    return fx, fy


def side_rule(c0, c1, anchor, length):
    at = np.arange(length) + .5
    if c0 == c1:
        return np.full(length, bool(c0))
    return (at < anchor) if c0 else (at > length - anchor)


def base_weight(mask, U, V, values, width):
    tl, tr, br, bl = corners(mask)
    a = values["anchor"] / width

    def g(t, c0, c1):
        x = .5 if c0 == c1 else (a if c0 else 1 - a)
        return np.where(t < x, .5 * t / x, .5 + .5 * (t - x) / (1 - x))
    k = (1 - values["round"] / 100) * 14 + 1e-3

    def sh(t):
        return .5 + .5 * np.tanh((t - .5) * k) / math.tanh(.5 * k)
    u = (1 - V) * g(U, tl, tr) + V * g(U, bl, br)
    v = (1 - U) * g(V, tl, bl) + U * g(V, tr, br)
    us, vs = sh(u), sh(v)
    return tl * (1 - us) * (1 - vs) + tr * us * (1 - vs) + br * us * vs + bl * (1 - us) * vs


def envelope(w, h, U, V, quarter):
    if quarter:
        inner = (U > 0) & (U < 1) & (V > 0) & (V < 1)
    else:
        inner = np.zeros((h, w), bool)
        inner[1:-1, 1:-1] = True
    return np.where(inner, np.clip(16 * U * (1 - U) * V * (1 - V) * 1.6, 0, 1), 0)


def noise(mask, w, h, U, V, seed):
    draw = rng(seed * 100 + mask)

    def uniform(low, high):
        return low + (high - low) * draw()
    waves = []
    for _ in range(3):
        fx = uniform(.5, 1.8) * (-1 if draw() < .5 else 1)
        fy = uniform(.5, 1.8) * (-1 if draw() < .5 else 1)
        waves.append((fx, fy, uniform(.6, 1), uniform(0, 6.3)))
    n = np.zeros((h, w))
    for fx, fy, amp, phase in waves:
        n = n + amp * np.sin(2 * math.pi * (fx * U + fy * V) + phase)
    bw, bh = -(-w // 2), -(-h // 2)
    blocks = np.array([uniform(-1, 1) for _ in range(bw * bh)]).reshape(bh, bw)
    jag = np.zeros((h, w))
    for y in range(h):
        for x in range(w):
            take = x if draw() < .5 else (x - 1 + w) % w
            jag[y, x] = blocks[y >> 1, take >> 1]
    return n / 2, jag


def locked(mask, w, h, anchor, quarter):
    """Pixels the piece brush cannot change (`edgeLocked`)."""
    if mask in (0, 15):
        return np.ones((h, w), bool)
    if quarter:
        return np.zeros((h, w), bool)
    tl, tr, br, bl = corners(mask)
    r = lock_radius(w)
    yy, xx = np.mgrid[:h, :w]
    out = np.zeros((h, w), bool)
    out[0, :] = out[-1, :] = out[:, 0] = out[:, -1] = True
    for c0, c1, axis, fixed in ((tl, tr, "x", 0), (bl, br, "x", h - 1), (tl, bl, "y", 0), (tr, br, "y", w - 1)):
        if c0 == c1:
            continue
        length = w if axis == "x" else h
        at = anchor - .5 if c0 else length - anchor - .5
        px, py = (at, fixed) if axis == "x" else (fixed, at)
        out |= (xx - px) ** 2 + (yy - py) ** 2 <= r * r
    return out


def edge_shape(mask, w, h, quarter, values):
    """True where piece `mask`'s upper material belongs, by the 경계 모양 `values` (with their optional brush)."""
    if mask in (0, 15):
        return np.full((h, w), mask == 15)
    U, V = face(w, h, quarter)
    weight = base_weight(mask, U, V, values, w)
    env = envelope(w, h, U, V, quarter)
    wave, jag = noise(mask, w, h, U, V, values["seed"])
    near = np.exp(-(((weight - .5) / .15) ** 2))
    out = (weight + values["wobble"] / 100 * .3 * env * wave + values["jag"] / 100 * .2 * env * (jag * near)) > .5
    brush = (values.get("brush") or {}).get(str(mask))
    if brush and len(brush) == w * h:
        pixels = np.frombuffer(brush.encode("ascii"), np.uint8).reshape(h, w)
        set_ = (pixels != ord(".")) & ~locked(mask, w, h, values["anchor"], quarter)
        out = np.where(set_, pixels == ord("1"), out)
    if quarter:
        return out
    tl, tr, br, bl = corners(mask)
    a = values["anchor"]
    out[0, :] = side_rule(tl, tr, a, w)
    out[-1, :] = side_rule(bl, br, a, w)
    out[:, 0] = side_rule(tl, bl, a, h)
    out[:, -1] = side_rule(tr, br, a, h)
    return out


def edge_band(shape, k):
    """Raw band: `k` px each side of the boundary (4-neighbour growth, past the piece the same value)."""
    def grow(mask):
        out = mask.copy()
        for _ in range(k):
            pd = np.pad(out, 1, mode="edge")
            out = out | pd[:-2, 1:-1] | pd[2:, 1:-1] | pd[1:-1, :-2] | pd[1:-1, 2:]
        return out
    return (grow(shape) & ~shape) | (grow(~shape) & shape)


def edge_allowed_band(shape, k):
    """The final 허용 띠 excludes the shared outer rows and columns."""
    band = edge_band(shape, k)
    band[[0, -1], :] = False
    band[:, [0, -1]] = False
    return band


def edge_side_pixels(pixels, shape, side=None):
    """Paint side-view RGBA by the same integer rules as TypeScript edgeSidePixels."""
    if side is None:
        return pixels
    h, w = shape.shape
    out = pixels.copy()
    color = side["capColor"]
    cap = None if color is None else [int(color[i:i + 2], 16) for i in (1, 3, 5)]
    dark = (0x64, 0x31, 0x49)
    shade_depth = (side["drape"] + 24) // 25
    root_depth = min(shade_depth, band_width(w))
    far = 11

    def at(x, y):
        return int(shape[min(h - 1, max(0, y)), min(w - 1, max(0, x))])

    def distance(x, y, dx, dy):
        for d in range(1, 9):
            x += dx
            y += dy
            if not (0 <= x < w and 0 <= y < h):
                break
            if not shape[y, x]:
                return d
        return far

    for y in range(1, h - 1):
        for x in range(w):
            inner = 0 < x < w - 1
            if not shape[y, x]:
                root = (x * 37 + 11) % 100
                if not inner or root >= side["drape"]:
                    continue
                for d in range(1, min(y - 1, root_depth) + 1):
                    if not shape[y - d, x]:
                        continue
                    if d <= 1 + root % 3:
                        out[y, x] = (*dark, 255)
                    break
                continue
            up, down = distance(x, y, 0, -1), distance(x, y, 0, 1)
            left = distance(x, y, -1, 0) if inner else far
            right = distance(x, y, 1, 0) if inner else far
            across = min(left, right)
            near = min(up, down, across)
            if near == far:
                continue
            step = near - 1
            bx = x if near in (up, down) else x + (-step if left == near else step)
            by = y - step if up == near else y + step if down == near else y
            u = d = a = 0
            if inner:
                # Keep the same 5px finite differences and half-weight corners as TypeScript.
                for offset in range(-2, 3):
                    weight = 1 if abs(offset) == 2 else 2
                    vertical = at(bx + offset, by + 2) - at(bx + offset, by - 2)
                    u += weight * max(0, vertical)
                    d += weight * max(0, -vertical)
                    a += weight * abs(at(bx + 2, by + offset) - at(bx - 2, by + offset))
            if u + d + a == 0:
                u, d, a = int(up == near), int(down == near), int(across == near)
            top = 100 * u if up <= side["cap"] else 0
            bottom = side["drape"] * d if down <= shade_depth else 0
            flank = (100 - side["brightness"]) * a if across <= 2 else 0
            denominator = 100 * (u + d + a)
            for c in range(3):
                base = int(pixels[y, x, c])
                cover = base + (255 - base) // 4 if cap is None else cap[c]
                out[y, x, c] = (base * (denominator - top - bottom - flank)
                                + cover * top + dark[c] * bottom) // denominator
    return out
