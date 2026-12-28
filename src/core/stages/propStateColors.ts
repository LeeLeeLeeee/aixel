import type { PropColorChoice, PropColorPreview } from '../../shared/kinds'
import { hexRgb, nearestPaletteColor, rgbHex } from '../../shared/layered/color'
import { layerPng } from '../ai/layerPictures'
import { hashJson } from '../hash'
import { usedColors } from '../kinds/firstDraw'
import { encodePng, type Rgba } from '../png'
import { pngUrl } from './pictures'
import { onPalette } from './tileMotion'

/** Keep small shade differences on the existing ramp. A different colour must be at least 32 RGB units away. */
function far(color: string, palette: string[]): boolean {
  const [r, g, b] = hexRgb(color)
  const [x, y, z] = hexRgb(nearestPaletteColor(color, palette))
  return (r - x) ** 2 + (g - y) ** 2 + (b - z) ** 2 >= 32 ** 2
}

function counts({ data }: Rgba): Map<string, number> {
  const colors = new Map<string, number>()
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue
    const color = rgbHex(data[i], data[i + 1], data[i + 2])
    colors.set(color, (colors.get(color) ?? 0) + 1)
  }
  return colors
}

export function propPng(picture: PropColorChoice, base: { width: number; height: number; palette: string[] },
  current: string[], game: string[] | null): { preview: PropColorPreview } | { bytes: Buffer; palette: string[] } {
  const { image } = layerPng(picture.png, base.width, base.height)
  const colors = counts(image)
  if (!colors.size) throw new Error('빈 그림은 넣을 수 없습니다.')
  const allowed = game?.length ? game.map(c => c.toLowerCase()) : null
  // 06 starts with the colours of 05. A second drop can reuse colours already accepted in 06.
  // The prop itself goes out in the colours of 05, so its states may use them even when the game's palette has changed.
  const original = allowed ? current.filter(c => base.palette.includes(c) || allowed.includes(c.toLowerCase())) : current
  const stamp = hashJson([base.palette, current, allowed])
  if (picture.choice && picture.stamp !== stamp) throw new Error('팔레트가 바뀌었습니다. PNG를 다시 놓아 주세요.')
  const render = (palette: string[]) => onPalette({ ...image, data: image.data.slice() }, palette)
  const before = render(original)
  const unchanged = { bytes: encodePng(before), palette: current }
  if (picture.choice === 'original') return unchanged
  const missing = [...colors].filter(([color]) => far(color, original))
  if (!missing.length) return unchanged

  const expanded = [...original]
  const added: string[] = []
  let full = false
  // Most-used colours have priority if there are few slots left.
  for (const [color] of missing.sort((a, b) => b[1] - a[1])) {
    const candidate = allowed ? nearestPaletteColor(color, allowed) : color
    if (expanded.length && !far(candidate, expanded)) continue
    if (current.length + added.length >= 256) {
      full = true
      break
    }
    added.push(candidate)
    expanded.push(candidate)
  }
  const after = expanded.length ? render(expanded) : before
  const different = !Buffer.from(before.data).equals(after.data)
  if (picture.choice === 'expanded') {
    if (!different) throw new Error('팔레트에 더할 색이 없습니다.')
    return { bytes: encodePng(after), palette: [...current, ...added] }
  }
  return { preview: {
    stamp, width: image.width, height: image.height, sourceCount: colors.size, paletteCount: current.length,
    gameCount: allowed?.length ?? 0, full, added, original: { png: pngUrl(unchanged.bytes), colors: usedColors(before) },
    expanded: different ? { png: pngUrl(encodePng(after)), colors: usedColors(after) } : null
  } }
}
