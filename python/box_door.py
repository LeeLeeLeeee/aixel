"""Draw the door frames of a top-down 「상자 안」 wall set by rule (W96, docs/contracts/w96-box-door.md).

One door frame is one cell in a wall line. The rule draws it in the wall's own depth (0 at the wall's outer edge,
size − 1 at the room) and along the wall, then turns it to each of the four walls the way `box_wall.face_map` turns a
straight piece. So the four sides share their size, jamb, threshold and light. The colours of the jamb, the passage
and the threshold come from the finished wall pieces (after the palette and a person's touch); only the door leaf
brings a material of its own, lit like the wall face it stands in. Pure functions, no files.
"""
import json
import math

import numpy as np
from PIL import Image

import box_wall as wall

RULES = json.loads((wall.RULE_FOLDER / "boxDoorSynthesis.json").read_text(encoding="utf-8"))
SIDES = tuple(RULES["sides"])
STATES = tuple(RULES["states"])
FACE_OF = RULES["sides"]
LUMA = wall.LUMA
# The sample room's door cells and the side each faces: the floor next to it tells the wall it stands in.
SIDE_OF_FLOOR = {(0, 1): "up", (0, -1): "down", (1, 0): "side", (-1, 0): "side-right"}
LABELS = {"doorSeams": "문틀과 벽 이음", "doorLight": "문짝 밝기 순서", "doorStates": "상태끼리 같은 틀"}


def parts(size):
    """Widths in pixels: jamb, threshold, the threshold's line and the rows under it, leaf outline, lock plate and hole."""
    rim, _ = wall.bands(size)
    lip = wall.lip_rows(size, rim)
    jamb = max(2, wall.whole(size * RULES["jamb"]["width"]))
    threshold = max(lip + 2, wall.whole(size * RULES["threshold"]["depth"]))
    gap = max(1, wall.whole(size * RULES["threshold"]["gap"]))
    outline = max(1, wall.whole(size * RULES["leaf"]["outline"]))
    plate = max(2, wall.whole(size * RULES["lock"]["plate"]))
    hole = max(1, min(plate - 2, wall.whole(size * RULES["lock"]["hole"])))
    return {"jamb": jamb, "threshold": threshold, "lip": max(1, lip), "gap": gap, "outline": outline,
            "plate": plate, "hole": hole}


def to_depth(picture, face):
    """A picture of one cell as (depth, along, …), the way the straight piece `face` reads: depth 0 at its rim."""
    return {"top": picture, "bottom": picture[::-1], "left": picture.swapaxes(0, 1),
            "right": picture[:, ::-1].swapaxes(0, 1)}[face]


def from_depth(picture, face):
    """`to_depth` undone: the (depth, along) picture laid out on the cell of the wall `face`."""
    return {"top": picture, "bottom": picture[::-1], "left": picture.swapaxes(0, 1),
            "right": picture.swapaxes(0, 1)[:, ::-1]}[face]


def most_common(pixels):
    """The colour that covers most of the given pixels (RGB rows); the first one on a tie."""
    colours, counts = np.unique(pixels.reshape(-1, pixels.shape[-1]), axis=0, return_counts=True)
    return colours[counts.argmax()]


def wall_colours(pieces, face):
    """What the frame takes from the finished wall `face`: its end column (every variant ends alike, so it meets any
    of them), its rim, lit edge and foot colours (each the commonest colour of those rows of the first variant) and
    the brightness of its face over every variant, which the door leaf takes so it is lit like the wall it stands in."""
    picture = to_depth(pieces[0][face], face)
    size = picture.shape[0]
    rim, foot = wall.bands(size)
    lip = wall.lip_rows(size, rim)
    return {
        "edge": picture[:, -1].copy(),
        "rim": most_common(picture[:max(1, rim - lip), :, :3]),
        "lip": most_common(picture[rim - lip:rim, :, :3]) if lip else most_common(picture[:rim, :, :3]),
        "foot": most_common(picture[size - foot:, :, :3]),
        "face": wall_light(pieces)[face],
    }


def wall_light(pieces):
    """{face: brightness} of each straight wall face over every variant, measured as the wall set's own light check does."""
    faces = wall.face_colours(pieces)[0]
    return {face: float(faces[face][face] @ LUMA) for face in wall.STRAIGHT}


