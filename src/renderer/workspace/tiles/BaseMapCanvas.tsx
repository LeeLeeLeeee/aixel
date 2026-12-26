import { useEffect, useLayoutEffect, useRef } from 'react'
import { baseVariant, type BaseMapState } from '../../../shared/tileBaseMap'
import { lineCells } from './TestMapCanvas'

/** 찍기 (바탕: 고른 무늬로 고정 · 장식: 고른 장식), 고정 칸 (지금 무늬를 고정/풀기), 지우개 (고른 층만), 여러 칸 복사, 손. */
export type BaseMapTool = 'stamp' | 'pin' | 'erase' | 'copy' | 'hand'
export type BaseLayer = 'base' | 'deco'

/** Decorations copied with 여러 칸 복사, by offset from the top-left cell of the box. */
export interface DecoClip { width: number; height: number; cells: { dx: number; dy: number; id: string }[] }

/** One drag: the cells it changed, as the screen should save them. */
export interface BaseStroke { pins: Record<string, number | null>; deco: Record<string, string | null> }

type Props = {
  map: BaseMapState
  tileSize: number
  variants: HTMLImageElement[]
  decoPictures: ReadonlyMap<string, HTMLImageElement>
  scale: number
  tool: BaseMapTool
  layer: BaseLayer
  /** 찍을 무늬 (바탕) and 찍을 장식. */
  variant: number
  deco: string | null
  clip: DecoClip | null
  /** 다른 층 흐리게. */
  dim: boolean
  showDeco: boolean
  showPins: boolean
  grid: boolean
  editable: boolean
  /** Decorations that block passage: their cells get a red box on the 장식 layer. */
  blockedIds: string[]
  onStroke(stroke: BaseStroke): void
  onCopy(clip: DecoClip | null): void
  /** Things drawn over the map, in screen px from its corner. */
  over?: React.ReactNode
  onArea(width: number, height: number): void
}

const BLUE = '#60a5fa'
const RED = '#f87171'

