"""Review and checks for a finished prop."""
from math import ceil

import numpy as np
from PIL import Image, ImageDraw

from prop_geometry import canvas, default_light_at, default_placement, diamond, prop_light, valid_anchor, valid_collision
from kinds_review import BACKGROUNDS, picture_checks
from pixel import load_rgba
from stage import check

PAD = 32


def suggested_collision(img, prop):
    """Opaque bounding box of the lowest three rows inside the ground area; a hint, never an automatic choice."""
    ground = default_placement(prop)["collision"]
    opaque = img[..., 3] == 255
    ys, xs = np.nonzero(opaque[ground["y"]:ground["y"] + ground["height"], :ground["width"]])
    if not len(ys):
        return None
    bottom = int(ys.max()) + ground["y"] + 1
    top = max(ground["y"], bottom - 3)
    ys, xs = np.nonzero(opaque[top:bottom, :ground["width"]])
    return {"x": int(xs.min()), "y": top + int(ys.min()),
            "width": int(xs.max() - xs.min() + 1), "height": int(ys.max() - ys.min() + 1)}


def tile_sheet(img, prop, anchor=None, collision=None, scale=4, bg=(52, 56, 64, 255)):
    pad = PAD
    h, w = img.shape[:2]
    out = Image.new("RGBA", (w * scale + pad * 2, h * scale + pad * 2), bg)
    out.alpha_composite(Image.fromarray(img).resize((w * scale, h * scale), Image.Resampling.NEAREST), (pad, pad))
    grid = Image.new("RGBA", out.size)
    draw = ImageDraw.Draw(grid)
    tile = prop["tileSize"] * scale
    for x in range(pad, pad + w * scale + 1, tile):
        draw.line((x, pad, x, pad + h * scale), fill=(132, 149, 167, 90))
    for y in range(pad, pad + h * scale + 1, tile):
        draw.line((pad, y, pad + w * scale, y), fill=(132, 149, 167, 90))
    out.alpha_composite(grid)
    draw = ImageDraw.Draw(out)
    ink = "#e8edf4" if sum(bg[:3]) < 500 else "#243040"
    stride = max(1, ceil(24 / scale))
    for x in sorted({*range(0, w + 1, stride), w}):
        xx = pad + x * scale
        draw.line((xx, pad - 5, xx, pad), fill=ink)
        draw.text((xx - 3, pad - 20), str(x), fill=ink)
    for y in sorted({*range(0, h + 1, stride), h}):
        yy = pad + y * scale
        draw.line((pad - 5, yy, pad, yy), fill=ink)
        draw.text((2, yy - 4), str(y), fill=ink)
    footprint = default_placement(prop)["collision"]
    if prop.get("view") == "quarter":
        draw.polygon([(pad + x * scale, pad + y * scale) for x, y in diamond(prop)], outline="#4b9bff")
    for box, color in ((None if prop.get("view") == "quarter" else footprint, "#4b9bff"), (collision, "#27c98e")):
        if box is None:
            continue
        x, y = pad + box["x"] * scale, pad + box["y"] * scale
        draw.rectangle((x, y, x + box["width"] * scale, y + box["height"] * scale), outline=color, width=1)
    if anchor is not None:
        x, y = (pad + v * scale for v in anchor)
        draw.ellipse((x - 3, y - 3, x + 3, y + 3), outline="#ff3b70", width=1)
        draw.line((x - 5, y, x + 5, y), fill="#ff3b70")
        draw.line((x, y - 5, x, y + 5), fill="#ff3b70")
    return out


def run(folder, spec, args, review, *, skips=None):
    img = load_rgba(folder / "picture.png")
    settings = spec["prop"]
    placement = default_placement(settings)
    for key in ("anchor", "collision"):
        if key in args:
            placement[key] = args[key]
    if settings.get("exitFrame"):
        placement["exitFrame"] = True
    anchor, box = placement["anchor"], placement["collision"]
    anchor_ok, box_ok = valid_anchor(settings, anchor), valid_collision(settings, box)
    light = args.get("light")
    if "light" not in args and "light" in settings:
        light = prop_light(settings["light"], args.get("lightAt", default_light_at(img)))
    light_ok = light is None or valid_anchor(settings, light["at"])
    if light is not None and light_ok:
        placement["light"] = light
    checks = picture_checks(img, spec, *canvas(settings), spec.get("fit", "floor"), gaps_block=True, skips=skips)
    checks.extend([
        check("anchor", "기준점", anchor_ok, "기준점은 캔버스 가장자리까지 놓을 수 있습니다.",
              str(anchor), level="block"),
        check("collision", "부딪히는 영역", box_ok, "영역을 위쪽 여유 아래에 놓고 캔버스 안에 맞춰 주세요.",
              "맞음" if box_ok else "영역 확인", level="block"),
    ])
    if settings.get("view") == "top-down" and settings.get("exitFrame"):
        height, width = img.shape[:2]
        size = settings["tileSize"]
        size_ok = width == size and height in (size, 2 * size)
        door_anchor = [width // 2, height]
        checks.extend([
            check("exitFrameSize", "문틀 크기", size_ok,
                  f"위에서 본 문틀 그림은 벽과 같은 {size}×{size}px 또는 {size}×{2 * size}px로 맞춰 주세요.",
                  f"{width}×{height}px", level="block"),
            check("exitFrameAnchor", "문틀 기준점", anchor_ok and list(anchor) == door_anchor,
                  f"위에서 본 문틀의 기준점을 그림 아래 가운데 {door_anchor}에 놓아 주세요.",
                  str(anchor), level="block"),
        ])
    if light is not None:
        checks.append(check("light", "빛 자리", light_ok, "빛 자리를 캔버스 안에 찍어 주세요.",
                            str(light["at"]), level="block"))
    for scale in (1, 2, 4):
        for suffix, name, bg in BACKGROUNDS:
            image = tile_sheet(img, settings, anchor if anchor_ok else None, box if box_ok else None, scale, bg)
            if "light" in placement:
                x, y = (PAD + value * scale for value in placement["light"]["at"])
                ImageDraw.Draw(image).ellipse((x - 4, y - 4, x + 4, y + 4), outline="#ffb435", width=2)
            review(f"placement-{scale}x-{suffix}.png", f"{scale}배 · {name} 바탕 · 기준점과 영역", image)
    return checks, {"prop": placement if anchor_ok and box_ok and light_ok else None,
                    "suggestedCollision": suggested_collision(img, settings)}
