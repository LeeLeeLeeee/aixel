"""`look.sh <python> <run folder> direct_look`: runs the AI's draw.py and shows its cuts enlarged beside their poses (W166)."""
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from PIL import Image, ImageChops, ImageDraw  # noqa: E402

import draw_code  # noqa: E402
from head_size import Head  # noqa: E402

BACK = '#c8c8d0'
job = json.loads(Path('job.json').read_text(encoding='utf-8'))
size = (job['width'], job['height'])
colors = {tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) for c in job['palette'] or ()}
draw_code.run()

# A first picture has no base.png: the design it is painted from stands beside it.
design = None if os.path.exists('base.png') else Image.open('design.png').convert('RGBA')
base = Image.new('RGBA', size) if design else Image.open('base.png').convert('RGBA')
head = Head(base, job['head']) if job['head'] else None
left, top, right, bottom = base.getbbox() or (*size, 0, 0)
for cut in job['cuts']:
    l, t, r, b = cut['limit']
    left, top, right, bottom = min(left, l), min(top, t), max(right, r + 1), max(bottom, b + 1)
view = (max(0, left - 2), max(0, top - 2), min(size[0], right + 2), min(size[1], bottom + 2))
wide, tall = view[2] - view[0], view[3] - view[1]
zoom = max(3, min(16, 800 // max(wide, tall)))


def shown(image, z=zoom, area=None, ruler=True, scale=1):
    out = Image.new('RGBA', (wide * z, tall * z), BACK)
    out.alpha_composite(image.convert('RGBA').crop([edge * scale for edge in view]).resize(out.size, Image.NEAREST))
    draw = ImageDraw.Draw(out)
    if ruler:
        for y in range(view[1] // 10 * 10 + 10, view[3], 10):
            draw.line((0, (y - view[1]) * z, 6, (y - view[1]) * z), fill='#000')
            draw.text((8, (y - view[1]) * z - 5), str(y), fill='#000')
        for x in range(view[0] // 10 * 10 + 10, view[2], 10):
            draw.line(((x - view[0]) * z, 0, (x - view[0]) * z, 6), fill='#000')
            draw.text(((x - view[0]) * z - 6, 8), str(x), fill='#000')
    if area:
        draw.rectangle(((area[0] - view[0]) * z, (area[1] - view[1]) * z, (area[2] + 1 - view[0]) * z, (area[3] + 1 - view[1]) * z), outline='#0060ff')
    return out


def moved(image, same):
    # A motion that hardly moves: the cells that are not the still picture's, as measureStill counts them.
    still, feet = job['still'], job['still']['feet']
    l, t, r, b = job['head'] or (0, 0, 0, 0)
    cells = [(i % size[0], i // size[0]) for i, (one, two) in enumerate(zip(image.getdata(), same.getdata())) if one != two and (one[3] or two[3])]
    if not cells:
        return '  바뀐 칸 없음'
    share = len(cells) / max(1, sum(c[3] > 0 for c in same.getdata()))
    wrong = [f'{name} {n}칸 바뀜' for name, n in (('발', sum(y >= feet for _, y in cells)), ('머리와 얼굴', sum(l <= x < r and t <= y < b - 2 for x, y in cells))) if n]
    if share > still['most']:
        wrong.append('숨 쉬는 곳만 다시 칠해야 함')
    return f'  바뀐 칸 {len(cells)}개(몸의 {share * 100:.0f}%) · {cells[0][1]}~{cells[-1][1]}줄' + (f' · 고칠 것: {", ".join(wrong)}' if wrong else '')


def layers_check(number, image):
    layers = []
    for path in Path('out/layers').glob(f'{number}-*.png'):
        name = re.fullmatch(r'\d+-([0-9]+)-(.+)\.png', path.name)
        if not name:
            return f'레이어 파일 이름 확인: {path.name}'
        layers.append((int(name[1]), path))
    if not layers:
        return '레이어 없음'
    if len({order for order, _ in layers}) != len(layers):
        return '레이어 순서 번호가 겹침'
    combined = Image.new('RGBA', image.size)
    for _, path in sorted(layers):
        try:
            with Image.open(path) as layer:
                if layer.size != image.size:
                    return f'레이어 크기 다름: {path.name} ({layer.width}×{layer.height})'
                combined.alpha_composite(layer.convert('RGBA'))
        except (OSError, ValueError) as error:
            return f'레이어 읽기 실패: {path.name} ({error})'
    diff = ImageChops.difference(combined, image)
    count = sum(any(pixel) for pixel in diff.getdata())
    return f'레이어 합성 다름: {count}칸' if count else f'레이어 합성 일치: {len(layers)}장'


os.makedirs('view', exist_ok=True)
same = Image.open('still.png').convert('RGBA') if job.get('still') and job['still']['picture'] else None
row = [] if design else [base]
for cut in job['cuts']:
    n = cut['number']
    path = Path('out') / f'cut-{n}.png'
    if not path.exists():
        print(f'cut {n}: out/cut-{n}.png 없음')
        continue
    image = Image.open(path).convert('RGBA')
    if image.size != size:
        print(f'cut {n}: 크기 {image.size}, {size}여야 함')
        continue
    box = image.getbbox()
    if not box:
        print(f'cut {n}: 빈 그림')
        continue
    row.append(image)
    same = same or image
    used = {c for _, c in image.getcolors(size[0] * size[1]) if c[3]}
    off = {c for c in used if c[3] != 255 or colors and c[:3] not in colors}
    l, t, r, b = cut['limit']
    over = [f'{side} {by}칸' for side, by in (('왼쪽', l - box[0]), ('위', t - box[1]), ('오른쪽', box[2] - 1 - r), ('아래', box[3] - 1 - b)) if by > 0]
    print(f'cut {n}: x {box[0]}~{box[2] - 1}, y {box[1]}~{box[3] - 1} · 영역 ' + (f'넘침({", ".join(over)})' if over else '안')
          + f' · 쓴 색 {len(used)}개' + (f' · 팔레트 밖 색 {len(off)}개' if off else ''))
    found = head and head.find(image, cut.get('turnedHead'))
    if found:
        print(f'  머리 크기 {found["scale"] * 100:.0f}% · 기울기 {found["tilt"]}도 · 머리끝 {found["top"]}줄' + (f'(목표 {cut["headTop"]}줄)' if cut['headTop'] is not None else '')
              + ('' if found['match'] >= .6 else ' · 가려져 정확하지 않음'))
    if not design and not job.get('repeat'):
        print(f'  {layers_check(n, image)}')
    if job.get('still'):
        print(moved(image, same))
    if job.get('repeat'):
        # A background fills the canvas: the whole of it, its pieces enlarged, and where two copies meet.
        shown(image, max(1, 1600 // wide)).convert('RGB').save(f'view/cut-{n}.png')
        big = shown(image, 3)
        for i, x in enumerate(range(0, wide, 320), 1):
            big.crop((x * 3, 0, min(x + 320, wide) * 3, tall * 3)).convert('RGB').save(f'view/part-{i}.png')
        half = min(160, wide)
        plain = shown(image, 3, ruler=False)
        seam = Image.new('RGBA', (half * 6, tall * 3))
        seam.paste(plain.crop(((wide - half) * 3, 0, wide * 3, tall * 3)), (0, 0))
        seam.paste(plain.crop((0, 0, half * 3, tall * 3)), (half * 3, 0))
        seam.convert('RGB').save('view/seam.png')
        continue
    pair = Image.new('RGBA', (wide * zoom * 2 + 10, tall * zoom), '#fff')
    if design:
        seen = design.crop(job.get('designBox') or design.getbbox())
        seen.thumbnail((wide * zoom, tall * zoom))
        pair.alpha_composite(seen, ((wide * zoom - seen.width) // 2, tall * zoom - seen.height))
    else:
        pair.paste(shown(Image.open(f'pose-{n}.png'), scale=job['poseZoom']), (0, 0))
    pair.paste(shown(image, area=cut['limit']), (wide * zoom + 10, 0))
    pair.convert('RGB').save(f'view/cut-{n}.png')
small = max(1, min(4, 2000 // (wide * max(1, len(row)))))
strip = Image.new('RGBA', (wide * small * max(1, len(row)), tall * small), BACK)
for i, image in enumerate(row):
    strip.paste(shown(image, small, ruler=False), (i * wide * small, 0))
strip.convert('RGB').save('view/row.png')
