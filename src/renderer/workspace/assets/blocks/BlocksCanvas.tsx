/**
 * W82 I5 덩어리 그림: the 픽셀 손질 picture with the block colours over it, the shapes with their handles, the 빈 곳 and
 * 겹침 marks after 덩어리 확인, and an AI candidate's 관절 or 부위. Pixel (x, y) has its centre at (x + .5, y + .5) on
 * the picture; shapes are kept in pixel-centre coordinates (contract-blocks.md).
 */
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import type { BlockCandidate, BlockCheck, BlockShape, BlockSheet } from '../../../../shared/blocks'
import { blockColor, shapeCorners } from './blockEdit'

export type BlockTool = 'brush' | 'eraser' | 'fill' | 'rect' | 'circle' | 'capsule' | 'move' | 'hand'
export type Pixel = { x: number; y: number }

/** What a press on the picture asks the screen to do; the screen changes the sheet. */
export interface CanvasHandlers {
  /** brush · eraser: the pixels under the pointer since the last call, from the press to the release. */
  stroke: (phase: 'start' | 'move' | 'end', from: Pixel, to: Pixel) => void
  fill: (at: Pixel) => void
  /** A shape tool: the drag from `a` to `b`; `done` on release. */
  draw: (a: Pixel, b: Pixel, done: boolean) => void
  /** 옮기기 · 돌리기: pick (null: nothing under the press), then drag a handle or the body. */
  pick: (at: Pixel) => BlockShape | null
  grab: (shape: BlockShape, handle: Handle, to: { x: number; y: number }, done: boolean) => void
}
export type Handle = { kind: 'body'; from: { x: number; y: number } } | { kind: 'corner'; index: number } | { kind: 'rotate' }

export interface CanvasRef {
  /** Scrolls so the pixel is in the middle; `zoomIn` doubles the fitting zoom first. */
  show: (cell: Pixel, zoomIn?: boolean) => void
  fit: () => void
  zoomBy: (step: 1 | -1) => void
  zoom: number
}

const PAD = 24

