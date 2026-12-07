"""Canvas-edge geometry and light presets from game-workbench."""
from math import ceil

LIGHT_RULES = {
    "lightColors": {"warm": "#ffc773", "white": "#ffffff"},
    "lightRanges": {"small": 64, "medium": 96, "large": 128},
}


def prop_light(light, at):
    """What prop.json stores for a prop that gives off light (roomLightRules.json, same as prop.ts propLight)."""
    radius = light["range"]
    if isinstance(radius, str):
        radius = LIGHT_RULES["lightRanges"][radius]
    return {"color": LIGHT_RULES["lightColors"][light["color"]], "radius": radius, "at": list(at)}


def default_light_at(img):
    """Where a light prop shines from (an RGBA array): the middle of its flame-coloured pixels (bright yellow or orange),
    or of its brightest opaque pixels when it has none (a white lamp glass). Pale wax or a white shade is as bright as a
    flame but not warm. Only the brightest warm colours count so a brass stand does not pull the point down."""
    height, width = img.shape[:2]
    ys, xs = (img[:, :, 3] == 255).nonzero()
    if not len(xs):
        return [width // 2, height // 2]
    rgb = img[ys, xs, :3].astype(int)
    level = rgb @ [2126, 7152, 722]
    warm = (rgb[:, 0] >= 180) & (rgb[:, 0] - rgb[:, 2] >= 60) & (level >= level.max() * 0.6)
    chosen = warm & (level >= level[warm].max() * 0.95) if warm.any() else level >= level.max() * 0.9
    # Canvas-edge coordinates: the centre of pixel x is x + 0.5, kept as the nearest edge at or above it.
    return [int(xs[chosen].mean() + 0.5), int(ys[chosen].mean() + 0.5)]


def canvas(prop):
    w, h = prop["footprint"]
    tile = prop["tileSize"]
    if prop.get("view") == "quarter":
        return ceil((w + h) * tile / 2), ceil((w + h) * tile / 4 + prop["heightAllowance"] * tile)
    return w * tile, (h + prop["heightAllowance"]) * tile


def diamond(prop):
    """Canvas-edge vertices; new quarter props use tile/2, old props retain their fitted guide."""
    width, height = canvas(prop)
    cols, rows = prop["footprint"]
    unit = prop["tileSize"] / 2 if prop.get("view") == "quarter" else min(
        (width - 2) / (cols + rows), (rows * prop["tileSize"] - 2) * 2 / (cols + rows))
    bottom = height if prop.get("view") == "quarter" else height - 1
    x = (width - (cols + rows) * unit) / 2 + rows * unit
    y = bottom - (cols + rows) * unit / 2
    return [[x, y], [x + cols * unit, y + cols * unit / 2],
            [x + (cols - rows) * unit, bottom], [x - rows * unit, y + rows * unit / 2]]


def default_placement(prop):
    w, h = canvas(prop)
    top = prop["heightAllowance"] * prop["tileSize"]
    return {"footprint": prop["footprint"], "tileSize": prop["tileSize"], "anchor": [w // 2, h],
            "collision": {"x": 0, "y": top, "width": w, "height": h - top}}


def valid_anchor(prop, point):
    w, h = canvas(prop)
    return (isinstance(point, (list, tuple)) and len(point) == 2 and all(type(v) is int for v in point)
            and 0 <= point[0] <= w and 0 <= point[1] <= h)


def valid_collision(prop, box):
    w, h = canvas(prop)
    return (isinstance(box, dict) and set(box) == {"x", "y", "width", "height"}
            and all(type(v) is int for v in box.values()) and box["width"] >= 1 and box["height"] >= 1
            and box["x"] >= 0 and box["y"] >= prop["heightAllowance"] * prop["tileSize"]
            and box["x"] + box["width"] <= w and box["y"] + box["height"] <= h)
