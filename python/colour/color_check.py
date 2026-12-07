"""Colour masks for outline blocks and isolated pixels."""
import numpy as np

ISOLATED_WARN = 8
DUP_WARN = 4.5


def outline_blocks(outline):
    """B6: a boolean mask marking the top-left cell of each 2x2 outline block."""
    return outline[:-1, :-1] & outline[1:, :-1] & outline[:-1, 1:] & outline[1:, 1:]


def isolated_pixels(arr, op, outline):
    """B7: opaque cells (op) whose 8 neighbours all have another value of arr (outside counts as other), outline cells
    aside. arr uses one palette index per colour."""
    k = np.pad(np.where(op, arr, -1), 1, constant_values=-2)
    h, w = arr.shape
    same = np.zeros(arr.shape, dtype=bool)
    for dy in (0, 1, 2):
        for dx in (0, 1, 2):
            if dy != 1 or dx != 1:
                same |= k[dy:dy + h, dx:dx + w] == arr
    return op & ~same & (arr != outline)
