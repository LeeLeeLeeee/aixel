"""Run one character stage with PNG and JSON files in the supplied working directory."""
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image

import clean
import pixel
import quality


class StageFailure(Exception):
    def __init__(self, cause, result, reason, judgment, next_step):
        super().__init__(reason)
        self.report = dict(cause=cause, result=result, reason=reason, judgment=judgment, next=next_step)


def empty_design(reason):
    return StageFailure(
        "design", "02 변환에서 본체를 얻지 못했습니다.", reason,
        "현재 시안에서 본체의 불투명한 칸을 읽을 수 없습니다.",
        "01 시안의 배경과 본체를 확인하고, 본체가 없으면 시안을 다시 요청해 주세요.",
    )


def check(check_id, label, ok, text, amount, *, level="notice", mask=None):
    cells = [{"x": x, "y": y} for x, y in quality.cells_of(mask)] if mask is not None else []
    return {
        "id": check_id, "label": label, "level": level, "ok": bool(ok),
        "text": text, "amount": amount, "cells": cells,
        "cellCount": int(mask.sum()) if mask is not None else 0,
        "frameId": "f1", "candidateId": None, "proposalId": None,
    }


def suggested_palette(image, limit):
    pixels = image[image[..., 3] >= pixel.ALPHA, :3]
    if not len(pixels):
        raise empty_design("픽셀로 변환할 불투명한 그림이 없습니다.")
    if len(np.unique(pixels, axis=0)) <= limit:
        colors = np.unique(pixels, axis=0)
    else:
        quantized = Image.fromarray(pixels.reshape(1, len(pixels), 3)).quantize(colors=limit)
        colors = np.unique(np.asarray(quantized.convert("RGB")).reshape(-1, 3), axis=0)
    return ["#{:02x}{:02x}{:02x}".format(*color) for color in colors]


def pixelize(image, spec, run_dir):
    width, height = spec["width"], spec["height"]
    want = spec["characterHeight"]
    opaque = image[..., 3] >= pixel.ALPHA
    if not opaque.any():
        raise empty_design("원본에 불투명한 본체가 없습니다.")
    if opaque.all():
        raise StageFailure(
            "design", "02 변환에서 본체를 분리하지 못했습니다.", "원본에 투명한 배경이 없습니다.",
            "본체와 배경을 분리할 수 없습니다.", "01에서 투명한 시안을 골라 주세요.",
        )
    figure, grid = pixel.detect_grid(image, want)
    # A weak grid often comes from smooth artwork or from a sprite already at its pixel size.
    if grid["gridContrast"] < 0.06:
        figure = image
    colors = spec["palette"] or suggested_palette(figure, spec["maxColors"])
    figure = pixel.to_palette(figure, colors)
    recovered = pixel.figure_height(figure)
    if not recovered:
        raise empty_design("격자 복원 뒤 불투명한 본체가 비었습니다.")
    line = pixel.darkest(colors)
    actual = None
    for target in range(min(want, height - 2), 0, -1):
        resized, method = pixel.resize_character(figure, target, line, exact=True)
        image = pixel.place(pixel.to_palette(resized, colors), (width, height), height - 2, width / 2, center_bounds=True)
        if image is None:
            continue
        actual = pixel.figure_height(image)
        if actual >= math.ceil(want * (1 - pixel.SHORT_MAX)):
            return image, colors, grid, recovered, method
        Image.fromarray(image).save(run_dir / "size-preview.png")
        break
    fit = f"들어가는 안의 키는 {actual}칸입니다." if actual is not None else "여백에 들어가는 안이 없습니다."
    raise StageFailure(
        "size", f"02 크기 기준에 맞추지 못했습니다. {fit}",
        f"복원한 본체의 키는 {recovered}칸이며, 기준은 키 {want}칸과 {width}×{height} 캔버스입니다.",
        "본체의 비율을 유지하면 투명 여백과 키 기준을 함께 맞출 수 없습니다.",
        "프로필 크기와 키를 확인하고 02를 다시 실행해 주세요.",
    )


