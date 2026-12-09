"""Measurements and checks for a finished item icon."""
import math

import numpy as np
from PIL import Image, ImageDraw

from kinds_review import BACKGROUNDS, adjacent, backdrop, opaque_point, picture_checks, point_amount
from pixel import load_rgba
from stage import Skips, check

ANGLES = {"held": -30, "raised": 110, "swing_a": 20, "swing_b": -70}


def icon_tip(icon, grip):
    ys, xs = np.where(icon[..., 3] == 255)
    if not len(xs):
        raise ValueError("확정한 아이콘이 비어 있습니다.")
    far = np.argmax((xs - grip[0]) ** 2 + (ys - grip[1]) ** 2)
    return int(xs[far]), int(ys[far])


def icon_length(icon, grip):
    return math.dist(grip, icon_tip(icon, grip))


def shaft_width(icon, grip):
    """Count opaque pixels across the grip, perpendicular to the grip-to-tip line."""
    tip = icon_tip(icon, grip)
    dx, dy = tip[0] - grip[0], tip[1] - grip[1]
    length = math.hypot(dx, dy)
    if not length:
        return 1
    gx, gy = grip
    height, width = icon.shape[:2]
    if icon[gy, gx, 3] == 0:
        return None
    span = 1
    for direction in (-1, 1):
        for step in range(1, width + height):
            x = round(gx - direction * step * dy / length)
            y = round(gy + direction * step * dx / length)
            if not (0 <= x < width and 0 <= y < height and icon[y, x, 3]):
                break
            span += 1
    return span


def grip_sheet(img, grip=None, tip=None):
    scale, pad = 12, 24
    h, w = img.shape[:2]
    out = Image.new("RGBA", (w * scale + pad, h * scale + pad), (36, 40, 48, 255))
    out.alpha_composite(Image.fromarray(img).resize((w * scale, h * scale), Image.Resampling.NEAREST), (pad, pad))
    draw = ImageDraw.Draw(out)
    for x in range(w + 1):
        xx = pad + x * scale
        draw.line((xx, pad, xx, pad + h * scale), fill=(110, 115, 125, 110))
        if x < w and x % 2 == 0:
            draw.text((xx + 1, 8), str(x), fill="white")
    for y in range(h + 1):
        yy = pad + y * scale
        draw.line((pad, yy, pad + w * scale, yy), fill=(110, 115, 125, 110))
        if y < h and y % 2 == 0:
            draw.text((1, yy), str(y), fill="white")
    for point, color in ((grip, "#ff3b70"), (tip, "#ffe15e")):
        if point is None:
            continue
        x, y = (pad + (v + 0.5) * scale for v in point)
        draw.ellipse((x - 7, y - 7, x + 7, y + 7), outline=color, width=2)
        draw.line((x - 10, y, x + 10, y), fill=color, width=2)
        draw.line((x, y - 10, x, y + 10), fill=color, width=2)
    return out


def run(folder, spec, args, review, *, skips=None):
    skips = skips or Skips()
    img = load_rgba(folder / "picture.png")
    size, held = spec["item"]["size"], spec["item"]["held"]
    grip = args.get("grip") if held else None
    valid_grip = held and opaque_point(img, grip)
    checks = picture_checks(img, spec, size, size, gaps_block=True, skips=skips)
    checks.append(check("grip", "잡는 점", not held or valid_grip,
                        "잡는 점을 불투명한 칸 위에 찍어 주세요." if held else "손에 들지 않는 물건입니다.",
                        point_amount(img, grip) if held else "없음", level="block"))
    for scale in (1, 2, 4):
        for suffix, name, bg in BACKGROUNDS:
            review(f"icon-{scale}x-{suffix}.png", f"{scale}배 · {name} 바탕", backdrop(img, scale, bg))
    if held:
        review("grip.png", "잡는 점 · 칸 좌표", grip_sheet(img, grip if valid_grip else None))
    character = folder / "character.png"
    if valid_grip and args.get("madeFor"):
        length = icon_length(img, grip)
        limit = (size - 1) / max(max(abs(math.cos(math.radians(a))), abs(math.sin(math.radians(a)))) for a in ANGLES.values())
        checks.append(check("poseLength", "자세 칸에 들어가는 길이", 0 < length <= limit,
                            "아이콘의 잡는 점부터 끝까지가 자세 칸 안에 들어가야 합니다.",
                            f"{length:.1f}px · 한도 {limit:.1f}px", level="block"))
        if not skips.wants("weaponScale", "무기와 캐릭터 크기"):
            return checks, {"item": {"size": size, "grip": grip}}
        if character.is_file():
            height = args.get("characterHeight")
            ratio = f" · 캐릭터 키의 {length / height:.2f}배" if height else ""
            checks.append(check("weaponScale", "무기와 캐릭터 크기", True, f"무기 길이 {length:.1f}px{ratio}",
                                f"자루 두께 약 {shaft_width(img, grip)}px"))
            review("character-scale.png", "캐릭터와 아이콘 · 같은 배율", adjacent([load_rgba(character), img], 4))
        else:
            checks.append(check("weaponScale", "무기와 캐릭터 크기", False,
                                "들 캐릭터에 확정한 그림이 없어 키를 견주지 못했습니다.", f"무기 길이 {length:.1f}px"))
    return checks, {"item": {"size": size, "grip": grip if valid_grip else None}}
