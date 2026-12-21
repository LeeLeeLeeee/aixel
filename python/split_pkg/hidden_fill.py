"""Reconstruct hidden pixels and import hand-drawn fills."""
from hashlib import sha256

import numpy as np
import rig2d
from PIL import Image

from part_checks import JOINT_ANGLE, MOTION_RULES, joint_radius, joint_size, moving_joints, rotate
from rig_io import replace_bytes, write_json
from image_ops import label_components as label, N4, N8

from .geometry import along, half_thickness, HIDDEN_PX, joints_of, part_text, read, segments
from .segment import cleared_hidden, grow, held, line_mask, model_silhouettes, part_bones, small_pieces, surface


def seam_underpaint(rig, slots, images, parts, locked, line=None):
    """Extend a covered attachment where turning the joint would expose a gap."""
    by_name = dict(zip((s["part"] for s in slots), images))
    order = {name: i for i, name in enumerate(by_name)}
    masks = {name: img[..., 3] > 0 for name, img in by_name.items()}
    blocked = np.zeros(images[0].shape[:2], bool) if locked is None else locked.copy()
    for edit in rig.get("edits", []):
        for x, y in edit["cells"]:
            if 0 <= y < blocked.shape[0] and 0 <= x < blocked.shape[1]:
                blocked[y, x] = True
    cleared = cleared_hidden(rig.get("edits", []))
    yy, xx = np.ogrid[:blocked.shape[0], :blocked.shape[1]]
    joints = list(moving_joints(rig, masks))
    parents = {joint["part"]: joint["parent"] for joint in joints}
    covered_at_rest = np.logical_or.reduce(list(masks.values()))
    count = 0

    def available(name, seam):
        result = seam.copy()
        for x, y in cleared.get(name, ()):
            if 0 <= y < result.shape[0] and 0 <= x < result.shape[1]:
                result[y, x] = False
        return result

    for joint in joints:
        child = joint["part"]
        if not masks[child].any():
            continue
        # A thin attachment can leave the seam next to a larger ancestor instead.
        behind, in_front = [], []
        parent = parents.get(child)
        while parent is not None:
            if masks[parent].any():
                (behind if order[parent] < order[child] else in_front).append(parent)
            parent = parents.get(parent)
        width, wrong_side = joint_size(rig, joint, masks[child])
        if wrong_side or not (behind or in_front):
            continue
        radius = max(joint_radius(width), width / 2 + 2)
        x, y = joint["pivot"]
        near = ~blocked & ((xx - x) ** 2 + (yy - y) ** 2 <= radius ** 2)
        poses = [{**rig2d.SETUP, "rot": {joint["joint"]: angle}} for angle in (-JOINT_ANGLE, JOINT_ANGLE)]
        gaps = [covered_at_rest & (rig2d.compose(rig, parts, pose, cache={})[0][..., 3] == 0) for pose in poses]
        seam = near & masks[child] & (gaps[0] | gaps[1])
        # A stationary back layer can fill the exposed cells directly.
        for _ in range(2):
            for parent in behind:
                back = by_name[parent]
                own = back[..., 3] > 0
                add = available(parent, seam) & ~own & grow(own)
                if not add.any():
                    continue
                colors = continued(back, add, own, line)
                if colors is None:
                    continue
                back = back.copy()
                back[add] = colors
                by_name[parent] = back
                parts[parent] = {"at": [0, 0], "img": back}
                count += int(add.sum())
                seam &= ~add
        if not in_front:
            continue
        # The back layer can also be the one that turns. Bring the exposed area back to its setup position.
        gaps = [covered_at_rest & (rig2d.compose(rig, parts, pose, cache={})[0][..., 3] == 0) for pose in poses]
        toward_gap = rotate(gaps[0], joint["pivot"], JOINT_ANGLE) | rotate(gaps[1], joint["pivot"], -JOINT_ANGLE)
        cover = np.logical_or.reduce([masks[parent] for parent in in_front])
        seam = available(child, near & cover & toward_gap)
        back = by_name[child].copy()
        filled = 0
        for _ in range(2):
            own = back[..., 3] > 0
            add = seam & ~own & grow(own)
            if not add.any():
                break
            colors = continued(back, add, own, line)
            if colors is None:
                break
            back[add] = colors
            filled += int(add.sum())
        if not filled:
            continue
        previous = parts[child]
        parts[child] = {"at": [0, 0], "img": back}
        new_gaps = [covered_at_rest & (rig2d.compose(rig, parts, pose, cache={})[0][..., 3] == 0) for pose in poses]
        if any((b & ~a).any() for a, b in zip(gaps, new_gaps)) or not any((a & ~b).any() for a, b in zip(gaps, new_gaps)):
            parts[child] = previous
            continue
        by_name[child] = back
        count += filled
    return count


