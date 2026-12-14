"""Guide limits for the cut, hidden fill, and review."""
from hashlib import sha256
from pathlib import Path
import shutil
import sys

import numpy as np
from PIL import Image
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import rig
import rig2d
from rig_io import read_json, write_json
import split
from split_pkg import segment
from split_pkg.flex_review import flex
from split_pkg.geometry import part_text
from split_pkg.guides import GuideStop, load_guides
from split_pkg.hidden_fill import DRAW_KEYS, complete, hidden_of, whole

FIXTURES = Path(__file__).resolve().parent / "fixtures"
REQUEST = {"base": "base.png", "skeleton": "rig.json"}
ARM = ["arm_r_up", "arm_r_lo", "hand_r"]
FAR = ["flip_l_up", "flip_l_lo"]
NEAR = ["flip_r_up", "flip_r_lo"]
COLOUR = (120, 75, 45, 255)
FRONT = (210, 115, 60, 255)


def capsule(shape, start, end, width):
    yy, xx = np.indices(shape)
    offset = np.stack([xx, yy], axis=-1) - start
    axis = np.subtract(end, start)
    along = np.clip((offset @ axis) / (axis @ axis), 0, 1)
    return ((offset - along[..., None] * axis) ** 2).sum(-1) <= (width / 2) ** 2 + 1e-10


def write_guides(root, *groups):
    height, width = groups[0][2].shape
    names = [s["part"] for s in read_json(root / "rig.json")["slots"]]
    rows = []
    for group, parts, mask in groups:
        spans = []
        for y, row in enumerate(mask):
            starts, ends = np.flatnonzero(np.diff(np.r_[False, row, False])).reshape(-1, 2).T
            spans.extend([y, int(start), int(end - 1)] for start, end in zip(starts, ends))
        rows.append({"id": group, "parts": sorted(parts, key=names.index), "spans": spans})
    write_json(root / "guides.json", {"v": 1, "height": height, "width": width, "groups": rows})


def copied_fixture(tmp_path, name):
    return shutil.copytree(FIXTURES / name, tmp_path / name)


def cut(root, out):
    out.mkdir()
    result = split.parts_split(REQUEST, root, out)
    assert "guide_problems" not in result, result
    skeleton, parts = rig2d.load(out)
    slots, images = split.layout(skeleton, parts)
    names = [s["part"] for s in slots]
    top = np.full(images[0].shape[:2], -1)
    for i, img in enumerate(images):
        top[img[..., 3] > 0] = i
    return skeleton, parts, slots, dict(zip(names, images)), top


@pytest.mark.parametrize("fixture,expected", [
    ("w75_seal", "c9f9843271e9009cb8e830ce6e879b165bec3c206dc132c5468433ff5ddd5306"),
    ("w76_rust", "ffa5ef73d5ba1d66e10bd069d2abd6ac5a4662b21537afe9755af86ca746150a"),
])
def test_legacy_cut_is_byte_identical(tmp_path, fixture, expected):
    out = tmp_path / "out"
    cut(FIXTURES / fixture, out)
    digest = sha256()
    for path in sorted(out.rglob("*")):
        if path.is_file():
            digest.update(path.relative_to(out).as_posix().encode() + b"\0")
            digest.update(path.read_bytes() + b"\0")
    assert digest.hexdigest() == expected


