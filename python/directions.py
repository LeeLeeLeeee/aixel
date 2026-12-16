"""Prepare facing candidates and outline edits using PNG and JSON."""
from collections import Counter

import numpy as np
from PIL import Image

import quality
from clean import ACCENT_SHARE, inner_doubles, key, neighbours
from image_ops import N4, N8
from pixel import ALPHA, darkest, detect_grid, drop_specks, fits, load_rgba, off_palette, outline_gaps, place, resize_character, to_palette
from pixel_components import components
from rig_io import part_name, run_tool, write_json
from stage import Skips


def bounds(img):
    box = Image.fromarray(img).getchannel("A").getbbox()
    if box is None:
        raise ValueError("그림에 불투명한 칸이 없습니다.")
    return box


def palette(img):
    rgb = np.unique(img[img[..., 3] != 0, :3], axis=0)
    return ["#" + bytes(c).hex() for c in rgb]


def target_of(base, target):
    """(height, bottom, centre x) the picture is fitted to: the base picture's box, or with a 3D model the box its
    projection has in this direction (M10f: a top-down `s` is taller than `e`, its feet lower), given by the app."""
    left, top, right, bottom = bounds(base)
    if target is None:
        return bottom - top, bottom, (left + right) / 2
    height, low, centre = target.get("height"), target.get("bottom"), target.get("cx")
    if not all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in (height, low, centre)) or height < 1 \
            or not 0 < low <= base.shape[0]:
        raise ValueError("방향 그림의 키와 바닥 기준을 확인해 주세요.")
    return int(height), int(low), float(centre)


def normalize(source, base, colors, line, target=None):
    height, bottom, centre = target_of(base, target)
    source = source.copy()
    source[source[..., 3] < ALPHA] = 0
    x0, y0, x1, y1 = bounds(source)
    if not fits(source):
        raise ValueError("그림이 가장자리에 닿습니다. 둘레에 1픽셀씩 투명 여백을 두고 다시 그려 주세요.")
    if source.shape != base.shape and abs(y1 - y0 - height) > 1:
        # Limit the grid search to the drawing and its transparent margin.
        margin = 16
        cropped = source[max(0, y0 - margin):y1 + margin, max(0, x0 - margin):x1 + margin]
        source, grid = detect_grid(cropped, height)
        if grid["gridContrast"] <= 0:
            raise ValueError("후보의 픽셀 격자를 읽을 수 없습니다. 칸마다 같은 크기로 다시 그리세요.")
    mapped = drop_specks(to_palette(source, colors))
    _, y0, _, y1 = bounds(mapped)
    mapped_height = y1 - y0
    if abs(mapped_height - height) > 1 or mapped_height >= bottom:
        mapped, _ = resize_character(mapped, height, line, method="nearest", exact=True)
    placed = place(mapped, base.shape[1::-1], bottom - 1, centre, center_bounds=True)
    if placed is None:
        left, _, right, _ = bounds(mapped)
        width = base.shape[1] - 2
        if right - left > width:
            raise ValueError(f"기준 키에 맞춘 그림 폭이 {right - left}픽셀입니다. {width}픽셀 이하로 줄여 다시 그려 주세요.")
        raise ValueError("그림의 위아래에 1픽셀씩 투명 여백을 둘 수 없습니다. 기준 그림의 키와 발 위치를 확인해 주세요.")
    return placed


GAP_MAX = 2          # an outer-line gap this short (8-connected cells) is closed; a longer light edge may be meant
REASON_CLUMP = "외곽선 2칸 → 1칸"
REASON_GAP = "끊긴 외곽선 메움"
REASON_STRAY = "튄 칸 정리"


def luma(c):
    return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]


