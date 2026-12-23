"""05 of a material: the starting variants and the checks (game-workbench tools/make/material_tile.py, M6b).

No Aseprite, status files or attempts: the core keeps the variants as the document's cuts. Same numbers as
game-workbench for the same pictures; the swatch anchor is found by the confirmed 04 picture instead of the 02 picture.
"""
from functools import lru_cache
from heapq import nsmallest

import numpy as np
from PIL import Image

from material_geometry import (contrast, edges, fits_check, mixed_label, mixed_seams, seam_bond, seam_profiles,
                               seam_scores, variant_difference, variant_minimum)
from pixel import load_rgba, off_palette, to_palette
from tile_fit import as_check, wants_check


def make_variants(tile, count, colors):
    """Deterministic clustered interior motifs, scaled to the tile; the boundary stays untouched.

    These are drafts for deliberate edits, not finished texture variations.
    """
    tiles = [tile.copy()]
    palette = np.array([tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) for c in colors], dtype=np.uint8)
    size = tile.shape[0]
    span = max(2, (size + 7) // 8)
    middle = (size - span) // 2
    positions = ((1, 1), (size - span - 1, 1), (1, size - span - 1), (middle, middle))
    for i in range(1, count):
        variant = tile.copy()
        x, y = positions[i - 1]
        for dy in range(span):
            for dx in range(span):
                # Two small clusters per variant, away from every edge.
                for xx, yy in ((x + dx, y + dy), (size - 2 - dx, size - 2 - dy)):
                    source = tile[yy, xx, :3].astype(float)
                    distances = ((palette.astype(float) - source) ** 2).sum(1)
                    choices = np.flatnonzero(distances >= 24 ** 2)
                    if len(choices):
                        variant[yy, xx, :3] = palette[choices[np.argmin(distances[choices])]]
        tiles.append(variant)
    return np.concatenate(tiles, axis=1)


def identical_edges(tiles, repeat="both"):
    first = tiles[0]
    boundary = {"left": lambda t: t[:, 0], "right": lambda t: t[:, -1], "top": lambda t: t[0], "bottom": lambda t: t[-1]}
    return all(np.array_equal(boundary[edge](tile), boundary[edge](first)) for tile in tiles[1:] for edge in edges(repeat))


def variants_check(tiles):
    minimum = variant_minimum((tiles[0].shape[0] - 2) ** 2)
    differences = [variant_difference(a[1:-1, 1:-1, :3], b[1:-1, 1:-1, :3])
                   for i, a in enumerate(tiles) for b in tiles[i + 1:]]
    ok = not differences or min(differences) >= minimum
    return {"id": "variants", "ok": ok, "severity": "pass" if ok else "warning",
            "detail": f"변형 {len(tiles)}종, 내부 차이 최소 {min(differences)}칸 (기준 {minimum}칸)" if ok and differences
            else f"변형이 거의 같습니다. 내부 무늬를 {minimum}칸 이상 다르게 그려 주세요." if not ok else "변형 한 종"}


def pick_swatch_tiles(swatch, anchor, settings, anchor_crop):
    size, count, repeat = settings["tileSize"], settings["variants"], settings["repeat"]
    height, width = swatch.shape[:2]
    minimum = variant_minimum((size - 2) ** 2)
    contrast_floor = contrast(swatch) / 2
    anchor_profile = seam_profiles(anchor, repeat)
    anchor_score, axis = max((seam_bond(p, p), axis) for axis, p in anchor_profile.items())
    if anchor_score > 1:
        return [], [], True, (anchor_score, axis, "1번", "1번")

    points, tiles, profiles, own_scores = [anchor_crop], [anchor], [anchor_profile], [anchor_score]
    worst_rejected = None
    for y in range(height - size + 1):
        for x in range(width - size + 1):
            tile = swatch[y:y + size, x:x + size]
            if (tile[..., 3] != 255).any() or contrast(tile) < contrast_floor:
                continue
            profile = seam_profiles(tile, repeat)
            score, axis = max((seam_bond(p, p), axis) for axis, p in profile.items())
            if score > 1:
                if worst_rejected is None or score > worst_rejected[0]:
                    worst_rejected = score, axis, "견본 후보", "같은 후보"
                continue
            points.append((x, y))
            tiles.append(tile)
            profiles.append(profile)
            own_scores.append(score)

    @lru_cache(maxsize=32768)
    def compare(i, j):
        joins = [(seam_bond(left[axis], right[axis]), axis, forward)
                 for left, right, forward in ((profiles[i], profiles[j], True), (profiles[j], profiles[i], False))
                 for axis in left]
        # Keep the order internally so a diagnostic can name the offending sides.
        score, axis, forward = max(joins)
        first_point, second_point = points[i], points[j]
        distance, far_enough = 0, True
        if first_point is not None and second_point is not None:
            dx, dy = abs(first_point[0] - second_point[0]), abs(first_point[1] - second_point[1])
            distance = dx ** 2 + dy ** 2
            far_enough = 2 * max(dx, dy) >= size
        diff = variant_difference(tiles[i][1:-1, 1:-1, :3], tiles[j][1:-1, 1:-1, :3]) if score <= 1 and far_enough else 0
        return score, axis, forward, diff, distance

    # Keep exact combinations for ordinary swatches. Bound the wider search without
    # discarding an already found smaller set, and disclose pruning in the record.
    limit = None if (count <= 4 and len(tiles) <= 96) or (count <= 3 and len(tiles) <= 384) else 256
    complete = True
    best = (round(anchor_score, 2), 0, 0, (0,))
    states = [best]

    def extensions(previous):
        nonlocal worst_rejected
        for score, negative_spread, negative_diff, chosen in previous:
            for j in range(chosen[-1] + 1, len(tiles)):
                bonds = [compare(i, j) for i in chosen]
                rejected = [(s, axis, pos if forward else len(chosen) + 1, len(chosen) + 1 if forward else pos)
                            for pos, (s, axis, forward, _, _) in enumerate(bonds, 1) if s > 1]
                if rejected:
                    s, axis, first, second = max(rejected)
                    if worst_rejected is None or s > worst_rejected[0]:
                        worst_rejected = s, axis, f"{first}번", f"{second}번"
                    continue
                if any(diff < minimum for _, _, _, diff, _ in bonds):
                    continue
                yield (round(max(score, own_scores[j], *(join[0] for join in bonds)), 2),
                       negative_spread - sum(join[4] for join in bonds),
                       negative_diff - sum(join[3] for join in bonds), (*chosen, j))

    for target in range(2, count + 1):
        if not states:
            break
        next_states = extensions(states)
        if target == count:
            found = min(next_states, default=None)
            if found is not None:
                best = found
            break
        states = list(next_states) if limit is None else nsmallest(limit + 1, next_states)
        if not states:
            break
        if limit is not None and len(states) > limit:
            complete = False
            states.pop()
        best = min(states)
    chosen = best[-1]
    return [tiles[i] for i in chosen], [points[i] for i in chosen[1:]], complete, worst_rejected


def seam_check(id, scores, success):
    severity = max((edge["severity"] for edge in scores), key=("pass", "warning", "fail").index)
    details = list(dict.fromkeys(edge["detail"] for edge in scores if edge["severity"] == severity))
    return {"id": id, "ok": severity != "fail", "severity": severity,
            "detail": success if severity == "pass" else " · ".join(details)}


def picture_checks(img, settings, colors, skips=None):
    bad = off_palette(img, colors)
    rows = [fits_check(img, settings), {"id": "palette", "ok": bad == 0, "detail": f"팔레트 밖 색 {bad}개"}]
    if wants_check(skips, "alpha"):
        empty = int((img[..., 3] != 255).sum())
        rows.append({"id": "alpha", "ok": empty == 0, "detail": f"빈 칸이나 반투명한 칸 {empty}개"})
    return rows


def tile_checks(tiles, settings, colors, swatch, skips=None, *, both_axes=False):
    """game-workbench material_tile.py checks of a variant row; `swatch` picks the route. Returns rows and material.json."""
    count = len(tiles)
    settings = {**settings, "variants": count}
    row = np.concatenate(tiles, axis=1)
    meta = {"version": 1, "tileSize": settings["tileSize"], "repeat": settings["repeat"], "variants": count, "seams": []}
    repeat = "both" if both_axes else settings["repeat"]
    checks = picture_checks(row, settings, colors, skips)
    if wants_check(skips, "variants"):
        checks.append(variants_check(tiles))
    if not swatch and wants_check(skips, "edges"):
        checks.append({"id": "edges", "ok": identical_edges(tiles, settings["repeat"]), "detail": "반복 방향의 가장자리가 모든 변형에서 같음"})
    texture_check = None
    if both_axes:
        from box_wall import SYNTHESIS, material_texture_spread
        from stage import check
        caption = "재질 밝기 차이"
        if skips is None or skips.wants("materialTexture", caption, "notice"):
            limit = SYNTHESIS["checks"]["texture"]
            flat = [str(i) for i, tile in enumerate(tiles, 1) if material_texture_spread(tile[..., :3]) < limit]
            texture_check = check("materialTexture", caption, not flat,
                                  f"밝기 차이가 작은 변형: {', '.join(flat)}번" if flat else "모든 변형에 밝기 차이가 있습니다.",
                                  "알림" if flat else "맞음", level="notice")
    seam_id = "selfSeams" if swatch else "seams"
    if wants_check(skips, seam_id):
        seams = [seam_scores(tile, repeat) for tile in tiles]
        meta["seams"] = seams
        scores = [edge for edges in seams for edge in edges]
        seam = seam_check(seam_id, scores, "반복 방향의 이음새 점수 1 이하")
        details = [edge["detail"] for edge in scores if edge["severity"] != "pass"]
        if not swatch and details:
            seam["detail"] = " · ".join(dict.fromkeys(details))
        checks.append(seam)
    if swatch and len(tiles) > 1 and wants_check(skips, "mixedSeams"):
        mixed = mixed_seams([seam_profiles(tile, repeat) for tile in tiles])
        meta["mixedSeams"] = mixed
        pair_checks = [{**join, "detail": f"{mixed_label(join['axis'], str(join['from']) + '번', str(join['to']) + '번')} {join['score']:.2f} / 1.00"}
                       for join in mixed]
        checks.append(seam_check("mixedSeams", pair_checks, "섞어 붙인 모든 이음새 점수 1 이하"))
    rows = [as_check(row, notice=both_axes and row["id"] == "variants" and not row["ok"]) for row in checks]
    if texture_check is not None:
        rows.append(texture_check)
    return rows, meta


def review_tiles(tiles, review):
    size = tiles[0].shape[0]
    for i, tile in enumerate(tiles, 1):
        picture = Image.fromarray(np.tile(tile, (3, 3, 1))).resize((size * 12, size * 12), Image.Resampling.NEAREST)
        review("tiled-3x3-4x.png" if i == 1 else f"tiled-{i}-3x3-4x.png", f"변형 {i} · 3×3 반복 · 4배", picture)


def confirmed_problem(img, settings, colors, skips=None):
    checks = picture_checks(img, {**settings, "variants": 1}, colors, skips)
    if img.shape[:2] != (settings["tileSize"], settings["tileSize"]):
        checks[0] = {**checks[0], "ok": False}
    rows = [as_check(row) for row in checks]
    for row in rows:
        if not row["ok"]:
            row["text"] += " 손질에서 고쳐 주세요."
    return rows, not all(row["ok"] for row in rows)


def start(folder, spec, args, review, *, skips=None):
    """material-start: cut the variants from the swatch (2–5 variants) or make palette-swap drafts."""
    settings, colors = spec["material"], spec["criteria"]["palette"]["colors"]
    size = settings["tileSize"]
    count = int(args.get("variants") or settings["variants"])
    picture = load_rgba(folder / "picture.png")
    rows, broken = confirmed_problem(picture, settings, colors, skips)
    if broken:
        return rows, {"tiles": []}
    swatch_file = folder / "swatch.png"
    out = folder / "out" / "tiles"
    out.mkdir(parents=True, exist_ok=True)
    cuts = [None] * count
    if args.get("directMaterial"):
        swatch = load_rgba(swatch_file)
        if swatch.shape[:2] != (size, size * settings["variants"]):
            raise ValueError("직접 그린 재질의 변형 격자가 설정과 다릅니다.")
        tiles = [picture, *(swatch[:, i * size:(i + 1) * size] for i in range(1, count))]
        cuts = [{"x": i * size, "y": 0} for i in range(count)]
        route = True
    elif 2 <= count <= 5 and swatch_file.is_file():
        swatch = to_palette(load_rgba(swatch_file), colors)
        if min(swatch.shape[:2]) < size * 2:
            raise ValueError("픽셀 단계의 견본이 타일 2×2칸보다 작습니다.")
        anchor = next(((x, y) for y in range(swatch.shape[0] - size + 1) for x in range(swatch.shape[1] - size + 1)
                       if np.array_equal(swatch[y:y + size, x:x + size], picture)), None)
        tiles, crops, complete, rejected = pick_swatch_tiles(swatch, picture, {**settings, "variants": count}, anchor)
        if len(tiles) < count:
            found = f"요청 {count}장 중 함께 쓸 수 있는 타일 {len(tiles)}장" + ("" if complete else " (일부 조합 검사)")
            worst = (f"{mixed_label(*rejected[1:])} {rejected[0]:.2f} / 1.00"
                     if rejected else "이음새를 비교할 만큼 무늬가 다른 후보가 부족합니다")
            text = f"{found} · {worst}. 찾은 장수로 만들거나 손질에서 그림을 고쳐 주세요."
            failed = as_check({"id": "swatchVariants", "ok": False, "detail": text}, f"{len(tiles)}장 / {count}장")
            return [*rows, failed], {"tiles": [], "found": len(tiles), "failure": {
                "cause": "design", "result": "견본에서 요청한 장수의 변형을 찾지 못했습니다.", "reason": text,
                "judgment": "작업본은 손질 그림 한 장 그대로입니다.", "next": f"찾은 {len(tiles)}장으로 만들거나 손질에서 그림을 고쳐 주세요."}}
        cuts = [None, *({"x": int(x), "y": int(y)} for x, y in crops)]
        route = True
    else:
        row = make_variants(picture, count, colors)
        tiles = [row[:, i * size:(i + 1) * size] for i in range(count)]
        route = False
    files = []
    for i, tile in enumerate(tiles, 1):
        Image.fromarray(np.ascontiguousarray(tile)).save(out / f"{i}.png")
        files.append({"file": f"tiles/{i}.png", "cut": cuts[i - 1]})
    checks, meta = tile_checks(tiles, settings, colors, route, skips, both_axes=bool(args.get("directMaterial")))
    review_tiles(tiles, review)
    return checks, {"tiles": files, "material": meta}


def check_tiles(folder, spec, args, review, *, skips=None):
    """material-check: the checks of the variants as the 05 draft has them now."""
    settings, colors = spec["material"], spec["criteria"]["palette"]["colors"]
    paths = sorted((folder / "tiles").glob("*.png"), key=lambda path: int(path.stem))
    if not paths:
        raise ValueError("검사할 변형이 없습니다.")
    tiles = [load_rgba(path) for path in paths]
    if any(tile.shape != tiles[0].shape for tile in tiles):
        raise ValueError("변형의 크기가 서로 다릅니다.")
    checks, meta = tile_checks(tiles, settings, colors, args.get("swatch") is not None, skips,
                               both_axes=bool(args.get("directMaterial")))
    review_tiles(tiles, review)
    return checks, {"material": meta}
