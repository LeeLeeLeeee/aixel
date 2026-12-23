import { randomUUID } from 'node:crypto'
import type { PaintDocument, PaintPngRef, PaintPoint, PaintPutTilesRequest, PaintPutTilesResult, PaintSize, PaintTile } from '../../../shared/paint'
import { openAsset } from '../../asset'
import type { BlobStore } from '../../blobs'
import { openLibrary } from '../../library'
import { blankImage, decodePng, encodePng, type Rgba } from '../../png'
import { StageStore } from '../../stage'
import { PAINT_MAX_CANVAS, PAINT_TILE_SIZE, tilePoint, tileRows, tileSize } from './document'

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

export class UnreadablePngError extends Error {}

/** Check IHDR dimensions before decompression allocates pixel buffers. */
export function decodePaintPng(bytes: Uint8Array, expected?: PaintSize): Rgba {
  if (!(bytes instanceof Uint8Array) || bytes.length < 33) throw new UnreadablePngError('PNG를 읽을 수 없습니다.')
  const header = Buffer.from(bytes.buffer, bytes.byteOffset, 24)
  if (!header.subarray(0, 8).equals(pngSignature) || header.readUInt32BE(8) !== 13 || header.toString('ascii', 12, 16) !== 'IHDR') {
    throw new UnreadablePngError('PNG를 읽을 수 없습니다.')
  }
  const width = header.readUInt32BE(16)
  const height = header.readUInt32BE(20)
  if (!width || !height || width > PAINT_MAX_CANVAS || height > PAINT_MAX_CANVAS) {
    throw new Error('PNG는 가로와 세로가 1–4096px이어야 합니다.')
  }
  if (expected && (width !== expected.width || height !== expected.height)) {
    throw new Error(`타일 PNG 크기는 ${expected.width}×${expected.height}px이어야 합니다.`)
  }
  try {
    return decodePng(bytes)
  } catch {
    throw new UnreadablePngError('PNG를 읽을 수 없습니다.')
  }
}

/** Normalizes transparent pixels and omits all-transparent tiles. */
function tilePng(image: Rgba): Buffer | null {
  let hasPixels = false
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i + 3] === 0) image.data.fill(0, i, i + 3)
    else hasPixels = true
  }
  return hasPixels ? encodePng(image) : null
}

async function putTile(blobs: BlobStore, bytes: Buffer | null): Promise<PaintPngRef | null> {
  if (!bytes) return null
  const { hash } = await blobs.put(bytes, 'png')
  return { hash, ext: 'png' }
}

/** Stores generator or editor pixels with the same normalization as uploaded tiles. */
export function storePaintTile(blobs: BlobStore, canvas: PaintSize, at: PaintPoint, image: Rgba): Promise<PaintPngRef | null> {
  const { width, height } = tileSize(canvas, tilePoint(at, canvas))
  if (image.width !== width || image.height !== height || image.data.length !== width * height * 4) {
    throw new Error(`타일은 ${width}×${height}px RGBA여야 합니다.`)
  }
  return putTile(blobs, tilePng({ ...image, data: Buffer.from(image.data) }))
}

export async function readPaintTile(blobs: BlobStore, canvas: PaintSize, tile: PaintTile): Promise<Rgba> {
  const bytes = await blobs.get(tile.png)
  return decodePaintPng(bytes, tileSize(canvas, tile))
}

/** Accepts only tiles the core's encoder would store, and checks mask alpha for mask changes. */
export async function validatePaintTiles(blobs: BlobStore, canvas: PaintSize, tiles: readonly PaintTile[], mask = false): Promise<void> {
  for (const tile of tiles) {
    try {
      const bytes = await blobs.get(tile.png)
      const image = decodePaintPng(bytes, tileSize(canvas, tile))
      if (mask && image.data.some((value, i) => i % 4 === 3 && value !== 0 && value !== 255)) {
        throw new Error('마스크의 알파는 0 또는 255여야 합니다.')
      }
      if (!tilePng(image)?.equals(bytes)) throw new Error('색이 있는 칸을 코어로 저장한 타일 PNG를 넣어 주세요.')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`타일 (${tile.x}, ${tile.y}): ${message}`)
    }
  }
}

export async function paintTilesFromImage(image: Rgba, blobs: BlobStore): Promise<PaintTile[]> {
  const { width, height } = image
  const canvas = { width, height }
  const tiles: PaintTile[] = []
  for (let top = 0; top < height; top += PAINT_TILE_SIZE) {
    for (let left = 0; left < width; left += PAINT_TILE_SIZE) {
      const x = left / PAINT_TILE_SIZE
      const y = top / PAINT_TILE_SIZE
      const size = tileSize(canvas, { x, y })
      const tile = blankImage(size.width, size.height)
      for (let y = 0; y < size.height; y++) {
        const offset = ((top + y) * width + left) * 4
        tile.data.set(image.data.subarray(offset, offset + size.width * 4), y * size.width * 4)
      }
      const png = await putTile(blobs, tilePng(tile))
      if (png) tiles.push({ x, y, png })
    }
  }
  return tiles
}

/** Copies a PNG to one new layer for external files and picture sets. */
export async function paintDocumentFromPng(bytes: Uint8Array, blobs: BlobStore, name = '그림'): Promise<PaintDocument> {
  return paintDocumentFromImage(decodePaintPng(bytes), blobs, name)
}

export async function paintDocumentFromImage(image: Rgba, blobs: BlobStore, name: string): Promise<PaintDocument> {
  const canvas = { width: image.width, height: image.height }
  const tiles = await paintTilesFromImage(image, blobs)
  return {
    schemaVersion: 1, canvas, selection: null, redrawMask: null, layout: null,
    layers: [{ id: randomUUID(), name, visible: true, opacity: 255, blend: 'normal', tiles }]
  }
}

/** Validates the whole upload under the stage lock, then stores blobs without editing the draft. */
export async function putPaintTiles(request: PaintPutTilesRequest): Promise<PaintPutTilesResult> {
  const { target, baseHash } = request
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  if (asset.meta.method !== 'paint') throw new Error('2D 그림 작업본에서 타일을 저장해 주세요.')
  const stage = new StageStore<PaintDocument>(asset, target.stageId)
  const def = stage.method.graph?.(asset).stages.find(({ id }) => id === target.stageId)
  if (!def?.editable) throw new Error('이 단계에서는 편집기 타일을 저장할 수 없습니다.')
  return stage.withCurrentDraft(baseHash, async (draft) => {
    const { canvas } = draft.document
    const rows = tileRows(request.tiles, canvas, ({ png }) => ({ png }))
    const packets = rows.map(({ x, y, png }) => {
      if (!(png instanceof Uint8Array)) throw new Error('타일의 PNG 바이트를 보내 주세요.')
      return { x, y, bytes: tilePng(decodePaintPng(png, tileSize(canvas, { x, y }))) }
    })
    const tiles: PaintPutTilesResult['tiles'] = []
    for (const { x, y, bytes } of packets) tiles.push({ x, y, png: await putTile(asset.blobs, bytes) })
    return { tiles }
  })
}