def hull(mask):
    """Cells inside the convex hull of the mask's cells, edges included. Measured on cell positions, not corners, so
    the hull of a filled hull is the same hull and filling again adds nothing."""
    ys, xs = np.nonzero(mask)
    pts = sorted(set(zip(xs.tolist(), ys.tolist())))

    def side(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lo, hi = [], []
    for out, seq in ((lo, pts), (hi, pts[::-1])):
        for q in seq:
            while len(out) >= 2 and side(out[-2], out[-1], q) <= 0:
                out.pop()
            out.append(q)
    poly = lo[:-1] + hi[:-1]
    if len(poly) < 3:
        return mask.copy()
    yy, xx = np.mgrid[0:mask.shape[0], 0:mask.shape[1]]
    inside = np.ones(mask.shape, bool)
    for (x0, y0), (x1, y1) in zip(poly, poly[1:] + poly[:1]):
        inside &= (x1 - x0) * (yy - y0) - (y1 - y0) * (xx - x0) >= 0
    return inside


def opened(mask):
    """Shrink then grow by an octagon 5 cells across: corners and thin strips go, round shapes stay."""
    def octagon(m):
        return grow(grow(m, N4))
    return octagon(~octagon(~mask))


def limbs(rig, slots, images):
    """{part index: (bone lines between two joints, half thickness)} for the parts that are limbs: not the root part,
    not a held part, at least one bone between two joints. The thickness is measured once on the cells the picture
    shows of the part as cut and kept in rig.json "thickness" (run()), so filling again does not grow the parts."""
    seg = segments(rig)
    radius = {b["name"]: b.get("radius", 1) for b in rig["bones"]}
    root = next(b["name"] for b in rig["bones"] if b["parent"] is None)
    skip = set(held(rig, slots))
    top = np.full(images[0].shape[:2], -1)
    for i, img in enumerate(images):
        top[img[..., 3] > 0] = i
    kept = rig.get("thickness", {})
    out = {}
    for i, (s, bones) in enumerate(zip(slots, part_bones(slots))):
        lines = [seg[n] for n in bones if not seg[n][2] and np.hypot(*(seg[n][1] - seg[n][0])) >= 1]
        if lines and root not in bones and i not in skip and (top == i).any():
            out[i] = (lines, kept.get(s["part"]) or half_thickness(top == i, lines, max(radius[n] for n in bones)))
    return out


def caps(rig, slots, images, locked, guides=None):
    """Where two limbs meet at a joint (elbow, knee, ankle), the one drawn in front gets a copy of the shown cells of
    the one behind within its half thickness of the joint and joined to it: its end is round over the joint, and the
    limb behind keeps its own drawing there under it. A joint cut flat shows the cut as soon as it bends (2026-11-21
    rock golem); moving the cells instead left the limb behind without its drawing at the joint. Joints with the
    torso are left to whole(): the shoulder and hip belong to the drawing's own judgement (a shoulder stone, moss over
    the hip), not to a circle. Cells the edits put in a part are not copied. The copy has the colours shown, so the
    picture stays. images change in place; {part: cells}."""
    names = [s["part"] for s in slots]
    of = {n: i for i, bones in enumerate(part_bones(slots)) for n in bones}
    shapes = limbs(rig, slots, images)
    h, w = images[0].shape[:2]
    yy, xx = np.mgrid[0:h, 0:w]
    taken = {}
    for b in rig["bones"]:
        if b["parent"] is None or b["name"] not in of or b["parent"] not in of or of[b["name"]] == of[b["parent"]]:
            continue
        front, back = max(of[b["name"]], of[b["parent"]]), min(of[b["name"]], of[b["parent"]])
        if front not in shapes or back not in shapes:
            continue
        top = np.full((h, w), -1)
        for i, img in enumerate(images):
            top[img[..., 3] > 0] = i
        x, y = b["pivot"]
        own = images[front][..., 3] > 0
        near = (np.hypot(xx - x, yy - y) <= shapes[front][1]) & (top == back) & ~locked
        if guides is not None:
            near &= guides.allowed[front]
        lab, _ = label(own | near, N8)
        move = near & np.isin(lab, np.unique(lab[own]))   # only cells joined to the part, never a loose piece
        if move.any():
            images[front][move] = images[back][move]
            taken[names[front]] = taken.get(names[front], 0) + int(move.sum())
    return taken


STUB_PX = 2       # a limb whose nearest cell is farther than this from one of its joints is a stub


def stub(rig, slots, images):
    """[(part, joint)] for limbs (limbs()) with no cell of their own, hidden fill included, within STUB_PX of one of
    their joints (not the tips): a thigh whose hip cells went to the torso is a stub hanging under the hip, which
    shows as soon as it turns (2026-11-22, research list 12)."""
    names = [s["part"] for s in slots]
    out = []
    for i in limbs(rig, slots, images):
        ys, xs = np.nonzero(images[i][..., 3])
        for n in part_bones(slots)[i]:
            for x, y in joints_of(rig, n):
                if np.hypot(xs - x, ys - y).min() > STUB_PX and (names[i], [x, y]) not in out:
                    out.append((names[i], [x, y]))
    return out


def attached(own, add):
    """The cells of add in a piece (8 neighbours) with a cell of own."""
    lab, _ = label(own | add, N8)
    return add & np.isin(lab, np.unique(lab[own]))


def fill_limits(rig, slots, images, silhouettes):
    """Keep the model silhouette plus paint exposed behind a turning neighbour in the joint check."""
    shape = images[0].shape[:2]
    limits = {i: mask.copy() for i, mask in enumerate(silhouettes) if mask.any()}
    if not limits:
        return limits
    # Measure only the visible drawing. A large hidden fill must not widen its own joint.
    top = np.full(shape, -1)
    for i, img in enumerate(images):
        top[img[..., 3] > 0] = i
    indices = {s["part"]: i for i, s in enumerate(slots)}
    yy, xx = np.ogrid[:shape[0], :shape[1]]
    for joint in moving_joints(rig, indices):
        child = indices[joint["part"]]
        back, front = sorted((child, indices[joint["parent"]]))
        if back not in limits:
            continue
        width, _ = joint_size(rig, joint, top == child)
        x, y = joint["pivot"]
        near = (xx - x) ** 2 + (yy - y) ** 2 <= joint_radius(width) ** 2
        cover = top == front
        for angle in (-JOINT_ANGLE, JOINT_ANGLE):
            limits[back] |= near & cover & ~rotate(cover, joint["pivot"], angle)
    return limits


def limit_fill(rig, slots, images, additions, *, cutting=False):
    """Clip proposed paint for cuts and reviews alike. Only a new cut can trim its own underpaint."""
    hidden = hidden_of(images)
    ratio = MOTION_RULES["fillAreaRatio"]
    silhouettes = model_silhouettes(rig, slots, images[0].shape[:2])
    for i, limit in fill_limits(rig, slots, images, silhouettes).items():
        visible = (images[i][..., 3] > 0) & ~hidden[i]
        area = silhouettes[i].sum()
        # A detached or undersized projection cannot describe the painted part.
        if visible.sum() > area * ratio or not (visible & grow(silhouettes[i])).any():
            continue
        # Preserve small overlaps. Trimming those turns a round shin into a thick outline.
        fill = hidden[i] if additions[i] is None else hidden[i] | additions[i]
        if (fill & ~limit).sum() <= max(MOTION_RULES["maxExposedFillPx"], area * ratio):
            continue
        if cutting:
            images[i][hidden[i] & ~limit] = 0
        if additions[i] is not None:
            additions[i] = attached(images[i][..., 3] > 0, additions[i] & limit)


def whole(rig, slots, images, guides=None):
    """Per part, the cells the whole part should have that parts drawn later hide and it lacks (None: left as cut).
    A drawing cut into parts leaves every part as the piece that showed: the far upper arm a sliver beside the torso,
    a thigh a stub under the hip, the back the shape of the arm over it (2026-11-21 rock golem). Whole shapes:
    a limb (limbs()): the capsule of its bone with its own half thickness and, at each joint, the circle of the
    thicker of the two parts there (the joint ball: a foot cut flat under the shin shows its flat top as soon as the
    ankle bends), inside the convex hull with its cells; the root part (torso) and parts on open bones: the
    convex hull of their cells, corners rounded and pieces of HIDDEN_PX or less left out; the root part's hull also
    takes in the circle (that limb's half thickness) at the joint of each limb in front hanging from it, whose root
    the limb took (front_wins()), so the torso is round under a thigh that lifts; never past the box of its own
    cells (no bump beside the torso where an arm hung). A held part (the weapon)
    stays as cut and nothing is filled under it. Only cells a part drawn later covers are added, so the picture
    stays, and only those joined to the part's own cells: the head's neck ball reached under the near legs past a row
    of torso shown under the chin, and that piece hung loose below the head (2026-11-23 spider, 20 of 76 cells).
    Past a joint (beyond its pivot, away from the limb) a limb takes only cells the part on the joint's other side
    covers, or cells inside its own cells' hull: the round end is for under its neighbour at that joint (a thigh
    under the torso, a foot under the shin). The spider's head is a limb on its neck, and its neck ball under the
    near legs hung below the chin as a lump (2026-11-23)."""
    h, w = images[0].shape[:2]
    yy, xx = np.mgrid[0:h, 0:w]
    grid = np.stack([xx.ravel(), yy.ravel()], 1).astype(float)
    skip = set(held(rig, slots))
    shapes = limbs(rig, slots, images)
    of = {n: i for i, bones in enumerate(part_bones(slots)) for n in bones}
    trunk = of.get(next(b["name"] for b in rig["bones"] if b["parent"] is None))
    balls = {i: [] for i in shapes}   # the joint ball: both limbs at a joint hold the thicker one's circle
    ends = {i: [] for i in shapes}    # (joint, direction into the limb, the part on the other side)
    seg = segments(rig)
    pivot = {b["name"]: np.array(b["pivot"], float) for b in rig["bones"]}
    for b in rig["bones"]:
        if b["parent"] in of and b["name"] in of and of[b["name"]] != of[b["parent"]]:
            pair = (of[b["name"]], of[b["parent"]])
            r = max(shapes[k][1] for k in pair if k in shapes) if any(k in shapes for k in pair) else 0
            for k in pair:
                if k in balls:
                    balls[k].append((b["pivot"], r))
                    into = seg[b["name"]][1] - pivot[b["name"]] if k == of[b["name"]] else pivot[b["parent"]] - pivot[b["name"]]
                    ends[k].append((b["pivot"], into, pair[1] if k == pair[0] else pair[0]))
    out, front = [None] * len(slots), np.zeros((h, w), bool)
    alone = model_silhouettes(rig, slots, (h, w))
    cleared = cleared_hidden(rig.get("edits", [])) if guides is not None else {}
    for i in reversed(range(len(slots))):
        own = images[i][..., 3] > 0
        limit, room = True, True
        if guides is not None and i in guides.guarded:
            limit = guides.allowed[i]
            room = limit.copy()
            for x, y in cleared.get(slots[i]["part"], ()):
                if 0 <= x < w and 0 <= y < h:
                    room[y, x] = False
            alone[i] &= room
        if i not in skip and not own.any() and alone[i].any():
            # M10c: a part the cut left empty (all of it behind the parts in front, a far upper arm behind the torso)
            # is the model's outline of it under those parts: the picture stays as it is.
            out[i] = alone[i] & front
        elif i not in skip and own.any():
            if i in shapes:
                lines, r = shapes[i]
                shape = own | alone[i]
                for a, b, _ in lines:
                    shape |= (along(grid, a, b, False)[0] <= r).reshape(h, w)
                for (x, y), rb in balls[i]:
                    shape |= np.hypot(xx - x, yy - y) <= rb
                add = hull(shape & (room | own) & limit) & front & ~own & room
                loose = np.zeros((h, w), bool)   # past a joint and not under the part on its other side
                for (x, y), (dx, dy), k in ends[i]:
                    under = (images[k][..., 3] > 0) | (out[k] if out[k] is not None else False) if k > i else np.zeros((h, w), bool)
                    loose |= ((xx - x) * dx + (yy - y) * dy < 0) & ~under
                # inside the hull of the rest it stays; measured on what is kept, so filling again adds nothing
                out[i] = attached(own & limit, add & (~loose | hull((own & limit) | (add & ~loose))))
            else:
                shape = own | alone[i]
                oy, ox = np.nonzero(own)
                box = (yy >= oy.min()) & (yy <= oy.max()) & (xx >= ox.min()) & (xx <= ox.max())
                for b in rig["bones"]:   # the root part round under the root of a limb in front (front_wins())
                    k = of.get(b["name"])
                    if i == trunk and k in shapes and k > i and of.get(b["parent"]) == i:
                        shape |= (np.hypot(xx - b["pivot"][0], yy - b["pivot"][1]) <= shapes[k][1]) & box
                add = hull(shape & (room | own) & limit) & front & ~own & room
                add &= opened((own & limit) | add)
                out[i] = attached(own & limit, add & ~small_pieces(add, HIDDEN_PX))   # alone a few cells show as loose outline dots
        if i not in skip:   # nothing is filled under a held part, as the cut's under-fill
            front |= own
    return out


def twin_name(part):
    """The same part on the other side: arm_l_up <-> arm_r_up, leg_near_lo <-> leg_far_lo; None for a middle part."""
    words = part.split("_")
    swap = {"l": "r", "r": "l", "near": "far", "far": "near"}
    for k, word in enumerate(words[1:], 1):
        if word in swap:
            return "_".join(words[:k] + [swap[word]] + words[k + 1:])
    return None


def locked_cells(rig, slots, images):
    """Cells the edits (the agent's or the app's part fixes) put in a part: caps() leaves them where they are."""
    names = [s["part"] for s in slots]
    out = np.zeros(images[0].shape[:2], bool)
    for e in rig.get("edits", []):
        for x, y in e.get("cells", []):
            out[y, x] = True
        if "box" in e:
            x0, y0, x1, y1 = e["box"]
            out[y0:y1 + 1, x0:x1 + 1] |= images[names.index(e["part"])][y0:y1 + 1, x0:x1 + 1, 3] > 0
    return out


FILL_VOTE = 7     # a hidden cell takes the most common colour of this many nearest shown cells at its edge depth


def edge_depth(mask):
    """Each cell's 4-neighbour steps to the outside of mask (1 on its edge, 0 outside)."""
    depth = np.zeros(mask.shape, int)
    seen, ring, k = ~mask, ~mask, 0
    while True:
        k += 1
        p = np.pad(ring, 1)
        ring = (p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:]) & ~seen
        if not ring.any():
            return depth
        depth[ring] = k
        seen |= ring