export const BlocksCanvas = forwardRef<CanvasRef, {
  width: number
  height: number
  pictureUrl: string
  pictureOpacity?: number
  sheet: BlockSheet
  check: BlockCheck
  /** 덩어리 색 보기 */
  colors: boolean
  opacity: number
  /** 고른 덩어리만 보기: the others are left out. */
  only: string | null
  /** After 덩어리 확인: the 빈 곳 and 겹침 pixels are marked. */
  marks: boolean
  /** The 빈 곳 being looked at. */
  focus: number | null
  showShapes: boolean
  selectedShape: string | null
  preview: BlockShape | null
  tool: BlockTool
  /** Off while a request runs or a candidate is shown: the picture is looked at only. */
  editable: boolean
  brush: number
  candidate: BlockCandidate | null
  candidateView: 'joints' | 'parts'
  /** The zoom to start at (the asset's last, 결정 5). */
  startZoom: number | null
  onZoom: (zoom: number) => void
  onPointer: (at: Pixel | null) => void
  handlers: CanvasHandlers
  /** Laid over the picture at its place and zoom. */
  over?: (zoom: number) => React.ReactNode
}>(function BlocksCanvas(p, ref) {
  const scroll = useRef<HTMLDivElement>(null)
  const [area, setArea] = useState({ w: 0, h: 0 })
  const [zoom, setZoom] = useState<number | null>(p.startZoom || null)
  const fitZoom = area.w ? Math.max(1, Math.floor(Math.min((area.w - PAD * 2) / p.width, (area.h - PAD * 2) / p.height))) : 1
  const z = zoom ?? fitZoom
  const picW = p.width * z, picH = p.height * z
  const spaceW = Math.max(area.w, picW + PAD * 2), spaceH = Math.max(area.h, picH + PAD * 2)
  const left = Math.round((spaceW - picW) / 2), top = Math.round((spaceH - picH) / 2)

  useLayoutEffect(() => {
    const box = scroll.current
    if (!box) return
    const read = (): void => setArea({ w: box.clientWidth, h: box.clientHeight })
    read()
    const watch = new ResizeObserver(read)
    watch.observe(box)
    return () => watch.disconnect()
  }, [])
  const onZoom = p.onZoom
  useEffect(() => { if (area.w) onZoom(z) }, [z, area.w, onZoom])

  const center = (cell: Pixel, at = z): void => {
    const box = scroll.current
    if (!box) return
    const w = Math.max(area.w, p.width * at + PAD * 2), h = Math.max(area.h, p.height * at + PAD * 2)
    box.scrollLeft = (w - p.width * at) / 2 + (cell.x + 0.5) * at - area.w / 2
    box.scrollTop = (h - p.height * at) / 2 + (cell.y + 0.5) * at - area.h / 2
  }
  const pending = useRef<Pixel | null>(null)
  useLayoutEffect(() => {
    if (!pending.current) return
    center(pending.current)
    pending.current = null
  })
  useImperativeHandle(ref, () => ({
    show: (cell, zoomIn) => {
      if (zoomIn && z < fitZoom * 2) {
        pending.current = cell
        setZoom(fitZoom * 2)
      } else center(cell)
    },
    fit: () => setZoom(null),
    zoomBy: (step) => setZoom(Math.max(1, Math.min(64, step > 0 ? z * 2 : Math.floor(z / 2)))),
    zoom: z
  }))

  // ── 덩어리 색 (one pixel a cell, scaled without smoothing) ──
  const owners = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = owners.current
    const g = canvas?.getContext('2d')
    if (!canvas || !g) return
    g.clearRect(0, 0, p.width, p.height)
    if (p.candidate && p.candidateView === 'parts') {
      const shade = new Map<string, string>()
      const counts = new Map<string, number>()
      for (const part of p.candidate.parts) {
        const n = counts.get(part.blockId) ?? 0
        counts.set(part.blockId, n + 1)
        shade.set(part.id, partShade(blockColor(part.blockId), n))
      }
      for (const part of p.candidate.parts) {
        g.fillStyle = shade.get(part.id)!
        for (const c of part.cells) g.fillRect(c % p.width, Math.floor(c / p.width), 1, 1)
      }
      return
    }
    if (!p.colors) return
    p.check.owners.forEach((id, c) => {
      if (!id || (p.only && id !== p.only)) return
      g.fillStyle = blockColor(id)
      g.fillRect(c % p.width, Math.floor(c / p.width), 1, 1)
    })
  }, [p.check, p.colors, p.only, p.width, p.height, p.candidate, p.candidateView])

  // ── 빈 곳 · 겹침 marks, drawn at the zoom so each pixel has its own frame ──
  const marks = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = marks.current
    const g = canvas?.getContext('2d')
    if (!canvas || !g) return
    g.clearRect(0, 0, canvas.width, canvas.height)
    if (!p.marks) return
    const frame = (c: number, color: string, line: number): void => {
      g.strokeStyle = '#000'
      g.lineWidth = line + 2
      g.strokeRect((c % p.width) * z + 1, Math.floor(c / p.width) * z + 1, z - 2, z - 2)
      g.strokeStyle = color
      g.lineWidth = line
      g.strokeRect((c % p.width) * z + 1, Math.floor(c / p.width) * z + 1, z - 2, z - 2)
    }
    for (const { cell } of p.check.overlaps) frame(cell, '#facc15', 1)
    for (const { cells } of p.check.detached) for (const c of cells) frame(c, '#facc15', 1)
    for (const c of p.check.empty) frame(c, '#f87171', c === p.focus ? 3 : 2)
  }, [p.marks, p.check, p.focus, z, p.width])

  // ── pointer ──
  const drag = useRef<{ kind: 'stroke' | 'draw' | 'grab' | 'pan'; a: Pixel; last: Pixel; shape?: BlockShape; handle?: Handle; sx: number; sy: number; px: number; py: number } | null>(null)
  const picture = useRef<HTMLDivElement>(null)
  const at = (e: React.PointerEvent): { x: number; y: number } => {
    const box = picture.current!.getBoundingClientRect()
    return { x: (e.clientX - box.left) / z, y: (e.clientY - box.top) / z }
  }
  const cell = (point: { x: number; y: number }): Pixel => ({ x: Math.floor(point.x), y: Math.floor(point.y) })
  const inside = (c: Pixel): boolean => c.x >= 0 && c.y >= 0 && c.x < p.width && c.y < p.height
  /** Shapes are kept in pixel-centre coordinates: a point on the picture is half a pixel less. */
  const centred = (point: { x: number; y: number }): { x: number; y: number } => ({ x: point.x - 0.5, y: point.y - 0.5 })

  const down = (e: React.PointerEvent<HTMLDivElement>, handle?: { shape: BlockShape; handle: Handle }): void => {
    if (e.button !== 0) return
    const box = scroll.current
    const point = at(e)
    const c = cell(point)
    const base = { a: c, last: c, sx: box?.scrollLeft ?? 0, sy: box?.scrollTop ?? 0, px: e.clientX, py: e.clientY }
    const pan = p.tool === 'hand' || e.altKey
    if (pan) drag.current = { kind: 'pan', ...base }
    else if (!p.editable) return
    else if (handle) drag.current = { kind: 'grab', ...base, shape: handle.shape, handle: handle.handle }
    else if (p.tool === 'brush' || p.tool === 'eraser') {
      drag.current = { kind: 'stroke', ...base }
      p.handlers.stroke('start', c, c)
    } else if (p.tool === 'fill') {
      if (inside(c)) p.handlers.fill(c)
      return
    } else if (p.tool === 'move') {
      const shape = p.handlers.pick(c)
      if (!shape) return
      drag.current = { kind: 'grab', ...base, shape, handle: { kind: 'body', from: centred(point) } }
    } else {
      drag.current = { kind: 'draw', ...base }
      p.handlers.draw(clamp(c), clamp(c), false)
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    e.stopPropagation()
  }
  const clamp = (c: Pixel): Pixel => ({ x: Math.max(0, Math.min(p.width - 1, c.x)), y: Math.max(0, Math.min(p.height - 1, c.y)) })
  const move = (e: React.PointerEvent<HTMLDivElement>): void => {
    const point = at(e)
    const c = cell(point)
    p.onPointer(inside(c) ? c : null)
    const d = drag.current
    if (!d) return
    if (d.kind === 'pan') {
      const box = scroll.current
      if (box) {
        box.scrollLeft = d.sx - (e.clientX - d.px)
        box.scrollTop = d.sy - (e.clientY - d.py)
      }
      return
    }
    if (c.x === d.last.x && c.y === d.last.y && d.kind !== 'grab') return
    if (d.kind === 'stroke') p.handlers.stroke('move', d.last, c)
    else if (d.kind === 'draw') p.handlers.draw(clamp(d.a), clamp(c), false)
    else if (d.kind === 'grab' && d.shape && d.handle) p.handlers.grab(d.shape, d.handle, centred(point), false)
    d.last = c
  }
  const up = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = drag.current
    drag.current = null
    if (!d) return
    const point = at(e)
    if (d.kind === 'stroke') p.handlers.stroke('end', d.last, d.last)
    else if (d.kind === 'draw') p.handlers.draw(clamp(d.a), clamp(cell(point)), true)
    else if (d.kind === 'grab' && d.shape && d.handle) p.handlers.grab(d.shape, d.handle, centred(point), true)
  }

  const cursor = p.tool === 'hand' ? 'grab' : !p.editable ? 'default' : p.tool === 'move' ? 'default' : 'crosshair'
  const shapes = p.showShapes ? [...p.sheet.paint.shapes.filter((s) => s.id !== p.preview?.id), ...(p.preview ? [p.preview] : [])] : []
  const selected = shapes.find((s) => s.id === p.selectedShape) ?? null
  const labels = p.candidate ? [] : blockLabels(p.check, p.sheet, p.width)

  return (
    <div ref={scroll} className="bk-scroll" onPointerLeave={() => p.onPointer(null)}>
      <div className="bk-space" style={{ width: spaceW, height: spaceH }}>
        <div ref={picture} className="bk-picture" style={{ left, top, width: picW, height: picH, cursor }}
          onPointerDown={(e) => down(e)} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
          <div className="bk-checker" />
          <img src={p.pictureUrl} alt="픽셀 손질 그림" draggable={false} className="bk-img" style={{ opacity: (p.candidate ? 0.55 : 1) * (p.pictureOpacity ?? 1) }} />
          <canvas ref={owners} width={p.width} height={p.height} className="bk-owners" aria-hidden="true"
            style={{ opacity: p.candidate ? (p.candidateView === 'parts' ? 0.85 : p.opacity / 100 * 0.6) : p.opacity / 100 }} />
          <canvas ref={marks} width={picW} height={picH} className="bk-marks" aria-hidden="true" />
          {labels.map(({ id, name, x, y }) => (
            <span key={id} className="bk-label" style={{ left: x * z, top: y * z, background: blockColor(id) }}>{name}</span>
          ))}
          {p.over?.(z)}
          <svg className="bk-svg" width={picW} height={picH} aria-hidden="true">
            {shapes.map((s) => <ShapeLine key={s.id} shape={s} zoom={z} dim={!!p.only && s.blockId !== p.only} />)}
            {p.candidate && p.candidateView === 'joints' ? <Joints candidate={p.candidate} zoom={z} /> : null}
          </svg>
          {selected && p.editable && p.tool === 'move' ? <Handles shape={selected} zoom={z} onDown={(handle, e) => down(e, { shape: selected, handle })} /> : null}
        </div>
      </div>
    </div>
  )
})

