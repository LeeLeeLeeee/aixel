"""`look.sh <python> <run folder> layer_look`: runs the AI's draw.py and shows its layers enlarged and joined (W233)."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from PIL import Image, ImageDraw  # noqa: E402

import draw_code  # noqa: E402

BACK = '#c8c8d0'
PER_SHEET = 8
draw_code.run()
base = Image.open('base.png').convert('RGBA')
left, top, right, bottom = base.getbbox()
view = (max(0, left - 2), max(0, top - 2), min(base.width, right + 2), min(base.height, bottom + 2))
wide, tall = view[2] - view[0], view[3] - view[1]
zoom = max(3, min(10, 480 // max(wide, tall)))
Path('view').mkdir(exist_ok=True)

listed = Path('out/layers.json')
if not listed.is_file():
    sys.exit('out/layers.json이 없습니다')
layers = []
for row in json.loads(listed.read_text(encoding='utf-8')):
    path = Path('out') / f"{row['id']}.png"
    if path.is_symlink() or not path.is_file():
        print(f"{row['id']}: 파일 없음")
        continue
    image = Image.open(path).convert('RGBA')
    if image.size != base.size:
        print(f"{row['id']}: 크기 {image.size}, {base.size}이어야 함")
        continue
    layers.append((row['id'], image))


def shown(image, marks=()):
    out = Image.new('RGBA', (wide * zoom, tall * zoom), BACK)
    out.alpha_composite(image.crop(view).resize(out.size, Image.NEAREST))
    draw = ImageDraw.Draw(out)
    for x, y in marks:
        a, b = (x - view[0]) * zoom, (y - view[1]) * zoom
        draw.rectangle((a, b, a + zoom - 1, b + zoom - 1), outline='#ff00ff')
    return out


joined = Image.new('RGBA', base.size)
known = {cell[:3] for cell in base.getdata() if cell[3]}
for name, image in layers:
    cells = [cell for cell in image.getdata() if cell[3]]
    new = sum(cell[3] < 255 or cell[:3] not in known for cell in cells)
    print(f'{name}: {len(cells)}칸' + (f' · 새 색이나 반투명 {new}칸' if new else '') + ('' if cells else ' · 비어 있음'))
    joined.alpha_composite(image)
wrong = [(i % base.width, i // base.width) for i, (one, two) in enumerate(zip(base.getdata(), joined.getdata())) if (one[3] or two[3]) and one != two]
print(f'base.png와 다른 칸 {len(wrong)}개' + (': ' + ' '.join(f'({x},{y})' for x, y in wrong[:60]) if wrong else ''))

pair = Image.new('RGBA', (wide * zoom * 2 + 8, tall * zoom), '#fff')
pair.paste(shown(base), (0, 0))
pair.paste(shown(joined, wrong), (wide * zoom + 8, 0))
pair.save('view/joined.png')
for old in Path('view').glob('layers-*.png'):
    old.unlink()
for sheet in range(0, len(layers), PER_SHEET):
    some = layers[sheet:sheet + PER_SHEET]
    out = Image.new('RGBA', ((wide * zoom + 8) * min(4, len(some)), (tall * zoom + 20) * ((len(some) + 3) // 4)), '#fff')
    draw = ImageDraw.Draw(out)
    for i, (name, image) in enumerate(some):
        x, y = i % 4 * (wide * zoom + 8), i // 4 * (tall * zoom + 20)
        draw.text((x + 4, y + 4), name, fill='#000')
        out.paste(shown(image), (x, y + 18))
    out.save(f'view/layers-{sheet // PER_SHEET + 1}.png')
