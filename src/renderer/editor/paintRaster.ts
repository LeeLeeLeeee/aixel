import type { PaintPoint, PaintRect, PaintSize, PaintTile } from '../../shared/paint'

export const TILE_SIZE = 256
export const LAYER_LIMIT = 16

export type TileImages = ReadonlyMap<string, ImageBitmap>
export type TransformValues = { dx: number; dy: number; degrees: number; scale: number }

export function surface({ width, height }: PaintSize): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

export function context(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  return canvas.getContext('2d', { willReadFrequently: true })!
}

export function drawTiles(ctx: CanvasRenderingContext2D, tiles: PaintTile[], images: TileImages): void {
  for (const { x, y, png } of tiles) {
    const tile = images.get(png.hash)
    if (tile) ctx.drawImage(tile, x * TILE_SIZE, y * TILE_SIZE)
  }
}

export function rasterize(size: PaintSize, tiles: PaintTile[], images: TileImages): HTMLCanvasElement {
  const result = surface(size)
  drawTiles(context(result), tiles, images)
  return result
}

export function applyMask(target: HTMLCanvasElement, mask: HTMLCanvasElement, mode: 'destination-in' | 'destination-out'): void {
  const ctx = context(target)
  ctx.save()
  ctx.globalCompositeOperation = mode
  ctx.drawImage(mask, 0, 0)
  ctx.restore()
}

export function stroke(ctx: CanvasRenderingContext2D, from: PaintPoint, to: PaintPoint, size: number, color: string): void {
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = size
  ctx.lineCap = 'round'
  ctx.beginPath()
  if (from.x === to.x && from.y === to.y) {
    ctx.arc(to.x, to.y, size / 2, 0, Math.PI * 2)
    ctx.fill()
  } else {
    ctx.moveTo(from.x, from.y)
    ctx.lineTo(to.x, to.y)
    ctx.stroke()
  }
}

export function binary(canvas: HTMLCanvasElement): void {
  const ctx = context(canvas)
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
  for (let i = 0; i < image.data.length; i += 4) {
    image.data[i + 3] = image.data[i + 3] >= 128 ? 255 : 0
  }
  ctx.putImageData(image, 0, 0)
}

export function selectionShape(ctx: CanvasRenderingContext2D, points: PaintPoint[], free: boolean): void {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  ctx.fillStyle = '#fff'
  const first = points[0]
  const last = points.at(-1)!
  if (!free || points.length < 3) {
    const x = Math.floor(Math.min(first.x, last.x))
    const y = Math.floor(Math.min(first.y, last.y))
    ctx.fillRect(x, y, Math.floor(Math.max(first.x, last.x)) - x + 1, Math.floor(Math.max(first.y, last.y)) - y + 1)
    return
  }
  ctx.beginPath()
  ctx.moveTo(first.x, first.y)
  for (const point of points.slice(1)) ctx.lineTo(point.x, point.y)
  ctx.closePath()
  ctx.fill()
}

function canvasPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (!blob) return reject(new Error('변경한 타일을 PNG로 만들 수 없습니다.'))
    void blob.arrayBuffer().then((data) => resolve(new Uint8Array(data)), reject)
  }, 'image/png'))
}

/** Checks the whole candidate surface and serializes only changed tiles. */
export async function changedTiles(next: HTMLCanvasElement, before: PaintTile[], images: TileImages): Promise<(PaintPoint & { png: Uint8Array; changed?: Uint8Array })[]> {
  const { width, height } = next
  const old = new Map(before.map((t) => [`${t.x},${t.y}`, images.get(t.png.hash)]))
  const changed = []
  const nextCtx = context(next)
  const tile = surface({ width: TILE_SIZE, height: TILE_SIZE })
  const ctx = context(tile)
  for (let top = 0; top < height; top += TILE_SIZE) {
    for (let left = 0; left < width; left += TILE_SIZE) {
      const x = left / TILE_SIZE
      const y = top / TILE_SIZE
      const w = Math.min(TILE_SIZE, width - left)
      const h = Math.min(TILE_SIZE, height - top)
      const after = nextCtx.getImageData(left, top, w, h)
      tile.width = w
      tile.height = h
      const original = old.get(`${x},${y}`)
      if (original) ctx.drawImage(original, 0, 0)
      const previous = ctx.getImageData(0, 0, w, h).data
      const changedPixels = original ? new Uint8Array(Math.ceil(w * h / 8)) : undefined
      let differs = false
      for (let offset = 0; offset < previous.length; offset += 4) {
        const alpha = after.data[offset + 3]
        if (alpha === previous[offset + 3] && (!alpha || (after.data[offset] === previous[offset] &&
          after.data[offset + 1] === previous[offset + 1] && after.data[offset + 2] === previous[offset + 2]))) continue
        differs = true
        if (changedPixels) changedPixels[offset >> 5] |= 1 << ((offset >> 2) % 8)
      }
      if (!differs) continue
      // Draw from the working canvas to retain its premultiplied colours when encoding.
      ctx.clearRect(0, 0, w, h)
      ctx.drawImage(next, left, top, w, h, 0, 0, w, h)
      changed.push({ x, y, png: await canvasPng(tile), changed: changedPixels })
    }
  }
  return changed
}

export function alphaBounds(canvas: HTMLCanvasElement): PaintRect | null {
  const { width, height } = canvas
  const data = context(canvas).getImageData(0, 0, width, height).data
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[(y * width + x) * 4 + 3]) continue
      left = Math.min(x, left)
      top = Math.min(y, top)
      right = Math.max(x, right)
      bottom = Math.max(y, bottom)
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

