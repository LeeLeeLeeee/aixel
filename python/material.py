"""Group palette colours by hue for the cleanup passes."""
from collections import Counter

import numpy as np

from colour.colormath import oklab, rgbs

GREY_C = 0.04
HUE_GAP = 20


def by_colour(colors, names=None):
    """{(r, g, b): material} for every palette colour; names = {#rrggbb: gpl name}."""
    names = names or {}
    rgb = [tuple(int(v) for v in c) for c in rgbs(colors)]
    out = {c: names[h.lower()].split(".")[0] for h, c in zip(colors, rgb) if names.get(h.lower())}
    groups = Counter(out.values())
    if len(groups) < 2 or max(groups.values()) < 2:     # one name per colour, or one name for all: not materials
        out = {}
    rest = [c for c in rgb if c not in out]
    if not rest:
        return out
    lab = oklab(np.array(rest, float))
    chroma = np.hypot(lab[:, 1], lab[:, 2])
    hue = np.degrees(np.arctan2(lab[:, 2], lab[:, 1])) % 360
    hues = sorted((hue[i], i) for i in range(len(rest)) if chroma[i] >= GREY_C)
    group, groups = 0, {}
    for k, (h, i) in enumerate(hues):
        if k and h - hues[k - 1][0] > HUE_GAP:
            group += 1
        groups[i] = group
    if len(hues) > 1 and hues[0][0] + 360 - hues[-1][0] <= HUE_GAP:   # the hue circle closes between the ends
        groups = {i: 0 if g == group else g for i, g in groups.items()}
    for i, c in enumerate(rest):
        out[c] = f"hue{groups[i]}" if i in groups else "grey"
    return out
