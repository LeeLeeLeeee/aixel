"""외곽선 기준 (docs/asset-rules.md, 2026-11-24): the outline rules a part-rig frame is held to, and the shape fixes
that follow them.

A frame is composed from the built rig (one shape file per part and angle, placed per frame), the body only: effect layers are not part of it. Each outline cell is judged by what it is in that frame:

1 두께   the outline is one cell: no outline cell between the outer line and the fill (clean.inner_doubles).
2 닫힘   where the body meets the background the outline is not open (pixel.outline_gaps).
3 위치   inside the body an outline cell is the edge of a part in front of another part, or a line the part's own
         registered drawing has. Not at a joint between two joined parts (a seam), not a turned part's own leftover.
4 모서리 no 2x2 outline blocks, no doubled 1-cell steps on the outer line (clean.stair_double).
5 가는 부위 a turned part keeps its share of inside colour (not mostly outline).

What the registered pose (every part as registered) already has is no fault: that is the original picture.
The fix changes a shape cell only when every frame that shows it in front wants the same change, never a base cell the
registered pose shows, so a shape shared by frames gets one answer and the registered picture stays as it is.
Only the 'darkest' outline rule (one outline colour) is held to these rules.
"""
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

import clean
import pixel
import quality
import rig2d
from rig_io import part_name, read_json, write_json


N4 = ((1, 0), (-1, 0), (0, 1), (0, -1))
N8 = N4 + ((1, 1), (1, -1), (-1, 1), (-1, -1))
RULES = {'thick': '두께', 'closed': '닫힘', 'place': '위치', 'corner': '모서리', 'thin': '가는 부위'}
WHAT = {'thick': '외곽선이 두 칸 두께', 'closed': '바깥 외곽선이 끊김', 'seam': '붙은 부위 이음매에 선',
        'inside': '돌린 부위 안쪽에 남은 선', 'clump': '2×2로 뭉친 외곽선', 'stair': '겹친 계단 모서리',
        'thin': '가는 부위가 외곽선으로 뭉침'}
THIN_SHARE = 0.75    # a turned shape keeps at least this share of its registered shape's inside colour
ROUNDS = 4


