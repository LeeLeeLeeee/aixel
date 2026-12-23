"""Run one character stage with PNG and JSON files in the supplied working directory."""
import json
import math
from fnmatch import fnmatchcase
import sys
from collections import Counter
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
        "design", "픽셀 변환에서 본체를 얻지 못했습니다.", reason,
        "현재 시안에서 본체의 불투명한 칸을 읽을 수 없습니다.",
        "디자인 시안의 배경과 본체를 확인하고, 본체가 없으면 시안을 다시 요청해 주세요.",
    )


def check(check_id, label, ok, text, amount, *, level="notice", mask=None):
    cells = [{"x": x, "y": y} for x, y in quality.cells_of(mask)] if mask is not None else []
    return {
        "id": check_id, "label": label, "level": level, "ok": bool(ok),
        "text": text, "amount": amount, "cells": cells,
        "cellCount": int(mask.sum()) if mask is not None else 0,
        "frameId": "f1", "candidateId": None, "proposalId": None,
    }


class Skips:
    """M19: checks the asset turned off (`input.json` `skip`, patterns with `*`). A skipped check is not worked out;
    its id, name and level are kept so the app can say it has no result once it is turned back on."""

    def __init__(self, spec=None):
        self.patterns = list((spec or {}).get("skip") or [])
        self.skipped = []

    def wants(self, check_id, label, level="notice"):
        if not any(fnmatchcase(check_id, pattern) for pattern in self.patterns):
            return True
        if not any(row["id"] == check_id for row in self.skipped):
            self.skipped.append({"id": check_id, "label": label, "level": level})
        return False

    def keep(self, rows):
        return [row for row in rows if self.wants(row["id"], row["label"], row["level"])]

    def report(self, checks):
        return {"checks": checks, "skipped": self.skipped} if self.skipped else checks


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


def body_width(fig):
    """Opaque columns of the figure as place() puts it (specks dropped)."""
    cols = np.nonzero(pixel.drop_specks(fig)[..., 3].any(0))[0]
    return int(cols[-1] - cols[0] + 1) if len(cols) else 0


def check_design_alpha(image):
    opaque = image[..., 3] >= pixel.ALPHA
    if not opaque.any():
        raise empty_design("원본에 불투명한 본체가 없습니다.")
    if opaque.all():
        raise StageFailure(
            "design", "픽셀 변환에서 본체를 분리하지 못했습니다.", "원본에 투명한 배경이 없습니다.",
            "본체와 배경을 분리할 수 없습니다.", "디자인 단계에서 투명한 시안을 골라 주세요.",
        )


# A weak grid whose restored body is under half the asked height would be blown up into big blocks (2026-12-08: smooth
# 3D renders gave a 15×15 "grid", contrast about 0.11, with a 5–8 cell body for a 48-cell height). The probe calls it
# coarse; a 3D render never uses a grid, other designs get a notice with the size that fits the height.
GRID_COARSE = 0.5
GRID_SURE = 0.2


def body_length(spec):
    """W75 size: the cells long a body measured by its length is fitted to (`bodyLength`), else None."""
    length = spec.get("bodyLength")
    return int(length) if length else None


def body_extent(image, alpha=1):
    """The opaque body's (width, height), or None for an empty picture."""
    opaque = image[..., 3] >= alpha
    rows, cols = np.flatnonzero(opaque.any(1)), np.flatnonzero(opaque.any(0))
    if not rows.size:
        return None
    return int(cols[-1] - cols[0] + 1), int(rows[-1] - rows[0] + 1)


def body_long_side(image):
    """W75 size 리뷰 2: a body's length is its long side — across in a side view, down for a fish facing the
    camera from above."""
    extent = body_extent(image)
    return max(extent) if extent else 0


def wanted_height(image, spec):
    """The height the body is fitted to: `characterHeight`, or for a body measured by its length the height that
    makes the opaque body's long side `bodyLength` cells at the picture's own proportions."""
    length = body_length(spec)
    extent = body_extent(image, pixel.ALPHA) if length is not None else None
    if extent is None:
        return spec["characterHeight"]
    w, h = extent
    return max(1, round(length * h / max(w, h)))


def height_fit_size(image, want):
    """The logical size that shrinks the opaque body to `want` cells high (never enlarges)."""
    rows = np.flatnonzero((image[..., 3] >= pixel.ALPHA).any(1))
    h, w = image.shape[:2]
    if not rows.size:
        return w, h
    scale = min(1.0, want / (rows[-1] - rows[0] + 1))
    return max(1, round(w * scale)), max(1, round(h * scale))


def size_hint(image, want):
    w, h = height_fit_size(image, want)
    return f"기준 키 {want}칸에 맞는 논리 크기는 {w}×{h}칸입니다."


def grid_is_coarse(grid, restored, want):
    return grid["gridContrast"] < GRID_SURE and restored < want * GRID_COARSE


def design_palette(image, spec):
    """Use the same color sampling as 02 before placing the body on the canvas."""
    check_design_alpha(image)
    figure, grid = pixel.detect_grid(image, wanted_height(image, spec))
    return suggested_palette(figure if grid["gridContrast"] >= 0.06 else image, spec["maxColors"])


def probe_grid(file, want, from_scene=None):
    image = np.asarray(Image.open(file).convert("RGBA"))
    check_design_alpha(image)
    # W75 size: `length=<cells>` asks for a body measured by its length; the height follows from the picture.
    text = str(want)
    want = wanted_height(image, {"characterHeight": 0, "bodyLength": int(text[7:])}) if text.startswith("length=") else int(text)
    h, w = image.shape[:2]
    fw, fh = height_fit_size(image, want)
    suggested = {"width": fw, "height": fh}
    if from_scene == "auto":
        # A 3D render has no pixel grid: 02 shrinks it to the asked height instead of searching.
        return {"found": False, "source": {"width": w, "height": h}, "logical": suggested, "suggested": suggested, "coarse": False}
    _, grid = pixel.detect_grid(image, want)
    lw, lh = grid["logicalSize"]
    found = grid["gridContrast"] >= 0.06
    rows = np.flatnonzero((image[..., 3] >= pixel.ALPHA).any(1))
    restored = round((rows[-1] - rows[0] + 1) / grid["blockSize"][1]) if rows.size and found else 0
    return {"found": found, "source": {"width": w, "height": h}, "logical": {"width": lw, "height": lh},
            "suggested": suggested, "coarse": found and grid_is_coarse(grid, restored, want)}


def fit_canvas(image, width, height, colors, part="picture"):
    """Resize the whole picture, including its transparent margins, with a fixed origin."""
    image = np.asarray(Image.fromarray(image).resize((width, height), Image.Resampling.BOX))
    if part == "mask":
        white = (image[..., 3] >= pixel.ALPHA) & (image[..., :3].mean(axis=2) >= 128)
        return np.repeat((white[..., None] * 255).astype(np.uint8), 4, axis=2)
    if part == "pattern" and (image[..., 3] < pixel.ALPHA).any():
        raise ValueError("무늬는 투명한 칸 없이 타일을 채워야 합니다.")
    return pixel.to_palette(image, colors)


def fit_layer_candidates(run_dir):
    spec = json.loads((run_dir / "layer.json").read_text(encoding="utf-8"))
    width, height, count, columns = (spec[key] for key in ("width", "height", "count", "columns"))
    part = spec["part"]
    canvas = spec["canvas"]
    canvas_shape = (canvas["height"], canvas["width"])
    left, top = spec["placement"]["x"], spec["placement"]["y"]
    box = (left, top, left + width, top + height)
    rows = (count + columns - 1) // columns
    out = run_dir / "out"
    for candidate in sorted(path for path in out.glob("candidate-*.png") if path.stem.removeprefix("candidate-").isdigit()):
        try:
            with Image.open(candidate) as source:
                sheet = np.asarray(source.convert("RGBA"))
            h, w = sheet.shape[:2]
            if w < columns or h < rows:
                raise ValueError("받은 그림이 요청한 컷 격자보다 작습니다.")
            cuts = []
            for i in range(count):
                x, y = i % columns, i // columns
                tile = sheet[round(y * h / rows):round((y + 1) * h / rows),
                             round(x * w / columns):round((x + 1) * w / columns)]
                if part != "pattern" and tile.shape[:2] == canvas_shape and canvas_shape != (height, width):
                    tile = np.asarray(Image.fromarray(tile).crop(box))
                cuts.append(fit_canvas(tile, width, height, spec["palette"], part))
            if not any(image[..., 3].any() for image in cuts):
                raise ValueError("받은 그림에 표시할 칸이 없습니다.")
            for i, image in enumerate(cuts, 1):
                Image.fromarray(image).save(out / f"{candidate.stem}-cut{i}.png")
        except (OSError, ValueError) as error:
            for cut in out.glob(f"{candidate.stem}-cut*.png"):
                cut.unlink()
            (out / f"{candidate.stem}-error.txt").write_text(f"{candidate.stem}: {error}", encoding="utf-8")


