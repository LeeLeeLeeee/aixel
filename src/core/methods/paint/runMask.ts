import type {
  PaintChange, PaintDocument, PaintLayer, PaintRect, PaintReadResult, PaintTile, PaintTileChange, PaintWriteScope
} from '../../../shared/paint'
import type { BlobStore } from '../../blobs'
import { blankImage, type Rgba } from '../../png'
import { PAINT_TILE_SIZE as TILE, tileKey } from './document'
import { storePaintTile } from './tiles'
import {
  blendPixel, blit, crop, GENERATOR_SIZE, loadTile, maskDistances, resize, tileCrop, tileMap, tilePoints
} from './runPixels'

export function scopedLayer(doc: PaintDocument, scope: PaintWriteScope): PaintLayer {
  const layer = doc.layers.find(({ id }) => id === scope.mask.layerId)
  if (!layer) throw new Error('다시 그릴 레이어가 없어졌습니다. 다시 요청해 주세요.')
  return layer
}

export async function fixMask(doc: PaintDocument, blobs: BlobStore, featherPx: number): Promise<PaintWriteScope> {
  if (!doc.redrawMask) throw new Error('다시 그릴 레이어와 마스크를 먼저 표시해 주세요.')
  const selected = tileMap(doc.selection ?? [])
  const tiles: PaintTile[] = []
  let left = doc.canvas.width
  let top = doc.canvas.height
  let right = 0
  let bottom = 0
  for (const tile of doc.redrawMask.tiles) {
    if (doc.selection && !selected.has(tileKey(tile))) continue
    const image = await loadTile(blobs, doc.canvas, tile, tile)
    const selection = doc.selection && await loadTile(blobs, doc.canvas, tile, selected.get(tileKey(tile)))
    for (let i = 0; i < image.data.length; i += 4) {
      if (image.data[i + 3] !== 255) continue
      if (selection && selection.data[i + 3] !== 255) {
        image.data.fill(0, i, i + 4)
        continue
      }
      const x = tile.x * TILE + (i / 4) % image.width
      const y = tile.y * TILE + Math.floor(i / 4 / image.width)
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x + 1)
      bottom = Math.max(bottom, y + 1)
    }
    const png = selection ? await storePaintTile(blobs, doc.canvas, tile, image) : tile.png
    if (png) tiles.push({ x: tile.x, y: tile.y, png })
  }
  if (right <= left || bottom <= top) throw new Error('다시 그릴 마스크와 선택이 겹치는 곳이 없습니다.')
  const bounds = { x: left, y: top, width: right - left, height: bottom - top }
  const pad = Math.max(32, Math.ceil(Math.max(bounds.width, bounds.height) / 4))
  const x = Math.max(0, left - pad)
  const y = Math.max(0, top - pad)
  const sourceBounds = { x, y, width: Math.min(doc.canvas.width, right + pad) - x, height: Math.min(doc.canvas.height, bottom + pad) - y }
  const scale = GENERATOR_SIZE / Math.max(sourceBounds.width, sourceBounds.height)
  const width = Math.max(1, Math.round(sourceBounds.width * scale))
  const height = Math.max(1, Math.round(sourceBounds.height * scale))
  const generatorBox = { x: Math.floor((GENERATOR_SIZE - width) / 2), y: Math.floor((GENERATOR_SIZE - height) / 2), width, height }
  return { mask: { layerId: doc.redrawMask.layerId, tiles }, bounds, sourceBounds, generatorBox, featherPx }
}

export function generatorInput(image: Rgba, box: PaintRect, nearest = false): Rgba {
  const input = blankImage(GENERATOR_SIZE, GENERATOR_SIZE)
  blit(resize(image, box.width, box.height, nearest), input, box)
  return input
}

export function tilePreconditions(doc: PaintDocument, scope: PaintWriteScope): PaintReadResult['before'] {
  const tiles = tileMap(scopedLayer(doc, scope).tiles)
  return [...tilePoints(scope.bounds)].map((at) => ({ ...at, png: tiles.get(tileKey(at))?.png ?? null }))
}