class Rig:
    """Placed variant tiles, retaining the source rig's palette symbols."""

    def __init__(self, data, *, pristine=False):
        self.data = Path(data)
        self.pristine = pristine
        rig = read_json(self.data / 'variant-rig.json')
        self.canvas = rig['canvas']
        self.ground = rig['ground_y']
        self.layer = {layer['part']: layer['layer'] for layer in rig['layers']}
        self.parent = {layer['part']: layer['parent'] for layer in rig['layers']}
        self.pivot = {layer['part']: layer['pivot'] for layer in rig['layers']}
        self.radius = {layer['part']: layer['radius'] for layer in rig['layers']}
        self.fx = {layer['part'] for layer in rig['layers'] if layer['fx']}
        self.symbols = rig['symbols']
        self.line = rig['outlineSymbol']
        self.rgb = {s: rig2d.rgb(colour) for s, colour in self.symbols.items() if colour is not None}
        self.line_rgb = self.rgb[self.line]
        self.motion = read_json(self.data / 'motion.json')
        self.shapes = {}
        self.drawn_joints = self.joint_lines(self.compose(self.rest()))

    def joint_lines(self, comp):
        """Joined part pairs whose registered drawing has an outline between them at the joint (a leg drawn over the body
        with its own line): there a line at the joint is the drawing's, not a seam (judgment of 2026-11-24, Astra)."""
        sym, idx = comp['sym'], comp['idx']
        h, w = sym.shape
        pairs = set()
        for y, x in zip(*np.nonzero(sym == self.line)):
            me = comp['placed'][idx[y, x]]
            for dy, dx in N4:
                yy, xx = y + dy, x + dx
                if 0 <= yy < h and 0 <= xx < w and idx[yy, xx] >= 0 and idx[yy, xx] != idx[y, x]:
                    other = comp['placed'][idx[yy, xx]]['part']
                    if self.joined(me['part'], other) and self.at_joint(comp, me['part'], other, y, x):
                        pairs.add(frozenset((me['part'], other)))
        return pairs

    def shape(self, key):
        if key not in self.shapes:
            path = self.data / 'parts' / f'{part_name(key)}.json'
            raw = read_json(path)
            if self.pristine:
                raw.pop("dither", None)
                raw.update(raw['sourceShape'])
            rows = raw['rows']
            width = max(map(len, rows))
            if not width or any(symbol not in self.symbols and symbol != '.' for row in rows for symbol in row):
                raise ValueError(f"부위 칸에 팔레트 밖의 기호가 있습니다: {path.name}")
            self.shapes[key] = {'raw': raw, 'path': path, 'grid': np.array([list(r.ljust(width, '.')) for r in rows]),
                                'part': raw['part'], 'variant': raw['variant'], 'ref': raw['ref'],
                                'dither': {tuple(p) for p in raw.get('dither', ())}}
        return self.shapes[key]

    def save(self, key):
        s = self.shapes[key]
        s['raw']['rows'] = [''.join(r) for r in s['grid']]
        write_json(s['path'], s['raw'])

    def frames(self):
        frames = [frame['sourceParts' if self.pristine else 'parts'] for frame in self.motion['frames']]
        return [[q for q in parts if q['part'] not in self.fx] for parts in frames]

    def rest(self):
        entries = self.motion['sourceRest' if self.pristine else 'rest']
        return [q for q in entries if q['part'] not in self.fx]

    def draw_order(self, parts):
        return sorted(parts, key=lambda q: (self.layer[q['part']] + q.get('z', 0), q.get('z', 0)))

    def compose(self, parts):
        w, h = self.canvas
        sym = np.full((h, w), '.', dtype='<U1')
        idx = np.full((h, w), -1, int)
        placed = []
        for q in self.draw_order(parts):
            key = f"{q['part']}.{q['variant']}"
            grid = self.shape(key)['grid']
            x0, y0 = q['pos']
            ys, xs = np.nonzero(grid != '.')
            Y, X = ys + y0, xs + x0
            ok = (Y >= 0) & (Y < h) & (X >= 0) & (X < w)
            sym[Y[ok], X[ok]] = grid[ys[ok], xs[ok]]
            idx[Y[ok], X[ok]] = len(placed)
            placed.append({'key': key, 'part': q['part'], 'pos': (x0, y0), 'rank': len(placed)})
        return {'sym': sym, 'idx': idx, 'placed': placed}

    def dither(self, comp, image=None):
        idx, sym = comp["idx"], comp["sym"]
        h, w = idx.shape
        mask = np.zeros((h, w), dtype=bool)
        for part in comp["placed"]:
            left, top = part["pos"]
            for x, y in self.shape(part["key"])["dither"]:
                xx, yy = x + left, y + top
                if 0 <= xx < w and 0 <= yy < h and idx[yy, xx] == part["rank"]:
                    mask[yy, xx] = image is None or tuple(image[yy, xx]) == (*self.rgb[sym[yy, xx]], 255)
        return mask

    def render(self, comp):
        sym = comp['sym']
        img = np.zeros(sym.shape + (4,), np.uint8)
        for s, c in self.rgb.items():
            img[sym == s] = (*c, 255)
        return img

    def cell(self, comp, y, x):
        """(shape key, row, column) of what is drawn in front at (x, y); (None, y, x) for a cell no shape draws."""
        if comp['idx'][y, x] < 0:
            return None, int(y), int(x)
        p = comp['placed'][comp['idx'][y, x]]
        return p['key'], int(y - p['pos'][1]), int(x - p['pos'][0])

    def with_image(self, comp, img):
        """The composed frame with its colours taken from a picture of it (the exported draft, touched up by hand after
        the build), on the cells the rig's body draws only: an effect layer beside the body is not the body's outline."""
        back = {c: s for s, c in self.rgb.items()}
        sym = np.full(img.shape[:2], '.', dtype='<U1')
        for y, x in zip(*np.nonzero((img[..., 3] > 0) & (comp['idx'] >= 0))):
            sym[y, x] = back.get(tuple(int(v) for v in img[y, x, :3]), '?')
        return {**comp, 'sym': sym}

    def joined(self, a, b):
        return self.parent.get(a) == b or self.parent.get(b) == a

    def at_joint(self, comp, a, b, y, x):
        """Whether (x, y) is within the joint of joined parts a and b: the child's pivot as placed in this frame."""
        child = a if self.parent.get(a) == b else b
        p = next(p for p in comp['placed'] if p['part'] == child)
        ref = self.shape(p['key'])['ref']
        jx, jy = p['pos'][0] + ref[0], p['pos'][1] + ref[1]
        return (x - jx) ** 2 + (y - jy) ** 2 <= (self.radius.get(child, 2) + 1.5) ** 2

    def seam(self, comp, y, x, yy, xx):
        idx, placed = comp['idx'], comp['placed']
        a, b = placed[idx[y, x]]['part'], placed[idx[yy, xx]]['part']
        return self.joined(a, b) and frozenset((a, b)) not in self.drawn_joints and self.at_joint(comp, a, b, y, x)

    def own_line(self, key, ty, tx):
        """Whether a shape cell maps to a line inside the part's registered drawing (an eye, a plate edge)."""
        s = self.shape(key)
        base = self.shape(f"{s['part']}.{s['raw']['baseVariant']}")
        g = base['grid']
        d = rig2d.rot(np.array([tx - s['ref'][0], ty - s['ref'][1]], float), -s['raw']['angle'])
        bx, by = int(round(base['ref'][0] + d[0])), int(round(base['ref'][1] + d[1]))
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                yy, xx = by + dy, bx + dx
                if 0 <= yy < g.shape[0] and 0 <= xx < g.shape[1] and g[yy, xx] == self.line and all(
                        0 <= yy + a < g.shape[0] and 0 <= xx + b < g.shape[1] and g[yy + a, xx + b] != '.' for a, b in N8):
                    return True
        return False

    def fill_ratio(self, key):
        g = self.shape(key)['grid']
        on = g != '.'
        return float((on & (g != self.line)).sum()) / max(1, int(on.sum()))


