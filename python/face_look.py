"""look.sh calls this (W245): shows the AI a face enlarged with its lines, and after its draw.py ran, what it drew and what the app will refuse."""
import json
import math
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import draw_code
from PIL import Image, ImageChops, ImageDraw

BACK = '#c8c8d0'
LINES = {'upper': '#1748cb', 'lower': '#009197', 'brow': '#e06a00', 'iris': '#00a050', 'mouth': '#e0003c', 'teeth': '#a8761f', 'tongue': '#ff5482',
         'drops': '#28b4ff', 'cheeks': '#f66492', 'wrinkle': '#777790', 'jaw': '#777790', 'neck': '#777790', 'ears': '#8c3cf0', 'point': '#953473'}
job = json.loads(Path('job.json').read_text())
os.makedirs('view', exist_ok=True)
picture = lambda name: Image.open(name).convert('RGBA')


def curve(row):
    out = []
    for i in range(1, len(row)):
        a, b, c, d = row[max(i - 2, 0)], row[i - 1], row[i], row[min(i + 1, len(row) - 1)]
        steps = 8 + math.ceil(4 * math.dist(b, c))
        for j in range(steps + 1):
            t = j / steps
            out.append([b[k] + .5 * t * (c[k] - a[k] + t * (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k] + t * (3 * (b[k] - c[k]) - a[k] + d[k]))) for k in (0, 1)])
    return out


def shown(image, box, zoom):
    """That part of the picture enlarged; a big picture (a 시안) is scaled so that the same part fills the same place."""
    size = ((box[2] - box[0]) * zoom, (box[3] - box[1]) * zoom)
    width, height = job['size']
    out = Image.new('RGBA', size, BACK)
    if image.size == (width, height):
        out.alpha_composite(image.crop(box).resize(size, 0))
    else:
        kx, ky = image.width / width, image.height / height
        out.alpha_composite(image.crop((round(box[0] * kx), round(box[1] * ky), round(box[2] * kx), round(box[3] * ky))).resize(size, 3))
    return out


