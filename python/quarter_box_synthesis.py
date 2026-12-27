"""Projection, material and atlas checks for W96 quarter box walls."""

from functools import lru_cache, partial
from typing import NamedTuple

import numpy as np

import box_wall as box
from quarter_box_wall import RULES, geometry

LIGHT = box.SYNTHESIS["quarter"]
LIMITS = box.SYNTHESIS["checks"]
WEST, EAST, RIM, LIP, FOOT = range(1, 6)


def plane(size, offset=0):
    """Inverse projection of pixel centres on the floor, in half-tile units."""
    n = size // 2
    y, x = np.indices((n, size))
    d = (x - n + .5) / 2
    return y + .5 + offset + d, y + .5 + offset - d


def elevation(role, size, low, u, v, *, stepped=False):
    n = size // 2
    w = n * RULES["thickness"]
    dim = geometry(size)
    high, front = dim["highHeight"], dim["lowHeight"]
    sides = role.split("-")[-2:]
    bands = {"top": v >= n - w, "bottom": v < w, "left": u >= n - w, "right": u < w}
    inside = (0 <= u) & (u < n) & (0 <= v) & (v < n)
    outer = role.startswith("outer")
    inside &= (np.all if outer else np.any)([bands[side] for side in sides], axis=0)
    height = high
    if low and role in RULES["transition"]:
        a, b = (u, v) if "top" in sides else (v, u)
        if not stepped:
            # Keep the full tall strip at an inner turn. Only an outer tip needs a low contact sample.
            front_part = ((b >= n - .25) & (a >= .25)) if outer else b < n - w
            height = np.where(front_part, front, high)
            return np.where(inside, height, 0).astype(int)
        if outer:
            # The two contacts are perpendicular. Keep the first sample (.25) along each
            # edge level, giving the low wall the shared tip when both distances tie.
            start = np.maximum(a - .25, 0)
            end = np.maximum(n - b - .25, 0)
            t = np.divide(start, start + end, out=np.where(a < n - b, 0., 1.), where=start + end > 0)
        else:
            t = np.where(b >= n - w, 1 - np.clip((a - .25) / (w - .5), 0, 1), 1)
        steps = RULES["cornerSteps"]
        height = box.half_up(high + (front - high) * box.half_up(t * steps) / steps)
    elif low and all(side in RULES["front"] for side in sides):
        height = front
    return np.where(inside, height, 0).astype(int)


class Projection(NamedTuple):
    band: np.ndarray
    along: np.ndarray
    depth: np.ndarray
    gain: np.ndarray
    join: np.ndarray


@lru_cache(maxsize=48)
def projection(role, size, low, *, stepped=False):
    """Resolve occlusion by projecting the footprint from the floor up, once per role and bank."""
    high = geometry(size)["highHeight"]
    n = size // 2
    u, v = plane(size)
    sample = partial(elevation, role, size, low, stepped=stepped)
    heights = sample(u, v)
    if low and n % 2 and geometry(size)["lowHeight"] == 1:
        # A one-pixel wall has no side below its cap to cover the half-row rounding
        # at alternate origins. Include cap samples from both origins in the atlas.
        shifted = sample(u + .5, v + .5)
        extra = (heights == 0) & (shifted == 1)
        u[extra] += .5
        v[extra] += .5
        heights[extra] = 1
    z = np.full((high + n, size), -1)
    for level in range(high):
        z[high - level:high - level + n][heights > level] = level
    y, x = np.indices(z.shape)
    row = np.clip(y - high + z, 0, n - 1)
    u, v, height = u[row, x], v[row, x], heights[row, x]
    du = sample(u + 1, v)
    dv = sample(u, v + 1)
    a, b = np.floor(u).astype(int), np.floor(v).astype(int)
    across = "top" in role or "bottom" in role
    cap = z + 1 == height
    lip = ((du < height) & ((a < n - 1) | (not across))) | ((dv < height) & ((b < n - 1) | across))
    east = (dv <= z) & ((du > z) | across)
    along = np.where(np.where(cap, across, east), a, b)
    depth = np.where(cap, b if across else a, high - 1 - z)
    foot = z < np.maximum(1, box.half_up(height * LIGHT["footWidth"]))
    band = np.where(cap, np.where(lip, LIP, RIM), np.where(foot, FOOT, np.where(east, EAST, WEST)))
    band[z < 0] = 0
    gain = np.choose(band, [0, LIGHT["west"], LIGHT["east"], LIGHT["rim"], LIGHT["lip"], LIGHT["foot"]])
    gain *= np.where((band == WEST) | (band == EAST),
                     1 - LIGHT["falloff"] * (1 - (z + 1) / np.maximum(height, 1)) ** 2, 1)
    # Identify equal levels and faces across both banks for the seam check.
    ends = ((along == 0) | (along == n - 1)) & (band != 0)
    join = np.where(ends, (band * (high + 1) + height) * (high + 1) + np.where(cap, 0, z), 0)
    # Keep footprint coordinates for joins. Read vertical faces one material column per screen column.
    along = np.where(band == EAST, x, np.where(band == WEST, size - 1 - x, along))
    return Projection(band, along, depth, gain, join)