def boundary_neighbours(comp, y, x):
    idx, sym = comp['idx'], comp['sym']
    h, w = idx.shape
    neighbours = ((y + dy, x + dx) for dy, dx in N4)
    return [(yy, xx) for yy, xx in neighbours if 0 <= yy < h and 0 <= xx < w
            and idx[yy, xx] not in (-1, idx[y, x]) and sym[yy, xx] != '.']


def colour_contacts(comp, line):
    """서로 다른 부위의 안쪽 색이 상하좌우로 닿은 칸 쌍."""
    sym, idx = comp['sym'], comp['idx']
    h, w = sym.shape
    return {((y, x), (yy, xx)) for y, x in zip(*np.nonzero((sym != '.') & (sym != line)))
            for yy, xx in ((y + 1, x), (y, x + 1))
            if yy < h and xx < w and sym[yy, xx] not in ('.', line)
            and idx[y, x] >= 0 and idx[yy, xx] >= 0 and idx[y, x] != idx[yy, xx]}


def enclosed(sym, y, x, offsets):
    h, w = sym.shape
    return all(0 <= y + dy < h and 0 <= x + dx < w and sym[y + dy, x + dx] != '.' for dy, dx in offsets)


def foreground_line(rig, comp, y, x, yy, xx):
    idx, placed = comp['idx'], comp['placed']
    return comp['sym'][yy, xx] == rig.line and placed[idx[yy, xx]]['rank'] > placed[idx[y, x]]['rank']


def can_fill(rig, comp, y, x, seam=False):
    """경계선에서 안쪽 색으로 바꿀 수 있는 칸은 앞 부위 선에 닿은 뒤 부위 칸과 관절 이음매 칸입니다."""
    return all(foreground_line(rig, comp, y, x, yy, xx) or (seam and rig.seam(comp, y, x, yy, xx))
               for yy, xx in boundary_neighbours(comp, y, x))


def part_tips(comp):
    tips = set()
    for p in comp['placed']:
        ys, xs = np.nonzero(comp['idx'] == p['rank'])
        if len(ys):
            tips |= {(int(ys[i]), int(xs[i])) for i in (ys.argmin(), ys.argmax(), xs.argmin(), xs.argmax())}
    return tips


def can_clear(rig, comp, y, x, tips):
    return y < rig.ground - 1 and (y, x) not in tips and not boundary_neighbours(comp, y, x)


def clump_pick(rig, comp, y, x, protect):
    """The cell of a 2x2 outline block to give the inside colour: inside the body, with its own part's inside colour
    beside it, not a cell the registered pose shows; a turned shape's cell before a base one, then top-left first."""
    sym, idx = comp['sym'], comp['idx']
    picks = []
    for yy, xx in ((y, x), (y, x + 1), (y + 1, x), (y + 1, x + 1)):
        if idx[yy, xx] < 0 or not enclosed(sym, yy, xx, N4):
            continue
        cell = rig.cell(comp, yy, xx)
        if cell in protect or not can_fill(rig, comp, yy, xx):
            continue
        if not any(idx[yy + dy, xx + dx] == idx[yy, xx] and sym[yy + dy, xx + dx] not in (rig.line, '.', '?')
                   for dy, dx in N4):
            continue
        picks.append((cell[0].endswith('.base'), yy, xx))
    return min(picks)[1:] if picks else None


