"""W71: a drawn motion's reference sheets and fitting the AI's sheet to the pose pictures (motion.py draw-*)."""
import json
from pathlib import Path
import sys

import numpy as np
import pytest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from motion import box_of, draw_fit, draw_sheet

INK = (40, 40, 40, 255)
SKIN = (220, 180, 140, 255)
PALETTE = ["#282828", "#dcb48c"]
W, H = 16, 20
S = max(W, H)  # the reference cells are square (리뷰 5)


def figure(top, left, height=12, width=6):
    image = np.zeros((H, W, 4), np.uint8)
    image[top:top + height, left:left + width] = SKIN
    image[top:top + 2, left:left + width] = INK
    return image


def save(folder, name, array):
    Image.fromarray(array).save(folder / name)


def setup(folder, poses, *, air=(), size=None, neighbours=None):
    size = size or int(np.ceil(np.sqrt(len(poses))))
    save(folder, "base.png", figure(H - 12, 5))
    for i, pose in enumerate(poses, 1):
        save(folder, f"pose-{i}.png", pose)
    cuts = [{"number": i, "cutId": f"cut-{i}", "air": i in air, "model": False} for i in range(1, len(poses) + 1)]
    spec = {"size": size, "palette": PALETTE, "ground": "floor", "cuts": cuts}
    if neighbours:
        spec["neighbours"] = neighbours
    (folder / "motion.json").write_text(json.dumps(spec))
    (folder / "out").mkdir()
    return size


