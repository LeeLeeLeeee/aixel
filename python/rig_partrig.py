"""Translate the native pose builder's outputs into the partrig file shapes."""
import colorsys
import re
import shutil

import numpy as np

import pixel
import rig2d
import rig_cut_cleanup
import rig_ops
import rig_outline_rules as outline_rules
from rig_io import part_name, read_json, write_json

ANGLE = re.compile(r"^([pn])(\d{3})_(\d)$")


def read_angle(shape):
    if "angle" in shape:
        return shape["angle"]
    name = shape["variant"]
    if name == "base":
        return None
    match = ANGLE.fullmatch(name)
    if match is None:
        return None
    return (-1 if match[1] == "n" else 1) * float(f"{match[2]}.{match[3]}")


def hue(color):
    return colorsys.rgb_to_hsv(*(c / 255 for c in rig2d.rgb(color)))[0]


def luma(color):
    return sum(c * weight for c, weight in zip(rig2d.rgb(color), (0.2126, 0.7152, 0.0722)))


def auto_ramps(colors):
    groups = {}
    for color in colors:
        h, s, v = colorsys.rgb_to_hsv(*(c / 255 for c in rig2d.rgb(color)))
        key = "grey" if s < 0.22 or v < 0.12 else f"h{int(((h * 360 + 15) % 360) // 30)}"
        groups.setdefault(key, []).append(color)

    def distance(a, b):
        gap = abs(np.mean([hue(c) for c in a]) - np.mean([hue(c) for c in b]))
        return min(gap, 1 - gap)

    while len(groups) > 1:
        lone = next((key for key, group in groups.items() if len(group) == 1), None)
        if lone is None:
            break
        group = groups.pop(lone)
        groups[min(groups, key=lambda key: distance(group, groups[key]))] += group
    ramps = []
    for _, group in sorted(groups.items()):
        group.sort(key=hue)
        count = (len(group) + 7) // 8
        size = (len(group) + count - 1) // count
        ramps.extend(group[i:i + size] for i in range(0, len(group), size))
    return {f"r{i}": sorted(group, key=luma) for i, group in enumerate(ramps)}


def palette(rig):
    colors = sorted({c.lower() for c in rig["symbols"].values() if c is not None})
    if not colors:
        raise ValueError("리그 팔레트에 칠할 색이 없습니다.")
    outline = min(colors, key=luma)
    ramps = auto_ramps([c for c in colors if c != outline])
    return {"outline": outline, "ramps": ramps, "material_order": list(ramps), "parts": {}}


def role_colors(colors):
    return {"transparent": None, "outline": colors["outline"], **{
        f"{ramp}.{i}": color for ramp, steps in colors["ramps"].items()
        for i, color in enumerate(steps)
    }}


def shape_inputs(root, rig):
    folder = root / "shapes"
    header = folder / "parts.json"
    if not header.is_file():
        return None, {}
    header = read_json(header)
    color_file = folder / "colors.json"
    rgba_symbols = rig["symbols"]
    if color_file.is_file():
        by_role = role_colors(read_json(color_file))
        rgba_symbols = {s: role if role.startswith("#") else by_role[role]
                        for s, role in header["symbols"].items()}
    letters = {value.lower() if isinstance(value, str) else None: s for s, value in rig["symbols"].items()}
    lookup = {s: letters[value.lower() if isinstance(value, str) else None]
              for s, value in rgba_symbols.items() if (value.lower() if isinstance(value, str) else None) in letters}
    shapes = {}
    for layer in header["layers"]:
        name = part_name(layer["part"])
        for value in layer["variants"]:
            variant = part_name(value)
            shape = read_json(folder / f"{name}.{variant}.json")
            if shape["part"] != name or shape["variant"] != variant:
                raise ValueError(f"{name}.{variant} 파일과 부위·모양 이름이 다릅니다.")
            shapes[name, variant] = {**shape, "angle": read_angle(shape),
                                     "rows": ["".join(lookup[s] for s in row) for row in shape["rows"]]}
    return header, shapes


