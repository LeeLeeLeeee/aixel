"""The cut's optional per-part limits in setup canvas coordinates."""
import numpy as np

from rig_io import read_json

from .geometry import joints_of


def cells(mask):
    return [[int(x), int(y)] for y, x in zip(*np.nonzero(mask))]


class GuideStop(ValueError):
    def __init__(self, problems):
        super().__init__("부위를 정할 수 없는 칸이나 비어 있는 울타리가 있습니다. 울타리를 고쳐 주세요.")
        self.problems = problems


class PartGuides:
    def __init__(self, allowed, groups):
        self.allowed = allowed
        self.groups = groups
        self.guarded = {i for indices in groups.values() for i in indices}

    def unowned(self, base):
        missing = (base[..., 3] > 0) & ~self.allowed.any(axis=0)
        return [{"kind": "no-owner", "group": "", "cells": cells(missing)}] if missing.any() else []

    def empty(self, images):
        return [{"kind": "empty-group", "group": group, "cells": cells(self.allowed[indices[0]])}
                for group, indices in self.groups.items() if not any(images[i][..., 3].any() for i in indices)]

    def bounds(self, slots, parts):
        outside = []
        _, height, width = self.allowed.shape
        for group, indices in self.groups.items():
            for i in indices:
                name = slots[i]["part"]
                part = parts[name]
                y, x = np.nonzero(part["img"][..., 3])
                x += part["at"][0]
                y += part["at"][1]
                valid = (0 <= x) & (x < width) & (0 <= y) & (y < height)
                valid[valid] = self.allowed[i, y[valid], x[valid]]
                if not valid.all():
                    outside.append({"group": group, "part": name, "cells": np.stack([x[~valid], y[~valid]], 1).tolist()})
        return outside

    def checks(self, rig, slots, parts):
        bounds = self.bounds(slots, parts)
        joints = []
        _, height, width = self.allowed.shape
        for group, indices in self.groups.items():
            for i in indices:
                slot = slots[i]
                points = dict.fromkeys(tuple(p) for bone in slot.get("bones", [slot["bone"]])
                                       for p in joints_of(rig, bone))
                for x, y in points:
                    px, py = round(x), round(y)
                    if not (0 <= px < width and 0 <= py < height and self.allowed[i, py, px]):
                        joints.append({"group": group, "part": slot["part"], "joint": [x, y]})
        return [
            {"id": "guideBounds", "ok": not bounds, "parts": bounds,
             "detail": f"울타리 밖에 색 있는 칸 {sum(len(p['cells']) for p in bounds)}개" if bounds else "울타리 범위 안"},
            {"id": "guideJoints", "ok": True, "severity": "warning" if joints else "pass", "joints": joints,
             "detail": f"울타리 밖 관절 {len(joints)}개" if joints else "관절이 울타리 안에 있음"},
        ]


def load_guides(root, rig):
    path = root / "guides.json"
    if not path.exists():
        return None
    try:
        data = read_json(path)
    except ValueError:
        raise ValueError("울타리 파일을 읽을 수 없습니다.") from None
    width, height = rig["canvas"]
    if (not isinstance(data, dict) or any(type(data.get(key)) is not int for key in ("v", "width", "height"))
            or (data["v"], data["width"], data["height"]) != (1, width, height)):
        raise ValueError("울타리 파일의 버전과 캔버스 크기를 확인해 주세요.")
    rows = data.get("groups")
    if not isinstance(rows, list) or not rows:
        raise ValueError("울타리 묶음이 없습니다.")
    names = [s["part"] for s in rig["slots"] if s["part"] and not s.get("fx")]
    allowed = np.ones((len(names), height, width), bool)
    groups, used = {}, set()
    for row in rows:
        group = row.get("id") if isinstance(row, dict) else None
        if not isinstance(group, str) or not group.strip() or group in groups:
            raise ValueError("울타리 묶음 이름이 비어 있거나 중복되었습니다.")
        parts = row.get("parts")
        if (not isinstance(parts, list) or not parts
                or any(not isinstance(p, str) or p not in names or p in used for p in parts)
                or len(set(parts)) != len(parts)):
            raise ValueError(f"{group} 울타리에 알 수 없는 부위 이름이나 중복된 부위가 있습니다.")
        indices = [names.index(p) for p in parts]
        if indices != sorted(indices):
            raise ValueError(f"{group} 울타리의 부위 순서가 리그와 다릅니다.")
        limit = np.zeros((height, width), bool)
        spans = row.get("spans")
        if not isinstance(spans, list):
            raise ValueError(f"{group} 울타리의 칸 범위를 읽을 수 없습니다.")
        for span in spans:
            if not isinstance(span, list) or len(span) != 3 or any(type(n) is not int for n in span):
                raise ValueError(f"{group} 울타리의 칸 범위를 읽을 수 없습니다.")
            y, x0, x1 = span
            if not (0 <= y < height and 0 <= x0 <= x1 < width) or limit[y, x0:x1 + 1].any():
                raise ValueError(f"{group} 울타리의 칸 범위가 캔버스 밖이거나 겹칩니다.")
            limit[y, x0:x1 + 1] = True
        allowed[indices] = limit
        groups[group] = indices
        used.update(parts)
    return PartGuides(allowed, groups)
