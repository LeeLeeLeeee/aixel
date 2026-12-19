"""One scale and palette per picture, one grid phase per cut."""
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image

import pixel
import stage


def box_slice(box, shape):
    h, w = shape[:2]
    return np.s_[round(h * box["y"]):round(h * (box["y"] + box["height"])),
                 round(w * box["x"]):round(w * (box["x"] + box["width"]))]


def samples(image, quantiles):
    rgb = image[image[..., 3] >= pixel.ALPHA, :3]
    if not len(rgb):
        return []
    order = np.argsort(pixel.oklab(rgb)[:, 0], kind="stable")
    return list(dict.fromkeys("#%02x%02x%02x" % tuple(rgb[order[round(q * (len(rgb)-1))]]) for q in quantiles))


def extract(source, tones, limit, rules):
    if not tones:
        return stage.suggested_palette(source, limit)
    important = [color for i in range(len(rules["tones"])) for colors in tones.values() for color in colors[i:i+1]]
    colors = list(dict.fromkeys(important))[:round(limit * rules["featureShare"])]
    highlights = samples(source, rules["highlights"])
    slots = limit - len(colors) - len(highlights)
    general = stage.suggested_palette(source, slots) if slots > 0 else []
    colors = list(dict.fromkeys(colors + general + highlights))[:limit]
    # Fill duplicate slots from the worst represented original colors.
    pool = list(dict.fromkeys(important + stage.suggested_palette(source, limit)))
    while len(colors) < limit:
        d = pixel.oklab(pixel.rgbs(pool))[:, None] - pixel.oklab(pixel.rgbs(colors))
        errors = (d ** 2).sum(2).min(1)
        if not errors.max():
            break
        colors.append(pool[errors.argmax()])
    return colors


def choose_colors(spec, source):
    rules = spec["rules"]
    tones = {f["id"]: samples(source[box_slice(f["sample"], source.shape)], rules["tones"])
             for f in spec.get("features", []) if f.get("sample")}
    tones = {key: value for key, value in tones.items() if value}
    palette = spec["palette"]
    colors = palette["colors"] if "colors" in palette else extract(source, tones, palette["maxColors"], rules)
    if not colors:
        raise ValueError("팔레트를 다시 골라 주세요.")
    lab = pixel.oklab(pixel.rgbs(colors))
    assigned = dict(spec.get("featureColors", {}))
    if any(i < 0 or i >= len(colors) for group in assigned.values() for i in group):
        raise ValueError("팔레트를 다시 골라 주세요.")
    entries = [(key, j, color) for key, values in tones.items() for j, color in enumerate(values)]
    originals = pixel.oklab(pixel.rgbs([color for _, _, color in entries]))
    errors = ((originals[:, None] - lab)**2).sum(2)
    choices = []
    for i, (key, tone, _) in enumerate(entries):
        fixed = assigned.get(key)
        if fixed:
            choices.append([fixed[min(len(fixed)-1, tone)]])
            continue
        candidates = np.flatnonzero(errors[i] <= rules["maxColorDistance"]**2)
        choices.append(candidates.tolist() or [int(errors[i].argmin())])
    picked = [min(opts, key=lambda j: errors[i, j]) for i, opts in enumerate(choices)]
    # A region contributes its mean error irrespective of its area. Resolve
    # collisions jointly, preserving the order of dark and light samples.
    def conflicts(i, a, j, b):
        if entries[i][0] == entries[j][0] and lab[a, 0] < lab[b, 0]:
            return True
        return a == b and np.linalg.norm(originals[i] - originals[j]) >= rules["colorDifference"]

    def cost(i, a):
        return errors[i, a] / len(tones[entries[i][0]])

    # Keep the cheapest ordered sequence ending in each shade. A greedy
    # pair swap can otherwise merge the two darker tones to free a highlight.
    start = 0
    for values in tones.values():
        end = start + len(values)
        paths = {a: (cost(start, a), [a]) for a in choices[start]}
        for i in range(start + 1, end):
            next_paths = {}
            for a in choices[i]:
                previous = [path for b, path in paths.items() if not conflicts(i, a, i-1, b)]
                if previous:
                    total, chain = min(previous)
                    next_paths[a] = (total + cost(i, a), chain + [a])
            paths = next_paths
        if paths:
            picked[start:end] = min(paths.values())[1]
        start = end

    def compatible(i, other):
        peers = [j for j in range(len(entries)) if j != i and j != other]
        return [a for a in choices[i] if all(
            not (conflicts(i, a, j, picked[j]) if j < i else conflicts(j, picked[j], i, a))
            for j in peers)]

    for i in range(len(entries)):
        for j in range(i):
            if not conflicts(i, picked[i], j, picked[j]):
                continue
            left, right = compatible(i, j), compatible(j, i)
            pairs = ((cost(i, a) + cost(j, b), a, b) for a in left for b in right if not conflicts(i, a, j, b))
            _, picked[i], picked[j] = min(pairs, default=(0, picked[i], picked[j]))
    warnings = set()
    for i, (key, tone, _) in enumerate(entries):
        if key not in spec.get("featureColors", {}):
            assigned.setdefault(key, []).append(picked[i])
        if any(conflicts(i, picked[i], j, picked[j]) for j in range(i)):
            warnings.add(key)
    names = {f["id"]: f.get("name", f["id"]) for f in spec.get("features", [])}
    return colors, tones, assigned, [names[key] for key in sorted(warnings)]


