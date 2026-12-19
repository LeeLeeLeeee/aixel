import { createContext, useCallback, useLayoutEffect, useState, type RefObject } from 'react'
import type { Point, Rect } from '../../core/methods/pixel/tools'

export interface PixelGeometry {
  ratio: number
  width: number
  height: number
  offsetX: number
  offsetY: number
}

interface PixelViewport extends PixelGeometry {
  clip: Rect
}

export const PixelGeometryContext = createContext<PixelGeometry | null>(null)

// Keep a small area ready for compositor scrolling between repaints.
const SCROLL_MARGIN = 64

function screenBounds(rect: DOMRect, ratio: number) {
  const x = Math.round(rect.left * ratio)
  const y = Math.round(rect.top * ratio)
  return { x, y, width: Math.round(rect.right * ratio) - x, height: Math.round(rect.bottom * ratio) - y }
}

export function usePixelViewport(
  surface: RefObject<HTMLElement | null>, scroll: RefObject<HTMLElement | null> | null, width: number, height: number, enabled = true
): PixelViewport | null {
  const [area, setArea] = useState<PixelViewport | null>(null)
  const [ratio, setRatio] = useState(() => window.devicePixelRatio)
  const update = useCallback(() => {
    const art = surface.current
    const pane = scroll?.current ?? art
    if (!enabled || !art || !pane) return
    const ratio = window.devicePixelRatio
    setRatio(ratio)
    const rect = art.getBoundingClientRect()
    const full = screenBounds(rect, ratio)
    const frame = pane.getBoundingClientRect()
    const left = frame.left + pane.clientLeft
    const top = frame.top + pane.clientTop
    const padded = screenBounds(new DOMRect(left - SCROLL_MARGIN, top - SCROLL_MARGIN,
      pane.clientWidth + 2 * SCROLL_MARGIN, pane.clientHeight + 2 * SCROLL_MARGIN), ratio)
    const x = Math.max(0, padded.x - full.x)
    const y = Math.max(0, padded.y - full.y)
    const w = Math.min(full.width, padded.x + padded.width - full.x) - x
    const h = Math.min(full.height, padded.y + padded.height - full.y) - y
    if (w <= 0 || h <= 0) { setArea(null); return }
    const offsetX = full.x / ratio - rect.left
    const offsetY = full.y / ratio - rect.top
    setArea((old) => old && old.ratio === ratio && old.width === full.width && old.height === full.height
      && old.offsetX === offsetX && old.offsetY === offsetY && old.clip.x === x && old.clip.y === y
      && old.clip.width === w && old.clip.height === h
      ? old : { ratio, width: full.width, height: full.height, offsetX, offsetY, clip: { x, y, width: w, height: h } })
  }, [surface, scroll, enabled])
  // A layout change can move the art without resizing either observed box.
  useLayoutEffect(() => { update() })
  useLayoutEffect(() => {
    const art = surface.current
    const pane = scroll?.current ?? art
    if (!enabled || !art || !pane) return
    const query = window.matchMedia(`(resolution: ${ratio}dppx)`)
    const observer = new ResizeObserver(update)
    observer.observe(pane)
    observer.observe(art)
    query.addEventListener('change', update)
    window.addEventListener('resize', update)
    pane.addEventListener('scroll', update)
    return () => {
      observer.disconnect()
      query.removeEventListener('change', update)
      window.removeEventListener('resize', update)
      pane.removeEventListener('scroll', update)
    }
  }, [surface, scroll, width, height, enabled, ratio, update])
  return enabled ? area : null
}

export function pixelCanvasProps(area: PixelViewport) {
  const { width, height, x, y } = area.clip
  return { width, height, style: {
    left: area.offsetX + x / area.ratio, top: area.offsetY + y / area.ratio,
    width: width / area.ratio, height: height / area.ratio
  } }
}

export function pixelEdge(index: number, span: number, count: number): number {
  return Math.round(index * span / count)
}

function pixelIndex(devicePixel: number, span: number, count: number): number {
  return Math.ceil((devicePixel + 0.5) * count / span) - 1
}

export function pixelPosition(area: PixelGeometry, x: number, y: number, columns: number, rows: number, flip: boolean): Point {
  const coordinate = (index: number, span: number, count: number) => {
    const cell = Math.floor(index)
    const start = pixelEdge(cell, span, count)
    return start + (pixelEdge(cell + 1, span, count) - start) * (index - cell)
  }
  const left = coordinate(x, area.width, columns)
  return {
    x: area.offsetX + (flip ? area.width - left : left) / area.ratio,
    y: area.offsetY + coordinate(y, area.height, rows) / area.ratio
  }
}

