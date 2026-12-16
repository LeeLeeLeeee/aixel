import { useLayoutEffect, useState } from 'react'
import type { Point } from '../../core/methods/pixel/tools'

export function usePixelRatio(): number {
  const [ratio, setRatio] = useState(() => window.devicePixelRatio)
  useLayoutEffect(() => {
    const query = window.matchMedia(`(resolution: ${ratio}dppx)`)
    const update = () => setRatio(window.devicePixelRatio)
    query.addEventListener('change', update)
    window.addEventListener('resize', update)
    update()
    return () => {
      query.removeEventListener('change', update)
      window.removeEventListener('resize', update)
    }
  }, [ratio])
  return ratio
}

export function pixelBitmap(width: number, height: number, ratio: number) {
  // Keep the extra high-DPI resolution within 16 megapixels when enlarging a large picture.
  const scale = Math.min(ratio, Math.sqrt(16_000_000 / (width * height)))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

// Put every cell edge on an integer bitmap coordinate. Scaling full columns and rows
// separately takes columns + rows draws when both axes are fractional.
let scaledColumns: HTMLCanvasElement | undefined

export function pixelEdge(index: number, span: number, count: number): number {
  return Math.round(index * span / count)
}

export function drawPixelImage(ctx: CanvasRenderingContext2D, image: HTMLCanvasElement, width: number, height: number): void {
  const { width: columns, height: rows } = image
  const fractionalX = width % columns !== 0
  const fractionalY = height % rows !== 0
  const drawColumns = (target: CanvasRenderingContext2D, targetHeight: number) => {
    for (let x = 0; x < columns; x++) {
      const left = pixelEdge(x, width, columns)
      const right = pixelEdge(x + 1, width, columns)
      if (right > left) target.drawImage(image, x, 0, 1, rows, left, 0, right - left, targetHeight)
    }
  }
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.imageSmoothingEnabled = false
  if (!fractionalY) {
    if (fractionalX) drawColumns(ctx, height)
    else ctx.drawImage(image, 0, 0, width, height)
  } else {
    let source = image
    if (fractionalX) {
      const scratch = scaledColumns ??= document.createElement('canvas')
      if (scratch.width !== width) scratch.width = width
      if (scratch.height !== rows) scratch.height = rows
      const horizontal = scratch.getContext('2d')!
      horizontal.clearRect(0, 0, width, rows)
      horizontal.imageSmoothingEnabled = false
      drawColumns(horizontal, rows)
      source = scratch
    }
    for (let y = 0; y < rows; y++) {
      const top = pixelEdge(y, height, rows)
      const bottom = pixelEdge(y + 1, height, rows)
      if (bottom > top) ctx.drawImage(source, 0, y, source.width, 1, 0, top, width, bottom - top)
    }
  }
  ctx.restore()
}

export function drawPixelGrid(
  ctx: CanvasRenderingContext2D, columns: number, rows: number, lineX: number, lineY: number, colors: [string, string], flip = false
): void {
  const { width, height } = ctx.canvas
  for (const [offset, color] of colors.entries()) {
    ctx.fillStyle = color
    for (let x = 1; x < columns; x++) {
      const edge = pixelEdge(x, width, columns)
      ctx.fillRect(edge + (flip ? -offset - 1 : offset) * lineX, 0, lineX, height)
    }
    for (let y = 1; y < rows; y++) ctx.fillRect(0, pixelEdge(y, height, rows) + offset * lineY, width, lineY)
  }
}

export function pixelCell(
  event: { clientX: number; clientY: number }, rect: DOMRect, columns: number, rows: number,
  width: number, height: number, ratio: number, flip = false
): Point {
  const sample = (client: number, origin: number, size: number, span: number, count: number, reversed: boolean) => {
    // Chromium snaps the canvas bounds to device pixels, even when centring or scrolling
    // puts its CSS origin between them. Invert the rounded bitmap edges at pixel centres.
    const start = Math.round(origin * ratio)
    const length = Math.max(1, Math.round((origin + size) * ratio) - start)
    const bitmap = Math.floor((Math.floor(client * ratio) - start + 0.5) * span / length)
    const column = reversed ? span - 1 - bitmap : bitmap
    return Math.ceil((column + 0.5) * count / span) - 1
  }
  return {
    x: sample(event.clientX, rect.left, rect.width, width, columns, flip),
    y: sample(event.clientY, rect.top, rect.height, height, rows, false)
  }
}