def continued(img, add, shown, line):
    """Colours for the cells add from the part's cells shown in the picture: each takes the most common colour of
    the FILL_VOTE nearest shown cells as deep inside the whole part (own cells and add) as itself, so the rim, bands
    and stripes of the part go on under the parts in front. One plain colour made every hidden area a flat slab
    (2026-11-23 spider: a grey abdomen and a brown torso top); a vote, not the one nearest cell, so a crack does not
    run on. The outline colour is not carried (complete() puts it on the new edge): a thick outline carried on made
    a dark band under the head that broke off as crumbs once the head was hidden. (n, 4) in the order of
    np.nonzero(add); None when nothing of the part but its outline shows."""
    shown = shown & ~line_mask(img, line)
    if not shown.any():
        return None
    depth = edge_depth((img[..., 3] > 0) | add)
    sy, sx = np.nonzero(shown)
    sd = depth[sy, sx]
    code = img[sy, sx, :3].astype(int) @ np.array([1 << 16, 1 << 8, 1])
    out = []
    for y, x in zip(*np.nonzero(add)):
        gap = np.abs(sd - depth[y, x])
        pick = np.nonzero(gap == gap.min())[0]
        near = pick[np.argsort((sx[pick] - x) ** 2 + (sy[pick] - y) ** 2, kind="stable")[:FILL_VOTE]]
        votes = {}
        for c in code[near]:   # the most votes; a tie goes to the nearer cell's colour
            votes[int(c)] = votes.get(int(c), 0) + 1
        v = max(votes, key=lambda c: (votes[c], -list(code[near]).index(c)))
        out.append((v >> 16, (v >> 8) & 255, v & 255, 255))
    return np.array(out, np.uint8)


