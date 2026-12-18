"""Plan, build, inspect and tidy an animation from a legacy pixel rig."""
import hashlib
import json
import math
import shutil
from copy import copy
from pathlib import Path

import numpy as np
from PIL import Image

import pixel
import rig2d
import rig_outline_rules as outline_rules
import rig_plan_checks as plan_checks
from rig_io import part_name, read_json, run_tool, write_json
from stage import Skips


def rig_directory(path):
    return path.parent if path.name == "rig.json" else path


def read_plan(request, root):
    plan = read_json(root / request["plan"])
    poses = sorted(plan["poses"], key=lambda pose: pose["frame"])
    if not poses or any(type(p["frame"]) is not int or p["frame"] != i for i, p in enumerate(poses, 1)):
        raise ValueError("자세의 프레임 번호는 1부터 빠짐없이 이어져야 합니다.")
    durations = request.get("durations", [p.get("ms", request.get("ms", 100)) for p in poses])
    if len(durations) != len(poses) or any(type(ms) is not int or ms <= 0 for ms in durations):
        raise ValueError("프레임마다 양의 정수 재생 시간이 필요합니다.")
    if plan.get("hit") and not 1 <= plan["hit"]["frame"] <= len(poses):
        raise ValueError("타격 프레임이 자세 목록 밖에 있습니다.")
    return {**plan, "poses": [{**pose, "ms": ms} for pose, ms in zip(poses, durations)]}


def split_kept_faults(outline, drawn, before, old_shapes=()):
    """Outline faults on cells whose 3x3 neighbourhood still looks exactly as the cut did before (old artwork) apart
    from those near a changed cell (new pixels). A thin fault is about a whole shape: it is old only on a shape the
    earlier picture already used unchanged (`old_shapes`). -> (new report, kept report)."""
    old_shapes = set(old_shapes)
    new_frames, kept_frames = [], []
    for frame in outline["frames"]:
        k = frame["frame"]
        path = before[k - 1] if k - 1 < len(before) else None
        earlier = pixel.load_rgba(path) if path else None
        now = drawn[k - 1]
        if earlier is None or earlier.shape != now.shape:
            new_frames.append(frame)
            continue
        changed = (earlier != now).any(axis=-1)
        h, w = changed.shape
        fresh, old = [], []
        for fault in frame["faults"]:
            if fault["kind"] == "thin":
                (old if fault["cell"][0] in old_shapes else fresh).append(fault)
                continue
            x, y = fault["x"], fault["y"]
            near = changed[max(0, y - 1):min(h, y + 2), max(0, x - 1):min(w, x + 2)]
            (fresh if near.any() else old).append(fault)
        if fresh:
            new_frames.append({**frame, "faults": fresh})
        if old:
            kept_frames.append({**frame, "faults": old})
    return {**outline, "frames": new_frames}, {**outline, "frames": kept_frames}