def ai_sheet(folder, cells, size, scale, shifts):
    """The AI's sheet: each pose picture scaled up `scale` times and moved `shift` (in output pixels) in its cell."""
    cw = ch = S * scale
    sheet = Image.new("RGBA", (cw * size, ch * size))
    for i, (cell, (sx, sy)) in enumerate(zip(cells, shifts)):
        if cell is None:
            continue
        square = Image.new("RGBA", (S, S))
        square.paste(Image.fromarray(cell), ((S - W) // 2, S - H))
        big = square.resize((cw, ch), Image.Resampling.NEAREST)
        sheet.paste(big, (i % size * cw + sx, i // size * ch + sy), big)
    sheet.save(folder / "out" / "candidate-1.png")


def test_sheet_is_square_with_empty_cells_left_clear(tmp_path):
    poses = [figure(H - 12, 5), figure(H - 13, 6)]
    setup(tmp_path, poses, neighbours=[{"before": "pose-1.png", "after": None}])
    (tmp_path / "now-1.png").write_bytes((tmp_path / "pose-1.png").read_bytes())
    draw_sheet(tmp_path)
    spec = json.loads((tmp_path / "motion.json").read_text())
    zoom = spec["zoom"]
    with Image.open(tmp_path / "reference-02-pose.png") as sheet:
        assert sheet.size == (S * zoom * 2, S * zoom * 2)
        assert np.asarray(sheet.convert("RGBA"))[S * zoom:, :, 3].max() == 0
    with Image.open(tmp_path / "reference-04-now.png") as now:
        assert now.size == (S * zoom * 3, S * zoom)
    assert not (tmp_path / "reference-03-model.png").exists()


def test_fit_brings_scaled_and_moved_cuts_back_onto_their_pose(tmp_path):
    poses = [figure(H - 12, 5), figure(H - 12, 7), figure(H - 14, 4, height=10), figure(H - 12, 6)]
    size = setup(tmp_path, poses)
    # 4x larger, each cut moved inside its cell
    ai_sheet(tmp_path, poses, size, 4, [(4, -8), (-8, 0), (0, 4), (12, -4)])
    draw_fit(tmp_path)
    report = json.loads((tmp_path / "import.json").read_text())
    assert report["step"] == 4
    for i, pose in enumerate(poses, 1):
        frame = np.asarray(Image.open(tmp_path / f"frame-{i}.png").convert("RGBA"))
        assert (frame[..., 3] > 0).tolist() == (pose[..., 3] > 0).tolist(), i
        assert report["cuts"][i - 1]["overlap"] == 1


def test_grounded_cut_keeps_the_floor_row(tmp_path):
    # The AI drew the cut 1 output pixel block too high: a grounded cut is not moved up or down to match better.
    poses = [figure(H - 12, 5)]
    size = setup(tmp_path, poses)
    ai_sheet(tmp_path, poses, size, 4, [(0, -12)])
    draw_fit(tmp_path)
    frame = np.asarray(Image.open(tmp_path / "frame-1.png").convert("RGBA"))
    assert np.nonzero(frame[..., 3].any(1))[0][-1] == H - 1


def test_fit_reports_when_the_drawing_cannot_fit_above_the_floor(tmp_path):
    pose = figure(0, 5, height=H - 3)
    drawn = figure(1, 5, height=H - 2)
    size = setup(tmp_path, [pose, pose], air={2})
    spec_path = tmp_path / "motion.json"
    spec = json.loads(spec_path.read_text())
    spec["groundY"] = H - 5
    spec_path.write_text(json.dumps(spec))
    ai_sheet(tmp_path, [drawn, drawn], size, 4, [(0, 0), (0, 0)])

    draw_fit(tmp_path)

    grounded, air = json.loads((tmp_path / "import.json").read_text())["cuts"]
    assert grounded["belowFloor"] == 2
    assert grounded["clipped"] == 0
    assert grounded["touches"] is False
    assert grounded["sizeOff"] is False
    assert "belowFloor" not in air
    alpha = np.asarray(opened_frame(tmp_path))[..., 3] > 0
    assert np.count_nonzero(alpha) == np.count_nonzero(drawn[..., 3])
    assert box_of(alpha)[3] == spec["groundY"] + 1 + grounded["belowFloor"]


def test_air_cut_follows_its_pose_up_and_down(tmp_path):
    poses = [figure(H - 12, 5), figure(H - 16, 5)]
    size = setup(tmp_path, poses, air={2})
    ai_sheet(tmp_path, poses, size, 4, [(0, 0), (0, 8)])
    draw_fit(tmp_path)
    frame = np.asarray(Image.open(tmp_path / "frame-2.png").convert("RGBA"))
    assert (frame[..., 3] > 0).tolist() == (poses[1][..., 3] > 0).tolist()


def test_one_cut_uses_the_cell_scale(tmp_path):
    # One cut with a raised arm drawn taller than its pose: the body keeps the cell's scale instead of shrinking,
    # and the cut is said to differ in size.
    pose = figure(H - 12, 5)
    size = setup(tmp_path, [pose])
    drawn = pose.copy()
    drawn[H - 15:H - 12, 5] = INK
    ai_sheet(tmp_path, [drawn], size, 4, [(0, 0)])
    draw_fit(tmp_path)
    report = json.loads((tmp_path / "import.json").read_text())
    assert report["step"] == 4
    assert report["cuts"][0]["sizeOff"] is True
    frame = np.asarray(Image.open(tmp_path / "frame-1.png").convert("RGBA"))
    assert np.count_nonzero(frame[..., 3]) == np.count_nonzero(drawn[..., 3])


def test_empty_cell_is_left_undrawn_and_the_rest_come_in(tmp_path):
    poses = [figure(H - 12, 5), figure(H - 12, 6), figure(H - 12, 7)]
    size = setup(tmp_path, poses)
    ai_sheet(tmp_path, [poses[0], None, poses[2]], size, 4, [(0, 0)] * 3)
    draw_fit(tmp_path)
    report = json.loads((tmp_path / "import.json").read_text())
    assert [c["drawn"] for c in report["cuts"]] == [True, False, True]
    assert not (tmp_path / "frame-2.png").exists()


def test_cut_past_the_canvas_is_clipped_and_counted(tmp_path):
    pose = figure(H - 12, 10)
    size = setup(tmp_path, [pose])
    wide = np.zeros((H, W + 8, 4), np.uint8)
    wide[H - 12:, 10:22] = SKIN
    sheet = Image.fromarray(wide).resize(((W + 8) * 4, H * 4), Image.Resampling.NEAREST)
    canvas = Image.new("RGBA", (W * 4 * size, H * 4 * size))
    canvas.paste(sheet.crop((0, 0, W * 4, H * 4)), (0, 0))
    canvas.save(tmp_path / "out" / "candidate-1.png")
    draw_fit(tmp_path)
    report = json.loads((tmp_path / "import.json").read_text())
    assert report["cuts"][0]["touches"] is True


def test_one_cut_on_a_canvas_that_is_not_square_keeps_its_size(tmp_path):
    """리뷰 5: a 16x20 canvas, a square answer with one cut: the 6x12 figure comes back 6x12, not shrunk by the width."""
    poses = [figure(H - 12, 5)]
    size = setup(tmp_path, poses)
    ai_sheet(tmp_path, poses, size, 4, [(0, 0)])
    draw_fit(tmp_path)
    report = json.loads((tmp_path / "import.json").read_text())
    assert report["cuts"][0]["sizeOff"] is False
    alpha = np.asarray(Image.open(tmp_path / "frame-1.png").convert("RGBA"))[..., 3] > 0
    rows, cols = np.nonzero(alpha.any(1))[0], np.nonzero(alpha.any(0))[0]
    assert (rows[-1] - rows[0] + 1, cols[-1] - cols[0] + 1) == (12, 6)
    assert rows[-1] == H - 1


def test_wide_canvas_leaves_room_below_the_feet(tmp_path):
    """W74f: a 28x12 canvas (a quadruped's) sits in the middle of its square cell, not on its bottom edge, so feet the AI
    draws a little lower still fit in the cell; all cells keep the same floor row and the fit comes back as before."""
    wide_w, wide_h = 28, 12
    side = max(wide_w, wide_h)
    body = np.zeros((wide_h, wide_w, 4), np.uint8)
    body[4:wide_h, 6:22] = SKIN
    body[4:6, 6:22] = INK
    save(tmp_path, "base.png", body)
    save(tmp_path, "pose-1.png", body)
    save(tmp_path, "pose-2.png", body)
    cuts = [{"number": i, "cutId": f"cut-{i}", "air": False, "model": False} for i in (1, 2)]
    (tmp_path / "motion.json").write_text(json.dumps({"size": 2, "palette": PALETTE, "ground": "floor", "cuts": cuts}))
    (tmp_path / "out").mkdir()
    draw_sheet(tmp_path)
    zoom = json.loads((tmp_path / "motion.json").read_text())["zoom"]
    with Image.open(tmp_path / "reference-02-pose.png") as sheet:
        alpha = np.asarray(sheet.convert("RGBA"))[..., 3] > 0
    cell = side * zoom
    for k in (0, 1):
        rows = np.nonzero(alpha[:cell, k * cell:(k + 1) * cell].any(1))[0]
        below = cell - 1 - rows[-1]
        assert below == (side - wide_h) // 2 * zoom, k
    # The AI answers with the reference as it is: each cut comes back where its pose is.
    (tmp_path / "out" / "candidate-1.png").write_bytes((tmp_path / "reference-02-pose.png").read_bytes())
    draw_fit(tmp_path)
    report = json.loads((tmp_path / "import.json").read_text())
    for i in (1, 2):
        assert report["cuts"][i - 1]["touches"] is False
        frame = np.asarray(Image.open(tmp_path / f"frame-{i}.png").convert("RGBA"))
        assert (frame[..., 3] > 0).tolist() == (body[..., 3] > 0).tolist(), i

@pytest.mark.parametrize("count", [1, 2, 3])
def test_wide_draw_matches_base_width_despite_taller_poses(tmp_path, count):
    width, height = 40, 18
    body = np.zeros((height, width, 4), np.uint8)
    body[8:16, 3:37] = SKIN
    save(tmp_path, "base.png", body)
    (tmp_path / "out").mkdir()
    size = 1 if count == 1 else 2
    side = width * 5
    (tmp_path / "motion.json").write_text(json.dumps({"size": size, "cuts": [{}] * count}))
    sheet = Image.new("RGBA", (side * size, side * size))
    for i in range(count):
        pose = body.copy()
        pose[2:8, 5 + i:11 + i] = SKIN
        save(tmp_path, f"pose-{i + 1}.png", pose)
        cell = Image.fromarray(body).resize((width * 4, height * 4), Image.Resampling.NEAREST)
        sheet.paste(cell, (i % size * side, i // size * side + 44))
    sheet.save(tmp_path / "out" / "candidate-1.png")
    draw_fit(tmp_path)
    assert json.loads((tmp_path / "import.json").read_text())["step"] == 4
    assert box_of(np.array(opened_frame(tmp_path))[..., 3] > 0) == (3, 8, 37, 16)


def opened_frame(folder):
    with Image.open(folder / "frame-1.png") as frame:
        return frame.copy()


def test_overflow_is_counted_and_the_crop_stays_canvas_sized(tmp_path):
    pose = figure(H - 12, 5)
    setup(tmp_path, [pose])
    wider = np.zeros((S, S, 4), np.uint8)
    wider[H - 12:, 1:19] = SKIN
    Image.fromarray(wider).resize((S * 4, S * 4), Image.Resampling.NEAREST).save(tmp_path / "out" / "candidate-1.png")
    draw_fit(tmp_path)
    cut = json.loads((tmp_path / "import.json").read_text())["cuts"][0]
    assert cut["clipped"] == 24
    frame = opened_frame(tmp_path)
    assert frame.size == (W, H)
    assert np.count_nonzero(np.array(frame)[..., 3]) == np.count_nonzero(wider[..., 3]) - cut["clipped"]
    assert "celAt" not in cut


def test_grounded_cut_keeps_its_pixels_when_better_overlap_would_clip_them(tmp_path):
    drawn = figure(H - 12, 5, width=5)
    drawn[H - 12, 0] = INK
    pose = np.zeros_like(drawn)
    pose[:, :-2] = drawn[:, 2:]
    size = setup(tmp_path, [pose])
    ai_sheet(tmp_path, [drawn], size, 4, [(0, -4)])
    draw_fit(tmp_path)
    cut = json.loads((tmp_path / "import.json").read_text())["cuts"][0]
    assert cut["clipped"] == 0
    assert cut["touches"] is False
    alpha = np.asarray(opened_frame(tmp_path))[..., 3] > 0
    assert np.count_nonzero(alpha) == np.count_nonzero(drawn[..., 3])
    assert box_of(alpha)[3] == box_of(pose[..., 3] > 0)[3]