def test_seal_far_flipper_releases_the_bell_and_keeps_the_near_flipper(tmp_path):
    root = copied_fixture(tmp_path, "w75_seal")
    base, _, _, _ = split.inputs(REQUEST, root)
    _, _, slots, _, old_top = cut(root, tmp_path / "before")
    limit = capsule(base.shape[:2], (104, 48), (118, 57), 7)
    write_guides(root, ("far", FAR, limit))
    skeleton, parts, _, images, top = cut(root, tmp_path / "after")
    far = np.logical_or.reduce([images[n][..., 3] > 0 for n in FAR])
    brass = {(94, 44, 30), (138, 63, 34), (176, 106, 82), (58, 30, 26)}
    bell = [(y, x) for y in range(46, 56) for x in range(112, 128)
            if base[y, x, 3] and tuple(base[y, x, :3]) in brass]
    assert len(bell) == 53
    assert far.any() and not (far & ~limit).any()
    assert not far[22, 102:112].any()
    assert not far[18:43, 120:].any()
    assert not any(far[y, x] for y, x in bell)
    tracked = {45: (103, 106), 46: (102, 108), 47: (101, 108), 48: (101, 107),
               49: (101, 107), 50: (102, 107), 51: (103, 107), 52: (104, 107),
               53: (106, 107), 56: (113, 114), 57: (113, 115), 58: (114, 116)}
    near = [i for i, s in enumerate(slots) if s["part"] in NEAR]
    assert sum(b - a for a, b in tracked.values()) == 46
    for y, (a, b) in tracked.items():
        assert np.isin(old_top[y, a:b], near).all()
        np.testing.assert_array_equal(top[y, a:b], old_top[y, a:b])
    np.testing.assert_array_equal(split.composite(skeleton, parts), base)


def lifted(cut_result):
    skeleton, parts, slots, images, _ = cut_result
    return next(image[..., 3] > 0 for label, image, _ in
                flex(skeleton, parts, list(images.values()), slots)["arm_r"] if label == "up")


def test_arm_guide_leaves_the_lifted_torso_intact(tmp_path):
    root = copied_fixture(tmp_path, "w76_rust")
    before = cut(root, tmp_path / "before")
    lifted_before = lifted(before)
    old_images = before[3]
    body = (old_images["torso"][..., 3] > 0) | (old_images["pelvis"][..., 3] > 0)
    limit = capsule(body.shape, (30, 29), (33, 41), 4)
    write_guides(root, ("arm", ARM, limit))
    after = cut(root, tmp_path / "after")
    assert int((body & lifted_before).sum()) == 112
    assert not (body & lifted_before & ~lifted(after)).any()
    assert any(((old_images[n][..., 3] > 0) & ~limit).any() for n in ARM)
    assert all(not ((after[3][n][..., 3] > 0) & ~limit).any() for n in ARM)
    opaque = body_base(root)
    for name, hidden in zip(after[3], hidden_of(list(after[3].values()))):
        if name in ARM:
            assert not (hidden & (~limit | ~opaque)).any()


def body_base(root):
    return np.asarray(Image.open(root / "base.png").convert("RGBA"))[..., 3] > 0


def test_rust_soldier_hand_can_stop_the_cut_and_return_with_a_wider_guide(tmp_path):
    root = copied_fixture(tmp_path, "w76_rust")
    _, _, _, _, old_top = cut(root, tmp_path / "before")
    yy, xx = np.indices(old_top.shape)
    upper = capsule(old_top.shape, (30, 29), (31, 34), 4)
    lower = capsule(old_top.shape, (31, 35), (32, 39), 3)
    hand = (xx - 34) ** 2 + (yy - 41) ** 2 <= 1.5 ** 2
    hand &= ~body_base(root)
    write_guides(root, ("upper", ARM[:1], upper), ("lower", ARM[1:2], lower), ("hand", ARM[2:], hand))
    out = tmp_path / "stop"
    out.mkdir()
    result = split.parts_split(REQUEST, root, out)
    assert [(p["kind"], p["group"]) for p in result["guide_problems"]] == [("empty-group", "hand")]
    assert not list(out.iterdir())

    write_guides(root, ("arm", ARM, capsule(old_top.shape, (30, 29), (34, 43), 5)))
    _, _, slots, _, top = cut(root, tmp_path / "after")
    hand_index = next(i for i, s in enumerate(slots) if s["part"] == "hand_r")
    assert (top == hand_index).sum() == 5
    np.testing.assert_array_equal(top == hand_index, old_top == hand_index)


