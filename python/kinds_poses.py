"""Prepare drawings, propose outline edits and check the four weapon poses."""
import math

import numpy as np
from PIL import Image, ImageDraw

import clean
import pixel
import stage
from kinds_item import ANGLES, grip_sheet, icon_length, icon_tip
from kinds_picture import bounds, place
from kinds_review import adjacent, opaque_point, picture_checks, point_amount
from pixel_components import components


def selection(args):
    poses = args.get("poses", list(ANGLES))
    if not poses or len(set(poses)) != len(poses) or any(pose not in ANGLES for pose in poses):
        raise ValueError("검사할 자세 이름을 확인해 주세요.")
    return poses


def projected_span(image, angle):
    ys, xs = np.nonzero(image[..., 3])
    radians = math.radians(angle)
    return float(np.ptp(xs * math.cos(radians) - ys * math.sin(radians)))


def icon_basis(folder, args):
    icon = pixel.load_rgba(folder / "icon.png")
    grip = args.get("iconGrip")
    if not opaque_point(icon, grip):
        raise ValueError("05에서 확정한 아이콘의 잡는 점을 읽을 수 없습니다.")
    tip = icon_tip(icon, grip)
    angle = math.degrees(math.atan2(grip[1] - tip[1], tip[0] - grip[0]))
    return icon, grip, projected_span(icon, angle)


def prepare(folder, spec, args, review, *, skips=None):
    _, _, span = icon_basis(folder, args)
    size, colors = spec["item"]["size"], spec["criteria"]["palette"]["colors"]
    frames, checks = {}, []
    (folder / "out" / "frames").mkdir(exist_ok=True)
    for pose in selection(args):
        source = pixel.load_rgba(folder / "sources" / f"{pose}.png")
        box = bounds(source)
        if box is None or (source[..., 3] >= pixel.ALPHA).all():
            raise ValueError(f"{pose}: 투명한 바탕에 무기 한 자루를 그려 주세요.")
        if max(box[2] - box[0], box[3] - box[1]) > size:
            logical, grid = pixel.detect_grid(source)
            if grid["gridContrast"] >= 0.06:
                source = logical
        figure = pixel.drop_specks(pixel.to_palette(source, colors))
        if bounds(figure) is None:
            raise ValueError(f"{pose}: 격자 변환 뒤 그림이 비었습니다.")
        drawn_span = projected_span(figure, ANGLES[pose])
        scale = span / drawn_span if drawn_span > span + 1 else 1
        image = place(figure, size, size, "object", scale=scale)
        path = f"frames/{pose}.png"
        Image.fromarray(image).save(folder / "out" / path)
        frames[pose] = path
        review(f"{pose}-grid.png", f"{pose} · 칸 좌표", grip_sheet(image))
        checks.extend(pose_rows(pose, picture_checks(image, spec, size, size, skips=skips, prefix=f"{pose}.")))
    return checks, {"frames": frames}


def outline(folder, spec, args, review, *, skips=None):
    colors = spec["criteria"]["palette"]["colors"]
    if spec["criteria"]["outline"] != "darkest" or not colors:
        raise ValueError("가장 어두운 색으로 외곽선을 그린 작업본에서만 다듬을 수 있습니다.")
    line = pixel.darkest(colors)
    proposals, checks = [], []
    for pose in selection(args):
        before = pixel.load_rgba(folder / "frames" / f"{pose}.png")
        opaque = before[..., 3] == 255
        keys, counts = np.unique(before[opaque][:, :3], axis=0, return_counts=True)
        protected = {tuple(key) for key, count in zip(keys, counts) if count <= clean.ACCENT_SHARE * opaque.sum()}
        thinned, _ = stage.tidy(before, line, protected)
        gap = np.zeros(opaque.shape, bool)
        for y, x in pixel.outline_gaps(thinned, line):
            gap[y, x] = clean.key(thinned[y, x]) not in protected and opaque[y, x]
        for piece in components(gap):
            if len(piece) <= 3:
                for y, x in piece:
                    thinned[y, x] = (*line, 255)
        _, after = stage.tidy(thinned, line, protected)
        cells = stage.proposal_cells(before, after)
        preview = adjacent([before, after, after], 4)
        draw = ImageDraw.Draw(preview)
        offset = 8 * before.shape[1] + 32
        for cell in cells:
            x, y = offset + cell["x"] * 4, cell["y"] * 4
            draw.rectangle((x, y, x + 3, y + 3), outline="#ff3b70")
        review(f"{pose}-outline-4x.png", f"{pose} · 지금 그림 / 제안 / 바뀐 칸", preview)
        proposal_id = f"{pose}.outline"
        row = stage.check(proposal_id, "자세 외곽선", not cells, "그림을 보고 바꿀 칸을 골라 주세요.", f"{len(cells)}칸")
        row["frameId"] = pose
        if cells:
            row["proposalId"] = proposal_id
            proposals.append({"id": proposal_id, "label": f"{pose} · 외곽선", "reason": "그림의 실루엣을 두고 외곽선을 다듬습니다.",
                              "layerId": "body", "frameId": pose, "cells": cells})
        checks.append(row)
    return checks, {}, proposals