def faults(rig, comp, protect=frozenset()):
    """[{rule, kind, y, x, cell, fix}] of one composed frame; fix 'fill' (inside colour), 'clear' or None. `protect`:
    shape cells a fix must not choose (what the registered pose shows)."""
    img = rig.render(comp)
    sym, idx, line = comp['sym'], comp['idx'], rig.line
    h, w = sym.shape
    out, taken = [], set()

    def add(rule, kind, y, x, fix, *, rear_overlap=False):
        if (y, x) in taken:
            return
        taken.add((y, x))
        rank = idx[y, x]
        part = comp['placed'][rank]['part'] if rank >= 0 else None
        out.append({'rule': rule, 'kind': kind, 'y': int(y), 'x': int(x),
                    'cell': rig.cell(comp, y, x), 'part': part, 'fix': fix, 'rearOverlap': rear_overlap})

    doubles = {(y, x) for y, x, _ in clean.inner_doubles(img, rig.line_rgb)}
    # A doubled step is trimmed, never a part's tip or a cell at the ground: a pointed foot's last cell has the same
    # shape, and taking it lifts the foot (2026-11-24, spider walk frame 2).
    tips = part_tips(comp)
    for y, x in zip(*np.nonzero((sym == line) & (idx >= 0))):
        others = boundary_neighbours(comp, y, x)
        inside = enclosed(sym, y, x, N8)
        seam = inside and any(rig.seam(comp, y, x, yy, xx) for yy, xx in others)
        rear_double = False
        for yy, xx in others:
            iy, ix = 2 * y - yy, 2 * x - xx
            if not (0 <= iy < h and 0 <= ix < w and idx[iy, ix] == idx[y, x] and sym[iy, ix] not in (line, '.', '?')):
                continue
            if foreground_line(rig, comp, y, x, yy, xx):
                rear_double = True
                break
        if (y, x) in doubles or rear_double:
            add('thick', 'thick', y, x, 'fill' if can_fill(rig, comp, y, x, seam) else None,
                rear_overlap=rear_double)
        elif clean.stair_double(img, y, x, rig.line_rgb):
            add('corner', 'stair', y, x, 'clear' if can_clear(rig, comp, y, x, tips) else None)
        elif seam:
            add('place', 'seam', y, x, 'fill' if can_fill(rig, comp, y, x, True) else None)
        elif inside and not others and not rig.own_line(*rig.cell(comp, y, x)):
            add('place', 'inside', y, x, 'fill')
    for y, x in zip(*np.nonzero(quality.clump_cells(img, rig.line_rgb))):
        for yy, xx in ((y, x), (y, x + 1), (y + 1, x), (y + 1, x + 1)):
            if (yy, xx) in taken:
                break
        else:
            pick = clump_pick(rig, comp, y, x, protect)
            if pick:
                add('corner', 'clump', *pick, 'fill')
            else:
                add('corner', 'clump', y, x, None)
    for y, x in pixel.outline_gaps(img, rig.line_rgb):
        if (y, x) not in taken:
            add('closed', 'closed', y, x, None)
    for p in comp['placed']:
        s = rig.shape(p['key'])
        if s['variant'] != 'base' and rig.fill_ratio(p['key']) < THIN_SHARE * rig.fill_ratio(f"{s['part']}.{s['raw']['baseVariant']}"):
            ys, xs = np.nonzero(comp['idx'] == p['rank'])
            if len(ys):
                nearest = np.argmin((ys - ys.mean()) ** 2 + (xs - xs.mean()) ** 2)
                out.append({'rule': 'thin', 'kind': 'thin', 'y': int(ys[nearest]), 'x': int(xs[nearest]),
                            'cell': (p['key'], -1, -1), 'part': p['part'], 'fix': None})
    return out


def registered_faults(rig):
    """What the registered pose already has: (kind, shape cell) that are no fault anywhere."""
    return {(f['kind'], f['cell']) for f in faults(rig, rig.compose(rig.rest()))}