def quadruped():
    pivots = {"torso": (6, 7), "fl_far": (11, 6), "hl_far": (7, 8),
              "fl_near": (12, 8), "hl_near": (5, 8)}
    order = ["fl_far", "hl_far", "torso", "fl_near", "hl_near"]
    return {"canvas": [20, 16], "char": "네발", "ground_y": 14, "body": "quadruped",
            "bones": [{"name": n, "parent": None if n == "torso" else "torso", "pivot": list(p), "radius": 2}
                      for n, p in pivots.items()],
            "slots": [{"name": n, "part": n, "bone": n} for n in order], "ik": {},
            "symbols": {".": None, "1": "#784b2d", "2": "#d2733c"}}


def test_quadruped_can_cut_with_only_one_guided_leg(tmp_path):
    skeleton = quadruped()
    write_json(tmp_path / "rig.json", skeleton)
    base = np.zeros((16, 20, 4), np.uint8)
    base[4:10, 3:16] = COLOUR
    base[9:14, 4:7] = COLOUR
    base[9:14, 11:14] = FRONT
    Image.fromarray(base).save(tmp_path / "base.png")
    limit = np.zeros(base.shape[:2], bool)
    limit[7:14, 11:14] = True
    write_guides(tmp_path, ("leg", ["fl_near"], limit))
    result, parts, _, images, _ = cut(tmp_path, tmp_path / "out")
    leg = images["fl_near"][..., 3] > 0
    assert leg.any() and not (leg & ~limit).any()
    assert result["bones"] == skeleton["bones"]
    np.testing.assert_array_equal(split.composite(result, parts), base)


def test_no_owner_reports_only_painted_cells_in_the_cli(tmp_path):
    skeleton = quadruped()
    write_json(tmp_path / "rig.json", skeleton)
    base = np.zeros((16, 20, 4), np.uint8)
    base[4:10, 3:16] = COLOUR
    Image.fromarray(base).save(tmp_path / "base.png")
    allowed = np.zeros(base.shape[:2], bool)
    allowed[4:10, 3:16] = True
    allowed[4, 3] = False
    write_guides(tmp_path, ("all", [s["part"] for s in skeleton["slots"]], allowed))
    write_json(tmp_path / "in.json", {"mode": "recut", "sourceHash": "test", "args": {}})
    assert rig.run("recut", tmp_path) == 1
    out = tmp_path / "out"
    result = read_json(out / "result.json")
    assert result["guide_problems"] == [{"kind": "no-owner", "group": "", "cells": [[3, 4]]}]
    assert result["error"] == "받을 부위 없는 픽셀 1"
    assert result["sourceHash"] == "test"
    assert sorted(p.name for p in out.iterdir()) == ["result.json"]
    allowed[4, 3] = True
    write_guides(tmp_path, ("all", [s["part"] for s in skeleton["slots"]], allowed))
    assert rig.run("recut", tmp_path) == 0
    assert read_json(out / "result.json")["ok"]


def test_outside_model_outline_does_not_inflate_whole(tmp_path):
    skeleton = quadruped()
    write_json(tmp_path / "rig.json", skeleton)
    slots = skeleton["slots"]
    images = [np.zeros((16, 20, 4), np.uint8) for _ in slots]
    images[0][5:11, 2:7] = COLOUR
    images[2][4:12, 7:15] = FRONT
    skeleton["model"] = {"parts": ["fl_far"],
                         "silhouettes": {"fl_far": [[x, y] for y in range(4, 12) for x in range(14, 16)]}}
    limit = np.zeros((16, 20), bool)
    limit[:, :12] = True
    write_guides(tmp_path, ("far", ["fl_far"], limit))
    unrestricted = whole(skeleton, slots, images)[0]
    assert (unrestricted & limit).any()
    guided = whole(skeleton, slots, images, load_guides(tmp_path, skeleton))[0]
    assert not guided.any()


