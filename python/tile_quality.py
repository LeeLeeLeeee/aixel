"""Localized, advisory pixel checks for repeat surfaces and wall faces."""
import numpy as np

from wall_geometry import piece_height, piece_regions, slots


def luminance(image):
    return image[..., :3].astype(np.int32) @ np.array([54, 183, 19]) / 256


def repeat_marks(image):
    light = luminance(image)
    solid = image[..., 3] == 255
    yx = np.s_[1:-1, 1:-1]
    center = light[yx]
    near = np.stack([light[y:y + center.shape[0], x:x + center.shape[1]]
                     for y in range(3) for x in range(3) if (y, x) != (1, 1)])
    opaque = np.stack([solid[y:y + center.shape[0], x:x + center.shape[1]]
                       for y in range(3) for x in range(3)])
    marked = np.zeros_like(solid)
    # Compact high-contrast specks become conspicuous when this picture repeats.
    marked[yx] = (opaque.all(axis=0) & ((center - near.max(axis=0) >= 24) | (near.min(axis=0) - center >= 24)))
    return marked


def overlapping_lines(image, settings):
    light = luminance(image)
    solid = image[..., 3] == 255
    marks = np.zeros_like(solid)
    repeat = settings.get("repeat", "both")
    # A dark line on both copies of the join makes a doubled stroke. Ignore a few isolated dark cells.
    for values, visible, out, enabled in ((light, solid, marks, repeat in ("both", "horizontal")),
                                          (light.T, solid.T, marks.T, repeat in ("both", "vertical"))):
        if not enabled or values.shape[1] < 4:
            continue
        dark = (visible[:, :2].all(axis=1) & visible[:, -2:].all(axis=1)
                & (values[:, 1] - values[:, 0] >= 8) & (values[:, -2] - values[:, -1] >= 8))
        streak = dark & (np.r_[False, dark[:-1]] | np.r_[dark[1:], False])
        out[streak, 0] = True
        out[streak, -1] = True
    return marks


def wall_brightness(image, settings):
    size, height = settings["tileSize"], piece_height(settings)
    _, boxes = slots(settings)
    regions = [piece_regions(settings, i) for i in range(len(boxes))]
    pieces = [image[y:y + height, x:x + size] for x, y in boxes]
    marks = np.zeros(image.shape[:2], bool)
    for faces in zip(*regions):
        shades = []
        for piece, face in zip(pieces, faces):
            valid = face & (piece[..., 3] == 255)
            shades.append(float(np.median(luminance(piece)[valid])) if valid.any() else np.nan)
        if np.isnan(shades).all():
            continue
        baseline = np.nanmedian(shades)
        for (x, y), shade, face in zip(boxes, shades, faces):
            if abs(shade - baseline) >= 5:
                marks[y:y + height, x:x + size] |= face
    return marks