def check(data, outline='darkest', images=None, *, registered=None):
    """Per frame (1-based) the faults that break the 외곽선 기준, the registered pose's own cells excepted. With
    `images` (RGBA arrays, one per frame) the colours are those pictures', the parts in front the rig's."""
    if outline != 'darkest':
        return {'rule': outline, 'frames': [], 'checked': False}
    rig = Rig(data)
    known, rig.drawn_joints = registered if registered is not None else (registered_faults(rig), rig.drawn_joints)
    frames = []
    for k, parts in enumerate(rig.frames(), 1):
        comp = rig.compose(parts)
        if images is not None:
            comp = rig.with_image(comp, images[k - 1])
        found = [f for f in faults(rig, comp) if (f['kind'], f['cell']) not in known]
        frames.append({'frame': k, 'faults': found})
    return {'rule': outline, 'frames': frames, 'checked': True}


def summary(report, limit=6):
    """Korean lines, one per frame and kind: '3번: 외곽선 기준 위치(붙은 부위 이음매에 선) 4곳 — 칸(x,y): …'."""
    lines = []
    for fr in report['frames']:
        by = defaultdict(list)
        for f in fr['faults']:
            by[(f['rule'], f['kind'])].append(f)
        for (rule, kind), fs in sorted(by.items(), key=lambda e: list(RULES).index(e[0][0])):
            cells = ', '.join(f"({f['x']},{f['y']})" for f in fs[:limit]) + (' …' if len(fs) > limit else '')
            lines.append({'frame': fr['frame'], 'rule': rule, 'kind': kind,
                          'cells': [{**{k: f[k] for k in ('x', 'y', 'part', 'fix')},
                                     'rearOverlap': f.get('rearOverlap', False)} for f in fs],
                          'text': f"{fr['frame']}번: 외곽선 기준 {RULES[rule]}({WHAT[kind]}) {len(fs)}곳 — 칸(x,y): {cells}"})
    return lines


def inside_colour(grid, ty, tx, line):
    for ring in (N4, N8):
        near = [grid[ty + dy, tx + dx] for dy, dx in ring
                if 0 <= ty + dy < grid.shape[0] and 0 <= tx + dx < grid.shape[1] and grid[ty + dy, tx + dx] not in ('.', line)]
        if near:
            return Counter(near).most_common(1)[0][0]
    return None


def apply_edits(rig, frames, edits):
    """한 회차의 후보를 함께 적용하고, 새로 열린 윤곽이나 맞닿은 부위 색을 만든 편집을 되돌립니다."""
    previous = {}
    for (key, ty, tx), new in edits.items():
        grid = rig.shape(key)['grid']
        previous[key, ty, tx] = grid[ty, tx]
        grid[ty, tx] = new

    line = rig.line
    while edits:
        rejected = set()
        for parts, was in frames:
            now = rig.compose(parts)
            old, sym = was['sym'], now['sym']
            h, w = sym.shape
            affected = set(zip(*np.nonzero((old != sym) | (was['idx'] != now['idx']))))
            for y, x in affected:
                for dy, dx in N4:
                    yy, xx = y + dy, x + dx
                    if not (0 <= yy < h and 0 <= xx < w):
                        if sym[y, x] not in ('.', line) and old[y, x] in ('.', line):
                            rejected.add(rig.cell(now, y, x))
                        continue
                    old_pair = {old[y, x], old[yy, xx]}
                    pair = {sym[y, x], sym[yy, xx]}
                    opens = '.' in pair and bool(pair - {'.', line}) and ('.' not in old_pair or not old_pair - {'.', line})
                    joins = not pair & {'.', line} and now['idx'][y, x] != now['idx'][yy, xx]
                    same_owners = was['idx'][y, x] == now['idx'][y, x] and was['idx'][yy, xx] == now['idx'][yy, xx]
                    if joins and same_owners and line in old_pair:
                        joins = not any(old[a, b] == line and enclosed(old, a, b, N8) and rig.seam(was, a, b, c, d)
                                        for a, b, c, d in ((y, x, yy, xx), (yy, xx, y, x)))
                    if opens or joins:
                        for a, b in ((y, x), (yy, xx)):
                            if (a, b) in affected:
                                rejected.update((rig.cell(was, a, b), rig.cell(now, a, b)))
        rejected &= edits.keys()
        if not rejected:
            break
        for key, ty, tx in rejected:
            rig.shape(key)['grid'][ty, tx] = previous[key, ty, tx]
            del edits[key, ty, tx]
    return edits


