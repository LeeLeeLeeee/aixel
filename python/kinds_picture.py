"""Pixel placement for pictures without a character height."""
import numpy as np
from PIL import Image

import pixel


def bounds(image):
    ys, xs = np.nonzero(image[..., 3] >= pixel.ALPHA)
    return (xs.min(), ys.min(), xs.max() + 1, ys.max() + 1) if len(xs) else None


def place(image, width, height, fit, *, scale=1):
    """Centre inside the transparent ring, or ground a prop on its bottom row."""
    box = bounds(image)
    if box is None:
        raise ValueError("그림에 불투명한 칸이 없습니다.")
    left, top, right, bottom = box
    crop = image[top:bottom, left:right]
    h, w = crop.shape[:2]
    available_height = height - (1 if fit == "floor" else 2)
    ratio = min(scale, (width - 2) / w, available_height / h)
    if ratio <= 0:
        raise ValueError("캔버스에 투명 여백을 두고 그림을 넣을 수 없습니다.")
    if ratio < 1:
        w, h = max(1, round(w * ratio)), max(1, round(h * ratio))
        crop = np.asarray(Image.fromarray(crop).resize((w, h), Image.Resampling.NEAREST))
        box = bounds(crop)
        if box is None:
            raise ValueError("캔버스에 맞춰 줄인 그림이 비었습니다.")
        left, top, right, bottom = box
        crop = crop[top:bottom, left:right]
    return place_crop(crop, width, height, fit)


def place_crop(crop, width, height, fit):
    h, w = crop.shape[:2]
    x = (width - w) // 2
    y = height - h if fit == "floor" else (height - h) // 2
    result = np.zeros((height, width, 4), np.uint8)
    result[y:y + h, x:x + w] = crop
    return result


def trim(image, keep_specks=False):
    """Crop to opaque cells, keeping isolated sparks when requested."""
    image = np.where((image[..., 3] >= pixel.ALPHA)[..., None], image, 0)
    if not keep_specks:
        image = pixel.drop_specks(image)
    ys, xs = np.nonzero(image[..., 3])
    return image[ys.min():ys.max() + 1, xs.min():xs.max() + 1] if len(xs) else None


def area_sample(figure, width, height, *, keep_specks=False):
    """Reduce resolution. Fit effects directly so row thinning cannot remove sparks."""
    h, w = figure.shape[:2]
    ratio = min(width / w, height / h)
    if not keep_specks:
        ratio *= 1 + pixel.FIT_MAX
    if ratio >= 1:
        return figure
    cols, rows = max(1, round(w * ratio)), max(1, round(h * ratio))
    sampled, _ = pixel.block_mode(figure, w / cols, 0, h / rows, 0)
    if keep_specks:
        # Give a dropped component one cell where it has the most source coverage.
        bx, by = pixel.block_index(w, w / cols, 0), pixel.block_index(h, h / rows, 0)
        cells = sampled.reshape(-1, 4)
        for piece in pixel.components(figure[..., 3] >= pixel.ALPHA):
            y, x = np.asarray(piece).T
            bins = by[y] * cols + bx[x]
            if cells[bins, 3].any():
                continue
            unique, first, counts = np.unique(bins, return_index=True, return_counts=True)
            best = counts.argmax()
            index = first[best]
            cells[unique[best], :3] = figure[y[index], x[index], :3]
            cells[unique[best], 3] = 255
    return sampled


def place_design(figure, design, width, height, fit, line, keep_specks=False):
    """Thin excess rows and columns, then centre or ground without enlarging."""
    limit_w = width - 2
    limit_h = height - (1 if fit == "floor" else 2)
    if min(limit_w, limit_h) <= 0:
        raise ValueError("캔버스에 투명 여백을 두고 그림을 넣을 수 없습니다.")
    # The first RGBA decides which cells to keep. The same cuts carry the source RGBA along.
    crop = trim(np.concatenate((figure, design), axis=-1), keep_specks)
    while crop is not None:
        h, w = crop.shape[:2]
        if w <= limit_w and h <= limit_h:
            return place_crop(crop[..., :4], width, height, fit), place_crop(crop[..., 4:], width, height, fit)
        sideways = w / limit_w >= h / limit_h
        upright = crop.transpose(1, 0, 2) if sideways else crop
        # Keep the outer rows while removing only non-adjacent rows in each pass.
        target = max(limit_w if sideways else limit_h, upright.shape[0] // 2 + 1)
        if target >= upright.shape[0]:
            break
        thinned = pixel.shrink(upright, target, line, keep_width=True, keep_specks=keep_specks)
        crop = trim(thinned.transpose(1, 0, 2) if sideways else thinned, keep_specks)
    raise ValueError("캔버스에 맞춰 줄인 그림이 비었습니다.")