export function BaseMapCanvas(p: Props): React.JSX.Element {
  const area = useRef<HTMLDivElement>(null)
  const picture = useRef<HTMLCanvasElement>(null)
  const overlay = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ stroke: BaseStroke; last: { x: number; y: number } | null; start: { x: number; y: number }; pan?: { x: number; y: number; left: number; top: number } } | null>(null)
  const box = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const T = p.tileSize
  const W = p.map.cols * T, H = p.map.rows * T

  // The map as it is shown during a drag: the saved map with the stroke so far on top.
  const shown = (stroke: BaseStroke | null): BaseMapState => {
    if (!stroke) return p.map
    const pins = { ...p.map.pins }, deco = { ...p.map.deco }
    for (const [k, v] of Object.entries(stroke.pins)) if (v === null) delete pins[k]; else pins[k] = v
    for (const [k, v] of Object.entries(stroke.deco)) if (v === null) delete deco[k]; else deco[k] = v
    return { ...p.map, pins, deco }
  }
  const drawCells = (map: BaseMapState, cells: number[] | null): void => {
    const ctx = picture.current?.getContext('2d')
    if (!ctx) return
    ctx.imageSmoothingEnabled = false
    const all = cells ?? Array.from({ length: map.cols * map.rows }, (_, i) => i)
    for (const i of all) {
      const x = i % map.cols, y = Math.floor(i / map.cols)
      ctx.globalAlpha = p.dim && p.layer === 'deco' ? 0.45 : 1
      ctx.clearRect(x * T, y * T, T, T)
      const image = p.variants[baseVariant(map, x, y)] ?? p.variants[0]
      if (image) ctx.drawImage(image, x * T, y * T, T, T)
      ctx.globalAlpha = p.dim && p.layer === 'base' ? 0.45 : 1
      const id = map.deco[String(i)]
      const deco = id && p.showDeco ? p.decoPictures.get(id) : undefined
      if (deco) ctx.drawImage(deco, x * T + (T - Math.min(T, deco.width)) / 2, y * T + (T - Math.min(T, deco.height)) / 2, Math.min(T, deco.width), Math.min(T, deco.height))
    }
    ctx.globalAlpha = 1
  }
  const drawOverlay = (map: BaseMapState): void => {
    const canvas = overlay.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const s = p.scale
    canvas.width = Math.round(W * s)
    canvas.height = Math.round(H * s)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    if (p.grid) {
      ctx.strokeStyle = 'rgba(255,255,255,.22)'
      ctx.lineWidth = 1
      ctx.beginPath()
      for (let x = 0; x <= map.cols; x++) { ctx.moveTo(Math.round(x * T * s) + 0.5, 0); ctx.lineTo(Math.round(x * T * s) + 0.5, canvas.height) }
      for (let y = 0; y <= map.rows; y++) { ctx.moveTo(0, Math.round(y * T * s) + 0.5); ctx.lineTo(canvas.width, Math.round(y * T * s) + 0.5) }
      ctx.stroke()
    }
    const cellBox = (i: number, color: string, width: number) => {
      const x = i % map.cols, y = Math.floor(i / map.cols)
      ctx.strokeStyle = color
      ctx.lineWidth = width
      ctx.strokeRect(x * T * s + width / 2 + 1, y * T * s + width / 2 + 1, T * s - width - 2, T * s - width - 2)
    }
    if (p.showPins && p.layer === 'base') for (const [key, v] of Object.entries(map.pins)) {
      if (v >= map.weights.length) continue
      const i = Number(key)
      cellBox(i, BLUE, 2)
      ctx.fillStyle = BLUE
      ctx.fillRect((i % map.cols) * T * s + 3, Math.floor(i / map.cols) * T * s + 3, Math.max(5, T * s / 6), Math.max(5, T * s / 6))
    }
    if (p.showDeco && p.layer === 'deco') {
      const blocked = new Set(p.blockedIds)
      for (const [key, id] of Object.entries(map.deco)) if (blocked.has(id)) cellBox(Number(key), RED, 2)
    }
    const b = box.current
    if (b) {
      ctx.strokeStyle = '#ff8a3d'
      ctx.lineWidth = 2
      ctx.setLineDash([6, 4])
      const x = Math.min(b.x0, b.x1), y = Math.min(b.y0, b.y1)
      ctx.strokeRect(x * T * s + 1, y * T * s + 1, (Math.abs(b.x1 - b.x0) + 1) * T * s - 2, (Math.abs(b.y1 - b.y0) + 1) * T * s - 2)
      ctx.setLineDash([])
    }
  }

  useLayoutEffect(() => {
    const canvas = picture.current
    if (!canvas) return
    canvas.width = W
    canvas.height = H
    const started = performance.now()
    drawCells(p.map, null)
    canvas.setAttribute('data-draw-ms', (performance.now() - started).toFixed(2))
  }, [p.map, p.variants, p.decoPictures, p.dim, p.layer, p.showDeco, W, H])
  useLayoutEffect(() => drawOverlay(p.map), [p.map, p.scale, p.grid, p.showPins, p.showDeco, p.layer, p.blockedIds.join()])
  useEffect(() => {
    const node = area.current
    if (!node) return
    const watch = new ResizeObserver(() => p.onArea(node.clientWidth, node.clientHeight))
    watch.observe(node)
    return () => watch.disconnect()
  }, [])

  const cellAt = (event: React.PointerEvent): { x: number; y: number } => {
    const rect = picture.current!.getBoundingClientRect()
    return { x: Math.floor((event.clientX - rect.left) / rect.width * p.map.cols), y: Math.floor((event.clientY - rect.top) / rect.height * p.map.rows) }
  }
  const inside = ({ x, y }: { x: number; y: number }) => x >= 0 && y >= 0 && x < p.map.cols && y < p.map.rows
  // The cells the tool changes at one place (a clip covers several), written into the stroke.
  const apply = (stroke: BaseStroke, at: { x: number; y: number }): number[] => {
    const map = shown(stroke)
    const changed: number[] = []
    const set = (x: number, y: number, kind: 'pins' | 'deco', value: number | string | null) => {
      if (!inside({ x, y })) return
      const key = String(y * map.cols + x)
      const now = kind === 'pins' ? map.pins[key] : map.deco[key]
      if ((now ?? null) === value) return
      if (kind === 'pins') stroke.pins[key] = value as number | null
      else stroke.deco[key] = value as string | null
      changed.push(Number(key))
    }
    if (p.tool === 'stamp' && p.layer === 'base') set(at.x, at.y, 'pins', p.variant)
    else if (p.tool === 'stamp' && p.clip) for (const { dx, dy, id } of p.clip.cells) set(at.x + dx, at.y + dy, 'deco', id)
    else if (p.tool === 'stamp' && p.deco) set(at.x, at.y, 'deco', p.deco)
    else if (p.tool === 'erase' && p.layer === 'base') set(at.x, at.y, 'pins', 0)
    else if (p.tool === 'erase') set(at.x, at.y, 'deco', null)
    else if (p.tool === 'pin' && p.layer === 'base') {
      const key = String(at.y * map.cols + at.x)
      set(at.x, at.y, 'pins', map.pins[key] === undefined ? baseVariant(map, at.x, at.y) : null)
    }
    return changed
  }

  const onDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    const node = area.current!
    const at = cellAt(event)
    event.currentTarget.setPointerCapture(event.pointerId)
    if (p.tool === 'hand') {
      drag.current = { stroke: { pins: {}, deco: {} }, last: null, start: at, pan: { x: event.clientX, y: event.clientY, left: node.scrollLeft, top: node.scrollTop } }
      return
    }
    if (!p.editable || !inside(at)) return
    if (p.tool === 'copy') {
      box.current = { x0: at.x, y0: at.y, x1: at.x, y1: at.y }
      drag.current = { stroke: { pins: {}, deco: {} }, last: at, start: at }
      drawOverlay(p.map)
      return
    }
    const started = performance.now()
    const stroke: BaseStroke = { pins: {}, deco: {} }
    drag.current = { stroke, last: at, start: at }
    const changed = apply(stroke, at)
    drawCells(shown(stroke), changed)
    picture.current?.setAttribute('data-paint-ms', (performance.now() - started).toFixed(2))
    // 고정 칸 is one cell a press: a drag would pin and unpin the same cells.
    if (p.tool === 'pin') drag.current.last = null
  }
  const onMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const now = drag.current
    if (!now) return
    if (now.pan) {
      const node = area.current!
      node.scrollLeft = now.pan.left - (event.clientX - now.pan.x)
      node.scrollTop = now.pan.top - (event.clientY - now.pan.y)
      return
    }
    const at = cellAt(event)
    if (p.tool === 'copy') {
      if (!box.current) return
      box.current = { ...box.current, x1: Math.max(0, Math.min(p.map.cols - 1, at.x)), y1: Math.max(0, Math.min(p.map.rows - 1, at.y)) }
      drawOverlay(p.map)
      return
    }
    if (!now.last || (now.last.x === at.x && now.last.y === at.y)) return
    const started = performance.now()
    const changed = lineCells(now.last.x, now.last.y, at.x, at.y).slice(1).flatMap((cell) => apply(now.stroke, cell))
    now.last = at
    if (changed.length) {
      drawCells(shown(now.stroke), changed)
      picture.current?.setAttribute('data-paint-ms', (performance.now() - started).toFixed(2))
    }
  }
  const onUp = (): void => {
    const now = drag.current
    drag.current = null
    if (!now || now.pan) return
    if (p.tool === 'copy' && box.current) {
      const b = box.current
      box.current = null
      const x0 = Math.min(b.x0, b.x1), y0 = Math.min(b.y0, b.y1), x1 = Math.max(b.x0, b.x1), y1 = Math.max(b.y0, b.y1)
      const cells: DecoClip['cells'] = []
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const id = p.map.deco[String(y * p.map.cols + x)]
        if (id) cells.push({ dx: x - x0, dy: y - y0, id })
      }
      drawOverlay(p.map)
      p.onCopy(cells.length ? { width: x1 - x0 + 1, height: y1 - y0 + 1, cells } : null)
      return
    }
    if (Object.keys(now.stroke.pins).length || Object.keys(now.stroke.deco).length) p.onStroke(now.stroke)
  }

  return <div ref={area} className={`tm-area tm-tool-${p.tool === "hand" ? "hand" : "brush"}`}>
    <div className="tm-surface">
      <div className="tm-drawing" data-picture="" style={{ width: Math.round(W * p.scale), height: Math.round(H * p.scale) }}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <canvas ref={picture} className="tm-picture" role="img" aria-label="바탕 시험 맵" style={{ width: Math.round(W * p.scale), height: Math.round(H * p.scale) }} />
        <canvas ref={overlay} className="tm-overlay" aria-hidden="true" />
        {p.over}
      </div>
    </div>
  </div>
}
