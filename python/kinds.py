"""Read one aixel kind run folder and write results without touching library state."""
import json
import sys
from pathlib import Path

import kinds_door
import kinds_item
import kinds_material
import kinds_poses
import kinds_prop
import kinds_tileset
import kinds_wall
from stage import Skips, check

MODES = {
    "item": kinds_item.run,
    "prop": kinds_prop.run,
    "poses-prepare": kinds_poses.prepare,
    "poses-outline": kinds_poses.outline,
    "poses-check": kinds_poses.check,
    "material-start": kinds_material.start,
    "material-check": kinds_material.check_tiles,
    "box-material-pattern": kinds_wall.material_pattern,
    "tileset-start": kinds_tileset.start,
    "tileset-check": kinds_tileset.check_tiles,
    "tileset-motion": kinds_tileset.bake_motion,
    "wall": kinds_wall.run,
    "door": kinds_door.run,
}


def write_json(path, value):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def main(folder):
    out = folder / "out"
    out.mkdir(exist_ok=True)
    (out / "result.json").unlink(missing_ok=True)
    (out / "review").mkdir(exist_ok=True)
    request = json.loads((folder / "in.json").read_text(encoding="utf-8"))
    mode = request["mode"]
    result = {"mode": mode, "sourceHash": request["sourceHash"], "review": []}

    def review(name, label, image):
        path = f"review/{name}"
        image.save(out / path)
        result["review"].append({"file": path, "label": label})

    skips = Skips(request)
    try:
        checks, fields, *proposals = MODES[mode](folder, request["spec"], request["args"], review, skips=skips)
        result.update(fields)
        if proposals:
            write_json(out / "proposals.json", proposals[0])
    except Exception as error:
        reason = str(error)
        result["failure"] = {"cause": "tool", "result": "마무리 도구가 실행을 끝내지 못했습니다.", "reason": reason,
                             "judgment": "현재 작업본을 검사하지 못했습니다.", "next": "입력 그림이나 점을 확인하고 다시 실행해 주세요."}
        checks = [check("kindFailure", "마무리 도구", False, reason, "실행 중단", level="block")]
    result["ok"] = all(row["ok"] or row["level"] != "block" for row in checks)
    write_json(out / "checks.json", skips.report(checks))
    write_json(out / "result.json", result)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