def pose_rows(pose, rows):
    return [{**row, "id": f"{pose}.{row['id']}", "frameId": pose, "text": f"{pose} · {row['text']}"} for row in rows]


def check(folder, spec, args, review, *, skips=None):
    skips = skips or stage.Skips()
    icon, grip, _ = icon_basis(folder, args)
    size = spec["item"]["size"]
    length = None
    checks, cells, lengths = [], {}, []
    review("icon-grid.png", "05 확정 아이콘 · 칸 좌표", grip_sheet(icon, grip, icon_tip(icon, grip)))
    for index, (pose, angle) in enumerate(ANGLES.items()):
        img = pixel.load_rgba(folder / "frames" / f"{pose}.png")
        points = args.get("points", {}).get(pose, {})
        start, end = points.get("grip"), points.get("tip")
        valid = opaque_point(img, start) and opaque_point(img, end) and start != end
        rows = picture_checks(img, spec, size, size, skips=skips, prefix=f"{pose}.")
        rows.append(stage.check("points", "잡는 점과 끝점", valid,
                                "서로 다른 두 불투명한 칸 위에 점을 찍어 주세요.",
                                "맞음" if valid else "두 점이 같은 칸" if opaque_point(img, start) and opaque_point(img, end)
                                else f"잡는 점 {point_amount(img, start)} · 끝점 {point_amount(img, end)}", level="block"))
        review(f"{pose}-grid.png", f"{pose} · 칸 좌표", grip_sheet(img, start if opaque_point(img, start) else None, end if opaque_point(img, end) else None))
        if valid:
            if skips.wants(f"{pose}.length", "무기 길이", "block"):
                if length is None:
                    length = icon_length(icon, grip)
                distance = math.dist(start, end)
                lengths.append(distance)
                rows.append(stage.check("length", "무기 길이", abs(distance - length) <= 2, "아이콘 길이와 2px 이내로 맞춰 주세요.",
                                        f"{distance:.2f}px · 아이콘 {length:.2f}px", level="block"))
            if skips.wants(f"{pose}.angle", "무기 각도", "block"):
                measured = math.degrees(math.atan2(start[1] - end[1], end[0] - start[0]))
                deviation = abs((measured - angle + 180) % 360 - 180)
                rows.append(stage.check("angle", "무기 각도", deviation <= 10, "기준 각도와 10° 이내로 맞춰 주세요.",
                                        f"{measured:.1f}° · 기준 {angle}°", level="block"))
            cells[pose] = {"cell": index, "grip": start, "tip": end, "angle": angle}
        checks.extend(pose_rows(pose, rows))
    result = {"size": size, "grip": grip}
    if len(cells) == len(ANGLES):
        result["poseSet"] = {"version": 1, "sheet": "item.poses.png", "poses": cells}
    if len(cells) == len(ANGLES) and skips.wants("lengthSpread", "자세 사이의 길이", "block"):
        if len(lengths) != len(ANGLES):
            lengths = [math.dist(cell["grip"], cell["tip"]) for cell in cells.values()]
        spread = max(lengths) - min(lengths)
        checks.append(stage.check("lengthSpread", "자세 사이의 길이", spread <= 2, "자세끼리 무기 길이를 2px 이내로 맞춰 주세요.",
                                  f"{spread:.2f}px", level="block"))
    if (folder / "character.png").is_file():
        review("character-scale.png", "캐릭터와 아이콘 · 같은 배율", adjacent([pixel.load_rgba(folder / "character.png"), icon], 4))
    return checks, {"item": result}
