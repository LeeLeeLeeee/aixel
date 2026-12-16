"""W82: writes two tileset 시안 as image_gen draws them, for the work screen test (tests/e2e/w81TileWorkspace.spec.ts):
`good.png` (water painted over the whole frame, the variant patch a little small and off its slot, which 02 reads)
and `bad.png` (the same with grass painted between the island and the patch, which 02 refuses as a spill). The
settings are test_m44_codex_tileset.settings_of(47).

    python tests/w82_ai_pictures.py <folder>
"""
from pathlib import Path
import sys

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_m44_codex_tileset import GRASS, island, settings_of  # noqa: E402
from test_w82_ai_tileset import SCALE, ai_canvas  # noqa: E402
from tileset_geometry import canvas  # noqa: E402

if __name__ == "__main__":
    folder = Path(sys.argv[1])
    settings = settings_of(47)
    good = ai_canvas(island(settings), settings, water_all_over=True, patch_shift=(4, 4), patch_grow=-8)
    Image.fromarray(good).save(folder / "good.png")
    bad = good.copy()
    island_w, _ = canvas(settings)
    left, top = round((island_w + 2) * SCALE), round(150 * SCALE)
    bad[top:top + round(10 * SCALE), left:left + round(5 * SCALE)] = GRASS[0]
    Image.fromarray(bad).save(folder / "bad.png")
