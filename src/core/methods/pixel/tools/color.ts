const HEX = /^#[0-9a-f]{6}$/

/** `#rrggbb` in lower case, the only colour form a pixel document stores. */
export function isPaletteHex(value: unknown): value is string {
  return typeof value === 'string' && HEX.test(value)
}

/** Accepts `#RGB`, `#RRGGBB` (any case, `#` optional) and returns `#rrggbb`, or null. */
export function normalizeHex(text: string): string | null {
  const raw = text.trim().replace(/^#/, '').toLowerCase()
  if (/^[0-9a-f]{3}$/.test(raw)) return `#${[...raw].map((c) => c + c).join('')}`
  if (/^[0-9a-f]{6}$/.test(raw)) return `#${raw}`
  return null
}

function rgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]
}

/**
 * The palette colour that looks closest (weighted RGB distance, "redmean"). Null for an empty palette.
 * Used to suggest a colour when a picked colour is refused because it is not in the palette.
 */
export function nearestColor(hex: string, palette: readonly string[]): string | null {
  const [r1, g1, b1] = rgb(hex)
  let best: string | null = null
  let bestDistance = Infinity
  for (const candidate of palette) {
    const [r2, g2, b2] = rgb(candidate)
    const rm = (r1 + r2) / 2
    const dr = r1 - r2
    const dg = g1 - g2
    const db = b1 - b2
    const distance = (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db
    if (distance < bestDistance) {
      bestDistance = distance
      best = candidate
    }
  }
  return best
}
