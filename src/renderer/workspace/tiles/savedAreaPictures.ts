import type { StageTarget } from '../../../shared/stages'
import { quarterMapCell, quarterMapPoint, testMapPiece, testMapPixels, type SavedTestMapArea, type TestMapAreaPng, type TestMapRect } from '../../../shared/tileTestMap'
import { clipQuarterMapTop, quarterMapPainter, quarterMapWithSides, underDiamond } from './quarterTestMap'

export function loadTilePictures(urls: string[]): Promise<HTMLImageElement[]> {
  return Promise.all(urls.map((url) => new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('조각 그림을 열 수 없습니다.'))
    image.src = url
  })))
}

export function areaCorners(rect: TestMapRect, rows: number, size: number, quarter: boolean) {
  const { x, y, width, height } = rect
  const point = (u: number, v: number) => quarter ? quarterMapPoint(u, v, rows, size) : { x: u * size, y: v * size }
  return [point(x, y), point(x + width, y), point(x + width, y + height), point(x, y + height)]
}

type Capture = Pick<SavedTestMapArea, 'rect' | 'map' | 'tileSize' | 'quarter' | 'swaps' | 'sides'>
type AreaBackground = { kind: 'none' | 'checker' } | { kind: 'color'; color: string } | { kind: 'material'; tile: CanvasImageSource }

function canvasContext(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingEnabled = false
  return ctx
}

export function drawSavedArea(area: Capture, pieces: CanvasImageSource[], underlay: AreaBackground): CanvasRenderingContext2D {
  const { rect, map, tileSize: size, quarter, sides } = area
  const swaps = new Map(Object.entries(area.swaps))
  const points = areaCorners(rect, map.rows, size, quarter)
  const left = Math.floor(Math.min(...points.map(({ x }) => x)))
  const top = Math.floor(Math.min(...points.map(({ y }) => y)))
  const right = Math.ceil(Math.max(...points.map(({ x }) => x)))
  const { width, height } = testMapPixels(map, size, quarter)
  const bottom = Math.min(height, Math.ceil(Math.max(...points.map(({ y }) => y)))) + (sides?.thickness ?? 0)
  const ctx = canvasContext(right - left, bottom - top)

  if (!quarter) {
    ctx.translate(-left, -top)
    if (underlay.kind === 'material') {
      const pattern = ctx.createPattern(underlay.tile, 'repeat')!
      pattern.setTransform(new DOMMatrix([1, 0, 0, 1, -size / 2, -size / 2]))
      ctx.fillStyle = pattern
      ctx.fillRect(left, top, right - left, bottom - top)
    }
    for (let y = rect.y; y <= rect.y + rect.height; y++) for (let x = rect.x; x <= rect.x + rect.width; x++) {
      const piece = swaps.get(`${x},${y}`) ?? testMapPiece(map, x, y)
      ctx.drawImage(pieces[piece], (x - 0.5) * size, (y - 0.5) * size, size, size)
    }
    paintAir(ctx, underlay, left, top, right, bottom)
    return ctx
  }

  const full = canvasContext(width, height)
  if (underlay.kind === 'material') {
    const texture = canvasContext(size, size)
    texture.drawImage(underlay.tile, 0, 0)
    const tile = underDiamond(size, texture.getImageData(0, 0, size, size))
    quarterMapPainter(size, Array<CanvasImageSource>(16).fill(tile))(full, map)
  }
  quarterMapPainter(size, pieces)(full, map, swaps)
  const surface = full.getImageData(0, 0, width, height)
  clipQuarterMapTop(surface, map, size)
  const inside = (x: number, y: number) => {
    const { u, v } = quarterMapCell(x + 0.5, y + 0.5, map.rows, size)
    return u >= rect.x && v >= rect.y && u < rect.x + rect.width && v < rect.y + rect.height
  }
  // The full map determines which edges are exposed. Keep only sides cast by pixels inside the selection.
  const selectedSides = new Set<number>()
  const shown = sides ? quarterMapWithSides(surface, map, size, sides.thickness, underlay.kind === 'color' || underlay.kind === 'checker', sides.style,
    (pixel, x, y) => { if (inside(x, y)) selectedSides.add(pixel) }) : surface
  const crop = ctx.createImageData(ctx.canvas.width, ctx.canvas.height)
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const pixel = y * width + x
    const selected = inside(x, y)
    if (!selected && !selectedSides.has(pixel)) continue
    const i = ((y - top) * crop.width + x - left) * 4
    crop.data.set(shown.data.subarray(pixel * 4, pixel * 4 + 4), i)
    if (selected && crop.data[i + 3] < 255 && (underlay.kind === 'color' || underlay.kind === 'checker')) {
      const n = parseInt(underlay.kind === 'color' ? underlay.color.slice(1) : checkerColor(x, y).slice(1), 16)
      const alpha = crop.data[i + 3] / 255
      for (let c = 0; c < 3; c++) crop.data[i + c] = crop.data[i + c] * alpha + ((n >> (16 - c * 8)) & 255) * (1 - alpha)
      crop.data[i + 3] = 255
    }
  }
  ctx.putImageData(crop, 0, 0)
  return ctx
}

