"""Draw the door frames of a W96 quarter 「상자 안」 wall set by rule (docs/contracts/w96-box-door.md, 「쿼터뷰」).

A quarter door frame stands in the cell of a straight wall piece and is drawn the way the wall is: a height field on the
cell's floor (`quarter_box_synthesis.plane`), projected with the same occlusion and light. The whole cell is the
opening, as the research's one-cell threshold is: the jambs are the neighbouring wall pieces' own ends (every piece
draws its end, and the frame draws none of the wall), so the frame meets every variant of the wall. The frame draws
the lit line down the jamb that shows and along the threshold by the room; a closed or locked door adds a leaf across
the whole cell, set back into the wall's band, its material lit apart from wall and floor. The open passage is left
clear, so the floor and what lies beyond show through it.

The atlas has one row per frame (`FRAMES`: the four screen sides high, then the front sides low) and one column per
state. A cell is T × 2T like a wall piece, with the wall's anchor. Pure functions, no files.
"""
from functools import lru_cache

import numpy as np
from PIL import Image

import box_door
import box_wall as box
import quarter_box_synthesis as q
from quarter_box_wall import RULES as WALL, geometry, positions, room_pieces

RULES = box_door.RULES["quarter"]
SIDES = box_door.SIDES
STATES = box_door.STATES
ROLE_OF = {side: role for role, side in WALL["exitSide"].items()}
BANKS = tuple(WALL["banks"])
# Rows of the atlas: every side at the full height, then the sides a room's 「앞벽 낮게」 lowers.
FRAMES = tuple((side, BANKS[0]) for side in SIDES) + tuple((side, BANKS[1]) for side in SIDES if ROLE_OF[side] in WALL["front"])
LABELS = {**box_door.LABELS, "doorPassage": "열린 문 통로 폭"}
# The floor beside a sample room's door cell tells the wall it stands in: floor to the south is a top wall.
ROLE_OF_FLOOR = {(0, 1): "top", (0, -1): "bottom", (1, 0): "left", (-1, 0): "right"}


def frame_name(side, bank):
    return f"{side} {'낮게' if bank == BANKS[1] else '높게'}"


def canvas(size, states):
    """(width, height) of the atlas: one T × 2T cell per state and frame."""
    return len(states) * size, len(FRAMES) * 2 * size


def parts(size):
    """The frame's measures in half-tile floor units (along the wall, across its band) and in pixels (heights)."""
    n = size // 2
    band = n * WALL["thickness"]
    dim = geometry(size)
    leaf_depth = max(.5, band * RULES["leaf"]["depth"])
    return {
        "n": n, "band": band, "recess": (band - leaf_depth) / 2,
        "high": dim["highHeight"], "low": dim["lowHeight"],
        "leaf": max(1, min(dim["highHeight"], box.whole(dim["highHeight"] * RULES["leaf"]["height"]))),
        "line": max(.5, band * RULES["line"]), "jambLine": max(.5, band * RULES["jambLine"]),
    }


def axes(role, n, u, v):
    """(along, across) of floor points for the straight wall `role`: along the wall from its first end, and across its
    band from the room's edge (0) toward the middle of the cell."""
    return {"top": (u, n - v), "bottom": (u, v), "left": (v, n - u), "right": (v, u)}[role]


def wall_height(size, bank):
    return parts(size)["low" if bank == BANKS[1] else "high"]


def heights(side, size, bank, state, u, v, walls=()):
    """The frame's height field: the leaf (closed, locked) across the cell, set back in the band, else 0. `walls`
    adds the neighbouring wall pieces at the wall's height: "ends" one floor unit of each beside the cell (the jambs
    they make), "through" the wall running on through the cell as if it had no door."""
    p = parts(size)
    role = ROLE_OF[side]
    n = p["n"]
    along, across = axes(role, n, u, v)
    band = (across > 0) & (across <= p["band"])
    cell = (0 <= along) & (along < n)
    high = wall_height(size, bank)
    field = np.zeros(np.shape(u), int)
    if state != "open":
        leaf = high if bank == BANKS[1] else p["leaf"]
        field = np.where(cell & (across > p["recess"]) & (across <= p["band"] - p["recess"]), leaf, field)
    if "ends" in walls:
        field = np.where(((-1 <= along) & (along < 0)) | ((n <= along) & (along < n + 1)), high, field)
    if "through" in walls:
        field = np.where((-1 <= along) & (along < n + 1), high, field)
    return np.where(band, field, 0).astype(int)


