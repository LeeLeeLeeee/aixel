import { useEffect, useRef, useState } from 'react'
import type { TileInk } from '../../../shared/tileWorkspace'
import { lineCells } from './TestMapCanvas'

/**
 * W82 T2 픽셀 모드: one piece large, painted pixel by pixel. Locked pixels (the edge rows the neighbours share) are not
 * painted; one drag is one edit.
 */
export function PiecePixels(p: {
  picture: string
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
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const pixels = useRef<ImageData | null>(null)
  const stroke = useRef<Map<string, TileInk> | null>(null)
  const last = useRef<{ x: number; y: number } | null>(null)
  const [, redraw] = useState(0)
  const w = p.size, h = p.height ?? p.size
  const mask = useRef<Uint8Array>(new Uint8Array())
  useEffect(() => { mask.current = Uint8Array.from(atob(p.editable), (c) => c.charCodeAt(0)) }, [p.editable])
  useEffect(() => {
    const image = new Image()
    image.onload = () => {
      const ctx = canvas.current?.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, w, h)
      ctx.drawImage(image, 0, 0)
      pixels.current = ctx.getImageData(0, 0, w, h)
      redraw((n) => n + 1)
    }
    image.src = p.picture
  }, [p.picture, w, h])
  const at = (event: React.PointerEvent) => {
    const rect = canvas.current!.getBoundingClientRect()
    return { x: Math.floor((event.clientX - rect.left) / rect.width * w), y: Math.floor((event.clientY - rect.top) / rect.height * h) }
  }
  const paint = (x: number, y: number, quiet = false): void => {
    if (x < 0 || y < 0 || x >= w || y >= h || !p.color || !stroke.current) return
    if (!mask.current[y * w + x]) return quiet ? undefined : p.onLocked()
    stroke.current.set(`${x},${y}`, { x, y, color: p.color })
    const ctx = canvas.current!.getContext('2d')!
    ctx.fillStyle = p.color
    ctx.fillRect(x, y, 1, 1)
  }
  const shown = w * p.scale, shownH = h * p.scale
  return <div className="tm-pixels" style={{ width: shown, height: shownH }}>
    <canvas ref={canvas} width={w} height={h} role="img" aria-label="조각 픽셀" className="tm-pixels-canvas"
      style={{ width: shown, height: shownH, cursor: p.disabledWhy ? 'not-allowed' : p.tool === 'picker' ? 'copy' : 'crosshair' }}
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
        paint(x, y)
      }}
      onPointerMove={(event) => {
        if (!stroke.current) return
        const { x, y } = at(event)
        const from = last.current ?? { x, y }
        if (from.x === x && from.y === y) return
        last.current = { x, y }
        // A fast drag skips pixels between two pointer events: the line between them is painted too (locked ones
        // on the way are left quietly; only the pixel under the pointer says it is locked).
        for (const cell of lineCells(from.x, from.y, x, y).slice(1, -1)) paint(cell.x, cell.y, true)
        paint(x, y)
      }}
      onPointerUp={() => {
        last.current = null
        const cells = stroke.current ? [...stroke.current.values()] : []
        stroke.current = null
        if (cells.length) p.onPaint(cells)
      }} />
    <svg className="tm-pixels-grid" width={shown} height={shownH} aria-hidden="true">
      {Array.from({ length: w - 1 }, (_, i) => <line key={`x${i}`} x1={(i + 1) * p.scale + 0.5} y1={0} x2={(i + 1) * p.scale + 0.5} y2={shownH} />)}
      {Array.from({ length: h - 1 }, (_, i) => <line key={`y${i}`} x1={0} y1={(i + 1) * p.scale + 0.5} x2={shown} y2={(i + 1) * p.scale + 0.5} />)}
    </svg>
  </div>
}
