/** M37 6절: the nearest palette colour (smallest squared RGB distance, the earlier colour on a tie). */

const HEX = /^#[0-9a-f]{6}$/

export const isHex = (value: unknown): value is string => typeof value === 'string' && HEX.test(value)

export function hexRgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]
}

export function rgbHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')
}

/** Index of the nearest colour in `palette` (lower-case `#rrggbb`). The palette must not be empty. */
export function nearestIndex(r: number, g: number, b: number, rgbs: readonly (readonly [number, number, number])[]): number {
  let best = 0
  let bestDistance = Infinity
  for (const [i, [pr, pg, pb]] of rgbs.entries()) {
    const distance = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2
    if (distance < bestDistance) {
      best = i
      bestDistance = distance
    }
  }
  return best
}

export function nearestPaletteColor(hex: string, palette: readonly string[]): string {
  if (!palette.length) return hex
  const [r, g, b] = hexRgb(hex)
  return palette[nearestIndex(r, g, b, palette.map(hexRgb))]
}