def leaf_sample(leaf, size):
    """The door leaf's material at the wall's scale: one `size` square, toned like a wall material, in its colours."""
    strip = wall.toned(wall.material_strip(leaf, size, 1))
    return strip[:, :size].astype(float)


def leaf_gain(depth_rows):
    """Brightness of the leaf per depth row as a share of its mean: darker toward its foot, as a wall face slopes."""
    step = np.arange(depth_rows) / max(1, depth_rows - 1)
    ramp = 1 + (wall.SYNTHESIS["slope"] - 1) * step
    return ramp / ramp.mean()


def frame(pieces, leaf, side, state):
    """One door frame, RGBA, every pixel opaque. `pieces` is the finished wall set (`box_wall.from_atlas`), `leaf` the
    door leaf's (depth, along) material sample (`leaf_sample`) or None for a set without a closed leaf."""
    face = FACE_OF[side]
    colours = wall_colours(pieces, face)
    size = pieces[0][face].shape[0]
    p = parts(size)
    rgb = np.zeros((size, size, 3), float)
    rgb[:] = colours["rim"][:3]
    opening = slice(p["jamb"], size - p["jamb"])
    passage = size - p["threshold"]
    # The jambs: the wall's own end column where it meets the wall, its lit edge, then the flat end of the wall.
    rgb[:, 0] = rgb[:, -1] = colours["edge"][:, :3]
    rgb[:, 1] = rgb[:, -2] = colours["lip"]
    # The passage behind the door, as dark as the wall's foot.
    rgb[:passage, opening] = colours["foot"]
    # The threshold: flat like the wall's rim, with the rim's lit edge toward the room.
    line = size - p["gap"] - p["lip"]
    rgb[line:line + p["lip"], opening] = colours["lip"]
    if state in ("closed", "locked") and leaf is not None:
        mean = float((leaf[:passage, opening] @ LUMA).mean())
        gain = leaf_gain(passage)[:, None] * colours["face"] / max(mean, 1)
        lit = wall.scaled(leaf[:passage, opening], np.repeat(gain, size - 2 * p["jamb"], axis=1))
        rgb[:passage, opening] = lit
        o = p["outline"]
        rgb[:passage, p["jamb"]:p["jamb"] + o] = colours["foot"]
        rgb[:passage, size - p["jamb"] - o:size - p["jamb"]] = colours["foot"]
        rgb[passage - o:passage, opening] = colours["foot"]
        if state == "locked":
            top = (passage - p["plate"]) // 2
            left = (size - p["plate"]) // 2
            rgb[top:top + p["plate"], left:left + p["plate"]] = colours["lip"]
            inner = (p["plate"] - p["hole"]) // 2
            rgb[top + inner:top + inner + p["hole"], left + inner:left + inner + p["hole"]] = colours["foot"]
    rgba = np.concatenate((wall.half_up(rgb), np.full((size, size, 1), 255.)), axis=2).astype(np.uint8)
    return from_depth(rgba, face).copy()


def compose(pieces, leaf, states=STATES):
    """{side: {state: frame}} for the four sides and the given states (`closed` and `open` always)."""
    return {side: {state: frame(pieces, leaf, side, state) for state in states} for side in SIDES}


def atlas(doors, states=STATES):
    """doors.png: one row per side (`SIDES` order), one column per state (the given order)."""
    return np.concatenate([np.concatenate([doors[side][state] for state in states], axis=1) for side in SIDES])


def from_atlas(picture, size, states=STATES):
    picture = np.asarray(picture)
    return {side: {state: picture[row * size:(row + 1) * size, column * size:(column + 1) * size]
                   for column, state in enumerate(states)} for row, side in enumerate(SIDES)}


def room_doors(rows):
    """{door cell: side} of a sample room's `D` cells, from the floor beside each."""
    floor = {(x, y) for y, row in enumerate(rows) for x, char in enumerate(row) if char == "."}
    doors = {}
    for y, row in enumerate(rows):
        for x, char in enumerate(row):
            if char == "D":
                doors[x, y] = next(side for (dx, dy), side in SIDE_OF_FLOOR.items() if (x + dx, y + dy) in floor)
    return doors