export const ALIGNMENT_WARNING = '생성 그림이 원본과 어긋납니다'

function alignmentWarning(source: Rgba, generated: Rgba, mask: Rgba): string | null {
  const outside = maskDistances(mask, false, 5)
  let sum = 0
  let count = 0
  for (let p = 0; p < outside.length; p++) {
    if (outside[p] === 0 || outside[p] > 4) continue
    const i = p * 4
    const oldAlpha = source.data[i + 3]
    const newAlpha = generated.data[i + 3]
    sum += Math.abs(oldAlpha - newAlpha)
    for (let c = 0; c < 3; c++) sum += Math.abs(source.data[i + c] * oldAlpha - generated.data[i + c] * newAlpha) / 255
    count++
  }
  return count && sum / (4 * count) > 32 ? ALIGNMENT_WARNING : null
}

export async function maskedChanges(doc: PaintDocument, scope: PaintWriteScope, drawn: Rgba, blobs: BlobStore): Promise<{
  change: PaintChange; changedPixels: number; alignmentWarning: string | null
}> {
  if (drawn.width !== drawn.height) throw new Error('생성 PNG는 정사각형이어야 합니다.')
  const { sourceBounds: box, generatorBox, featherPx } = scope
  const layer = scopedLayer(doc, scope)
  const [source, mask] = await Promise.all([
    tileCrop(blobs, doc, layer.tiles, box),
    tileCrop(blobs, doc, scope.mask.tiles, box)
  ])
  const generated = resize(crop(resize(drawn, GENERATOR_SIZE, GENERATOR_SIZE), generatorBox), box.width, box.height)
  const warning = alignmentWarning(source, generated, mask)
  const distance = featherPx && maskDistances(mask, true, featherPx)
  const current = tileMap(layer.tiles)
  const tiles: PaintTileChange[] = []
  let changedPixels = 0
  for (const tile of scope.mask.tiles) {
    const prior = current.get(tileKey(tile))
    const image = await loadTile(blobs, doc.canvas, tile, prior)
    const permitted = await loadTile(blobs, doc.canvas, tile, tile)
    let changed = false
    for (let i = 0; i < image.data.length; i += 4) {
      if (permitted.data[i + 3] !== 255) continue
      const x = tile.x * TILE + (i / 4) % image.width - box.x
      const y = tile.y * TILE + Math.floor(i / 4 / image.width) - box.y
      const p = y * mask.width + x
      const index = p * 4
      const weight = distance ? distance[p] / featherPx : 1
      blendPixel(image.data, i, generated.data, index, weight)
      const old = image.data.subarray(i, i + 4)
      if (old.every((value, ch) => value === source.data[index + ch])) continue
      changed = true
      changedPixels++
    }
    if (changed) tiles.push({ x: tile.x, y: tile.y, before: prior?.png ?? null, after: await storePaintTile(blobs, doc.canvas, tile, image) })
  }
  return { change: { type: 'paint-tiles', operation: 'masked-redraw', layerId: layer.id, tiles }, changedPixels, alignmentWarning: warning }
}

export async function maskTouches(doc: PaintDocument, scope: PaintWriteScope, rect: PaintRect, blobs: BlobStore): Promise<boolean> {
  const { bounds } = scope
  const x = Math.max(rect.x, bounds.x)
  const y = Math.max(rect.y, bounds.y)
  const width = Math.min(rect.x + rect.width, bounds.x + bounds.width) - x
  const height = Math.min(rect.y + rect.height, bounds.y + bounds.height) - y
  if (width <= 0 || height <= 0) return false
  const { data } = await tileCrop(blobs, doc, scope.mask.tiles, { x, y, width, height })
  return data.some((value, i) => i % 4 === 3 && value === 255)
}