def setup(root, scratch):
    source = scratch / "pose-input"
    source.mkdir()
    shutil.copyfile(root / "base.png", source / "base.png")
    shutil.copytree(root / "parts", source / "parts")
    rig = read_json(root / "rig.json")
    header, shapes = shape_inputs(root, rig)
    bones = {b["name"]: b["pivot"] for b in rig["bones"]}
    slots = {s["name"]: s for s in rig["slots"]}
    known = {}
    for layer in header["layers"] if header else []:
        name = layer["part"]
        if name not in slots:
            continue
        attachment = slots[name]["part"]
        for variant in layer["variants"]:
            shape = shapes[name, variant]
            if variant == layer["base_variant"] and attachment is not None:
                known.setdefault((name, attachment, 0.0), shape)
            elif shape["angle"] is not None and attachment is not None:
                known.setdefault((name, attachment, shape["angle"]), shape)
    data = read_json(root / "poses.json")
    children = {}
    for layer in rig_ops.layers_for(rig):
        if layer["parent"] is not None:
            children.setdefault(layer["parent"], {})[layer["part"]] = layer["pivot"]
    for pose in data["poses"]:
        for field in ("move", "ik"):
            pose[field] = {key: [p["x"], p["y"]] if isinstance(p, dict) else p
                           for key, p in pose.get(field, {}).items()}
        for name, variant in pose.get("attach", {}).items():
            shape = shapes.get((name, variant))
            if shape is None:
                continue
            stem = part_name(f"__{name}.{variant}")
            x, y = bones[slots[name]["bone"]]
            rx, ry = shape["ref"]
            if not (source / "parts" / f"{stem}.json").exists():
                part = {"at": [x - rx, y - ry], "rows": shape["rows"]}
                if shape.get("dither"):
                    part["dither"] = shape["dither"]
                write_json(source / "parts" / f"{stem}.json", part)
            pose["attach"][name] = stem
            if shape.get("turns"):
                # M10e: a foreshortened shape is drawn in the rest direction and turns with its bone like a base
                # shape: as drawn at 0 degrees, turned for the other angles. Children follow the pose's moves, so its
                # anchors are where the rest children hang (the drawn ends would move them a second time).
                rest = {child: [cx - x + rx, cy - y + ry] for child, (cx, cy) in children.get(name, {}).items()}
                known[name, stem, 0.0] = {**shape, "anchors": rest}
                continue
            known[name, stem, None] = shape
            # Explicitly selected drawings already have their turn baked in.
    write_json(source / "rig.json", rig)
    write_json(source / "poses.json", data)
    return source, rig, header, shapes, known


def plan(root, out, scratch, args):
    source, *_ = setup(root, scratch)
    rig_ops.rigplan({**pose_request(args, source), "loopBoundary": args.get("loopBoundary", False)}, source, out)


def size(shape):
    return [max(map(len, shape["rows"])), len(shape["rows"])]


def turned_fill(root, rig, layers, variants, used):
    """Return local cells so the final snapped placement and foreground decide what is exposed."""
    _, parts = rig2d.load(root)
    spans = read_json(root / "hidden.json")
    attachments = {s["name"]: s["part"] for s in rig["slots"]}
    cache, result = {}, {}
    for layer in layers:
        name = layer["part"]
        if not spans.get(name):
            continue
        part = parts[attachments[name]]
        ax, ay = part["at"]
        mask = np.zeros(part["img"].shape[:2], dtype=bool)
        for x, y, width in spans[name]:
            if 0 <= y - ay < mask.shape[0]:
                mask[y - ay, max(0, x - ax):max(0, x - ax + width)] = True
        mask &= part["img"][..., 3] > 0
        for variant, shape in variants[name].items():
            if (name, variant) not in used:
                continue
            w, h = size(shape)
            plane = np.zeros((h, w, 4), np.uint8)
            rig2d.draw(plane, name, part, layer["pivot"], shape["ref"], shape.get("angle") or 0,
                       cache=cache, mask=mask)
            result[f"{name}.{variant}"] = np.argwhere(plane[..., 3])[:, ::-1].tolist()
    return result