@pytest.mark.parametrize("mutation", [
    {"v": True},
    {"width": 19},
    {"groups": [{"id": "leg", "parts": ["unknown"], "spans": []}]},
    {"groups": [{"id": "leg", "parts": ["fl_near", "fl_far"], "spans": []}]},
    {"groups": [{"id": "leg", "parts": ["fl_near", "fl_near"], "spans": []}]},
    {"groups": [{"id": "leg", "parts": ["fl_near"], "spans": [[3, 8, 20]]}]},
    {"groups": [{"id": "leg", "parts": ["fl_near"], "spans": [[3, 8, 9], [3, 9, 12]]}]},
    {"groups": [{"id": n, "parts": ["fl_near"], "spans": []} for n in ("a", "b")]},
    {"groups": [{"id": "leg", "parts": [n], "spans": []} for n in ("fl_near", "fl_far")]},
])
def test_invalid_guides_are_rejected(tmp_path, mutation):
    valid = {"v": 1, "width": 20, "height": 16,
             "groups": [{"id": "leg", "parts": ["fl_near"], "spans": [[3, 8, 9]]}]}
    write_json(tmp_path / "guides.json", {**valid, **mutation})
    with pytest.raises(ValueError, match="울타리"):
        load_guides(tmp_path, quadruped())


def test_votes_and_outline_can_fall_back_to_the_next_part():
    owner = np.array([[0, 0, 0, 0], [1, 2, 2, 0], [1, 1, 1, 0]])
    allow = np.ones((3, *owner.shape), bool)
    allow[0, 1, 1] = False
    assert segment.spread(np.array([[0, 0, 1], [0, -1, 1]]), np.ones((2, 3), bool), allow[:, :2, :3])[1, 1] == 1

    piece = owner == 2
    locked = ~piece
    allow[:, 1, 1] = [True, False, True]
    segment.outline_follows(owner, piece, locked, allow)
    assert owner[1, 1:3].tolist() == [0, 1]

    owner = np.ones((8, 8), int)
    owner[:, :2] = 0
    owner[3, 2:4] = 2
    allow = np.ones((3, *owner.shape), bool)
    allow[1, 3, 2] = False
    # The sliver is surrounded by a majority of part 1, and part 0 is next.
    segment.vote(owner, np.zeros_like(owner), np.zeros_like(owner, bool), set(), np.zeros_like(allow), allow)
    assert owner[3, 2:4].tolist() == [0, 1]


def test_guided_hidden_fill_uses_twin_or_cover_colour(tmp_path):
    skeleton = quadruped()
    write_json(tmp_path / "rig.json", skeleton)
    slots = skeleton["slots"]
    images = [np.zeros((16, 20, 4), np.uint8) for _ in slots]
    images[2][5:11, 7:14] = FRONT
    skeleton["model"] = {"parts": ["fl_far"],
                         "silhouettes": {"fl_far": [[x, y] for y in range(7, 10) for x in range(8, 13)]}}
    limit = np.zeros((16, 20), bool)
    limit[7:10, 9:12] = True
    write_guides(tmp_path, ("far", ["fl_far"], limit))
    guides = load_guides(tmp_path, skeleton)
    for slot in slots:
        write_json(tmp_path / f"{slot['part']}.json", {"at": [0, 0], "rows": ["."]})
    far = tmp_path / "fl_far.json"
    assert np.array_equal(whole(skeleton, slots, images, guides)[0], limit)
    assert complete(skeleton, slots, images, None, tmp_path, guides)["fl_far"] == 9
    assert read_json(far) == {"at": [9, 7], "rows": ["222"] * 3}

    images[3][11:14, 12:15] = COLOUR
    assert complete(skeleton, slots, images, None, tmp_path, guides)["fl_far"] == 9
    assert read_json(far) == {"at": [9, 7], "rows": ["111"] * 3}