class Surface:
    """One projected picture: per pixel its band (`q.WEST` … `q.FOOT`, 0 = nothing), the floor point (u, v) and level
    z it shows, its texture coordinates and light."""

    def __init__(self, field, size, across, low):
        dim = geometry(size)
        high, n = dim["highHeight"], size // 2
        u, v = q.plane(size)
        levels = field(u, v)
        if low and n % 2 and dim["lowHeight"] == 1:
            # The same half-row sampling `q.projection` uses for one-pixel walls at alternate origins.
            shifted = field(u + .5, v + .5)
            extra = (levels == 0) & (shifted == 1)
            u, v = u.copy(), v.copy()
            u[extra] += .5
            v[extra] += .5
            levels[extra] = 1
        z = np.full((high + n, size), -1)
        for level in range(high):
            z[high - level:high - level + n][levels > level] = level
        y, x = np.indices(z.shape)
        row = np.clip(y - high + z, 0, n - 1)
        u, v, height = u[row, x], v[row, x], levels[row, x]
        du, dv = field(u + 1, v), field(u, v + 1)
        a, b = np.floor(u).astype(int), np.floor(v).astype(int)
        cap = z + 1 == height
        lip = ((du < height) & ((a < n - 1) | (not across))) | ((dv < height) & ((b < n - 1) | across))
        east = (dv <= z) & ((du > z) | across)
        light = q.LIGHT
        self.cap = cap & (z >= 0)
        self.along = np.where(np.where(cap, across, east), a, b)
        self.depth = np.where(cap, b if across else a, high - 1 - z)
        foot = z < np.maximum(1, box.half_up(height * light["footWidth"]))
        band = np.where(cap, np.where(lip, q.LIP, q.RIM), np.where(foot, q.FOOT, np.where(east, q.EAST, q.WEST)))
        band[z < 0] = 0
        self.band, self.z, self.u, self.v = band, z, u, v
        gain = np.choose(band, [0, light["west"], light["east"], light["rim"], light["lip"], light["foot"]])
        self.gain = gain * np.where((band == q.WEST) | (band == q.EAST),
                                    1 - light["falloff"] * (1 - (z + 1) / np.maximum(height, 1)) ** 2, 1)
        ends = ((self.along == 0) | (self.along == n - 1)) & (band != 0)
        self.join = ends

    def same_point(self, other):
        return (self.band > 0) & (other.band > 0) & (self.z == other.z) & (self.u == other.u) & (self.v == other.v)


@lru_cache(maxsize=96)
def wall_surface(role, size, bank):
    low = bank == BANKS[1]
    return Surface(lambda u, v: q.elevation(role, size, low, u, v), size, "top" in role or "bottom" in role, low)


@lru_cache(maxsize=192)
def door_surface(side, bank, size, state, walls=()):
    return Surface(lambda u, v: heights(side, size, bank, state, u, v, walls), size, ROLE_OF[side] in ("top", "bottom"),
                   bank == BANKS[1])


@lru_cache(maxsize=96)
def neighbour_cover(side, bank, size):
    """Pixels of a frame that a neighbouring wall piece of its wall covers wherever the room places the frame: the room
    rounds each cell's height once (`positions`), so a piece beside it sits a pixel higher or lower by the cell's
    place; a pixel counts only if a neighbour covers it either way."""
    role = ROLE_OF[side]
    wall = wall_surface(role, size, bank).band > 0
    cover = np.zeros(wall.shape, bool)
    for step in (-1, 1):
        both = np.ones(wall.shape, bool)
        for s in range(4):
            # The neighbour one cell along the wall: x along the grid for top and bottom walls, y for left and right.
            here = positions(size, 2, s, 0)["wall"] if role in ("top", "bottom") else positions(size, 2, 0, s)["wall"]
            there = positions(size, 2, s + step, 0)["wall"] if role in ("top", "bottom") else positions(size, 2, 0, s + step)["wall"]
            dx, dy = there[0] - here[0], there[1] - here[1]
            shifted = np.zeros(wall.shape, bool)
            h, w = wall.shape
            ys, xs = slice(max(0, dy), min(h, h + dy)), slice(max(0, dx), min(w, w + dx))
            shifted[ys, xs] = wall[max(0, -dy):min(h, h - dy), max(0, -dx):min(w, w - dx)]
            both &= shifted
        cover |= both
    return cover


