"""The Aixel part rig run-folder entry point."""
import argparse
import json
import math
import re
import shutil
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw

import directions
import pixel
import rig2d
import rig_partrig
import split
from rig_io import part_name, read_json, write_json
from split_pkg.flex_review import flex, flex_sheet, limb_names
from split_pkg.geometry import fitted
from split_pkg.guides import GuideStop, load_guides
from split_pkg.joints import joint_checks, joints_image
from stage import Skips

BASE = {"base": "base.png", "rig": "."}
DIRECTIONS = ("n", "ne", "e", "se", "s", "sw", "w", "nw")


def propose(root, out, _scratch, _args):
    if (root / "fit.json").is_file():
        shutil.copyfile(root / "fit.json", out / "fit.json")
        return
    rig = read_json(root / "rig.json")
    if list(pixel.load_rgba(root / "base.png").shape[1::-1]) != rig["canvas"]:
        raise ValueError("기준 그림과 관절의 캔버스가 다릅니다.")
    base, _, line, mats = split.inputs(BASE, root, rig)
    write_json(out / "fit.json", split.propose(base, rig, line, mats))


def joints(root, out, _scratch, args):
    sent = read_json(root / "rig.json")
    base, _, line, mats = split.inputs(BASE, root, sent)
    if list(base.shape[1::-1]) != sent["canvas"]:
        raise ValueError("기준 그림과 관절의 캔버스가 다릅니다.")
    rig = fitted(sent, read_json(root / "fit.json")) if (root / "fit.json").is_file() else sent
    review = out / "review"
    review.mkdir()
    joints_image(base, rig, 8, grid=True).save(review / "joints-8x.png")
    if args.get("limb"):
        limb = part_name(args["limb"])
        if not any(b["name"].startswith(limb) for b in rig["bones"]):
            raise ValueError(f"{limb}에 해당하는 뼈가 없습니다.")
        joints_image(base, rig, 16, grid=True, only=limb).save(review / f"joints-{limb}-16x.png")
    skips = Skips(args)
    write_json(out / "checks.json", skips.report(joint_checks(base, rig, sent, line, mats, skips)))


def work(scratch, name):
    folder = scratch / name
    folder.mkdir()
    return folder


def recut(root, out, scratch, args):
    request = {**BASE, "skeleton": "rig.json", "fillSeams": args.get("fillSeams", False)}
    if (root / "fit.json").is_file():
        request["fit"] = "fit.json"
    if (root / "moves.json").is_file():
        request["edits"] = "moves.json"
    # Review from the new cut while keeping the original joints for the fit report.
    cut = split.parts_split(request, root, out)
    if "guide_problems" in cut:
        raise GuideStop(cut["guide_problems"])
    review = work(scratch, "review")
    rig, parts = rig2d.load(out)
    base, _, line, mats = split.inputs(BASE, root, rig)
    model = read_json(root / "model.json") if (root / "model.json").is_file() else None
    split.review_parts(review, read_json(root / "rig.json"), rig, parts, base, line, mats, skips=Skips(args), model=model,
                       guides=load_guides(root, rig))
    for name in ("review", "checks.json", "recompose.png"):
        (review / name).replace(out / name)
    if request["fillSeams"]:
        write_json(out / "seams.json", cut["seamCells"])
    (out / "base.png").unlink()


def fill_hidden(root, out, scratch, _args):
    filled = work(scratch, "filled")
    split.parts_fill(BASE, root, filled)
    if (root / "model.json").is_file():   # W75: 「모형보다 넓은 부위」 is judged on the filled parts too
        shutil.copyfile(root / "model.json", filled / "model.json")
    if (root / "guides.json").is_file():
        shutil.copyfile(root / "guides.json", filled / "guides.json")
    review = work(scratch, "review")
    split.parts_review(BASE, filled, review)
    (filled / "parts").replace(out / "parts")
    (review / "checks.json").replace(out / "checks.json")