def tidy(data, outline='darkest', locked=frozenset()):
    """Shape fixes the 외곽선 기준 asks for (thickness, seams, turned leftovers, doubled steps), applied where every frame
    showing the cell in front agrees, never on a base cell the registered pose shows. {cells, shapes, before, after}."""
    if outline != 'darkest':
        return {'cells': 0, 'shapes': [], 'before': None, 'after': None, 'skipped': f'외곽선 규칙 {outline}'}
    rig = Rig(data)
    rest = rig.compose(rig.rest())
    protected = {rig.cell(rest, y, x) for y, x in zip(*np.nonzero(rest['idx'] >= 0))}
    known = registered_faults(rig)
    changed, before, after = defaultdict(set), None, None
    for _ in range(ROUNDS):
        shown, wants, total = Counter(), defaultdict(list), 0
        frames = [(parts, rig.compose(parts)) for parts in rig.frames()]
        for _, comp in frames:
            for y, x in zip(*np.nonzero(comp['idx'] >= 0)):
                shown[rig.cell(comp, y, x)] += 1
            for f in faults(rig, comp, protected):
                if (f['kind'], f['cell']) in known:
                    continue
                total += 1
                if f['fix']:
                    wants[f['cell']].append(f['fix'])
        before = total if before is None else before
        after = total
        edits = {}
        for cell, fixes in wants.items():
            if cell[0] in locked or cell in protected or len(fixes) != shown[cell] or len(set(fixes)) != 1:
                continue
            shape = rig.shape(cell[0])
            if (cell[2], cell[1]) in shape['dither']:
                continue
            grid = shape['grid']
            new = '.' if fixes[0] == 'clear' else inside_colour(grid, cell[1], cell[2], rig.line)
            if new is not None:
                edits[cell] = new
        if not apply_edits(rig, frames, edits):
            break
        for key, ty, tx in edits:
            changed[key].add((ty, tx))
    if changed:
        after = sum(1 for parts in rig.frames() for f in faults(rig, rig.compose(parts)) if (f['kind'], f['cell']) not in known)
    for key in changed:
        rig.save(key)
    return {'cells': sum(len(c) for c in changed.values()), 'shapes': sorted(changed), 'before': before, 'after': after}


def restore_rest(data, locked=frozenset()):
    """Restore the source drawing's exposed setup cells, ground contact and outline."""
    rig, clean_rig = Rig(data), Rig(data, pristine=True)
    want = clean_rig.compose(clean_rig.rest())
    fixed = defaultdict(set)
    for _ in range(ROUNDS):
        now = rig.compose(rig.rest())
        edits = 0
        for y, x in zip(*np.nonzero(now['sym'] != want['sym'])):
            for key, ty, tx in (rig.cell(now, y, x), clean_rig.cell(want, y, x)):
                if key is None or key in locked or not key.endswith('.base'):
                    continue
                g, p = rig.shape(key)['grid'], clean_rig.shape(key)['grid']
                if 0 <= ty < min(g.shape[0], p.shape[0]) and 0 <= tx < min(g.shape[1], p.shape[1]) and g[ty, tx] != p[ty, tx]:
                    g[ty, tx] = p[ty, tx]
                    fixed[key].add((ty, tx))
                    edits += 1
        if not edits:
            break
    for parts_now, parts_clean in zip(rig.frames(), clean_rig.frames()):
        now, was = rig.compose(parts_now), clean_rig.compose(parts_clean)
        ground = [(y, x) for y, x in zip(*np.nonzero((was['sym'] != '.') & (now['sym'] == '.'))) if y >= rig.ground - 1]
        for y, x in ground:
            key, ty, tx = clean_rig.cell(was, y, x)
            if key in locked:
                continue
            g = rig.shape(key)['grid']
            symbol = was['sym'][y, x]
            if 0 <= ty < g.shape[0] and 0 <= tx < g.shape[1] and g[ty, tx] == '.':
                g[ty, tx] = symbol
                fixed[key].add((ty, tx))
    # 공유 모양의 복원이 다른 프레임에 영향을 주므로 새 접촉이 없어질 때까지 다시 검사합니다.
    while True:
        changed = False
        for parts_now, parts_clean in zip(rig.frames(), clean_rig.frames()):
            now, was = rig.compose(parts_now), clean_rig.compose(parts_clean)
            contacts = colour_contacts(now, rig.line) - colour_contacts(was, clean_rig.line)
            for pair in contacts:
                if rig.seam(now, *pair[0], *pair[1]):
                    continue
                for y, x in sorted(pair, key=lambda pos: was['idx'][pos], reverse=True):
                    if pair not in colour_contacts(rig.compose(parts_now), rig.line):
                        break
                    # 원래 선을 덮은 앞 모양도 포함해 이 좌표의 변경을 원래대로 돌립니다.
                    if was['sym'][y, x] != clean_rig.line:
                        continue
                    start = was['idx'][y, x]
                    end = max(start, now['idx'][y, x]) + 1
                    for p in now['placed'][start:end]:
                        key = p['key']
                        if key in locked:
                            continue
                        tx, ty = x - p['pos'][0], y - p['pos'][1]
                        g, original = rig.shape(key)['grid'], clean_rig.shape(key)['grid']
                        if 0 <= ty < g.shape[0] and 0 <= tx < g.shape[1] and ty < original.shape[0] and tx < original.shape[1] and g[ty, tx] != original[ty, tx]:
                            g[ty, tx] = original[ty, tx]
                            fixed[key].add((ty, tx))
                            changed = True
        if not changed:
            break
    for key in fixed:
        rig.save(key)
    return {'cells': sum(len(c) for c in fixed.values()), 'shapes': sorted(fixed)}