def complete(rig, slots, images, line, parts_dir, guides=None, *, cutting=False):
    """After every cut and with --fill-hidden: caps() at the joints, then whole() painted into each part: the colours
    of its shown cells carried on (continued(); its plain surface colour when none shows) with the outline colour on
    the part's new edge; the changed parts/<part>.json rewritten. {part: cells taken or added}."""
    sym = {v: k for k, v in rig["symbols"].items() if v}
    cut_images = images
    images = [img.copy() for img in images]
    made = caps(rig, slots, images, locked_cells(rig, slots, images), guides)
    # Caps keep the colours of the pixels they copy. Only the original layers supply colour samples for guided fills.
    sources = images if guides is None else cut_images
    additions = whole(rig, slots, images, guides)
    limit_fill(rig, slots, images, additions, cutting=cutting)
    hidden = hidden_of(images)
    for i, (s, img, add, hid) in enumerate(zip(slots, images, additions, hidden)):
        if add is None or not add.any():
            continue
        own = img[..., 3] > 0
        original = sources[i][..., 3] > 0
        colours = continued(img, add, original & ~hid, line)
        if not original.any():   # a part hidden whole takes the twin's surface colour if available
            twin = twin_name(s["part"])
            source = next((o for t, o in zip(slots, sources) if t["part"] == twin and o[..., 3].any()), None)
            if source is None:
                source = np.zeros_like(img)
                for o in sources if guides is None else sources[i + 1:]:
                    at = add & (o[..., 3] > 0)
                    source[at] = o[at]
                if guides is not None and not source[..., 3].any():
                    # If only a cap covers the fill, take the covering part's own surface colour elsewhere.
                    source = next(sources[j] for j in reversed(range(i + 1, len(images)))
                                  if (add & (images[j][..., 3] > 0)).any())
            img[add] = surface(source, line)
        else:
            img[add] = surface(sources[i], line) if colours is None else colours
        # A thin part filled from the model keeps its plain colour to the edge: an outline ring left only a 2-cell
        # core that showed as crumbs once the head over a neck was hidden (2026-12-08 miner).
        if line is not None and own.any():
            p = np.pad(own | add, 1)
            img[add & ~(p[:-2, 1:-1] & p[2:, 1:-1] & p[1:-1, :-2] & p[1:-1, 2:]), :3] = line
        made[s["part"]] = made.get(s["part"], 0) + int(add.sum())
    cleared = cleared_hidden(rig.get("edits", []))
    for s, img, hidden in zip(slots, images, hidden_of(images)):
        name = s["part"]
        for x, y in cleared.get(name, ()):
            if 0 <= y < hidden.shape[0] and 0 <= x < hidden.shape[1] and hidden[y, x]:
                img[y, x] = 0
                made[name] = made.get(name, 0) + 1
        f = parts_dir / f"{s['part']}.json"
        text = part_text(img, sym)
        if text != f.read_text(encoding="utf-8"):
            replace_bytes(f, text.encode("utf-8"))
    return made


