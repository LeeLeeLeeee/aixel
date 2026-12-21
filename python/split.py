"""Fit joints, split the base sprite, and inspect or complete its parts."""
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image

import material
import rig2d
from pixel import darkest, load_rgba
from rig_io import part_name, read_json, run_tool, write_json
from split_pkg.flex_review import crumb_clusters, crumbs, review_parts
from split_pkg.geometry import fitted, on_canvas, part_text
from split_pkg.guides import bounds_status, load_guides
from split_pkg.hidden_fill import DRAW_MIN, complete, draw_inputs, limbs, seam_underpaint, take_drawn
from split_pkg.joints import joint_checks, joints_image, propose
from split_pkg.moves import stage_moves
from split_pkg.segment import cut


def inputs(request, root, rig=None):
    base = load_rgba(root / request["base"])
    base[base[..., 3] == 0] = 0
    colors = request.get("colors")
    if colors is None:
        if rig is not None:
            colors = [c for c in rig["symbols"].values() if c is not None]
        else:
            colors = ["#" + bytes(c).hex() for c in np.unique(base[base[..., 3] > 0, :3], axis=0)]
    colors = list(dict.fromkeys(c.lower() for c in colors))
    if not colors or not base[..., 3].any():
        raise ValueError("기준 그림과 팔레트에 칠한 색이 있어야 합니다.")
    if not np.isin(base[..., 3], (0, 255)).all():
        raise ValueError("기준 그림의 투명도를 0 또는 255로 맞춰 주세요.")
    line = darkest(colors) if request.get("outline", "darkest") == "darkest" else None
    return base, colors, line, material.by_colour(colors, request.get("materials"))


def joints_propose(request, root, out):
    base, _, line, mats = inputs(request, root)
    skeleton = read_json(root / request["skeleton"])
    if list(base.shape[1::-1]) != skeleton["canvas"]:
        raise ValueError("기준 그림과 관절의 캔버스가 다릅니다.")
    write_json(out / "fit.json", propose(base, skeleton, line, mats))
    return {"fit": "fit.json"}


def joints_review(request, root, out):
    base, _, line, mats = inputs(request, root)
    skeleton = read_json(root / request["skeleton"])
    if list(base.shape[1::-1]) != skeleton["canvas"]:
        raise ValueError("기준 그림과 관절의 캔버스가 다릅니다.")
    rig = fitted(skeleton, read_json(root / request["fit"]))
    image = "joints-8x.png"
    joints_image(base, rig, 8, grid=True).save(out / image)
    checks = joint_checks(base, rig, skeleton, line, mats)
    write_json(out / "checks.json", checks)
    return {"image": image, "checks": checks}


def layout(rig, parts):
    slots = [s for s in rig["slots"] if s["part"] is not None and not s.get("fx")]
    if not slots:
        raise ValueError("리그에 몸체 부위가 없습니다.")
    return slots, [on_canvas(parts[s["part"]], rig["canvas"]) for s in slots]


def composite(rig, parts):
    return rig2d.compose(rig, parts, rig2d.SETUP, cache={})[0]


def assert_composite(a, b):
    if a.shape != b.shape or not np.array_equal(a, b):
        raise ValueError("부위가 바뀐 뒤 합친 그림이 기준과 다릅니다.")


def save_base(base, out, rig):
    Image.fromarray(base).save(out / "base.png")
    write_json(out / "rig.json", {**rig, "base": "base.png"})


def copy_parts(source, out):
    (out / "parts").mkdir()
    for path in (source / "parts").glob("*.json"):
        shutil.copyfile(path, out / "parts" / path.name)


def model_review_inputs(out, slots, images):
    folder = out / "whole-review"
    folder.mkdir()
    entries = []
    for slot, rgba in zip(slots, images):
        img = Image.fromarray(rgba)
        bounds = img.getchannel("A").getbbox()
        if bounds is None:
            continue
        name = slot["part"]
        file = f"{name}.png"
        crop = img.crop(bounds)
        crop.resize((crop.width * 4, crop.height * 4), Image.Resampling.NEAREST).save(folder / file)
        entries.append({"part": name, "image": f"whole-review/{file}"})
    write_json(out / "whole-review.json", entries)
    return entries


def parts_split(request, root, out):
    skeleton = read_json(root / request["skeleton"])
    base, colors, line, mats = inputs(request, root, skeleton if "symbols" in skeleton else None)
    rig = fitted(skeleton, read_json(root / request["fit"])) if "fit" in request else skeleton
    if list(base.shape[1::-1]) != rig["canvas"]:
        raise ValueError("기준 그림과 리그의 캔버스가 다릅니다.")
    if not any(s["part"] is not None and not s.get("fx") for s in rig["slots"]):
        raise ValueError("기준 그림을 나눌 부위가 없습니다.")
    edits = read_json(root / request["edits"]) if "edits" in request else rig.get("edits", [])
    rig = with_model(rig, root)
    guides = load_guides(root, rig)
    if guides is None:
        return split_to(request, root, out, base, rig, colors, line, mats, edits, guides)
    problems = guides.unowned(base)
    if problems:
        return {"guide_problems": problems}
    with TemporaryDirectory(dir=out.parent) as temp:
        # Keep intermediate cuts private until the last fill and composite checks pass.
        staged = Path(temp) / "cut"
        staged.mkdir()
        result = split_to(request, root, staged, base, rig, colors, line, mats, edits, guides)
        if "guide_problems" not in result:
            staged.replace(out)
        return result