def draw_hidden(root, out, scratch, args):
    staging = work(scratch, "drawing")
    previous = staging / "draw"
    previous.mkdir()
    existing = set()
    for path in (root / "draw").glob("*.in.png"):
        if path.is_file():
            existing.add(path.name)
            (previous / path.name).touch()
    recipe = split.parts_draw({**BASE, **({"parts": args["parts"]} if "parts" in args else {})}, root, staging)
    target = out / "draw"
    target.mkdir()
    (previous / "whole.png").replace(target / "whole.png")
    for row in recipe["draw"]:
        name = row["name"]
        png = f"{name}.in.png"
        if png in existing:
            raise ValueError(f"이미 만든 가려진 곳 그림입니다: {name}")
        (previous / png).replace(target / png)
        meta = f"{name}.in.json"
        (previous / meta).replace(target / meta)
        # M29: the model's outline of the part, which the prompt names as the third image.
        shape = previous / f"{name}.shape.png"
        if shape.is_file():
            shape.replace(target / shape.name)
        (target / f"{name}.prompt.txt").write_text(read_json(target / meta)["prompt"], encoding="utf-8")


def take_drawn(root, out, scratch, args):
    name = part_name(args.get("name"))
    taken = work(scratch, "taken")
    result = split.parts_take({**BASE, "name": name, "candidate": f"draw/{name}.png",
                               "metadata": f"draw/{name}.in.json"}, root, taken)["take"]
    path = f'parts/{part_name(result["part"])}.json'
    (out / "parts").mkdir()
    (out / "draw").mkdir()
    (taken / path).replace(out / path)
    write_json(out / "draw" / f"{name}.take.json", result)


LOOK_PROMPT = """첫 그림은 픽셀 캐릭터입니다. 둘째 그림은 이 캐릭터를 애니메이션용 부위로 나눈 뒤 부위를 하나씩 떼어 놓은 것입니다(회색 그림자가 전체 몸, 칸 위 글자가 부위 이름입니다. arm=팔, leg=다리, up=위쪽(위팔·허벅지), lo=아래쪽(아래팔·정강이), far=그림에서 먼 쪽, near=그림에서 가까운 쪽, l=캐릭터의 왼쪽, r=캐릭터의 오른쪽, hand=손, foot=발, pelvis=골반, torso=몸통, neck=목, head=머리, 그 밖의 이름은 그대로 읽습니다).
셋째 그림이 있으면 팔다리마다 관절을 크게 꺾어 본 전신을 보여 줍니다. 한 줄이 한 팔다리이고(줄 위 글자가 그 팔다리 이름), 왼쪽부터 원래 자세, 앞으로 60°, 뒤로 45°, 가운데 관절 60° 굽힘, 위로 들기입니다.
볼 부위: {parts}
애니메이션에서는 부위가 관절을 축으로 돌기 때문에, 각 부위는 다른 부위에 가려졌던 곳까지 온전한 모양이어야 합니다. 부위마다 해부적으로, 물리적으로 온전한지 봅니다. 특히 셋째 그림에서 어느 칸에 잘린 면·틈·남의 덩어리·끊긴 팔다리가 보이는지 봅니다.
- 빠진 곳: 관절에서 관절까지 이어지지 않거나 덩어리가 빠짐, 꺾으면 팔다리가 끊김
- 남의 덩어리: 다른 부위에 들어가야 할 덩어리를 품고 있음(어느 부위로 옮길지 적음)
- 잘린 면: 칼로 자른 듯 반듯한 면이 있어 움직이면 단면이 드러남
- 굵기·모양: 굵기가 이어지지 않거나 그 부위로 읽히지 않는 모양
- 관절 겹침: 관절 끝이 둥글지 않아 돌리면 이웃 부위와 틈이 생김
- 채운 색: 가려졌던 곳이 한 가지 색 판이거나 무늬·음영·외곽선이 끊겨, 드러나면 그 부위의 그림으로 읽히지 않음
문제가 있는 부위만 적고(같은 부위의 다른 문제는 따로), part, kind, pose, severity, note를 반환합니다. pose는 rest, fwd60, back45, bend60, up 중 하나입니다. 움직이면 바로 눈에 띄면 visible, 크게 확대해야 보이는 자잘한 것이면 minor로 적습니다. note에 보이는 곳과 고칠 방법을 한국어로 짧게 씁니다. 문제가 없으면 problems를 빈 배열로 반환합니다.
"""


