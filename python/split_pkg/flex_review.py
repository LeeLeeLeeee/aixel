"""Render and review part cuts under flexion."""

import numpy as np
from PIL import Image, ImageDraw

import part_checks
import rig2d
from image_ops import dilate, label_components as label, N4
from rig_io import write_json
from stage import Skips

from .geometry import differ, half_thickness, joint_points, on_canvas, CRUMB, HIDDEN_PX, LIGHT, segments, sides, stack
from .hidden_fill import limit_fill, stub, whole
from .joints import BONE_ON, joints_image, limb_names
from .segment import MODEL_REACH, held, model_owner, model_silhouettes, part_bones, grow, line_mask, small_pieces


CRUMB_PX = 4          # a piece this small is a crumb


TINY_PX, TINY_ROWS = 20, 5


def fragments(img, line):
    """Pixels that look like crumbs: pieces of CRUMB_PX or less, fill cut into pieces that small, outline with no fill
    within 2 px (a line left around nothing; the middle of a 3 px dark band is not one)."""
    opaque = img[..., 3] > 0
    is_line = line_mask(img, line)
    fill = opaque & ~is_line
    return small_pieces(opaque, CRUMB_PX) | small_pieces(fill, CRUMB_PX) | (is_line & ~grow(grow(fill)))


def crumbs(images, line):
    """[pixels that become crumbs when part i is hidden]."""
    whole = fragments(stack(images), line)
    return [fragments(stack(images, i), line) & ~whole for i in range(len(images))]


def crumb_clusters(names, lost):
    return [{"hidden": n, "cells": [[x, y] for y, x in np.argwhere(mask).tolist()]}
            for n, mask in zip(names, lost) if mask.any()]


