"""W96 quarter box wall layout and selection in a sample room."""

from typing import NamedTuple

import box_wall

RULES = box_wall.RULES["quarter"]


def geometry(size):
    if not isinstance(size, int) or not 8 <= size <= 64 or size % 2:
        raise ValueError("quarter tile size must be even and in 8..64")
    high = int(size * RULES["highHeight"])
    low = int(size * RULES["lowHeight"] + .5)
    return dict(tileWidth=size, tileHeight=size // 2, highHeight=high, lowHeight=low,
                anchor=[size // 2, high + (size + 2) // 4])


def positions(size, rows, u, v):
    """Top-lefts in view pixels. Round the floor once, before applying the wall or frame height."""
    high = geometry(size)["highHeight"]
    x, y = (u - v + rows - 1) * size // 2, ((u + v) * size + 2) // 4
    return {"wall": [x, y - high], "frame": [x, y - high], "shade": [x, y]}


def atlas(role, x, y, count, low_front=False):
    bank = RULES["banks"].index("low" if low_front else "high")
    return box_wall.ROLES.index(role), bank * count + box_wall.variant_at(x, y, count)


class RoomPieces(NamedTuple):
    rows: list[str]
    pieces: dict[tuple[int, int], tuple[int, int]]
    shades: dict[tuple[int, int], int]
    unfit: list[tuple[int, int]]
    unclosed: list[tuple[int, int]]


def room_pieces(rows, turns=0, low_front=False, count=box_wall.RULES["variants"]["max"]):
    """Rotate before flooding the exterior. Walls and exits (D or d) both close the room."""
    for _ in range(turns % 4):
        rows = ["".join(row) for row in zip(*reversed(rows))]
    empty = {(x, y) for y, row in enumerate(rows) for x, char in enumerate(row) if char in ". "}
    inside = empty.copy()
    stack = [(x, y) for x, y in empty if x in (0, len(rows[0]) - 1) or y in (0, len(rows) - 1)]
    while stack:
        x, y = stack.pop()
        if (x, y) not in inside:
            continue
        inside.remove((x, y))
        stack.extend(((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)))

    def mask(x, y, floor):
        return sum(bit for dx, dy, bit in box_wall.NEIGHBOURS if (x + dx, y + dy) in floor)

    pieces, unfit, unclosed = {}, [], []
    for y, row in enumerate(rows):
        for x, char in enumerate(row):
            if char != "#":
                continue
            floor = mask(x, y, inside)
            role, fit = box_wall.box_role(floor or mask(x, y, empty))
            if not role:
                continue
            pieces[x, y] = atlas(role, x, y, count, low_front)
            if not floor:
                unclosed.append((x, y))
            elif not fit:
                unfit.append((x, y))
    shades = {at: box_wall.SHADE_ROLES.index(role) for at, role in box_wall.room_shades(pieces, inside).items()}
    return RoomPieces(list(rows), pieces, shades, unfit, unclosed)
