"""02 for the tile kinds (M6b): restore a material swatch, a tileset island or a wall sheet on its known grid.

Ported from game-workbench tools/make/pixel.py (`material_grid`, `tileset_grid`, `inspect_tileset_diamond`, the material
and tileset branches of `convert`, `material_pixels`) without its status files. `python/stage.py` calls `fit` for
`fit: tile | island | wall` and judges the result with the kind's own checks; there are no outline checks for these kinds.
"""
import math

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps

from image_ops import connected_components, dilate
from material_geometry import contrast, fits_check as material_fits, seam_scores
from pixel import ALPHA, block_index, block_mode, mixed_blocks, off_palette, to_palette

SQUARE_TOL = 0.05     # same as pixel.SQUARE_TOL: x and y block sizes further apart are not one square grid
MISFIT_CELLS = 2  # a one-cell edge difference is the diagonal's raster staircase, not a misplaced picture
GRID_FIT = .85  # a sample or variant patch matching less inside its blocks is not read (its cells flip material)
# W82: the variant patch on a painted background, read on its own area (refit_patch).
PATCH_TOL = .1  # its painted area may be this much wider or taller than its slot
PATCH_SMALL = .15  # or this much narrower or shorter (image_gen draws it a little small)
SHARED_COLOURS = .01  # upper tiles with more of their cells in the background's colours: the patch cannot be told apart
BACKGROUND_TOL = 12  # a painted background's colours drift by this much (RGB distance)
EDGE_FIT_ACTION = "「다시 요청」을 누르거나 「앱이 만든 모양으로 계속」을 선택하세요."
EMPTY_BAND_SPECK_SIZE = 3
# game-workbench points at its 「현재 후보 다시 검사」 button; aixel has 01 시안 instead.
MISFIT_ACTION = "다시 요청 글로는 잘 고쳐지지 않으니, 디자인 단계에서 참조 틀에 맞는 시안을 고르거나 참조 틀을 지켜 다시 요청해 주세요."