def formal_build(source, out, rig, header, shapes, cuts=None, repaired=(), hidden_root=None):
    native = read_json(source / "variant-rig.json")
    motion = read_json(source / "motion.json")
    colors = palette(rig)
    symbols = {letter: color.lower() if isinstance(color, str) else "transparent"
               for letter, color in rig["symbols"].items()}
    selected = [f for f in motion["frames"] if cuts is None or f["label"] in cuts]
    if cuts is not None and {f["label"] for f in selected} != set(cuts):
        raise ValueError("다시 지을 컷이 자세 목록에 없습니다.")
    used = {(p["part"], p["variant"]) for f in selected for p in f["parts"]}
    (out / "parts").mkdir()
    (out / "motions").mkdir()
    old_layers = {layer["part"]: layer for layer in header["layers"]} if header else {}
    layer_shapes = {layer["part"]: {} for layer in native["layers"]}
    for (name, variant), shape in shapes.items():
        if name in layer_shapes:
            layer_shapes[name][variant] = shape
    for path in (source / "parts").glob("*.json"):
        shape = read_json(path)
        name, variant = shape["part"], shape["variant"]
        if ((name, variant) in shapes and f"{name}.{variant}" not in repaired
                or cuts is not None and (name, variant) not in used):
            continue
        layer_shapes[name][variant] = {key: shape[key] for key in ("part", "variant", "ref", "anchors", "rows")}
        if shape.get("dither"):
            layer_shapes[name][variant]["dither"] = shape["dither"]
        layer_shapes[name][variant]["angle"] = shape["angle"] if variant != "base" else None
        write_json(out / "parts" / path.name, {**layer_shapes[name][variant], "tile_size": size(shape)})
    if hidden_root:
        write_json(out / "hidden.json", turned_fill(hidden_root, rig, native["layers"], layer_shapes, used))
    slots = {s["name"]: s for s in rig["slots"]}
    layers = []
    for layer in native["layers"]:
        name, parent = layer["part"], layer["parent"]
        variants = layer_shapes[name]
        if not variants:
            continue
        metadata = old_layers.get(name, {})
        ramps = metadata.get("ramps", [])
        colors["parts"][name] = ramps
        layers.append({"layer": layer["layer"] + 1, "part": name,
                       "tile_size": [max(size(shape)[i] for shape in variants.values()) for i in (0, 1)],
                       "parent": parent if parent in layer_shapes and layer_shapes[parent] else None,
                       "attach": name if parent in layer_shapes and layer_shapes[parent] else None,
                       "kind": metadata.get("kind", "fx" if slots[name].get("fx") else
                                            ("equip" if layer["radius"] == 0 else "body")),
                       "base_variant": metadata.get("base_variant", "base" if "base" in variants else next(iter(variants))),
                       "variants": sorted(variants), "ramps": ramps})
    write_json(out / "parts" / "parts.json", {"char": rig["char"], "canvas": rig["canvas"],
               "ground_y": rig["ground_y"], "facing": (header or {}).get("facing", "right"),
               "symbols": symbols, "layers": layers})
    write_json(out / "colors.json", colors)
    tag = part_name(motion["tag"])
    frames = [{**{key: frame[key] for key in ("label", "ms", "note")},
               "parts": [{"part": p["part"], "variant": p["variant"], "z": p["z"], "anchor": p.get("anchor"),
                          "offset": p.get("offset", [0, 0]), "pos": p["pos"]} for p in frame["parts"]]}
              for frame in selected]
    write_json(out / "motions" / f"{tag}.json", {"tag": tag, "direction": "forward",
                                                "repeat": 0 if motion["loop"] else 1, "frames": frames})


def pose_request(args, source):
    notices = args.get("notices", [])
    if not isinstance(notices, list) or any(not isinstance(rule, str) for rule in notices):
        raise ValueError("알림 규칙 목록을 확인해 주세요.")
    request = {"rig": ".", "plan": "poses.json", "original": "base.png", "keep": args.get("keep", []),
               "outline": args.get("outline", "darkest"), "skip": args.get("skip", []), "notices": notices}
    body = args.get("checkBody")
    if body is not None:
        if (not isinstance(body, dict) or type(body.get("slides")) is not bool or not isinstance(body.get("names"), dict)
                or any(not isinstance(name, str) for name in body["names"].values())):
            raise ValueError("검사에 쓸 몸 틀 이름과 디딤 방식을 확인해 주세요.")
        request["checkBody"] = body
    data = read_json(source / "poses.json")
    if data.get("reconstructed"):
        # Replayed partrig angles name existing drawings exactly; a near angle must not take another cut's drawing.
        request["tolerance"] = 0
    cuts = args.get("cuts")
    if cuts is not None:
        poses = data["poses"]
        frames = {pose.get("cut", pose.get("label")): pose["frame"] for pose in poses}
        if not isinstance(cuts, list) or any(not isinstance(cut, str) or cut not in frames for cut in cuts):
            raise ValueError("다시 지을 컷이 자세 목록에 없습니다.")
        selected = set(cuts)
        request["fixedFrames"] = [number for cut, number in frames.items() if cut not in selected]
    return request