def look_input(root, out, scratch, args):
    review = work(scratch, "review")
    native_only = args.get("reviewOnly", False)
    report = split.parts_review(BASE, root, review, skips=Skips(args), look=not native_only)
    (review / "checks.json").replace(out / "checks.json")
    target = out / "look"
    if native_only:
        if any(check["id"] == "flex" and check["limbs"] for check in report["checks"]):
            target.mkdir()
            (review / "review" / "flex-4x.png").replace(target / "flex-4x.png")
        return
    rig, parts = rig2d.load(root)
    slots, images = split.layout(rig, parts)
    target.mkdir()
    Image.fromarray(rig2d.compose(rig, parts, rig2d.SETUP)[0]).resize(
        tuple(x * 4 for x in rig["canvas"]), Image.Resampling.NEAREST).save(target / "figure.png")
    (review / "review" / "whole-4x.png").replace(target / "parts.png")
    flex_views = flex(rig, parts, images, slots, measure=False)
    group = args.get("group")
    named = args.get("parts")
    names = list(dict.fromkeys(slot["part"] for slot in slots))
    if named is not None:
        if not isinstance(named, list) or not names or any(name not in names for name in named):
            raise ValueError("검토할 부위 이름이 올바르지 않습니다.")
        names = named
        limbs = limb_names(rig)
        shown = {limbs.get(bone) for slot in slots if slot["part"] in named
                 for bone in slot.get("bones", [slot["bone"]])}
        flex_views = {name: rows for name, rows in flex_views.items() if name in shown}
    elif group:
        flex_views = {name: rows for name, rows in flex_views.items()
                      if name == group or name.endswith(f"_{group}") or name.startswith(f"{group}_")}
        if not flex_views:
            raise ValueError(f"{group}에 해당하는 팔다리가 없습니다.")
    if flex_views:
        flex_sheet(flex_views, target / "flex-4x.png")
    names = ", ".join(names)
    (target / "prompt.txt").write_text(LOOK_PROMPT.format(parts=names), encoding="utf-8")


def safe_input(root, name):
    if not isinstance(name, str) or Path(name).is_absolute():
        raise ValueError("실행 폴더 안의 입력 경로를 적어 주세요.")
    path = (root / name).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise ValueError("실행 폴더에 입력 파일이 없습니다.")
    return path.relative_to(root)


def direction_fit(root, out, scratch, args):
    name = args.get("direction")
    if name not in DIRECTIONS:
        raise ValueError("여덟 방향 가운데 하나를 골라 주세요.")
    candidate = safe_input(root, args.get("candidate"))
    staged = work(scratch, "direction")
    request = {**BASE, "direction": name, "candidate": candidate}
    if args.get("targetHeight") is not None:
        # The app's direction target, with the base picture's foot row.
        request["target"] = {"height": args["targetHeight"], "bottom": args.get("targetBottom"), "cx": args.get("targetCx")}
    directions.direction(request, root, staged, "normalize")
    (staged / f"{name}.png").replace(out / f"{name}.png")