DRAW_MIN = 60     # --draw-hidden: a part with at least this many hidden cells gets them drawn by the image model


DRAW_SCALE = 8    # the picture the image model edits: each cell an 8x8 block


DRAW_MARGIN = 2   # cells of empty canvas around the part in that picture


DRAW_MATCH = 0.85 # --take-drawn keeps a drawing only when this share of the part's shown cells comes back as they are


DRAW_KEYS = {"magenta": (255, 0, 255), "cyan": (0, 255, 255), "lime": (0, 255, 0)}


DRAW_PROMPT = """Pixel art edit. The first image is one body part, "{part}", cut out of a pixel-art character sprite and shown {s}x enlarged: each pixel-art pixel is a {s}x{s} block. The character: {what}. The solid {key} ({hex}) area is the part of "{part}" that other parts drawn in front of it hide in the full sprite. The second image is the whole sprite, for reference.

Repaint ONLY the {key} area so that "{part}" becomes complete, as if the artist had drawn the whole part before the parts in front were placed over it: continue its own colors, pattern (plates, stripes, scales, cloth folds), shading and outline from its visible pixels. Use only colors already present in this part. Keep every other pixel exactly as it is, keep the same image size, the same {s}x{s} pixel grid and the same silhouette (paint nothing outside the {key} area and the existing pixels), transparent background. Add no new features (eyes, spikes, text) unless the visible pixels clearly continue into the hidden area."""