def plan_report(plan, data, request, root, out, *, drawn=None, built=None, guides=None):
    original = pixel.load_rgba(root / request["original"]) if "original" in request else plan.setup["img"]
    if original.shape != plan.setup["img"].shape:
        raise ValueError("원본 PNG와 리그의 캔버스가 다릅니다.")
    loop = bool(data.get("loop", request.get("loop", False)))
    keep = [c.lower() for c in request.get("keep", [])]
    skips = Skips(request)
    profile = request.get("profile", "repaint")
    generated = profile == "generated"
    notices = request.get("notices", ())
    failures, warnings = plan_checks.check_plan(plan, loop, data.get("hit"), skips=skips, notices=notices, profile=profile)
    contact = {"travel": plan.travel, "loop": loop}
    fixed = set(request.get("fixedFrames", []))
    fixed_contact = request.get("fixedContact", contact)
    # Replayed partrig poses describe existing frames, with no authored ground constraints.
    if data.get("reconstructed"):
        warnings += [issue for issue in failures if issue["rule"] == "loop"]
        failures = [issue for issue in failures if issue["rule"] != "loop"]
    elif len(fixed) >= 2 and plan.rig["ground_y"] is not None and (plan.ground is None or fixed_contact != contact):
        grounded = plan_checks.Plan(rig_directory(root / request["rig"]),
                                    {**data, "ground": None, "travel": fixed_contact["travel"]}, request.get("checkBody"))
        ground_failures, _ = plan_checks.check_plan(grounded, fixed_contact["loop"], data.get("hit"),
                                                   skips=skips, notices=notices, profile=profile)
        failures += [issue for issue in ground_failures
                     if issue["rule"] in ("contact", "weight", "arc") and fixed.issuperset(issue["transition"])
                     and issue not in failures]
    failures = [{**issue, "check": "plan"} for issue in failures]
    warnings += plan_checks.check_visible(plan, keep, original)
    if generated:
        warnings = [{**issue, "check": "plan"} for issue in warnings]
    diagnostics = {}
    reference = plan
    if drawn is not None:
        palette = {c.lower() for c in plan.rig["symbols"].values() if c is not None}
        actual = outline_rules.Rig(built) if built else None
        if built:
            trusted = request.get("placedCuts", ()) if not generated and not data.get("reconstructed") else ()
            reference = plan_checks.built_reference(
                plan, actual if generated else outline_rules.Rig(built, pristine=not data.get("reconstructed")),
                actual if trusted else None, set(trusted))
        if guides is not None:
            reference = copy(reference)
            reference.frames = [
                {**frame, "img": guide, "top": plan_checks.rows_of(guide[..., 3] > 0)[0]}
                for frame, guide in zip(reference.frames, guides)
            ]
        line = pixel.darkest(sorted(palette)) if request.get("outline", "darkest") == "darkest" else None
        masks = None
        if actual:
            masks = [actual.dither(actual.compose(parts), image) for parts, image in zip(actual.frames(), drawn)]
        failures_drawn, warnings_drawn, details, original_quality = plan_checks.check_drawn(
            reference, drawn, keep, palette, original, line, profile=profile,
            outline_counts=(generated or built is None) and line is not None, dither=masks, skips=skips,
            undrawn={int(n) for n in request.get("undrawn", ())},
        )
        fixed_drawn = fixed if data.get("reconstructed") else set()
        if generated:
            # Both checks use plan.ground. Keep the drawing finding when they also measured the same bottom row.
            matching_ground = {issue["frame"] for issue in failures_drawn
                               if issue["rule"] == "ground" and issue["frame"] not in fixed_drawn
                               and plan.frames[issue["frame"] - 1]["bottom"] == details[issue["frame"] - 1]["bottom"]}
            failures = [issue for issue in failures if issue["rule"] != "ground" or issue["frame"] not in matching_ground]
        for issue in failures_drawn:
            target = warnings if issue["frame"] in fixed_drawn else failures
            target.append({**issue, "check": "drawn"})
        warnings += [{**issue, "check": "drawn"} for issue in warnings_drawn] if generated else warnings_drawn
        diagnostics["originalQuality"] = original_quality
        write_json(out / "drawn-check.json", details)
    if built and not generated and skips.wants("drawn.outline", "외곽선", "block"):
        outline = read_json(built / "outline-check.json")
        diagnostics["outline"] = outline
        kept = None
        if data.get("reconstructed") and drawn is not None and request.get("before"):
            outline, kept = split_kept_faults(outline, drawn, request["before"], request.get("oldShapes", ()))
        for issue in outline_rules.summary(outline):
            # Existing partrig artwork was made with its own outlines: its kept cuts only warn, rebuilt cuts are checked.
            target = warnings if data.get("reconstructed") and issue["frame"] in fixed else failures
            target.append({**issue, "outlineRule": issue["rule"], "rule": "outline", "check": "drawn"})
        for issue in outline_rules.summary(kept) if kept else []:
            warnings.append({**issue, "outlineRule": issue["rule"], "rule": "outline",
                             "text": issue["text"] + " · 원래 그림 그대로인 칸"})
    plan_checks.sheet(reference if generated else plan, drawn, out)
    boundary = []
    if request.get("loopBoundary") and any(issue["rule"] == "loop" for issue in failures):
        for name, frame in zip(("loop-first.png", "loop-last.png"), (plan.frames[0], plan.frames[-1])):
            Image.fromarray(frame["img"]).save(out / name)
            boundary.append(name)
    skipped = skips.skipped
    if generated:
        skipped = [{**entry, "level": "notice"} if entry["id"].startswith("plan.") else entry for entry in skipped]
    result = {
        "pass": not failures, "failRules": sorted({issue["rule"] for issue in failures}),
        "fails": [issue["text"] for issue in failures], "failures": failures,
        "warnings": [issue["text"] for issue in warnings], "warningDetails": warnings,
        "contact": contact, "sheet": "sheet.png", "check": "check.json", **diagnostics,
        **({"skipped": skipped} if skipped else {}),
        **({"loopBoundary": boundary} if boundary else {}),
        # Per frame of the plan: top and lowest painted row, the parts on the floor row, each part's lowest row (the
        # stage moves a model motion's body onto the floor, lifts a swinging foot off it and sets a standing one on it).
        "rows": [{"top": None if f["top"] is None else int(f["top"]), "bottom": None if f["bottom"] is None else int(f["bottom"]),
                  "unclippedBottom": f["unclipped_bottom"],
                  "touch": sorted(f["touch"]),
                  "lows": {n: int(np.nonzero(m.any(1))[0].max()) for n, m in f["layers"].items() if m.any()},
                  "centre": float(f["centre"][0]),
                  "span": [int(min(xs.min() for xs in f["touch"].values())), int(max(xs.max() for xs in f["touch"].values()))] if f["touch"] else None}
                 for f in plan.frames],
    }
    write_json(out / result["check"], result)
    write_feedback(plan, failures, warnings, out)
    return result