def keep_seam_without_crumbs(images, index, painted, line):
    """Discard new underpaint that breaks into crumbs when a covering layer is hidden."""
    original = images[index]
    before = crumbs(images, line)
    result = painted.copy()
    images[index] = result
    while True:
        added = (result[..., 3] > 0) & (original[..., 3] == 0)
        new = np.logical_or.reduce([after & ~old for after, old in zip(crumbs(images, line), before)])
        if not new.any():
            return result, int(added.sum())
        scrap = added & new
        if not scrap.any():
            # The extra paint changed whether existing pixels look like crumbs, without being one itself.
            images[index] = original
            return original, 0
        result[scrap] = original[scrap]


def split_to(request, root, out, base, rig, colors, line, mats, edits, guides):
    locked = cut_parts(request, root, out, base, rig, colors, line, mats, edits, guides=guides)
    if "mask" in (rig.get("model") or {}) or rig.get("body") == "custom":
        # M11b: a model cut leaves single outline cells of a thin part (a wing's edge on the chest) that only another
        # part's fill held; hiding that part left them as crumbs and blocked 06 (dragon at rest). Each such cell goes
        # to the part that held it, and the cut runs again. M12d: so does a 직접 구성 body jointed by AI (게: a leg's tip
        # behind another), whose person has no joints to move by hand; a 두발 or 네발 cut without the model keeps its
        # crumbs for the person.
        auto = []
        for _ in range(3):
            rig_now, parts = rig2d.load(out)
            slots, images = layout(rig_now, parts)
            names = [s["part"] for s in slots]
            claims = []
            for c in crumb_clusters(names, crumbs(images, line)):
                target = c["hidden"]
                allowed = guides.allowed[names.index(target)] if guides is not None else None
                cells = [[x, y] for x, y in c["cells"]
                         if base[y, x, 3] and (allowed is None or (allowed[y, x] and not locked[y, x]))]
                if cells:   # and no other part's hidden fill left under them
                    claims.append({"part": target, "cells": cells,
                                   "clearHidden": [{"part": n, "cells": cells} for n in names if n != target]})
            if not claims:
                break
            auto += claims
            locked = cut_parts(request, root, out, base, rig, colors, line, mats, edits, auto, guides=guides)
    rig, parts = rig2d.load(out)
    slots, images = layout(rig, parts)
    seam_cells = 0
    if request.get("fillSeams"):
        before = parts.copy()
        seam_underpaint(rig, slots, images, parts, locked, line)
        symbols = {color: sym for sym, color in rig["symbols"].items() if color is not None}
        for i, slot in enumerate(slots):
            name = slot["part"]
            if parts[name] is before[name]:
                continue
            image, kept = keep_seam_without_crumbs(images, i, parts[name]["img"], line)
            seam_cells += kept
            if kept:
                parts[name] = {"at": [0, 0], "img": image}
                (out / "parts" / f"{name}.json").write_text(part_text(image, symbols), encoding="utf-8")
            else:
                parts[name] = before[name]
    assert_composite(base, composite(rig, parts))
    if guides is not None:
        problems = guides.empty(images)
        if problems:
            return {"guide_problems": problems}
        bounds = guides.bounds(slots, parts)
        if bounds:
            raise ValueError(bounds_status(bounds))
    save_base(base, out, rig)
    return {"rig": "rig.json", "parts": [s["part"] for s in slots], **({"seamCells": seam_cells} if request.get("fillSeams") else {})}


def cut_parts(request, root, out, base, rig, colors, line, mats, edits, auto=(), *, guides=None):
    """The cut, the app's fallback parts, the effect slots and (with fill) the hidden cells filled. `auto` claims cells
    and clears hidden fill like a person's move, without being written to the rig's edits."""
    locked = cut(base, out, rig, colors, line, mats, edits, "base.png", auto,
                 allow=guides.allowed if guides is not None else None)
    source = root / "parts"
    for path in sorted(source.glob("*.json")):
        target = out / "parts" / path.name
        if not target.exists():
            shutil.copyfile(path, target)
    for slot in rig["slots"]:
        if slot.get("fx") and slot["part"] is not None:
            target = out / "parts" / f'{part_name(slot["part"])}.json'
            if not target.exists():
                write_json(target, {"at": [0, 0], "rows": ["."]})
    rig, parts = rig2d.load(out)
    slots, images = layout(rig, parts)
    rig["thickness"] = {slots[i]["part"]: round(half, 2) for i, (_, half) in
                        limbs({**rig, "thickness": {}}, slots, images).items()}
    write_json(out / "rig.json", rig)
    if request.get("fill", True):
        complete({**rig, "edits": [*edits, *auto]}, slots, images, line, out / "parts", guides, cutting=True)
    return locked


