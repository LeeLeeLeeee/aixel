import json
from pathlib import Path
import sys

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from kinds import main
from kinds_tileset import assemble, check_neighbours, motion_blob, save
from pixel import load_rgba
from tileset_geometry import RULES, canvas


WATER = (22, 44, 88, 255)
WAVE = (44, 88, 176, 255)
STONE = (120, 100, 80, 255)
INK = (40, 40, 40, 255)
PALETTE = ["#162c58", "#2c58b0", "#786450", "#282828"]


def fixture(folder, layout):
    settings = {"tileSize": 12, "view": "side", "layout": layout}
    tile = np.full((12, 12, 4), INK, dtype=np.uint8)
    tile[1:-1, 1:-1] = WATER
    tile[6, [0, -1]] = WATER
    tile[1, 1] = (*WATER[:3], 0)
    upper = tile.copy()
    upper[1:-1, 1:-1] = STONE
    upper[1, 1] = tile[1, 1]
    tiles = [tile] * (layout - 1) + [upper]
    for i, piece in enumerate(tiles):
        save(piece, folder / "sheet" / f"{i}.png")
    if layout == 47:
        save(tile, folder / "sheet" / "lower.png")
    save(assemble(tiles, tile, settings), folder / "island.png")
    save(np.full_like(tile, WAVE), folder / "materials" / "lower.png")
    spec = {"kind": "tileset", "tileset": settings, "criteria": {"palette": {"colors": PALETTE}}}
    return spec, tile, upper, tiles


def bake(folder, spec, **changes):
    motion = {"version": 1, "side": "lower", "direction": "down", "cuts": 4, "loopMs": 91,
              "patternFrom": "drawn", "material": None, "mask": None, "pattern": None, **changes}
    (folder / "in.json").write_text(json.dumps({
        "mode": "tileset-motion", "sourceHash": "05", "spec": spec, "args": {"motion": motion},
    }))
    main(folder)
    result = json.loads((folder / "out" / "result.json").read_text())
    return result["motion"], {row["id"]: row for row in json.loads((folder / "out" / "checks.json").read_text())}


@pytest.mark.parametrize("layout", [16, 47])
def test_initial_mask_and_neighbour_checks(tmp_path, layout):
    spec, lower, _, tiles = fixture(tmp_path, layout)
    settings = spec["tileset"]
    mismatches, pairs = check_neighbours(tiles, lower, settings)
    assert not mismatches
    result, checks = bake(tmp_path, spec)
    assert result["maskPairs"] == result["stillPairs"] == pairs
    assert not result["maskMismatches"] and not result["stillMismatches"]
    assert checks["maskNeighbours"]["ok"] and checks["stillNeighbours"]["ok"]
    path = tmp_path / "motion-mask.png"
    mask = load_rgba(tmp_path / "out" / path.name)
    assert mask[0, 0, 3] == 0  # outline
    assert mask[1, 1, 3] == 0  # transparent, even with water underneath
    assert mask[6, 0, 3] == 255  # moving colour reaches the edge
    assert mask[6, 1, 3] == 255
    assert mask.shape[:2] == ((2 if layout == 16 else 7) * 12, 8 * 12)

    mask[6, 11] = 0  # change one of the two matching moving edges
    save(mask, path)
    result, checks = bake(tmp_path, spec, mask=motion_blob(path))
    assert not checks["maskNeighbours"]["ok"]
    assert any(issue["a"] == 0 and issue["direction"] == "right" for issue in result["maskMismatches"])
    assert checks["stillNeighbours"]["ok"]  # the opposite edge is still moving
    tiles[0][0, 11] = STONE
    save(tiles[0], tmp_path / "sheet" / "0.png")
    result, checks = bake(tmp_path, spec, mask=motion_blob(path))
    assert not checks["stillNeighbours"]["ok"]
    assert any(issue["a"] == 0 and issue["direction"] == "right" for issue in result["stillMismatches"])


def test_47_atlas_extra_slots_alpha_and_variants(tmp_path):
    spec, lower, upper, _ = fixture(tmp_path, 47)
    for side, base in (("lower", lower), ("upper", upper)):
        for i in range(1, 5):
            variant = base.copy()
            variant[4, 4] = (WAVE if side == "lower" else STONE) if i < 4 else INK
            save(variant, tmp_path / "variants" / f"{side}-{i}.png")
    pattern = np.full_like(lower, WAVE)
    pattern[0, 0, 3] = 127
    pattern[1, 1, 3] = 128
    pattern[1, 4, 3] = 0
    path = tmp_path / "motion-pattern.png"
    save(pattern, path)
    result, _ = bake(tmp_path, spec, pattern=motion_blob(path))
    assert result["clampedAlpha"] == 2
    assert result["patternSeams"] == {"vertical": 1, "horizontal": 1}
    # The moving variants differ through the pattern's transparent hole in at least one cut.
    assert result["dropVariants"] == {"upper": [0, 1, 2], "lower": []}

    pattern[0, 0, 3] = 255
    pattern[1, 4, 3] = 255
    save(pattern, path)
    result, _ = bake(tmp_path, spec, pattern=motion_blob(path))
    assert result["dropVariants"] == {"upper": [0, 1, 2], "lower": [0, 1, 2]}
    out = tmp_path / "out"
    mask = load_rgba(out / "motion-mask.png")
    assert mask.shape[:2] == (8 * 12, 8 * 12)
    assert mask[6 * 12 + 4, 4, 3] == 255  # lower base comes first
    assert mask[6 * 12 + 4, 12 + 4, 3] == 0  # upper variant
    assert mask[7 * 12 + 3, 3, 3] == 255  # fourth lower variant is on the second row
    assert not mask[7 * 12:, 12:, 3].any()
    assert not mask[5 * 12:6 * 12, 7 * 12:, 3].any()
    for k, ref in enumerate(result["cuts"]):
        assert ref == motion_blob(out / "motion-cuts" / f"{k}.png")
    for label, grid in (("island", RULES["island"]), ("river", RULES["motionRiver"])):
        width, height = canvas(spec["tileset"], grid)
        assert load_rgba(out / result["review"][label]).shape == (height * 4, width, 4)
