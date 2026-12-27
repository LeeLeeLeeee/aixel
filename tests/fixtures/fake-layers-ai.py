"""W233: a stand-in for the AI that takes a picture apart into layers, and for the one that draws one layer anew.

LAYERS: a folder with order.json (ids, back to front) and <id>.png. LAYERS_MODE: a file; `bad` leaves cells out both times,
`mend` only the first time.
LAYERS_CUTS: a folder with the layers of a motion's cuts, <cut>-<order>-<id>.png, for a cut taken apart."""
import json
import os
import shutil
import sys
from pathlib import Path

from PIL import Image

NAMES = {'far_arm': '먼 팔', 'far_leg': '먼 다리', 'far_boot': '먼 신발', 'near_leg': '가까운 다리', 'near_boot': '가까운 신발', 'tunic': '옷', 'pouch': '주머니',
         'near_arm': '가까운 팔', 'key': '열쇠', 'near_hand': '가까운 손', 'head': '머리', 'cape': '망토', 'bell': '방울', 'scarf': '두건'}
LIMBS = {'far_arm': ('arm', 'far'), 'far_leg': ('leg', 'far'), 'near_leg': ('leg', 'near'), 'near_arm': ('arm', 'near')}


def split_cut(out: Path) -> bool:
    base = Image.open('base.png').convert('RGBA')
    source = Path(os.environ.get('LAYERS_CUTS', 'none'))
    for number in sorted({path.name.split('-')[0] for path in source.glob('*-*-*.png')}):
        files = sorted(source.glob(f'{number}-*.png'))
        joined = Image.new('RGBA', base.size)
        for file in files:
            joined.alpha_composite(Image.open(file).convert('RGBA'))
        if joined.tobytes() != base.tobytes():
            continue
        ids = [file.stem.split('-', 2)[2] for file in files]
        for name, file in zip(ids, files):
            shutil.copyfile(file, out / f'{name}.png')
        known = dict(line[2:].split(': ', 1) for line in Path('prompt.txt').read_text().splitlines() if line.startswith('- ') and ': ' in line)
        (out / 'layers.json').write_text(json.dumps([{'id': name, 'name': known.get(name, name)} for name in ids], ensure_ascii=False))
        return True
    return False


def split(out: Path) -> None:
    if split_cut(out):
        return
    source = Path(os.environ['LAYERS'])
    mode = Path(os.environ['LAYERS_MODE']).read_text().strip()
    tried = Path('tried').exists()
    Path('tried').touch()
    rows = []
    for layer in json.loads((source / 'order.json').read_text()):
        shutil.copyfile(source / f'{layer}.png', out / f'{layer}.png')
        limb = LIMBS.get(layer)
        rows.append({'id': layer, 'name': NAMES.get(layer, layer), **({'limb': {'part': limb[0], 'depth': limb[1]}} if limb else {})})
    (out / 'layers.json').write_text(json.dumps(rows, ensure_ascii=False))
    if mode == 'bad' or (mode == 'mend' and not tried):
        image = Image.open(out / 'scarf.png').convert('RGBA')
        left, top, right, bottom = image.getbbox()
        for y in range(top, top + 3):
            for x in range(left, right):
                image.putpixel((x, y), (0, 0, 0, 0))
        image.save(out / 'scarf.png')


def redraw(out: Path) -> None:
    for picture in json.loads(Path('layers/order.json').read_text()):
        row = next(row for row in picture['rows'] if row.get('redraw'))
        image = Image.open(f"layers/{row['file']}.png").convert('RGBA')
        for y in range(image.height):
            for x in range(image.width):
                r, g, b, a = image.getpixel((x, y))
                if a:
                    image.putpixel((x, y), (30, 60 + (r + g + b) // 3 // 64 * 40, 50, 255))
        image.save(picture['out'])


def joints() -> str:
    """W240: a new run that sees a picture and nothing else; JOINTS: a file with where it says the joints are."""
    assert sorted(path.name for path in Path('.').iterdir()) == ['big.png', 'grid.png']
    names = {'arm': ['shoulder', 'elbow', 'wrist'], 'leg': ['hip', 'knee', 'ankle']}
    reads = json.loads(Path(os.environ['JOINTS']).read_text())
    return json.dumps({limb: {name: {'see': 'seen', **at} if at else {'see': 'hidden', 'x': None, 'y': None}
                              for name, at in zip(names[limb[-3:]], points)} for limb, points in reads.items()})


if __name__ == '__main__':
    print(json.dumps({'type': 'system', 'subtype': 'init', 'session_id': 'layers', 'model': 'opus'}), flush=True)
    said = '나눴습니다.'
    if Path('grid.png').exists():
        said = joints()
    else:
        folder = Path('out')
        folder.mkdir(exist_ok=True)
        redraw(folder) if Path('layers/order.json').exists() else split(folder)
    print(json.dumps({'type': 'result', 'subtype': 'success', 'is_error': False, 'session_id': 'layers', 'result': said}))
