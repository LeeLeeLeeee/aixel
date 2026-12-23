"""PNG + JSON operations for motion stages."""
import argparse
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image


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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["hold", "look", "review"])
    parser.add_argument("directory", type=Path)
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
    frames = [move(source, row) for row in json.loads((folder / "motion.json").read_text())["rows"]]
    for i, frame in enumerate(frames, 1):
        frame.save(folder / f"frame-{i}.png")
    print(json.dumps({"frames": len(frames)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
