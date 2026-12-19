"""W96 quarter box wall layout and selection in a closed sample room."""

import box_wall

RULES = box_wall.RULES["quarter"]


def geometry(size):
    if not isinstance(size, int) or not 8 <= size <= 64 or size % 2:
        raise ValueError("quarter tile size must be even and in 8..64")
    high = int(size * RULES["highHeight"])
    low = int(size * RULES["lowHeight"] + .5)
    return dict(tileWidth=size, tileHeight=size // 2, highHeight=high, lowHeight=low,
                anchor=[size // 2, high + (size + 2) // 4])


def atlas(role, x, y, count, low_front=False):
    bank = RULES["banks"].index("low" if low_front else "high")
    return box_wall.ROLES.index(role), bank * count + box_wall.variant_at(x, y, count)


def room_pieces(rows, turns=0, low_front=False, count=box_wall.RULES["variants"]["max"]):
    """Rotate cells clockwise before choosing pieces. A door (D) is neither floor nor wall."""
    for _ in range(turns % 4):
        rows = ["".join(row) for row in zip(*reversed(rows))]
    cells, floor = box_wall.room_cells(rows)
    pieces = {(x, y): atlas(role, x, y, count, low_front) for (x, y), (role, _) in cells.items()}
    shades = {at: box_wall.SHADE_ROLES.index(role) for at, role in box_wall.room_shades(cells, floor).items()}
    return rows, pieces, shades
