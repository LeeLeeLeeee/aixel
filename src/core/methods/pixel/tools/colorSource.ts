import type { Grid } from './grid'
import { cellAt, inBounds } from './grid'
import { nearestColor } from './color'

/** Undefined skips a cell; null clears it. */
export type ColorSource = (x: number, y: number) => string | null | undefined
export type PaintColor = string | null | ColorSource

export function colorAt(source: PaintColor, x: number, y: number): string | null | undefined {
  return typeof source === 'function' ? source(x, y) : source
}

/** References are ordered back to front. Transparent cells reveal the next reference. */
export function underlayColors(layers: readonly Grid[], palette: readonly string[]): ColorSource {
  const mapped = new Map<string, string | null>()
  return (x, y) => {
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i]
      if (!inBounds(layer, x, y)) continue
      const color = cellAt(layer, x, y)
      if (color === null) continue
      if (!mapped.has(color)) mapped.set(color, nearestColor(color, palette))
      return mapped.get(color) ?? undefined
    }
    return undefined
  }
}