def material_grid(source, settings, logical_size=None):
    """Prefer the requested grid, then look for an aligned, sharply defined swatch. With the 그림 칸 크기 the person
    picked (`logical_size`, W58), the swatch is shrunk to that size instead of searched for a grid."""
    size = settings["tileSize"]
    h, w = source.shape[:2]
    requested = size * 2
    exact = (h, w) in ((size, size), (requested, requested), (size, size * settings["variants"]))
    if logical_size is not None:
        lw, lh = logical_size["width"], logical_size["height"]
        problem = None if lw <= w and lh <= h else f"그림 칸 크기 {lw}×{lh}칸이 원본 견본({w}×{h}px)보다 큽니다. 원본 이하로 골라 주세요."
        logical = np.asarray(Image.fromarray(source).resize((lw, lh), Image.Resampling.BOX)) if problem is None else source
        grid = {"blockSize": [w / lw, h / lh], "squareSearch": False, "fitScore": 1.0, "gridContrast": 0.0,
                "logicalSize": [logical.shape[1], logical.shape[0]], "ok": problem is None, "problem": problem,
                "code": "grid-size" if problem else None}
        if problem is None:
            grid["notice"] = f"고른 그림 칸 크기 {lw}×{lh}칸으로 견본을 줄였습니다."
        return logical, grid
    if exact:
        logical, fit, sx, sy = source, 1.0, 1.0, 1.0
    else:
        sx, sy = w / requested, h / requested
        logical, fit = block_mode(source, sx, 0, sy, 0)
    problem = None
    notice = None
    best_attempt = code = None
    grid_contrast = 0.0
    expected = f"{size}px 타일용 {requested}×{requested}칸 격자"
    if sx < 1 or sy < 1:
        code = "grid-size"
        problem = f"{expected}를 담기에는 견본({w}×{h}px)이 작습니다. 견본을 더 크게 그려 다시 요청하세요."
    elif abs(sx - sy) > min(sx, sy) * SQUARE_TOL:
        code = "frame-mismatch"
        problem = f"{expected}의 가로세로 비율에 맞지 않습니다. 정사각형 견본으로 다시 요청하세요."
    elif fit < GRID_FIT:
        best_n, best_fit = requested, fit
        matches = []
        for n in range(size, min(size * 4, min(w, h) // 4) + 1):
            if n == requested:
                continue
            bx, by = w / n, h / n
            sample, score = block_mode(source, bx, 0, by, 0)
            if score > best_fit:
                best_n, best_fit = n, score
            if score >= GRID_FIT:
                _, shifted = block_mode(source, bx, bx / 2, by, by / 2)
                if score - shifted >= 0.03:
                    matches.append((n, score, score - shifted, sample))
        if matches:
            cutoff = max(score for _, score, _, _ in matches) - 0.03
            n, fit, grid_contrast, logical = next(match for match in matches if match[1] >= cutoff)
            sx, sy = w / n, h / n
            notice = f"견본이 {n}×{n}칸으로 그려져 그 격자로 읽었습니다."
        else:
            code = "grid-mixed"
            best_attempt = {"logicalSize": [best_n, best_n], "fitScore": round(best_fit, 4)}
            problem = (f"가장 잘 맞은 격자는 {best_n}×{best_n}칸이고 칸 안 색 일치는 {best_fit:.2%}입니다. "
                       f"픽셀 칸이 또렷하지 않습니다. 픽셀 단계의 「그림 칸 크기」에서 {requested}×{requested}칸을 골라 시안을 "
                       "그 크기로 줄여 다시 실행하거나, 칸이 또렷한 견본으로 다시 요청하세요.")
    grid = {"blockSize": [sx, sy], "squareSearch": notice is not None, "fitScore": round(fit, 4),
            "gridContrast": round(grid_contrast, 4), "logicalSize": [logical.shape[1], logical.shape[0]],
            "ok": problem is None, "problem": problem, "code": code}
    if notice:
        grid["notice"] = notice
    if best_attempt:
        grid["bestAttempt"] = best_attempt
    return logical, grid


def reduce_material_sample(figure, design, size):
    """Keep the majority palette colour and a changed source sample that contributed to it."""
    drawn = figure.shape[0]
    # On a shared integer grid, input cells are size units wide and output cells are drawn units wide.
    spans = []
    for start in range(0, size * drawn, drawn):
        end = start + drawn
        spans.append([(cell, min(end, (cell + 1) * size) - max(start, cell * size))
                      for cell in range(start // size, (end - 1) // size + 1)])
    reduced = np.empty((size, size, 4), dtype=figure.dtype)
    reference = np.zeros_like(reduced)
    changed = (figure != design).any(-1)
    for y, rows in enumerate(spans):
        for x, columns in enumerate(spans):
            scores = {}
            samples = {}
            for row, height in rows:
                for column, width in columns:
                    colour = tuple(figure[row, column])
                    area = height * width
                    total, largest = scores.get(colour, (0, 0))
                    scores[colour] = total + area, max(largest, area)
                    if changed[row, column] and area > samples.get(colour, (0, 0, 0))[0]:
                        samples[colour] = area, row, column
            winner = max(scores, key=scores.__getitem__)
            reduced[y, x] = winner
            if winner in samples:
                _, row, column = samples[winner]
                reference[y, x] = design[row, column]
    return reduced, reference


def sample_foreground(source):
    """Ignore transparent margins or a flat border colour, shared by tileset and map samples."""
    foreground = source[..., 3] > 127
    if not foreground.all():
        return foreground, True
    ring = np.concatenate((source[0], source[-1], source[:, 0], source[:, -1]))
    colours, counts = np.unique(ring, axis=0, return_counts=True)
    background = colours[counts.argmax()]
    foreground = np.max(np.abs(source.astype(int) - background.astype(int)), axis=2) > 12
    flat = (np.max(np.abs(ring.astype(int) - background.astype(int)), axis=1) <= 12).mean() >= .7
    return foreground, bool(flat)


MARGIN_SPECK = .02  # rows or columns of a flat margin with fewer off-colour pixels than this are specks, not the sample
# A cut that leaves more of the sample's faces empty than this took a material for the margin (a lake reaching the
# canvas edge is about half the faces). Below it the margin colour was painted on a stretch of the outer ring.
MARGIN_HOLES = .2


def margin_cut(source):
    """M44: an opaque picture on a flat margin colour (image_gen fills the margin) with the margin made transparent,
    and that colour; or None. Specks in the margin are dropped so they do not widen the sample area."""
    cut, flat = sample_foreground(source)
    if not flat or cut.all() or not cut.any():
        return None
    h, w = cut.shape
    ring = np.concatenate((source[0], source[-1], source[:, 0], source[:, -1]))
    colours, counts = np.unique(ring, axis=0, return_counts=True)
    background = colours[counts.argmax()]
    cut &= (cut.sum(axis=1) >= w * MARGIN_SPECK)[:, None] & (cut.sum(axis=0) >= h * MARGIN_SPECK)[None, :]
    if not cut.any():
        return None
    result = source.copy()
    result[~cut] = 0
    return result, background


def tileset_grid(source, settings, native=False):
    """The logical sample of a tileset picture. A same-ratio opaque picture with a flat margin is cut like a
    transparent one, unless the cut empties the sample's faces: then the outer colour was a material (a lake
    reaching the canvas edge), and the picture is read whole as before (M44)."""
    from tileset_geometry import permits_transparent_sky, sample_canvas, sample_mask
    w, h = sample_canvas(settings)
    source_h, source_w = source.shape[:2]
    if native:
        ok = (source_w, source_h) == (w, h)
        return source, {"blockSize": [1, 1], "squareSearch": False, "fitScore": 1.0, "gridContrast": 0,
                        "logicalSize": [source_w, source_h], "sourceBounds": [0, 0, source_w, source_h], "ok": ok,
                        "problem": None if ok else "시안의 격자 크기가 다릅니다.", "code": None if ok else "grid-size"}
    if abs(source_w / source_h - w / h) <= (w / h) * SQUARE_TOL and (source[..., 3] > 127).all():
        cut = margin_cut(source)
        if cut is not None:
            logical, grid = framed_grid(cut[0], settings)
            faces = sample_mask(settings)
            holes = faces & (logical[..., 3] == 0)
            if permits_transparent_sky(settings):
                # A side view's sky may be left empty by the cut (M44). Two readings come first (M52): the painted area
                # fills the sample whole inside a margin, so the flat colour was only that margin; or no margin was
                # found, so the flat colour is a sky painted opaque, kept inside the faces while the rest stays cut.
                if holes.any():
                    painted = painted_frame(cut[0], settings)
                    if painted is not None:
                        return painted
                    if grid["ok"] and grid["sourceBounds"] == [0, 0, source_w, source_h]:
                        logical = logical.copy()
                        logical[holes] = cut[1]
                if grid["ok"]:
                    return logical, grid
            elif grid["ok"] and holes.sum() < faces.sum() * MARGIN_HOLES:
                # Inside the sample the margin colour stands for what was drawn there; 05 sorts it by material.
                logical = logical.copy()
                logical[holes] = cut[1]
                return logical, grid
            if grid["fitScore"] >= GRID_FIT and grid.get("patchFit", 1) < GRID_FIT:
                # W82: the island read and only the variant patch did not; read whole failing too, say the patch.
                whole = framed_grid(source, settings)
                return whole if whole[1]["ok"] else (logical, grid)
    return framed_grid(source, settings)


def painted_frame(cut, settings):
    """The cut picture's painted area read as the sample, when a margin lies on all four sides and that area fills
    every face; else None (M52: a side view's sky check passes on a margin it cannot see)."""
    from tileset_geometry import sample_mask
    ys, xs = np.nonzero(cut[..., 3] > 0)
    h, w = cut.shape[:2]
    x1, y1, x2, y2 = xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
    if x1 == 0 or y1 == 0 or x2 == w or y2 == h:
        return None
    logical, grid = framed_grid(cut[y1:y2, x1:x2], settings)
    if not grid["ok"] or (sample_mask(settings) & (logical[..., 3] == 0)).any():
        return None
    bx1, by1, bx2, by2 = grid["sourceBounds"]
    grid["sourceBounds"] = [int(x1 + bx1), int(y1 + by1), int(x1 + bx2), int(y1 + by2)]
    return logical, grid


def framed_grid(source, settings):
    from tileset_geometry import has_empty_lower, sample_canvas, sample_has_transparent_sky, sample_mask, sky_sample_masks
    w, h = sample_canvas(settings)
    source_h, source_w = source.shape[:2]
    bounds = [0, 0, source_w, source_h]
    problem = code = None
    foreground = source[..., 3] > 127
    same_ratio = abs(source_w / source_h - w / h) <= (w / h) * SQUARE_TOL
    # A correctly framed sky can be empty even at the edge of the canvas.
    find_bounds = not same_ratio or (not foreground.all() and (
        not foreground.any() or not sample_has_transparent_sky(source[..., 3], settings)))
    if find_bounds and same_ratio and settings["view"] == "quarter" and has_empty_lower(settings) and not settings.get("edge"):
        # Preserve an aligned diamond's grid when paint in the empty place defeats the transparent-sky check.
        painted = np.asarray(Image.fromarray(foreground).resize((w, h), Image.Resampling.NEAREST))
        clear, solid = sky_sample_masks(settings)
        if (painted & clear).any() and painted[solid].all() and not painted[~sample_mask(settings)].any():
            find_bounds = False
    if find_bounds:
        if foreground.all():
            foreground, _ = sample_foreground(source)
            source = source.copy()
            source[~foreground] = 0
        ys, xs = np.nonzero(foreground)
        if not len(xs):
            code = "frame-mismatch"
            problem = "견본 영역을 찾지 못했습니다. 참조 섬 전체를 그리고 바깥은 투명하거나 한 가지 배경색으로 비워 다시 요청하세요."
        else:
            # Diamond tips may leave a logical column empty; recover the whole known frame.
            my, mx = np.nonzero(sample_mask(settings))
            scale_x, scale_y = (xs.max() - xs.min() + 1) / (mx.max() - mx.min() + 1), (ys.max() - ys.min() + 1) / (my.max() - my.min() + 1)
            bounds = [max(0, round(xs.min() - mx.min() * scale_x)), max(0, round(ys.min() - my.min() * scale_y)),
                      min(source_w, round(xs.max() + 1 + (w - mx.max() - 1) * scale_x)), min(source_h, round(ys.max() + 1 + (h - my.max() - 1) * scale_y))]
            x1, y1, x2, y2 = bounds
            source = source[y1:y2, x1:x2]
            if abs(source.shape[1] / source.shape[0] - w / h) > (w / h) * .1:
                code = "frame-mismatch"
                problem = "찾은 견본 영역의 가로세로 비율이 참조와 다릅니다. 참조 프레임 전체를 빠짐없이 그리고 바깥을 비워 다시 요청하세요."
    sx, sy = source.shape[1] / w, source.shape[0] / h
    if sx == 1 and sy == 1:
        logical, fit = source, 1.0
    else:
        logical, fit = block_mode(source, sx, 0, sy, 0)
    if problem is None and (sx < 1 or sy < 1):
        code = "grid-size"
        problem = "견본 영역이 필요한 칸 수보다 작습니다. 더 큰 표준 캔버스에 참조 섬 전체를 그려 다시 요청하세요."
    if problem is None and fit < GRID_FIT:
        code = "grid-mixed"
        problem = "견본의 칸 안에 색이 섞여 격자를 읽지 못했습니다. 참조의 칸 배치를 지키고 번짐 없는 픽셀로 다시 요청하세요."
    patch_fit, refit = None, False
    if problem is None and logical.shape[:2] == (h, w):
        background = painted_background(logical, settings)
        logical, patch_fit = refit_patch(source, logical, settings, background)
        if background is not None:
            clear_background(logical, settings, background)
        refit = patch_fit is not None
        if not refit:
            patch_fit = frame_patch_fit(source, settings)
        if patch_fit is not None and patch_fit < GRID_FIT:
            code = "grid-mixed"
            problem = "변형 견본을 4×4칸에 맞춰 읽지 못했습니다(칸 안에 색이 섞이거나 칸에서 비켜 그림). 변형 견본을 번짐 없는 픽셀로 칸에 맞춰 다시 요청하세요."
    ok = problem is None and logical.shape[:2] == (h, w)
    grid = {"blockSize": [sx, sy], "squareSearch": False, "fitScore": round(fit, 4), "gridContrast": 0,
            "logicalSize": [logical.shape[1], logical.shape[0]], "sourceBounds": bounds, "ok": ok, "problem": problem,
            "code": code or (None if ok else "grid-size")}
    if patch_fit is not None:
        grid["patchFit"] = round(patch_fit, 4)
        grid["patchRefit"] = refit
    return logical, grid


def flat_alpha_counts(alpha, settings):
    """A top-down or side sample's empty face cells, its paint outside the frame beside the island and right of it, and
    (W84) over an explicit 「빈 곳」 its paint where the 빈 곳 must stay clear.
    A side view's sky left empty (alpha_marks), or a 빈 곳, needs only its upper tiles and the patch opaque."""
    from tileset_geometry import (canvas, has_empty_lower, island_size, mask_at, patch_positions, position,
                                  sample_has_transparent_sky, sample_mask, sky_sample_masks, tile_size, RULES)
    faces = sample_mask(settings)
    need = faces
    explicit = has_empty_lower(settings)
    if explicit or sample_has_transparent_sky(alpha, settings):
        tw, th = tile_size(settings)
        cols, rows = island_size(settings)
        full = RULES["layouts"][str(settings["layout"])][-1]
        need = np.zeros_like(faces)
        tiles = [position(settings, x, y) for y in range(rows) for x in range(cols) if mask_at(settings["layout"], x, y) == full]
        for x, y in [*tiles, *patch_positions(settings)]:
            need[y:y + th, x:x + tw] = True
    island_w, _ = canvas(settings)
    spill = ~faces & (alpha != 0)
    painted = int((sky_sample_masks(settings)[0] & (alpha != 0)).sum()) if explicit and alpha.shape == faces.shape else 0
    return int((need & (alpha != 255)).sum()), int(spill[:, :island_w].sum()), int(spill[:, island_w:].sum()), painted


def flat_alpha_holes(alpha, settings):
    """Empty cells a top-down or side sample needs opaque."""
    return flat_alpha_counts(alpha, settings)[0]


def flat_alpha_code(alpha, settings):
    """W84: the error code of `flat_alpha_detail`'s first line, so the stage's words and the error list's name agree."""
    holes, outside, patch, painted = flat_alpha_counts(alpha, settings)
    if holes:
        return "face-empty"
    if painted:
        return "empty-painted"
    return "frame-mismatch" if outside or patch else "face-empty"


def flat_alpha_detail(alpha, settings):
    """W82: what a top-down or side sample got wrong: empty cells on its faces, or paint outside the reference frame."""
    from tileset_geometry import has_empty_lower

    holes, outside, patch, painted = flat_alpha_counts(alpha, settings)
    fill = ("위 재질 자리만 불투명하게 채우고 빈 곳은 투명하게 남겨 주세요." if has_empty_lower(settings)
            else "참조 프레임 전체를 불투명하게 채워 주세요.")
    lines = []
    if holes:
        lines.append(f"견본 면에 빈 칸이 {holes}개 있습니다. {fill}")
    if painted:
        lines.append(empty_painted_detail(painted))
    if outside:
        lines.append(f"참조 틀 밖에 칠한 칸이 {outside}개 있습니다. 섬 밖은 비워 주세요.")
    if patch:
        lines.append(f"변형 견본이 4×4칸 밖으로 {patch}칸 넘칩니다. 변형 견본은 위 재질로만 칸에 맞춰 그려 주세요.")
    return " ".join(lines) or f"견본 면에 빈 칸이 있습니다. {fill}"


def empty_painted_detail(painted):
    return f"빈 곳 자리에 칠한 칸이 {painted}개 있습니다. 빈 곳은 투명하게 비워 주세요."


def lower_tiles(settings, upper=False):
    """The inner half of the island's tiles that hold only the lower material (47: cells off the island; 16: mask 0),
    or with `upper` the whole of those that hold only the upper material (the full mask)."""
    from tileset_geometry import RULES, island_size, mask_at, position, sample_canvas, tile_size
    w, h = sample_canvas(settings)
    tw, th = tile_size(settings)
    cols, rows = island_size(settings)
    only = RULES["layouts"][str(settings["layout"])][-1] if upper else 0 if settings["layout"] == 16 else None
    out = np.zeros((h, w), dtype=bool)
    for y in range(rows):
        for x in range(cols):
            if mask_at(settings["layout"], x, y) == only:
                px, py = position(settings, x, y)
                inset_x, inset_y = (0, 0) if upper else (tw // 4, th // 4)
                out[py + inset_y:py + th - inset_y, px + inset_x:px + tw - inset_x] = True
    return out


def upper_tiles(settings):
    return lower_tiles(settings, upper=True)


def painted_background(logical, settings):
    """W82: image_gen sometimes paints the whole reference frame, filling the space beside a top-down or side island with
    the lower material instead of leaving it as margin. The corner right of the island and below the variant patch is
    empty in every reference. When it is painted, and mostly in the colours of the island's lower tiles, those colours
    are the background (a colour lookup for is_background); anything else painted there stays to be said. None when
    the corner is empty or something else, or for quarter view."""
    from tileset_geometry import canvas, patch_positions, tile_size
    if settings["view"] == "quarter":
        return None
    island_w, _ = canvas(settings)
    tw, th = tile_size(settings)
    top = max((y for _, y in patch_positions(settings)), default=-th) + th + th // 2 if settings.get("variantPatch") else 0
    corner = logical[top:, island_w + tw // 2:]
    lower = logical[lower_tiles(settings) & (logical[..., 3] == 255)]
    if not corner.size or not lower.size or (corner[..., 3] == 255).mean() < .95:
        return None
    # Colour bins of BACKGROUND_TOL / 2, widened by one bin each way: a colour within about BACKGROUND_TOL matches.
    step = BACKGROUND_TOL // 2
    bins = np.zeros((256 // step + 3,) * 3, dtype=bool)
    at = lower[:, :3].astype(np.int32) // step + 1
    for dr in (-1, 0, 1):
        for dg in (-1, 0, 1):
            for db in (-1, 0, 1):
                bins[at[:, 0] + dr, at[:, 1] + dg, at[:, 2] + db] = True
    background = (bins, step)
    if is_background(corner, background).mean() < .6:
        return None
    return background


def is_background(pixels, background):
    """Opaque cells in a background colour (image_gen's flat fills drift by a step or two)."""
    bins, step = background
    at = pixels[..., :3].astype(np.int32) // step + 1
    return bins[at[..., 0], at[..., 1], at[..., 2]] & (pixels[..., 3] == 255)


def clear_background(logical, settings, background):
    """Background cells outside the reference frame go transparent; anything else painted there is still said."""
    from tileset_geometry import sample_mask
    logical[~sample_mask(settings) & is_background(logical, background)] = 0


def refit_patch(source, logical, settings, background=None):
    """W82: the variant patch beside a top-down or side island on a painted background (painted_background), read on
    its own area. image_gen draws it as a piece of its own a little off the island's grid (smaller, lower); read on
    the island's frame it spills past its slot. When its cells (those not in the background's colours) cover about its
    slot's size, that area is read into the slot and cleared where it was. On a cut margin the patch is read on the
    frame as before W82. Returns (logical, the patch's fit or None when left as read)."""
    from tileset_geometry import canvas, patch_positions, sample_canvas, tile_size
    if settings["view"] == "quarter" or not settings.get("variantPatch") or background is None:
        return logical, None
    w, h = sample_canvas(settings)
    island_w, _ = canvas(settings)
    tw, th = tile_size(settings)
    slots = list(patch_positions(settings))
    x0, y0 = min(x for x, _ in slots), min(y for _, y in slots)
    x1, y1 = max(x for x, _ in slots) + tw, max(y for _, y in slots) + th
    sx, sy = source.shape[1] / w, source.shape[0] / h
    left = round((island_w + tw / 2) * sx)
    # The patch is the cells of other colours, found on the logical grid; when the upper material shares the
    # background's colours its edge cannot be told from the background, and it is not cut.
    if is_background(logical[upper_tiles(settings)], background).mean() > SHARED_COLOURS:
        return logical, None
    cells = ~is_background(logical, background) & (logical[..., 3] != 0)
    cells[:, :island_w + tw // 2] = False
    painted = np.zeros(source.shape[:2], dtype=bool)
    if cells.any():
        cy, cx = np.nonzero(cells)
        painted[round(cy.min() * sy):round((cy.max() + 1) * sy), round(cx.min() * sx):round((cx.max() + 1) * sx)] = True
    painted = painted[:, left:]
    if not painted.any() or painted.all():
        return logical, None
    ys, xs = np.nonzero(painted)
    bw, bh = xs.max() - xs.min() + 1, ys.max() - ys.min() + 1
    if not all(-PATCH_SMALL <= size / ((end - start) * scale) - 1 <= PATCH_TOL
               for size, start, end, scale in ((bw, x0, x1, sx), (bh, y0, y1, sy))):
        return logical, None
    # Already on the frame's grid (each edge within a cell of its slot): the frame's reading stands.
    if all(abs(edge - at * scale) <= scale for edge, at, scale in
           ((left + xs.min(), x0, sx), (left + xs.max() + 1, x1, sx), (ys.min(), y0, sy), (ys.max() + 1, y1, sy))):
        return logical, None
    piece = source[ys.min():ys.max() + 1, left + xs.min():left + xs.max() + 1]
    patch, fit = block_mode(piece, bw / (x1 - x0), 0, bh / (y1 - y0), 0)
    if patch.shape[:2] != (y1 - y0, x1 - x0):
        return logical, None
    out = logical.copy()
    # Only where the patch was found goes; other paint right of the island stays for the alpha check to say.
    out[int(ys.min() / sy):int(np.ceil((ys.max() + 1) / sy)), int((left + xs.min()) / sx):int(np.ceil((left + xs.max() + 1) / sx))] = 0
    out[y0:y1, x0:x1] = patch
    return out, fit


def frame_patch_fit(source, settings):
    """How well the variant patch read on the sample's frame matches inside its blocks; None without a patch."""
    from tileset_geometry import patch_positions, sample_canvas, tile_size
    if settings["view"] == "quarter" or not settings.get("variantPatch"):
        return None
    w, h = sample_canvas(settings)
    tw, th = tile_size(settings)
    slots = list(patch_positions(settings))
    x0, y0 = min(x for x, _ in slots), min(y for _, y in slots)
    x1, y1 = max(x for x, _ in slots) + tw, max(y for _, y in slots) + th
    sx, sy = source.shape[1] / w, source.shape[0] / h
    piece = source[round(y0 * sy):round(y1 * sy), round(x0 * sx):round(x1 * sx)]
    if not (piece[..., 3] > 127).any():
        return None
    return block_mode(piece, sx, 0, sy, 0)[1]


def exterior_transparency(alpha):
    outside = ImageOps.expand(alpha, border=1)
    ImageDraw.floodfill(outside, (0, 0), 128)
    return np.asarray(outside)[1:-1, 1:-1] == 128


def tileset_source_holes(alpha, mask, inner, repairable=None, cover_shape=None, logical_alpha=None):
    """Find cutouts at source resolution, then map them to logical cells for the tile diagnostics."""
    expected = np.asarray(mask.resize(alpha.size, Image.Resampling.NEAREST)) > 0
    transparent = np.asarray(alpha) == 0
    missing = expected & transparent
    if repairable is not None:
        missing &= ~repairable
    reference = cover_shape.resize(alpha.size, Image.Resampling.NEAREST) if cover_shape is not None else None
    if not missing.any() and (reference is None or not ((np.asarray(reference) == 0) & ~transparent).any()):
        return None
    # A cut into the interior is a defect even if the channel reaches the transparent margin.
    interior = np.asarray(inner.resize(alpha.size, Image.Resampling.NEAREST)) > 0
    enclosed = transparent & ~exterior_transparency(alpha)
    defects = missing & (interior | enclosed)
    if reference is not None and enclosed.any():
        # Nearest-neighbour enlargement preserves four-connected paths. Flood the small mask
        # before enlarging it, unless shrinking would have removed a row or column.
        base = cover_shape if alpha.width >= cover_shape.width and alpha.height >= cover_shape.height else reference
        outside = np.asarray(Image.fromarray(exterior_transparency(base)).resize(alpha.size, Image.Resampling.NEAREST))
        newly_closed = enclosed & outside
        if logical_alpha is not None and newly_closed.any():
            # Leave holes that survive reduction to the editable band diagnostics.
            visible = (logical_alpha == 0) & ~exterior_transparency(Image.fromarray(logical_alpha))
            newly_closed &= ~np.asarray(Image.fromarray(visible).resize(alpha.size, Image.Resampling.NEAREST))
        defects |= newly_closed
        pockets = (np.asarray(reference) == 0) & ~outside
        if (missing & enclosed).any() and pockets.any():
            # Allow a one-source-pixel step only on a pre-existing pocket.
            contour = dilate(transparent & ~expected, connectivity=4)
            for group in connected_components(enclosed):
                cells = tuple(zip(*group))
                if pockets[cells].any() and not outside[cells].any():
                    defects[cells] &= interior[cells] | ~contour[cells]
    if not defects.any():
        return None
    w, h = mask.size
    ys, xs = np.nonzero(defects)
    cells = np.zeros((h, w), dtype=bool)
    cells[block_index(alpha.height, alpha.height / h, 0)[ys], block_index(alpha.width, alpha.width / w, 0)[xs]] = True
    return cells


def fill_tileset_edge(pixels, frame, mask, painted):
    """Fill missing edge cells with opaque samples from their own block or the nearest painted face cell."""
    holes = mask & ~painted
    if not holes.any():
        return holes
    h, w = mask.shape
    rgba = np.asarray(frame)
    by = block_index(frame.height, frame.height / h, 0)
    bx = block_index(frame.width, frame.width / w, 0)
    ys, xs = np.nonzero((rgba[..., 3] == 255) & holes[by[:, None], bx])
    ids = by[ys] * w + bx[xs]
    counts = np.bincount(ids, minlength=h * w).reshape(h, w)
    sampled = counts > 0
    for channel in range(3):
        sums = np.bincount(ids, weights=rgba[ys, xs, channel], minlength=h * w).reshape(h, w)
        pixels[sampled, channel] = np.floor(sums[sampled] / counts[sampled] + 0.5).astype(np.uint8)

    available = painted & mask
    for y, x in zip(*np.nonzero(holes & ~sampled)):
        for radius in range(1, max(w, h)):
            y0, x0 = max(0, y - radius), max(0, x - radius)
            yy, xx = np.nonzero(available[y0:y + radius + 1, x0:x + radius + 1])
            if yy.size:
                nearest = ((yy + y0 - y) ** 2 + (xx + x0 - x) ** 2).argmin()
                pixels[y, x, :3] = pixels[yy[nearest] + y0, xx[nearest] + x0, :3]
                break
    return holes


def inspect_tileset_diamond(source, settings, recovered_bounds, needs_alignment, logical_alpha,
                            restore_outside=None, cover_shape=None):
    """Check the quarter-view face, and normalize nonstandard frames with edge-only differences. logical_alpha is the
    sample read on the reference grid, for telling a misplaced picture from a hole."""
    from tileset_geometry import has_empty_lower, sample_canvas, sample_mask, sky_sample_masks

    w, h = sample_canvas(settings)
    height, width = source.shape[:2]
    exact = width % w == height % h == 0 and width // w == height // h
    if needs_alignment and exact and restore_outside is None:
        return None, None
    foreground, flat = sample_foreground(source)
    if not flat:
        return None, None
    rgba = source.copy()
    rgba[..., 3] = foreground.astype(np.uint8) * 255
    picture = Image.fromarray(rgba)
    bounds = tuple(recovered_bounds)
    full = (0, 0, width, height)
    # A matching canvas aspect already describes the original frame. Square outputs need the recovered crop.
    frames = [full] if exact and restore_outside is not None else [bounds]
    if needs_alignment and not exact and bounds != full and abs(width / w - height / h) <= min(width / w, height / h) * SQUARE_TOL:
        frames.insert(0, full)
    face = sample_mask(settings)
    # W83 E2: with 「빈 곳」 below, only the upper material must be opaque (the solid pieces and the patch); the rest of
    # the face may be clear, so it is neither a hole nor a cut edge. A hole in the upper material is still one.
    empty = has_empty_lower(settings)
    mask = face & sky_sample_masks(settings)[1] if empty else face
    cover_image = None
    if cover_shape is not None:
        mask &= cover_shape
        cover_image = Image.fromarray(cover_shape.astype(np.uint8) * 255)
    mask_image = Image.fromarray(mask.astype(np.uint8) * 255)
    one_cell_inner = np.asarray(mask_image.filter(ImageFilter.MinFilter(3))) > 0
    one_cell_budget = math.ceil(math.hypot(w / 2, h / 2))
    edges = [(ys, xs) for ys in (slice(None, h // 2), slice(h // 2, None))
             for xs in (slice(None, w // 2), slice(w // 2, None))]
    # A displaced diagonal on a fractional grid can move by two logical pixels including stair steps.
    inner_image = mask_image.filter(ImageFilter.MinFilter(5))
    inner = np.asarray(inner_image) > 0
    editable = Image.fromarray((mask & ~restore_outside).astype(np.uint8) * 255) if restore_outside is not None else None
    outer = np.asarray(Image.fromarray(face.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(5))) > 0
    failed_frame = None
    for bounds in frames:
        frame = picture.crop(bounds)
        scale = min(frame.width // w, frame.height // h)
        align = needs_alignment and scale > 0 and frame.size != (w * scale, h * scale)
        if needs_alignment and not align and editable is None:
            continue
        alpha = frame.getchannel("A")
        repairable, required = None, mask
        inner_missing = False
        if editable is not None:
            protected = np.asarray(editable.resize(frame.size, Image.Resampling.NEAREST)) > 0
            # The app restores the locked face. Follow the opening from the margin without crossing the editable face.
            locked_alpha = Image.fromarray(np.where(protected, 255, np.asarray(alpha)).astype(np.uint8))
            repairable = exterior_transparency(locked_alpha)
            required = mask & ~np.asarray(Image.fromarray(repairable).resize((w, h), Image.Resampling.NEAREST))
        if align:
            pixels = np.array(frame.resize((w, h), Image.Resampling.NEAREST))
            painted = pixels[..., 3] == 255
            if np.any(painted & ~outer):
                continue
            missing = required & ~painted
            # A raster staircase can use more cells while staying within the one-cell band.
            # Check each diagonal separately so a cut on one side cannot use another's allowance.
            excessive = np.zeros_like(mask)
            sides = []
            for edge, side in zip(edges, ("왼쪽 위", "오른쪽 위", "왼쪽 아래", "오른쪽 아래")):
                if missing[edge].sum() > one_cell_budget and np.any(missing[edge] & one_cell_inner[edge]):
                    excessive[edge] = missing[edge]
                    sides.append(side)
            if excessive.any():
                detail = (f"원본 견본의 {', '.join(sides)} 가장자리가 한 칸 넘게 비었습니다(빈 칸 {int(excessive.sum())}개). "
                          "참조의 면을 불투명하게 채워 디자인을 다시 요청하세요.")
                return None, tileset_alpha_failure(excessive, settings, detail, bounds)
            inner_missing = np.any(inner & required & ~painted)
            if inner_missing and editable is None:
                continue
        defects = tileset_source_holes(alpha, mask_image, inner_image, repairable, cover_image, logical_alpha)
        if defects is not None:
            # The holes are counted at the source's resolution: a few pixels in a cell vanish on the logical grid.
            misfit = quarter_misfit_detail(logical_alpha, settings)
            detail = misfit or (
                f"원본 견본의 면 안에 빈 곳이 있습니다(빈 곳이 있는 칸 {int(defects.sum())}개). "
                "참조의 면을 불투명하게 채워 디자인을 다시 요청하세요.")
            failed_frame = tileset_alpha_failure(defects, settings, detail, bounds, misfit is not None)
            if not inner_missing:
                return None, failed_frame
        if inner_missing:
            # Try the recovered frame too, but keep the source defect if no alignment works.
            continue
        if not align:
            return None, None
        holes = fill_tileset_edge(pixels, frame, required, painted)
        pixels[~face] = 0
        pixels[..., 3] = np.where(face & (painted | required), 255, 0) if empty or restore_outside is not None else np.asarray(mask_image)
        normalized = Image.fromarray(pixels).resize((w * scale, h * scale), Image.Resampling.NEAREST)
        return (normalized, holes, int((painted & ~mask).sum())), None
    return None, failed_frame


def quarter_misfit(alpha, settings):
    """Where the painted island and variant patch sit against the reference, in logical cells, as words; None when both
    match. Medians over rows and columns, so a hole inside a face does not read as a shift (1차 쿼터뷰: a narrower
    island drawn left of the frame failed as empty cells and was taken for an alpha problem)."""
    from tileset_geometry import canvas, sample_mask
    mask, painted = sample_mask(settings), alpha > 0
    split = canvas(settings)[0]

    def span(line):
        return np.argmax(line), len(line) - 1 - np.argmax(line[::-1])

    def long_lines(m, p):
        # Lines near the tips are a few cells long; one cell there would swing a ratio.
        widths = m.sum(1)
        return [i for i in range(m.shape[0]) if widths[i] * 2 >= widths.max() and p[i].any()]

    def shift(m, p):
        """Median offset of the line centres: the move along the lines, whatever the shape did across them."""
        offsets = [(sum(span(p[i])) - sum(span(m[i]))) / 2 for i in long_lines(m, p)]
        return round(np.median(offsets)) if offsets else None

    def size(m, p, across):
        """Painted span against the reference span, scaled to the whole shape. The move across the lines is undone
        first: a diamond moved down has its widest row lower, so rows at one height differ without any size change."""
        back = np.zeros_like(p)
        if across > 0:
            back[:-across] = p[across:]
        elif across < 0:
            back[-across:] = p[:across]
        else:
            back = p
        ratios = [(span(back[i])[1] - span(back[i])[0] + 1) / (span(m[i])[1] - span(m[i])[0] + 1) - 1
                  for i in long_lines(m, back)]
        extent = np.flatnonzero(m.any(0))
        return round(np.median(ratios) * (extent[-1] - extent[0] + 1)) if ratios else 0

    notes = []
    for name, cols in (("섬", slice(0, split)), ("오른쪽 견본", slice(split, None))):
        m, p = mask[:, cols], painted[:, cols]
        across, down = shift(m, p), shift(m.T, p.T)
        if across is None or down is None:
            continue
        wide, tall = size(m, p, down), size(m.T, p.T, across)
        words = [f"{way[move > 0]} {abs(move)}칸 밀림"
                 for move, way in ((across, ("왼쪽으로", "오른쪽으로")), (down, ("위로", "아래로"))) if abs(move) >= MISFIT_CELLS]
        words += [f"{axis} {abs(diff)}칸 {'넓음' if diff > 0 else '좁음'}"
                  for diff, axis in ((wide, "가로"), (tall, "세로")) if abs(diff) >= MISFIT_CELLS]
        if words:
            notes.append(f"{name}이 참조보다 " + ", ".join(words))
    return " · ".join(notes) or None


def quarter_counts(alpha, settings):
    from tileset_geometry import sample_mask
    mask = sample_mask(settings)
    return f"면 안 빈 칸 {int((mask & (alpha == 0)).sum())}개, 마름모 밖 색 {int((~mask & (alpha > 0)).sum())}개"


def quarter_misfit_detail(alpha, settings):
    """The quarter-view face failure as a misplaced picture with what to do instead, or None when it is not one."""
    from tileset_geometry import sample_mask
    # A picture off the frame both leaves face cells empty and paints outside; a trimmed edge or a hole only empties.
    misfit = quarter_misfit(alpha, settings) if (~sample_mask(settings) & (alpha > 0)).any() else None
    if misfit is None:
        return None
    return (f"섬이나 견본이 참조 틀과 어긋났습니다: {misfit} ({quarter_counts(alpha, settings)}). 투명도 문제가 아닙니다. "
            + MISFIT_ACTION)


def quarter_alpha_error(alpha, settings):
    from tileset_geometry import has_empty_lower, sky_sample_masks

    if has_empty_lower(settings):
        clear, solid = sky_sample_masks(settings)
        painted = int((clear & (alpha != 0)).sum())
        if painted and (alpha[solid] == 255).all():
            return "empty-painted", empty_painted_detail(painted)
    misfit = quarter_misfit_detail(alpha, settings)
    if misfit:
        return "frame-mismatch", misfit
    return ("face-empty", "견본 면에 빈 칸이 있거나 마름모 밖에 색이 있습니다. "
            f"참조의 면만 불투명하게 채워 주세요. ({quarter_counts(alpha, settings)})")


def tileset_alpha_failure(missing, settings, detail, bounds, misfit=False):
    return {"id": "alpha", "ok": False, "detail": detail, "issues": tileset_alpha_issues(missing, settings),
            "code": "frame-mismatch" if misfit else "face-empty", "picture": failure_picture(bounds, missing)}


def failure_picture(bounds, mask=None):
    """Store source PNG coordinates; a logical cell points to the centre of its original pixel block."""
    x, y, right, bottom = map(int, bounds)
    w, h = right - x, bottom - y
    cells, count = [], 0
    if mask is not None:
        sy, sx = mask.shape
        ys, xs = np.nonzero(mask)
        count = len(xs)
        # Sample the whole mask, including defects beyond its top rows.
        stride = max(1, math.ceil(count / 256))
        cells = [{"x": x + min(w - 1, int((cx + .5) * w / sx)), "y": y + min(h - 1, int((cy + .5) * h / sy))}
                 for cx, cy in zip(xs[::stride], ys[::stride])]
    return {"bounds": {"x": x, "y": y, "w": w, "h": h}, "cells": cells, "cellCount": count}


def grid_failure_picture(source, grid):
    h, w = source.shape[:2]
    bounds = grid.get("sourceBounds", [0, 0, w, h])
    if grid["code"] != "grid-mixed":
        return failure_picture(bounds)
    x, y, right, bottom = bounds
    sx, sy = grid["blockSize"]
    crop = source[y:bottom, x:right].copy()
    # The grid's framed read removes a flat margin before inspecting the pixels.
    if bounds != [0, 0, w, h] and (source[..., 3] > 127).all():
        foreground, _ = sample_foreground(source)
        crop[~foreground[y:bottom, x:right]] = 0
    return failure_picture(bounds, mixed_blocks(crop, sx, sy))



def tileset_alpha_issues(missing, settings):
    from tileset_geometry import RULES, island_size, mask_at, position, tile_mask, tile_size

    w, h = tile_size(settings)
    cols, rows = island_size(settings)
    tile = tile_mask(settings)
    indexes = {mask: i for i, mask in enumerate(RULES["layouts"][str(settings["layout"])])}
    affected = set()
    for y in range(rows):
        for x in range(cols):
            px, py = position(settings, x, y)
            if np.any(tile & missing[py:py + h, px:px + w]):
                affected.add(indexes.get(mask_at(settings["layout"], x, y), -1))
    return [{"tile": index} for index in sorted(affected)]


def material_tile_window(fig, settings):
    """game-workbench `material_pixels` without `--offset`: the tile window with the lowest seam score (blank corners
    skipped), or the picture itself when it already is one tile or a row of the variants."""
    size = settings["tileSize"]
    h, w = fig.shape[:2]
    if h == size and w in (size, size * settings["variants"]):
        return np.s_[:, :], None
    if h < size or w < size:
        return None, "재질 무늬가 한 칸보다 작습니다. 디자인을 다시 요청하세요."
    target = contrast(fig)
    candidates = [np.s_[y:y + size, x:x + size] for y in range(h - size + 1) for x in range(w - size + 1)]
    # A blank corner is not representative of a textured swatch, even with a perfect wrap score.
    detailed = [window for window in candidates if contrast(fig[window]) >= target * 0.5]

    def score(window):
        tile = fig[window]
        seam = max(edge["score"] for edge in seam_scores(tile, settings["repeat"]))
        return round(seam, 6), abs(contrast(tile) - target)

    return min(detailed or candidates, key=score), None


def palette_picture(kind, image, settings):
    """M44: the part of the design 02 keeps, for the suggested palette: a tileset's sample faces after the margin is
    cut, so a margin or gap colour takes no palette place. Other kinds, or a sample 02 cannot read, give the image."""
    if kind != "tileset":
        return image
    from tileset_geometry import sample_mask
    source = image.copy()
    source[..., 3] = np.where(source[..., 3] >= ALPHA, 255, 0)
    logical, _ = tileset_grid(source, settings)
    faces = sample_mask(settings)
    if logical.shape[:2] != faces.shape:
        return image
    kept = logical.copy()
    kept[~faces] = 0
    return kept if (kept[..., 3] >= ALPHA).any() else image


def edge_fit_message(detail):
    return detail.split(". ", 1)[0].rstrip(".") + ". " + EDGE_FIT_ACTION


def empty_lower_band(placed, island, band):
    """Flag isolated marks anywhere in the band and find newly enclosed transparent regions."""
    opaque = placed[..., 3] == 255
    locked_material = dilate(opaque & ~band, connectivity=8)
    empty_side = island[..., 3] == 0
    specks = np.zeros_like(band)
    for group in connected_components(opaque & band, connectivity=8):
        if len(group) > EMPTY_BAND_SPECK_SIZE:
            continue
        cells = tuple(zip(*group))
        if not locked_material[cells].any():
            specks[cells] = True

    alpha = placed[..., 3]
    enclosed = (alpha == 0) & ~exterior_transparency(Image.fromarray(alpha))
    # Keep regions already enclosed by the reference, including ones joined to empty space outside the band.
    reference_alpha = island[..., 3]
    reference_exterior = exterior_transparency(Image.fromarray(reference_alpha))
    reference_enclosed = empty_side & ~reference_exterior
    protected_empty = reference_enclosed & ~band
    for group in connected_components(enclosed):
        cells = tuple(zip(*group))
        if protected_empty[cells].any() or reference_enclosed[cells].all():
            # A pocket can merge with a newly sealed channel. Only the channel was open before.
            enclosed[cells] = reference_exterior[cells]
    return specks, enclosed


def fit(kind, source, settings, colors, keep=None, logical_size=None, native_tile_grid=False):
    """The material and tileset branches of game-workbench `convert` (wall: kinds_wall.normalize).

    `keep` (M54): (island, band, sides) of a tileset joined from two materials. Outside the band the island's opaque
    pixels go back in, and the boundary snap tells the materials apart by `sides` (`kinds_tileset.material_sides`) and
    changes only the band, so plain tiles and tile edges stay the materials'; "restored" marks the pixels that changed.

    `logical_size` (W58): a material's 그림 칸 크기 picked in 02, {"width", "height"}; see `material_grid`.

    Returns {"grid", "logical", "failure"} and, without a failure, {"placed", "design", "checks", "ok", "message", "cause"},
    where "design" contains the pre-palette samples aligned with "placed",
    plus "swatch" for a material whose restored swatch is at least 2×2 tiles (the 02 reference layer `swatch`) and
    "snapped" for a tileset: the pixels its boundary snap changed (M44, `kinds_tileset.snap_island`).
    Checks are game-workbench rows ({"id", "ok", "detail"}); stage.py turns them into aixel check rows.
    """
    if kind == "wall":
        from kinds_wall import normalize
        return normalize(source, settings, colors)
    material, tileset = kind == "material", kind == "tileset"
    # image_gen leaves 252-253 on opaque pixels: the same threshold as the grid, so only real holes stay empty.
    source = source.copy()
    source[..., 3] = np.where(source[..., 3] >= ALPHA, 255, 0)
    logical, grid = tileset_grid(source, settings, native_tile_grid) if tileset else material_grid(source, settings, logical_size)
    postprocess = alpha_failure = None
    joined_edge = tileset and keep is not None and settings.get("edge")
    quarter_edge = joined_edge and settings["view"] == "quarter"
    if tileset and settings["view"] == "quarter" and grid["ok"]:
        from tileset_geometry import alpha_check, has_empty_lower
        needs_alignment = not alpha_check(logical, settings)["ok"]
        has_reference = quarter_edge and logical.shape == keep[0].shape
        cover = has_reference and has_empty_lower(settings)
        cover_shape = keep[0][..., 3] == 255 if cover else None
        restore_outside = ~keep[1] if has_reference and not cover else None
        postprocess, alpha_failure = inspect_tileset_diamond(
            source, settings, grid["sourceBounds"], needs_alignment, logical[..., 3], restore_outside, cover_shape)
        if postprocess:
            logical, grid = tileset_grid(np.asarray(postprocess[0]), settings)
    result = {"grid": grid, "logical": logical, "paletteSource": logical, "failure": None}

    def failed(message, cause, checks=(), next_step=None, code=None, picture=None):
        return {**result, "failure": {"message": message, "cause": cause, "checks": list(checks), "code": code, "picture": picture,
                                      **({"next": next_step} if next_step else {})}}

    original_bounds = grid["sourceBounds"] if not postprocess and tileset else None
    if tileset and not grid["ok"]:
        detail = grid["problem"] or "견본의 칸 수가 참조와 다릅니다. 참조 섬 전체를 그려 디자인을 다시 요청하세요."
        if quarter_edge:
            detail = edge_fit_message(detail)
        return failed(detail, "design", [{"id": "grid", "ok": False, "detail": detail}],
                      next_step=EDGE_FIT_ACTION if quarter_edge else None, code=grid["code"], picture=grid_failure_picture(source, grid) if not postprocess else None)
    if alpha_failure is not None:
        if quarter_edge:
            alpha_failure["detail"] = edge_fit_message(alpha_failure["detail"])
        return failed(alpha_failure["detail"], "design", [alpha_failure],
                      next_step=EDGE_FIT_ACTION if quarter_edge else None, code=alpha_failure["code"], picture=alpha_failure["picture"])
    if material and not grid["ok"]:
        return failed(grid["problem"], "design", [{"id": "grid", "ok": False, "detail": grid["problem"]}],
                      "픽셀 단계의 「그림 칸 크기」에서 크기를 골라 다시 실행하거나, 디자인 단계에서 다른 시안을 골라 주세요.",
                      grid["code"], grid_failure_picture(source, grid))
    fig = to_palette(logical, colors)
    design = logical
    if postprocess:
        _, filled, clipped = postprocess
        design = np.where(filled[..., None], 0, design)
    if material:
        requested = settings["tileSize"] * 2
        width, height = grid["logicalSize"]
        if width == height and width > requested:
            fig, design = reduce_material_sample(fig, design, requested)
            result["logical"] = fig
            grid.update(logicalSize=[requested, requested], drawnSize=[width, height],
                        notice=f"고른 그림 칸 크기 {width}×{height}칸에서 {requested}×{requested}칸으로 줄였습니다" if logical_size
                        else f"견본이 {width}×{height}칸으로 그려져 {requested}×{requested}칸으로 줄였습니다")
        window, problem = material_tile_window(fig, settings)
        if problem:
            return failed(problem, "design")
        placed, design = fig[window].copy(), design[window]
        shape_check = material_fits(placed, settings)
        size = settings["tileSize"]
        if placed.shape[:2] == (size, size) and min(fig.shape[:2]) >= size * 2:
            result["swatch"] = fig
    else:
        from tileset_geometry import fits_check as tileset_fits, has_empty_lower, sample_mask
        placed, shape_check = fig, tileset_fits(fig, settings)
        if keep is not None and placed.shape == keep[0].shape:
            island, band, _ = keep
            # W83 E2: every pixel outside the band is the island's again, a clear one too (a colour drawn where the
            # island is empty goes); two clear pixels are the same whatever their colour.
            outside = ~band
            clear = (placed[..., 3] == 0) & (island[..., 3] == 0)
            result["restored"] = outside & (placed != island).any(-1) & ~clear
            placed = placed.copy()
            placed[outside] = island[outside]
            design = design.copy()
            design[outside] = 0
            if joined_edge and has_empty_lower(settings):
                result["specks"], holes = empty_lower_band(placed, island, band)
                result["bandHoles"] = holes & sample_mask(settings)
    semi = int(((placed[..., 3] > 0) & (placed[..., 3] < 255)).sum())
    tile_alpha, alpha_detail = True, "빈 곳 없이 불투명하게 채움" if material else f"반투명 픽셀 {semi}개"
    alpha_code = "face-empty"
    if tileset:
        from tileset_geometry import alpha_check
        alpha = alpha_check(placed, settings)
        tile_alpha, alpha_detail = alpha["ok"], alpha["detail"]
        if not alpha["ok"]:
            if settings["view"] == "quarter":
                alpha_code, alpha_detail = quarter_alpha_error(placed[..., 3], settings)
            else:
                alpha_code = flat_alpha_code(placed[..., 3], settings)
                alpha_detail = flat_alpha_detail(placed[..., 3], settings)
        elif result.get("bandHoles") is not None and result["bandHoles"].any():
            tile_alpha = False
            alpha_detail = f"위 재질 경계에 닫힌 구멍이 있습니다(빈 픽셀 {int(result['bandHoles'].sum())}개)"
        elif postprocess:
            alpha_detail += f" (가장자리 {int(filled.sum())}칸 채움, {clipped}칸 잘라냄)"
    if tileset and tile_alpha and shape_check["ok"]:
        from kinds_tileset import snap_island
        joined = keep is not None and placed.shape == keep[0].shape
        placed, result["snapped"] = snap_island(placed, settings, *((keep[2], keep[1]) if joined else ()))
    sb = grid["blockSize"]
    grid_detail = grid.get("notice") if material and "notice" in grid else f"격자 {sb[0]}×{sb[1]}px, 맞음 {grid['fitScore']}"
    bad = off_palette(placed, colors)
    checks = [
        {"id": "palette", "ok": bad == 0, "detail": f"팔레트 밖 색 {bad}개"},
        {"id": "alpha", "ok": bool((placed[..., 3] == 255).all() and (source[..., 3] == 255).all()) if material else tile_alpha,
         "detail": alpha_detail},
        shape_check,
        {"id": "grid", "ok": grid["ok"], "detail": grid_detail},
    ]
    ok = all(c["ok"] for c in checks)
    message = cause = code = picture = None
    if not ok:
        first = next(c["detail"] for c in checks if not c["ok"]) if tileset else "검사를 통과하지 못했습니다."
        message = edge_fit_message(first) if quarter_edge else first + ("" if first.endswith(MISFIT_ACTION) else " 디자인을 다시 요청하세요.")
        if quarter_edge:
            result["next"] = EDGE_FIT_ACTION
        bad_ids = {c["id"] for c in checks if not c["ok"]}
        # A material or tileset sample has its size from the design's grid: its fits failing is the design's.
        cause = "design" if bad_ids & {"grid", "alpha", "fits"} else "tool"
        if tileset and not tile_alpha:
            from tileset_geometry import alpha_marks
            code = alpha_code
            if original_bounds:
                marks, _ = alpha_marks(placed, settings)
                if result.get("bandHoles") is not None and marks is not None:
                    marks |= result["bandHoles"]
                picture = failure_picture(original_bounds, marks)
        elif material and "alpha" in bad_ids:
            h, w = source.shape[:2]
            code = "face-empty"
            picture = failure_picture([0, 0, w, h], source[..., 3] == 0)
    return {**result, "placed": placed, "design": design, "checks": checks, "ok": ok, "message": message, "cause": cause, "code": code, "picture": picture}


LABELS = {
    "fits": "크기", "palette": "팔레트", "alpha": "투명 칸", "grid": "칸 맞춤", "variants": "변형 차이",
    "edges": "가장자리", "seams": "이음새", "selfSeams": "반복 이음새", "mixedSeams": "섞은 이음새",
    "swatchVariants": "견본 변형", "masks": "마스크", "neighbours": "이웃 경계", "size": "크기", "weights": "변형 비율",
    "variants-upper": "위 변형", "variants-lower": "아래 변형",
}
SEAM_CHECKS = {"seams", "selfSeams", "mixedSeams"}


def wants_check(skips, check_id):
    return skips is None or skips.wants(check_id, LABELS[check_id], "block")


def as_check(row, amount=None, *, notice=False):
    """A game-workbench check row (`id`, `ok`, `detail`, `severity`) as an aixel StageCheck. Seam warnings are notices."""
    from stage import check
    warning = notice or (row["id"] in SEAM_CHECKS and row.get("severity") == "warning")
    ok = row["ok"] and not warning
    return check(row["id"], LABELS.get(row["id"], row["id"]), ok, row["detail"],
                 amount or ("맞음" if ok else "알림" if warning else "확인 필요"), level="notice" if warning else "block")