def repair(data, locked=frozenset()):
    """Restore protected cells and fix agreed changes on newly exposed outlines."""
    restored = restore_rest(data, locked)
    composer = Rig(data)
    line = composer.line
    frames = [(parts, composer.compose(parts)) for parts in composer.frames()]
    seen, nub, outside = {}, {}, set()
    for parts, comp in frames:
        all_base = all(q["variant"] == "base" for q in parts)
        idx, sym = comp["idx"], comp["sym"]
        h, w = idx.shape
        tips = part_tips(comp)
        for y, x in zip(*np.nonzero(idx >= 0)):
            key, ty, tx = cell = composer.cell(comp, y, x)
            gaps = [(dy, dx) for dy, dx in N4 if not (0 <= y + dy < h and 0 <= x + dx < w) or idx[y + dy, x + dx] < 0]
            seen.setdefault(cell, []).append(bool(gaps) and sym[y, x] != line)
            nub.setdefault(cell, []).append(len(gaps) >= 3 and can_clear(composer, comp, y, x, tips))
            if not all_base and key.endswith(".base") and sym[y, x] != line:
                outside.update((key, ty + dy, tx + dx) for dy, dx in gaps)
    rest = composer.compose(composer.rest())
    protected = {composer.cell(rest, y, x) for y, x in zip(*np.nonzero(rest["idx"] >= 0))}
    edits = {}
    for cell, flags in seen.items():
        if cell in protected or cell[0] in locked:
            continue
        if all(nub[cell]):
            edits[cell] = "."
        elif all(flags):
            edits[cell] = line
    # A base shape whose edge only shows once a part in front of it moves away (the shoulder under a raised arm) gets the
    # outline one cell outside that edge, where the registered pose hides it under a part drawn in front of it.
    for key, ty, tx in sorted(outside):
        if key in locked:
            continue
        shape = composer.shape(key)
        grid = shape["grid"]
        if not (0 <= ty < grid.shape[0] and 0 <= tx < grid.shape[1]) or grid[ty, tx] != ".":
            continue
        part = next((p for p in rest["placed"] if p["key"] == key), None)
        if part is None:
            continue
        x, y = part["pos"][0] + tx, part["pos"][1] + ty
        w, h = composer.canvas
        if 0 <= y < h and 0 <= x < w and rest["idx"][y, x] > part["rank"]:
            edits[key, ty, tx] = line
    apply_edits(composer, frames, edits)
    changed_shapes = {key for key, _, _ in edits}
    trimmed = sum(new == "." for new in edits.values())
    for key in changed_shapes:
        composer.save(key)
    standard = tidy(data, locked=locked)
    return {"cells": len(edits) - trimmed, "trimmed": trimmed,
            "shapes": sorted(changed_shapes | set(standard["shapes"]) | set(restored["shapes"])),
            "standard": {"cells": standard["cells"], "faultsBefore": standard["before"], "faultsAfter": standard["after"]},
            "restored": restored["cells"]}
