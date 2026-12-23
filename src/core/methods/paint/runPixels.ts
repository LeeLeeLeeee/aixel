import type { PaintDocument, PaintPoint, PaintRect, PaintSize, PaintTile } from '../../../shared/paint'
import type { BlobStore } from '../../blobs'
import { blankImage, type Rgba } from '../../png'
import { PAINT_TILE_SIZE as TILE, tileKey, tileSize } from './document'
import { readPaintTile } from './tiles'

export const GENERATOR_SIZE = 1024
export const canvasRect = (canvas: PaintSize): PaintRect => ({ x: 0, y: 0, ...canvas })
export const intersects = (a: PaintRect, b: PaintRect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

export function* tilePoints(rect: PaintRect): Generator<PaintPoint> {
  for (let y = Math.floor(rect.y / TILE); y * TILE < rect.y + rect.height; y++) {
    for (let x = Math.floor(rect.x / TILE); x * TILE < rect.x + rect.width; x++) yield { x, y }
  }
}

export const tileMap = (tiles: readonly PaintTile[]): Map<number, PaintTile> =>
  new Map(tiles.map((t) => [tileKey(t), t]))

export async function loadTile(blobs: BlobStore, canvas: PaintSize, at: PaintPoint, tile: PaintTile | undefined): Promise<Rgba> {
  if (tile) return readPaintTile(blobs, canvas, tile)
  const { width, height } = tileSize(canvas, at)
  return blankImage(width, height)
}

export function blit(from: Rgba, to: Rgba, at: PaintPoint, area: PaintRect = canvasRect(from)): void {
  for (let y = 0; y < area.height; y++) {
    const start = ((area.y + y) * from.width + area.x) * 4
    to.data.set(from.data.subarray(start, start + area.width * 4), ((at.y + y) * to.width + at.x) * 4)
  }
}

export function crop(from: Rgba, area: PaintRect): Rgba {
  const out = blankImage(area.width, area.height)
  blit(from, out, { x: 0, y: 0 }, area)
  return out
}

export async function tileCrop(blobs: BlobStore, doc: PaintDocument, tiles: readonly PaintTile[], rect: PaintRect): Promise<Rgba> {
  const out = blankImage(rect.width, rect.height)
  for (const tile of tiles) {
    const x = tile.x * TILE
    const y = tile.y * TILE
    const size = tileSize(doc.canvas, tile)
    if (!intersects(rect, { x, y, ...size })) continue
    const left = Math.max(rect.x, x)
    const top = Math.max(rect.y, y)
    const right = Math.min(rect.x + rect.width, x + size.width)
    const bottom = Math.min(rect.y + rect.height, y + size.height)
    const image = await readPaintTile(blobs, doc.canvas, tile)
    blit(image, out, { x: left - rect.x, y: top - rect.y }, { x: left - x, y: top - y, width: right - left, height: bottom - top })
  }
  return out
}

/** Sample premultiplied colours. A row window keeps a vertical crop from allocating discarded pixels. */
export function resize(from: Rgba, width: number, height: number, nearest = false, rows = { top: 0, height }): Rgba {
  if (from.width === width && from.height === height && rows.height === height) return from
  const out = blankImage(width, rows.height)
  for (let y = 0; y < rows.height; y++) {
    const sy = Math.max(0, Math.min(from.height - 1, (rows.top + y + 0.5) * from.height / height - 0.5))
    const y0 = Math.floor(sy)
    const y1 = Math.min(y0 + 1, from.height - 1)
    const wy = sy - y0
    for (let x = 0; x < width; x++) {
      const sx = Math.max(0, Math.min(from.width - 1, (x + 0.5) * from.width / width - 0.5))
      const dest = (y * width + x) * 4
      if (nearest) {
        const i = (Math.round(sy) * from.width + Math.round(sx)) * 4
        out.data.set(from.data.subarray(i, i + 4), dest)
        continue
      }
      const x0 = Math.floor(sx)
      const x1 = Math.min(x0 + 1, from.width - 1)
      const wx = sx - x0
      const i = (y0 * from.width + x0) * 4
      const j = (y0 * from.width + x1) * 4
      const k = (y1 * from.width + x0) * 4
      const l = (y1 * from.width + x1) * 4
      const a = from.data[i + 3] * (1 - wx) * (1 - wy)
      const b = from.data[j + 3] * wx * (1 - wy)
      const c = from.data[k + 3] * (1 - wx) * wy
      const d = from.data[l + 3] * wx * wy
      const alpha = a + b + c + d
      out.data[dest + 3] = Math.round(alpha)
      if (out.data[dest + 3] === 0) continue
      for (let ch = 0; ch < 3; ch++) {
        out.data[dest + ch] = Math.round((from.data[i + ch] * a + from.data[j + ch] * b + from.data[k + ch] * c + from.data[l + ch] * d) / alpha)
      }
    }
  }
  return out
}

export function samePixel(a: Uint8Array, b: Uint8Array, i: number): boolean {
  return a[i] === b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2] && a[i + 3] === b[i + 3]
}

/** Chessboard distance in pixels to the nearest opposite mask value. */
export function maskDistances(mask: Rgba, inside: boolean, limit: number): Uint8Array {
  const { width, height, data } = mask
  const result = new Uint8Array(width * height)
  for (let i = 0; i < result.length; i++) result[i] = (data[i * 4 + 3] === 255) === inside ? limit : 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x
      if (!result[at]) continue
      if (x > 0) result[at] = Math.min(result[at], result[at - 1] + 1)
      if (y > 0) {
        const above = at - width
        result[at] = Math.min(result[at], result[above] + 1, result[above - Number(x > 0)] + 1, result[above + Number(x + 1 < width)] + 1)
      }
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const at = y * width + x
      if (!result[at]) continue
      if (x + 1 < width) result[at] = Math.min(result[at], result[at + 1] + 1)
      if (y + 1 < height) {
        const below = at + width
        result[at] = Math.min(result[at], result[below] + 1, result[below - Number(x > 0)] + 1, result[below + Number(x + 1 < width)] + 1)
      }
    }
  }
  return result
}

export function blendPixel(out: Uint8Array, to: number, generated: Uint8Array, from: number, weight: number): void {
  const oldAlpha = out[to + 3] * (1 - weight)
  const newAlpha = generated[from + 3] * weight
  const alpha = oldAlpha + newAlpha
  out[to + 3] = Math.round(alpha)
  for (let c = 0; c < 3; c++) out[to + c] = out[to + 3] ? Math.round((out[to + c] * oldAlpha + generated[from + c] * newAlpha) / alpha) : 0
}