DRAW_SHAPE_PROMPT = """

The third image is the outline of "{part}" alone from the character's 3D model, at the same size and position as the first image (each grey {s}x{s} block is a cell the whole part covers, the part's own pixels drawn over it). Where the {key} area meets the grey, it shows how far the hidden part reaches: follow it for the shape of the hidden area."""


DRAW_SHAPE_GREY = (150, 150, 150, 255)


def hidden_of(images):
    """Per part, its cells a part drawn after it covers: the hidden fill."""
    top = np.full(images[0].shape[:2], -1)
    for i, img in enumerate(images):
        top[img[..., 3] > 0] = i
    return [(img[..., 3] > 0) & (top != i) for i, img in enumerate(images)]


def drawing_digest(image, hidden, guides=None):
    digest = sha256(image.tobytes() + hidden.tobytes())
    if guides is not None:
        digest.update(guides.signature)
    return digest.hexdigest()


def draw_inputs(out, rig, slots, images, base, what, least, only=None, guides=None):
    """Write a keyed PNG and JSON with the prompt and placement for each selected part."""
    draw = out / "draw"
    draw.mkdir(exist_ok=True)
    s = DRAW_SCALE
    used = np.concatenate([img[img[..., 3] > 0, :3] for img in images]).astype(int)
    if not used.size:
        return []
    key = max(DRAW_KEYS, key=lambda k: np.abs(used - DRAW_KEYS[k]).sum(1).min())
    Image.fromarray(base).resize((base.shape[1] * s, base.shape[0] * s), Image.NEAREST).save(draw / "whole.png")
    h, w = base.shape[:2]
    alone = model_silhouettes(rig, slots, (h, w))
    made = []
    for i, (slot, img, hid, outline) in enumerate(zip(slots, images, hidden_of(images), alone)):
        if guides is not None:
            if not ((img[..., 3] > 0) & ~hid).any():
                continue
            hid = hid & guides.allowed[i]
            outline = outline & guides.allowed[i]
        if hid.sum() < max(1, least) or (only is not None and slot["part"] not in only) or slot["part"] in [slots[i]["part"] for i in held(rig, slots)]:
            continue
        n = 1 + max([int(f.name[len(slot["part"]) + 2:-len(".in.png")]) for f in draw.glob(f"{slot['part']}-v*.in.png")
                     if f.name[len(slot["part"]) + 2:-len(".in.png")].isdigit()] or [0])
        name = f"{slot['part']}-v{n}"
        ys, xs = np.nonzero(img[..., 3])
        box = [max(0, int(xs.min()) - DRAW_MARGIN), max(0, int(ys.min()) - DRAW_MARGIN),
               min(w, int(xs.max()) + 1 + DRAW_MARGIN), min(h, int(ys.max()) + 1 + DRAW_MARGIN)]
        pic = img.copy()
        pic[hid] = (*DRAW_KEYS[key], 255)
        crop = Image.fromarray(pic[box[1]:box[3], box[0]:box[2]])
        crop.resize((crop.width * s, crop.height * s), Image.NEAREST).save(draw / f"{name}.in.png")
        prompt = DRAW_PROMPT.format(part=slot["part"], s=s, what=what, key=key, hex="#%02x%02x%02x" % DRAW_KEYS[key])
        if outline.any():   # M10c: the model's part alone, in the same box and scale as the keyed picture
            shape = np.zeros_like(img)
            shape[outline] = DRAW_SHAPE_GREY
            shape[img[..., 3] > 0] = img[img[..., 3] > 0]
            crop = Image.fromarray(shape[box[1]:box[3], box[0]:box[2]])
            crop.resize((crop.width * s, crop.height * s), Image.NEAREST).save(draw / f"{name}.shape.png")
            prompt += DRAW_SHAPE_PROMPT.format(part=slot["part"], s=s, key=key)
        write_json(draw / f"{name}.in.json", {
            "part": slot["part"], "scale": s, "key": key, "cells": [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1],
            "hidden": int(hid.sum()), "shapeSha256": drawing_digest(img, hid, guides), "prompt": prompt})
        made.append({"part": slot["part"], "name": name, "hidden": int(hid.sum())})
    return made


