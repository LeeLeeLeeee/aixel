"""W240: one drawn cut enlarged for reading its joints, and the same with its cells numbered. PNG in, big.png and grid.png in argv[1]."""
import io
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

EVERY = 5
RIM = 34

picture = Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGBA')
left, top, right, bottom = picture.getbbox()
left, top = (max(0, at - 3) // EVERY * EVERY for at in (left, top))
right, bottom = min(picture.width, right + 3), min(picture.height, bottom + 3)
cut = picture.crop((left, top, right, bottom))
zoom = max(2, min(24, 1100 // max(cut.size)))
large = cut.resize((cut.width * zoom, cut.height * zoom), Image.Resampling.NEAREST)
big = Image.new('RGB', large.size, '#c8c8d0')
big.paste(large, (0, 0), large)
grid = Image.new('RGB', (big.width + RIM, big.height + RIM), 'white')
grid.paste(big, (RIM, RIM))
draw = ImageDraw.Draw(grid, 'RGBA')
font = ImageFont.load_default()
# A large picture's lines stay as far apart as the numbers need.
step = EVERY * max(1, -(-40 // (EVERY * zoom)))
for x in range(left, right + 1, step):
    at = RIM + (x - left) * zoom
    draw.line([(at, RIM), (at, grid.height)], fill=(255, 0, 160, 150 if x % (step * 2) == 0 else 70))
    draw.text((at - 8, 10), str(x), fill='black', font=font)
for y in range(top, bottom + 1, step):
    at = RIM + (y - top) * zoom
    draw.line([(RIM, at), (grid.width, at)], fill=(255, 0, 160, 150 if y % (step * 2) == 0 else 70))
    draw.text((4, at - 6), str(y), fill='black', font=font)
folder = Path(sys.argv[1])
big.save(folder / 'big.png')
grid.save(folder / 'grid.png')