def parts_review(request, root, out, *, skips=None, look=False):
    rig, parts = rig2d.load(root / request["rig"])
    base, _, line, mats = inputs(request, root, rig)
    sent = read_json(root / request["skeleton"]) if "skeleton" in request else rig
    model = read_json(root / "model.json") if (root / "model.json").is_file() else None
    checks = review_parts(out, sent, rig, parts, base, line, mats, skips=skips, look=look, model=model,
                          guides=load_guides(root, rig))
    return {"checks": checks, "wholeReview": model_review_inputs(out, *layout(rig, parts))}


def parts_prepare(request, root, out):
    rig, parts = rig2d.load(root / request["rig"])
    _, _, line, _ = inputs(request, root, rig)
    slots, images = layout(rig, parts)
    names = [s["part"] for s in slots]
    layers = request.get("layers")
    if layers is not None:
        if set(layers) != set(names):
            raise ValueError("내보낸 PNG 레이어와 리그 부위 목록이 다릅니다.")
        for name, image in zip(names, images):
            exported = load_rgba(root / layers[name])
            exported[exported[..., 3] == 0] = 0
            assert_composite(image, exported)
    checks = read_json(root / request["checks"]) if "checks" in request else []
    entry = next((c for c in checks if c["id"] == "crumbs"), None)
    if entry is None:
        entry = {"id": "crumbs"}
        checks.append(entry)
    entry["clusters"] = crumb_clusters(names, crumbs(images, line))
    entry["ok"] = not entry["clusters"]
    write_json(out / "checks.json", checks)
    return {"checks": checks}


def with_model(rig, root):
    """The rig with the 3D model's part mask and silhouettes (M10c `model.json`, written by the core when 05 used the
    model) under "model"; as it was without the file."""
    path = root / "model.json"
    return {**rig, "model": read_json(path)} if path.is_file() else rig


def parts_fill(request, root, out):
    source = root / request["rig"]
    rig, parts = rig2d.load(source)
    rig = with_model(rig, root)
    base, _, line, _ = inputs(request, root, rig)
    before = composite(rig, parts)
    copy_parts(source, out)
    slots, images = layout(rig, parts)
    if "thickness" not in rig:
        rig["thickness"] = {slots[i]["part"]: round(half, 2) for i, (_, half) in limbs(rig, slots, images).items()}
    save_base(base, out, rig)
    changed = complete(rig, slots, images, line, out / "parts", load_guides(root, rig))
    assert_composite(before, composite(*rig2d.load(out)))
    return {"rig": "rig.json", "changed": changed}


def parts_draw(request, root, out):
    rig, parts = rig2d.load(root / request["rig"])
    rig = with_model(rig, root)
    base, _, _, _ = inputs(request, root, rig)
    only = request.get("parts")
    slots, images = layout(rig, parts)
    if only is not None and set(only) - {s["part"] for s in slots}:
        raise ValueError("리그에 없는 부위는 채울 수 없습니다.")
    return {"draw": draw_inputs(out, rig, slots, images, base, request.get("description", rig["char"]),
                                request.get("minimum", DRAW_MIN) if only is None else 1, only,
                                guides=load_guides(root, rig))}


def parts_take(request, root, out):
    source = root / request["rig"]
    rig, parts = rig2d.load(source)
    base, _, line, _ = inputs(request, root, rig)
    before = composite(rig, parts)
    copy_parts(source, out)
    save_base(base, out, rig)
    draw = out / "draw"
    draw.mkdir()
    name = part_name(request["name"])
    shutil.copyfile(root / request["metadata"], draw / f"{name}.in.json")
    shutil.copyfile(root / request["candidate"], draw / f"{name}.png")
    taken = take_drawn(out, rig, *layout(rig, parts), name, line, guides=load_guides(root, rig))
    assert_composite(before, composite(*rig2d.load(out)))
    return {"rig": "rig.json", "take": taken}


def parts_move(request, root, out):
    source = root / request["rig"]
    rig, parts = rig2d.load(source)
    base, _, line, _ = inputs(request, root, rig)
    moves = read_json(root / request["moves"])
    mode = request.get("mode", "selected")
    if mode not in ("selected", "preview", "together"):
        raise ValueError(f"알 수 없는 부위 칸 이동 방식입니다: {mode}")
    result = stage_moves(source, out, rig, parts, rig.get("edits", []), moves, line, mode)
    if mode == "preview":
        return {"suggested": result}
    save_base(base, out, result[0])
    return {"rig": "rig.json"}


OPERATIONS = {
    "joints-propose": joints_propose, "joints-review": joints_review, "split": parts_split,
    "review": parts_review, "prepare-review": parts_prepare, "fill-hidden": parts_fill,
    "draw-hidden": parts_draw, "take-drawn": parts_take, "move": parts_move,
}

if __name__ == "__main__":
    raise SystemExit(run_tool(__doc__, OPERATIONS))