@lru_cache(maxsize=96)
def regions(side, bank, size, state):
    """Boolean pictures of a frame's parts, from its geometry alone: `leaf`, `jamb` (the end of a neighbouring wall
    piece that shows into the opening), `jambLine` (its edge by the room), `threshold`, `line` (the threshold's lit edge
    by the room), `passage` (the rest of it), `lock` (plate) and `hole`, and `opaque`."""
    p = parts(size)
    n = p["n"]
    door = door_surface(side, bank, size, state)
    framed = door_surface(side, bank, size, state, ("ends",))
    through = door_surface(side, bank, size, state, ("through",))
    along, across = axes(ROLE_OF[side], n, framed.u, framed.v)
    drawn = door.band > 0
    leaf = drawn
    # A neighbour's end shows where the wall seen with its ends differs from the wall running on through the cell.
    jamb = (framed.band > 0) & ~framed.cap & ((along < 0) | (along >= n)) & ~drawn
    jamb &= ~(through.same_point(framed) & (through.band == framed.band))
    # Drawn only where a neighbouring piece's end really stands, however the room rounds the cells' places.
    jamb &= neighbour_cover(side, bank, size)
    # The lit line runs down that end at its edge nearest the room, as far as it shows.
    nearest = across[jamb].min() if jamb.any() else 0
    jamb_line = jamb & (across <= nearest + p["jambLine"])
    # The flat threshold under the opening, where no surface stands in front of it.
    high = p["high"]
    fu, fv = q.plane(size)
    f_along, f_across = axes(ROLE_OF[side], n, fu, fv)
    floor = (0 <= fu) & (fu < n) & (0 <= fv) & (fv < n) & (f_across > 0) & (f_across <= p["band"])
    threshold = np.zeros(drawn.shape, bool)
    threshold[high:high + n] = floor
    threshold &= framed.band == 0
    # The lit line is the threshold's edge nearest the room, as far as the threshold shows.
    edge = np.full(drawn.shape, np.inf)
    edge[high:high + n] = f_across
    nearest = edge[threshold].min() if threshold.any() else 0
    line = threshold & (edge <= nearest + p["line"])
    lock = np.zeros(drawn.shape, bool)
    hole = np.zeros(drawn.shape, bool)
    if state == "locked":
        # The lock plate sits in the middle of the leaf's front, or of its top when the front is too low (a low door),
        # a share of that face's width so it reads at every size.
        lock_rules = RULES["lock"]
        face = leaf & ~door.cap
        ys, xs = np.nonzero(face)
        plate = max(2, box.whole((xs.max() - xs.min() + 1) * lock_rules["plate"])) if len(xs) else 2
        place = face if len(ys) and ys.max() - ys.min() + 1 >= plate + 2 else leaf & door.cap
        ys, xs = np.nonzero(place)
        if len(ys):
            plate = max(2, box.whole(min(xs.max() - xs.min() + 1, ys.max() - ys.min() + 1) * lock_rules["plate"]))
            hole_size = max(1, min(plate - 1, box.whole(plate * lock_rules["hole"])))
            cy, cx = (ys.min() + ys.max() + 1) // 2, (xs.min() + xs.max() + 1) // 2
            top, left = cy - plate // 2, cx - plate // 2
            lock[top:top + plate, left:left + plate] = True
            lock &= place
            # Where the face clips the plate, it is at least the two face pixels nearest its middle, and the hole the
            # nearest of them: a small low door keeps both its plate and its hole.
            middle = lambda yy, xx: (yy + .5 - (top + plate / 2)) ** 2 + (xx + .5 - (left + plate / 2)) ** 2
            if lock.sum() < 2:
                py, px = np.nonzero(place)
                for k in np.argsort(middle(py, px), kind="stable")[:2]:
                    lock[py[k], px[k]] = True
            inner = (plate - hole_size) // 2
            hole[top + inner:top + inner + hole_size, left + inner:left + inner + hole_size] = True
            hole &= lock
            if not hole.any() or not (lock & ~hole).any():
                ly, lx = np.nonzero(lock)
                k = np.argsort(middle(ly, lx), kind="stable")[0]
                hole[:] = False
                hole[ly[k], lx[k]] = True
    # The passage is left clear, so the floor and whatever lies beyond show through it; only the lit lines are drawn.
    return {"leaf": leaf, "jamb": jamb, "jambLine": jamb_line, "threshold": threshold, "line": line,
            "passage": threshold & ~line, "lock": lock & ~hole, "hole": hole, "opaque": drawn | line | jamb_line}


