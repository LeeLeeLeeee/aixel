"""How large a character's head is in cuts drawn cell by cell, against the 기준 그림's own head (W166).

The base's head is looked for in each cut, turned and sized, so a bowed head is measured along itself and not along the
screen. Cells of colours the head does not have (an arm in front of it) say nothing. stdin: {"base": png, "head": [left,
top, right, bottom], "cuts": [png, ...]} (PNG as base64, edges past the last cell); stdout: a list of {scale, tilt, match, top}.
"""
import base64
import io
import json
import sys

import numpy as np
from PIL import Image

SAME = 30  # Lab distance within which shades are one colour of the character


def lab(rgb):
    c = rgb / 255
    c = np.where(c > .04045, ((c + .055) / 1.055) ** 2.4, c / 12.92)
    xyz = c @ np.array([[.4124, .3576, .1805], [.2126, .7152, .0722], [.0193, .1192, .9505]]).T / np.array([.9505, 1, 1.089])
    f = np.where(xyz > .008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


class Head:
    def __init__(self, base, box):
        pixels = np.array(base.convert('RGBA'))
        self.colors = np.unique(pixels[pixels[..., 3] > 0][:, :3], axis=0)
        n = len(self.colors)
        # 0: empty, 1..n: the base's colours, n + 1: any other colour.
        self.same = np.zeros((n + 2, n + 2))
        self.same[0, 0] = 1
        self.same[1:n + 1, 1:n + 1] = self.shades()
        grid = self.read(base)
        left, top, right, bottom = box
        ys, xs = np.mgrid[max(0, top - 1):min(grid.shape[0], bottom), max(0, left - 1):min(grid.shape[1], right + 1)]
        self.ys, self.xs = ys.ravel().astype(float), xs.ravel().astype(float)
        self.cells = grid[ys, xs].ravel()
        self.weight = np.where(self.cells == 0, .6, 1)
        self.other = np.array([k != 0 and (self.cells == k).sum() < .01 * len(self.cells) for k in range(n + 2)])
        self.center = ((left + right) / 2, (top + bottom) / 2)
        self.box = box

    def shades(self):
        """1 for two shades of one colour, less the farther two colours are."""
        points = lab(self.colors.astype(float))
        far = np.linalg.norm(points[:, None] - points[None], axis=-1)
        groups = [[i] for i in range(len(points))]
        while len(groups) > 1:
            gap, a, b = min((far[np.ix_(p, q)].mean(), i, j) for i, p in enumerate(groups) for j, q in enumerate(groups) if i < j)
            if gap > SAME:
                break
            groups[a] += groups.pop(b)
        same = np.clip(.5 - (far - SAME) / 40, 0, .5)
        for group in groups:
            same[np.ix_(group, group)] = 1
        return same

    def read(self, image):
        pixels = np.array(image.convert('RGBA'))
        grid = np.zeros(pixels.shape[:2], int)
        grid[pixels[..., 3] > 0] = len(self.colors) + 1
        for i, color in enumerate(self.colors, 1):
            grid[(pixels[..., :3] == color).all(-1) & (pixels[..., 3] > 0)] = i
        return grid

    def at(self, tilt, scale, dx, dy):
        turn = np.deg2rad(tilt)
        u, v = (self.xs - self.center[0]) * scale, (self.ys - self.center[1]) * scale
        return self.center[0] + dx + u * np.cos(turn) - v * np.sin(turn), self.center[1] + dy + u * np.sin(turn) + v * np.cos(turn)

    def score(self, grid, *place):
        xs, ys = (np.rint(v).astype(int) for v in self.at(*place))
        inside = (xs >= 0) & (xs < grid.shape[1]) & (ys >= 0) & (ys < grid.shape[0])
        got = np.zeros(len(xs), int)
        got[inside] = grid[ys[inside], xs[inside]]
        weight = self.weight * ~self.other[got]
        if weight.sum() < .55 * self.weight.sum():
            return 0
        return float((self.same[self.cells, got] * weight).sum() / weight.sum())

    def find(self, image, turned=None):
        grid = self.read(image)
        ys, xs = np.nonzero(grid)
        if not len(ys):
            return None
        left, top, right, bottom = self.box
        width, height = right - left, bottom - top
        step = max(1, round(height / 16))
        if turned:
            # During a roll the head can be low in the sprite and facing far from upright.
            cx, cy = round(turned['x'] - self.center[0]), round(turned['y'] - self.center[1])
            reach = max(4, min(width, height) // 2)
            dxs, dys = (range(c - reach, c + reach + 1, step) for c in (cx, cy))
            tilt = turned['tilt']
        else:
            dxs = range(int(xs.min()) - left - width // 4, int(xs.max()) + 1 - right + width // 4 + 1, step)
            dys = range(int(ys.min()) - top - height // 4, int(ys.min()) - top + height // 3 + 1, step)
            tilt = 0
        if not len(dxs):
            return None  # The figure is far narrower than the head's box (it took in arms held out).
        best = max((self.score(grid, *place), place) for place in (
            (angle, scale, dx, dy) for angle in range(tilt - 32, tilt + 33, 8) for scale in (.85, 1, 1.15)
            for dy in dys for dx in dxs))
        for turn, grow in ((4, .05), (2, .02), (1, .01)):
            moved = True
            while moved:
                _, (tilt, scale, dx, dy) = best
                near = [(tilt + a, scale + k, dx + x, dy + y) for a in (-turn, 0, turn) for k in (-grow, 0, grow)
                        if .7 <= scale + k <= 1.35 for x in (-1, 0, 1) for y in (-1, 0, 1)]
                found = max((self.score(grid, *place), place) for place in near)
                moved = found[0] > best[0] + 1e-9
                if moved:
                    best = found
        match, place = best
        painted = self.cells > 0
        return {'scale': round(place[1], 2), 'tilt': int(place[0]), 'match': round(match, 2), 'top': int(np.rint(self.at(*place)[1][painted].min()))}


if __name__ == '__main__':
    job = json.load(sys.stdin)
    picture = lambda png: Image.open(io.BytesIO(base64.b64decode(png)))
    head = Head(picture(job['base']), job['head'])
    cuts = job['cuts']
    hints = job.get('turnedHeads', [None] * len(cuts))
    json.dump([head.find(picture(png), hint) for png, hint in zip(cuts, hints)], sys.stdout)
