"""Compose a top-down 「상자 안」 wall set from one repeating material (W95, docs/contracts/w95-box-wall.md).

aixel decides the shape and the light; the material only brings its pattern and its own colours. Pure functions: no
files, no stage state. The piece rule is read from boxWallRules.json, which game-workbench keeps a
byte-identical copy of; the light and the check limits are aixel's own, in boxWallSynthesis.json.
"""
import itertools
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image

from colour.colormath import hsv, hue_delta, oklab

RULE_FOLDER = Path(__file__).resolve().parents[1] / "resources/rules"
RULES = json.loads((RULE_FOLDER / "boxWallRules.json").read_text(encoding="utf-8"))
SYNTHESIS = json.loads((RULE_FOLDER / "boxWallSynthesis.json").read_text(encoding="utf-8"))
ROLES = tuple(RULES["roles"])
FACES = ("top", "bottom", "left", "right")
STRAIGHT = FACES
LIGHT_ORDER = ("top", "left", "right", "bottom")
LUMA = np.array([.299, .587, .114])
# N, NE, E, SE, S, SW, W, NW: the floor mask game-workbench's boxWalls.ts uses.
NEIGHBOURS = ((0, -1, 1), (1, -1, 2), (1, 0, 4), (1, 1, 8), (0, 1, 16), (-1, 1, 32), (-1, 0, 64), (-1, -1, 128))
SIDES, NS, EW = 85, 17, 68
IMPLIED = ((8 | 32, 16), (2 | 128, 1), (2 | 8, 4), (32 | 128, 64))

# A room with all twelve pieces, and a rectangle with a door in each wall. `#` wall, `.` floor, `D` exit.
CROSS_ROOM = ("  ####  ", "  #..#  ", "###..###", "#......#", "###..###", "  #..#  ", "  ####  ")
DOOR_ROOM = ("###D###", "#.....#", "D.....D", "#.....#", "###D###")
SAMPLE_ROOMS = (CROSS_ROOM, DOOR_ROOM)


# A value this close under a half counts as the half: the same sum in another language may land a hair to either side.
TIE = SYNTHESIS["tie"]


def whole(value):
    """Round half up, so a width is the same number in every language that reads the rule."""
    return int(value + .5 + TIE)


def half_up(values):
    """`whole` for an array: every rounding here (widths, sample columns, colours, alphas) rounds half up."""
    return np.floor(np.asarray(values, float) + .5 + TIE)


def _from_sides(mask):
    exact = RULES["side"].get(str(mask)) or RULES["sides"].get(str(mask))
    if exact:
        return exact
    left = mask & ~(NS if (mask & NS) == NS else 0) & ~(EW if (mask & EW) == EW else 0)
    return RULES["side"].get(str(left)) or RULES["opposite"].get(str(mask))


def box_role(mask):
    """(role, fit) of a wall cell from the floor around it; role None hides it. The same answers as boxWallChoice."""
    sides = mask & SIDES
    if sides:
        apart = any(mask & int(bit) and not sides & both for bit, both in RULES["adjoins"].items())
        return _from_sides(sides), not apart and (str(sides) in RULES["side"] or str(sides) in RULES["sides"])
    diagonals = mask & ~SIDES & 255
    if not diagonals:
        return None, True
    corner = RULES["diagonal"].get(str(diagonals))
    if corner:
        return corner, True
    implied = sum(bit for both, bit in IMPLIED if (diagonals & both) == both)
    if implied:
        return _from_sides(implied), str(implied) in RULES["side"]
    return RULES["diagonal"][str(next(bit for bit in RULES["diagonalOrder"] if diagonals & bit))], False


def room_cells(rows):
    """{cell: (role, fit)} of the drawn walls of a closed sample room, and its floor cells."""
    floor = {(x, y) for y, row in enumerate(rows) for x, char in enumerate(row) if char == "."}
    cells = {}
    for y, row in enumerate(rows):
        for x, char in enumerate(row):
            if char != "#":
                continue
            role, fit = box_role(sum(bit for dx, dy, bit in NEIGHBOURS if (x + dx, y + dy) in floor))
            if role:
                cells[x, y] = role, fit
    return cells, floor


def placeable_pairs():
    """Every (direction, piece, next piece) two touching wall cells can be when a piece fits both: `x` for a cell and
    the one to its right, `y` for a cell and the one below. Found by trying every floor around the two cells with
    `box_role`, so the list follows the rule file."""
    found = set()
    for direction, other in (("x", (1, 0)), ("y", (0, 1))):
        around = sorted({(x + dx, y + dy) for x, y in ((0, 0), other) for dx in (-1, 0, 1) for dy in (-1, 0, 1)}
                        - {(0, 0), other})
        for bits in itertools.product((False, True), repeat=len(around)):
            floor = {cell for cell, is_floor in zip(around, bits) if is_floor}
            (first, fits), (second, also) = (
                box_role(sum(bit for dx, dy, bit in NEIGHBOURS if (x + dx, y + dy) in floor)) for x, y in ((0, 0), other))
            if first and second and fits and also:
                found.add((direction, first, second))
    return sorted(found)


PAIRS = placeable_pairs()


def variant_at(x, y, count):
    """wall.json variants.pick "cell-sum": side-by-side cells draw consecutive variants."""
    return (x + y) % count


def bands(size, settings=None):
    """Rows of the bright rim at the wall's top edge and of the dark foot where it meets the floor."""
    rim = (settings or {}).get("rimWidth") or max(1, whole(size * SYNTHESIS["rim"]["width"]))
    return rim, max(1, whole(size * SYNTHESIS["foot"]["width"]))


