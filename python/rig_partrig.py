"""Translate the native pose builder's outputs into the partrig file shapes."""
import colorsys
import re
import shutil

import numpy as np

import directions
import pixel
import rig2d
import rig_ops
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
    for pose in data["poses"]:
        for field in ("move", "ik"):
            pose[field] = {key: [p["x"], p["y"]] if isinstance(p, dict) else p
                           for key, p in pose.get(field, {}).items()}
        for name, variant in pose.get("attach", {}).items():
            shape = shapes.get((name, variant))
            if shape is None:
                continue
            stem = part_name(f"__{name}.{variant}")
            if not (source / "parts" / f"{stem}.json").exists():
                x, y = bones[slots[name]["bone"]]
                rx, ry = shape["ref"]
                write_json(source / "parts" / f"{stem}.json", {"at": [x - rx, y - ry], "rows": shape["rows"]})
            pose["attach"][name] = stem
            known[name, stem, None] = shape
            # Explicitly selected drawings already have their turn baked in.
    write_json(source / "rig.json", rig)
    write_json(source / "poses.json", data)
    return source, rig, header, shapes, known


def plan(root, out, scratch, args):
    source, *_ = setup(root, scratch)
    report = rig_ops.rigplan(pose_request(args), source, out)
    messages = report["fails"] + report["warnings"]
    (out / "feedback.md").write_text("\n".join(f"- {message}" for message in messages) + "\n"
                                     if messages else "자세 검사 통과\n", encoding="utf-8")


def size(shape):
    return [max(map(len, shape["rows"])), len(shape["rows"])]


def formal_build(source, out, rig, header, shapes, cuts=None):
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
        if (name, variant) in shapes or (cuts is not None and (name, variant) not in used):
            continue
        layer_shapes[name][variant] = {key: shape[key] for key in ("part", "variant", "ref", "anchors", "rows")}
        layer_shapes[name][variant]["angle"] = shape["angle"] if variant != "base" else None
        write_json(out / "parts" / path.name, {**layer_shapes[name][variant], "tile_size": size(shape)})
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


def pose_request(args):
    return {"rig": ".", "plan": "poses.json", "original": "base.png", "keep": args.get("keep", [])}


def build(root, out, scratch, args):
    source, rig, header, shapes, known = setup(root, scratch)
    staged = scratch / "build"
    staged.mkdir()
    report = scratch / "plan"
    report.mkdir()
    request = pose_request(args)
    checks = rig_ops.rigplan(request, source, report)
    if not checks["pass"]:
        write_json(out / "check.json", checks)
        return
    rig_ops.rigbuild(request, source, staged, known=known)
    checks["outline"] = read_json(staged / "outline-check.json")
    write_json(out / "check.json", checks)
    formal_build(staged, out, rig, header, shapes, args.get("cuts"))


def outline(root, out, _scratch, args):
    rig = read_json(root / "rig.json")
    _, shapes = shape_inputs(root, rig)
    line = pixel.darkest([c for c in rig["symbols"].values() if c])
    wanted = args.get("shapes")
    proposal = []
    for (part, variant), shape in shapes.items():
        shape_id = shape.get("id", f"{part}.{variant}")
        if wanted is not None and shape_id not in wanted:
            continue
        image = rig2d.decode_parts({**rig, "bones": [], "slots": []},
                                   {part: {"at": [0, 0], "rows": shape["rows"]}})[part]["img"]
        _, patches = directions.outline_proposal(image, line, args.get("keep", []))
        if patches:
            proposal.append({"shapeId": shape_id, "part": part, "variant": variant, "cells": patches})
    write_json(out / "proposals.json", proposal)