function partShade(hex: string, n: number): string {
  const v = parseInt(hex.slice(1), 16)
  const k = [1, 0.72, 1.18, 0.55, 1.3][n % 5]
  const ch = (s: number): number => Math.max(0, Math.min(255, Math.round(((v >> s) & 255) * k)))
  return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`
}

/** The name of each block at the middle of its pixels (the pixel of its own nearest to the mean). */
function blockLabels(check: BlockCheck, sheet: BlockSheet, width: number): { id: string; name: string; x: number; y: number }[] {
  const sums = new Map<string, { x: number; y: number; n: number; cells: number[] }>()
  check.owners.forEach((id, c) => {
    if (!id) return
    const s = sums.get(id) ?? { x: 0, y: 0, n: 0, cells: [] }
    s.x += c % width
    s.y += Math.floor(c / width)
    s.n++
    s.cells.push(c)
    sums.set(id, s)
  })
  return sheet.items.flatMap(({ id, name }) => {
    const s = sums.get(id)
    if (!s) return []
    const mx = s.x / s.n, my = s.y / s.n
    let best = s.cells[0]
    let distance = Infinity
    for (const c of s.cells) {
      const d = (c % width - mx) ** 2 + (Math.floor(c / width) - my) ** 2
      if (d < distance) { distance = d; best = c }
    }
    return [{ id, name, x: best % width + 0.5, y: Math.floor(best / width) + 0.5 }]
  })
}

function ShapeLine({ shape, zoom, dim }: { shape: BlockShape; zoom: number; dim: boolean }): React.JSX.Element {
  const w = shape.width * zoom, h = shape.height * zoom
  const cx = (shape.center.x + 0.5) * zoom, cy = (shape.center.y + 0.5) * zoom
  const r = shape.kind === 'rect' ? 2 : Math.min(w, h) / 2
  const color = blockColor(shape.blockId)
  return (
    <g transform={`rotate(${shape.angle} ${cx} ${cy})`} opacity={dim ? 0.3 : 1}>
      <rect x={cx - w / 2} y={cy - h / 2} width={w} height={h} rx={r} fill="none" stroke="#000" strokeWidth={4} />
      <rect x={cx - w / 2} y={cy - h / 2} width={w} height={h} rx={r} fill="none" stroke={color} strokeWidth={2} />
    </g>
  )
}

function Joints({ candidate, zoom }: { candidate: BlockCandidate; zoom: number }): React.JSX.Element {
  const byId = new Map(candidate.joints.map((j) => [j.id, j]))
  const at = (v: number): number => (v + 0.5) * zoom
  return (
    <g>
      {candidate.joints.map((j) => {
        const parent = j.parent ? byId.get(j.parent) : null
        return parent ? <line key={`l-${j.id}`} x1={at(parent.point.x)} y1={at(parent.point.y)} x2={at(j.point.x)} y2={at(j.point.y)} stroke="#fff" strokeWidth={2} /> : null
      })}
      {candidate.joints.map((j) => (
        <circle key={j.id} cx={at(j.point.x)} cy={at(j.point.y)} r={5} fill={candidate.outside.includes(j.id) ? '#f87171' : '#facc15'} stroke="#000" strokeWidth={1.5} />
      ))}
    </g>
  )
}

/** 고른 도형: 모서리 손잡이 넷(크기), 위 손잡이(돌리기, 원 말고). */
function Handles({ shape, zoom, onDown }: { shape: BlockShape; zoom: number; onDown: (handle: Handle, e: React.PointerEvent<HTMLDivElement>) => void }): React.JSX.Element {
  const corners = shapeCorners(shape)
  const a = shape.angle * Math.PI / 180
  const top = { x: shape.center.x + Math.sin(a) * (shape.height / 2 + 3), y: shape.center.y - Math.cos(a) * (shape.height / 2 + 3) }
  const place = (p: { x: number; y: number }): React.CSSProperties => ({ left: (p.x + 0.5) * zoom - 6, top: (p.y + 0.5) * zoom - 6 })
  return (
    <>
      {corners.map((c, i) => (
        <div key={i} className="bk-handle" style={place(c)} aria-hidden="true"
          onPointerDown={(e) => { e.stopPropagation(); onDown({ kind: 'corner', index: i }, e) }} />
      ))}
      {shape.kind !== 'circle' ? (
        <div className="bk-handle bk-handle-rotate" style={place(top)} aria-hidden="true"
          onPointerDown={(e) => { e.stopPropagation(); onDown({ kind: 'rotate' }, e) }} />
      ) : null}
    </>
  )
}