def alpha(size, states):
    """The opaque pixels every frame of the atlas must have: its own outline, nothing outside."""
    width, height = canvas(size, states)
    mask = np.zeros((height, width), bool)
    for row, (side, bank) in enumerate(FRAMES):
        for column, state in enumerate(states):
            mask[row * 2 * size:(row + 1) * 2 * size, column * size:(column + 1) * size] = regions(side, bank, size, state)["opaque"]
    return mask


def wall_count(atlas, size):
    """How many variants the wall set's atlas has (both banks, 12 columns of T × 2T)."""
    return atlas.shape[0] // (2 * size * len(BANKS))


def wall_piece(atlas, size, role, bank, variant=0):
    count = wall_count(atlas, size)
    column, row = box.ROLES.index(role), BANKS.index(bank) * count + variant
    return np.asarray(atlas)[row * 2 * size:(row + 1) * 2 * size, column * size:(column + 1) * size]


class WallColours:
    """The finished wall set's colours by surface: the commonest colour of each band at each level over every piece
    and variant of a bank, and of each band over both banks."""

    def __init__(self, atlas, size):
        self.atlas, self.size = np.asarray(atlas), size
        count = wall_count(self.atlas, size)
        found = {}
        for bank in BANKS:
            for role in box.ROLES:
                surface = wall_surface(role, size, bank)
                for variant in range(count):
                    tile = wall_piece(self.atlas, size, role, bank, variant)
                    for band in (q.WEST, q.EAST, q.RIM, q.LIP, q.FOOT):
                        mask = (surface.band == band) & (tile[..., 3] == 255)
                        for level in np.unique(surface.z[mask]):
                            found.setdefault((bank, band, int(level)), []).append(tile[mask & (surface.z == level), :3])
                        found.setdefault((None, band, None), []).append(tile[mask, :3])
        self.common = {key: box_door.most_common(np.concatenate(values)) for key, values in found.items()
                       if sum(len(v) for v in values)}

    def of(self, bank, band, level):
        for key in ((bank, band, level), (None, band, None), (None, q.FOOT, None)):
            if key in self.common:
                return self.common[key]
        return np.zeros(3, np.uint8)

    def mean(self, role, bank):
        """Mean brightness of the straight piece `role` of `bank` over every variant: what its frame's leaf stands apart from."""
        count = wall_count(self.atlas, self.size)
        tiles = [wall_piece(self.atlas, self.size, role, bank, variant) for variant in range(count)]
        return float(np.mean([(tile[tile[..., 3] == 255, :3] @ box.LUMA).mean() for tile in tiles]))


def lighting(atlas, size, floor=None):
    """From the wall set and its floor alone: `leaf` is the one gain over the wall pieces' brightness that sets each
    closed leaf `leaf.apart` from its wall piece and from the floor (`box_door.leaf_gain_apart`), so the leaves keep
    their walls' order; `line` is per frame the lit lines' brightness, `lines.over` above the brightest of the floor,
    the wall's rim and its piece."""
    colours = WallColours(atlas, size)
    ground = box_door.floor_light(floor, size)
    walls = {frame: max(colours.mean(ROLE_OF[frame[0]], frame[1]), 1) for frame in FRAMES}
    gain = box_door.leaf_gain_apart(list(walls.values()), ground, box_door.RULES["leaf"]["apart"])
    rim = box_door.luma(colours.of(None, q.RIM, None))
    line = {frame: max(ground, rim, walls[frame]) + box_door.RULES["lines"]["over"] for frame in FRAMES}
    return {"leaf": gain, "line": line, "walls": walls, "floor": ground, "colours": colours}