def drawn_cells(gen, cells, at, key):
    """The drawing's median colour (or None) at the centre of each cell, with the drawing's opaque box laid over the
    part's cell box `cells` [x0, y0, x1, y1) and shifted by `at` cells. A drawing with no transparency has its corner
    colour taken as the background."""
    alpha = gen[..., 3] > 128
    if alpha.all():
        corner = np.median(np.stack([gen[0, 0], gen[0, -1], gen[-1, 0], gen[-1, -1]])[:, :3], 0)
        alpha = np.abs(gen[..., :3].astype(int) - corner).sum(-1) > 48
    gy, gx = np.nonzero(alpha)
    if not gx.size:
        raise ValueError("가려진 부위를 그린 PNG에 칠한 칸이 없습니다.")
    X0, Y0 = gx.min(), gy.min()
    cw = (gx.max() + 1 - X0) / (cells[2] - cells[0])
    ch = (gy.max() + 1 - Y0) / (cells[3] - cells[1])
    r = max(1, int(min(cw, ch) / 4))

    painted = alpha & (gen[..., :3] != key).any(-1)

    def at_cell(x, y):
        cx = int(X0 + (x - cells[0] + 0.5 + at[0]) * cw)
        cy = int(Y0 + (y - cells[1] + 0.5 + at[1]) * ch)
        region = np.s_[max(0, cy - r):cy + r + 1, max(0, cx - r):cx + r + 1]
        blk = gen[region]
        ok = painted[region]
        return np.median(blk[ok][:, :3], 0) if ok.sum() * 2 > ok.size else None
    return at_cell


