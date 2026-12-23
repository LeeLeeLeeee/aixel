import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pixelAt, encodePng, setPixel, type Rgba } from '../../src/core/png'

/**
 * A boundary an AI drew at 1:1 on the app's island (`png`), and a Python whose 16조각 검사 finds a clear pixel at each of
 * `at` in it. The app itself refuses an AI drawing with clear pixels, so only the check's input gets them. The drawing's
 * pixels there differ from the island's, so a result repaired to the island's shape is another picture and is checked as it is.
 */
export async function holedEdgeCheck(dir: string, python: string, island: Rgba, at: { x: number; y: number }[], runDelay = 0): Promise<{ png: string; python: string }> {
  const colors = new Set<string>()
  for (let y = 0; y < island.height; y++) for (let x = 0; x < island.width; x++) {
    const color = pixelAt(island, x, y)
    if (color) colors.add(color)
  }
  const drawn = { ...island, data: island.data.slice() }
  for (const { x, y } of at) setPixel(drawn, x, y, [...colors].find((color) => color !== pixelAt(island, x, y))!)
  const holed = { ...drawn, data: drawn.data.slice() }
  for (const { x, y } of at) holed.data[(y * holed.width + x) * 4 + 3] = 0
  const png = join(dir, 'edge-drawn.png'), hole = join(dir, 'edge-holed.png'), wrapper = join(dir, 'edge-holed.sh')
  await Promise.all([writeFile(png, encodePng(drawn)), writeFile(hole, encodePng(holed))])
  await writeFile(wrapper, `#!/bin/sh
if [ "$3" = "--edge-check" ] && cmp -s "${png}" "$4/input.png"; then cp "${hole}" "$4/input.png"; fi
if [ "$#" -eq 3 ]; then sleep ${runDelay}; fi
exec "${python}" "$@"
`)
  await chmod(wrapper, 0o755)
  return { png, python: wrapper }
}
