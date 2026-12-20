"""Build the motion sheet's detail reference from the pinned pixels and motion-sheet.md."""
import base64
import io
import json
import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


def select_regions(regions, features):
    names = [[] for _ in regions]
    for feature in features:
        match = next((i for text in (feature['name'], feature['note'])
                      for i, region in enumerate(regions) if re.search(region['words'], text, re.I)), None)
        if match is not None:
            names[match].append(feature['name'])
    for group, region in zip(names, regions):
        if group:
            yield {**region, **region.get('whenMatched', {}), 'label': ' · '.join(group)}
            continue
        yield region


def detail(image, bounds, region, parts):
    left, top, right, bottom = bounds
    w, h = right - left, bottom - top
    width = max(1, round(w * region['size'][0]))
    height = min(h - 1, max(1, round(h * region['size'][1])))
    if height < 1:
        raise ValueError('부분 그림을 자를 수 있도록 기준 그림의 높이를 확인해 주세요.')

    def crop(x, y, span=width):
        x = max(left, min(right - span, round(x - span / 2)))
        y = max(top, min(bottom - height, round(y - height / 2)))
        return image.crop((x, y, x + span, y + height))

    anchors = [p['anchor'] for p in parts if re.search(region['part'], p['id'])]
    if anchors:
        x, y = (sum(a[key] for a in anchors) / len(anchors) for key in ('x', 'y'))
        cut = crop(x, y + h * region['offsetY'])
        if cut.getbbox():
            return cut
    cx, cy = region['center']
    x, y = left + w * cx, top + h * cy
    cut = crop(x, y)
    if 'emptyWidth' in region and not cut.getbbox():
        cut = crop(x, y, round(w * region['emptyWidth']))
    if not cut.getbbox():
        raise ValueError(f"부분 그림판의 「{region['label']}」 칸이 비었습니다. 기준 그림과 부위 위치를 확인해 주세요.")
    return cut


def board(image, parts, features, rules):
    regions = rules['regions']
    cols = rules['columns']
    width, height = rules['cell']
    pad, header = rules['padding'], rules['header']
    bounds = image.getbbox()
    if not bounds:
        raise ValueError('기준 그림이 비어 있습니다.')
    out = Image.new('RGB', (cols * width, ((len(regions) + cols - 1) // cols) * height), '#252936')
    draw = ImageDraw.Draw(out)
    fonts = ['/System/Library/Fonts/AppleSDGothicNeo.ttc', 'C:/Windows/Fonts/malgun.ttf',
             '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', '/usr/share/fonts/truetype/nanum/NanumGothic.ttf']
    path = next((f for f in fonts if Path(f).is_file()), None)
    font = ImageFont.truetype(path, rules['fontSize']) if path else ImageFont.load_default()
    for i, region in enumerate(select_regions(regions, features)):
        x, y = i % cols * width, i // cols * height
        title = ' '.join(region['label'].split()) if path else region['en']
        while len(title) > 1 and draw.textlength(title, font=font) > width - 2 * pad:
            title = title[:-2] + '…'
        draw.text((x + width // 2, y + header // 2), title, fill='white', font=font, anchor='mm')
        draw.rectangle((x + pad, y + header, x + width - pad - 1, y + height - pad - 1), fill='#a2acb9')
        cut = detail(image, bounds, region, parts)
        scale = min((width - 2 * pad) / cut.width, (height - header - pad) / cut.height)
        if scale >= 1:
            scale = int(scale)
        large = cut.resize((max(1, round(cut.width * scale)), max(1, round(cut.height * scale))), Image.Resampling.NEAREST)
        out.paste(large, (x + (width - large.width) // 2, y + header + (height - header - pad - large.height) // 2), large)
    return out


if __name__ == '__main__':
    data = json.load(sys.stdin.buffer)
    source = Image.open(io.BytesIO(base64.b64decode(data['png']))).convert('RGBA')
    try:
        board(source, data['parts'], data['features'], data['rules']).save(sys.argv[1])
    except ValueError as error:
        sys.exit(str(error))
