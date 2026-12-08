"""Read a 2D stage's PNG inputs and write only that run's PNG results."""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw


def rgba(path):
    with Image.open(path) as image:
        return np.asarray(image.convert("RGBA"))


def seeded(image, marks, tolerance=24):
    """Grow each marked pixel into the 4-connected area whose RGBA is within tolerance of that pixel."""
    area = np.zeros(marks.shape, dtype=bool)
    channels = image.astype(np.int16)
    for y, x in zip(*np.nonzero(marks)):
        if area[y, x]:
            continue
        similar = np.abs(channels - channels[y, x]).max(axis=2) <= tolerance
        region = Image.fromarray(similar.astype(np.uint8)).copy()
        ImageDraw.floodfill(region, (int(x), int(y)), 2)
        area |= np.asarray(region) == 2
    return area


def remove_background(spec):
    image = rgba(spec["composite"])
    opacity = image[:, :, 3]
    height, width = opacity.shape
    erase = np.zeros_like(opacity)
    matte = None
    if spec["mode"] == "auto":
        border = [image[0]]
        if height > 1:
            border.append(image[-1])
        border.append(image[1:-1, 0])
        if width > 1:
            border.append(image[1:-1, -1])
        border = np.concatenate(border)
        opaque = border[border[:, 3] == 255, :3]
        if len(opaque):
            colors, counts = np.unique(opaque, axis=0, return_counts=True)
            color = colors[counts.argmax()]
            matte = color.tolist()
            delta = np.abs(image[:, :, :3].astype(np.int16) - color).max(axis=2)
            tolerance = 24
            eligible = (delta <= tolerance) | (opacity == 0)
            region = Image.fromarray(np.pad(eligible.astype(np.uint8), 1, constant_values=1)).copy()
            ImageDraw.floodfill(region, (0, 0), 2)
            connected = np.asarray(region)[1:-1, 1:-1] == 2
            background = connected & (opacity > 0)
            erase[background] = 255
            # Feather only the one-pixel boundary beside the removed background.
            padded = np.pad(background, 1)
            beside_background = padded[:-2, 1:-1] | padded[2:, 1:-1] | padded[1:-1, :-2] | padded[1:-1, 2:]
            edge = beside_background & ~connected & (delta < 2 * tolerance)
            erase[edge] = (255 * (2 * tolerance - delta[edge]) / tolerance).round()
        if "erase" in spec:
            erase[seeded(image, rgba(spec["erase"])[:, :, 3] == 255) & (opacity > 0)] = 255
        if "keep" in spec:
            erase[seeded(image, rgba(spec["keep"])[:, :, 3] == 255)] = 0
    mask = np.zeros_like(image)
    mask[:, :, 3] = erase
    Image.fromarray(mask).save("out/erase.png")
    return {"kind": "remove-background", "erase": "out/erase.png", "matte": matte}


def resize_axis(channels, size, axis):
    channels = np.moveaxis(channels, axis, 0)
    old = len(channels)
    if old == size:
        return np.moveaxis(channels, 0, axis)
    if size < old:
        edges = np.linspace(0, old, size + 1)
        indices = edges.astype(int)
        weights = (edges - indices)[:, None, None]
        prefix = np.concatenate([np.zeros_like(channels[:1]), np.cumsum(channels, axis=0)])
        integral = prefix[indices] + weights * channels[np.minimum(indices, old - 1)]
        result = np.diff(integral, axis=0) / (old / size)
    else:
        centers = np.clip((np.arange(size) + 0.5) * old / size - 0.5, 0, old - 1)
        indices = centers.astype(int)
        weights = (centers - indices)[:, None, None]
        result = channels[indices] * (1 - weights) + channels[np.minimum(indices + 1, old - 1)] * weights
    return np.moveaxis(result, 0, axis)


def resize(image, width, height):
    channels = image.astype(np.float64)
    channels[:, :, :3] *= channels[:, :, 3:] / 255
    channels = resize_axis(resize_axis(channels, width, 1), height, 0)
    alpha = channels[:, :, 3:]
    np.divide(channels[:, :, :3] * 255, alpha, out=channels[:, :, :3], where=alpha > 0)
    result = channels.round().clip(0, 255).astype(np.uint8)
    result[result[:, :, 3] == 0] = 0
    return result


def fit(spec):
    width, height = (spec["canvas"][key] for key in ("width", "height"))
    x, y, w, h = (spec["destination"][key] for key in ("x", "y", "width", "height"))
    layers = []
    for i, layer in enumerate(spec["layers"]):
        scaled = Image.fromarray(resize(rgba(layer["file"]), w, h))
        if (x < 0 or y < 0 or x + w > width or y + h > height):
            # The caller inspects the alpha actually cut off, including on hidden layers.
            scaled.save(f"out/scaled-{i}.png")
        target = Image.new("RGBA", (width, height))
        target.paste(scaled, (x, y))
        path = f"out/layer-{i}.png"
        target.save(path)
        layers.append({"id": layer["id"], "file": path})
    return {"kind": "fit", "layers": layers}


def main():
    try:
        spec = json.loads(Path("input.json").read_text())
        execute = {"remove-background": remove_background, "fit": fit}[spec["kind"]]
        Path("out/result.json").write_text(json.dumps(execute(spec)))
    except (OSError, ValueError, KeyError) as error:
        sys.exit(str(error))


if __name__ == "__main__":
    main()