@pytest.mark.parametrize("has_model", [False, True])
def test_covered_group_survives_without_visible_pixels(tmp_path, has_model):
    skeleton = quadruped()
    write_json(tmp_path / "rig.json", skeleton)
    base = np.zeros((16, 20, 4), np.uint8)
    base[4:10, 3:16] = FRONT
    Image.fromarray(base).save(tmp_path / "base.png")
    limit = np.zeros(base.shape[:2], bool)
    limit[6:9, 8:11] = True
    write_guides(tmp_path, ("먼 앞다리", ["fl_far"], limit),
                 ("몸통", ["torso"], base[..., 3] > 0))
    write_json(tmp_path / "moves.json", [{"part": "torso",
                                        "cells": [[x, y] for y in range(4, 10) for x in range(3, 16)]}])
    if has_model:
        write_json(tmp_path / "model.json", {"parts": ["fl_far"],
                                           "silhouettes": {"fl_far": [[x, y] for y in range(6, 9) for x in range(8, 11)]}})
    write_json(tmp_path / "in.json", {"mode": "recut", "sourceHash": "test", "args": {}})

    out = tmp_path / "out"
    assert rig.run("recut", tmp_path) == 0, read_json(out / "result.json")
    saved, parts = rig2d.load(out)
    _, images = split.layout(saved, parts)
    covered = images[0][..., 3] > 0
    np.testing.assert_array_equal(covered, limit if has_model else np.zeros_like(limit))
    np.testing.assert_array_equal(split.composite(saved, parts), base)
    checks = {check["id"]: check for check in read_json(out / "checks.json")}
    assert "fl_far" not in checks["emptyParts"]["parts"]
    assert "fl_far 가려짐" in checks["tinyParts"]["detail"]


def test_joint_caps_are_not_samples_for_continued_colour(tmp_path):
    skeleton = quadruped()
    for bone in skeleton["bones"]:
        if bone["name"] == "fl_far":
            bone["pivot"] = [4, 7]
        if bone["name"] == "fl_near":
            bone.update(parent="fl_far", pivot=[9, 7])
    skeleton["tips"] = {"fl_near": [15, 7]}
    skeleton["thickness"] = {"fl_far": 3, "fl_near": 3}
    skeleton["model"] = {"parts": ["fl_near"], "silhouettes": {
        "fl_near": [[x, y] for y in range(5, 10) for x in range(9, 16)]}}
    write_json(tmp_path / "rig.json", skeleton)
    slots = skeleton["slots"]
    images = [np.zeros((16, 20, 4), np.uint8) for _ in slots]
    images[0][5:10, 4:9] = COLOUR
    images[3][6:9, 9:15] = FRONT
    images[4][5:10, 11:17] = COLOUR
    write_guides(tmp_path, ("앞다리", ["fl_near"], np.ones((16, 20), bool)))
    (tmp_path / "parts").mkdir()
    for slot, image in zip(slots, images):
        (tmp_path / "parts" / f"{slot['part']}.json").write_text(
            part_text(image, {v: k for k, v in skeleton["symbols"].items() if v}), encoding="utf-8")
    complete(skeleton, slots, images, None, tmp_path / "parts", load_guides(tmp_path, skeleton))
    _, parts = rig2d.load(tmp_path)
    _, filled = split.layout(skeleton, parts)
    assert (filled[3][..., 3] & images[0][..., 3]).any()
    added = (filled[3][..., 3] > 0) & (images[3][..., 3] == 0) & (images[4][..., 3] > 0)
    assert added.any()
    assert (filled[3][added] == FRONT).all()


def test_vote_skips_joint_neighbour_after_a_fence_rejects_the_first_candidate():
    owner = np.full((15, 16), -1)
    owner[1:4, 1:8] = owner[4:7, 1:4] = 0
    owner[4:7, 7:12] = 1
    owner[7:11, 3:8] = 2
    owner[4:7, 4:7] = owner[7:15, 8:16] = 3
    allow = np.ones((4, *owner.shape), bool)
    allow[0, 4:7, 4:7] = False
    segment.vote(owner, np.zeros_like(owner), np.zeros_like(owner, bool),
                 {frozenset((1, 3))}, np.zeros_like(allow), allow)
    assert (owner[4:7, 4:7] == 2).all()