def frame(atlas, size, leaf, side, bank, state, light):
    """One door frame, RGBA T × 2T. `atlas` is the wall set's finished walls.png, `leaf` the door leaf's material
    sample (`box_door.leaf_sample`) or None, `light` the set's `lighting`."""
    role = ROLE_OF[side]
    colours = light["colours"]
    door = door_surface(side, bank, size, state)
    wall = wall_surface(role, size, bank)
    tile = wall_piece(atlas, size, role, bank)
    part = regions(side, bank, size, state)
    out = np.zeros((*door.band.shape, 4), np.uint8)
    # Every pixel showing the wall's own point of the same surface (and the wall's end columns, always) is the wall's.
    same = wall.same_point(door) & ((wall.band == door.band) | wall.join)
    for band in (q.WEST, q.EAST, q.RIM, q.LIP, q.FOOT):
        for level in np.unique(door.z[(door.band == band) & ~same]):
            out[(door.band == band) & ~same & (door.z == level), :3] = colours.of(bank, band, int(level))
    out[same, :3] = tile[same, :3]
    bright = box_door.raised(colours.of(None, q.LIP, None), light["line"][side, bank])
    foot = colours.of(None, q.FOOT, None)
    out[part["jambLine"], :3] = bright
    out[part["line"], :3] = bright
    if state != "open" and leaf is not None:
        mask = part["leaf"]
        texel = leaf[door.depth[mask] % len(leaf), (door.along[mask] * 2 + door.cap[mask]) % leaf.shape[1], :3]
        lit = box.scaled(texel.astype(float), door.gain[mask])
        target = light["leaf"] * light["walls"][side, bank]
        # Pixels held at white take no more light, so the rest are raised again until the leaf's mean is the target.
        for _ in range(4):
            lit = box.scaled(lit, np.full(len(lit), target / max(float((np.clip(lit, 0, 255) @ box.LUMA).mean()), 1)))
        out[mask, :3] = np.clip(box.half_up(lit), 0, 255)
    # The plate takes whichever of the lit line and the wall's foot stands further from the leaf, the hole the other.
    leaf_light = mean_light(out, part["leaf"] & ~part["lock"] & ~part["hole"])
    plate, hole = (foot, bright) if abs(box_door.luma(foot) - leaf_light) > abs(box_door.luma(bright) - leaf_light) else (bright, foot)
    out[part["lock"], :3] = plate
    out[part["hole"], :3] = hole
    out[..., 3] = part["opaque"] * 255
    out[~part["opaque"], :3] = 0
    return out


def compose(atlas, leaf, size, states=STATES, floor=None):
    """{(side, bank): {state: frame}} for every frame and the given states."""
    light = lighting(atlas, size, floor)
    return {key: {state: frame(atlas, size, leaf, *key, state, light) for state in states} for key in FRAMES}


def to_atlas(doors, states=STATES):
    return np.concatenate([np.concatenate([doors[key][state] for state in states], axis=1) for key in FRAMES])


def from_atlas(picture, size, states=STATES):
    picture = np.asarray(picture)
    return {key: {state: picture[row * 2 * size:(row + 1) * 2 * size, column * size:(column + 1) * size]
                  for column, state in enumerate(states)} for row, key in enumerate(FRAMES)}


def scene(atlas, picture, size, side, bank):
    """The frame `picture` between the two straight wall pieces beside it, as a room draws them (RGBA), and the
    frame's top-left in it."""
    role = ROLE_OF[side]
    cells = [(i, 0) for i in range(3)] if role in ("top", "bottom") else [(0, i) for i in range(3)]
    rows = 1 + max(y for _, y in cells)
    n, high = size // 2, geometry(size)["highHeight"]
    out = Image.new("RGBA", (4 * size, high + 3 * size))
    tile = Image.fromarray(np.ascontiguousarray(wall_piece(atlas, size, role, bank)))
    at = None
    for k, (x, y) in enumerate(sorted(cells, key=sum)):
        px, py = positions(size, rows, x, y)["wall"]
        place = (px, py + high)
        if k == 1:
            at = place
            out.alpha_composite(Image.fromarray(np.ascontiguousarray(picture)), place)
        else:
            out.alpha_composite(tile, place)
    return np.asarray(out), at