def direction_check(root, out, _scratch, args):
    base = pixel.load_rgba(root / "base.png")
    colors = directions.palette(base)
    line = pixel.darkest(colors) if colors and args.get("outline", "darkest") == "darkest" else None
    pictures = [Image.fromarray(base)]
    names = ["base"]
    checks = []
    skips = Skips(args)
    targets = read_json(root / "targets.json") if (root / "targets.json").is_file() else {}
    for name in DIRECTIONS:
        candidates = (root / f"{name}.png", root / "directions" / f"{name}.png")
        path = next((p for p in candidates if p.is_file()), None)
        if path is None:
            continue
        img = pixel.load_rgba(path)
        pictures.append(Image.fromarray(img))
        names.append(name)
        checks.extend({**check, "id": f'{name}-{check["id"]}', "detail": f'{name} · {check["detail"]}'}
                      for check in directions.picture_checks(img, base, colors, line, targets.get(name),
                                                            skips=skips, prefix=f"{name}-"))
    review = out / "review"
    review.mkdir()
    width, height = (max(p.size[i] for p in pictures) for i in range(2))
    width, height = width * 4 + 8, height * 4 + 22
    columns = min(4, len(pictures))
    sheet = Image.new("RGBA", (columns * width, -(-len(pictures) // columns) * height), "#e8e8e8")
    draw = ImageDraw.Draw(sheet)
    for i, (name, picture) in enumerate(zip(names, pictures)):
        x, y = i % columns * width, i // columns * height
        draw.text((x + 4, y + 2), name, fill="#303030")
        sheet.alpha_composite(picture.resize((picture.width * 4, picture.height * 4), Image.Resampling.NEAREST),
                              (x + 4, y + 18))
    sheet.save(review / "directions.png")
    write_json(out / "checks.json", skips.report(checks))


def turn_pose(rig, bones, raw):
    """The cut's pose from the editor (rig.json names, move and ik as [x, y]); keys left out stay at the setup pose."""
    if not isinstance(raw, dict) or any(key not in rig2d.SETUP or not isinstance(value, dict) for key, value in raw.items()):
        raise ValueError("미리보기 각도와 컷 자세를 확인해 주세요.")
    number = lambda v: type(v) in (int, float) and math.isfinite(v)
    point = lambda v: isinstance(v, list) and len(v) == 2 and all(number(n) for n in v)
    slots = {slot["name"] for slot in rig["slots"]}
    ok = (all(key in bones and number(v) for ch in ("rot", "world") for key, v in raw.get(ch, {}).items())
          and all(key in bones and point(v) for key, v in raw.get("move", {}).items())
          and all(key in rig.get("ik", {}) and point(v) for key, v in raw.get("ik", {}).items())
          and all(key in slots and v is None for key, v in raw.get("attach", {}).items())
          and all(key in slots and type(v) is int for key, v in raw.get("order", {}).items()))
    if not ok:
        raise ValueError("미리보기 각도와 컷 자세를 확인해 주세요.")
    return rig2d.pose_channels(raw)


def turned(rig, pose, bone, deg):
    """`pose` with `bone` turned by deg on screen; its children follow, everything else keeps the solved cut."""
    world = rig2d.solve(rig, pose)
    p = {**pose, "rot": dict(pose["rot"]), "world": dict(pose["world"]), "ik": dict(pose["ik"])}
    for chain, c in rig.get("ik", {}).items():
        if chain not in p["ik"] or bone not in c["bones"]:
            continue
        # An IK chain would pull the bone back: hold the solved angles instead, the lower bone relative to the upper.
        upper, lower = c["bones"]
        del p["ik"][chain]
        p["world"][upper] = world[upper][0]
        p["world"].pop(lower, None)
        p["rot"][lower] = world[lower][0] - world[upper][0]
    p["world"][bone] = world[bone][0] + deg
    return p


def turn(root, out, _scratch, args):
    rig, parts = rig2d.load(root)
    bones = {bone["name"] for bone in rig["bones"]}
    bone = args.get("bone")
    if not isinstance(bone, str) or bone not in bones:
        raise ValueError("돌려 볼 뼈를 고르세요.")
    degrees = args.get("degrees")
    if not isinstance(degrees, list) or not 1 <= len(degrees) <= 9 or any(not isinstance(d, str) for d in degrees):
        raise ValueError("미리보기 각도를 숫자로 적어 주세요.")
    try:
        degrees = [float(deg) for deg in degrees]
        raw = json.loads(args.get("pose"))
    except (TypeError, ValueError):
        raise ValueError("미리보기 각도와 컷 자세를 확인해 주세요.") from None
    if any(not math.isfinite(deg) or abs(deg) > 360 for deg in degrees):
        raise ValueError("미리보기 각도와 컷 자세를 확인해 주세요.")
    pose = turn_pose(rig, bones, raw)
    dest = out / "turn"
    dest.mkdir()
    for i, deg in enumerate(degrees):
        body, _, _ = rig2d.compose(rig, parts, turned(rig, pose, bone, deg))
        Image.fromarray(body).save(dest / f"{i}.png")


MODE_NAMES = {"propose": "관절 제안", "joints": "관절 확인", "recut": "부위 나누기", "fill-hidden": "가려진 곳 채우기",
              "draw-hidden": "가려진 곳 그리기", "take-drawn": "그린 곳 받기", "look-input": "부위 검토 준비",
              "plan": "자세 계획 검사", "build": "리그 컷 짓기", "inspect": "리그 컷 검사", "outline": "외곽선 정리",
              "direction-fit": "방향 그림 맞추기", "direction-check": "방향 그림 검사", "turn": "돌려 보기"}


def plain_failure(mode, error):
    """A failure the code did not word itself, said for a person: which step stopped and the likely kind of cause.
    The exception stays in `detail` for the run log."""
    if isinstance(error, (FileNotFoundError, NotADirectoryError)):
        why = "필요한 파일이 실행 폴더에 없습니다"
    elif isinstance(error, MemoryError):
        why = "그림이 너무 커서 처리하지 못했습니다"
    elif isinstance(error, (ValueError, IndexError, KeyError, TypeError)):
        why = "관절, 부위, 자세 자료 가운데 프로그램이 예상하지 못한 값이 있습니다(예: 부위가 하나도 없는 슬롯 목록)"
    else:
        why = "리그 프로그램이 예상하지 못한 오류로 멈췄습니다"
    step = MODE_NAMES.get(mode, mode)
    return f"「{step}」 작업을 하지 못했습니다. {why}. 같은 입력으로 다시 해도 같으면 실행 기록의 자세한 내용을 함께 알려 주세요."


MODES = {"propose": propose, "joints": joints, "recut": recut, "fill-hidden": fill_hidden,
         "draw-hidden": draw_hidden, "take-drawn": take_drawn, "look-input": look_input,
         "plan": rig_partrig.plan, "build": rig_partrig.build, "inspect": rig_partrig.inspect, "outline": rig_partrig.outline,
         "direction-fit": direction_fit, "direction-check": direction_check, "turn": turn}


def run(mode, root):
    root = root.resolve()
    out = root / "out"
    source_hash = ""
    result = {"ok": False, "sourceHash": source_hash, "error": None, "files": []}
    if out.is_symlink() or out.is_file():
        out.unlink()
    elif out.exists():
        shutil.rmtree(out)
    with tempfile.TemporaryDirectory(dir=root) as temp:
        scratch = Path(temp)
        written = work(scratch, "output")
        try:
            request = read_json(root / "in.json")
            source_hash = request.get("sourceHash")
            if not isinstance(source_hash, str) or not source_hash:
                raise ValueError("원본 판의 해시를 적어 주세요.")
            result["sourceHash"] = source_hash
            if mode != request.get("mode") or mode not in MODES:
                raise ValueError("리그 작업 이름이 맞지 않습니다.")
            args = request.get("args")
            if not isinstance(args, dict):
                raise ValueError("리그 작업의 입력 항목을 확인해 주세요.")
            MODES[mode](root, written, scratch, args)
            files = sorted(p.relative_to(written).as_posix() for p in written.rglob("*") if p.is_file())
            written.replace(out)
            result.update(ok=True, files=files)
        except Exception as error:
            out.mkdir(exist_ok=True)
            if isinstance(error, GuideStop):
                result["guide_problems"] = error.problems
            message = str(error)
            if isinstance(error, ValueError) and re.search("[가-힣]", message):
                result["error"] = message
            else:
                result["error"] = plain_failure(mode, error)
                result["detail"] = f"{type(error).__name__}: {message}"
        write_json(out / "result.json", result)
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode")
    parser.add_argument("folder", type=Path)
    values = parser.parse_args()
    raise SystemExit(run(values.mode, values.folder))
