from pathlib import Path

import numpy as np


def test_colour_clusters_supply_locations_except_dither(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    image = np.zeros((8, 8, 4), dtype=np.uint8)
    image[3, 3:5] = image[5, 1] = image[6, 6] = (40, 30, 30, 255)
    spec = {
        "stageId": "02-pixel", "width": 8, "height": 8, "characterHeight": 4,
        "fit": "canvas", "dither": [(6, 6)],
    }
    row = next(row for row in stage.inspect(image, spec, ["#281e1e"]) if row["id"] == "clusters")
    assert row["cells"] == [{"x": 1, "y": 5}]
    assert row["cellCount"] == 1


def test_pixel_report_names_palette_changes_and_marks_their_final_cells(tmp_path, monkeypatch):
    import json
    from PIL import Image

    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    image = np.zeros((8, 8, 4), dtype=np.uint8)
    image[:3, :4] = (47, 51, 62, 255)
    image[3:5, :4] = (109, 37, 60, 255)
    image[5, :4] = (18, 18, 19, 255)
    image[6, :2] = (220, 150, 95, 255)
    image[7, 0] = (235, 157, 100, 255)
    Image.fromarray(image).save(tmp_path / "input.png")
    spec = {"stageId": "02-pixel", "fromDesign": True, "width": 8, "height": 8,
            "characterHeight": 8, "fit": "canvas", "palette": ["#121213", "#883f4e", "#443f4c", "#fba566"]}
    (tmp_path / "input.json").write_text(json.dumps(spec), encoding="utf-8")
    stage.main(tmp_path)

    rows = [row for row in json.loads((tmp_path / "checks.json").read_text())["checks"] if row["label"] == "팔레트 맞춤"]
    assert [row["cellCount"] for row in rows] == [12, 8, 2]
    assert [row["level"] for row in rows] == ["notice"] * 3
    assert rows[0]["text"].startswith("디자인 #2f333e → 팔레트 #443f4c · 12칸")
    assert rows[0]["cells"] == [{"x": x, "y": y} for y in range(3) for x in range(4)]
    assert "팔레트 편집기" in rows[0]["text"]


def test_smooth_source_passes_density_and_uses_a_scale_factor(tmp_path, monkeypatch):
    import json
    from PIL import Image

    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    source = np.zeros((168, 54, 4), dtype=np.uint8)
    source[4:164, 7:47] = (44, 48, 59, 255)
    Image.fromarray(source).save(tmp_path / "input.png")
    spec = {"stageId": "02-pixel", "fromDesign": True, "width": 12, "height": 12,
            "characterHeight": 8, "palette": ["#252933"]}
    (tmp_path / "input.json").write_text(json.dumps(spec), encoding="utf-8")
    monkeypatch.setattr(stage.pixel, "detect_grid", lambda image, want: (image, {"gridContrast": 0.01}))
    stage.main(tmp_path)

    rows = json.loads((tmp_path / "checks.json").read_text())["checks"]
    density = next(row for row in rows if row["id"] == "density")
    assert density["ok"]
    assert density["amount"] == "약 20배"
    assert density["text"] == "디자인 그림의 키 160px을 8칸으로 줄였습니다. 격자 없는 그림을 줄였습니다."
    palette = next(row for row in rows if row["label"] == "팔레트 맞춤")
    assert palette["cellCount"] == 16
    assert palette["cells"] == [{"x": x, "y": y} for y in range(3, 11) for x in range(5, 7)]


def test_area_resize_reports_a_source_colour_that_contributed_to_each_output_cell(tmp_path, monkeypatch):
    import json
    from PIL import Image

    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    block = np.zeros((3, 3, 4), dtype=np.uint8)
    block[..., :3] = np.array([[210, 210, 210], [210, 30, 30], [30, 60, 60]])[..., None]
    block[..., 3] = 255
    source = np.pad(np.tile(block, (6, 6, 1)), ((1, 1), (1, 1), (0, 0)))
    Image.fromarray(source).save(tmp_path / "input.png")
    spec = {"stageId": "02-pixel", "fromDesign": True, "width": 10, "height": 10,
            "characterHeight": 6, "palette": ["#000000", "#ffffff"]}
    (tmp_path / "input.json").write_text(json.dumps(spec), encoding="utf-8")
    monkeypatch.setattr(stage.pixel, "detect_grid", lambda image, want: (image, {"gridContrast": 0.01}))
    stage.main(tmp_path)

    result = np.array(Image.open(tmp_path / "result.png"))
    ys, xs = np.nonzero(result[..., 3])
    assert len(xs) == 36
    assert (result[ys, xs, :3] == 0).all()
    rows = [row for row in json.loads((tmp_path / "checks.json").read_text())["checks"] if row["label"] == "팔레트 맞춤"]
    assert [row["cellCount"] for row in rows] == [36]
    assert rows[0]["text"].startswith("디자인 #1e1e1e → 팔레트 #000000 · 36칸")
    assert rows[0]["cells"] == [{"x": int(x), "y": int(y)} for x, y in zip(xs, ys)]


def test_density_factor_uses_the_same_heights_as_its_text(tmp_path, monkeypatch):
    import json
    from PIL import Image

    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    import stage

    source = np.zeros((176, 96, 4), dtype=np.uint8)
    source[8:168, 8:88] = (44, 48, 59, 255)
    Image.fromarray(source).save(tmp_path / "input.png")
    spec = {"stageId": "02-pixel", "fromDesign": True, "width": 10, "height": 10,
            "characterHeight": 6, "palette": ["#252933"]}
    (tmp_path / "input.json").write_text(json.dumps(spec), encoding="utf-8")
    monkeypatch.setattr(stage.pixel, "detect_grid", lambda image, want: (image[::8, ::8], {"gridContrast": 0.7}))
    stage.main(tmp_path)

    rows = json.loads((tmp_path / "checks.json").read_text())["checks"]
    density = next(row for row in rows if row["id"] == "density")
    assert density["amount"] == "약 27배"
    assert density["text"] == "디자인 그림의 키 160px을 6칸으로 줄였습니다."