def passage_width(atlas, frames, size, side, bank):
    """How wide the open passage shows between its wall pieces, as a share of the cell's width along the wall
    (T/2 pixels): the pixels across where a full-height closed leaf would stand (the doorway a figure walks
    through, the same for a lowered wall) that show clear or the threshold's line, row by row, the median over its rows."""
    leaf = regions(side, BANKS[0], size, "closed")["leaf"]
    picture, (x, y) = scene(atlas, frames["open"], size, side, bank)
    clear = (picture[y:y + 2 * size, x:x + size, 3] == 0) | regions(side, bank, size, "open")["line"]
    widths = [int((clear[row] & leaf[row]).sum()) for row in range(leaf.shape[0]) if leaf[row].any()]
    return float(np.median(widths)) / (size / 2) if widths else 0.


def distance(a, b):
    """How far two colours are apart: the sum of their channels' differences."""
    return np.abs(np.asarray(a, float) - np.asarray(b, float)).sum(axis=-1)


def apart(a, b):
    """Pixels two pictures show differently: one clear and the other not, or colours `quarter.stateApart` apart."""
    return ((a[..., 3] > 0) != (b[..., 3] > 0)) | (distance(a[..., :3], b[..., :3]) >= RULES["stateApart"])


def mean_light(picture, mask):
    return float((picture[mask, :3].astype(float) @ box.LUMA).mean()) if mask.any() else 0.


