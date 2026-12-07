import type { PaintDocument, PaintTile } from '../../../shared/paint'
import type { BlobStore } from '../../blobs'
import { blankImage, type Rgba } from '../../png'
import { PAINT_TILE_SIZE, tileKey, tileSize } from './document'
import { readPaintTile } from './tiles'

/** Composites back to front in premultiplied RGBA, rounding once per output pixel. */
export async function compositePaint(doc: PaintDocument, blobs: BlobStore): Promise<Rgba> {
  const out = blankImage(doc.canvas.width, doc.canvas.height)
  const stacks = new Map<number, { tile: PaintTile; opacity: number }[]>()
  for (const layer of doc.layers) {
    if (!layer.visible || layer.opacity === 0) continue
    for (const tile of layer.tiles) {
      const key = tileKey(tile)
      const stack = stacks.get(key) ?? []
      stack.push({ tile, opacity: layer.opacity / 255 })
      stacks.set(key, stack)
    }
  }
  for (const stack of stacks.values()) {
    const { x, y } = stack[0].tile
    const { width, height } = tileSize(doc.canvas, { x, y })
    const composite = new Float64Array(width * height * 4)
    for (const { tile, opacity } of stack) {
      const { data } = await readPaintTile(blobs, doc.canvas, tile)
      for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3] / 255 * opacity
        if (alpha === 0) continue
        const remainder = 1 - alpha
        for (let c = 0; c < 3; c++) composite[i + c] = data[i + c] * alpha + composite[i + c] * remainder
        composite[i + 3] = alpha + composite[i + 3] * remainder
      }
    }
    for (let row = 0; row < height; row++) {
      const offset = ((y * PAINT_TILE_SIZE + row) * out.width + x * PAINT_TILE_SIZE) * 4
      for (let col = 0; col < width; col++) {
        const i = (row * width + col) * 4
        const to = offset + col * 4
        const alpha = composite[i + 3]
        const byte = Math.round(alpha * 255)
        if (byte === 0) continue
        for (let c = 0; c < 3; c++) out.data[to + c] = Math.round(composite[i + c] / alpha)
        out.data[to + 3] = byte
      }
    }
  }
  return out
}
