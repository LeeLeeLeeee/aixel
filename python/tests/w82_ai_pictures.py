"""W82: writes two tileset 시안 as image_gen draws them, for the work screen test (tests/e2e/w81TileWorkspace.spec.ts):
`bad.png` (the variant patch drawn as a small island, which 02 refuses) and `good.png` (the patch a little off its slot
with lines between its tiles, which 02 reads). The settings are test_m44_codex_tileset.settings_of(47).

    python tests/w82_ai_pictures.py <folder>
"""
from pathlib import Path
import sys

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_m44_codex_tileset import island, settings_of  # noqa: E402
from test_w82_ai_tileset import ai_canvas  # noqa: E402

if __name__ == "__main__":
    folder = Path(sys.argv[1])
    settings = settings_of(47)
    drawn = island(settings)
    Image.fromarray(ai_canvas(drawn, settings, patch_island=True)).save(folder / "bad.png")
    Image.fromarray(ai_canvas(drawn, settings, swap=.1, patch_shift=(-1, 3), patch_grow=3, gap_lines=True)).save(folder / "good.png")
