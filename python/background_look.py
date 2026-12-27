"""Preview draw.py, separate the original cells, and locate likely sky/object mixups."""
import json
import re
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import draw_code

job = json.loads(Path('job.json').read_text())
width, height = job['width'], job['height']
out, view, given = Path('out'), Path('view'), Path('given')
for folder in [out, view, given]:
    folder.mkdir(exist_ok=True)
draw_code.run()
picture = Image.open('picture.png').convert('RGBA')
action = job['action']
if action == 'dots':
    Image.open(out / 'dots.png').save(view / 'combined.png')
    sys.exit()
rows = job['layers'] or json.loads((out / 'layers.json').read_text())
if not 2 <= len(rows) <= 5 or any(not re.fullmatch(r'[a-z][a-z0-9_-]{0,47}', row['id']) for row in rows):
    sys.exit('겹 수와 id를 확인하세요.')


def grow(mask, n):
    for _ in range(n):
        q = mask.copy()
        q[1:] |= mask[:-1]
        q[:-1] |= mask[1:]
        q[:, 1:] |= mask[:, :-1]
        q[:, :-1] |= mask[:, 1:]
        mask = q
    return mask


def inspect(marks, front):
    sky = marks == 0
    sample = sky & ~grow(front, 6)
    ring = sky & grow(front, 3)
    edge = front & grow(sky, 1)
    rgb = np.asarray(picture)[:, :, :3].astype(np.int32)
    wrong = np.zeros_like(sky)
    for y in np.flatnonzero((ring | edge).any(axis=1)):
        strip = slice(max(0, y - 2), y + 3)
        colors = rgb[strip][sample[strip]]
        if len(colors) < 8:
            continue
        colors = np.unique(colors // 4 * 4 + 2, axis=0)
        xs = np.flatnonzero(ring[y] | edge[y])
        for start in range(0, len(xs), 64):
            part = xs[start:start + 64]
            near = ((rgb[y, part, None] - colors) ** 2).sum(-1).min(1) <= 24 ** 2
            wrong[y, part] = near != sky[y, part]
    shown = np.array(picture)
    shown[wrong & ring] = (255, 0, 0, 255)
    shown[wrong & edge] = (0, 90, 255, 255)
    Image.fromarray(shown).save(view / 'wrong.png')
    report = f'view/wrong.png에서 하늘에 남은 흔적 후보(빨강) {(wrong & ring).sum()}칸, 물건에 딸려 온 하늘 후보(파랑) {(wrong & edge).sum()}칸을 보고 틀린 곳만 고치세요.'
    (view / 'wrong.txt').write_text(report if wrong.any() else '')
    print(report)


def separate():
    marks = np.asarray(Image.open(out / 'marks.png'))
    if marks.shape != (height, picture.width) or set(np.unique(marks)) != set(range(len(rows))):
        sys.exit('원본과 같은 크기의 L 그림에 각 겹 번호를 모두 쓰세요.')
    objects = np.isin(marks, [i for i, row in enumerate(rows) if not row['repeat']])
    inspect(marks, objects)
    left = (width - picture.width) // 2
    for i, row in enumerate(rows):
        key = row['id']
        hidden = marks > i
        if not job['precise']:
            ring = grow(hidden & objects, int((2 if i else 5) * picture.width / 480 + .5))
            hidden |= (marks == i) & ring
        visible = (marks == i) & ~hidden
        layer = Image.new('RGBA', (width, height))
        layer.paste(picture, (left, 0), Image.fromarray(visible))
        layer.save(given / f'{key}.png')
        mask = Image.new('L', layer.size, 255 if row['repeat'] else 0)
        mask.paste(Image.fromarray(hidden), (left, 0))
        mask.save(given / f'{key}-hidden.png')


if action == 'split':
    separate()
combined = Image.new('RGBA', (width, height))
for row in rows:
    name = row['id'] + '.png'
    path = out / name if (out / name).exists() else given / name
    if not path.exists():
        continue
    image = Image.open(path).convert('RGBA')
    if image.size != combined.size:
        sys.exit(f'{name} 크기를 {width}×{height}로 맞추세요.')
    if action == 'split':
        image = Image.composite(image, Image.open(given / name), Image.open(given / (row['id'] + '-hidden.png')))
    image.save(view / name)
    combined.alpha_composite(image)
combined.save(view / 'combined.png')
