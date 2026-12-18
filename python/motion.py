"""PNG + JSON operations for motion stages."""
import argparse
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image

from pixel import block_mode, drop_specks, figure_height, to_palette


def opened(path):
    with Image.open(path) as image:
        return image.convert("RGBA")


def bounds(image):
    return image.getchannel("A").getbbox()


def sheet(frames, columns=None):
    width, height = frames[0].size
    columns = columns or len(frames)
    out = Image.new("RGBA", (width * columns, height * math.ceil(len(frames) / columns)))
    for i, frame in enumerate(frames):
        out.paste(frame, (i % columns * width, i // columns * height))
    return out


def enlarge(image, path):
    factor = min(4, max(1, 1536 // max(image.size)))
    image.resize((image.width * factor, image.height * factor), Image.Resampling.NEAREST).save(path)


def move(source, row):
    x, y = row["x"], row["y"]
    if x == 0 and y == 0:
        return source.copy()
    _, top, _, bottom = bounds(source)
    width = source.width
    floor = bottom - 1
    first = row.get("topRow", 0)
    last = row.get("bottomRow", min((top + floor) // 2, floor - 1))
    if floor == 0 and "topRow" not in row and "bottomRow" not in row:
        return source.copy()
    if not 0 <= first <= last < floor:
        raise ValueError("옮길 행은 기준 그림의 바닥보다 위에 있어야 합니다.")

    base = np.array(source)
    frame = base.copy()
    frame[first:last + 1] = 0
    rows, cols = np.nonzero(base[first:last + 1, :, 3])
    rows = rows + first
    if (np.any(cols + x < 0) or np.any(cols + x >= width) or
            np.any(rows + y < 0) or np.any(rows + y >= floor)):
        raise ValueError("옮긴 그림이 캔버스 밖으로 나가거나 바닥을 덮습니다.")
    frame[rows + y, cols + x] = base[rows, cols]

    # Fill only openings inside the old figure, using its original colours (clip.py hold).
    on = frame[..., 3] > 0
    acc = np.logical_or.accumulate
    above, below = acc(on, axis=0), acc(on[::-1], axis=0)[::-1]
    left, right = acc(on, axis=1), acc(on[:, ::-1], axis=1)[:, ::-1]
    gap = ~on & (base[..., 3] > 0) & ((above & below) | (left & right))
    frame[gap] = base[gap]
    return Image.fromarray(frame)


def figure_box(array):
    return bounds(Image.fromarray(drop_specks(array)))


def fit(frames, source, palette):
    # clip.py's shared scale and baseline preserve jumps, squashes, and lateral movement.
    reference = np.array(source)
    ref_box = figure_box(reference)
    arrays = [np.array(frame) for frame in frames]
    for array in arrays:
        array[array[..., 3] < 128] = 0
        array[..., 3] = np.where(array[..., 3], 255, 0)
    heights = [figure_height(array) for array in arrays]
    if not all(heights) or ref_box is None:
        raise ValueError("기준 그림이나 생성 시트에 빈 컷이 있습니다.")
    step = float(np.median(heights)) / figure_height(reference)
    if step < 1:
        raise ValueError("생성 그림의 캐릭터가 기준보다 작습니다.")
    reduced = [block_mode(array, step, 0, step, 0)[0] for array in arrays]
    boxes = [figure_box(array) for array in reduced]
    if any(box is None for box in boxes):
        raise ValueError("크기를 줄인 뒤 빈 컷이 생겼습니다.")
    dx = round((ref_box[0] + ref_box[2]) / 2 - float(np.median([(box[0] + box[2]) / 2 for box in boxes])))
    dy = ref_box[3] - max(box[3] for box in boxes)
    output = []
    for array, box in zip(reduced, boxes):
        if box[0] + dx < 0 or box[1] + dy < 0 or box[2] + dx > source.width or box[3] + dy > source.height:
            raise ValueError("크기와 바닥을 맞추면 캐릭터가 캔버스 밖으로 나갑니다.")
        if palette:
            array = to_palette(array, palette)
        out = Image.new("RGBA", source.size)
        out.paste(Image.fromarray(array), (dx, dy))
        output.append(out)
    return output


def fit_effect(frames, source, palette):
    # Use the sheet cells, not the opaque bounds, so an effect can grow, shrink or move.
    width = max(frame.width for frame in frames)
    height = max(frame.height for frame in frames)
    if not width or not height or any(not frame.width or not frame.height for frame in frames):
        raise ValueError("생성 시트에 비어 있는 칸이 있습니다.")
    scale = min(source.width / width, source.height / height)
    if scale > 1:
        raise ValueError("시트 한 칸이 프레임보다 작습니다. 컷 수를 나눠 다시 그려 주세요.")
    output = []
    for frame in frames:
        w = max(1, round(frame.width * scale))
        h = max(1, round(frame.height * scale))
        array = np.array(frame)
        if (w, h) != frame.size:
            array, _ = block_mode(array, frame.width / w, 0, frame.height / h, 0)
        array[array[..., 3] < 128] = 0
        array[..., 3] = np.where(array[..., 3], 255, 0)
        if palette:
            array = to_palette(array, palette)
        out = Image.new("RGBA", source.size)
        out.paste(Image.fromarray(array), ((source.width - w) // 2, (source.height - h) // 2))
        output.append(out)
    return output


# ── W71: a drawn motion (the AI draws each cut anew from its pose picture) ──────────────────

def zoomed(image, zoom):
    return image.resize((image.width * zoom, image.height * zoom), Image.Resampling.NEAREST)


def squared(image):
    """`image` on a square canvas (its longer side), in the middle both ways (리뷰 5: square cells; W74f: a wide canvas
    no longer stands on the cell's bottom edge, where the feet the AI drew touched it). Every cell keeps the same
    offset, so the floor row is the same row in each, and `draw_fit` places cuts by the 1x pose pictures."""
    side = max(image.width, image.height)
    if image.width == image.height:
        return image
    out = Image.new("RGBA", (side, side))
    out.paste(image, ((side - image.width) // 2, (side - image.height) // 2))
    return out


def square_sheet(cells, size, cell_size):
    """`size` x `size` cells, left to right then down; missing cells stay transparent."""
    out = Image.new("RGBA", (cell_size[0] * size, cell_size[1] * size))
    for i, cell in enumerate(cells):
        if cell is not None:
            out.paste(cell, (i % size * cell_size[0], i // size * cell_size[1]))
    return out


def drawn_zoom(width, height, size):
    """The whole-number zoom of the reference sheets: about 1536 px across the sheet, at least 1."""
    return max(1, (1536 // size) // max(width, height))


def draw_sheet(folder):
    """reference-01-base.png, -02-pose.png, -03-model.png and (redrawing some cuts) -04-now.png from the 1x files."""
    spec = json.loads((folder / "motion.json").read_text())
    base = opened(folder / "base.png")
    size = spec["size"]
    zoom = drawn_zoom(base.width, base.height, size)
    # Square cells even on a canvas that is not square, so a square answer cuts into the same cells (리뷰 5).
    side = max(base.width, base.height) * zoom
    cell = (side, side)
    zoomed(squared(base), zoom).save(folder / "reference-01-base.png")
    cuts = spec["cuts"]
    poses = [zoomed(squared(opened(folder / f"pose-{i}.png")), zoom) for i in range(1, len(cuts) + 1)]
    square_sheet(poses, size, cell).save(folder / "reference-02-pose.png")
    if any(cut.get("model") for cut in cuts):
        models = [zoomed(squared(opened(folder / f"model-{i}.png")), zoom) if cut.get("model") else None
                  for i, cut in enumerate(cuts, 1)]
        square_sheet(models, size, cell).save(folder / "reference-03-model.png")
    neighbours = spec.get("neighbours") or []
    if neighbours:
        out = Image.new("RGBA", (cell[0] * 3, cell[1] * len(neighbours)))
        for row, pair in enumerate(neighbours):
            for column, name in ((0, pair.get("before")), (2, pair.get("after"))):
                if name:
                    out.paste(zoomed(squared(opened(folder / name)), zoom), (column * cell[0], row * cell[1]))
        out.save(folder / "reference-04-now.png")
    spec["zoom"] = zoom
    (folder / "motion.json").write_text(json.dumps(spec, ensure_ascii=False))
    print(json.dumps({"zoom": zoom}))


def solid(array):
    array = array.copy()
    array[array[..., 3] < 128] = 0
    array[..., 3] = np.where(array[..., 3], 255, 0)
    return array


def box_of(alpha):
    rows = np.nonzero(alpha.any(1))[0]
    cols = np.nonzero(alpha.any(0))[0]
    return (int(cols[0]), int(rows[0]), int(cols[-1]) + 1, int(rows[-1]) + 1) if len(rows) else None


def placed(array, x, y, width, height):
    """`array` pasted with its top-left at (x, y) on a width x height canvas, cut at the edges; and the cells cut."""
    out = np.zeros((height, width, 4), np.uint8)
    h, w = array.shape[:2]
    x0, y0, x1, y1 = max(0, x), max(0, y), min(width, x + w), min(height, y + h)
    if x0 < x1 and y0 < y1:
        out[y0:y1, x0:x1] = array[y0 - y:y1 - y, x0 - x:x1 - x]
    cut = int(np.count_nonzero(array[..., 3])) - int(np.count_nonzero(out[..., 3]))
    return out, cut


def overlap(alpha, pose):
    both = np.count_nonzero(alpha & pose)
    either = np.count_nonzero(alpha | pose)
    return both / either if either else 0.0


def draw_fit(folder):
    """Scale the drawn sheet and align its cuts with the pose pictures."""
    spec = json.loads((folder / "motion.json").read_text())
    cuts = spec["cuts"]
    size = spec["size"]
    base = opened(folder / "base.png")
    width, height = base.size
    base_box = box_of(drop_specks(np.array(base))[..., 3] > 0)
    base_w, base_h = (base_box[2] - base_box[0], base_box[3] - base_box[1]) if base_box else (0, 0)
    wide_body = base_w > base_h
    with Image.open(folder / "out" / "candidate-1.png") as candidate:
        if candidate.format != "PNG":
            raise ValueError("칸 배열대로 놓인 PNG 시트를 저장해 주세요.")
        picture = candidate.convert("RGBA")
    xs = [round(i * picture.width / size) for i in range(size + 1)]
    ys = [round(i * picture.height / size) for i in range(size + 1)]
    cells, poses, ratios, heights = [], [], [], []
    for i, cut in enumerate(cuts):
        crop = solid(np.array(picture.crop((xs[i % size], ys[i // size], xs[i % size + 1], ys[i // size + 1]))))
        pose = np.array(opened(folder / f"pose-{i + 1}.png"))
        drawn_box = box_of(drop_specks(crop)[..., 3] > 0)
        cells.append(crop if drawn_box else None)
        poses.append(pose)
        if drawn_box is None:
            ratios.append(None)
            heights.append(None)
            continue
        drawn_h = drawn_box[3] - drawn_box[1]
        heights.append(drawn_h / base_h if wide_body else None)
        # A wide body's pose can stretch upward while the body still needs its registered width.
        if wide_body:
            ratios.append((drawn_box[2] - drawn_box[0]) / base_w)
        else:
            pose_h = figure_height(pose)
            ratios.append(drawn_h / pose_h if pose_h else None)
    found = [r for r in ratios if r]
    if not found:
        raise ValueError("받은 시트의 모든 칸이 비었습니다.")
    cell_step = (picture.width / size) / max(width, height)
    step = float(np.median(found)) if wide_body or len(found) >= 3 else cell_step
    if step < 1:
        raise ValueError("받은 그림의 캐릭터가 캔버스보다 작습니다.")
    reach = max(4, round(width * 0.1))
    report = []
    for i, (cut, crop, pose, ratio, tall_ratio) in enumerate(zip(cuts, cells, poses, ratios, heights), 1):
        if crop is None:
            report.append({"number": i, "drawn": False})
            continue
        touches = False
        box = box_of(crop[..., 3] > 0)
        if box and (box[0] == 0 or box[1] == 0 or box[2] == crop.shape[1] or box[3] == crop.shape[0]):
            touches = True
        reduced = block_mode(crop, step, 0, step, 0)[0]
        if spec.get("palette"):
            reduced = to_palette(reduced, spec["palette"])
        alpha = reduced[..., 3] > 0
        own = box_of(alpha)
        pose_alpha = pose[..., 3] > 0
        target = box_of(pose_alpha)
        if own is None or target is None:
            report.append({"number": i, "drawn": False})
            continue
        x0 = round((target[0] + target[2]) / 2 - (own[0] + own[2]) / 2)
        grounded = not cut.get("air") and spec.get("ground", "floor") == "floor"
        ground_y = spec.get("groundY") if grounded else None
        target_bottom = ground_y + 1 if ground_y is not None else target[3]
        target_y = target_bottom - own[3]
        # Keep the drawing inside whenever it fits. For an oversized drawing,
        # the same edge positions bound the search for the fewest lost pixels.
        left, right = sorted((-own[0], width - own[2]))
        top, bottom = sorted((-own[1], height - own[3]))
        x0 = min(right, max(left, x0))
        y0 = min(bottom, max(top, target_y))
        xs_near = range(max(left, x0 - reach), min(right, x0 + reach) + 1)
        ys_near = [y0] if grounded else range(max(top, y0 - reach), min(bottom, y0 + reach) + 1)
        best = None
        for y in ys_near:
            for x in xs_near:
                frame, outside = placed(reduced, x, y, width, height)
                score = overlap(frame[..., 3] > 0, pose_alpha)
                key = (-outside, score, -(abs(x - x0) + abs(y - y0)))
                if best is None or key > best[0]:
                    best = (key, x, y)
        (_, score, _), x, y = best
        frame, cut_cells = placed(reduced, x, y, width, height)
        row = {"number": i, "drawn": True, "ratio": round(ratio, 3) if ratio is not None else None, "step": round(step, 3),
               "sizeOff": any(abs(value / step - 1) > 0.2 for value in (ratio, tall_ratio, cell_step) if value is not None),
               "x": x, "y": y, "overlap": round(score, 3), "clipped": cut_cells, "touches": touches}
        if grounded and y > target_y:
            row["belowFloor"] = y - target_y
        Image.fromarray(frame).save(folder / f"frame-{i}.png")
        report.append(row)
    (folder / "import.json").write_text(json.dumps({"step": step, "cellStep": cell_step, "cuts": report}, ensure_ascii=False))
    print(json.dumps({"frames": sum(1 for r in report if r["drawn"])}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["hold", "guide", "import", "look", "review", "draw-sheet", "draw-fit"])
    parser.add_argument("directory", type=Path)
    parser.add_argument("--fit", action="store_true")
    args = parser.parse_args()
    folder = args.directory
    if args.mode == "draw-sheet":
        return draw_sheet(folder)
    if args.mode == "draw-fit":
        return draw_fit(folder)
    source = opened(folder / "reference-01.png")
    if bounds(source) is None:
        raise ValueError("기준 그림이 비어 있습니다.")
    if args.mode in ("look", "review"):
        frames = [opened(path) for path in sorted(folder.glob("frame-*.png"))]
        if args.mode == "review":
            reference_area = np.count_nonzero(np.asarray(source)[..., 3])
            report = []
            for frame in frames:
                box = bounds(frame)
                area = np.count_nonzero(np.asarray(frame)[..., 3])
                report.append({"top": box[1] if box else None,
                               "bottom": box[3] - 1 if box else None,
                               "areaPercent": round(100 * area / reference_area)})
            print(json.dumps(report))
            return
        columns = math.ceil(math.sqrt(len(frames)))
        enlarge(sheet(frames, columns), folder / "review.png")
        onion = []
        for previous, now in zip([frames[0], *frames[:-1]], frames):
            ghost = previous.copy()
            ghost.putalpha(ghost.getchannel("A").point(lambda alpha: round(alpha * 0.35)))
            onion.append(Image.alpha_composite(ghost, now))
        enlarge(sheet(onion, columns), folder / "onion.png")
        enlarge(source, folder / "review-reference.png")
        return
    spec = json.loads((folder / "motion.json").read_text())
    rows = spec["rows"]
    columns = spec["columns"]
    if args.mode == "guide":
        silhouette = Image.new("RGBA", source.size, (132, 132, 132, 0))
        silhouette.putalpha(source.getchannel("A"))
        enlarge(sheet([silhouette] * len(rows), columns), folder / "reference-02-guide.png")
        return
    if args.mode == "hold":
        frames = [move(source, row) for row in rows]
    else:
        with Image.open(folder / "out" / "candidate-1.png") as candidate:
            if candidate.format != "PNG":
                raise ValueError("가로 순서대로 놓인 PNG 시트를 저장해 주세요.")
            picture = candidate.convert("RGBA")
        row_count = math.ceil(len(rows) / columns)
        xs = [round(i * picture.width / columns) for i in range(columns + 1)]
        ys = [round(i * picture.height / row_count) for i in range(row_count + 1)]
        frames = [picture.crop((xs[i % columns], ys[i // columns], xs[i % columns + 1], ys[i // columns + 1]))
                  for i in range(len(rows))]
        if args.fit:
            fitter = fit_effect if spec.get("firstCut") == "source" else fit
            frames = fitter(frames, source, spec["palette"])
        elif any(frame.size != source.size for frame in frames):
            raise ValueError("시트의 한 컷 크기가 기준 그림과 다릅니다.")
    for i, frame in enumerate(frames, 1):
        frame.save(folder / f"frame-{i}.png")
    print(json.dumps({"frames": len(frames)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