def render_room(pieces, shades, doors, state, floor=None, rows=wall.DOOR_ROOM):
    """The wall set's door room the way the game draws it, with every door frame in the given state."""
    room = Image.fromarray(wall.render_room(pieces, shades, rows, floor))
    size = pieces[0][wall.ROLES[0]].shape[0]
    for (x, y), side in room_doors(rows).items():
        room.paste(Image.fromarray(doors[side][state]), (x * size, y * size))
    return np.asarray(room)


def seam_issues(doors, pieces):
    """Doors whose two ends do not meet every variant of their wall: the frame's end columns against the wall's."""
    difference = wall.SYNTHESIS["checks"]["seam"]["difference"]
    issues = []
    for side, frames in doors.items():
        face = FACE_OF[side]
        size = pieces[0][face].shape[0]
        count, run = wall.seam_limits(size)
        for state, picture in frames.items():
            mine = to_depth(picture, face)
            for variant, tiles in enumerate(pieces):
                theirs = to_depth(tiles[face], face)
                for a, b in ((theirs[:, -1], mine[:, 0]), (mine[:, -1], theirs[:, 0])):
                    jumps = np.abs(a[:, :3].astype(int) - b[:, :3]).sum(axis=1) > difference
                    if int(jumps.sum()) >= count or wall.longest_run(jumps) >= run:
                        issues.append(f"{side} {state} · 벽 {variant + 1}")
                        break
    return issues


def leaf_light(doors):
    """{side: mean brightness} of the closed leaf: the passage between the jambs, outline left out."""
    light = {}
    for side, frames in doors.items():
        if "closed" not in frames:
            continue
        picture = to_depth(frames["closed"], FACE_OF[side])
        p = parts(picture.shape[0])
        o = p["outline"]
        part = picture[:picture.shape[0] - p["threshold"] - o, p["jamb"] + o:picture.shape[0] - p["jamb"] - o, :3]
        light[side] = float((part.reshape(-1, 3) @ LUMA).mean())
    return light


def state_changes(doors):
    """Sides whose states differ outside the passage: opening a door must not move its jambs or threshold."""
    changed = []
    for side, frames in doors.items():
        picture = to_depth(next(iter(frames.values())), FACE_OF[side])
        p = parts(picture.shape[0])
        outside = np.ones(picture.shape[:2], bool)
        outside[:picture.shape[0] - p["threshold"], p["jamb"]:picture.shape[0] - p["jamb"]] = False
        first = picture[outside]
        changed += [f"{side} {state}" for state, other in frames.items()
                    if int((to_depth(other, FACE_OF[side])[outside] != first).any(axis=-1).sum()) > RULES["checks"]["states"]]
    return changed


def checks(doors, pieces):
    """05's rows on the finished frames: they meet the wall, the closed leaves keep the wall's order of light, and the
    states differ only in the passage."""
    order = ("down", "side-right", "side", "up")
    seams = seam_issues(doors, pieces)
    light = leaf_light(doors)
    rows = [{"id": "doorSeams", "ok": not seams, "detail": "벽과 이어지지 않는 문틀 · " + wall.named(seams)}]
    if len(light) == len(SIDES):
        # The leaves keep their walls' order of light, and each is lit by the same share of its wall face's light, so
        # the four read as one light. Not a fixed ratio between sides: a leaf cannot stand apart more than its wall.
        faces = wall_light(pieces)
        share = {side: light[side] / max(faces[FACE_OF[side]], 1) for side in SIDES}
        spread = max(share.values()) / max(min(share.values()), 1e-6)
        ok = all(light[a] > light[b] for a, b in zip(order, order[1:])) and spread <= 1 + RULES["checks"]["spread"]
        rows.append({"id": "doorLight", "ok": ok, "detail": "닫힌 문짝 밝기(벽 면) " + " > ".join(
            f"{side} {light[side]:.1f}({faces[FACE_OF[side]]:.1f})" for side in order)
            + f" · 벽 면 대비 차이 {(spread - 1) * 100:.0f}% (최대 {RULES['checks']['spread'] * 100:.0f}%)"})
    changed = state_changes(doors)
    rows.append({"id": "doorStates", "ok": not changed, "detail": "문짝 밖이 다른 상태 · " + wall.named(changed)})
    return rows
