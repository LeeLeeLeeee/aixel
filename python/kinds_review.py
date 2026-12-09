"""Checks and PNG review output shared by the finishing tools."""
import numpy as np
from PIL import Image

import pixel
import quality
import stage

BACKGROUNDS = (("light", "밝은", (233, 228, 217, 255)), ("dark", "어두운", (52, 56, 64, 255)))


def picture_checks(image, spec, width, height, fit="object", *, gaps_block=False, skips=None, prefix=""):
    colors = spec["criteria"]["palette"]["colors"]
    settings = {"width": width, "height": height, "characterHeight": height, "fit": fit, "stageId": ""}
    checks = stage.inspect(image, settings, colors, skips=skips, prefix=prefix)
    if colors and spec["criteria"]["outline"] == "darkest":
        line = pixel.darkest(colors)
        gaps = np.zeros(image.shape[:2], bool)
        for y, x in pixel.outline_gaps(image, line):
            gaps[y, x] = True
        clumps = quality.clump_cells(image, line)
        checks.extend([
            stage.check("outlineGaps", "외곽선 빈 곳", not gaps.any(), "가장 어두운 색이 빠진 외곽선입니다.",
                        f"{gaps.sum()}칸", mask=gaps, level="block" if gaps_block else "notice"),
            stage.check("outlineClumps", "외곽선 뭉침", not clumps.any(), "2×2로 뭉친 외곽선입니다.",
                        f"{clumps.sum()}곳", mask=clumps),
        ])
    if gaps_block:
        for row in checks:
            if row["level"] == "block" and not row["ok"]:
                row["text"] += " 04 손질에서 고쳐 주세요."
    return checks


def backdrop(image, scale, bg):
    picture = Image.fromarray(image)
    size = (picture.width * scale, picture.height * scale)
    output = Image.new("RGBA", size, bg)
    output.alpha_composite(picture.resize(size, Image.Resampling.NEAREST))
    return output


def adjacent(pictures, scale=1, background=BACKGROUNDS[1][2]):
    parts = [backdrop(picture, scale, background) for picture in pictures]
    gap = 4 * scale
    result = Image.new("RGBA", (sum(p.width for p in parts) + gap * (len(parts) - 1), max(p.height for p in parts)), background)
    left = 0
    for part in parts:
        result.alpha_composite(part, (left, result.height - part.height))
        left += part.width + gap
    return result


def point_amount(image, point):
    """The check amount for a point: the point, or why it cannot be used (없음, 그림 밖, 투명한 칸 위)."""
    if point is None:
        return "없음"
    if not isinstance(point, (list, tuple)) or len(point) != 2 or any(type(n) is not int for n in point):
        return "읽을 수 없음"
    x, y = point
    h, w = image.shape[:2]
    if not (0 <= x < w and 0 <= y < h):
        return f"({x}, {y}) · 그림 밖"
    if image[y, x, 3] != 255:
        return f"({x}, {y}) · 투명한 칸 위"
    return f"({x}, {y})"


def opaque_point(image, point):
    if not isinstance(point, (list, tuple)) or len(point) != 2 or any(type(n) is not int for n in point):
        return False
    x, y = point
    h, w = image.shape[:2]
    return 0 <= x < w and 0 <= y < h and image[y, x, 3] == 255
