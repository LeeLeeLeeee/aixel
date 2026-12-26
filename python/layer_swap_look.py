"""`look.sh <python> <run folder> layer_swap_look`: runs the AI's draw.py and shows its layer among the others, in each picture (W233)."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from PIL import Image  # noqa: E402

import draw_code  # noqa: E402

draw_code.run()
known = {tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) for c in json.loads(Path('palette.json').read_text(encoding='utf-8'))}
pairs = []
added = set()
for picture in json.loads(Path('layers/order.json').read_text(encoding='utf-8')):
    base = Image.open(picture['base']).convert('RGBA')
    out = Path(picture['out'])
    if out.is_symlink() or not out.is_file():
        sys.exit(f'{out}가 없습니다')
    new = Image.open(out).convert('RGBA')
    if new.size != base.size:
        sys.exit(f'{out}의 크기 {new.size}, {base.size}이어야 함')
    joined = Image.new('RGBA', base.size)
    for row in picture['rows']:
        joined.alpha_composite(new if row.get('redraw') else Image.open(f"layers/{row['file']}.png").convert('RGBA'))
    pairs.append((base, joined))
    cells = [cell for cell in new.getdata() if cell[3]]
    added |= {cell[:3] for cell in cells} - known
    changed = sum(x != y for x, y in zip(base.getdata(), joined.getdata()))
    print(f'{out} {len(cells)}칸 · 반투명 {sum(cell[3] < 255 for cell in cells)}칸 · 바뀐 칸 {changed}개')
print(f'더한 색 {len(added)}개')

boxes = [box for pair in pairs for box in (image.getbbox() for image in pair) if box]
size = pairs[0][0].size
view = (max(0, min(b[0] for b in boxes) - 2), max(0, min(b[1] for b in boxes) - 2),
        min(size[0], max(b[2] for b in boxes) + 2), min(size[1], max(b[3] for b in boxes) + 2))
wide, tall = view[2] - view[0], view[3] - view[1]
# One picture beside its original; several cuts in a row, the originals above.
side = len(pairs) == 1
zoom = max(3, min(14, 800 // max(wide, tall), 2400 // (wide * len(pairs))))
step = (wide * zoom + 24, tall * zoom + 24)
sheet = Image.new('RGBA', (step[0] * (2 if side else len(pairs)), step[1] * (1 if side else 2)), '#cfd6dc')
for i, pair in enumerate(pairs):
    for j, image in enumerate(pair):
        x, y = (j, 0) if side else (i, j)
        sheet.alpha_composite(image.crop(view).resize((wide * zoom, tall * zoom), Image.NEAREST), (x * step[0], y * step[1]))
Path('view').mkdir(exist_ok=True)
sheet.save('view/view.png')