const checkerColor = (x: number, y: number): string => (Math.floor(x / 8) + Math.floor(y / 8)) % 2 ? '#292a30' : '#32343b'

function paintAir(ctx: CanvasRenderingContext2D, underlay: AreaBackground, left: number, top: number, right: number, bottom: number): void {
  if (underlay.kind !== 'color' && underlay.kind !== 'checker') return
  ctx.globalCompositeOperation = 'destination-over'
  if (underlay.kind === 'color') {
    ctx.fillStyle = underlay.color
    ctx.fillRect(left, top, right - left, bottom - top)
  } else {
    for (let y = Math.floor(top / 8) * 8; y < bottom; y += 8) for (let x = Math.floor(left / 8) * 8; x < right; x += 8) {
      ctx.fillStyle = checkerColor(x, y)
      ctx.fillRect(x, y, 8, 8)
    }
  }
  ctx.globalCompositeOperation = 'source-over'
}

export interface AreaPictures { area: SavedTestMapArea; before: string | null; after: string | null; changed: number | null }

export async function compareSavedAreas(target: StageTarget, areas: SavedTestMapArea[], pieces: CanvasImageSource[] | null): Promise<AreaPictures[]> {
  if (!areas.length) return []
  const refs = new Map<string, TestMapAreaPng>()
  for (const { before, underlay } of areas) {
    refs.set(before.hash, before)
    if (underlay.kind === 'material') refs.set(underlay.picture.hash, underlay.picture)
  }
  const urls = await window.aixelStages.readTestMapAreaPngs(target, [...refs.values()]).catch(() => null)
  return Promise.all(areas.map(async (area): Promise<AreaPictures> => {
    const url = urls?.[area.before.hash]
    if (!url) return { area, before: null, after: null, changed: null }
    let before: string | null = null
    try {
      const [original] = await loadTilePictures([url])
      before = url
      if (!pieces) return { area, before, after: null, changed: null }
      const { underlay } = area
      let background: AreaBackground
      if (underlay.kind === 'material') {
        const tileUrl = urls?.[underlay.picture.hash]
        if (!tileUrl) return { area, before, after: null, changed: null }
        const [tile] = await loadTilePictures([tileUrl])
        background = { kind: 'material', tile }
      } else {
        background = underlay
      }
      const ctx = drawSavedArea(area, pieces, background)
      const { width, height } = ctx.canvas
      const was = canvasContext(width, height)
      was.drawImage(original, 0, 0)
      const a = was.getImageData(0, 0, width, height).data
      const b = ctx.getImageData(0, 0, width, height).data
      let changed = 0
      for (let i = 0; i < a.length; i += 4) {
        if (a[i + 3] !== b[i + 3] || (a[i + 3] && (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]))) changed++
      }
      return { area, before, after: changed ? ctx.canvas.toDataURL() : before, changed }
    } catch {
      return { area, before, after: null, changed: null }
    }
  }))
}