def outline_tidy(img, line, protected):
    """(after, [(y, x, reason)]) on a copy of img: 2x2 outline clumps thinned (an inner cell, no transparent or protected
    8-neighbour, takes its darkest fill neighbour), outer-line gaps of <= GAP_MAX cells closed with the outline colour
    (opaque cells only: the silhouette stays), then non-outline strays (8 neighbours all other colours) off the edge
    take their most common fill neighbour. Protected colours are neither changed nor used; transparency never changes."""
    img = img.copy()
    h, w = img.shape[:2]
    done = []

    def around(y, x):
        return [n for n in neighbours(img, y, x, N8)]

    def inner(y, x):
        return 0 < y < h - 1 and 0 < x < w - 1 and None not in around(y, x) and not any(n in protected for n in around(y, x))

    def fills(y, x):
        return [n for n in around(y, x) if n is not None and n != line and n not in protected]

    def paint(y, x, c, reason):
        img[y, x] = (*c, 255)
        done.append((y, x, reason))

    # 1. clumps: one inner cell per block and pass, so a block is thinned once and the line stays joined
    for _ in range(8):
        changed = False
        for by, bx in zip(*np.nonzero(quality.clump_cells(img, line))):
            for y, x in ((by, bx), (by, bx + 1), (by + 1, bx), (by + 1, bx + 1)):
                if key(img[y, x]) != line or not inner(y, x) or not fills(y, x):
                    continue
                # still in a 2x2 block of the outline colour (an earlier cell of this pass may have broken it)
                if not quality.clump_cells(img[y - 1:y + 2, x - 1:x + 2], line).any():
                    continue
                paint(y, x, min(fills(y, x), key=luma), REASON_CLUMP)
                changed = True
                break
        if not changed:
            break
    # 2. short gaps in the outer line
    gap = np.zeros((h, w), bool)
    for y, x in outline_gaps(img, line):
        gap[y, x] = key(img[y, x]) not in protected
    for piece in components(gap):
        if len(piece) <= GAP_MAX:
            for y, x in piece:
                paint(y, x, line, REASON_GAP)
    # 3. strays that are not outline, inside the silhouette (an edge cell turned to a lighter fill would open the line)
    for y, x in zip(*np.nonzero(quality.stray_cells(img, line))):
        if key(img[y, x]) in protected or None in neighbours(img, y, x, N4):
            continue
        options = fills(y, x)
        if options:
            paint(y, x, Counter(options).most_common(1)[0][0], REASON_STRAY)
    return img, done


def outline_proposal(img, line, protected_colors):
    protected = outline_protected(img, protected_colors)
    after, done = outline_tidy(img, line, protected)
    reasons = {(y, x): reason for y, x, reason in done}
    for y, x in outline_gaps(after, line):
        if tuple(after[y, x, :3]) not in protected:
            after[y, x] = (*line, 255)
            reasons[y, x] = "밝은 가장자리 칸을 외곽선 색으로"
    for _ in range(3):
        doubles = [(y, x, fill) for y, x, fill in inner_doubles(after, line)
                   if line not in protected and fill not in protected]
        if not doubles:
            break
        for y, x, fill in doubles:
            after[y, x] = (*fill, 255)
            reasons[y, x] = "두꺼운 외곽선의 안쪽 칸을 몸 색으로"
    return after, [{**p, "reason": reasons[p["y"], p["x"]]} for p in edits(after, img)]


def outline_protected(img, protected_colors):
    opaque = img[..., 3] != 0
    keys, counts = np.unique(img[opaque, :3], axis=0, return_counts=True)
    rare = {tuple(map(int, color)) for color, n in zip(keys, counts) if n <= ACCENT_SHARE * opaque.sum()}
    return rare | {tuple(bytes.fromhex(c[1:])) for c in protected_colors}


def colour(pixel):
    return "#" + bytes(pixel[:3]).hex() if pixel[3] else "."


def edits(drawn, base):
    if drawn.shape != base.shape:
        raise ValueError("바뀐 그림의 캔버스 크기가 다릅니다.")
    if not np.isin(drawn[..., 3], (0, 255)).all():
        raise ValueError("편집본에 반투명 칸이 있습니다.")
    changed = ((drawn[..., 3] != base[..., 3])
               | ((drawn[..., 3] != 0) & (drawn[..., :3] != base[..., :3]).any(-1)))
    return [{"x": int(x), "y": int(y), "before": colour(base[y, x]), "after": colour(drawn[y, x])}
            for y, x in zip(*np.nonzero(changed))]