export function pixelCell(event: { clientX: number; clientY: number }, rect: DOMRect, columns: number, rows: number, ratio: number, flip = false): Point {
  const full = screenBounds(rect, ratio)
  const x = Math.floor(event.clientX * ratio) - full.x
  const y = Math.floor(event.clientY * ratio) - full.y
  return {
    x: pixelIndex(flip ? full.width - 1 - x : x, Math.max(1, full.width), columns),
    y: pixelIndex(y, Math.max(1, full.height), rows)
  }
}

export function beginPixelDraw(canvas: HTMLCanvasElement | null, area: PixelViewport, flip = false) {
  const ctx = canvas?.getContext('2d')
  if (!ctx) return null
  const { clip } = area
  const x = flip ? area.width - clip.x - clip.width : clip.x
  ctx.resetTransform()
  ctx.clearRect(0, 0, clip.width, clip.height)
  ctx.setTransform(flip ? -1 : 1, 0, 0, 1, flip ? x + clip.width : -x, -clip.y)
  ctx.imageSmoothingEnabled = false
  return { ctx, clip: { ...clip, x } }
}

// First draw columns at their rounded widths, then rows at their rounded heights.
// Only columns and rows intersecting the clip go through the scratch canvas.
let scaledColumns: HTMLCanvasElement | undefined

export function drawPixelImage(ctx: CanvasRenderingContext2D, image: HTMLCanvasElement, width: number, height: number, clip: Rect): void {
  const { width: columns, height: rows } = image
  const x0 = pixelIndex(clip.x, width, columns), x1 = pixelIndex(clip.x + clip.width - 1, width, columns) + 1
  const y0 = pixelIndex(clip.y, height, rows), y1 = pixelIndex(clip.y + clip.height - 1, height, rows) + 1
  const left = pixelEdge(x0, width, columns), right = pixelEdge(x1, width, columns)
  const top = pixelEdge(y0, height, rows), bottom = pixelEdge(y1, height, rows)
  const fractionalX = width % columns !== 0
  const fractionalY = height % rows !== 0
  const drawColumns = (target: CanvasRenderingContext2D, offset: number, y: number, h: number) => {
    for (let x = x0; x < x1; x++) {
      const start = pixelEdge(x, width, columns)
      const end = pixelEdge(x + 1, width, columns)
      if (end > start) target.drawImage(image, x, y0, 1, y1 - y0, start - offset, y, end - start, h)
    }
  }
  if (!fractionalY) {
    if (fractionalX) drawColumns(ctx, 0, top, bottom - top)
    else ctx.drawImage(image, x0, y0, x1 - x0, y1 - y0, left, top, right - left, bottom - top)
    return
  }
  let source = image
  if (fractionalX) {
    const scratch = scaledColumns ??= document.createElement('canvas')
    if (scratch.width !== clip.width) scratch.width = clip.width
    if (scratch.height !== y1 - y0) scratch.height = y1 - y0
    const horizontal = scratch.getContext('2d')!
    horizontal.clearRect(0, 0, scratch.width, scratch.height)
    horizontal.imageSmoothingEnabled = false
    drawColumns(horizontal, clip.x, 0, scratch.height)
    source = scratch
  }
  for (let y = y0; y < y1; y++) {
    const start = pixelEdge(y, height, rows)
    const end = pixelEdge(y + 1, height, rows)
    if (end <= start) continue
    if (fractionalX) ctx.drawImage(source, 0, y - y0, clip.width, 1, clip.x, start, clip.width, end - start)
    else ctx.drawImage(source, x0, y, x1 - x0, 1, left, start, right - left, end - start)
  }
}

export function drawPixelGrid(
  ctx: CanvasRenderingContext2D, area: PixelViewport, clip: Rect, columns: number, rows: number, colors: [string, string], flip = false
): void {
  const line = Math.max(1, Math.round(area.ratio))
  const firstX = Math.max(1, pixelIndex(clip.x - line, area.width, columns))
  const lastX = Math.min(columns - 1, pixelIndex(clip.x + clip.width + line, area.width, columns) + 1)
  const firstY = Math.max(1, pixelIndex(clip.y - line, area.height, rows))
  const lastY = Math.min(rows - 1, pixelIndex(clip.y + clip.height + line, area.height, rows) + 1)
  for (const [i, color] of colors.entries()) {
    const offset = i === 0 ? -line : 0
    ctx.fillStyle = color
    for (let x = firstX; x <= lastX; x++) {
      ctx.fillRect(pixelEdge(x, area.width, columns) + (flip ? -offset - line : offset), clip.y, line, clip.height)
    }
    for (let y = firstY; y <= lastY; y++) {
      ctx.fillRect(clip.x, pixelEdge(y, area.height, rows) + offset, clip.width, line)
    }
  }
}