def ruled(image, box, zoom, grid=False):
    draw = ImageDraw.Draw(image, 'RGBA')
    for axis in (0, 1):
        for n in range(-(-box[axis] // 10) * 10, box[axis + 2], 10):
            at = (n - box[axis]) * zoom
            end = (image.height if axis == 0 else image.width) if grid else 7
            draw.line((at, 0, at, end) if axis == 0 else (0, at, end, at), fill=(0, 0, 0, 70 if grid else 255))
            draw.text((at + 2, 7) if axis == 0 else (9, at - 5), str(n), fill='#000')
    return image


def lined(image, box, zoom, values):
    draw = ImageDraw.Draw(image)
    at = lambda p: ((p[0] - box[0] + .5) * zoom, (p[1] - box[1] + .5) * zoom)

    def path(row, name):
        if len(row) > 1:
            draw.line([at(p) for p in curve(row)], fill=LINES[name], width=max(2, zoom // 4))

    def oval(o, name):
        draw.ellipse((*at((o[0] - o[2], o[1] - o[3])), *at((o[0] + o[2], o[1] + o[3]))), outline=LINES[name], width=2)
    for eye in values['eyes']:
        for name in ('lower', 'upper', 'brow'):
            path(eye[name], name)
        oval(eye['iris'], 'iris')
    for name in ('wrinkle', 'jaw', 'mouth', 'teeth', 'tongue', 'drops', 'ears'):
        for row in values.get(name) or []:
            path(row, name)
    path(values.get('neck') or [], 'neck')
    for cheek in values['cheeks']:
        oval(cheek, 'cheeks')
    for p in (values['nose'], values['chin']):
        x, y = at(p)
        draw.ellipse((x - 4, y - 4, x + 4, y + 4), fill=LINES['point'])
    return image


def points(value):
    """Every [x, y] in the values."""
    if isinstance(value, list) and len(value) == 2 and all(isinstance(n, (int, float)) for n in value):
        yield value
    elif isinstance(value, list):
        for item in value:
            yield from points(item)


def around(rows, room):
    width, height = job['size']
    xs, ys = [p[0] for p in rows], [p[1] for p in rows]
    return (max(0, int(min(xs)) - room), max(0, int(min(ys)) - room), min(width, int(max(xs)) + room + 1), min(height, int(max(ys)) + room + 1))


zoom_of = lambda box, longest: max(1, min(14, longest // max(box[2] - box[0], box[3] - box[1])))
whole = (0, 0, *job['size'])


def read():
    zoom = zoom_of(whole, 1150)
    for name in ('base', 'concept'):
        if Path(f'{name}.png').exists():
            ruled(shown(picture(f'{name}.png'), whole, zoom), whole, zoom, True).convert('RGB').save(f'view/{name}-grid.png')
    if not Path('values.json').exists():
        return print('values.json이 아직 없음')
    try:
        values = json.loads(Path('values.json').read_text())
        if 'stop' in values:
            return print('만들 수 없는 얼굴로 적음')
        face = [p for eye in values['eyes'] for name in ('upper', 'lower', 'brow') for p in eye[name]] + list(points([values['mouth'], values['chin'], values['cheeks'] and [c[:2] for c in values['cheeks']]]))
        box = around(face, 10)
        for tag, part in (('', box), ('-all', whole)):
            zoom = zoom_of(part, 1150)
            lined(ruled(shown(picture('base.png'), part, zoom), part, zoom), part, zoom, values).convert('RGB').save(f'view/lines{tag}.png')
            if Path('concept.png').exists():
                lined(ruled(shown(picture('concept.png'), part, zoom), part, zoom), part, zoom, values).convert('RGB').save(f'view/concept-lines{tag}.png')
        print('선을 겹쳐 그림')
    except (KeyError, TypeError, ValueError, IndexError) as error:
        print(f'고칠 것: values.json의 형식이 맞지 않음 ({type(error).__name__}: {error})')


def cells(mask):
    box = mask.getbbox()
    return f'{mask.histogram()[255]}칸 (x {box[0]}~{box[2] - 1}, y {box[1]}~{box[3] - 1})'


def wrong(cut, start, area, palette):
    out = []
    if cut.size != start.size:
        return [f'그림 크기 {cut.size}, {start.size}이어야 함']
    alpha = cut.getchannel('A')
    faint = alpha.point(lambda v: 255 if 0 < v < 255 else 0)
    if faint.getbbox():
        out.append(f'반투명 {cells(faint)}')
    difference = ImageChops.difference(cut, start)
    changed = Image.new('L', cut.size)
    for band in difference.split():
        changed = ImageChops.lighter(changed, band)
    outside = ImageChops.multiply(changed.point(lambda v: 255 if v else 0), ImageChops.invert(area))
    if outside.getbbox():
        out.append(f'바뀌면 안 되는 곳이 바뀜 {cells(outside)}')
    added = {'#%02x%02x%02x' % color[:3] for _, color in cut.getcolors(1 << 20) if color[3]} - set(palette)
    if len(added) > job['more']:
        out.append(f'새 색 {len(added)}개({job["more"]}개까지) {" ".join(sorted(added)[:12])}')
    return out


def draw():
    draw_code.run()
    model = json.loads(Path('model.json').read_text())
    palette = json.loads(Path('palette.json').read_text())
    box = tuple(job['box'])
    zoom = zoom_of(box, 1150)
    drawn = []
    for cut in job['cuts']:
        start, area = picture(f'start-{cut}.png'), picture(f'area-{cut}.png').getchannel('A')
        values = model['cuts'][cut]
        shown(start, box, zoom).convert('RGB').save(f'view/start-{cut}.png')
        pose = Image.blend(Image.new('RGBA', start.size, 'white'), Image.alpha_composite(Image.new('RGBA', start.size, 'white'), start), .5)
        pose.paste(Image.blend(pose, Image.new('RGBA', start.size, '#ff9640'), .28), mask=area)
        lined(ruled(shown(pose, box, zoom), box, zoom), box, zoom, values).convert('RGB').save(f'view/pose-{cut}.png')
        path = Path('out') / f'{cut}.png'
        if not path.is_file():
            print(f'{cut}: 아직 없음')
            continue
        image = picture(path)
        found = wrong(image, start, area, palette)
        print(f'{cut}: ' + ('고칠 것: ' + ' / '.join(found) if found else '검사 통과'))
        if image.size != start.size:
            continue
        drawn.append(image)
        shown(image, box, zoom).convert('RGB').save(f'view/cut-{cut}.png')
        lined(ruled(shown(image, box, zoom), box, zoom), box, zoom, values).convert('RGB').save(f'view/lines-{cut}.png')
    if Path('concept.png').exists():
        ruled(shown(picture('concept.png'), box, zoom), box, zoom, True).convert('RGB').save('view/concept-grid.png')
    if not drawn:
        return
    row = [picture('base.png')] + ([picture('peak.png')] if Path('peak.png').exists() else []) + drawn
    width, height = job['size']
    for name, scale in (('row', 3 if len(row) < 5 else 2), ('small', 1)):
        across = min(len(row), 4)
        sheet = Image.new('RGBA', ((width * scale + 8) * across, (height * scale + 8) * -(-len(row) // across)), BACK)
        for i, image in enumerate(row):
            sheet.alpha_composite(image.resize((width * scale, height * scale), 0), (i % across * (width * scale + 8), i // across * (height * scale + 8)))
        sheet.convert('RGB').save(f'view/{name}.png')


read() if job['mode'] == 'read' else draw()