def picture_checks(img, base, colors, line, target=None, *, skips=None, prefix=""):
    skips = skips or Skips()
    checks = []
    if skips.wants(prefix + "canvas", "방향마다 캔버스"):
        checks.append({"id": "canvas", "ok": img.shape == base.shape and bool(fits(img)),
                       "detail": "기준 그림과 같은 캔버스, 투명 여백"})
    compare_height = skips.wants(prefix + "height", "방향마다 키")
    compare_ground = skips.wants(prefix + "ground", "방향마다 발 줄")
    if compare_height or compare_ground:
        height, bottom, _ = target_of(base, target)
        box = Image.fromarray(img).getchannel("A").getbbox()
        if compare_height:
            actual = box[3] - box[1] if box else 0
            checks.append({"id": "height", "ok": bool(box) and abs(actual - height) <= 1,
                           "detail": f"키 {actual}px · 기준 {height}px"})
        if compare_ground:
            checks.append({"id": "ground", "ok": bool(box) and box[3] == bottom,
                           "detail": f"발 줄 {box[3] - 1 if box else '없음'} · 기준 {bottom - 1}"})
    if skips.wants(prefix + "palette", "방향마다 팔레트"):
        bad = off_palette(img, colors)
        checks.append({"id": "palette", "ok": bad == 0, "detail": f"팔레트 밖 {bad}칸"})
    if skips.wants(prefix + "alpha", "방향마다 반투명 칸"):
        checks.append({"id": "alpha", "ok": bool(np.isin(img[..., 3], (0, 255)).all()),
                       "detail": "칸의 알파는 0 또는 255"})
    if line is not None:
        inside, total = quality.outline_mix(img, line)
        clumps = quality.clump_cells(img, line)
        counts = [
            ("outline2px", len(inner_doubles(img, line)), 0),
            ("outlineGaps", len(outline_gaps(img, line)), 0),
            ("outlineMix", inside, total * quality.OUTLINE_MIX_MAX),
            ("outlineClumps", int(clumps.sum()), quality.CLUMPS_MAX),
        ]
        for id_, count, threshold in counts:
            check = {"id": id_, "ok": True, "count": count, "detail": f"남은 흠 {count}칸"}
            if id_ == "outlineClumps":
                check.update(cellCount=count, cells=quality.cells_of(clumps))
            if count > threshold:
                check["severity"] = "warning"
            checks.append(check)
    return checks


def direction(request, root, out, operation):
    base = load_rgba(root / request["base"])
    colors = palette(base)
    line = darkest(colors) if colors and request.get("outline", "darkest") == "darkest" else None
    if operation == "mirror":
        img = load_rgba(root / request.get("candidate", request["base"]))[:, ::-1].copy()
    else:
        img = load_rgba(root / request["candidate"])
    target = request.get("target")
    if operation == "normalize":
        img = normalize(img, base, colors, line, target)
    if operation == "outline":
        changed, patches = outline_proposal(img, line, request.get("protect", [])) if line is not None else (img, [])
        write_json(out / "patches.json", {"patches": patches})
        img = changed
    if "previous" in request:
        before = load_rgba(root / request["previous"])
        write_json(out / "changes.json", {"patches": edits(img, before)})
    img[img[..., 3] == 0] = 0
    filename = f'{part_name(request.get("direction", "direction"))}.png'
    Image.fromarray(img).save(out / filename)
    checks = picture_checks(img, base, colors, line, target)
    write_json(out / "checks.json", checks)
    return {"image": filename, "checks": checks}


def operation(name):
    return lambda request, root, out: direction(request, root, out, name)


if __name__ == "__main__":
    raise SystemExit(run_tool(__doc__, {name: operation(name) for name in ("normalize", "mirror", "check", "outline")}))
