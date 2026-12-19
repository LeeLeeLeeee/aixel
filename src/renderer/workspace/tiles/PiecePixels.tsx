import { DesignReferenceWindow, type ReferenceControl } from '../../common/DesignReference'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import type { TileInk } from '../../../shared/tileWorkspace'
import { beginPixelDraw, drawPixelGrid, drawPixelImage, pixelCanvasProps, pixelCell, usePixelViewport } from '../../editor/pixelCanvas'
import { lineCells } from './TestMapCanvas'

/**
 * W82 T2 픽셀 모드: one piece large, painted pixel by pixel. Locked pixels (the edge rows the neighbours share) are not
 * painted; one drag is one edit.
 */
export function PiecePixels(p: {
  picture: string
  reference: ReferenceControl
  size: number
  /** W83 qmap: a quarter-view piece is size × ceil(size / 2); square when left out. */
  height?: number
  /** Base64 mask, 1 = may be painted. */
  editable: string
  scale: number
  color: string | null
  tool: 'pencil' | 'picker'
  disabledWhy: string | null
  onPaint(cells: TileInk[]): void
  onPickColor(color: string): void
  onLocked(): void
}): React.JSX.Element {
  const surface = useRef<HTMLDivElement>(null)
  const source = useRef<HTMLCanvasElement>(null)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const pixels = useRef<ImageData | null>(null)
  const stroke = useRef<Map<string, TileInk> | null>(null)
  const last = useRef<{ x: number; y: number } | null>(null)
  const w = p.size, h = p.height ?? p.size
  const shown = w * p.scale, shownH = h * p.scale
  const area = usePixelViewport(surface, null, shown, shownH)
  const redraw = useCallback(() => {
    if (!area) return
    const draw = beginPixelDraw(canvas.current, area)
    if (!draw || !source.current) return
    drawPixelImage(draw.ctx, source.current, area.width, area.height, draw.clip)
    drawPixelGrid(draw.ctx, area, draw.clip, w, h, ['#00000027', '#00000027'])
  }, [area, w, h])
  const redrawRef = useRef(redraw)
  useLayoutEffect(() => {
    redrawRef.current = redraw
    redraw()
  }, [redraw])
  const mask = useRef<Uint8Array>(new Uint8Array())
  useEffect(() => { mask.current = Uint8Array.from(atob(p.editable), (c) => c.charCodeAt(0)) }, [p.editable])
  useEffect(() => {
    const image = new Image()
    image.onload = () => {
      const bitmap = document.createElement('canvas')
      bitmap.width = w
      bitmap.height = h
      const ctx = bitmap.getContext('2d')!
      ctx.drawImage(image, 0, 0)
      pixels.current = ctx.getImageData(0, 0, w, h)
      source.current = bitmap
      redrawRef.current()
    }
    image.src = p.picture
    return () => { image.onload = null }
  }, [p.picture, w, h])
  const at = (event: React.PointerEvent) => {
    return pixelCell(event, surface.current!.getBoundingClientRect(), w, h, window.devicePixelRatio)
  }
  const paint = (x: number, y: number, quiet = false): boolean => {
    if (x < 0 || y < 0 || x >= w || y >= h || !p.color || !stroke.current) return false
    if (!mask.current[y * w + x]) {
      if (!quiet) p.onLocked()
      return false
    }
    stroke.current.set(`${x},${y}`, { x, y, color: p.color })
    const ctx = source.current?.getContext('2d')
    if (!ctx) return false
    ctx.fillStyle = p.color
    ctx.fillRect(x, y, 1, 1)
    return true
  }
  const bitmap = area ? pixelCanvasProps(area) : null
  return <div ref={surface} className="tm-pixels" style={{ width: shown, height: shownH }}>
    <canvas ref={canvas} {...bitmap} role="img" aria-label="조각 픽셀" className="tm-pixels-canvas"
      style={{ ...bitmap?.style, cursor: p.disabledWhy ? 'not-allowed' : p.tool === 'picker' ? 'copy' : 'crosshair' }}
      onPointerDown={(event) => {
        if (p.disabledWhy || event.button !== 0) return
        const { x, y } = at(event)
        if (p.tool === 'picker') {
          const data = pixels.current?.data
          if (!data) return
          const i = (y * w + x) * 4
          return p.onPickColor(`#${[data[i], data[i + 1], data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`)
        }
        event.currentTarget.setPointerCapture(event.pointerId)
        stroke.current = new Map()
        last.current = { x, y }
        if (paint(x, y)) redraw()
      }}
      onPointerMove={(event) => {
        if (!stroke.current) return
        const { x, y } = at(event)
        const from = last.current ?? { x, y }
        if (from.x === x && from.y === y) return
        last.current = { x, y }
        // A fast drag skips pixels between two pointer events: the line between them is painted too (locked ones
        // on the way are left quietly; only the pixel under the pointer says it is locked).
        let changed = false
        for (const cell of lineCells(from.x, from.y, x, y).slice(1, -1)) {
          changed = paint(cell.x, cell.y, true) || changed
        }
        if (paint(x, y) || changed) redraw()
      }}
      onPointerUp={() => {
        last.current = null
        const cells = stroke.current ? [...stroke.current.values()] : []
        stroke.current = null
        if (cells.length) p.onPaint(cells)
      }} />
    <DesignReferenceWindow control={p.reference} host={surface} viewport={surface} art={surface} />
  </div>
}
