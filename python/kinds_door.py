"""05 of a door set (W96, docs/contracts/w96-box-door.md): the last checks on the touched atlas against the pinned
wall set, and its sample rooms with the door frames in each state."""
import numpy as np
from PIL import Image

import box_door
import box_wall
from kinds_wall import box_room_sheet, room_actor, sample_actor
from pixel import load_rgba
from quality import colour_keys
from stage import check, tile_location_check

ROOM_LABEL = "견본 방"


def rooms(doors, pieces, floor, states, size, actor):
    """One cell per state within each clockwise turn of the wall set's top-down door room."""
    extent = max(len(box_wall.DOOR_ROOM), len(box_wall.DOOR_ROOM[0])) * size
    side = extent + 2 * size
    sheet = Image.new("RGBA", (4 * len(states) * side, side))
    for turn in range(4):
        rows = box_wall.turn_room(box_wall.DOOR_ROOM, turn)
        for index, state in enumerate(states):
            room = box_room_sheet([rows], lambda plan: box_door.render_room(pieces, doors, state, floor, plan),
                                  size, actor, extent)
            sheet.paste(room, ((turn * len(states) + index) * side, 0))
    return sheet

def run(folder, spec, args, review, *, skips=None):
    if spec["door"]["view"] == "quarter":
        return run_quarter(folder, spec, args, review, skips=skips)
    settings, colors = spec["door"], spec["criteria"]["palette"]["colors"]
    size, states = settings["tileSize"], settings["states"]
    source = load_rgba(folder / "picture.png")
    actor = room_actor(folder) or sample_actor(size)
    pieces = box_wall.from_atlas(load_rgba(folder / "wall.png"), size)
    floor_file = folder / "floor.png"
    floor = load_rgba(floor_file) if floor_file.exists() else None
    width, height = len(states) * size, len(box_door.SIDES) * size
    fits = source.shape == (height, width, 4)
    if args.get("roomOnly"):
        if fits:
            review("room.png", ROOM_LABEL, rooms(box_door.from_atlas(source, size, states), pieces, floor, states, size, actor))
        return [], {}
    holes = source[..., 3] != 255
    off = ~holes & ~np.isin(colour_keys(source), [int(color[1:], 16) for color in colors])
    checks = [
        check("fits", "크기", fits, f"방향 {len(box_door.SIDES)}줄 × 상태 {len(states)}칸 · {width}×{height}px",
              f"{source.shape[1]}×{source.shape[0]}", level="block"),
        tile_location_check("alpha", "빈 칸", f"불투명하지 않은 칸 {int(holes.sum())}개", holes, level="block"),
        tile_location_check("palette", "팔레트", f"팔레트 밖 색 {int(off.sum())}개", off, level="block"),
    ]
    if not all(row["ok"] for row in checks):
        for row in checks:
            if not row["ok"]:
                row["text"] += " 04 손질에서 고쳐 주세요."
        return checks, {}
    doors = box_door.from_atlas(source, size, states)
    rows = [check(row["id"], box_door.LABELS[row["id"]], row["ok"], row["detail"], "맞음" if row["ok"] else "다름", level="block")
            for row in box_door.checks(doors, pieces, floor, bounded=bool(settings.get("directArt")))]
    checks.extend(skips.keep(rows))
    review("room.png", ROOM_LABEL, rooms(doors, pieces, floor, states, size, actor))
    return checks, {}


def run_quarter(folder, spec, args, review, *, skips=None):
    """05 of a quarter door set: its frames against the pinned quarter wall set, and the wall set's sample rooms with
    four doors, turned and with the front walls low in every chosen state."""
    import quarter_box_door as quarter

    settings, colors = spec["door"], spec["criteria"]["palette"]["colors"]
    size, states = settings["tileSize"], settings["states"]
    source = load_rgba(folder / "picture.png")
    actor = room_actor(folder) or sample_actor(size)
    walls = load_rgba(folder / "wall.png")
    floor_file = folder / "floor.png"
    floor = load_rgba(floor_file) if floor_file.exists() else None
    width, height = quarter.canvas(size, states)
    fits = source.shape == (height, width, 4)
    if args.get("roomOnly"):
        if fits:
            review("room.png", ROOM_LABEL, quarter.review(walls, quarter.from_atlas(source, size, states), size, floor, actor))
        return [], {}
    holes = source[..., 3] != quarter.alpha(size, states) * 255 if fits else np.ones(source.shape[:2], bool)
    off = (source[..., 3] == 255) & ~np.isin(colour_keys(source), [int(color[1:], 16) for color in colors])
    checks = [
        check("fits", "크기", fits, f"문틀 {len(quarter.FRAMES)}줄 × 상태 {len(states)}칸 · {width}×{height}px",
              f"{source.shape[1]}×{source.shape[0]}", level="block"),
        tile_location_check("alpha", "빈 칸", f"문틀 윤곽과 다른 칸 {int(holes.sum())}개", holes, level="block"),
        tile_location_check("palette", "팔레트", f"팔레트 밖 색 {int(off.sum())}개", off, level="block"),
    ]
    if not all(row["ok"] for row in checks):
        for row in checks:
            if not row["ok"]:
                row["text"] += " 04 손질에서 고쳐 주세요."
        return checks, {}
    doors = quarter.from_atlas(source, size, states)
    rows = [check(row["id"], quarter.LABELS[row["id"]], row["ok"], row["detail"], "맞음" if row["ok"] else "다름", level="block")
            for row in quarter.checks(doors, walls, size, floor, bounded=bool(settings.get("directArt")))]
    checks.extend(skips.keep(rows))
    review("room.png", ROOM_LABEL, quarter.review(walls, doors, size, floor, actor))
    return checks, {}