def test_held_piece_uses_the_next_touching_hand_for_pixels_outside_first_guide():
    names = ["torso", "hand_l", "hand_r"]
    slots = [{"part": n, "bone": n} for n in names]
    skeleton = {"bones": [{"name": f"hand_{side}", "parent": f"arm_{side}_lo"} for side in "lr"],
                "ik": {f"arm_{side}": {"bones": [f"arm_{side}_lo"]} for side in "lr"}}
    owner = np.full((14, 18), -1)
    owner[4:7, 6:10] = owner[:3, 10:14] = 0
    owner[7, 9:11] = 1
    owner[4:7, 5] = 2
    allow = np.ones((3, *owner.shape), bool)
    allow[2, 4:7, 8:10] = False
    segment.held_pieces(owner, skeleton, slots, np.zeros_like(owner, bool), np.zeros_like(allow), allow)
    assert (owner[4:7, 6:8] == 2).all()
    assert (owner[4:7, 8:10] == 1).all()


@pytest.mark.parametrize("change", ["guide", "order"])
def test_draw_and_take_limit_hidden_pixels_and_reject_a_stale_recipe(tmp_path, change):
    skeleton = quadruped()
    write_json(tmp_path / "rig.json", skeleton)
    images = [np.zeros((16, 20, 4), np.uint8) for _ in skeleton["slots"]]
    images[2][4:10, 3:12] = COLOUR
    images[2][4, 3] = FRONT
    images[3][6, 7:9] = FRONT
    (tmp_path / "parts").mkdir()
    for slot, image in zip(skeleton["slots"], images):
        (tmp_path / "parts" / f"{slot['part']}.json").write_text(
            part_text(image, {v: k for k, v in skeleton["symbols"].items() if v}), encoding="utf-8")
    base = images[2].copy()
    base[6, 7:9] = FRONT
    Image.fromarray(base).save(tmp_path / "base.png")
    limit = np.ones(base.shape[:2], bool)
    limit[6, 8] = False
    write_guides(tmp_path, ("몸통", ["torso"], limit))
    recipe = tmp_path / "recipe"
    recipe.mkdir()
    request = {"base": "base.png", "rig": ".", "parts": ["torso"]}
    rows = split.parts_draw(request, tmp_path, recipe)["draw"]
    name = rows[0]["name"]
    meta = f"recipe/draw/{name}.in.json"
    key = (*DRAW_KEYS[read_json(tmp_path / meta)["key"]], 255)
    with Image.open(recipe / f"draw/{name}.in.png") as image:
        pixels = np.array(image)
    assert rows[0]["hidden"] == 1
    assert (pixels == key).all(-1).sum() == 64
    # Simulate the image model also repainting the stale hidden pixel beyond the fence.
    pixels[32:40, 48:64] = FRONT
    Image.fromarray(pixels).save(tmp_path / "candidate.png")
    apply = {**request, "name": name, "metadata": meta, "candidate": "candidate.png"}
    out = tmp_path / "filled"
    out.mkdir()
    report = split.parts_take(apply, tmp_path, out)["take"]
    assert report["ok"] and report["cells"] == 1
    _, parts = rig2d.load(out)
    _, filled = split.layout(skeleton, parts)
    assert filled[2][6, 7:9].tolist() == [list(FRONT), list(COLOUR)]
    # Keep the image and its editable mask identical while changing the recipe's inputs.
    if change == "guide":
        limit[0, 0] = False
        write_guides(tmp_path, ("몸통", ["torso"], limit))
    else:
        skeleton["slots"][:2] = reversed(skeleton["slots"][:2])
        write_json(tmp_path / "rig.json", skeleton)
    stale = tmp_path / "stale"
    stale.mkdir()
    with pytest.raises(ValueError, match="바뀌었습니다"):
        split.parts_take(apply, tmp_path, stale)