def earlier_pictures(args, root):
    """`before`: per cut, the picture the cut had before this run ('' for none); `oldShapes`: the shapes (`part.variant`)
    that picture was drawn with, unchanged. A replayed partrig motion reports outline faults on cells that are still
    exactly as they were drawn, and thin faults on those shapes, as warnings."""
    before = args.get("before")
    if before is None:
        return {}
    if not isinstance(before, list) or any(not isinstance(path, str) for path in before):
        raise ValueError("이전 컷 그림 목록을 확인해 주세요.")
    old_shapes = args.get("oldShapes", [])
    if not isinstance(old_shapes, list) or any(not isinstance(key, str) for key in old_shapes):
        raise ValueError("이전 모양 목록을 확인해 주세요.")
    return {"before": [str(root / path) if path else None for path in before], "oldShapes": old_shapes}


def build(root, out, scratch, args):
    source, rig, header, shapes, known = setup(root, scratch)
    staged = scratch / "build"
    staged.mkdir()
    report = scratch / "plan"
    report.mkdir()
    request = {**pose_request(args, source), **earlier_pictures(args, root),
               "keptPlacements": args.get("keptPlacements", {}), "groundFrames": args.get("groundFrames", []),
               "preserveTurnFill": args.get("cutCleanup", False) and args.get("outline", "darkest") == "darkest"}
    checks = rig_ops.rigplan(request, source, report)
    # M10d: rules the stage shows as notices (a model motion's 디딤 and 무게) do not stop the build.
    if any(issue["rule"] not in request["notices"] for issue in checks["failures"]):
        for name in ("check.json", "feedback.md", "sheet.png"):
            (report / name).replace(out / name)
        return
    rig_ops.rigbuild(request, source, staged, known=known)
    if args.get("cutCleanup"):
        touched = args.get("touchedShapes", [])
        if not isinstance(touched, list) or any(not isinstance(key, str) for key in touched):
            raise ValueError("손질한 모양 목록을 확인해 주세요.")
        images, changes = rig_cut_cleanup.build(staged, request["keep"], touched,
                                                use_outline=request["outline"] == "darkest")
        rig_ops.render_motion(staged, images)
        if "drawn.outline" not in request["skip"]:
            write_json(staged / "outline-check.json", outline_rules.check(staged, request["outline"], images=images))
        selected = set(args["cuts"]) if "cuts" in args else None
        frames = read_json(staged / "motion.json")["frames"]
        patches = {f["label"]: cells for f, cells in zip(frames, changes) if selected is None or f["label"] in selected}
        request["placedCuts"] = list(patches)
        cleanup = {"enabled": True, "cuts": [{"id": cut, "cells": len(cells)} for cut, cells in patches.items()]}
        write_json(out / "cut-cleanup.json", patches)
        repaired = ()
    else:
        cleaned = scratch / "cleaned"
        cleaned.mkdir()
        # Preserve the previous builder, including its shape repair, when cut cleanup is turned off.
        locked = set() if args.get("firstBuild") else {f"{part}.{variant}" for part, variant in shapes}
        cleanup = rig_ops.rigoutline({"build": "build", "outline": request["outline"], "skip": request["skip"]}, scratch, cleaned, locked=locked)
        repaired = cleanup["shapes"]
        staged = cleaned
    write_json(out / "cleanup.json", cleanup)
    rig_ops.rigplan(request, source, out, built=staged)
    (staged / "frames-sheet.png").replace(out / "built-sheet.png")
    formal_build(staged, out, rig, header, shapes, args.get("cuts"), repaired, root if args.get("traceFill") else None)


