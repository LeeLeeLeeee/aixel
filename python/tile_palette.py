"""Compare the same logical pixels with the run's palette, and propose colors from the drawing."""
import numpy as np
from PIL import Image

import pixel


def hex_color(rgb):
    return "#{:02x}{:02x}{:02x}".format(*rgb)


def map_rgb(rgb, colors):
    samples = np.full((len(rgb), 1, 4), 255, np.uint8)
    samples[:, 0, :3] = rgb
    return pixel.to_palette(samples, colors)[:, 0, :3]


def preview(source, base, colors, keep, run_dir):
    visible = source[..., 3] >= pixel.ALPHA
    outside = None
    if keep is not None and source.shape == keep[0].shape:
        island, band, _ = keep
        outside = ~band & (island[..., 3] == 255)
        visible &= ~outside
    rgb, inverse, counts = np.unique(source[visible, :3], axis=0, return_inverse=True, return_counts=True)
    mapped = map_rgb(rgb, base)
    lab = pixel.oklab(rgb)
    distance = np.linalg.norm(lab - pixel.oklab(mapped), axis=1)
    prominent = distance >= .08
    minimum = max(4, int(np.ceil(counts.sum() * .005)))
    changes = []
    changed_groups = []
    for target in np.unique(mapped[prominent], axis=0):
        group = np.flatnonzero(prominent & (mapped == target).all(axis=1))
        cells = int(counts[group].sum())
        if cells >= minimum:
            representative = group[np.argmax(counts[group] * distance[group])]
            changes.append({"source": hex_color(rgb[representative]), "target": hex_color(target), "cells": cells})
            changed_groups.append(group)
    changes.sort(key=lambda change: -change["cells"])

    suggestions = []
    if changed_groups:
        candidates = np.concatenate(changed_groups)
        residual = distance[candidates]
        for _ in range(min(6, 64 - len(base))):
            choice = int(np.argmax(counts[candidates] * residual))
            if residual[choice] < .04:
                break
            idx = candidates[choice]
            suggestions.append(hex_color(rgb[idx]))
            residual = np.minimum(residual, np.linalg.norm(lab[candidates] - lab[idx], axis=1))

    before = source.copy()
    after = np.zeros_like(before)
    after[visible, :3] = (mapped if colors == base else map_rgb(rgb, colors))[inverse]
    after[visible, 3] = 255
    if outside is not None:
        before[outside] = island[outside]
        after[outside] = island[outside]
    Image.fromarray(before).save(run_dir / "before.png")
    Image.fromarray(after).save(run_dir / "after.png")
    height, width = before.shape[:2]
    return {"width": width, "height": height, "palette": base, "changes": changes[:6], "suggestions": suggestions}
