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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["hold", "guide", "import", "look", "review"])
    parser.add_argument("directory", type=Path)
    parser.add_argument("--fit", action="store_true")
    args = parser.parse_args()
    folder = args.directory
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