def source_body(working, cols=None, rows=None, keep_specks=False):
    """W79 리뷰 9: [x, y, w, h] in source pixels of the body the converter keeps in its working picture.
    cols and rows give the working column and row of each source column and row (a grid or a resize); None when the
    working picture is the source itself."""
    body = np.where((working[..., 3] >= pixel.ALPHA)[..., None], working, 0)
    if not keep_specks:
        body = pixel.drop_specks(body)
    ys, xs = np.nonzero(body[..., 3])
    if not len(xs):
        return None
    x0, x1, y0, y1 = int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())
    if cols is not None:
        sx, sy = np.flatnonzero((cols >= x0) & (cols <= x1)), np.flatnonzero((rows >= y0) & (rows <= y1))
        x0, x1, y0, y1 = int(sx.min()), int(sx.max()), int(sy.min()), int(sy.max())
    return [x0, y0, x1 - x0 + 1, y1 - y0 + 1]


def resize_index(n, m):
    """The column of an m-wide resize each of n source columns falls in."""
    return np.minimum(m - 1, (np.arange(n) * m) // n)


def box_bounds(length, cells):
    # Match Pillow BOX's bounds and its filter at rounded edges.
    scale = length / cells
    filter_scale = max(1.0, scale)
    support = filter_scale / 2
    centers = (np.arange(cells) + 0.5) * scale
    starts = np.maximum(0, (centers - support + 0.5).astype(int))
    ends = np.minimum(length, (centers + support + 0.5).astype(int))
    inverse = 1.0 / filter_scale
    starts += (starts - centers + 0.5) * inverse <= -0.5
    ends -= (ends - 1 - centers + 0.5) * inverse > 0.5
    return starts, ends


def map_palette(source, palette):
    # Bound the temporary distance matrix in to_palette for large source images.
    flat = source.reshape(-1, 1, 4)
    mapped = np.empty_like(flat)
    for start in range(0, len(flat), 16384):
        chunk = slice(start, start + 16384)
        mapped[chunk] = pixel.to_palette(flat[chunk], palette)
    return mapped.reshape(source.shape)


def apply_dominant_colors(source, draft, palette=None):
    """Vote with opaque source pixels inside each draft cell, preserving the draft mask."""
    height, width = source.shape[:2]
    rows, cols = draft.shape[:2]
    left, right = box_bounds(width, cols)
    top, bottom = box_bounds(height, rows)

    mapped = map_palette(source, palette) if palette else source
    for row, col in zip(*np.nonzero(draft[..., 3])):
        block = mapped[top[row]:bottom[row], left[col]:right[col]]
        colors, counts = np.unique(block[block[..., 3] > 0, :3], axis=0, return_counts=True)
        if counts.size:
            draft[row, col, :3] = colors[counts.argmax()]


def direct_pixelize(image, spec):
    """Resize the source body once, leaving a one-cell ring on the requested canvas."""
    bounds = source_body(image)
    if bounds is None:
        raise empty_design("흩어진 작은 점을 지운 뒤 본체가 없습니다.")
    spec["sourceBody"] = bounds
    x, y, w, h = bounds
    width, height, want = spec["width"], spec["height"], spec["characterHeight"]
    scaled_width = max(1, round(w * want / h))
    if scaled_width > width - 2:
        raise StageFailure("size", "본체가 픽셀화 캔버스에 들어가지 않습니다.",
                           f"키 {want}칸의 본체 너비는 {scaled_width}칸입니다.",
                           "그림 둘레에 투명한 한 칸이 필요합니다.", "캔버스를 넓히거나 키를 낮춰 주세요.")
    source = Image.fromarray(image[y:y + h, x:x + w])
    reduced = np.array(source.resize((scaled_width, want), Image.Resampling.BOX))
    # BOX can leave a thin extremity with less than half coverage. Keep its best-covered cell.
    for row in (reduced[0], reduced[-1]):
        alpha = row[:, 3]
        strongest = int(alpha.argmax())
        if not alpha[strongest]:
            raise empty_design("목표 키로 줄인 뒤 본체의 끝이 사라졌습니다.")
        if alpha[strongest] < pixel.ALPHA:
            alpha[strongest] = pixel.ALPHA
    colors = spec["palette"] or suggested_palette(reduced, spec["maxColors"])
    mapped = pixel.to_palette(reduced, colors)
    if spec.get("draftMethod") == "dominant":
        apply_dominant_colors(np.asarray(source), mapped, colors)
    visible = mapped[..., 3] > 0
    _, columns = np.nonzero(visible)
    left, right = int(columns.min()), int(columns.max()) + 1
    x0 = (width - (right - left)) // 2
    y0 = height - want - 1
    area = np.s_[y0:y0 + want, x0:x0 + right - left]
    placed = np.zeros((height, width, 4), np.uint8)
    placed[area] = mapped[:, left:right]
    design = np.zeros_like(placed)
    design[area] = np.where(visible[..., None], reduced, 0)[:, left:right]
    return placed, colors, None, None, "본체 바로 줄이기", width, design


def pixelize(image, spec, run_dir):
    width, height = spec["width"], spec["height"]
    fit = spec.get("fit", "stand")
    if fit == "canvas":
        spec["sourceBody"] = [0, 0, int(image.shape[1]), int(image.shape[0])]
        colors = spec["palette"] or suggested_palette(image, spec["maxColors"])
        design = np.asarray(Image.fromarray(image).resize((width, height), Image.Resampling.BOX))
        return pixel.to_palette(design, colors), colors, None, None, fit, width, design
    check_design_alpha(image)
    if spec.get("directHeight"):
        return direct_pixelize(image, spec)
    want = wanted_height(image, spec) if fit == "stand" else spec["characterHeight"]
    if fit == "stand" and spec.get("widen") and body_length(spec) is not None and want > height - 2:
        # W75 size 리뷰 3: a long body (a whale four people long) may be taller than the default canvas, so the
        # canvas grows in height too (multiple of 8, ring of 1); main() records the size it grew from.
        height = -(-(want + 2) // 8) * 8
        spec["height"] = height
    if fit in ("object", "floor"):
        from kinds_picture import area_sample, place_design, trim

        keep_specks = spec.get("keepSpecks", False)
        figure = trim(image, keep_specks)
        spec["sourceBody"] = source_body(image, keep_specks=keep_specks)
        if figure is None:
            raise empty_design("흩어진 작은 점을 지우고 나니 본체가 없습니다.")
        grid = {"gridContrast": 0}
        limit_w, limit_h = width - 2, height - (1 if fit == "floor" else 2)
        try:
            if figure.shape[1] > limit_w or figure.shape[0] > limit_h:
                if keep_specks:
                    figure = area_sample(figure, limit_w, limit_h, keep_specks=True)
                else:
                    # Keep the silhouette's edge against transparency in the grid search.
                    restored, grid = pixel.detect_grid(np.pad(figure, ((1, 1), (1, 1), (0, 0))))
                    restored = trim(restored) if grid["gridContrast"] >= 0.06 else None
                    figure = restored if restored is not None else area_sample(figure, limit_w, limit_h)
            colors = spec["palette"] or suggested_palette(figure, spec["maxColors"])
            mapped = pixel.to_palette(figure, colors)
            line = pixel.darkest(colors)
            placed, design = place_design(mapped, figure, width, height, fit, line, keep_specks)
            return placed, colors, grid, None, fit, width, design
        except ValueError as error:
            raise StageFailure("size", "픽셀 단계에서 그림을 넣지 못했습니다.", str(error),
                               "캔버스에 맞는 그림이 없습니다.", "디자인 단계에서 다른 시안을 골라 주세요.") from error
    logical = spec.get("logicalSize")
    method_name = "논리 크기 직접 입력"
    if logical is None and spec.get("fromScene"):
        # A 3D render: no grid search, the body is shrunk to the asked height.
        w, h = height_fit_size(image, want)
        same = (w, h) == (image.shape[1], image.shape[0])
        logical = {"width": w, "height": h}
        method_name = "3D 렌더 · 본체가 기준 키보다 작아 원본 크기 그대로" if same else f"3D 렌더 · 기준 키 {want}칸에 맞춰 {w}×{h}칸으로 줄임"
    if logical is not None:
        w, h = logical["width"], logical["height"]
        if w > image.shape[1] or h > image.shape[0]:
            raise StageFailure("size", "논리 크기로 줄일 수 없습니다.", "입력한 크기가 원본 PNG보다 큽니다.",
                               "논리 크기는 원본을 줄일 때 씁니다.", f"가로·세로를 원본 이하로 적어 주세요. {size_hint(image, want)}")
        figure = np.asarray(Image.fromarray(image).resize((w, h), Image.Resampling.BOX))
        spec["sourceBody"] = source_body(figure, resize_index(image.shape[1], w), resize_index(image.shape[0], h))
        colors = spec["palette"] or suggested_palette(figure, spec["maxColors"])
        design = np.where((figure[..., 3] >= pixel.ALPHA)[..., None], figure, 0)
        figure = pixel.to_palette(figure, colors)
        recovered = pixel.figure_height(figure)
        if not recovered:
            raise empty_design("논리 크기로 줄인 뒤 불투명한 본체가 비었습니다.")
        if spec.get("widen"):
            width = max(width, -(-(body_width(figure) + 2) // 8) * 8)
        placed = pixel.place(figure, (width, height), height - 2, width / 2, center_bounds=True)
        if placed is None:
            raise StageFailure("size", "논리 크기로 줄인 본체가 캔버스에 들어가지 않습니다.",
                               f"캔버스는 {width}×{height}칸이고 줄인 본체의 키는 {recovered}칸입니다.", "그림 둘레에 한 칸을 비워야 합니다.",
                               f"더 작은 논리 크기를 고르거나 캔버스 설정을 확인해 주세요. {size_hint(image, want)}")
        design = pixel.place(design, (width, height), height - 2, width / 2, center_bounds=True)
        return placed, colors, None, recovered, method_name, width, design
    figure, grid = pixel.detect_grid(image, want)
    if spec.get("requireGrid") and (
        grid["gridContrast"] < 0.06 or grid_is_coarse(grid, pixel.figure_height(figure), want)
    ):
        raise StageFailure(
            "grid", "다시 그린 원본을 픽셀로 맞추지 못했습니다.", "다시 그린 원본에서 맞출 픽셀 격자를 찾지 못했습니다.",
            "원본의 픽셀 칸을 읽을 수 없습니다.", "픽셀 칸이 또렷한 그림을 다시 요청해 주세요.",
        )
    # A weak grid often comes from smooth artwork or from a sprite already at its pixel size.
    if grid["gridContrast"] < 0.06:
        figure = image
        spec["sourceBody"] = source_body(image)
    elif "blockSize" in grid and "offset" in grid:
        (sx, sy), (ox, oy) = grid["blockSize"], grid["offset"]
        spec["sourceBody"] = source_body(figure, pixel.block_index(image.shape[1], sx, ox), pixel.block_index(image.shape[0], sy, oy))
    else:
        spec["sourceBody"] = source_body(figure, resize_index(image.shape[1], figure.shape[1]), resize_index(image.shape[0], figure.shape[0]))

    colors = spec["palette"] or suggested_palette(figure, spec["maxColors"])
    design = np.where((figure[..., 3] >= pixel.ALPHA)[..., None], figure, 0)
    figure = pixel.to_palette(figure, colors)
    recovered = pixel.figure_height(figure)
    if not recovered:
        raise empty_design("격자 복원 뒤 불투명한 본체가 비었습니다.")
    line = pixel.darkest(colors)
    actual = None
    for target in range(min(want, height - 2), 0, -1):
        resized, method = pixel.resize_character(figure, target, line, exact=True)
        resized = pixel.to_palette(resized, colors)
        if spec.get("widen") and target == min(want, height - 2):
            # The height stays; a body wider than the default canvas gets a wider one (multiple of 8, ring of 1).
            width = max(width, -(-(body_width(resized) + 2) // 8) * 8)
        image = pixel.place(resized, (width, height), height - 2, width / 2, center_bounds=True)
        if image is None:
            continue
        actual = pixel.figure_height(image)
        if actual >= math.ceil(want * (1 - pixel.SHORT_MAX)):
            if method == "line-removal":
                # Use the same row and column cuts, chosen from the palette-matched figure.
                geometry = pixel.drop_specks(figure)
                ys, xs = np.nonzero(geometry[..., 3])
                body = np.s_[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
                crop = geometry[body]
                source_crop = np.where((crop[..., 3] > 0)[..., None], design[body], 0)
                rows = pixel.choose_lines(pixel.line_costs(crop, line), crop.shape[0] - target)
                kept = np.delete(crop, rows, 0).transpose(1, 0, 2)
                cols = pixel.choose_lines(pixel.line_costs(kept, line), crop.shape[1] - resized.shape[1])
                design = np.delete(np.delete(source_crop, rows, 0), cols, 1)
            elif method == "area":
                design = pixel.area_palette_source(figure, design, resized)
            else:
                design, _ = pixel.resize_character(design, target, line, exact=True)
            reference = pixel.place(design, (width, height), height - 2, width / 2, center_bounds=True)
            return image, colors, grid, recovered, method, width, reference
        Image.fromarray(image).save(run_dir / "size-preview.png")
        break
    fit = f"들어가는 안의 키는 {actual}칸입니다." if actual is not None else "여백에 들어가는 안이 없습니다."
    raise StageFailure(
        "size", f"픽셀 단계의 크기 기준에 맞추지 못했습니다. {fit}",
        f"복원한 본체의 키는 {recovered}칸이며, 기준은 키 {want}칸과 {width}×{height} 캔버스입니다.",
        "본체의 비율을 유지하면 투명 여백과 키 기준을 함께 맞출 수 없습니다.",
        "프로필 크기와 키를 확인하고 픽셀 단계를 다시 실행해 주세요.",
    )


def palette_matches(image, design, colors):
    """The largest colour replacements among final cells with a corresponding design sample."""
    original = quality.colour_keys(design)
    final = quality.colour_keys(image)
    mapped = quality.colour_keys(pixel.to_palette(design, colors))
    changed = (original >= 0) & (final >= 0) & (original != final) & (mapped == final)
    pairs, counts = np.unique(np.column_stack((original[changed], final[changed])), axis=0, return_counts=True)
    for i in np.argsort(-counts, kind="stable")[:3]:
        before, after = pairs[i]
        yield f"#{before:06x}", f"#{after:06x}", changed & (original == before) & (final == after)


def palette_match_checks(image, design, colors, skips, *, prefix=""):
    if design is None:
        return
    label = "팔레트 맞춤"
    if prefix + "paletteMatch-*" in skips.patterns:
        # The enabled check derives the pair IDs from the image.
        skips.wants(prefix + "paletteMatch-all", label)
        return
    for before, after, mask in palette_matches(image, design, colors):
        check_id = f"paletteMatch-{before[1:]}-{after[1:]}"
        if not skips.wants(prefix + check_id, label):
            continue
        count = int(mask.sum())
        yield check(check_id, label, False,
                    f"디자인 {before} → 팔레트 {after} · {count}칸. 맞는 색이 없으면 팔레트 편집기에서 색을 더하고 픽셀을 다시 만듭니다.",
                    f"{count}칸", mask=mask)


def inspect(image, spec, colors, recovered=None, grid=None, skips=None, *, prefix="", design=None, design_height=None):
    skips = skips or Skips()

    def wants(check_id, label, level="notice"):
        return skips.wants(prefix + check_id, label, level)
    width, height = spec["width"], spec["height"]
    widened = spec.get("widenedFrom")
    alpha = image[..., 3]
    opaque = alpha > 0
    fit = spec.get("fit", "stand")
    want = spec["characterHeight"]
    count = int(opaque.sum())
    checks = [
        check("body", "기준 그림", count > 0, "그림에 불투명한 칸이 있습니다." if count else "그림이 비었습니다.", f"{count}칸", level="block"),
        check("canvas", "캔버스", image.shape[:2] == (height, width), f"캔버스 기준은 {width}×{height}입니다.", f"{image.shape[1]}×{image.shape[0]}", level="block"),
    ]
    if fit != "canvas" and wants("padding", "투명 여백", "block"):
        edge = np.zeros_like(opaque)
        edge[[0, -1], :] = opaque[[0, -1], :]
        edge[:, [0, -1]] = opaque[:, [0, -1]]
        if fit == "floor":
            edge[-1, 1:-1] = False
        checks.append(check("padding", "투명 여백", not edge.any(), "가장자리 한 칸을 투명하게 비워 주세요." if edge.any() else "그림 둘레에 투명한 여백이 있습니다.", f"{edge.sum()}칸", level="block", mask=edge))
    if wants("alpha", "투명도", "block"):
        semi = opaque & (alpha != 255)
        checks.append(check("alpha", "투명도", not semi.any(), "반투명한 칸을 확인해 주세요." if semi.any() else "투명도는 0 또는 255입니다.", f"{semi.sum()}칸", level="block", mask=semi))
    off = opaque & ~np.isin(quality.colour_keys(image), [int(color[1:], 16) for color in colors])
    checks.append(check("palette", "팔레트", not off.any(), "팔레트 밖 색을 바꿔 주세요." if off.any() else "팔레트에 있는 색만 사용했습니다.", f"{off.sum()}칸" if off.any() else f"{len(colors)}색", level="block", mask=off))
    checks.extend(palette_match_checks(image, design, colors, skips, prefix=prefix))
    length = body_length(spec)
    if fit == "stand" and length is not None and wants("height", "몸길이"):
        # W75 size: a body measured by its length (물개, 고래) is judged by its length, with the height's tolerances.
        drawn = body_long_side(image)
        checks.append(check("height", "몸길이", length * (1 - pixel.SHORT_MAX) <= drawn <= length + pixel.HEIGHT_TOL, f"기준 몸길이는 {length}칸입니다.", f"{drawn}칸"))
    elif fit == "stand" and wants("height", "캐릭터 키"):
        drawn = pixel.figure_height(image)
        checks.append(check("height", "캐릭터 키", want * (1 - pixel.SHORT_MAX) <= drawn <= max(want, spec.get("drawnHeight", 0)) + pixel.HEIGHT_TOL, f"기준 키는 {want}칸입니다.", f"{drawn}칸"))
    if fit == "floor" and wants("floor", "바닥 닿음", "block"):
        checks.append(check("floor", "바닥 닿음", opaque[-1].any(),
                            "그림의 가장 낮은 칸이 캔버스 바닥에 닿아야 합니다.",
                            "닿음" if opaque[-1].any() else "떨어짐", level="block"))
    if widened and wants("canvasWidened", "캔버스 넓힘"):
        checks.append(check("canvasWidened", "캔버스 넓힘", True,
                            f"긴 몸이라 캔버스를 {width}×{height}로 늘렸습니다. 몸길이 {length}칸은 그대로입니다." if length is not None else f"가로로 긴 몸이라 캔버스를 {width}×{height}로 넓혔습니다. 키 {want}칸은 그대로입니다.",
                            f"{widened['width']}×{widened['height']} → {width}×{height}"))
    dither = quality.pattern_mask(image.shape[:2], spec.get("dither"))
    if wants("clusters", "색 덩어리"):
        clusters = quality.clusters(image, dither)
        checks.append(check("clusters", "색 덩어리", not clusters["warning"],
                            f"같은 색과 이어지지 않은 칸이 {clusters['isolated']:.1%}입니다.", f"평균 {clusters['mean']}칸", mask=clusters["mask"]))
    if recovered is not None and wants("density", "원본 격자"):
        density = quality.density(want, recovered)
        no_grid = grid is not None and grid["gridContrast"] < 0.06
        drawn = pixel.figure_height(image)
        if design_height is not None and drawn:
            ratio = design_height / drawn
            text = f"디자인 그림의 키 {design_height}px을 {drawn}칸으로 줄였습니다."
        else:
            ratio = density["ratio"]
            text = f"복원한 그림의 키는 {recovered}칸이며 기준 키는 {want}칸입니다."
        checks.append(check("density", "원본 격자", no_grid or not density["warning"],
                            text + (" 격자 없는 그림을 줄였습니다." if no_grid else ""), f"약 {ratio:.0f}배"))
    if spec["stageId"] == "03-clean" and colors and count:
        line = pixel.darkest(colors) if spec.get("outline", "darkest") == "darkest" else None
        if line is not None and wants("outlineClumps", "외곽선 뭉침"):
            clumps = quality.clump_cells(image, line)
            checks.append(check("outlineClumps", "외곽선 뭉침", clumps.sum() <= quality.CLUMPS_MAX,
                                "외곽선 색으로 채운 2×2 칸을 표시합니다.", f"{clumps.sum()}곳", mask=clumps))
        if wants("strayPixels", "둘레와 색이 다른 칸"):
            strays = quality.stray_cells(image, line, dither)
            checks.append(check("strayPixels", "둘레와 색이 다른 칸", strays.sum() <= quality.STRAYS_MAX,
                                "주변 여덟 칸과 색이 다른 칸을 표시합니다.", f"{strays.sum()}칸", mask=strays))
    return checks


TILE_FITS = {"tile": "material", "island": "tileset", "wall": "wall"}
# W95: a box wall is composed from its material, not fitted: it never goes through TILE_FITS and tile_fit.
BOX_WALL_FIT = "box-wall"
# W96: a door set is composed by rule from its wall set (wall.png) and its leaf material (input.png).
BOX_DOOR_FIT = "box-door"


def box_wall_pixelize(source, spec, skips):
    """02 of a box wall: the confirmed material composed into the 12 pieces × 4 variants atlas, in the material's own
    colours. The palette is 03's; a palette the game does not give is proposed from the atlas, so the darkened faces
    get their colours."""
    import box_wall
    from kinds_wall import box_check

    wall = spec["kindSpec"]["wall"]
    size = wall["tileSize"]
    scale = box_wall.material_scale(source.shape[1], size, spec.get("boxMaterialTileSize"))
    spec["boxMaterialScale"] = scale
    quarter = wall["view"] == "quarter"
    if quarter:
        import quarter_box_synthesis as q
        rows = q.material_checks(source, size, scale)
    else:
        rows = box_wall.material_checks(source, size, scale=scale)
    failed = [row["detail"] for row in rows if not row["ok"]]
    if failed:
        raise StageFailure(
            "design", "픽셀 단계에서 재질로 벽 조각을 합성하지 못했습니다.", " · ".join(failed),
            "이 재질로는 끊김 없는 벽 면을 만들 수 없습니다.",
            "디자인 단계에서 다른 재질을 고르거나 재질 시안을 다시 요청해 주세요.",
        )
    if quarter:
        image = q.compose(source, size, wall.get("variants", box_wall.RULES["variants"]["max"]),
                          spec.get("wallTone"), scale=scale)
    else:
        pieces = box_wall.compose(source, size, settings={"tone": spec.get("wallTone")}, scale=scale)
        image = np.ascontiguousarray(box_wall.atlas(pieces))
    colors = spec["palette"] or suggested_palette(image, spec["maxColors"])
    return image, colors, skips.keep([box_check(row) for row in rows])


def box_door_pixelize(source, spec, run_dir):
    """02 of a door set: the four sides × its states drawn by rule from the pinned wall set's atlas, the leaf material
    lit like each wall face. The palette is 03's; one the game does not give is proposed from the atlas."""
    import box_door
    import box_wall

    door = spec["kindSpec"]["door"]
    wall_file = run_dir / "wall.png"
    if not wall_file.exists():
        raise StageFailure("design", "벽 세트 그림이 없습니다.", "wall.png 없음", "문틀은 벽 세트에 맞춰 그립니다.",
                           "디자인 단계에서 벽 세트를 다시 골라 주세요.")
    leaf = box_door.leaf_sample(source, door["tileSize"], tone=not door.get("directArt"))
    leaf_colors = (spec["palette"] or suggested_palette(source, spec["maxColors"])) if door.get("directArt") else None
    floor = pixel.load_rgba(run_dir / "floor.png") if (run_dir / "floor.png").exists() else None
    if door["view"] == "quarter":
        import quarter_box_door
        doors = quarter_box_door.compose(pixel.load_rgba(wall_file), leaf, door["tileSize"], door["states"], floor, leaf_colors=leaf_colors)
        image = np.ascontiguousarray(quarter_box_door.to_atlas(doors, door["states"]))
        return image, spec["palette"] or suggested_palette(image, spec["maxColors"])
    pieces = box_wall.from_atlas(pixel.load_rgba(wall_file), door["tileSize"])
    image = np.ascontiguousarray(box_door.atlas(box_door.compose(pieces, leaf, door["states"], floor, leaf_colors=leaf_colors), door["states"]))
    return image, spec["palette"] or suggested_palette(image, spec["maxColors"])


def box_door_notices(image, spec, run_dir):
    """The door rows 05 blocks on, told early as notices on the picture as it is now (when the wall set is at hand)."""
    import box_door
    import box_wall

    door = spec["kindSpec"]["door"]
    wall_file = run_dir / "wall.png"
    if not wall_file.exists():
        return []
    floor = pixel.load_rgba(run_dir / "floor.png") if (run_dir / "floor.png").exists() else None
    if door["view"] == "quarter":
        import quarter_box_door
        rows = quarter_box_door.checks(quarter_box_door.from_atlas(image, door["tileSize"], door["states"]),
                                       pixel.load_rgba(wall_file), door["tileSize"], floor, bounded=bool(door.get("directArt")))
        labels = quarter_box_door.LABELS
    else:
        pieces = box_wall.from_atlas(pixel.load_rgba(wall_file), door["tileSize"])
        rows = box_door.checks(box_door.from_atlas(image, door["tileSize"], door["states"]), pieces, floor, bounded=bool(door.get("directArt")))
        labels = box_door.LABELS
    return [check(row["id"], labels[row["id"]], row["ok"], row["detail"], "맞음" if row["ok"] else "다름") for row in rows]


def door_alpha(image, door, fits):
    """Pixels off a door set's outline: every pixel of a top-down set, a quarter set's frames by their own outline."""
    if not door or door["view"] != "quarter" or not fits:
        return image[..., 3] != 255
    import quarter_box_door
    return image[..., 3] != quarter_box_door.alpha(door["tileSize"], door["states"]) * 255


def box_wall_inspect(image, spec, colors, skips, palette=True, *, material=None, reference=None):
    """02–04 checks of a box wall or door: atlas size, silhouette and from 03 on the palette. The light and join
    checks 05 blocks on are told here early, as notices, on the picture as it is now."""
    from kinds_wall import box_alpha, box_piece_checks, quarter_checks
    import box_wall
    wall = spec["kindSpec"].get("wall")
    door = spec["kindSpec"].get("door")

    width, height = spec["width"], spec["height"]
    fits = image.shape[:2] == (height, width)
    holes = box_alpha(image, wall, fits) if wall else door_alpha(image, door, fits)
    checks = [
        check("canvas", "캔버스", fits, f"캔버스 기준은 {width}×{height}입니다.", f"{image.shape[1]}×{image.shape[0]}", level="block"),
        check("alpha", "빈 칸", not holes.any(), "벽 조각의 윤곽에 맞게 채워 주세요.", f"{holes.sum()}칸", level="block", mask=holes),
    ]
    if palette:
        off = (image[..., 3] == 255) & ~np.isin(quality.colour_keys(image), [int(color[1:], 16) for color in colors])
        checks.append(check("palette", "팔레트", not off.any(), "팔레트 밖 색을 바꿔 주세요." if off.any() else "팔레트에 있는 색만 사용했습니다.",
                            f"{off.sum()}칸" if off.any() else f"{len(colors)}색", level="block", mask=off))
    if not wall or not fits or holes.any():
        return checks
    if wall["view"] == "quarter":
        count = wall.get("variants", box_wall.RULES["variants"]["max"])
        checks.extend(quarter_checks(image, wall["tileSize"], count, level="notice", skips=skips,
                                     material=material, material_scale=spec.get("boxMaterialScale"), reference=reference))
    else:
        checks.extend(box_piece_checks(image, wall["tileSize"], level="notice", skips=skips))
    return checks


def plain(value):
    """JSON-safe copy of a fit's grid record (numpy numbers and tuples)."""
    if isinstance(value, dict):
        return {str(k): plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    if isinstance(value, np.generic):
        return value.item()
    return value


def tile_design_fit(image, spec, run_dir):
    import tile_fit

    kind = TILE_FITS[spec["fit"]]
    settings = spec["kindSpec"][kind]
    if not (image[..., 3] >= pixel.ALPHA).any():
        if kind == "tileset" and settings["view"] == "quarter" and settings.get("edge") and joined_island(run_dir, settings) is not None:
            raise StageFailure(
                "design", "픽셀 단계에서 시안을 칸 그림으로 맞추지 못했습니다.",
                tile_fit.edge_fit_message("원본에 불투명한 칸이 없습니다."),
                "현재 시안에서 불투명한 칸을 읽을 수 없습니다.", tile_fit.EDGE_FIT_ACTION,
            )
        raise empty_design("원본에 불투명한 칸이 없습니다.")
    colors = spec["palette"] or suggested_palette(tile_fit.palette_picture(kind, image, settings), spec["maxColors"])
    if not spec["palette"] and spec.get("requiredColors"):
        colors = list(dict.fromkeys([*spec["requiredColors"], *colors]))[:64]
    base = colors
    if spec.get("reviewedPalette") is not None and spec["reviewedPalette"] != base:
        raise ValueError("팔레트가 바뀌었습니다. 팔레트 적용 전후를 다시 확인해 주세요.")
    colors = list(dict.fromkeys([*base, *spec.get("paletteAdditions", [])]))
    if len(colors) > 64:
        raise ValueError("팔레트는 64색까지 쓸 수 있습니다.")
    keep = joined_island(run_dir, settings) if kind == "tileset" else None
    image, cleared = clear_known_empty(image, keep, settings)
    result = tile_fit.fit(kind, image, settings, colors, keep, spec.get("logicalSize") if kind == "material" else None)
    if cleared is not None:
        result["cleared"] = cleared
    return result, colors, base, keep


def clear_known_empty(image, keep, settings):
    """W83 E2fix: over 「빈 곳」 the 경계 모양 says where the island is clear: outside the 허용 띠, clear in the app's
    island. What the design drew there is cleared before the fit, so a stray mark cannot move the grid the fit reads
    (and with it put the whole island back). Only for a design at a whole multiple of the island (the request's own
    size); returns the image and the island cells cleared of a drawn mark (None: nothing known, nothing done).

    A design that keeps the empty place as one flat colour (its background) has that colour cleared without counting
    it as drawn."""
    from tileset_geometry import has_empty_lower, sample_mask
    if keep is None or not has_empty_lower(settings):
        return image, None
    base, band, _ = keep
    h, w = base.shape[:2]
    height, width = image.shape[:2]
    if width % w or height % h or width // w != height // h:
        return image, None
    k = width // w
    face = sample_mask(settings)
    empty = (base[..., 3] == 0) & ~band & (face if face.shape == (h, w) else True)
    big = np.repeat(np.repeat(empty, k, 0), k, 1)
    opaque = image[..., 3] > 0
    drawn = big & opaque
    inside = image[big & opaque]
    if len(inside) and len(inside) > big.sum() / 2:
        colours, counts = np.unique(inside[:, :3], axis=0, return_counts=True)
        drawn &= (image[..., :3] != colours[counts.argmax()]).any(-1)
    image = image.copy()
    image[big] = 0
    return image, drawn.reshape(h, k, w, k).any((1, 3))


def preview_tile_palette(image, spec, run_dir):
    from tile_palette import preview

    result, colors, base, keep = tile_design_fit(image, spec, run_dir)
    source = result.get("paletteSource", result["logical"])
    failure = result.get("failure") or {}
    report = preview(source, base, colors, keep, run_dir)
    report["projection"] = failure.get("projection")
    return report


def edge_check(image, spec, run_dir):
    """Fit the result for 16조각 검사 before 받기. Write the placed image and masks of restored pixels and band holes
    for the app to count per piece."""
    result, colors, _, _ = tile_design_fit(image, spec, run_dir)
    failure = result.get("failure")
    if failure:
        return {"ok": False, "message": failure["message"]}
    Image.fromarray(np.ascontiguousarray(result["placed"])).save(run_dir / "placed.png")
    restored = result.get("restored")
    if restored is not None:
        Image.fromarray(np.where(restored, 255, 0).astype(np.uint8)).save(run_dir / "restored.png")
    holes = result.get("bandHoles")
    if holes is not None:
        Image.fromarray(np.where(holes, 255, 0).astype(np.uint8)).save(run_dir / "band-holes.png")
    if "specks" in result:
        Image.fromarray(np.where(result["specks"], 255, 0).astype(np.uint8)).save(run_dir / "band-specks.png")
    cleared = result.get("cleared")
    return {"ok": True, "colors": colors, "cleared": int(cleared.sum()) if cleared is not None else 0,
            "specks": int(result["specks"].sum()) if "specks" in result else 0,
            "checks": [{"id": c["id"], "ok": bool(c["ok"]), "detail": c["detail"]} for c in result["checks"]]}


def fit_tile_design(image, spec, run_dir):
    """02 of a material, tileset or wall set: game-workbench's per-kind fit, no character placing (m6b-kinds.md 2-2절)."""
    result, colors, _, _ = tile_design_fit(image, spec, run_dir)
    failure = result.get("failure")
    repairable = result.get("repairable") and not failure
    if failure or not (result["ok"] or repairable):
        message = failure["message"] if failure else result["message"]
        error = StageFailure(
            (failure or result).get("cause") or "design", "픽셀 단계에서 시안을 칸 그림으로 맞추지 못했습니다.", message,
            "이 시안으로는 기준 틀에 맞는 그림을 만들 수 없습니다.",
            (failure or result).get("next") or "디자인 단계에서 다른 시안을 고르거나 참조 틀을 지켜 디자인을 다시 요청해 주세요.",
        )
        diagnostic = failure or result
        for key in ("code", "picture"):
            if diagnostic.get(key) is not None:
                error.report[key] = diagnostic[key]
        raise error
    return result, colors, repairable


def tile_pixelize(image, spec, run_dir, skips=None):
    kind = TILE_FITS[spec["fit"]]
    settings = spec["kindSpec"][kind]
    result, colors, repairable = fit_tile_design(image, spec, run_dir)
    notes = []
    if repairable:
        placed = result["placed"]
        marks = (result["outline"] != placed).any(-1) if result.get("outline") is not None else None
        for row in result["checks"]:
            if row["id"] in ("wallWidth", "wallOutline") and not row["ok"]:
                notes.append(check(row["id"], "조각 윤곽" if row["id"] == "wallOutline" else "조각 폭", False,
                                   row["detail"] + " 손질에서 표시된 칸을 고쳐 주세요.", "손질 필요", mask=marks))
    specks = result.get("specks")
    if specks is not None and specks.any():
        count = int(specks.sum())
        notes.append(check("bandSpecks", "띠 안 외딴 점", False, f"경계 띠 안에 떨어진 {count:,}픽셀을 남겼습니다. 의도한 장식인지 확인해 주세요.",
                           f"{count:,}픽셀", mask=specks))
    cleared = result.get("cleared")
    if cleared is not None and cleared.any():
        count = int(cleared.sum())
        notes.append(check("emptyCleared", "빈 곳 지움", False, f"경계 모양의 빈 곳에 그린 {count:,}픽셀을 지웠습니다.",
                           f"{count:,}픽셀", mask=cleared))
    restored = result.get("restored")
    if restored is not None and restored.any():
        count = int(restored.sum())
        notes.append(check("restore", "띠 밖 되돌림", False, f"경계 띠 밖 {count:,}픽셀을 재질 그대로 되돌렸습니다.",
                           f"{count:,}픽셀", mask=restored))
    snapped = result.get("snapped")
    if snapped is not None and snapped.any():
        notes.append(snap_note(snapped, spec["kindSpec"][kind]))
    if result.get("swatch") is not None:
        Image.fromarray(np.ascontiguousarray(result["swatch"])).save(run_dir / "swatch.png")
    placed, joined_notes = result["placed"], []
    if kind == "tileset" and spec.get("stageId") == "02-pixel" and spec.get("fromDesign"):
        placed, joined_notes = prepare_tile_contacts(placed, spec, run_dir)
    notes.extend(palette_match_checks(placed, result["design"], colors, skips or Skips(spec)))
    notes.extend(joined_notes)
    return placed, colors, plain(result["grid"]), notes


def joined_island(run_dir, settings):
    """M54: the island the app joined from two materials, its band (`island-base.png`, `island-band.png`) and the two
    materials as a side test (`materials/`, `kinds_tileset.material_sides`), or None."""
    from kinds_tileset import material_sides
    base, band = run_dir / "island-base.png", run_dir / "island-band.png"
    sides = material_sides(run_dir, settings)
    if not base.exists() or not band.exists() or sides is None:
        return None
    return np.array(Image.open(base).convert("RGBA")), np.array(Image.open(band).convert("L")) > 127, sides


SNAP_REDRAWN = .15  # above this share of the island the app, not the design, drew the boundary


def snap_note(snapped, settings):
    """The 02 notice of a tileset boundary snap: one marked cell per changed island cell, so the marks spread over the
    island instead of filling the first rows (check() keeps the first 40)."""
    from tileset_geometry import island_size, position, tile_size
    w, h = tile_size(settings)
    cols, rows = island_size(settings)
    marks = np.zeros_like(snapped)
    for y in range(rows):
        for x in range(cols):
            px, py = position(settings, x, y)
            hit = np.argwhere(snapped[py:py + h, px:px + w])
            if len(hit):
                marks[py + hit[len(hit) // 2][0], px + hit[len(hit) // 2][1]] = True
    count = int(snapped.sum())
    text = f"경계 {count:,}픽셀을 참조 모양에 맞췄습니다."
    if count > snapped.size * SNAP_REDRAWN:
        text += " 시안이 참조와 많이 달라 경계를 앱이 다시 그렸습니다. 다른 시안도 볼 만합니다."
    row = check("snap", "경계 맞춤", False, text, f"{count:,}픽셀", mask=marks)
    return {**row, "cellCount": count}


def tile_location_check(check_id, label, text, marks, *, level="notice", amount=None):
    from kinds_tileset import mask_spans
    count = int(marks.sum())
    row = check(check_id, label, not count, text, amount or f"{count}칸", level=level, mask=marks)
    row["areas"] = [{"x": x1, "y": y, "width": x2 - x1, "height": 1} for y, x1, x2 in mask_spans(marks)]
    return row


def tileset_contacts(image, settings):
    from kinds_tileset import contact_problems
    rows = []
    for index, (failed, total, marks, links) in enumerate(contact_problems(image, settings)):
        if not total:
            continue
        check_id, label = (("tileContacts", "맞닿는 칸"), ("tileDiagonal", "사선 꼭짓점"))[index]
        row = tile_location_check(check_id, label, f"{total}쌍 중 색이 다른 {failed}쌍", marks, level="block", amount=f"{failed}쌍")
        rows.append({**row, "tilePairs": links})
    return rows


def prepare_tile_contacts(image, spec, run_dir):
    from kinds_tileset import align_sample, plain_tile_drift

    settings = spec["kindSpec"]["tileset"]
    image, changed = align_sample(image, settings, run_dir)
    composition = run_dir / "island-corrections.json"
    if composition.exists():
        changed.flat[json.loads(composition.read_text(encoding="utf-8"))] = True
    notes = []
    if changed.any():
        notes.append(tile_location_check("tileJoinAdjusted", "접합 색 맞춤", "맞닿는 칸의 색을 맞췄습니다.", changed))
    plain = plain_tile_drift(image, settings, run_dir)
    if plain.any():
        notes.append(tile_location_check("tileBaseDrift", "기본 조각 차이", "확정 재질과 색이 다른 기본 조각 칸입니다.", plain))
    return image, notes


def tile_inspect(image, spec, colors, skips):
    """02–04 checks of the tile kinds: canvas, palette and the kind's alpha rule. No outline or height checks."""
    from wall_geometry import expected_solid as wall_expected_solid
    import tile_quality
    from tileset_geometry import alpha_marks

    width, height = spec["width"], spec["height"]
    kind = TILE_FITS[spec["fit"]]
    settings = spec["kindSpec"][kind]
    alpha = image[..., 3]
    opaque = alpha > 0
    off = opaque & ~np.isin(quality.colour_keys(image), [int(color[1:], 16) for color in colors])
    fits = image.shape[:2] == (height, width)
    count = int(opaque.sum())
    checks = [
        check("body", "기준 그림", count > 0, "그림에 불투명한 칸이 있습니다." if count else "그림이 비었습니다.", f"{count}칸", level="block"),
        check("canvas", "캔버스", fits, f"캔버스 기준은 {width}×{height}입니다.", f"{image.shape[1]}×{image.shape[0]}", level="block"),
        check("palette", "팔레트", not off.any(), "팔레트 밖 색을 바꿔 주세요." if off.any() else "팔레트에 있는 색만 사용했습니다.",
              f"{off.sum()}칸" if off.any() else f"{len(colors)}색", level="block", mask=off),
    ]
    label = {"material": "빈 칸", "tileset": "투명 칸", "wall": "조각 윤곽"}[kind]
    if kind == "tileset" and fits and spec.get("tileContactsPrepared", True):
        checks.extend(tileset_contacts(image, settings))
    if fits:
        notices = []
        if kind == "material":
            notices.append(("tileLineOverlap", "겹친 줄 의심", "반복해서 붙일 때 두꺼워지는 줄입니다.",
                            tile_quality.overlapping_lines(image, settings)))
        if kind != "wall":
            notices.append(("tileRepeatMark", "반복 얼룩 의심", "반복 면에서 튈 수 있는 고립된 색입니다.", tile_quality.repeat_marks(image)))
        else:
            notices.append(("wallBrightness", "같은 방향 면 밝기", "같은 방향을 보는 다른 조각과 밝기가 다릅니다.",
                            tile_quality.wall_brightness(image, settings)))
        checks.extend(tile_location_check(*row) for row in notices if row[-1].any() and skips.wants(row[0], row[1]))
    if not skips.wants("alpha", label, "block"):
        return checks
    if kind == "material":
        holes = alpha != 255
        checks.append(check("alpha", "빈 칸", not holes.any(), "재질은 빈 칸 없이 불투명하게 채웁니다.",
                            f"{holes.sum()}칸", level="block", mask=holes))
    elif kind == "tileset":
        marks, detail = alpha_marks(image, settings)
        checks.append(check("alpha", label, marks is not None and not marks.any(), detail,
                            f"{marks.sum()}칸" if marks is not None else "확인 필요", level="block", mask=marks))
    else:
        marks = alpha != wall_expected_solid(settings) * 255 if fits else None
        checks.append(check("alpha", label, marks is not None and not marks.any(), "조각 틀 안은 불투명, 밖은 투명입니다.",
                            f"{marks.sum()}칸" if marks is not None else "확인 필요", level="block", mask=marks))
    return checks


def pixel_color(cell):
    return "#{:02x}{:02x}{:02x}".format(*cell[:3]) if cell[3] else None


def proposal_cells(before, after):
    return [{"x": int(x), "y": int(y), "before": pixel_color(before[y, x]), "after": pixel_color(after[y, x])}
            for y, x in np.argwhere((before != after).any(-1))]


def tidy(image, line, protected, dither=None):
    """(clumps thinned, strays recoloured) as two pictures, like the outline tidy of the 04 touch tool: an inner cell of
    each 2x2 outline block takes its darkest fill neighbour; a stray inside the silhouette takes its most common fill
    neighbour. Rare accent colours (eyes) are neither changed nor used; transparency never changes."""
    h, w = image.shape[:2]

    def around(img, y, x):
        return clean.neighbours(img, y, x, clean.N8)

    def fills(img, y, x):
        return [n for n in around(img, y, x) if n is not None and n != line and n not in protected]

    thinned = image.copy()
    for _ in range(8 if line is not None else 0):
        changed = False
        for by, bx in zip(*np.nonzero(quality.clump_cells(thinned, line))):
            for y, x in ((by, bx), (by, bx + 1), (by + 1, bx), (by + 1, bx + 1)):
                near = around(thinned, y, x)
                if clean.key(thinned[y, x]) != line or not (0 < y < h - 1 and 0 < x < w - 1) or None in near:
                    continue
                if any(n in protected for n in near) or not fills(thinned, y, x):
                    continue
                if not quality.clump_cells(thinned[y - 1:y + 2, x - 1:x + 2], line).any():
                    continue
                thinned[y, x] = (*min(fills(thinned, y, x), key=lambda c: 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]), 255)
                changed = True
                break
        if not changed:
            break
    recoloured = image.copy()
    for y, x in zip(*np.nonzero(quality.stray_cells(image, line, dither))):
        if clean.key(image[y, x]) in protected or None in clean.neighbours(image, y, x, clean.N4):
            continue
        options = fills(image, y, x)
        if options:
            recoloured[y, x] = (*Counter(options).most_common(1)[0][0], 255)
    return thinned, recoloured


def near_merge(image, protected):
    """Cells of the rarer colour of each pair closer than DUP_WARN (거의 같은 색), painted with the commoner one; only
    when the rarer colour is small enough to take cell by cell."""
    keys = quality.colour_keys(image)
    merged = image.copy()
    pairs = 0
    for a, b, _ in quality.near_colours(image):
        ka, kb = int(a[1:], 16), int(b[1:], 16)
        rare, common = (ka, kb) if (keys == ka).sum() <= (keys == kb).sum() else (kb, ka)
        rgb = ((rare >> 16) & 255, (rare >> 8) & 255, rare & 255)
        if rgb in protected or (keys == rare).sum() > quality.CELLS_MAX:
            continue
        merged[keys == rare] = ((common >> 16) & 255, (common >> 8) & 255, common & 255, 255)
        pairs += 1
    return merged, pairs


def inspect_proposals(image, colors, checks, outline="darkest", dither=None, skips=None):
    """정리 제안 the person takes or skips cell by cell in the editor; the check rows they belong to point at them."""
    if len(colors) < 2:
        return []
    line = pixel.darkest(colors) if outline == "darkest" else None
    used = Counter(clean.key(px) for px in image[image[..., 3] > 0])
    protected = {c for c, k in used.items() if k <= clean.ACCENT_SHARE * sum(used.values())}
    # 외곽선 뭉침 and 둘레와 색이 다른 칸 share one tidy pass; with both rows gone (turned off) it is not run.
    wanted = {row["id"] for row in checks}
    thinned, recoloured = tidy(image, line, protected, dither) if {"outlineClumps", "strayPixels"} & wanted else (image, image)
    merged = image
    if (skips or Skips()).wants("nearColours", "거의 같은 색"):
        merged, pairs = near_merge(image, protected)
        near = quality.near_colours(image)
        checks.append(check("nearColours", "거의 같은 색", not near,
                            "눈으로 거의 구별되지 않는 색 쌍이 있습니다." if near else "거의 같은 색 쌍이 없습니다.",
                            f"{len(near)}쌍", mask=(merged != image).any(-1)))
    proposals = []
    for proposal_id, check_id, label, reason, after in (
        ("clean-clumps", "outlineClumps", "외곽선 뭉침", "2×2로 뭉친 외곽선의 안쪽 칸을 몸 색으로 바꿉니다.", thinned),
        ("clean-strays", "strayPixels", "둘레와 색이 다른 칸", "둘레에서 가장 많은 색으로 맞춥니다.", recoloured),
        ("clean-near", "nearColours", "거의 같은 색", "드문 쪽 색을 많이 쓴 쪽 색으로 합칩니다.", merged),
    ):
        cells = proposal_cells(image, after)
        row = next((row for row in checks if row["id"] == check_id), None)
        if not cells or row is None:
            continue  # A check turned off (M19) makes no proposal either.
        row["proposalId"] = proposal_id
        proposals.append({"id": proposal_id, "label": label, "reason": reason, "layerId": "body", "frameId": "f1", "cells": cells})
    return proposals


def main(run_dir):
    spec = json.loads((run_dir / "input.json").read_text(encoding="utf-8"))
    print("입력 그림을 읽습니다", flush=True)
    source = pixel.load_rgba(run_dir / "input.png")
    colors, recovered, grid = spec["palette"], None, None
    cleanup = {"cleaned": None}
    door = spec.get("fit") == BOX_DOOR_FIT
    box = door or spec.get("fit") == BOX_WALL_FIT
    tile = box or spec.get("fit") in TILE_FITS
    dither = quality.pattern_mask(source.shape[:2], spec.get("dither"))
    skips = Skips(spec)
    material = pixel.load_rgba(run_dir / "box-material.png") if box and spec.get("boxMaterial") else None
    reference = pixel.load_rgba(run_dir / "box-reference.png") if box and spec.get("boxReference") else None
    if spec.get("check") and tile:
        checks = (box_wall_inspect(source, spec, colors, skips, material=material, reference=reference)
                  if box else tile_inspect(source, spec, colors, skips))
        if door and all(row["ok"] for row in checks):
            checks += skips.keep(box_door_notices(source, spec, run_dir))
        (run_dir / "checks.json").write_text(json.dumps({"palette": colors, "checks": checks, "proposals": [], "skipped": skips.skipped},
                                                        ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return
    if spec.get("check"):
        # 다시 검사 on an edited 04 draft: the 03 checks and proposals on the picture as it is, nothing changed.
        print("지금 작업본을 검사합니다", flush=True)
        judged = {**spec, "stageId": "03-clean"}
        checks = inspect(source, judged, colors, skips=skips)
        proposals = inspect_proposals(source, colors, checks, spec.get("outline", "darkest"), dither, skips) if source[..., 3].any() else []
        (run_dir / "checks.json").write_text(json.dumps({"palette": colors, "checks": checks, "proposals": proposals, "skipped": skips.skipped},
                                                        ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return
    notes = []
    design, design_height = None, None
    if spec["stageId"] == "02-pixel" and spec["fromDesign"] and door:
        image, colors = box_door_pixelize(source, spec, run_dir)
        print("벽 세트에 맞춰 문틀을 그렸습니다", flush=True)
    elif spec["stageId"] == "02-pixel" and spec["fromDesign"] and box:
        image, colors, notes = box_wall_pixelize(source, spec, skips)
        material = source
        print("재질로 벽 조각을 합성했습니다", flush=True)
    elif spec["stageId"] == "02-pixel" and spec["fromDesign"] and tile:
        image, colors, grid, notes = tile_pixelize(source, spec, run_dir, skips)
        print("시안을 기준 틀의 칸 그림으로 맞췄습니다", flush=True)
    elif spec["stageId"] == "02-pixel" and spec["fromDesign"]:
        before = {"width": spec["width"], "height": spec["height"]}
        image, colors, grid, recovered, method, width, design = pixelize(source, spec, run_dir)
        if recovered is not None:
            rows = np.flatnonzero((source[..., 3] >= pixel.ALPHA).any(1))
            design_height = int(rows[-1] - rows[0] + 1)
        if width != before["width"] or spec["height"] != before["height"]:
            spec["widenedFrom"] = before
            spec["width"] = width
        if spec.get("directHeight"):
            print("시안 본체를 목표 키로 줄였습니다.", flush=True)
        else:
            print(f"격자를 기준 크기로 변환했습니다 ({method})", flush=True)
    else:
        if not colors:
            raise ValueError("작업본에 팔레트가 없습니다.")
        protected = None
        if spec["cells"] is not None:
            protected = np.ones(source.shape[:2], dtype=bool)
            for cell in spec["cells"]:
                protected[cell["y"], cell["x"]] = False
        if spec["stageId"] == "03-clean" and not tile:
            rule = spec.get("outline", "darkest")
            if dither is not None:
                protected = dither if protected is None else protected | dither
            # A check turned off also turns off the fix that changes the same cells, so the picture keeps what the person
            # chose to keep. Not recorded as skipped: the check itself records that (stray: the app works it out).
            off = {fix for check, fix in (("stray", "dots"), ("outlineCleanup", "outline"), ("strayPixels", "specks"), ("clusters", "fragments"))
                   if any(fnmatchcase(check, pattern) for pattern in skips.patterns)}
            if "specks" in off:  # the cells 둘레와 색이 다른 칸 points at also stay out of the fragment pass
                strays = quality.stray_cells(source, pixel.darkest(colors) if rule == "darkest" else None, dither)
                protected = strays if protected is None else protected | strays
            if spec.get("cleanupReview"):
                selection_path = run_dir / "cleanup-selection.json"
                selected = json.loads(selection_path.read_text(encoding="utf-8")) if selection_path.exists() else None
                review_mask = protected if protected is not None else np.zeros(source.shape[:2], dtype=bool)
                plan, image, changed_cells = clean.review(source, colors, rule, review_mask, off, selected)
                plan_path = run_dir / "cleanup-plan.json"
                if selected is None:
                    plan_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
                else:
                    saved = json.loads(plan_path.read_text(encoding="utf-8"))
                    if any(saved.get(field) != value for field, value in plan.items()):
                        raise ValueError("정리 후보의 기준 그림이나 설정이 바뀌었습니다.")
            else:
                image, changed_cells = clean.clean(source, colors, rule, protected_cells=protected, skip=off)
            cleanup = {"cleaned": {rule: len(cells) for rule, cells in changed_cells.items()}}
            cleaned_cells = {rule: clean.cell_spans(cells) for rule, cells in changed_cells.items() if cells}
            (run_dir / "cleaned-cells.json").write_text(json.dumps(cleaned_cells), encoding="utf-8")
            print("외곽선과 떨어진 색을 정리했습니다" if rule == "darkest" and "outline" not in off else "떨어진 색을 정리했습니다", flush=True)
        elif spec["fit"] == "island":
            image = source.copy()
        elif box:
            import box_wall
            from kinds_wall import box_to_palette
            wall = spec["kindSpec"].get("wall")
            count = wall.get("variants", box_wall.RULES["variants"]["max"]) if wall and wall["view"] == "quarter" else None
            composed = (wall is not None and spec["stageId"] == "03-clean" and spec.get("boxLines")
                        and source.shape[:2] == (spec["height"], spec["width"]) and (count or np.all(source[..., 3] == 255)))
            size = wall["tileSize"] if composed else None
            floor = pixel.load_rgba(run_dir / "floor.png") if composed and spec.get("boxFloor") else None
            image = box_to_palette(source, colors, size, floor, material, count, spec.get("boxMaterialScale"),
                                   readable=bool(wall and wall.get("directArt")))
        else:
            image = pixel.to_palette(source, colors)
        if protected is not None:
            image[protected] = source[protected]
    if box:
        composed = spec["stageId"] == "02-pixel" and spec["fromDesign"]
        checks = box_wall_inspect(image, spec, colors, skips, palette=not composed, material=material, reference=reference) + notes
        proposals = []
        if door and all(row["ok"] for row in checks):
            checks += skips.keep(box_door_notices(image, spec, run_dir))
    elif tile:
        checks, proposals = [*tile_inspect(image, spec, colors, skips), *skips.keep(notes)], []
    else:
        checks = inspect(image, spec, colors, recovered, grid, skips, design=design, design_height=design_height)
        proposals = inspect_proposals(image, colors, checks, spec.get("outline", "darkest"), dither, skips) if spec["stageId"] == "03-clean" and image[..., 3].any() else []
    Image.fromarray(image).save(run_dir / "result.png")
    (run_dir / "checks.json").write_text(json.dumps({
        "palette": colors, "checks": checks, "proposals": proposals, "skipped": skips.skipped, "grid": grid, **cleanup,
        "canvas": {"width": int(image.shape[1]), "height": int(image.shape[0])}, "widenedFrom": spec.get("widenedFrom"),
        **fit_report(spec.get("sourceBody"), image),
        **({"boxMaterialScale": spec["boxMaterialScale"]} if spec.get("boxMaterialScale") is not None else {}),
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def fit_report(source, image):
    """W79 리뷰 9: the 시안's kept body and where the conversion put it, so the app moves feature boxes the same way."""
    ys, xs = np.nonzero(image[..., 3])
    if source is None or not len(xs):
        return {}
    return {"fit": {"source": source, "result": [int(xs.min()), int(ys.min()), int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)]}}


if __name__ == "__main__":
    if sys.argv[1] == "--tile-palette":
        run_dir = Path(sys.argv[2])
        try:
            spec = json.loads((run_dir / "input.json").read_text(encoding="utf-8"))
            print(json.dumps(preview_tile_palette(pixel.load_rgba(run_dir / "input.png"), spec, run_dir), ensure_ascii=False))
        except StageFailure:
            # An empty design has no colors to review. The run reports the design failure.
            print(json.dumps({"skipped": True}))
        except (OSError, ValueError, KeyError, TypeError) as error:
            sys.exit(str(error))
        sys.exit(0)
    if sys.argv[1] == "--edge-check":
        run_dir = Path(sys.argv[2])
        try:
            spec = json.loads((run_dir / "input.json").read_text(encoding="utf-8"))
            print(json.dumps(edge_check(pixel.load_rgba(run_dir / "input.png"), spec, run_dir), ensure_ascii=False))
        except StageFailure as error:
            print(json.dumps({"ok": False, "message": error.report["reason"]}, ensure_ascii=False))
        except (OSError, ValueError, KeyError, TypeError) as error:
            sys.exit(str(error))
        sys.exit(0)
    if sys.argv[1] == "--grid":
        try:
            print(json.dumps(probe_grid(Path(sys.argv[2]), sys.argv[3], sys.argv[4] if len(sys.argv) > 4 else None)))
        except (StageFailure, OSError, ValueError) as error:
            sys.exit(str(error))
        sys.exit(0)
    if sys.argv[1] == "--failure-location":
        run_dir = Path(sys.argv[2])
        spec = json.loads((run_dir / "input.json").read_text(encoding="utf-8"))
        if spec.get("stageId") == "02-pixel" and spec.get("fromDesign") and spec.get("fit") in ("tile", "island"):
            try:
                fit_tile_design(pixel.load_rgba(run_dir / "input.png"), spec, run_dir)
            except StageFailure as error:
                print(json.dumps(error.report, ensure_ascii=False))
        sys.exit(0)
    if sys.argv[1] == "--design-palette":
        try:
            run_dir = Path(sys.argv[2])
            spec = json.loads((run_dir / "input.json").read_text(encoding="utf-8"))
            with Image.open(run_dir / "input.png") as source:
                print(json.dumps(design_palette(np.asarray(source.convert("RGBA")), spec)))
        except (StageFailure, OSError, ValueError, KeyError, TypeError) as error:
            sys.exit(str(error))
        sys.exit(0)
    if sys.argv[1] == "--layer-candidates":
        try:
            fit_layer_candidates(Path(sys.argv[2]))
        except (OSError, ValueError, KeyError, TypeError) as error:
            sys.exit(str(error))
        sys.exit(0)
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