def test_guide_stop_lists_each_short_status():
    error = GuideStop([{"kind": "no-owner", "group": "", "cells": [[1, 2], [2, 3]]},
                       {"kind": "empty-group", "group": "오른손", "cells": []}])
    assert str(error).splitlines() == ["받을 부위 없는 픽셀 2", "오른손 울타리 · 비어 있음"]


def test_crumb_recut_respects_the_guide_and_manual_claim(tmp_path, monkeypatch):
    root = copied_fixture(tmp_path, "w76_rust")
    _, _, slots, _, top = cut(root, tmp_path / "before")
    hand = next(i for i, s in enumerate(slots) if s["part"] == "hand_r")
    candidates = np.argwhere(top == hand)
    y_move, x_move = candidates[0].tolist()
    y_lock, x_lock = candidates[1].tolist()
    y_out, x_out = candidates[2].tolist()
    limit = np.ones(top.shape, bool)
    limit[y_out, x_out] = False
    write_guides(root, ("forearm", ["arm_r_lo"], limit))
    write_json(root / "moves.json", [{"part": "hand_r", "cells": [[x_lock, y_lock]]}])
    injected = iter([[{"hidden": "arm_r_lo", "cells": [[x_move, y_move], [x_lock, y_lock], [x_out, y_out]]}], []])
    monkeypatch.setattr(split, "crumb_clusters", lambda *_: next(injected))
    out = tmp_path / "after"
    out.mkdir()
    result = split.parts_split({**REQUEST, "edits": "moves.json"}, root, out)
    assert "guide_problems" not in result
    saved, parts = rig2d.load(out)
    _, images = split.layout(saved, parts)
    forearm = images[next(i for i, s in enumerate(slots) if s["part"] == "arm_r_lo")][..., 3]
    assert forearm[y_move, x_move] and not forearm[y_out, x_out]
    visible = np.full(top.shape, -1)
    for i, image in enumerate(images):
        visible[image[..., 3] > 0] = i
    assert visible[y_lock, x_lock] == hand

    write_json(root / "moves.json", [{"part": "arm_r_lo", "cells": [[x_out, y_out]]}])
    blocked = tmp_path / "blocked"
    blocked.mkdir()
    with pytest.raises(ValueError, match="옮긴 경계가 울타리 밖"):
        split.parts_split({**REQUEST, "edits": "moves.json"}, root, blocked)
    assert not list(blocked.iterdir())


def test_recut_and_review_report_guide_cells_and_joint_positions(tmp_path):
    root = copied_fixture(tmp_path, "w76_rust")
    limit = capsule(body_base(root).shape, (30, 29), (33, 41), 4)
    write_guides(root, ("arm", ARM, limit))
    write_json(root / "in.json", {"mode": "recut", "sourceHash": "test", "args": {}})
    assert rig.run("recut", root) == 0
    out = root / "out"
    checks = {c["id"]: c for c in read_json(out / "checks.json")}
    assert checks["guideBounds"]["ok"] and "partReach" in checks
    assert checks["guideJoints"]["ok"] and checks["guideJoints"]["severity"] == "warning"
    assert all(joint["group"] == "arm" for joint in checks["guideJoints"]["joints"])

    shutil.copyfile(root / "guides.json", out / "guides.json")
    shutil.copyfile(root / "base.png", out / "base.png")
    part = read_json(out / "parts" / "arm_r_up.json")
    part.update(at=[-1, 0], rows=["1"])
    write_json(out / "parts" / "arm_r_up.json", part)
    reviewed = tmp_path / "reviewed"
    reviewed.mkdir()
    report = split.parts_review({"base": "base.png", "rig": "."}, out, reviewed)
    checks = {c["id"]: c for c in report["checks"]}
    assert not checks["guideBounds"]["ok"]
    assert checks["guideBounds"]["detail"] == "울타리 밖 픽셀 1"
    assert checks["guideBounds"]["parts"] == [{"group": "arm", "part": "arm_r_up", "cells": [[-1, 0]]}]