def write_feedback(plan, failures, warnings, out):
    status = f"고칠 곳 {len(failures)}개" if failures else "통과"
    lines = [f"# 자세 검사 {status}", ""]
    for title, issues in (("고칠 곳", failures), ("볼 곳", warnings)):
        if issues:
            lines += [f"## {title}", ""] + [f"- [{issue['rule']}] {issue['text']}" for issue in issues] + [""]
    lines += ["## 프레임별 계획 (그릴 때 지킬 자리)", ""]
    for number, frame in enumerate(plan.frames, 1):
        touch = ", ".join(f"{plan_checks.ko(name)} {xs.min()}~{xs.max()}열" for name, xs in frame["touch"].items())
        air = " (공중)" if frame["air"] else ""
        top = f"{frame['top']}행" if frame["top"] is not None else "없음"
        note = f" — {frame['note']}" if frame["note"] else ""
        lines.append(f"- {number}번{air} · {frame['ms']}ms · 맨 위 {top}, 바닥 닿는 곳 {touch or '없음'}{note}")
    (out / "feedback.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def rigplan(request, root, out, *, built=None):
    profile = request.get("profile", "repaint")
    if not isinstance(profile, str) or profile not in plan_checks.PROFILES:
        raise ValueError("리그 컷 검사 기준을 확인해 주세요.")
    data = read_plan(request, root)
    plan = plan_checks.Plan(rig_directory(root / request["rig"]), data, request.get("checkBody"))
    drawn = None
    if "frames" in request:
        drawn = [pixel.load_rgba(root / path) for path in request["frames"]]
    elif built:
        # Body geometry excludes effect layers, as does the posed reference.
        drawn = [pixel.load_rgba(built / row["body"]) for row in read_json(built / "frames.json")]
    if drawn is not None and (
        len(drawn) != len(plan.frames) or any(img.shape != plan.setup["img"].shape for img in drawn)
    ):
        raise ValueError("검사할 PNG의 수와 크기를 자세 목록과 맞춰 주세요.")
    guides = None
    if profile == "generated" and "poseFrames" in request:
        guides = [pixel.load_rgba(root / path) for path in request["poseFrames"]]
        if len(guides) != len(plan.frames) or any(img.shape != plan.setup["img"].shape for img in guides):
            raise ValueError("자세 PNG의 수와 크기를 자세 목록과 맞춰 주세요.")
    return plan_report(plan, data, request, root, out, drawn=drawn, built=built, guides=guides)


def angle_delta(a, b):
    return (a - b + 180) % 360 - 180


def variant_name(angle):
    if angle == 0:
        return "base"
    return ("p" if angle > 0 else "n") + f"{abs(angle):05.1f}".replace(".", "_")


def variant_tile(rig, parts, attachment, pivot, angle, children, cache, line=None):
    part = parts[attachment]
    ax, ay = part["at"]
    h, w = part["img"].shape[:2]
    radius = math.ceil(max(math.hypot(x - pivot[0], y - pivot[1])
                           for x in (ax, ax + w) for y in (ay, ay + h))) + 3
    side = 2 * radius + 1
    if side * side > 4_194_304:
        raise ValueError(f"부위의 회전 영역이 너무 큽니다: {attachment}")
    plane = np.zeros((side, side, 4), np.uint8)
    dither = np.zeros((side, side), dtype=bool) if "dither" in part else None
    rig2d.draw(plane, attachment, part, pivot, [radius, radius], angle, cache=cache, dither=dither)
    if line is not None and angle:
        preserve_turn_fill(plane, part, pivot, [radius, radius], angle, line, dither)
    ys, xs = np.nonzero(plane[..., 3])
    if len(xs):
        left, top = int(xs.min()), int(ys.min())
        crop = plane[top:ys.max() + 1, left:xs.max() + 1]
    else:
        left = top = radius
        crop = plane[:1, :1]
    ref = [radius - left, radius - top]
    anchors = {name: [int(round(v)) for v in rig2d.rot(np.subtract(child, pivot), angle) + ref]
               for name, child in children.items()}
    colors = {rig2d.rgb(color): symbol for symbol, color in rig["symbols"].items() if color is not None}
    rows = ["".join(colors[tuple(cell[:3])] if cell[3] else "." for cell in row) for row in crop]
    tile = {"rows": rows, "ref": ref, "anchors": anchors}
    if dither is not None and dither.any():
        tile["dither"] = [[int(x) - left, int(y) - top] for y, x in np.argwhere(dither)]
    return tile


def preserve_turn_fill(turned, part, pivot, centre, angle, line, dither=None):
    """Keep source fill whose centre landed on an inner outline cell when the turn was sampled."""
    source = part["img"]
    mask = source[..., 3] > 0
    fill = mask & (source[..., :3] != line).any(-1)
    on = turned[..., 3] > 0
    outlined = on & (turned[..., :3] == line).all(-1)
    still_fill = int(on.sum() - outlined.sum())
    required = math.ceil(int(on.sum()) * outline_rules.THIN_SHARE * float(fill.sum()) / max(1, int(mask.sum())))
    if still_fill >= required:
        return
    padded = np.pad(on, 1)
    inner = on & padded[:-2, 1:-1] & padded[2:, 1:-1] & padded[1:-1, :-2] & padded[1:-1, 2:]
    candidates = []
    for y, x in np.argwhere(fill):
        goal = rig2d.rot(np.add(part["at"], [x, y]) - pivot, angle) + centre
        xx, yy = np.rint(goal).astype(int)
        if 0 <= yy < on.shape[0] and 0 <= xx < on.shape[1] and outlined[yy, xx] and inner[yy, xx]:
            candidates.append((float(((goal - [xx, yy]) ** 2).sum()), y, x, yy, xx))
    for _, y, x, yy, xx in sorted(candidates):
        if outlined[yy, xx]:
            turned[yy, xx] = source[y, x]
            if dither is not None:
                dither[yy, xx] = part["dither"][y, x]
            outlined[yy, xx] = False
            still_fill += 1
            if still_fill >= required:
                break


def layers_for(rig):
    by_bone = {b["name"]: b for b in rig["bones"]}
    slot_of = {bone: s["name"] for s in rig["slots"] for bone in s.get("bones", [s["bone"]])}
    layers = []
    for rank, slot in enumerate(rig["slots"]):
        name = part_name(slot["name"])
        owner = bone = by_bone[slot["bone"]]
        while owner["parent"] is not None and slot_of.get(owner["parent"], name) == name:
            owner = by_bone[owner["parent"]]
        parent = slot_of.get(owner["parent"])
        layers.append({"layer": rank, "part": name, "parent": parent, "pivot": bone["pivot"],
                       "radius": bone.get("radius", 2), "fx": bool(slot.get("fx"))})
    return layers


def collect_poses(rig, data, layers, tolerance, fixed, known_angles=()):
    slots = {s["name"]: s for s in rig["slots"]}
    angles = {(name, s["part"]): [0.0] for name, s in slots.items() if s["part"] is not None}
    # A rebuild of some cuts first offers the turned shapes the kept cuts already use (a kept 3° cut may show the
    # 4° drawing), so a rebuilt cut at the same angle takes the same drawing instead of a new one beside it.
    for name, attachment, angle in known_angles:
        pool = angles.setdefault((name, attachment), [0.0])
        if round(angle, 1) not in pool:
            pool.append(round(angle, 1))
    poses = []
    for pose in data["poses"]:
        channels = rig2d.pose_channels(pose)
        world = rig2d.solve(rig, channels)
        z = channels["order"]
        if not data.get("reconstructed"):
            order = sorted(layers, key=lambda layer: (z.get(layer["part"], 0), layer["layer"]))
            z = {layer["part"]: rank - layer["layer"] for rank, layer in enumerate(order)}
        snapshots = {}
        for name, slot in slots.items():
            attachment = channels["attach"].get(name, slot["part"])
            if attachment is None:
                continue
            deg, pivot = world[slot["bone"]]
            deg = angle_delta(deg, 0)
            snapshots[name] = {"attachment": attachment, "angle": deg, "pivot": np.round(pivot).astype(int).tolist(), "z": z.get(name, 0)}
        poses.append(snapshots)
    for pose, entries in zip(data["poses"], poses):
        if pose["frame"] not in fixed:
            continue
        for name, entry in entries.items():
            pool = angles.setdefault((name, entry["attachment"]), [0.0])
            angle = round(entry["angle"], 1)
            if angle not in pool:
                pool.append(angle)
    for pose, entries in zip(data["poses"], poses):
        for name, entry in entries.items():
            deg = entry["angle"]
            pool = angles.setdefault((name, entry["attachment"]), [0.0])
            exact = round(deg, 1)
            near = 0.05 if abs(deg) < 0.05 else tolerance
            angle = exact if pose["frame"] in fixed else next(
                (a for a in pool if abs(angle_delta(a, deg)) <= near), exact,
            )
            if angle not in pool:
                pool.append(angle)
            entry["angle"] = angle
    return angles, poses


def build_shapes(rig, parts, layers, angles, previous, out, known=None, *, line=None):
    (out / "parts").mkdir()
    by_name = {s["name"]: s["part"] for s in rig["slots"]}
    by_layer = {layer["part"]: layer for layer in layers}
    kept, made, shapes, cache, sizes = [], [], {}, {}, {}
    known = known or {}
    for (name, attachment), variants in angles.items():
        if attachment not in parts:
            raise ValueError(f"{name} 슬롯에 붙일 부위가 없습니다: {attachment}")
        children = {layer["part"]: layer["pivot"] for layer in layers if layer["parent"] == name}
        suffix = "" if attachment == by_name[name] else "_" + part_name(attachment).encode("utf-8").hex()
        for angle in variants:
            variant = variant_name(angle) + suffix
            key = f"{name}.{variant}"
            file = Path("parts") / f"{key}.json"
            source = variant_tile(rig, parts, attachment, by_layer[name]["pivot"], angle, children, cache, line)
            digest = hashlib.sha256(json.dumps([rig["symbols"], attachment, source], sort_keys=True).encode()).hexdigest()
            shape = {"part": name, "variant": variant, "attachment": attachment, "angle": angle,
                     "baseVariant": "base" + suffix, "sourceShape": source, "sourceSha256": digest, **source}
            existing = known.get((name, attachment, angle))
            if existing is not None:
                shape.update({field: existing[field] for field in ("variant", "rows", "ref", "anchors")})
                shape["inputVariant"] = existing["variant"]
                shape.pop("dither", None)
                if existing.get("dither"):
                    shape["dither"] = existing["dither"]
            old_file = previous / file if previous is not None else None
            old = read_json(old_file) if old_file is not None and old_file.is_file() else None
            if existing is not None:
                kept.append(f"{name}.{existing['variant']}")
            elif old is not None and old.get("sourceSha256") == digest:
                shape.update({field: old[field] for field in ("rows", "ref", "anchors")})
                shape.pop("dither", None)
                if old.get("dither"):
                    shape["dither"] = old["dither"]
                kept.append(key)
            else:
                made.append(key)
            shapes[name, attachment, angle] = shape
            width, height = sizes.get(name, (0, 0))
            sizes[name] = max(width, max(map(len, shape["rows"]))), max(height, len(shape["rows"]))
    for shape in shapes.values():
        name = shape["part"]
        base = shapes.get((name, by_name[name], 0.0))
        if base is not None:
            shape["baseVariant"] = base["variant"]
        elif (name, shape["attachment"], 0.0) in shapes:
            shape["baseVariant"] = shapes[name, shape["attachment"], 0.0]["variant"]
        width, height = sizes[shape["part"]]
        rows = [row.ljust(width, ".") for row in shape["rows"]]
        shape["rows"] = rows + ["." * width] * (height - len(rows))
        source = shape["sourceShape"]
        rows = [row.ljust(width, ".") for row in source["rows"]]
        source["rows"] = rows + ["." * width] * (height - len(rows))
        write_json(out / "parts" / f"{shape['part']}.{shape['variant']}.json", shape)
    return shapes, kept, made


def place_parts(layers, shapes, pose, *, pristine=False, follow_anchors=True, fixed_parts=()):
    by_name = {layer["part"]: layer for layer in layers}
    placed = {}

    def place(name):
        if name in placed:
            return placed[name]
        target = pose[name]
        shape = shapes[name, target["attachment"], target["angle"]]
        source = shape["sourceShape"]
        drawing = source if pristine else shape
        parent = by_name[name]["parent"]
        pos = np.subtract(target["pivot"], drawing["ref"])
        entry = {"part": name, "variant": shape["variant"], "z": target["z"]}
        if parent in pose and follow_anchors and name not in fixed_parts:
            parent_entry = place(parent)
            par = pose[parent]
            parent_shape = shapes[parent, par["attachment"], par["angle"]]
            generated = parent_shape["sourceShape"]
            parent_draw = generated if pristine else parent_shape
            anchor = parent_draw["anchors"].get(name, generated["anchors"].get(name, generated["ref"]))
            offset = (np.subtract(target["pivot"], par["pivot"])
                      - np.subtract(generated["anchors"].get(name, generated["ref"]), generated["ref"]))
            pos = np.array(parent_entry["pos"]) + anchor - np.array(drawing["ref"]) + offset
            entry.update(anchor=f"{parent}.{name}", offset=offset.tolist())
        else:
            entry["at"] = pos.tolist()
        placed[name] = {**entry, "pos": pos.tolist()}
        return placed[name]

    return [place(layer["part"]) for layer in layers if layer["part"] in pose]


def ground_parts(entries, shapes, fx, ground, *, pristine=False):
    bottoms = []
    for entry in entries:
        if entry["part"] in fx:
            continue
        shape = shapes[entry["part"], entry["variant"]]
        rows = (shape["sourceShape"] if pristine else shape)["rows"]
        bottom = next((y for y in range(len(rows) - 1, -1, -1) if rows[y].strip(".")), None)
        if bottom is not None:
            bottoms.append(bottom + entry["pos"][1])
    if not bottoms:
        return
    delta = ground - max(bottoms)
    for entry in entries:
        entry["pos"][1] += delta
        if "at" in entry:
            entry["at"][1] += delta


def render_motion(build, body_images=None):
    composer = outline_rules.Rig(build)
    folder = build / "frames"
    folder.mkdir(exist_ok=True)
    frames, images = [], []
    for number, motion in enumerate(composer.motion["frames"], 1):
        entries = motion["parts"]
        body = composer.render(composer.compose([p for p in entries if p["part"] not in composer.fx]))
        if body_images is not None:
            body = body_images[number - 1]
        effects = {p["part"]: composer.render(composer.compose([p])) for p in composer.draw_order(entries)
                   if p["part"] in composer.fx}
        flat = rig2d.flat(body.copy(), effects)
        images.append(flat)
        file = f"frames/{number:04}.png"
        Image.fromarray(flat).save(build / file)
        fx = {}
        for name, image in effects.items():
            fx[name] = f"frames/{number:04}.fx.{part_name(name)}.png"
            Image.fromarray(image).save(build / fx[name])
        body_file = file if not fx else f"frames/{number:04}.body.png"
        if fx:
            Image.fromarray(body).save(build / body_file)
        clipped = 0
        for part in entries:
            key = f"{part['part']}.{part['variant']}"
            ys, xs = np.nonzero(composer.shape(key)["grid"] != ".")
            x, y = part["pos"]
            w, h = composer.canvas
            clipped += int(((xs + x < 0) | (xs + x >= w) | (ys + y < 0) | (ys + y >= h)).sum())
        frames.append({"frame": number, "ms": motion["ms"], "image": file, "body": body_file, "fx": fx,
                       "clipped": clipped})
    write_json(build / "frames.json", frames)
    rig2d.sheet(images, build / "frames-sheet.png", 4)
    return {"rig": "variant-rig.json", "motion": "motion.json", "frames": "frames.json", "sheet": "frames-sheet.png"}


def rigbuild(request, root, out, *, known=None):
    data = read_plan(request, root)
    source = rig_directory(root / request["rig"])
    rig, parts = rig2d.load(source)
    layers = layers_for(rig)
    tolerance = float(request.get("tolerance", 2.5))
    if not math.isfinite(tolerance) or not 0 <= tolerance <= 180:
        raise ValueError("회전 허용 오차는 0~180도여야 합니다.")
    fixed = set(request.get("fixedFrames", []))
    if fixed - {pose["frame"] for pose in data["poses"]}:
        raise ValueError("고정할 프레임이 자세 목록 밖에 있습니다.")
    known_angles = sorted((name, attachment, angle) for name, attachment, angle in (known or {})
                          if fixed and angle is not None)
    angles, poses = collect_poses(rig, data, layers, tolerance, fixed, known_angles)
    if known:
        # An explicitly picked drawing replaces the turned shape. Its origin is already the selected ref.
        for entries in poses:
            for name, entry in entries.items():
                if (name, entry["attachment"], None) in known:
                    entry["angle"] = 0.0
        for key in angles:
            name, attachment = key
            if (name, attachment, None) in known:
                angles[key] = [0.0]
                known[name, attachment, 0.0] = known[name, attachment, None]
    previous = root / request["previous"] if "previous" in request else None
    palette = {s: c for s, c in rig["symbols"].items() if c is not None}
    if not palette:
        raise ValueError("리그 팔레트에 칠할 색이 없습니다.")
    darkest = pixel.darkest(list(palette.values()))
    shapes, kept, made = build_shapes(rig, parts, layers, angles, previous, out, known,
                                     line=darkest if request.get("preserveTurnFill") else None)
    line = next(s for s, c in palette.items() if rig2d.rgb(c) == darkest)
    write_json(out / "variant-rig.json", {"canvas": rig["canvas"], "ground_y": rig["ground_y"],
                                         "symbols": rig["symbols"], "outlineSymbol": line, "layers": layers})
    tag = request.get("tag", data.get("tag", "motion"))
    setup = {s["name"]: {"attachment": s["part"], "angle": 0.0, "pivot": layer["pivot"], "z": 0}
             for s, layer in zip(rig["slots"], layers) if s["part"] is not None}
    rest = place_parts(layers, shapes, setup, follow_anchors=False)
    source_rest = place_parts(layers, shapes, setup, pristine=True, follow_anchors=False)
    frames = [{"label": p.get("cut", p.get("label", f"{tag}:{p['frame']}")), "ms": p["ms"], "note": p.get("note", ""),
               "parts": place_parts(layers, shapes, pose, fixed_parts=p.get("fixedParts", ())),
               "sourceParts": place_parts(layers, shapes, pose, pristine=True, fixed_parts=p.get("fixedParts", ()))}
              for p, pose in zip(data["poses"], poses)]
    kept_placements = request.get("keptPlacements", {})
    ground_frames = set(request.get("groundFrames", []))
    if kept_placements or ground_frames:
        drawings = {(shape["part"], shape["variant"]): shape for shape in shapes.values()}
        # W56b: effects and a weapon (no flesh) do not stand on the floor.
        fx = {layer["part"] for layer in layers if layer["fx"] or layer["radius"] == 0}
        for frame in frames:
            old = kept_placements.get(frame["label"])
            if old and {(p["part"], p["variant"]) for p in old} == {(p["part"], p["variant"]) for p in frame["parts"]}:
                frame["parts"] = old
            if frame["label"] in ground_frames and rig["ground_y"] is not None:
                ground_parts(frame["parts"], drawings, fx, rig["ground_y"])
                ground_parts(frame["sourceParts"], drawings, fx, rig["ground_y"], pristine=True)
    loop = bool(data.get("loop", request.get("loop", False)))
    write_json(out / "motion.json", {"tag": tag, "loop": loop, "rest": rest, "sourceRest": source_rest, "frames": frames})
    result = render_motion(out)
    if request.get("profile") != "generated" and Skips(request).wants("drawn.outline", "외곽선", "block"):
        write_json(out / "outline-check.json", outline_rules.check(out, request.get("outline", "darkest")))
        result["outlineCheck"] = "outline-check.json"
    return {**result, "kept": kept, "new": made}


def rigwhere(request, root, out):
    rig = outline_rules.Rig(root / request["build"])
    number, x, y = (request[key] for key in ("frame", "x", "y"))
    frames = rig.motion["frames"]
    if type(number) is not int or not 1 <= number <= len(frames):
        raise ValueError(f"프레임은 1..{len(frames)}입니다.")
    if type(x) is not int or type(y) is not int or not (0 <= x < rig.canvas[0] and 0 <= y < rig.canvas[1]):
        raise ValueError("찾을 칸이 캔버스 밖에 있습니다.")
    order = rig.draw_order(frames[number - 1]["parts"])
    order.sort(key=lambda q: q["part"] in rig.fx)
    hits = []
    for entry in reversed(order):
        key = f"{entry['part']}.{entry['variant']}"
        tx, ty = x - entry["pos"][0], y - entry["pos"][1]
        grid = rig.shape(key)["grid"]
        if 0 <= ty < grid.shape[0] and 0 <= tx < grid.shape[1] and grid[ty, tx] != ".":
            hits.append({"part": entry["part"], "variant": entry["variant"], "file": f"parts/{key}.json",
                         "row": ty, "column": tx, "symbol": str(grid[ty, tx])})
    result = {"frame": number, "at": [x, y], "front": hits[0] if hits else None, "under": hits[1:],
              "legend": {symbol: color or "투명" for symbol, color in rig.symbols.items()}}
    if not hits:
        result["note"] = "이 칸은 비어 있습니다(배경)."
    return result


def rigoutline(request, root, out, *, locked=frozenset()):
    source = root / request["build"]
    for name in ("variant-rig.json", "motion.json"):
        shutil.copyfile(source / name, out / name)
    shutil.copytree(source / "parts", out / "parts")
    rule = request.get("outline", "darkest")
    changes = outline_rules.repair(out, locked) if rule == "darkest" else {"shapes": [], "skipped": rule}
    result = render_motion(out)
    if Skips(request).wants("drawn.outline", "외곽선", "block"):
        write_json(out / "outline-check.json", outline_rules.check(out, rule))
        result["outlineCheck"] = "outline-check.json"
    return {**result, **changes}


if __name__ == "__main__":
    raise SystemExit(run_tool(__doc__, {
        "rigplan": rigplan, "rigbuild": rigbuild, "rigwhere": rigwhere, "rigoutline": rigoutline,
    }))