def inspect(root, out, scratch, args):
    source, _, header, shapes, known = setup(root, scratch)
    built = scratch / "build"
    built.mkdir()
    placed = args.get("placedCuts", [])
    request = {**pose_request(args, source), **earlier_pictures(args, root),
               "placedCuts": placed, "preserveTurnFill": bool(placed) and args.get("outline", "darkest") == "darkest"}
    request["profile"] = args.get("profile", "repaint")
    generated = request["profile"] == "generated"
    if generated and "poseFrames" in args:
        guides = args["poseFrames"]
        if not isinstance(guides, list) or any(not isinstance(file, str) for file in guides):
            raise ValueError("검사할 자세 그림 목록을 확인해 주세요.")
        request["poseFrames"] = [str(root / file) for file in guides]
    if generated and "undrawn" in args:
        # W74f: the cuts of a drawn motion not drawn yet (their numbers), left out of the check.
        undrawn = args["undrawn"]
        if not isinstance(undrawn, list) or any(not str(n).isdigit() for n in undrawn):
            raise ValueError("아직 안 그린 컷 목록을 확인해 주세요.")
        request["undrawn"] = undrawn
    rig_ops.rigbuild(request, source, built, known=known)
    inspect_outline = not generated and "drawn.outline" not in request["skip"]
    registered = None
    if generated:
        motion = read_json(built / "motion.json")
    else:
        native = outline_rules.Rig(built, pristine=True)
        motion = native.motion
        if inspect_outline and request["outline"] == "darkest":
            registered = outline_rules.registered_faults(native), native.drawn_joints
    bases = {layer["part"]: layer["base_variant"] for layer in header["layers"]}
    placements = read_json(root / "draft-placements.json")
    if len(placements) != len(motion["frames"]):
        raise ValueError("작업본의 부위 배치와 검사할 컷 수가 다릅니다.")
    for (part, variant), shape in shapes.items():
        path = built / "parts" / f"{part}.{variant}.json"
        saved = read_json(path) if path.exists() else {"baseVariant": bases[part]}
        saved.pop("dither", None)
        write_json(path, {**saved, **shape, "angle": saved.get("angle", shape.get("angle") or 0)})
    for frame, parts in zip(motion["frames"], placements):
        frame["parts"] = parts
    write_json(built / "motion.json", motion)
    if inspect_outline:
        images = [pixel.load_rgba(root / file) for file in args["frames"]]
        result = outline_rules.check(built, request["outline"], images=images, registered=registered)
        write_json(built / "outline-check.json", result)
    rig_ops.rigplan({**request, "frames": [str(root / file) for file in args["frames"]]}, source, out, built=built)


def outline(root, out, scratch, args):
    if args.get("outline", "darkest") != "darkest":
        write_json(out / "proposals.json", [])
        return
    source, rig, _, shapes, known = setup(root, scratch)
    wanted = args.get("shapes")
    before = scratch / "build"
    after = scratch / "repair"
    before.mkdir()
    after.mkdir()
    rig_ops.rigbuild(pose_request(args, source), source, before, known=known)
    rig_ops.rigoutline({"build": "build"}, scratch, after)
    proposal = []
    for (part, variant), shape in shapes.items():
        shape_id = shape.get("id", f"{part}.{variant}")
        if wanted is not None and shape_id not in wanted:
            continue
        file = before / "parts" / f"{part}.{variant}.json"
        if not file.is_file() or read_json(file).get("inputVariant") != variant:
            continue
        # Native tiles may be padded. A proposal addresses only the editable drawing.
        repaired = read_json(after / "parts" / file.name)["rows"]
        patches = [{"x": x, "y": y, "before": rig["symbols"].get(cell), "after": rig["symbols"].get(repaired[y][x])}
                   for y, row in enumerate(shape["rows"]) for x, cell in enumerate(row) if cell != repaired[y][x]]
        if patches:
            proposal.append({"shapeId": shape_id, "part": part, "variant": variant, "cells": patches})
    write_json(out / "proposals.json", proposal)