def checks(doors, atlas, size, floor=None):
    """05's rows on the finished frames, as `box_door.checks` reads a top-down set: the ends meet the wall, the closed
    leaves keep the walls' order of light and stand apart from wall and floor, an open door's lit lines stand above
    its passage and the floor, and the states differ only in the opening."""
    rows = []
    widths = {key: passage_width(atlas, frames, size, *key) for key, frames in doors.items() if {"open", "closed"} <= set(frames)}
    if widths:
        need = RULES["passage"]
        rows.append({"id": "doorPassage", "ok": min(widths.values()) >= need, "detail": "열린 문 통로 폭(칸 폭 대비) "
                     + ", ".join(f"{frame_name(*key)} {value:.2f}" for key, value in widths.items()) + f" (최소 {need})"})
    colours = WallColours(atlas, size)
    ground = box_door.floor_light(floor, size)
    walls = {key: colours.mean(ROLE_OF[key[0]], key[1]) for key in doors}
    leaves = {key: mean_light(frames["closed"], regions(*key, size, "closed")["leaf"]) for key, frames in doors.items() if "closed" in frames}
    if len(leaves) == len(FRAMES):
        share = {key: leaves[key] / max(walls[key], 1) for key in leaves}
        spread = max(share.values()) / max(min(share.values()), 1e-6)
        tie = 1 + box_door.RULES["checks"]["spread"]
        # The leaves keep the order of their walls wherever two walls differ by more than the spread allowed.
        flipped = [f"{frame_name(*a)}·{frame_name(*b)}" for a in leaves for b in leaves
                   if walls[a] > walls[b] * tie and leaves[a] <= leaves[b]]
        rows.append({"id": "doorLight", "ok": not flipped and spread <= tie, "detail": "닫힌 문짝 밝기(벽) " + ", ".join(
            f"{frame_name(*key)} {leaves[key]:.1f}({walls[key]:.1f})" for key in leaves)
            + f" · 벽 대비 차이 {(spread - 1) * 100:.0f}% (최대 {box_door.RULES['checks']['spread'] * 100:.0f}%)"
            + (" · 순서가 바뀐 문 " + box.named(flipped) if flipped else "")})
    if leaves:
        need = box_door.RULES["checks"]["leafApart"]
        gaps = {key: min(abs(value - walls[key]), abs(value - ground)) for key, value in leaves.items()}
        rows.append({"id": "doorLeaf", "ok": min(gaps.values()) >= need, "detail": f"닫힌 문짝과 벽·바닥(바닥 {ground:.0f}) 밝기 차 "
                     + ", ".join(f"{frame_name(*key)} {gaps[key]:.0f}" for key in leaves) + f" (최소 {need})"})
    lines = {}
    for key, frames in doors.items():
        if "open" not in frames:
            continue
        part = regions(*key, size, "open")
        picture = frames["open"]
        # A part too small to show at this size (a low jamb shows no end) is left out of the comparison.
        shown = {name: mean_light(picture, part[name]) if part[name].any() else None for name in ("line", "jambLine")}
        lines[key] = (shown["line"], shown["jambLine"])
    if lines:
        need = box_door.RULES["checks"]["lineApart"]
        # The passage is clear, so the lines stand above the floor seen through it; a threshold drawn with no lit line
        # at all fails the row outright.
        gaps = {key: -255. if line is None else min([line - ground] + ([jamb - ground] if jamb is not None else []))
                for key, (line, jamb) in lines.items()}
        rows.append({"id": "doorLines", "ok": min(gaps.values()) >= need, "detail": "열린 문 밝은 줄(문턱·문설주) − 바닥 "
                     + ", ".join(f"{frame_name(*key)} {gaps[key]:.0f}" for key in lines) + f" (최소 {need})"})
    changed, alike, unlocked = [], [], []
    limit = box_door.RULES["checks"]["states"]
    for key, frames in doors.items():
        names = list(frames)
        parts_of = {state: regions(*key, size, state) for state in names}
        surfaces = [door_surface(*key, size, state) for state in names]
        opening = np.zeros(surfaces[0].band.shape, bool)
        for state, surface in zip(names, surfaces):
            opening |= parts_of[state]["leaf"] | parts_of[state]["threshold"] | parts_of[state]["jamb"]
            # Points the opening uncovers or hides, and jamb faces lit by what stands beside them, change with the state.
            opening |= (~surface.same_point(surfaces[0]) | (surface.band != surfaces[0].band)) & ((surface.band > 0) | (surfaces[0].band > 0))
        first = frames[names[0]]
        for state in names[1:]:
            other = frames[state]
            if int(((other != first).any(axis=-1) & ~opening).sum()) > limit:
                changed.append(f"{frame_name(*key)} {state}")
        for i, a in enumerate(names):
            for b in names[i + 1:]:
                # Two states must differ across the leaf one of them stands (else across the opening), each pixel by
                # `quarter.stateApart` at least (or shown in one and clear in the other).
                leaf = parts_of[a]["leaf"] | parts_of[b]["leaf"]
                inside = leaf if leaf.any() else opening & (parts_of[a]["opaque"] | parts_of[b]["opaque"])
                differ = apart(frames[a], frames[b]) & inside
                if float(differ.sum()) < box_door.RULES["checks"]["passage"] * max(int(inside.sum()), 1):
                    alike.append(f"{frame_name(*key)} {a}={b}")
        if "locked" in frames and "closed" in frames:
            # The lock reads: a plate set apart from the closed leaf under it, and a hole set apart from the plate.
            part, locked = parts_of["locked"], frames["locked"].astype(int)
            plate, hole = part["lock"], part["hole"]
            shown = plate.any() and hole.any() and \
                float(apart(frames["locked"], frames["closed"])[plate].mean()) >= .5 and \
                distance(locked[plate, :3].mean(0), locked[hole, :3].mean(0)) >= RULES["stateApart"]
            if not shown:
                unlocked.append(frame_name(*key))
    rows.append({"id": "doorStates", "ok": not changed and not alike and not unlocked,
                 "detail": "문 밖이 다른 상태 · " + box.named(changed) + " · 통로가 같은 상태 · " + box.named(alike)
                 + " · 잠금판·구멍이 없는 잠김 · " + box.named(unlocked) + f" (색 차이 최소 {RULES['stateApart']})"})
    return rows


def door_side(rows, x, y):
    """(exitSide, role) of a door cell from the floor beside it, or None when no floor touches it."""
    for (dx, dy), role in ROLE_OF_FLOOR.items():
        if 0 <= y + dy < len(rows) and 0 <= x + dx < len(rows[y + dy]) and rows[y + dy][x + dx] == ".":
            return WALL["exitSide"][role], role
    return None