def recover(cell, pitch, threshold):
    h, w = cell.shape[:2]
    grid = dict(step=pitch, offset=[0, 0], contrast=0, method="area")
    if pitch > 1:
        trial = pixel.trial(cell, pixel.edge_profile(cell, 1), pixel.edge_profile(cell, 0), pitch, pitch)
        ox, oy = trial["ox"], trial["oy"]
        grid.update(offset=[ox, oy], contrast=trial["contrast"])
        if trial["contrast"] >= threshold:
            logical, _ = pixel.block_mode(cell, pitch, ox, pitch, oy)
            grid["method"] = "grid"
            return logical, grid, pixel.block_index(w, pitch, ox), pixel.block_index(h, pitch, oy)
    return cell, grid, np.arange(w), np.arange(h)


def apply_regions(image, mapped, cell, cols, rows, cut, palette, rules):
    colors, tones, assigned, _ = palette
    rgb = pixel.rgbs(colors)
    owner = np.zeros(image.shape[:2], np.int8)
    for region in cut.get("regions", []):
        box, key, part = region["box"], region["id"], region["part"]
        ys, xs = box_slice(box, cell.shape)
        x, y = cols[xs], rows[ys]
        if not x.size or not y.size:
            continue
        area = np.s_[y[0]:y[-1]+1, x[0]:x[-1]+1]
        label = {"face": 1, "hand": 1, "foot": 2, "color": -1}[part]
        if label == 1 and box["width"] * box["height"] > rules["maxPartShare"]:
            label = -1
        owner[area] = np.where(owner[area] == 0, label, -1)
        if key not in assigned or not assigned[key]:
            continue
        ref = pixel.rgbs(tones[key]) if key in tones else rgb[assigned[key]]
        # Restrict the override to related shades. Preserve e.g. a dark eye on skin.
        src = pixel.oklab(image[area][..., :3])
        dist = ((src[..., None, :] - pixel.oklab(ref))**2).sum(-1)
        near = (dist.min(-1) <= rules["maxColorDistance"]**2) & (mapped[area][..., 3] > 0)
        indices = np.take(assigned[key], dist.argmin(-1)[near], mode="clip")
        mapped[area][near, :3] = rgb[indices]
    return owner


def scale_for(spec, source, bodies, cell_step):
    if spec.get("previousScale"):
        previous = spec["previousScale"]
        return cell_step * previous["step"] / previous["cellStep"]
    target = spec["characterHeight"]
    if spec["kind"] == "character":
        return bodies[0][3] / target
    base = stage.source_body(source)
    wide = base and base[2] > base[3]
    ratios = [b[2] / base[2] if wide else b[3] / target for b, c in zip(bodies, spec["cuts"])
              if b and c["grounded"]]
    close = [s for s in ratios if abs(s/cell_step-1) <= spec["rules"]["sizeTolerance"]]
    return float(np.median(close)) if len(close) >= spec["rules"]["minStandingCuts"] else cell_step