def tile(img, box, k, marks=None):
    x0, y0, x1, y1 = box
    t = Image.new("RGBA", (x1 - x0, y1 - y0), LIGHT)
    t.alpha_composite(Image.fromarray(np.ascontiguousarray(img[y0:y1, x0:x1])))
    t = t.resize(((x1 - x0) * k, (y1 - y0) * k), Image.NEAREST)
    if marks is None:
        return t
    draw = ImageDraw.Draw(t)
    for y, x in zip(*np.nonzero(marks[y0:y1, x0:x1])):
        draw.rectangle([x * k, y * k, x * k + k - 1, y * k + k - 1], outline=CRUMB, width=max(1, k // 3))
    return t


def parts_sheet(images, names, lost, path, k=3, cols=7):
    """Per part: the part alone over the figure with it hidden (crumbs outlined in magenta)."""
    m = stack(images)[..., 3] > 0
    ys, xs = np.nonzero(m)
    h, w = m.shape
    box = (max(0, xs.min() - 2), max(0, ys.min() - 2), min(w, xs.max() + 3), min(h, ys.max() + 3))
    tw, th = (box[2] - box[0]) * k, (box[3] - box[1]) * k
    rows = -(-len(images) // cols)
    sheet = Image.new("RGBA", (min(cols, len(images)) * (tw + 6) + 6, rows * (2 * th + 22) + 6), (255, 255, 255, 255))
    draw = ImageDraw.Draw(sheet)
    for i, (img, name) in enumerate(zip(images, names)):
        x, y = 6 + (i % cols) * (tw + 6), 6 + (i // cols) * (2 * th + 22)
        draw.text((x, y), f"{name}  crumbs {int(lost[i].sum())}", fill=(0, 0, 0, 255))
        sheet.paste(tile(img, box, k), (x, y + 14))
        sheet.paste(tile(stack(images, i), box, k, lost[i]), (x, y + 16 + th))
    sheet.save(path)


def whole_sheet(images, names, missing, path, k=4, cols=4):
    """review/whole-4x.png: each part alone over the figure's shadow, cells still missing from its whole shape in
    magenta. Every part is seen whole once an animation turns it."""
    whole_img = stack(images)
    ys, xs = np.nonzero(whole_img[..., 3])
    h, w = whole_img.shape[:2]
    box = (max(0, xs.min() - 2), max(0, ys.min() - 2), min(w, xs.max() + 3), min(h, ys.max() + 3))
    shadow = np.zeros_like(whole_img)
    shadow[whole_img[..., 3] > 0] = (205, 205, 212, 255)
    tw, th = (box[2] - box[0]) * k, (box[3] - box[1]) * k
    sheet = Image.new("RGBA", (min(cols, len(images)) * (tw + 6) + 6, -(-len(images) // cols) * (th + 20) + 6),
                      (255, 255, 255, 255))
    draw = ImageDraw.Draw(sheet)
    for i, (img, n, m) in enumerate(zip(images, names, missing)):
        x, y = 6 + (i % cols) * (tw + 6), 6 + (i // cols) * (th + 20)
        draw.text((x, y), f"{n}" + (f"  missing {int(m.sum())}" if m is not None and m.any() else ""), fill=(0, 0, 0, 255))
        both = shadow.copy()
        both[img[..., 3] > 0] = img[img[..., 3] > 0]
        sheet.paste(tile(both, box, k, m), (x, y + 14))
    sheet.save(path)


def flex(rig, parts, images, slots, *, measure=True):
    """Every limb bent far on the whole figure: the setup pose, its upper bone 60 degrees forward (+x, where a foot
    points) and 45 back, its middle joint bent 60 the way its IK chain bends, and the limb raised straight up. Parts
    were judged only still and at +/-15 degrees, so a cut shoulder or a thigh stub showed only once an attack was
    built on them (2026-11-21 rock golem, parts asked six times). {limb: [(pose, body, numbers)]}: numbers are the
    pieces and enclosed holes of the figure (rig2d.stats), the pinholes among them (HIDDEN_PX or less: a hole in the
    body, not the space a bent leg closes), the hidden fill cells it shows and the cells off the canvas."""
    seg = segments(rig)
    limb = limb_names(rig)
    of = {n: s["part"] for s in slots for n in s.get("bones", [s["bone"]])}
    trunk = of.get(next(b["name"] for b in rig["bones"] if b["parent"] is None))
    kids = {b["name"]: [c["name"] for c in rig["bones"] if c["parent"] == b["name"]] for b in rig["bones"]}
    hid = {}
    marked = {}
    if measure:
        top = np.full(images[0].shape[:2], -1)
        for i, img in enumerate(images):
            top[img[..., 3] > 0] = i
        for i, (s, img) in enumerate(zip(slots, images)):
            mark = img.copy()
            mark[(img[..., 3] > 0) & (top != i)] = (255, 0, 255, 255)   # not a palette colour: counted after posing
            hid[f"{s['part']}~hidden"] = {"at": [0, 0], "img": mark}
            marked[s["name"]] = f"{s['part']}~hidden"
    result = {}
    for name in dict.fromkeys(v for v in limb.values() if v != "body"):
        bones = [b["name"] for b in rig["bones"] if limb[b["name"]] == name]
        upper = next((n for n in bones if of.get(n) not in (None, trunk) and not seg[n][2]
                      and np.hypot(*(seg[n][1] - seg[n][0])) >= 1), None)
        if upper is None:
            continue
        lower = next((n for n in kids[upper] if n in bones), None)
        way = seg[upper][1] - seg[upper][0]
        fwd = 1 if way[1] > 0 else -1          # counter-clockwise on screen swings a hanging limb to +x
        bend = next((c.get("bend", 1) for c in rig["ik"].values() if c["bones"][0] == upper), -fwd)
        poses = [("0", rig2d.SETUP), ("fwd60", {**rig2d.SETUP, "rot": {upper: fwd * 60}}),
                 ("back45", {**rig2d.SETUP, "rot": {upper: -fwd * 45}})]
        if lower:
            poses.append(("bend60", {**rig2d.SETUP, "rot": {lower: -bend * 60}}))
        poses.append(("up", {**rig2d.SETUP, "world": {upper: 90 - rig2d.ang(way)}}))
        rows = []
        for tag, pose in poses:
            body, _, clipped = rig2d.compose(rig, parts, pose)
            if not measure:
                rows.append((tag, body, {}))
                continue
            shown = rig2d.compose(rig, {**parts, **hid}, {**pose, "attach": marked})[0]
            st = rig2d.stats(body)
            gaps, n = label(np.pad(body[..., 3] == 0, 1), N4)
            size = np.bincount(gaps[gaps >= 0], minlength=n)
            inner = [k for k in range(n) if k != gaps[0, 0] and size[k] <= HIDDEN_PX]   # not a gap between limbs
            rows.append((tag, body, {"pose": tag, "pieces": st["pieces"], "holes": st["holes"],
                                       "pinholes": int(size[inner].sum()),
                                       "hiddenShown": int((shown[..., :3] == (255, 0, 255)).all(-1).sum()),
                                       "clipped": clipped}))
        result[name] = rows
    return result


def flex_sheet(rows, path, k=4):
    """review/flex-4x.png: a row per limb (its name above), the poses side by side, cut to their shared box."""
    frames = [body for r in rows.values() for _, body, _ in r]
    m = np.zeros(frames[0].shape[:2], bool)
    for f in frames:
        m |= f[..., 3] > 0
    ys, xs = np.nonzero(m)
    x0, y0, x1, y1 = max(0, xs.min() - 2), max(0, ys.min() - 2), xs.max() + 3, ys.max() + 3
    tw, th = (x1 - x0) * k, (y1 - y0) * k
    cols = max(len(r) for r in rows.values())
    out = Image.new("RGBA", (cols * (tw + 6) + 6, len(rows) * (th + 20) + 6), (255, 255, 255, 255))
    draw = ImageDraw.Draw(out)
    for j, (name, r) in enumerate(rows.items()):
        y = 6 + j * (th + 20)
        draw.text((6, y), f"{name}: " + " | ".join(label for label, _, _ in r), fill=(0, 0, 0, 255))
        for i, (_, body, _) in enumerate(r):
            t = Image.new("RGBA", (x1 - x0, y1 - y0), LIGHT)
            t.alpha_composite(Image.fromarray(np.ascontiguousarray(body[y0:y1, x0:x1])))
            out.paste(t.resize((tw, th), Image.NEAREST), (6 + i * (tw + 6), y + 14))
    out.save(path)


def stand(rig, parts, rest, setup, path):
    """The setup pose and every bone turned to its rest angle, feet back on the ground, at 4x: (pieces, clipped px)."""
    pose = rig2d.toward(rig, rest["pivots"], rest["ends"])
    w, h = rig["canvas"]
    tall = rig2d.compose({**rig, "canvas": [w, 2 * h]}, parts, pose)[0]   # straight legs may reach below the canvas
    rows = np.nonzero(tall[..., 3].any(1))[0]
    root = next(b["name"] for b in rig["bones"] if b["parent"] is None)
    pose["move"] = {root: np.array([0.0, rig["ground_y"] - (rows.max() if len(rows) else rig["ground_y"])])}
    body, _, clipped = rig2d.compose(rig, parts, pose)
    rig2d.sheet([setup, body], path, 4)
    return rig2d.stats(body)["pieces"], clipped


def bone_line_warnings(rig, slots, images, top):
    """Warn when a part misses its bone line and name the other part covering the most torso samples."""
    h, w = top.shape
    seg = segments(rig)
    names = [s["part"] for s in slots]
    warnings = []
    for i, (name, bones) in enumerate(zip(names, part_bones(slots))):
        pts = [a + t * (b - a) for a, b, _ in (seg[n] for n in bones) if np.hypot(*(b - a)) >= 1 for t in np.linspace(0, 1, 11)]
        cells = np.rint(pts).astype(int)
        inside = [(x, y) for x, y in cells if 0 <= x < w and 0 <= y < h]
        hits = sum(bool(images[i][y, x, 3]) for x, y in inside)
        rate = hits / len(cells) if len(cells) else 1.0
        if rate >= BONE_ON:
            continue
        warning = f"{name} {rate:.0%}"
        if name == "torso":
            covers = [top[y, x] for x, y in inside if top[y, x] >= 0 and top[y, x] != i]
            if covers:
                covering = names[np.bincount(covers).argmax()]
                warning += f" (몸통 뼈 선을 가장 많이 차지한 부위: {covering})"
        warnings.append(warning)
    return warnings


REACH_LEAST = 30   # 「모형보다 넓은 부위」: hidden cells past a part's model outline beyond this many and its outline's size


def part_reach(rig, model, slots, images, base):
    """{part: (hidden cells past what its 3D model allows, the model outline's cells)} for the parts whose hidden fill
    spreads past it by more than REACH_LEAST cells and the outline itself (W75): the seal's far front flipper hid
    1,604 cells over its head and collar past an outline of 39, and posing the flipper dragged them along. The model
    allows its outline grown by MODEL_REACH and, at each joint of the part, the joint ball the hidden fill puts there
    (whole()) with the model's half thickness of the thicker part at that joint: a dragon's near upper foreleg in its
    back view holds the chest's ball at the shoulder. The cut's own thickness is not used: a few far cells blew it up
    to 32 cells, and the ball with it."""
    rig = {**rig, "model": model}
    h, w = images[0].shape[:2]
    yy, xx = np.mgrid[0:h, 0:w]
    alone = model_silhouettes(rig, slots, (h, w))
    mask = model_owner(base, rig, slots)
    outlines = [a | (mask == i) for i, a in enumerate(alone)]
    seg = segments(rig)
    radius = {b["name"]: b.get("radius", 1) for b in rig["bones"]}
    bones = part_bones(slots)
    of = {n: i for i, names in enumerate(bones) for n in names}

    root = next(b["name"] for b in rig["bones"] if b["parent"] is None)

    def thick(i):   # as limbs(): the root part (torso) gives no ball, only the limbs at its joints do
        lines = [seg[n] for n in bones[i] if not seg[n][2] and np.hypot(*(seg[n][1] - seg[n][0])) >= 1]
        if root in bones[i] or not lines or not outlines[i].any():
            return 0.0
        return half_thickness(outlines[i], lines, max(radius[n] for n in bones[i]))
    model_half = [thick(i) for i in range(len(slots))]
    top = np.full((h, w), -1)
    for i, img in enumerate(images):
        top[img[..., 3] > 0] = i
    out = {}
    skip = set(held(rig, slots))
    for i, (slot, img) in enumerate(zip(slots, images)):
        if i in skip or not outlines[i].any():
            continue
        allowed = dilate(outlines[i], MODEL_REACH)
        for b in rig["bones"]:
            pair = (of.get(b["name"]), of.get(b["parent"]))
            if i in pair and None not in pair and pair[0] != pair[1]:
                r = max(model_half[k] for k in pair) + MODEL_REACH
                allowed |= np.hypot(xx - b["pivot"][0], yy - b["pivot"][1]) <= r
        far = int(((img[..., 3] > 0) & (top != i) & ~allowed).sum())
        if far > max(REACH_LEAST, int(outlines[i].sum())):
            out[slot["part"]] = (far, int(outlines[i].sum()))
    return out


def review_parts(out, sent, rig, parts, base, line, mats, *, skips=None, look=False, model=None, guides=None):
    skips = skips or Skips()
    # W75 리뷰: a cut's rig.json carries its model, so a folder checked again or filled is judged as it was cut.
    model = model if model is not None else rig.get("model")
    inspect_joints = skips.wants("joints", "관절 연결")
    inspect_assignment = skips.wants("misassigned", "부위 배정")
    inspect_hidden = skips.wants("hidden", "가려진 곳")
    inspect_tiny = skips.wants("tinyParts", "작은 부위")
    inspect_bones = skips.wants("boneOnPart", "부위 위의 뼈")
    canvas = rig["canvas"]
    body = rig2d.compose(rig, parts, rig2d.SETUP)[0]
    Image.fromarray(body).save(out / "recompose.png")
    slots = [s for s in rig["slots"] if s["part"] and not s.get("fx")]
    names = [s["part"] for s in slots]
    images = [on_canvas(parts[n], canvas) for n in names]
    for sub in ("layers", "review"):
        (out / sub).mkdir(exist_ok=True)
    for n, img in zip(names, images):
        Image.fromarray(img).save(out / "layers" / f"{n}.png")
        t = Image.new("RGBA", tuple(canvas), LIGHT)
        t.alpha_composite(Image.fromarray(img))
        t.resize((canvas[0] * 4, canvas[1] * 4), Image.NEAREST).save(out / "review" / f"{n}-4x.png")
    top = np.full(body.shape[:2], -1)
    if inspect_hidden or inspect_tiny or inspect_bones:
        for i, img in enumerate(images):
            top[img[..., 3] > 0] = i
    connections, misassigned = part_checks.check(rig, parts, names, images, mats, out / "review", line,
                                                   inspect_joints=inspect_joints, inspect_assignment=inspect_assignment)
    lost = crumbs(images, line)
    parts_sheet(images, names, lost, out / "review" / "parts-sheet.png")
    lost_by = {n: int(m.sum()) for n, m in zip(names, lost) if m.any()}
    clusters = crumb_clusters(names, lost)
    diff = differ(body, base)

    def inform(fine):
        return {"ok": True, "severity": "pass" if fine else "warning"}

    checks = [{"id": "recompose", "ok": diff == 0, "detail": f"기준 그림과 차이 {diff}px"}]
    covered = set()
    if guides is not None:
        covered = guides.covered(images)
        checks.extend(guides.checks(rig, slots, parts))
    if inspect_joints:
        pivots = {b["name"]: b["pivot"] for b in rig["bones"]}
        off = [f"{s['bone']} ({pivots[s['bone']][0]}, {pivots[s['bone']][1]})" for s in slots
               if not base[max(0, pivots[s["bone"]][1] - 1):pivots[s["bone"]][1] + 2,
                           max(0, pivots[s["bone"]][0] - 1):pivots[s["bone"]][0] + 2, 3].any()]
        joints_image(base, rig, 4).save(out / "review" / "joints-4x.png")
        failed = sum(not j["ok"] for j in connections)
        warnings = sum(j["severity"] == "warning" for j in connections)
        angle = part_checks.QUALITY_LIMITS["angle"]
        checks.append({"id": "joints", **inform(not off and not failed and not warnings), "angle": angle,
                       "detail": f"±{angle}° 연결 검사 {len(connections)}개, 실패 {failed}개, 주의 {warnings}개" +
                       (f", 그림 밖 관절: {', '.join(off)}" if off else ""), "joints": connections, "offPicture": off})
    if inspect_assignment:
        suspect_counts = {n: sum(len(s["cells"]) for s in misassigned if s["part"] == n) for n in names}
        checks.append({"id": "misassigned", **inform(not misassigned),
                       "detail": "잘못 배정 의심: " + (", ".join(f"{n} {c}칸" for n, c in suspect_counts.items() if c) or "없음"),
                       "parts": suspect_counts, "suspects": misassigned})
    if inspect_hidden:
        hidden = [n for i, n in enumerate(names) if ((images[i][..., 3] > 0) & (top != i)).any()]
        checks.append({"id": "hidden", "ok": True, "detail": f"가려진 곳 채움: {', '.join(hidden) or '없음'}"})
    if skips.wants("fit", "관절 맞춤"):
        was = joint_points(sent)
        moved = {n: float(np.hypot(p[0] - was[n][0], p[1] - was[n][1])) for n, p in joint_points(rig).items() if n in was}
        moved = {n: m for n, m in moved.items() if m}
        far = max(moved, key=moved.get) if moved else None
        checks.append({"id": "fit", "ok": True, "detail": f"관절 {len(moved)}개를 그림에 맞춤" +
                       (f", 가장 많이 옮긴 것 {far} {moved[far]:.0f}칸" if far else "")})
    checks.append({"id": "crumbs", "ok": not lost_by, "clusters": clusters, "detail": "부스러기 없음" if not lost_by else
                   "부스러기: " + ", ".join(f"{n} 숨기면 {k}칸" for n, k in lost_by.items())})
    if model is not None and "mask" in model:
        # W75 (막음, 까닭을 적으면 넘김): not offable, like 부스러기; the app reads it as a block.
        wide = part_reach(rig, model, slots, images, base)
        checks.append({"id": "partReach", "ok": not wide, "parts": {n: far for n, (far, _) in wide.items()},
                       "detail": "모든 부위가 모형 윤곽 가까이 있음" if not wide else
                       ", ".join(f"{n} 가려진 칸 {far}칸이 모형 윤곽 밖(윤곽 {size}칸)" for n, (far, size) in wide.items()) +
                       ": 이 부위가 다른 부위를 덮고 있어 움직이면 그 칸을 끌고 갑니다. 모형을 다시 맞추고 관절과 부위를 다시 준비하거나, "
                       "그대로 확정하려면 까닭을 적어 주세요."})
    if skips.wants("emptyParts", "빈 부위"):
        # A part with no cell at all lost them to its neighbour: the slot is there but cannot be posed.
        # W65: counted with the cells hidden behind other parts, unlike 빈 몸통과 팔다리 (shown cells), so the words say so.
        empty = [n for i, (n, img) in enumerate(zip(names, images)) if i not in covered and not img[..., 3].any()]
        # A held item (its bone has no radius) that has cells may have taken an empty hand's cells at the joints stage.
        held = [b["part"] for b in rig.get("bones", []) if b.get("radius") == 0 and b.get("part") in names
                and images[names.index(b["part"])][..., 3].any()]
        took = " 관절 단계에서 찾은 무기가 손 칸을 가져갔을 수 있습니다." if held and any(n.startswith("hand") for n in empty) else ""
        checks.append({"id": "emptyParts", **inform(not empty), "parts": empty,
                       "detail": "가려진 칸까지 세면 모든 부위에 칸이 있음" if not empty else
                       f"칸이 하나도 없는 부위(가려진 칸 포함): {', '.join(empty)} (이웃 조각에 칸이 모두 들어감, 조각을 합친 뒤 생길 수 있음).{took}"})
    if inspect_tiny:
        seen = [(int((top == i).sum()), int((top == i).any(1).sum())) for i in range(len(names))]
        # W75: counts the cells shown, where 빈 부위 counts the hidden ones too; the words say which (a far leg hidden
        # whole behind the chest passed 빈 부위 and was 「0칸」 here, read as a contradiction).
        # A part with no cell at all (빈 부위) has no hidden cells either (W75 리뷰).
        tiny = []
        for i, (n, (px, rows), img) in enumerate(zip(names, seen, images)):
            if px >= TINY_PX and rows >= TINY_ROWS:
                continue
            if px:
                detail = f"보이는 칸 {px}칸 {rows}줄"
            elif i in covered:
                detail = "가려짐"
            else:
                detail = "보이는 칸 0칸(가려진 칸만 있음)" if img[..., 3].any() else "칸 없음(가려진 칸도 없음)"
            tiny.append(f"{n} {detail}")
        checks.append({"id": "tinyParts", **inform(not tiny),
                       "detail": f"부위 {len(names)}개, 보이는 칸이 적은 부위 없음" if not tiny else f"보이는 칸이 적은 부위: {', '.join(tiny)}"})
    if inspect_bones:
        astray = bone_line_warnings(rig, slots, images, top)
        checks.append({"id": "boneOnPart", **inform(not astray), "detail": "뼈 선이 모두 제 부위 위" if not astray else
                       f"뼈 선이 제 부위 밖: {', '.join(astray)}"})
    if skips.wants("stand", "기본 자세"):
        rest = sent.get("rest")
        standing = stand(rig, parts, rest, body, out / "review" / "stand-4x.png") if rest else None
        checks.append({"id": "stand", **inform(standing == (1, 0)), "detail": "skeleton.json에 rest가 없습니다" if standing is None else
                       f"기본 자세 변환 점검: 조각 {standing[0]}개" + (f", 그림 밖 {standing[1]}px" if standing[1] else "")})
    inspect_whole = skips.wants("whole", "부위 전체")
    missing = whole(rig, slots, images, guides) if inspect_whole else [None] * len(images)
    if inspect_whole:
        limit_fill(rig, slots, images, missing)
    if inspect_whole or look:
        whole_sheet(images, names, missing, out / "review" / "whole-4x.png")
    if inspect_whole:
        short = {n: int(m.sum()) for n, m in zip(names, missing) if m is not None and m.sum() > HIDDEN_PX}
        checks.append({"id": "whole", **inform(not short), "parts": short,
                       "detail": "가려진 곳까지 모든 부위가 온전함" if not short else
                       "덜 채운 부위: " + ", ".join(f"{n} {c}칸" for n, c in short.items()) +
                       " — 움직이면 잘린 조각처럼 보입니다. 자동 또는 손으로 채운 뒤 review/whole-4x.png를 봅니다"})
    if skips.wants("stub", "관절 쪽 끝"):
        stubs = stub(rig, slots, images)
        checks.append({"id": "stub", **inform(not stubs), "parts": stubs,
                       "detail": "팔다리가 모두 관절에 닿음" if not stubs else
                       "관절에 닿지 않는 팔다리(토막): " + ", ".join(f"{n} {j}" for n, j in stubs) +
                       " — 관절 쪽 칸이 이웃 부위에 들어갔는지 봅니다(앞쪽 팔다리는 뿌리까지 제 것)"})
    if skips.wants("flex", "팔다리 굽힘"):
        bent = flex(rig, parts, images, slots)
        if bent:
            flex_sheet(bent, out / "review" / "flex-4x.png")
        else:   # keep the same output for a slime
            rig2d.sheet([body], out / "review" / "flex-4x.png", 4)
        flexed = {n: [q for _, _, q in r] for n, r in bent.items()}
        broke = [f"{n} {q['pose']} 조각 {q['pieces']}개·작은 구멍 {q['pinholes']}칸" for n, r in flexed.items() for q in r[1:]
                 if q["pieces"] > r[0]["pieces"] or q["pinholes"] > r[0]["pinholes"]]
        checks.append({"id": "flex", **inform(not broke), "limbs": flexed, "image": "review/flex-4x.png",
                       "detail": "팔다리 없음" if not bent else "크게 꺾어도 몸이 끊기거나 뚫리지 않음(review/flex-4x.png)" if not broke else
                       "크게 꺾으면 떨어진 조각·작은 구멍이 늘어남(원래 자세보다): " + ", ".join(broke) + " — review/flex-4x.png를 봅니다"})
    write_json(out / "checks.json", skips.report(checks))
    return checks