def layers(size, count, *, stepped=()):
    for bank, name in enumerate(RULES["banks"]):
        for col, role in enumerate(box.ROLES):
            tile = projection(role, size, name == "low", stepped=role.startswith(stepped))
            for variant in range(count):
                row = bank * count + variant
                yield (slice(row * size * 2, (row + 1) * size * 2), slice(col * size, (col + 1) * size)), tile, variant


def _masks(size, count, stepped):
    shape = (len(RULES["banks"]) * count * 2 * size, len(box.ROLES) * size)
    bands, joins = np.zeros(shape, np.uint8), np.zeros(shape, int)
    for at, tile, _ in layers(size, count, stepped=stepped):
        bands[at], joins[at] = tile.band, tile.join
    return bands, joins


def masks(size, count, image=None):
    bands, joins = _masks(size, count, stepped=())
    if image is None or np.array_equal(image[..., 3], (bands > 0) * 255):
        return bands, joins
    # Earlier sheets stepped either the inner turns or both kinds. Match the entire silhouette.
    for stepped in (("inner",), ("inner", "outer")):
        old_bands, old_joins = _masks(size, count, stepped)
        if np.array_equal(image[..., 3], (old_bands > 0) * 255):
            return old_bands, old_joins
    return bands, joins


def material_checks(material, size, scale):
    return box.material_checks(material, size, depth=geometry(size)["highHeight"], scale=scale)


def compose(material, size, count, tone=None, material_tile_size=None, *, scale=None):
    strip = box.material_period(material, size, geometry(size)["highHeight"], material_tile_size, scale=scale)
    if tone != "preserve":
        strip = box.toned(strip)
    line = box.line_colour(strip)
    line = box.scaled(line, (strip @ box.LUMA).mean() / max(1, line @ box.LUMA))
    atlas = np.zeros((len(RULES["banks"]) * count * size * 2, len(box.ROLES) * size, 4), np.uint8)
    width = strip.shape[1]
    starts = box.material_starts(width, count)
    for at, tile, variant in layers(size, count):
        rim_join = (tile.join > 0) & (tile.band == RIM)
        along = np.where(rim_join, 0, starts[variant] + tile.along)
        depth = np.where(rim_join, 0, tile.depth)
        rgb = strip[depth % len(strip), along % width]
        rgb[(tile.band == LIP) | (tile.band == FOOT)] = line
        atlas[at][..., :3] = box.half_up(box.scaled(rgb, tile.gain))
        atlas[at][..., 3] = (tile.band > 0) * 255
    return atlas


def face_lights(image, bands, size, count):
    """Compare each piece separately. Use the row mean for a face hidden in that piece."""
    shape = (len(RULES["banks"]) * count, 2 * size, len(box.ROLES), size)
    light = (image[..., :3] @ box.LUMA).reshape(shape)
    labels = bands.reshape(shape)
    means = []
    for face in (WEST, EAST):
        mask = labels == face
        total = np.where(mask, light, 0).sum(axis=(1, 3))
        pixels = mask.sum(axis=(1, 3))
        row = total.sum(axis=1) / pixels.sum(axis=1)
        means.append(np.where(pixels, total / np.maximum(pixels, 1), row[:, None]))
    return np.stack(means, axis=-1).reshape(-1, 2)


def ordered(lights, dark, bright):
    return (lights.min() > 0 and dark * LIMITS["foot"] <= lights.min() + box.TIE
            and lights.max() * LIMITS["rim"] <= bright + box.TIE
            and np.all(lights[:, 0] * LIMITS["order"] <= lights[:, 1] + box.TIE))


def face_regions(size, count):
    rows = 2 * size
    for index in range(len(RULES["banks"]) * count):
        bank, variant = divmod(index, count)
        at = slice(index * rows, (index + 1) * rows)
        for face, name in ((WEST, "west"), (EAST, "east")):
            yield at, face, f"{RULES['banks'][bank]} {name} {variant + 1}"