def rooms(atlas, doors, size, state, floor=None, actor=None, plans=None):
    """The wall set's sample rooms with every door frame in `state`: one column per clockwise turn, the rooms high and
    with the front walls low in turn. The frames are those a room picks: the screen side, low only on a lowered front."""
    atlas = np.asarray(atlas)
    count = wall_count(atlas, size)
    plans = plans or q.LIGHT["rooms"]
    n, high = size // 2, geometry(size)["highHeight"]
    extent = max(len(rows) + len(rows[0]) for rows in plans)
    width, height = extent * n + size, high + (extent * n + 1) // 2 + size
    sheet = Image.new("RGBA", (4 * width, len(plans) * 2 * height))
    walls = Image.fromarray(atlas)
    tiles = {(i, j): walls.crop((i * size, j * 2 * size, (i + 1) * size, (j + 1) * 2 * size))
             for i in range(len(box.ROLES)) for j in range(count * 2)}
    pictures = {key: Image.fromarray(np.ascontiguousarray(frames[state])) for key, frames in doors.items()}
    shadows = [Image.fromarray(piece) for piece in (q.shade_pieces(size)[role] for role in box.SHADE_ROLES)]
    square = box.floor_tile(floor, size)
    grounds = {offset: Image.fromarray(q.project_floor(square, size, offset)) for offset in ((0, .5) if n % 2 else (0,))}
    for plan, rows in enumerate(plans):
        cells = [(x, y) for y, row in enumerate(rows) for x, ch in enumerate(row) if ch == "."]
        centre = min(cells, key=lambda p: (2 * p[0] - len(rows[0]) + 1) ** 2 + (2 * p[1] - len(rows) + 1) ** 2)
        for turns in range(4):
            for low in (False, True):
                room = room_pieces(rows, turns, low, count)
                w, h = len(room.rows[0]), len(room.rows)
                left = (width - (w + h) * n) // 2
                top = high + (height - high - (w + h) * n // 2) // 2
                picture = Image.new("RGBA", (width, height))
                floor_cells = [(x, y) for y, row in enumerate(room.rows) for x, ch in enumerate(row) if ch in ".Dd"]
                for x, y in floor_cells:
                    px, py = positions(size, h, x, y)["shade"]
                    picture.alpha_composite(grounds[py - (x + y) * n / 2], (left + px, top + py))
                    if (x, y) in room.shades:
                        picture.alpha_composite(shadows[room.shades[x, y]], (left + px, top + py))
                standing = {at: ("wall", at) for at in room.pieces}
                for x, y in floor_cells:
                    if room.rows[y][x] in "Dd" and door_side(room.rows, x, y):
                        standing[x, y] = ("door", door_side(room.rows, x, y))
                standing[centre] = ("actor", None)
                for (x, y), (what, data) in sorted(standing.items(), key=lambda item: sum(item[0])):
                    pos = positions(size, h, x, y)
                    if what == "actor":
                        if actor is not None:
                            px, py = pos["shade"]
                            picture.alpha_composite(actor, (left + px + n - actor.width // 2, top + py + (n + 1) // 2 - actor.height))
                        continue
                    px, py = pos["wall"] if what == "wall" else pos["frame"]
                    if what == "wall":
                        picture.alpha_composite(tiles[room.pieces[x, y]], (left + px, top + py))
                        continue
                    side, role = data
                    bank = BANKS[1] if low and role in WALL["front"] else BANKS[0]
                    picture.alpha_composite(pictures[side, bank], (left + px, top + py))
                sheet.paste(picture, (turns * width, (2 * plan + low) * height))
            centre = (h - 1 - centre[1], centre[0])
    return sheet


def review(atlas, doors, size, floor=None, actor=None):
    """05's sample rooms: the `rooms` sheet's layout (one column per turn, rooms high and low in turn), each room shown
    closed and open side by side, so the wall set's turnable room view shows both."""
    states = [state for state in ("closed", "open") if all(state in frames for frames in doors.values())]
    sheets = [rooms(atlas, doors, size, state, floor, actor) for state in states]
    plans = len(q.LIGHT["rooms"])
    width, height = sheets[0].width // 4, sheets[0].height // (2 * plans)
    out = Image.new("RGBA", (4 * width * len(sheets), sheets[0].height))
    for column in range(4):
        for k, sheet in enumerate(sheets):
            cell = sheet.crop((column * width, 0, (column + 1) * width, sheet.height))
            out.paste(cell, ((column * len(sheets) + k) * width, 0))
    return out