def join_width(size):
    return max(1, whole(size * SYNTHESIS["join"]))


def face_map(role, size):
    """Per pixel of a piece: which wall face it shows (index into FACES), how deep it is (0 rim, size − 1 floor), how
    far along the wall, and the face it shares the pixel with. A corner joins the faces of its two walls on a
    diagonal: an outer corner has both rims on its outside edges, an inner corner both feet on its floor edges. A
    pixel on the diagonal is as deep in one face as in the other: it is listed under the first wall of the name, with
    the second as its mate. Everywhere else the mate is the face itself."""
    y, x = np.indices((size, size))
    depth = {"top": y, "bottom": size - 1 - y, "left": x, "right": size - 1 - x}
    along = {"top": x, "bottom": x, "left": y, "right": y}
    parts = role.split("-")
    if len(parts) == 1:
        face = np.full((size, size), FACES.index(role))
        return face, depth[role], along[role], face
    kind, a, b = parts
    first = depth[a] <= depth[b] if kind == "outer" else depth[a] >= depth[b]
    face = np.where(first, FACES.index(a), FACES.index(b))
    return (face, np.where(first, depth[a], depth[b]), np.where(first, along[a], along[b]),
            np.where(depth[a] == depth[b], FACES.index(b), face))


def material_scale(width, size, material_tile_size=None):
    source_tile = material_tile_size or width / SYNTHESIS["texture"]["swatchTiles"]
    scale = size / source_tile
    return scale if scale < 1 else whole(scale)


def material_band(source, depth, scale, band=.5):
    """Scale once and cut the requested band. Keep its original height if it needs to repeat."""
    rgb = np.asarray(source)[..., :3]
    height, width = rgb.shape[:2]
    # Only a wall confirmed before W185 gets here with a larger material (wallGrid.ts): its pixels must not change.
    if scale < 1:
        dimensions = (max(1, whole(width * scale)), max(1, whole(height * scale)))
        rgb = np.asarray(Image.fromarray(rgb).resize(dimensions, Image.Resampling.BOX))
    elif scale > 1:
        rgb = rgb.repeat(int(scale), axis=0).repeat(int(scale), axis=1)
    top = whole(max(0, rgb.shape[0] - depth) * band)
    return rgb[top:top + depth].astype(float)


def material_period(source, size, depth, material_tile_size=None, band=.5, *, scale=None):
    source = np.asarray(source)
    scale = scale if scale is not None else material_scale(source.shape[1], size, material_tile_size)
    repeat = material_band(source, depth, scale, band)
    return repeat[np.arange(depth) % len(repeat)]


def material_starts(width, variants):
    """Spread the variant windows across one period, keeping every window at the material's scale."""
    return np.arange(variants) * width // variants


def material_strip(source, size, variants, band=.5, material_tile_size=None, *, scale=None, depth=None):
    """One strip of `size`-wide windows, each wrapping into the next period as needed."""
    period = material_period(source, size, size if depth is None else depth, material_tile_size, band, scale=scale)
    width = period.shape[1]
    columns = material_starts(width, variants)[:, None] + np.arange(size)
    return period[:, columns.ravel() % width]


