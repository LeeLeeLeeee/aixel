"""Touch up a composed body cut without editing any of its shared part tiles."""
import numpy as np

import pixel
import quality
import rig_outline_rules as outline
from rig_plan_checks import MIN


def clean(rig, comp, registered, keep, touched, *, use_outline=True):
    sym, idx = comp['sym'], comp['idx']
    h, w = sym.shape
    tips = outline.part_tips(comp)
    dither = rig.dither(comp)
    protected = dither.copy()
    for part in comp['placed']:
        shape = rig.shape(part['key'])['raw']
        if part['key'] in touched or shape['attachment'] in touched:
            protected |= idx == part['rank']
    # A thin part cannot spare as many silhouette cells as the body. Use the same coverage
    # limit as the final drawing check and keep the ground and the tips fixed.
    clear_budget = [int((idx == part['rank']).sum() * (1 - MIN['shape'])) for part in comp['placed']]
    line = rig.line_rgb if use_outline else None
    edge_colors = set()
    if use_outline:
        line_lab = pixel.oklab(np.asarray(line, dtype=float))
        edge_colors = {symbol for symbol, color in rig.rgb.items()
                       if np.linalg.norm(pixel.oklab(np.asarray(color, dtype=float)) - line_lab) <= pixel.GAP_DE}
    preserve = {symbol for symbol, color in rig.symbols.items() if color and color.lower() in keep}

    def inspect():
        defects = [f for f in outline.faults(rig, comp) if (f['kind'], f['cell']) not in registered] if use_outline else []
        image = rig.render(comp)
        stray = quality.stray_cells(image, line, dither)
        opened = len(pixel.outline_gaps(image, line)) if use_outline else 0
        return defects, stray, opened

    def fill(y, x):
        key, ty, tx = rig.cell(comp, y, x)
        if key is None or ('thick', (key, ty, tx)) in registered or not outline.enclosed(sym, y, x, outline.N4):
            return None
        grid = rig.shape(key)['grid']
        color = outline.inside_colour(grid, ty, tx, rig.line)
        if color is not None:
            return color
        # A short visible edge can cover all its nearby fill. Sample the same part before looking farther.
        view = grid[max(0, ty - 2):ty + 3, max(0, tx - 2):tx + 3]
        fill_cells = view[(view != '.') & (view != rig.line)]
        if fill_cells.size:
            colors, counts = np.unique(fill_cells, return_counts=True)
            return colors[counts.argmax()]

    def can_trim(y, x):
        owner = idx[y, x]
        return owner >= 0 and clear_budget[owner] > 0 and outline.can_clear(rig, comp, y, x, tips)

    def candidates(defects, stray, *, overlap):
        for fault in defects:
            y, x, kind = fault['y'], fault['x'], fault['kind']
            if overlap:
                if fault.get('rearOverlap', False) or kind == 'seam':
                    color = fill(y, x)
                    if color is not None:
                        yield ((y, x, color),)
                continue
            if kind == 'closed':
                yield ((y, x, rig.line),)
            if kind not in ('thick', 'seam', 'inside', 'clump', 'stair'):
                continue
            cells = [(y, x)]
            if kind == 'clump':
                cells += [(y + dy, x + dx) for dy, dx in ((0, 1), (1, 0), (1, 1))]
            for yy, xx in cells:
                if not (0 <= yy < h and 0 <= xx < w and sym[yy, xx] == rig.line):
                    continue
                color = fill(yy, xx)
                if color is not None:
                    yield ((yy, xx, color),)
                if kind in ('stair', 'clump') and can_trim(yy, xx):
                    # Remove a doubled step and redraw any same-part fill its removal puts on the edge
                    # together, so the outline never needs to pass through an open intermediate cut.
                    owner = idx[yy, xx]
                    exposed = [(yy + dy, xx + dx, rig.line) for dy, dx in outline.N4
                               if 0 <= yy + dy < h and 0 <= xx + dx < w and idx[yy + dy, xx + dx] == owner
                               and sym[yy + dy, xx + dx] not in edge_colors]
                    if not outline.enclosed(sym, yy, xx, outline.N4):
                        yield ((yy, xx, '.'), *exposed)
        if overlap:
            return
        for y, x in np.argwhere(stray):
            owner = idx[y, x]
            if owner < 0 or sym[y, x] in preserve:
                continue
            if can_trim(y, x):
                yield ((y, x, '.'),)

    def score(defects, stray, opened):
        return len(defects) + int(stray.sum()), opened

    defects, stray, opened = inspect()
    current = score(defects, stray, opened)
    # Resolve what belongs to the back or joined edge first, then touch up the assembled silhouette.
    for overlap in ((True, False) if use_outline else (False,)):
        improved = True
        while improved:
            improved = False
            for edits in dict.fromkeys(candidates(defects, stray, overlap=overlap)):
                before = [(y, x, sym[y, x]) for y, x, _ in edits]
                if any(protected[y, x] or color in preserve for y, x, color in before):
                    continue
                for y, x, color in edits:
                    sym[y, x] = color
                trial, scraps, gaps = inspect()
                count = score(trial, scraps, gaps)
                if count < current and gaps <= opened and scraps.sum() <= stray.sum():
                    current, defects, stray, opened = count, trial, scraps, gaps
                    improved = True
                    for y, x, color in edits:
                        if color == '.':
                            clear_budget[idx[y, x]] -= 1
                    break
                for y, x, color in before:
                    sym[y, x] = color


def build(folder, keep=(), touched=(), *, use_outline=True):
    rig = outline.Rig(folder)
    registered = outline.registered_faults(rig) if use_outline else set()
    images, changes = [], []
    keep = {color.lower() for color in keep}
    touched = set(touched)
    # Explicitly attached hand-drawn shapes can also be turned into new variants.
    touched.update(f"__{key}" for key in list(touched))
    for parts in rig.frames():
        comp = rig.compose(parts)
        before = comp['sym'].copy()
        clean(rig, comp, registered, keep, touched, use_outline=use_outline)
        after = comp['sym']
        patches = [{'x': int(x), 'y': int(y), 'before': rig.symbols.get(before[y, x]), 'after': rig.symbols.get(after[y, x])}
                   for y, x in np.argwhere(before != after)]
        images.append(rig.render(comp))
        changes.append(patches)
    return images, changes