def take_drawn(out, rig, slots, images, name, line, guides=None):
    """--take-drawn NAME: the image model's draw/NAME.png laid back on the grid (the best of small shifts), each cell
    snapped to the nearest colour the part shows; kept only when DRAW_MATCH of the part's shown cells come back as
    they are, and then only its hidden cells change, so the picture stays. Writes parts/<part>.json and
    draw/NAME.take.json. {part, match, cells, ok}."""
    draw = out / "draw"
    meta = read(draw / f"{name}.in.json", None)
    if meta is None or not (draw / f"{name}.png").exists():
        raise ValueError(f"draw/{name}.in.json과 draw/{name}.png가 필요합니다(--draw-hidden 뒤 그림 생성)")
    i = [s["part"] for s in slots].index(meta["part"])
    img = images[i]
    hid = hidden_of(images)[i]
    shown = (img[..., 3] > 0) & ~hid
    if guides is not None:
        hid &= guides.allowed[i]
    if drawing_digest(img, hid, guides) != meta.get("shapeSha256"):
        changed = "모양, 울타리 또는 부위 순서가" if guides is not None else "모양이"
        raise ValueError(f"{meta['part']}의 {changed} {name}을 준비한 뒤 바뀌었습니다. draw-hidden을 다시 실행해 주세요.")
    if not shown.any():
        raise ValueError(f"{meta['part']}에서 드러난 칸을 찾을 수 없습니다.")
    pal = np.unique(img[shown][:, :3], axis=0).astype(int)
    if line is not None:
        pal = np.unique(np.vstack([pal, [line]]), axis=0)
    with Image.open(draw / f"{name}.png") as image:
        gen = np.array(image.convert("RGBA"))

    def snapped(c):
        return None if c is None else pal[np.argmin(((pal - c) ** 2).sum(1))]
    best = None
    for dx in (-0.25, 0, 0.25):
        for dy in (-0.25, 0, 0.25):
            at_cell = drawn_cells(gen, meta["cells"], (dx, dy), DRAW_KEYS[meta["key"]])
            same = sum(1 for y, x in zip(*np.nonzero(shown)) if (c := snapped(at_cell(x, y))) is not None and (c == img[y, x, :3]).all())
            if best is None or same > best[0]:
                best = (same, at_cell)
    match = best[0] / max(1, int(shown.sum()))
    result = {"part": meta["part"], "match": round(match, 3), "cells": 0, "ok": match >= DRAW_MATCH}
    if result["ok"]:
        new = img.copy()
        for y, x in zip(*np.nonzero(hid)):
            c = snapped(best[1](x, y))
            if c is not None and (c != new[y, x, :3]).any():
                new[y, x, :3] = c
                result["cells"] += 1
        sym = {v: k for k, v in rig["symbols"].items() if v}
        replace_bytes(out / "parts" / f"{meta['part']}.json", part_text(new, sym).encode("utf-8"))
    write_json(draw / f"{name}.take.json", result)
    return result