def inspect(image, spec, colors, recovered=None, grid=None):
    width, height = spec["width"], spec["height"]
    alpha = image[..., 3]
    opaque = alpha > 0
    edge = np.zeros_like(opaque)
    edge[[0, -1], :] = opaque[[0, -1], :]
    edge[:, [0, -1]] = opaque[:, [0, -1]]
    semi = opaque & (alpha != 255)
    off = opaque & ~np.isin(quality.colour_keys(image), [int(color[1:], 16) for color in colors])
    drawn = pixel.figure_height(image)
    want = spec["characterHeight"]
    count = int(opaque.sum())
    checks = [
        check("body", "기준 그림", count > 0, "그림에 불투명한 칸이 있습니다." if count else "그림이 비었습니다.", f"{count}칸", level="block"),
        check("canvas", "캔버스", image.shape[:2] == (height, width), f"캔버스 기준은 {width}×{height}입니다.", f"{image.shape[1]}×{image.shape[0]}", level="block"),
        check("padding", "투명 여백", not edge.any(), "가장자리 한 칸을 투명하게 비워 주세요." if edge.any() else "그림 둘레에 투명한 여백이 있습니다.", f"{edge.sum()}칸", level="block", mask=edge),
        check("alpha", "투명도", not semi.any(), "반투명한 칸을 확인해 주세요." if semi.any() else "투명도는 0 또는 255입니다.", f"{semi.sum()}칸", level="block", mask=semi),
        check("palette", "팔레트", not off.any(), "팔레트 밖 색을 바꿔 주세요." if off.any() else "팔레트에 있는 색만 사용했습니다.", f"{off.sum()}칸" if off.any() else f"{len(colors)}색", level="block", mask=off),
        check("height", "캐릭터 키", want * (1 - pixel.SHORT_MAX) <= drawn <= want + pixel.HEIGHT_TOL, f"기준 키는 {want}칸입니다.", f"{drawn}칸"),
    ]
    clusters = quality.clusters(image)
    checks.append(check("clusters", "색 덩어리", not clusters["warning"],
                        f"같은 색과 이어지지 않은 칸이 {clusters['isolated']:.1%}입니다.", f"평균 {clusters['mean']}칸"))
    if recovered is not None:
        density = quality.density(want, recovered)
        checks.append(check("density", "원본 격자", not density["warning"],
                            f"변환 전 그림의 키는 {recovered}칸입니다.", f"{density['ratio']:.0%}"))
    if spec["stageId"] == "03-clean" and colors and count:
        line = pixel.darkest(colors)
        clumps = quality.clump_cells(image, line)
        strays = quality.stray_cells(image, line)
        checks.extend((
            check("outlineClumps", "외곽선 뭉침", clumps.sum() <= quality.CLUMPS_MAX,
                  "외곽선 색으로 채운 2×2 칸을 표시합니다.", f"{clumps.sum()}곳", mask=clumps),
            check("strayPixels", "둘레와 색이 다른 칸", strays.sum() <= quality.STRAYS_MAX,
                  "주변 여덟 칸과 색이 다른 칸을 표시합니다.", f"{strays.sum()}칸", mask=strays),
        ))
    return checks


def pixel_color(cell):
    return "#{:02x}{:02x}{:02x}".format(*cell[:3]) if cell[3] else None


def inspect_proposals(image, colors, checks):
    if len(colors) < 2:
        return []
    line = pixel.darkest(colors)
    strays = quality.stray_cells(image, line)
    suggested, _ = clean.clean(image, colors, "darkest", protected_cells=~strays)
    cells = []
    for y, x in np.argwhere(strays & (image != suggested).any(-1))[:quality.CELLS_MAX]:
        cells.append({"x": int(x), "y": int(y), "before": pixel_color(image[y, x]), "after": pixel_color(suggested[y, x])})
    if not cells:
        return []
    proposal_id = "clean-strays"
    next(row for row in checks if row["id"] == "strayPixels")["proposalId"] = proposal_id
    return [{"id": proposal_id, "label": "둘레와 색이 다른 칸", "reason": "주변의 비슷한 색에 맞춥니다.",
             "layerId": "body", "frameId": "f1", "cells": cells}]


def main(run_dir):
    spec = json.loads((run_dir / "input.json").read_text(encoding="utf-8"))
    print("입력 그림을 읽습니다", flush=True)
    source = pixel.load_rgba(run_dir / "input.png")
    colors, recovered, grid, counts = spec["palette"], None, None, None
    if spec["stageId"] == "02-pixel" and spec["fromDesign"]:
        image, colors, grid, recovered, method = pixelize(source, spec, run_dir)
        print(f"격자를 기준 크기로 변환했습니다 ({method})", flush=True)
    else:
        if not colors:
            raise ValueError("작업본에 팔레트가 없습니다.")
        protected = None
        if spec["cells"] is not None:
            protected = np.ones(source.shape[:2], dtype=bool)
            for cell in spec["cells"]:
                protected[cell["y"], cell["x"]] = False
        if spec["stageId"] == "03-clean":
            image, counts = clean.clean(source, colors, "darkest", protected_cells=protected)
            print("외곽선과 떨어진 색을 정리했습니다", flush=True)
        else:
            image = pixel.to_palette(source, colors)
        if protected is not None:
            image[protected] = source[protected]
    checks = inspect(image, spec, colors, recovered, grid)
    proposals = inspect_proposals(image, colors, checks) if spec["stageId"] == "03-clean" and image[..., 3].any() else []
    Image.fromarray(image).save(run_dir / "result.png")
    (run_dir / "checks.json").write_text(json.dumps({
        "palette": colors, "checks": checks, "proposals": proposals, "grid": grid, "cleaned": counts,
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    run_dir = Path(sys.argv[1])
    try:
        try:
            main(run_dir)
        except (OSError, ValueError, KeyError, TypeError, IndexError) as error:
            raise StageFailure(
                "tool", "픽셀 스크립트가 결과를 만들지 못했습니다.", str(error),
                "이 실행에서 검사할 그림을 얻지 못했습니다.",
                "Python 설정과 실행 기록을 확인하고 같은 단계에서 다시 실행해 주세요.",
            ) from error
    except StageFailure as error:
        (run_dir / "failure.json").write_text(
            json.dumps(error.report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8",
        )
        sys.exit(str(error))