export function transformSource(layer: HTMLCanvasElement, selection: HTMLCanvasElement | null) {
  const moving = surface(layer)
  context(moving).drawImage(layer, 0, 0)
  if (selection) applyMask(moving, selection, 'destination-in')
  const pixels = alphaBounds(moving)
  const source = selection ? alphaBounds(selection) : pixels
  return { layer, moving, selection, pixels, source }
}

function mappedBounds(rect: PaintRect, matrix: DOMMatrix): PaintRect {
  const corners = [
    matrix.transformPoint({ x: rect.x, y: rect.y }),
    matrix.transformPoint({ x: rect.x + rect.width, y: rect.y }),
    matrix.transformPoint({ x: rect.x, y: rect.y + rect.height }),
    matrix.transformPoint({ x: rect.x + rect.width, y: rect.y + rect.height })
  ]
  const x = Math.floor(Math.min(...corners.map((p) => p.x)) + 1e-8)
  const y = Math.floor(Math.min(...corners.map((p) => p.y)) + 1e-8)
  const r = Math.ceil(Math.max(...corners.map((p) => p.x)) - 1e-8)
  const b = Math.ceil(Math.max(...corners.map((p) => p.y)) - 1e-8)
  return { x, y, width: r - x, height: b - y }
}

/** Only projected areas outside the document are rasterized for clipping; transparent rotated corners don't count. */
function clippedPixels(canvas: HTMLCanvasElement, bounds: PaintRect, matrix: DOMMatrix): PaintRect[] {
  const { width, height } = canvas
  const r = bounds.x + bounds.width
  const b = bounds.y + bounds.height
  const sides = [
    { x: bounds.x, y: bounds.y, width: Math.min(r, 0) - bounds.x, height: bounds.height, edge: 'left' },
    { x: Math.max(bounds.x, width), y: bounds.y, width: r - Math.max(bounds.x, width), height: bounds.height, edge: 'right' },
    { x: bounds.x, y: bounds.y, width: bounds.width, height: Math.min(b, 0) - bounds.y, edge: 'top' },
    { x: bounds.x, y: Math.max(bounds.y, height), width: bounds.width, height: b - Math.max(bounds.y, height), edge: 'bottom' }
  ]
  return sides.flatMap((side) => {
    if (side.width <= 0 || side.height <= 0) return []
    // An outward band drawn at the candidate scale is sufficient to locate the edge; check the entire overflow in chunks.
    return clippingBand(canvas, side, matrix) ? [edgeMark(side, canvas)] : []
  })
}

function clippingBand(canvas: HTMLCanvasElement, band: PaintRect, matrix: DOMMatrix): boolean {
  const probe = surface({ width: TILE_SIZE, height: TILE_SIZE })
  const ctx = context(probe)
  for (let y = 0; y < band.height; y += TILE_SIZE) {
    for (let x = 0; x < band.width; x += TILE_SIZE) {
      ctx.resetTransform()
      ctx.clearRect(0, 0, TILE_SIZE, TILE_SIZE)
      ctx.translate(-band.x - x, -band.y - y)
      ctx.transform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f)
      ctx.drawImage(canvas, 0, 0)
      if (ctx.getImageData(0, 0, Math.min(TILE_SIZE, band.width - x), Math.min(TILE_SIZE, band.height - y)).data
        .some((value, i) => i % 4 === 3 && value !== 0)) return true
    }
  }
  return false
}

function edgeMark(side: PaintRect & { edge: string }, canvas: PaintSize): PaintRect {
  const vertical = side.edge === 'left' || side.edge === 'right'
  const extent = vertical ? canvas.height : canvas.width
  const start = Math.max(0, Math.min(extent - 1, vertical ? side.y : side.x))
  const end = Math.max(start + 1, Math.min(extent, vertical ? side.y + side.height : side.x + side.width))
  return vertical ? { x: side.edge === 'left' ? 0 : canvas.width - 1, y: start, width: 1, height: end - start } :
    { x: start, y: side.edge === 'top' ? 0 : canvas.height - 1, width: end - start, height: 1 }
}

export function transformed(base: ReturnType<typeof transformSource>, values: TransformValues) {
  if (!base.source) return null
  const { source, layer, moving, selection, pixels } = base
  const x = source.x + source.width / 2
  const y = source.y + source.height / 2
  const matrix = new DOMMatrix().translate(x + values.dx, y + values.dy).rotate(values.degrees)
    .scale(values.scale).translate(-x, -y)
  const result = surface(layer)
  const ctx = context(result)
  if (selection) {
    ctx.drawImage(layer, 0, 0)
    applyMask(result, selection, 'destination-out')
  }
  // Canvas interpolation uses premultiplied RGBA.
  ctx.setTransform(matrix)
  ctx.drawImage(moving, 0, 0)
  let selected: HTMLCanvasElement | null = null
  if (selection) {
    selected = surface(layer)
    const selectCtx = context(selected)
    selectCtx.setTransform(matrix)
    selectCtx.drawImage(selection, 0, 0)
    binary(selected)
  }
  const clipped = pixels ? clippedPixels(moving, mappedBounds(pixels, matrix), matrix) : []
  return { result, selected, source, destination: mappedBounds(source, matrix), clipped }
}
