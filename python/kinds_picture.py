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
        if bounds(crop) is None:
            raise ValueError("캔버스에 맞춰 줄인 그림이 비었습니다.")
        left, top, right, bottom = bounds(crop)
        crop = crop[top:bottom, left:right]
        h, w = crop.shape[:2]
    x = (width - w) // 2
    y = height - h if fit == "floor" else (height - h) // 2
    result = np.zeros((height, width, 4), np.uint8)
    result[y:y + h, x:x + w] = crop
    return result