def legacy_material_strip(source, size, variants):
    """The strip rule of a saved 02 that predates the recorded scale; kept so that those walls keep their pixels."""
    rgb = np.asarray(source)[..., :3]
    length = size * variants
    rows = size if rgb.shape[1] < length else max(1, whole(size * rgb.shape[1] / length))
    if rgb.shape[0] < rows:
        rgb = np.tile(rgb, (-(-rows // rgb.shape[0]), 1, 1))
    top = whole((rgb.shape[0] - rows) * .5)
    cut = np.ascontiguousarray(rgb[top:top + rows])
    if cut.shape[0] != size or cut.shape[1] > length:
        cut = np.asarray(Image.fromarray(cut).resize((length, size), Image.Resampling.BOX))
    return cut[:, np.arange(length) % cut.shape[1]].astype(float)


def end_breaks(period, difference, reach):
    """(rows of one repeat whose two ends do not meet, the most rows that fail to meet at any one place inside it).

    The two sides of a place meet in a row when a colour within `reach` columns on one side is within `difference` of
    a colour within `reach` columns on the other. A thin line is looked past that way: a mortar line at the end of
    the material is no break, and a line somewhere inside does not excuse one.
    """
    reach = min(reach, (period.shape[1] - 1) // 2)
    gap = np.full(period.shape[:2], np.inf)
    for before in range(1, reach + 2):
        for after in range(reach + 1):
            gap = np.minimum(gap, np.abs(np.roll(period, before, axis=1) - np.roll(period, -after, axis=1)).sum(axis=2))
    breaks = (gap > difference).sum(axis=0)
    return int(breaks[0]), int(breaks[1:].max(initial=0))


def material_texture_spread(rgb):
    light = rgb @ LUMA
    return float(light.std() / light.mean()) if light.mean() else 0.


def material_checks(source, size, material_tile_size=None, *, depth=None, scale=None):
    """Check the repeat of the same scaled band the wall reads."""
    limits = SYNTHESIS["checks"]
    picture = np.asarray(source)
    clear = int((picture[..., 3] < 255).sum()) if picture.shape[2] > 3 else 0
    rows = depth or size
    scale = scale if scale is not None else material_scale(picture.shape[1], size, material_tile_size)
    band = material_band(picture, rows, scale)
    period = band[np.arange(rows) % len(band)]

    def join(sample, direction):
        span = sample.shape[0]
        wrap, inside = end_breaks(sample, limits["seam"]["difference"], join_width(size))
        return (wrap < seam_limits(span)[0] or wrap <= inside,
                f"재질 {direction} 끝 {span}줄 중 {wrap}줄의 색이 이어지지 않습니다 (재질 안쪽 최대 {inside}줄)")

    horizontal, across = join(period, "왼쪽과 오른쪽")
    ends = [(horizontal, across)]
    if depth is not None and len(band) < depth:
        ends.append(join(band.transpose(1, 0, 2), "위쪽과 아래쪽"))
    failures = [detail for ok, detail in ends if not ok]
    spread = material_texture_spread(period)
    return [
        {"id": "materialOpaque", "ok": not clear, "detail": f"재질 그림의 투명한 칸 {clear}개"},
        {"id": "materialRepeat", "ok": not failures, "detail": " · ".join(failures) or "실제로 읽는 재질 범위의 끝 색이 이어집니다."},
        {"id": "materialTexture", "ok": spread >= limits["texture"],
         "detail": f"줄인 재질의 밝기 표준편차가 평균의 {spread:.2f}배 (기준 {limits['texture']} 이상)"},
    ]


def own_colours(strip, wanted):
    """Per depth row, the colour that row of the material has nearest to the wanted one."""
    nearest = ((strip - wanted[:, None]) ** 2).sum(axis=2).argmin(axis=1)
    return strip[np.arange(len(strip)), nearest]


def face_cuts(strip, size, settings=None):
    """What each variant reads of the strip, a (depth, along) picture per variant: its own `size` columns, narrowed
    toward the rim around their middle (`taper` at the rim, 1 at the foot)."""
    taper = (settings or {}).get("taper", SYNTHESIS["taper"])
    depth, along = np.indices((size, size))
    middle = (size - 1) / 2
    column = half_up((along - middle) * (taper + (1 - taper) * depth / max(1, size - 1)) + middle).astype(int)
    return [strip[depth, (start + column) % strip.shape[1]] for start in range(0, strip.shape[1], size)]


def face_samples(strip, size, settings=None):
    """One (depth, along) picture of the material per variant, for a wall face before the light.

    The pattern narrows toward the floor (`taper` at the rim, 1 at the foot) around the middle of each piece. That
    breaks the pattern at the piece's two ends, so the outermost columns of every variant are drawn toward one shared
    line of colours: any piece then meets any other without a seam, whatever the material and the order of variants.
    The outermost row of the rim is one shared line too, for walls that stand back to back. Every pixel keeps a colour
    the material has at that depth: a mixed colour is replaced by the nearest one of the material's row.
    """
    samples = face_cuts(strip, size, settings)
    for sample in samples[1:]:
        sample[0] = samples[0][0]
    edge = np.median(np.stack([sample[:, [0, -1]] for sample in samples]), axis=(0, 2))
    width = join_width(size)
    for sample in samples:
        for step in range(width):
            weight = 1 - step / width
            for column_index in (step, size - 1 - step):
                sample[:, column_index] = own_colours(strip, weight * edge + (1 - weight) * sample[:, column_index])
    return samples


def lip_rows(size, rim):
    """Rows of the rim next to the face that catch the light: the wall's upper edge. A rim one row deep has none."""
    return min(rim - 1, max(1, whole(size * SYNTHESIS["rim"]["lip"]["width"])))


def scaled(rgb, gain):
    """Colours times a brightness, in their own hue. A colour whose brightest channel reaches 255 before it is as
    bright as asked takes the rest from white: it pales instead of stopping, so two colours that differ stay two
    colours."""
    gain = np.asarray(gain, float)[..., None]
    full = rgb * np.minimum(gain, 255 / np.maximum(rgb.max(axis=-1, keepdims=True), 1))
    wanted = np.minimum((rgb @ LUMA)[..., None] * gain, 255)
    have = (full @ LUMA)[..., None]
    return full + np.clip((wanted - have) / np.maximum(255 - have, 1e-9), 0, 1) * (255 - full)


def toned(strip):
    """The material at the brightness the light needs. A material darker than `tone.floor` on average is lifted by a
    gamma that brings its mean there: dark colours rise most and none passes white, so the pattern stays and the
    darkest face still has room under it for the foot line and for the steps of a game palette. Every colour keeps
    its hue (`scaled`). A brighter material stays as it is."""
    floor = SYNTHESIS["tone"]["floor"]
    light = strip @ LUMA / 255
    mean = float(light.mean())
    if not 0 < mean < floor:
        return strip
    return scaled(strip, np.maximum(light, 1 / 255) ** (math.log(floor) / math.log(mean) - 1))


def line_rows(size, settings=None):
    """(lip, foot): the depth rows drawn as plain lines, the lit upper edge of the wall and its dark foot."""
    rim, foot = bands(size, settings)
    return slice(rim - lip_rows(size, rim), rim), slice(size - foot, size)


def diagonal_cells(face, depth, mate, slope):
    """The diagonal between the rim and the foot, excluding the ends that join other pieces."""
    return (face != mate) & (depth >= slope.start) & (depth < slope.stop)


def line_colour(strip):
    """The colour the plain lines are drawn in: the one colour of the material nearest its mean."""
    colours = strip.reshape(-1, 3)
    return colours[((colours - colours.mean(axis=0)) ** 2).sum(axis=1).argmin()]


def levelled(strip, mean, size, settings=None):
    """The strip with the rim and the face of every variant brought to `mean` brightness.

    A variant's rim (above the lip) and its face read different depths of the material, and each variant another
    stretch of it. A dark streak under the rim, or one dark stretch, would undo the light in that piece; levelled,
    every variant's rim is brighter than its face by the rule's shares whatever the material. The brightness is
    measured on what the variant reads (`face_cuts`) and its whole stretch of the band is scaled alike, so the
    pattern inside a band is untouched. The outermost rim row is its own band: all variants draw the first one's.
    The lip and the foot are plain lines and need no levelling.
    """
    lip, foot = line_rows(size, settings)
    level = strip.copy()
    for index, part in enumerate(face_cuts(strip, size, settings)):
        columns = slice(index * size, (index + 1) * size)
        for band in (slice(0, 1), slice(1, lip.start), slice(lip.stop, foot.start)):
            light = float((part[band] @ LUMA).mean()) if band.stop > band.start else 0
            if light > 0:
                level[band, columns] = scaled(strip[band, columns], np.full(strip[band, columns].shape[:2], mean / light))
    return level


def face_gain(size, face, settings=None):
    """Brightness of a face per depth row, as a share of the material's mean brightness.

    The rim is the wall's flat top, lit the same on every wall; its rows next to the face are the lit upper edge
    (`lip`). Below it each face has its own share (light from the upper left: the top wall's face is darkest, then
    left, right, and the bottom wall's brightest), sloping a little darker toward the floor. The foot line where the
    wall meets the floor is the same dark share on every wall.
    """
    spec = SYNTHESIS
    rim, foot = bands(size, settings)
    depth = np.arange(size)
    inner = np.clip((depth - rim) / max(1, size - foot - rim - 1), 0, 1)
    gain = spec["faces"][face] * (1 + (spec["slope"] - 1) * inner)
    gain[depth >= size - foot] = spec["foot"]["gain"]
    gain[:rim] = spec["rim"]["gain"]
    gain[rim - lip_rows(size, rim):rim] = spec["rim"]["lip"]["gain"]
    return 1 - (settings or {}).get("light", 1) * (1 - gain)


def compose(material, size, variants=None, settings=None, material_tile_size=None, *, scale=None):
    """The wall pieces: a list with one {role: RGBA piece} per variant, every pixel opaque.

    The lip, the foot and a corner's diagonal are plain lines in one colour of the material (`line_colour`): a line a
    pixel or a few deep reads as a line only when the pattern does not break it up. Between the lip and the foot the
    diagonal is the crease of an outer corner, darker than the darker of its two faces, or the edge of an inner one,
    brighter than the brighter.
    """
    variants = variants or RULES["variants"]["max"]
    strip = material_strip(material, size, variants, (settings or {}).get("band", .5), material_tile_size, scale=scale)
    if (settings or {}).get("tone") != "preserve":
        strip = toned(strip)
    mean = float((strip @ LUMA).mean())
    line = line_colour(strip)
    plain = mean / max(float(line @ LUMA), 1)
    samples = face_samples(levelled(strip, mean, size, settings), size, settings)
    shares = np.stack([face_gain(size, face, settings) for face in FACES])
    lip, foot = line_rows(size, settings)
    rows = np.arange(size)
    lines = ((rows >= lip.start) & (rows < lip.stop)) | (rows >= foot.start)
    slope = slice(lip.stop, foot.start)
    opaque = np.full((size, size, 1), 255.)
    pieces = []
    for sample in samples:
        tiles = {}
        for role in ROLES:
            face, depth, along, mate = face_map(role, size)
            diagonal = diagonal_cells(face, depth, mate, slope)
            pair = np.stack((shares[face, depth], shares[mate, depth]))
            share = pair.mean(axis=0)
            if diagonal.any():
                crossing = pair[:, diagonal]
                if role.startswith("outer"):
                    share[diagonal] = crossing.min(axis=0).mean() * SYNTHESIS["corner"]["outer"]
                else:
                    share[diagonal] = crossing.max(axis=0).mean() * SYNTHESIS["corner"]["inner"]
            drawn = lines[depth] | diagonal
            rgb = scaled(np.where(drawn[..., None], line, sample[depth, along]), share * np.where(drawn, plain, 1))
            tiles[role] = np.concatenate((half_up(rgb), opaque), axis=2).astype(np.uint8)
        pieces.append(tiles)
    return pieces


def atlas(pieces):
    """walls.png: one column per role, one row per variant."""
    return np.concatenate([np.concatenate([tiles[role] for role in ROLES], axis=1) for tiles in pieces])


def from_atlas(picture, size):
    """The pieces of a walls.png again, after the palette step or a person's touch."""
    return [{role: picture[row:row + size, i * size:(i + 1) * size] for i, role in enumerate(ROLES)}
            for row in range(0, picture.shape[0], size)]


def straight_lights(pieces, size, depths):
    """For each variant and face, mean brightness at the given depths, excluding the joined ends."""
    ends = join_width(size)
    masks = {}
    for role in LIGHT_ORDER:
        _, depth, along, _ = face_map(role, size)
        masks[role] = (depth >= depths.start) & (depth < depths.stop) & (along >= ends) & (along < size - ends)
    return np.array([[tiles[role][mask, :3].mean(axis=0) @ LUMA for role, mask in masks.items()] for tiles in pieces])


def palette_ramp(light, wanted, limits):
    """Find palette levels for the requested faces, reserving room for the foot below and the rim above."""
    levels = np.unique(light)
    ceiling = levels[-1] / limits["rim"]
    ceilings = []
    for _ in wanted:
        possible = levels[(levels > 0) & (levels <= ceiling + TIE)]
        if not possible.size:
            return None
        ceilings.append(possible[-1])
        ceiling = possible[-1] / limits["order"]
    anchors = []
    minimum = levels[0] * limits["foot"]
    for target, maximum in zip(wanted, reversed(ceilings)):
        possible = levels[(levels > 0) & (levels >= minimum - TIE) & (levels <= maximum + TIE)]
        if not possible.size:
            return None
        chosen = possible[np.abs(possible - target).argmin()]
        anchors.append(chosen)
        minimum = chosen * limits["order"]
    return anchors


def fit_slope(sample, colors, low, high, anchor, *, shades=False):
    """Try to fit the face's mean brightness while keeping its material colours and their pattern."""
    from pixel import rgbs, to_palette

    wanted = float((sample[..., :3] @ LUMA).mean())
    if len(colors) < 2 or wanted <= 0:
        return None
    palette = rgbs(colors) if shades else None
    best = None
    for gain in np.geomspace(.625, 1.6, 17) * anchor / wanted:
        adjusted = sample.copy()
        adjusted[..., :3] = half_up(scaled(sample[..., :3], gain))
        rgb = shade_levels(adjusted[..., :3], palette) if shades else to_palette(adjusted, colors)[..., :3]
        light = rgb @ LUMA
        means = light.mean(axis=1)
        if np.any(means <= 0) or np.any(means + TIE < low) or np.any(means > high + TIE):
            continue
        score = (not np.any(light.std(axis=1) > TIE), abs(means.mean() - wanted))
        if best is None or score < best[0]:
            best = score, gain, means
    return None if best is None else best[1:]


def line_palette(palette, reference):
    """Choose a light or dark line in the material colour family whenever the palette allows it."""
    light = palette @ LUMA
    hue, saturation, _ = hsv(palette).T
    family = SYNTHESIS["lineColor"]
    ref_hue, ref_sat, _ = hsv(reference)
    difference = abs(hue_delta(ref_hue, hue))
    neutral = saturation < family["neutralSaturation"]
    same_hue = neutral if ref_sat < family["neutralSaturation"] else ~neutral & (difference <= family["hueDegrees"])
    same = same_hue & (neutral | (abs(saturation - ref_sat) <= family["saturation"]))
    nearest = saturation if ref_sat < family["neutralSaturation"] else np.where(neutral, 180, difference)

    def line(wanted, eligible, fallback):
        choices = np.flatnonzero(eligible & same)
        if not choices.size:
            choices = np.flatnonzero(eligible)
            if not choices.size:
                return palette[fallback]
            choices = choices[nearest[choices] == nearest[choices].min()]
        return palette[choices[abs(light[choices] - wanted @ LUMA).argmin()]]

    return same_hue, line


def shade_family(palette, material, *, adjacent=False):
    """Select one palette family from the material as a whole. Neutral colors can extend either end of a ramp."""
    reference = material.mean(axis=(0, 1))
    hue, saturation, _ = hsv(palette).T
    ref_hue, ref_sat, _ = hsv(reference)
    neutral = np.ptp(palette.astype(float), axis=1) <= 10
    related = abs(hue_delta(ref_hue, hue)) <= (58 if adjacent else 38)
    if np.ptp(reference) <= 5:
        related = saturation <= (.24 if adjacent else .18)
    family = neutral | (related & (saturation <= max(.22, ref_sat + .14)))
    if not family.any():
        family[np.argmin(abs(hue_delta(ref_hue, hue)) / 180 + abs(saturation - ref_sat))] = True
    return family


def shade_levels(rgb, palette):
    """Map a whole face by brightness so levels can merge without reversing order or changing hue."""
    light = palette @ LUMA
    slots = abs((rgb @ LUMA)[..., None] - light).argmin(axis=-1)
    return palette[slots]


def readable_shades(samples, finished, palette, family, neighbors):
    """Keep three ordered surface tones when palette fitting would flatten a face."""
    if all(shade_count(sample) >= 3 for sample in finished):
        return None
    lights = [sample @ LUMA for sample in samples]
    cuts = np.quantile(np.concatenate(lights), [.20, .62])
    if any(len(np.unique(np.digitize(light, cuts))) < 3 for light in lights):
        lower = max(np.unique(light)[0] for light in lights)
        upper = min(np.unique(light)[-1] for light in lights)
        choices = np.unique(np.concatenate(lights))
        pair = next((pair for pair in itertools.combinations(choices[(choices > lower) & (choices <= upper)], 2)
                     if all(len(np.unique(np.digitize(light, pair))) == 3 for light in lights)), None)
        if pair is None:
            return None
        cuts = pair
    values = np.concatenate(lights)
    targets = [np.mean(values[np.digitize(values, cuts) == i]) for i in range(3)]
    ceiling = max(np.max(sample @ LUMA) for sample in finished)
    levels = palette @ LUMA
    order = np.argsort(levels)
    # Extend into nearby shades before lifting the face, and keep stronger shifts as a last resort.
    dark = levels <= ceiling + TIE
    for allowed in (family & dark, neighbors & dark, neighbors, np.ones(len(palette), bool)):
        slots = order[allowed[order]]
        lights = levels[slots]
        first = np.r_[True, np.diff(lights) > TIE] if len(slots) else []
        slots = slots[first]
        if len(slots) >= 3:
            break
    else:
        return None
    ramp = min(itertools.combinations(slots, 3), key=lambda row: sum(
        abs(levels[index] - desired) for index, desired in zip(row, targets)))
    return cuts, palette[list(ramp)]


def shade_count(pixels):
    return len(np.unique(pixels, axis=0))


def palette_foot(light, lights, line, raw_foot, floor, size):
    limits = SYNTHESIS["checks"]
    ground = ground_colour(floor, size)
    dark = light * limits["foot"] <= lights.min() + TIE
    if ground is not None:
        floor_light = float(ground @ LUMA)
        dark &= light < floor_light
        separated = dark & (light * limits["foot"] <= floor_light + TIE)
        if separated.any():
            dark = separated
    return line(raw_foot, dark, light.argmin())


def palette_pieces(source, mapped, size, colors, floor, material=None, *, material_scale=None, readable=False):
    """Keep ordinary quantization where it holds, and draw the rules' lines in the palette."""
    from pixel import rgbs, to_palette

    pieces, drawn = from_atlas(source, size), from_atlas(mapped, size)
    original_colors = colors
    palette = rgbs(colors)
    light = palette @ LUMA
    limits = SYNTHESIS["checks"]
    lip, foot = line_rows(size)
    raw_foot = pieces[0]["top"][foot.start, size // 2, :3]
    edge = lip if lip.start < lip.stop else slice(0, lip.stop)
    raw_lip = pieces[0]["top"][edge, :, :3].mean(axis=(0, 1))
    if material is not None:
        variants = RULES["variants"]["max"]
        strip = (legacy_material_strip(material, size, variants) if material_scale is None
                 else material_strip(material, size, variants, scale=material_scale))
        reference = line_colour(strip)
    else:
        # Older inputs without the original material still have the drawn line colours.
        reference = raw_foot if raw_foot.max() - raw_foot.min() > 1 else raw_lip
    slope = slice(lip.stop, foot.start)
    maps = {role: face_map(role, size) for role in ROLES}
    coherent = False
    wanted = straight_lights(pieces, size, slope).mean(axis=0)
    if readable and material is not None and material_scale is not None:
        keep = shade_family(palette, material[..., :3])
        if keep.any():
            coherent = True
            palette, light = palette[keep], light[keep]
            colors = [color for color, use in zip(colors, keep) if use]

    all_palette = rgbs(original_colors)
    same_hue, line = line_palette(palette, reference)

    def apply_face(face, narrowed, gain=1):
        shades = rgbs(narrowed or colors) if coherent else None
        for original, tiles in zip(pieces, drawn):
            for role, (side, depth, _, mate) in maps.items():
                area = (side == FACES.index(face)) & (mate == side) & (depth >= slope.start) & (depth < slope.stop)
                pixels = original[role][area, None].copy()
                pixels[..., :3] = half_up(scaled(pixels[..., :3], gain))
                if coherent:
                    tiles[role][area, :3] = shade_levels(pixels[:, 0, :3], shades)
                else:
                    tiles[role][area, :3] = to_palette(pixels, narrowed)[:, 0, :3]

    if coherent:
        for face in LIGHT_ORDER:
            apply_face(face, colors)
    lights = straight_lights(drawn, size, slope)
    ramp = None
    if (np.any(lights[:, 1:] + TIE < lights[:, :-1] * limits["order"])
            or lights.min() <= 0 or lights.min() + TIE < light.min() * limits["foot"]
            or lights.max() * limits["rim"] > light.max() + TIE):
        ramp = palette_ramp(light, wanted, limits)
    if ramp is not None:
        ceilings = [*(value / limits["order"] for value in ramp[1:]), light.max() / limits["rim"]]
        hue_colors = colors if coherent else [color for color, keep in zip(colors, same_hue) if keep]
        low = light.min() * limits["foot"]
        ends = join_width(size)
        for face, anchor, high in zip(LIGHT_ORDER, ramp, ceilings):
            _, depth, along, _ = maps[face]
            inside = (depth >= slope.start) & (depth < slope.stop) & (along >= ends) & (along < size - ends)
            sample = np.stack([variant[face][inside] for variant in pieces])
            narrowed = hue_colors
            fit = fit_slope(sample, narrowed, low, high, anchor, shades=coherent)
            if fit is None and len(narrowed) != len(colors):
                narrowed = colors
                fit = fit_slope(sample, narrowed, low, high, anchor)
            if fit is None:
                allowed = (light >= anchor - TIE) & (light <= high + TIE)
                narrowed = [color for color, keep in zip(colors, allowed) if keep]
                gain = 1
            else:
                gain, means = fit
            apply_face(face, narrowed, gain)
            low = (high if fit is None else means) * limits["order"]
        lights = straight_lights(drawn, size, slope)

    if coherent:
        neighbors = shade_family(all_palette, material[..., :3], adjacent=True)
        for index, face in enumerate(FACES):
            sample = [(variant[face][slope, :, :3]).reshape(-1, 3) for variant in pieces]
            finished = [(variant[face][slope, :, :3]).reshape(-1, 3) for variant in drawn]
            repair = readable_shades(sample, finished, all_palette, keep, neighbors)
            if repair is None:
                continue
            cuts, shades = repair
            for original, tiles in zip(pieces, drawn):
                for role, (side, depth, _, mate) in maps.items():
                    area = (side == index) & (mate == side) & (depth >= slope.start) & (depth < slope.stop)
                    tiles[role][area, :3] = shades[np.digitize(original[role][area, :3] @ LUMA, cuts)]
        lights = straight_lights(drawn, size, slope)

    foot_colour = palette_foot(light, lights, line, raw_foot, floor, size)
    # The whole atlas shares one lip. If the textured part would pull the combined rim below the required ratio,
    # raise that part only as much as needed, so it doesn't take an overly bright lip to make a dark rim read.
    rim_min = float(lights.max() * limits["rim"])
    lip_colour = line(raw_lip, light + TIE >= rim_min, light.argmax())
    if edge.start:
        flat = straight_lights(drawn, size, slice(0, edge.start))
        flat_min = (lights * limits["rim"] * edge.stop - float(lip_colour @ LUMA) * (edge.stop - edge.start)) / edge.start
        if np.any(flat + TIE < flat_min):
            bright = [color for color, value in zip(colors, light) if value + TIE >= flat_min.max()]
            for original, tiles in zip(pieces, drawn):
                for role, (_, depth, _, _) in maps.items():
                    area = depth < edge.start
                    tiles[role][area, :3] = to_palette(original[role][area, None], bright or [colors[light.argmax()]])[:, 0, :3]
    for original, tiles, row in zip(pieces, drawn, lights):
        for role, (face, depth, _, mate) in maps.items():
            rgb = tiles[role][..., :3]
            rgb[(depth >= edge.start) & (depth < edge.stop)] = lip_colour
            rgb[depth >= foot.start] = foot_colour
            diagonal = diagonal_cells(face, depth, mate, slope)
            if not diagonal.any():
                continue
            _, a, b = role.split("-")
            pair = row[[LIGHT_ORDER.index(a), LIGHT_ORDER.index(b)]]
            outer = role.startswith("outer")
            eligible = light < pair.min() if outer else light > pair.max()
            fallback = light.argmin() if outer else light.argmax()
            rgb[diagonal] = line(original[role][diagonal, :3].mean(axis=0), eligible, fallback)
    return mapped


def turn_room(rows, turns):
    for _ in range(turns % 4):
        rows = ["".join(row) for row in zip(*reversed(rows))]
    return rows


def render_room(pieces, rows, floor=None):
    """A sample room put together the way the game draws it: floor, then walls. Exits stay empty."""
    size = pieces[0][ROLES[0]].shape[0]
    cells, floor_cells = room_cells(rows)
    room = Image.new("RGBA", (max(map(len, rows)) * size, len(rows) * size), "#242836")
    tile = Image.fromarray(floor_tile(floor, size))
    for x, y in floor_cells:
        room.paste(tile, (x * size, y * size))
    for (x, y), (role, _) in cells.items():
        room.paste(Image.fromarray(pieces[variant_at(x, y, len(pieces))][role]), (x * size, y * size))
    return np.asarray(room)


def floor_tile(floor, size):
    """One opaque floor cell, the same one in the sample rooms and in the floor checks: the top-left cell of the given
    floor picture, which repeats first when it is smaller than a cell. A plain grey when no floor was chosen."""
    if floor is None:
        return np.full((size, size, 4), (106, 98, 89, 255), np.uint8)
    rgb = np.asarray(floor)[..., :3]
    rgb = np.tile(rgb, (-(-size // rgb.shape[0]), -(-size // rgb.shape[1]), 1))[:size, :size]
    return np.concatenate((rgb, np.full((*rgb.shape[:2], 1), 255, np.uint8)), axis=2)


def ground_colour(floor, size):
    return None if floor is None else floor_tile(floor, size)[..., :3].mean(axis=(0, 1))


def longest_run(flags):
    edges = np.flatnonzero(np.diff(np.r_[False, flags, False]))
    return int((edges[1::2] - edges[::2]).max()) if len(edges) else 0


def seam_limits(size):
    """How many of the `size` touching pixel pairs may differ before a join counts as broken: a share of the edge
    (6 of 32, the drawing test's limit), or a shorter unbroken run (4 of 32)."""
    spec = SYNTHESIS["checks"]["seam"]
    return max(1, math.ceil(size * spec["share"])), max(2, int(size * spec["run"]))


def seam_issues(pieces):
    """Joins whose edge colours differ, over every two pieces that can touch (`PAIRS`) in every two variants that can:
    a cell draws the variant after the one of the cell to its left and of the cell above."""
    size = pieces[0][ROLES[0]].shape[0]
    difference = SYNTHESIS["checks"]["seam"]["difference"]
    count, run = seam_limits(size)
    issues = []
    for direction, role, other in PAIRS:
        for variant, tiles in enumerate(pieces):
            after = (variant + 1) % len(pieces)
            a, b = tiles[role], pieces[after][other]
            first, second = (a[:, -1], b[:, 0]) if direction == "x" else (a[-1], b[0])
            jumps = np.abs(first[:, :3].astype(int) - second[:, :3]).sum(axis=1) > difference
            if int(jumps.sum()) >= count or longest_run(jumps) >= run:
                issues.append({"direction": direction, "pieces": [role, other], "variants": [variant, after],
                               "pixels": int(jumps.sum())})
    return issues, len(PAIRS) * len(pieces)


def seam_check(pieces, shown=6):
    """The `boxSeams` check row: no join between two pieces that can touch is broken. Names the first broken joins,
    each piece with its variant row counted from 1."""
    issues, pairs = seam_issues(pieces)
    where = [f"{a} {i + 1}–{b} {j + 1}" for (a, b), (i, j) in ((issue["pieces"], issue["variants"]) for issue in issues)]
    more = f" 외 {len(where) - shown}곳" if len(where) > shown else ""
    return {"id": "boxSeams", "ok": not issues,
            "detail": f"이음 {pairs}곳 중 끊긴 곳 {len(issues)}곳" + (" · " + ", ".join(where[:shown]) + more if where else "")}


def face_colours(pieces, settings=None):
    """(faces, rims, feet, twins). faces: {role: {face: mean RGB}} of each face's sloping part (no rim, foot, joined
    end columns or corner diagonal), over the given variants. rims, feet: the same for the rim and the foot of the
    straight pieces. twins: {corner: {face: mean RGB}} of the straight piece's face at the very depths and places
    along the wall the corner shows, so a corner is compared with the same pixels of the material."""
    size = pieces[0][ROLES[0]].shape[0]
    rim, foot = bands(size, settings)
    ends = join_width(size)
    faces, rims, feet, twins, straight = {}, {}, {}, {}, {}
    for role in (*STRAIGHT, *(role for role in ROLES if role not in STRAIGHT)):
        face, depth, along, mate = face_map(role, size)
        inside = (along >= ends) & (along < size - ends) & (mate == face)
        stack = np.stack([tiles[role][..., :3] for tiles in pieces]).astype(float)
        faces[role] = {}
        for index, name in enumerate(FACES):
            part = (face == index) & (depth >= rim) & (depth < size - foot) & inside
            if not part.any():
                continue
            faces[role][name] = stack[:, part].mean(axis=(0, 1))
            if role not in STRAIGHT:
                # The pixel of the straight piece `name` that is as deep and as far along its wall.
                far = size - 1 - depth[part]
                y, x = {"top": (depth[part], along[part]), "bottom": (far, along[part]),
                        "left": (along[part], depth[part]), "right": (along[part], far)}[name]
                twins.setdefault(role, {})[name] = straight[name][:, y, x].mean(axis=(0, 1))
        if role in STRAIGHT:
            straight[role] = stack
            rims[role] = stack[:, (depth < rim) & inside].mean(axis=(0, 1))
            feet[role] = stack[:, (depth >= size - foot) & inside].mean(axis=(0, 1))
    return faces, rims, feet, twins


def named(items, shown=6):
    """The first few of a list of places, and how many more there are."""
    return (", ".join(items[:shown]) + (f" 외 {len(items) - shown}곳" if len(items) > shown else "")) or "없음"


def light_checks(pieces, floor=None, settings=None, *, palette=None):
    """The checks on finished pieces (after the palette step and a person's touch): the faces keep the order of the
    light, a face looks the same in a corner as on its own wall, the rim and the foot read, and the wall stands apart
    from the floor (by its colour, or by the foot line between them). Every variant is checked on its own: a cell of
    the room draws one variant, so one that lost its light is seen even when the four together look right. A place
    is named with its variant row, counted from 1. Brightness is compared as a ratio, so a dark material is held to
    the same rule as a light one. `floor` is the floor picture the room will have, or None to skip what needs it."""
    limits = SYNTHESIS["checks"]
    size = pieces[0][ROLES[0]].shape[0]
    ground = ground_colour(floor, size)
    order = LIGHT_ORDER[::-1]

    def clearly(brighter, darker, ratio):
        return brighter > 0 and brighter + TIE >= darker * ratio

    weakest, mixed, uneven, flat, near, light_feet = None, [], [], [], [], []
    for number, tiles in enumerate(pieces, 1):
        faces, rims, feet, twins = face_colours([tiles], settings)
        light = {role: float(faces[role][role] @ LUMA) for role in STRAIGHT}
        foot = {role: float(feet[role] @ LUMA) for role in STRAIGHT}
        apart = min(light[a] / light[b] if light[b] else math.inf for a, b in zip(order, order[1:])) if light["top"] or light["left"] or light["right"] else 0
        if weakest is None or apart < weakest[0]:
            weakest = apart, number, light
        if not all(clearly(light[a], light[b], limits["order"]) for a, b in zip(order, order[1:])):
            mixed.append(str(number))
        uneven += [f"{role} {name} {number}" for role, parts in twins.items() for name, twin in parts.items()
                   if abs(float((faces[role][name] - twin) @ LUMA)) > limits["sameFace"] * float(twin @ LUMA)]
        flat += [f"{role} {number}" for role in STRAIGHT if not clearly(float(rims[role] @ LUMA), light[role], limits["rim"])
                 or not clearly(light[role], foot[role], limits["foot"])]
        if ground is None:
            continue
        # A face the colour of the floor still stands apart when the foot line between them is clearly darker than both.
        near += [f"{role} {number}" for role in STRAIGHT
                 if float(np.linalg.norm(oklab(faces[role][role]) - oklab(ground))) < limits["floor"]
                 and not clearly(min(light[role], float(ground @ LUMA)), foot[role], limits["foot"])]
        light_feet += [f"{role} {number}" for role in STRAIGHT if foot[role] >= float(ground @ LUMA)]
    _, number, light = weakest
    rows = [
        {"id": "boxLight", "ok": not mixed,
         "detail": "면 밝기 " + " > ".join(f"{role} {light[role]:.1f}" for role in order)
                   + f" (변형 {number}, 이웃한 면의 {limits['order']}배 이상)" + (" · 순서가 무너진 변형 " + ", ".join(mixed) if mixed else "")},
        {"id": "boxFaces", "ok": not uneven, "detail": "모서리와 곧은 면의 밝기가 다른 곳 · " + named(uneven)},
        {"id": "boxRim", "ok": not flat, "detail": "윗단이나 벽 밑 줄이 면과 구별되지 않는 면 · " + named(flat)},
    ]
    if ground is None:
        return rows
    foot_detail = "벽 밑 줄이 바닥보다 어둡지 않은 면 · " + named(light_feet)
    if light_feet and palette is not None:
        from pixel import rgbs
        if min(rgbs(palette) @ LUMA) >= float(ground @ LUMA):
            foot_detail = "팔레트에 바닥보다 어두운 색이 없습니다."
    return [*rows,
            {"id": "boxFloor", "ok": not near, "detail": "바닥과 색이 가까운 면 · " + named(near)},
            {"id": "boxFoot", "ok": not light_feet, "detail": foot_detail}]