def palette_pieces(source, mapped, size, count, colors, floor, material, material_scale, *, readable=False):
    from pixel import rgbs, to_palette

    bands, _ = masks(size, count, source)
    lip, foot = bands == LIP, bands == FOOT
    palette = all_palette = rgbs(colors)
    light = palette @ box.LUMA
    raw_lip, raw_foot = source[lip, :3].mean(axis=0), source[foot, :3].mean(axis=0)
    reference = raw_lip
    if material is not None:
        strip = (box.legacy_material_strip(material, 1 + (size // 2 - 2) * count, 1)
                 if material_scale is None
                 else box.material_period(material, size, geometry(size)["highHeight"], scale=material_scale))
        reference = box.line_colour(strip)
    coherent = False
    wanted = face_lights(source, bands, size, count).mean(axis=0)
    if readable and material is not None and material_scale is not None:
        keep = box.shade_family(palette, material[..., :3])
        if keep.any():
            coherent = True
            palette, light = palette[keep], light[keep]
            sides = (bands == WEST) | (bands == EAST)
            mapped[sides, :3] = box.shade_levels(source[sides, :3], palette)
    _, line = box.line_palette(palette, reference)
    lights = face_lights(mapped, bands, size, count)
    if not ordered(lights, light.min(), light.max()):
        ramp = box.palette_ramp(light, wanted, LIMITS)
        if ramp is not None:
            # Quantize within two disjoint ranges so texture survives a coarse game palette.
            for face, low, high in ((WEST, light.min() * LIMITS["foot"], ramp[0]),
                                    (EAST, ramp[0] * LIMITS["order"], light.max() / LIMITS["rim"])):
                allowed = (low - box.TIE <= light) & (light <= high + box.TIE)
                mask = bands == face
                if coherent:
                    mapped[mask, :3] = box.shade_levels(source[mask, :3], palette[allowed] if allowed.any() else palette)
                else:
                    mapped[mask, :3] = to_palette(source[mask, None], [c for c, keep in zip(colors, allowed) if keep])[:, 0, :3]
            lights = face_lights(mapped, bands, size, count)
    if coherent:
        neighbors = box.shade_family(all_palette, material[..., :3], adjacent=True)
        for face in (WEST, EAST):
            areas = [(at, bands[at] == side) for at, side, _ in face_regions(size, count) if side == face]
            repair = box.readable_shades([source[at][area, :3] for at, area in areas],
                                         [mapped[at][area, :3] for at, area in areas], all_palette, keep, neighbors)
            if repair is not None:
                cuts, shades = repair
                area = bands == face
                mapped[area, :3] = shades[np.digitize(source[area, :3] @ box.LUMA, cuts)]
        lights = face_lights(mapped, bands, size, count)
    mapped[foot, :3] = box.palette_foot(light, lights, line, raw_foot, floor, size)
    mapped[lip, :3] = line(raw_lip, light + box.TIE >= lights.max() * LIMITS["rim"], light.argmax())
    return mapped


def height_marks(image, bands, size, count):
    """Compare each corner edge with the opposite edge of its straight neighbour."""
    marks = image[..., 3] != (bands > 0) * 255
    n = size // 2
    along = np.arange(.25, n, .5)
    edges = (np.zeros_like(along), np.full_like(along, np.nextafter(float(n), 0)))
    for col, role in enumerate(box.ROLES):
        if "-" not in role:
            continue
        kind, horizontal, vertical = role.split("-")
        for bank, name in enumerate(RULES["banks"]):
            low = name == "low"
            near, far = edges if kind == "outer" else edges[::-1]
            u, other_u = (near, far) if vertical == "right" else (far, near)
            v, other_v = (near, far) if horizontal == "bottom" else (far, near)
            if (np.array_equal(elevation(role, size, low, u, along),
                               elevation(horizontal, size, low, other_u, along))
                    and np.array_equal(elevation(role, size, low, along, v),
                                       elevation(vertical, size, low, along, other_v))):
                continue
            rows = count * 2 * size
            at = (slice(bank * rows, (bank + 1) * rows), slice(col * size, (col + 1) * size))
            marks[at] |= bands[at] > 0
    return marks


def seam_marks(image, joins, side_joins=None, reference=None):
    """Shared lines use equal colours. Each projected side keeps its own sampled end colours."""
    marks = joins > 0
    if side_joins is not None:
        marks &= ~side_joins
    keys, inverse = np.unique(joins[marks], return_inverse=True)
    values = image[marks, :3]
    low = np.full((len(keys), 3), 255, np.uint8)
    high = np.zeros_like(low)
    np.minimum.at(low, inverse.reshape(-1), values)
    np.maximum.at(high, inverse.reshape(-1), values)
    marks[marks] = (low != high).any(axis=1)[inverse.reshape(-1)]
    if side_joins is not None and reference is not None:
        marks[side_joins] = np.any(image[side_joins, :3] != reference[side_joins, :3], axis=1)
    return marks


def project_floor(square, size, offset=0):
    n = size // 2
    u, v = plane(size, offset)
    mask = (0 <= u) & (u < n) & (0 <= v) & (v < n)
    out = np.zeros((n, size, 4), np.uint8)
    scale = len(square) / n
    out[mask] = square[(v[mask] * scale).astype(int), (u[mask] * scale).astype(int)]
    return out


def rooms(picture, size, count, floor, actor, plans=None, frame_at=None):
    """Review sheet: one column per clockwise turn, two rows (high, low) per plan."""
    from PIL import Image
    from quarter_box_wall import positions, room_pieces

    n = size // 2
    high = geometry(size)["highHeight"]
    plans = plans or LIGHT["rooms"]
    extent = max(len(rows) + len(rows[0]) for rows in plans)
    width, height = extent * n + size, high + (extent * n + 1) // 2 + size
    sheet = Image.new("RGBA", (4 * width, len(plans) * 2 * height))
    walls = Image.fromarray(picture)
    tiles = {(i, j): walls.crop((i * size, j * 2 * size, (i + 1) * size, (j + 1) * 2 * size))
             for i in range(len(box.ROLES)) for j in range(count * 2)}
    square = box.floor_tile(floor, size)
    floors = {}
    # Rounding moves half-pixel origins down the screen. Sample the floor at that same offset.
    for offset in (0, .5) if n % 2 else (0,):
        ground = project_floor(square, size, offset)
        doors = []
        for axis in plane(size, offset):
            threshold = ground.copy()
            threshold[..., :3] = box.half_up(ground[..., :3] * np.where(
                (axis < n / 8) | (axis >= n * 7 / 8), 1, .6)[..., None])
            doors.append(Image.fromarray(threshold))
        floors[offset] = Image.fromarray(ground), doors
    unfit = []
    for plan, rows in enumerate(plans):
        # Choose the actor's cell once. Even-sized rooms have several equally central cells.
        floor_cells = [(x, y) for y, row in enumerate(rows) for x, ch in enumerate(row) if ch == "."]
        centre = min(floor_cells, key=lambda p: (2 * p[0] - len(rows[0]) + 1) ** 2 + (2 * p[1] - len(rows) + 1) ** 2)
        for turns in range(4):
            for low in (False, True):
                room = room_pieces(rows, turns, low, count)
                if turns == 0 and not low:
                    unfit.extend((plan, cell) for cell in room.unfit)
                w, h = len(room.rows[0]), len(room.rows)
                left = (width - (w + h) * n) // 2
                top = high + (height - high - (w + h) * n // 2) // 2
                frame = Image.new("RGBA", (width, height))
                cells = [(x, y) for y, row in enumerate(room.rows) for x, ch in enumerate(row) if ch in ".Dd"]
                frames = {}
                for x, y in cells:
                    px, py = positions(size, h, x, y)["floor"]
                    floor_image, thresholds = floors[py - (x + y) * n / 2]
                    is_door = room.rows[y][x] != "."
                    tile = thresholds[int(y in (0, h - 1))] if is_door and frame_at is None else floor_image
                    frame.alpha_composite(tile, (left + px, top + py))
                    if not is_door or frame_at is None:
                        continue
                    door_frame = frame_at(room.rows, x, y, low)
                    if door_frame is not None:
                        frames[x, y] = door_frame
                standing = [*room.pieces, *frames]
                if actor is not None:
                    standing.append(centre)
                for x, y in sorted(standing, key=sum):
                    pos = positions(size, h, x, y)
                    if (x, y) == centre:
                        px, py = pos["floor"]
                        frame.alpha_composite(actor, (left + px + n - actor.width // 2,
                                                      top + py + (n + 1) // 2 - actor.height))
                    elif (x, y) in frames:
                        px, py = pos["frame"]
                        frame.alpha_composite(frames[x, y], (left + px, top + py))
                    else:
                        px, py = pos["wall"]
                        frame.alpha_composite(tiles[room.pieces[x, y]], (left + px, top + py))
                sheet.paste(frame, (turns * width, (2 * plan + low) * height))
            centre = (h - 1 - centre[1], centre[0])
    return sheet, unfit