def render(spec, cell, cut, step, pitch, palette, folder, result):
    rules = spec["rules"]
    image, grid, cols, rows = recover(cell, pitch, rules["gridContrast"])
    if grid["method"] == "grid" and not stage.source_body(image):
        image, grid, cols, rows = recover(cell, 1, rules["gridContrast"])
    colors = palette[0]
    mapped = stage.map_palette(image, colors)
    owner = apply_regions(image, mapped, cell, cols, rows, cut, palette, rules)
    width, height = spec["width"], spec["height"]
    character = spec["kind"] == "character"
    if character:
        x, y, w, h = stage.source_body(mapped)
        left, top, sw, sh = stage.source_body(mapped, cols, rows)
        th = spec["characterHeight"]
        tw = max(1, round(w * th / h))
        if tw > width - 2:
            raise ValueError("본체가 들어가지 않습니다. 캔버스를 넓히거나 키를 낮춰 주세요.")
        mapped, owner = mapped[y:y+h, x:x+w], owner[y:y+h, x:x+w]
    else:
        factor = (pitch if grid["method"] == "grid" else 1) / step
        tw, th = [max(1, round(n * factor)) for n in mapped.shape[1::-1]]
    reduced = np.array(Image.fromarray(mapped).resize((tw, th), Image.Resampling.BOX))
    if character:
        for row in (reduced[0], reduced[-1]):
            a = row[:, 3]
            if not a.max():
                raise ValueError("본체의 끝이 사라졌습니다. 키를 높여 주세요.")
            a[a.argmax()] = max(pixel.ALPHA, a.max())
    draft = stage.map_palette(reduced, colors)
    if spec["draftMethod"] == "dominant":
        stage.apply_dominant_colors(mapped, draft)
    # Only wholly covered output cells may be edited. Other parts win ties.
    def mask(label):
        part = Image.fromarray((owner == label).astype(np.uint8)*255)
        return np.array(part.resize((tw, th), Image.Resampling.BOX)) == 255
    visible = draft[..., 3] > 0
    sy, sx = np.nonzero(visible)
    if not len(sy):
        result["warnings"].append("축소한 그림이 비었습니다.")
        return
    x, y = (width-tw)//2, (height-th)//2
    floor = spec["groundY"]
    if character:
        x = (width-int(sx.max()-sx.min()+1))//2-int(sx.min())
        y = height-th-1
        result["fit"] = dict(source=dict(x=left, y=top, width=sw, height=sh),
                             result=dict(x=x+int(sx.min()), y=y, width=int(sx.max()-sx.min()+1), height=th))
    elif cut["grounded"] and floor is not None:
        feet = np.nonzero(mask(2) & visible)[0]
        if len(feet):
            y = floor - int(feet.max())
        else:
            result["warnings"].append("지지발 위치를 확인해 주세요.")
    dx, dy = sx+x, sy+y
    inside = (dx >= 0) & (dy >= 0) & (dx < width) & (dy < height)
    canvas = np.zeros((height, width, 4), np.uint8)
    canvas[dy[inside], dx[inside]] = draft[sy[inside], sx[inside]]
    allowed = inside & mask(1)[sy, sx]
    path = folder / ("draft-%d.png" % cut["cell"])
    Image.fromarray(canvas).save(path)
    result.update(drawn=True, draft=str(path), grid=grid, x=x, y=y, clipped=int((~inside).sum()),
                  belowFloor=max(0, int(dy.max())-floor) if floor is not None else 0,
                  sizeOff=bool(abs((int(sy.max()-sy.min())+1)/spec["characterHeight"]-1) > rules["sizeTolerance"]),
                  allowed=(dy[allowed]*width+dx[allowed]).tolist())


def process(spec, source, picture, folder):
    h, w = picture.shape[:2]
    rows, columns = spec["rows"], spec["columns"]
    cells, bodies, periods = [], [], []
    for cut in spec["cuts"]:
        y, x = divmod(cut["cell"]-1, columns)
        cell = picture[round(y*h/rows):round((y+1)*h/rows), round(x*w/columns):round((x+1)*w/columns)]
        cells.append(cell)
        bodies.append(stage.source_body(cell))
        if not bodies[-1]:
            continue
        _, grid = pixel.detect_grid(cell, spec["characterHeight"])
        if grid["gridContrast"] >= spec["rules"]["gridContrast"]:
            periods.extend(grid["blockSize"])
    pitch = float(np.median(periods)) if periods else 1
    cell_step = w / columns / max(spec["width"], spec["height"])
    if spec["kind"] == "character" and not bodies[0]:
        raise ValueError("불투명한 본체가 없습니다.")
    step = scale_for(spec, source, bodies, cell_step)
    palette = choose_colors(spec, source)
    results = []
    for cut, cell, body in zip(spec["cuts"], cells, bodies):
        result = dict(cutId=cut["cutId"], cell=cut["cell"], drawn=False, touches=False, sizeOff=False,
                      clipped=0, changed=0, reverted=0, warnings=[], allowed=[])
        results.append(result)
        if not body:
            result["warnings"].append("빈 칸입니다.")
            continue
        x, y, bw, bh = body
        result["touches"] = x == 0 or y == 0 or x+bw == cell.shape[1] or y+bh == cell.shape[0]
        result["warnings"].extend("색 구분 어려움 · " + key for key in palette[3])
        render(spec, cell, cut, step, pitch, palette, folder, result)
    return dict(palette=palette[0], featureColors=palette[2], cuts=results, step=step, cellStep=cell_step)


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    spec = json.loads((folder / "picture-input.json").read_text())
    try:
        output = process(spec, pixel.load_rgba(spec["source"]["path"]), pixel.load_rgba(spec["picture"]), folder)
        (folder / "picture-output.json").write_text(json.dumps(output))
    except ValueError as error:
        sys.exit(str(error))
