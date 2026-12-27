import { DesignReferenceWindow, type ReferenceControl } from '../common/DesignReference'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { gridColors, useCanvasBackground } from '../editor/canvasDisplay'
import { beginPixelDraw, drawPixelGrid, drawPixelImage, pixelCanvasProps, pixelCell, usePixelViewport } from '../editor/pixelCanvas'
import type { CellPoint, StageCheck } from '../../shared/stages'
import type { BoxWallGuides } from '../../shared/tileKinds'
import type { TileInk, TileWorkspaceCrop, TileWorkspaceCut, TileWorkspacePlacement } from '../../shared/tileWorkspace'

type BlockedCell = 'mortar' | 'edge' | 'other'
export type TileCanvasMode = 'paint' | 'protected-repair' | 'arrange' | 'region' | 'crop' | 'horizontal' | 'vertical' | 'view'
export interface TileCanvasPart extends TileWorkspacePlacement {
  picture: TileWorkspaceCut
  roomIndex?: number
}

export function TileCanvas(p: {
  label: string
  reference?: ReferenceControl
  referenceRepeat?: number
  referenceFraming?: NonNullable<ReferenceControl['picture']>['fit'] | null
  width: number
  height: number
  scale: number
  grid?: boolean
  background?: string | null
  parts: TileCanvasPart[]
  mode: TileCanvasMode
  selected: string | null
  editable: boolean
  color: string | null
  crop?: TileWorkspaceCrop | null
  focus?: { x: number; y: number; serial: number } | null
  check?: StageCheck | null
  corrections?: number[]
  region: CellPoint[]
  /** W95: a box wall's 손질 guide lines, [x1, y1, x2, y2] between cell corners: rim ends (light), foot begins (dark). */
  guides?: BoxWallGuides
  /** W82 Tkind: every part of this cut outlined (where a picked tileset piece is used in the room). */
  marked?: string | null
  roomDots?: React.ReactNode
  /** W82 Tkind: one part of the picture outlined (a wall piece on the sheet). */
  outline?: { x: number; y: number; width: number; height: number } | null
  scroll?: { left: number; top: number }
  onScroll?: (left: number, top: number) => void
  onSelect(cut: string): void
  onArrange?(index: number, cut: string): void
  onPaint(cut: string, cells: TileInk[], seam?: 'horizontal' | 'vertical'): void
  onRegion(cut: string, cells: CellPoint[]): void
  onCrop(x: number, y: number): void
  onProtected(blocked: BlockedCell): void
}) {
  const host = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const logical = useRef<HTMLCanvasElement>(null)
  const gridCanvas = useRef<HTMLCanvasElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const width = p.width * p.scale
  const height = p.height * p.scale
  const repeat = p.grid !== undefined
  const viewport = useRef<HTMLDivElement>(null)
  const area = usePixelViewport(surface, viewport, width, height, repeat)
  const bitmap = area && pixelCanvasProps(area)
  const showGrid = p.grid && p.scale >= 4
  const canvasBackground = useCanvasBackground()
  const pictures = useRef(new Map<string, HTMLImageElement>())
  const [revision, refresh] = useState(0)
  const [staged, setStaged] = useState<TileInk[]>([])
  const [moved, setMoved] = useState<CellPoint | null>(null)
  const stroke = useRef<{ cut: string; cells: Map<number, TileInk>; last: CellPoint | null; part: number; blocked?: BlockedCell } | null>(null)
  const cropDown = useRef<CellPoint | null>(null)
  const sources = [...new Set([p.background, ...p.parts.map(({ picture }) => picture.preview)].filter((src): src is string => !!src))]
  const sourceKey = sources.join('\n')
  useEffect(() => {
    const active = new Set(sourceKey ? sourceKey.split('\n') : [])
    for (const key of pictures.current.keys()) if (!active.has(key)) pictures.current.delete(key)
    const pending: HTMLImageElement[] = []
    for (const src of active) {
      if (pictures.current.has(src)) continue
      const image = new Image()
      image.onload = () => {
        pictures.current.set(src, image)
        refresh((n) => n + 1)
      }
      image.src = src
      pending.push(image)
    }
    return () => { for (const image of pending) image.onload = null }
  }, [sourceKey])

  useLayoutEffect(() => {
    if (p.scroll) viewport.current?.scrollTo(p.scroll.left, p.scroll.top)
  }, [])
  useLayoutEffect(() => {
    const pane = viewport.current
    const drawing = surface.current
    if (!pane || !drawing || !p.focus) return
    const a = pane.getBoundingClientRect()
    const b = drawing.getBoundingClientRect()
    pane.scrollTo(pane.scrollLeft + b.left - a.left + p.focus.x * p.scale - a.width / 2,
      pane.scrollTop + b.top - a.top + p.focus.y * p.scale - a.height / 2)
  }, [p.focus, p.scale])

  useLayoutEffect(() => {
    const raster = repeat ? (logical.current ??= document.createElement('canvas')) : canvas.current
    if (!raster) return
    if (raster.width !== p.width) raster.width = p.width
    if (raster.height !== p.height) raster.height = p.height
    const ctx = raster.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, p.width, p.height)
    ctx.imageSmoothingEnabled = false
    const bg = p.background ? pictures.current.get(p.background) : undefined
    if (bg) ctx.drawImage(bg, 0, 0, p.width, p.height)
    for (const part of p.parts) {
      const image = pictures.current.get(part.picture.preview)
      if (image && !p.crop) ctx.drawImage(image, part.x, part.y)
      const repair = p.mode === 'protected-repair' && part.picture.protectedRepair ? atob(part.picture.protectedRepair) : ''
      ctx.fillStyle = '#fd4baf9c'
      for (let i = 0; i < repair.length; i++) {
        if (repair.charCodeAt(i)) ctx.fillRect(part.x + i % part.picture.width, part.y + Math.floor(i / part.picture.width), 1, 1)
      }
      if (stroke.current?.cut === part.cut) for (const cell of staged) {
        if (repair.charCodeAt(cell.y * part.picture.width + cell.x) === 2) {
          ctx.clearRect(part.x + cell.x, part.y + cell.y, 1, 1)
          continue
        }
        ctx.fillStyle = p.mode === 'region' ? '#ffb64bb8' : cell.color
        ctx.fillRect(part.x + cell.x, part.y + cell.y, 1, 1)
      }
      ctx.fillStyle = '#ffb64bb8'
      if (part.cut === p.selected) for (const cell of p.region) ctx.fillRect(part.x + cell.x, part.y + cell.y, 1, 1)
      if (part.cut === p.selected && p.mode === 'arrange') {
        ctx.strokeStyle = '#ffc575'
        ctx.lineWidth = 0.45
        ctx.strokeRect(part.x + 0.25, part.y + 0.25, part.picture.width - 0.5, part.picture.height - 0.5)
      }
    }
    ctx.strokeStyle = '#ff7a3d'
    ctx.lineWidth = 1
    for (const part of p.marked ? p.parts : []) {
      if (part.cut === p.marked) ctx.strokeRect(part.x + 0.5, part.y + 0.5, part.picture.width - 1, part.picture.height - 1)
    }
    if (p.outline) ctx.strokeRect(p.outline.x + 0.5, p.outline.y + 0.5, p.outline.width - 1, p.outline.height - 1)
    if (p.crop) {
      const { x, y } = moved ?? p.crop
      ctx.strokeStyle = '#ffae55'
      ctx.lineWidth = 0.65
      ctx.strokeRect(x + 0.25, y + 0.25, p.parts[0].picture.width - 0.5, p.parts[0].picture.height - 0.5)
    }
    ctx.fillStyle = '#fd4baf9c'
    if (p.check?.areas?.length) {
      for (const area of p.check.areas) ctx.fillRect(area.x, area.y, area.width, area.height)
    } else for (const { x, y } of p.check?.cells ?? []) ctx.fillRect(x, y, 1, 1)
    ctx.fillStyle = '#ffa43ac7'
    for (const i of p.corrections ?? []) ctx.fillRect(i % p.width, Math.floor(i / p.width), 1, 1)
  }, [p, staged, moved, revision, repeat])

  useLayoutEffect(() => {
    if (!area || !logical.current) return
    const draw = beginPixelDraw(canvas.current, area)
    if (draw) drawPixelImage(draw.ctx, logical.current, area.width, area.height, draw.clip)
  }, [area, p, staged, moved, revision])

  useLayoutEffect(() => {
    if (!area || !showGrid) return
    const draw = beginPixelDraw(gridCanvas.current, area)
    if (draw) drawPixelGrid(draw.ctx, area, draw.clip, p.width, p.height, gridColors(canvasBackground))
  }, [area, showGrid, p.width, p.height, canvasBackground])

  const point = (e: React.PointerEvent<HTMLDivElement>): CellPoint => {
    const rect = e.currentTarget.getBoundingClientRect()
    if (repeat) return pixelCell(e, rect, p.width, p.height, window.devicePixelRatio)
    return {
      x: Math.floor((e.clientX - rect.left) * p.width / rect.width),
      y: Math.floor((e.clientY - rect.top) * p.height / rect.height)
    }
  }
  const contains = (part: TileCanvasPart, { x, y }: CellPoint) => x >= part.x && y >= part.y
    && x < part.x + part.picture.width && y < part.y + part.picture.height
  const hit = (at: CellPoint) => p.parts.findLastIndex((part) => contains(part, at)
    && (p.parts.length === 1 || !part.picture.preview || solidAt(part.picture.preview, at.x - part.x, at.y - part.y)))
  const alpha = useRef(new Map<string, Uint8ClampedArray>())
  const solidAt = (src: string, x: number, y: number) => {
    const img = pictures.current.get(src)
    if (!img) return false
    let data = alpha.current.get(src)
    if (!data) {
      const bitmap = document.createElement('canvas')
      bitmap.width = img.naturalWidth
      bitmap.height = img.naturalHeight
      const ctx = bitmap.getContext('2d')
      if (!ctx) return false
      ctx.drawImage(img, 0, 0)
      data = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data
      if (alpha.current.size >= 80) alpha.current.clear()
      alpha.current.set(src, data)
    }
    return data[(y * img.naturalWidth + x) * 4 + 3] > 0
  }
  const paint = (at: CellPoint) => {
    const current = stroke.current
    const index = hit(at)
    const part = p.parts[index]
    if (!part || !current || part.cut !== current.cut) {
      if (current) current.last = null
      return
    }
    const local = { x: at.x - part.x, y: at.y - part.y }
    const flags = atob(p.mode === 'protected-repair' ? part.picture.protectedRepair ?? '' : part.picture.editable)
    const { width, height } = part.picture
    const color = p.color ?? '#ffae55'
    const start = (current.part === index ? current.last : null) ?? local
    const length = Math.max(1, Math.abs(local.x - start.x), Math.abs(local.y - start.y))
    for (let t = 0; t <= length; t++) {
      const x = Math.round(start.x + (local.x - start.x) * t / length)
      const y = Math.round(start.y + (local.y - start.y) * t / length)
      const i = y * width + x
      if (p.mode === 'horizontal' && y > 0 && y < height - 1 && (x === 0 || x === width - 1)) {
        current.cells.set(i, { x, y, color })
        current.cells.set(y * width + width - 1 - x, { x: width - 1 - x, y, color })
      } else if (p.mode === 'vertical' && x > 0 && x < width - 1 && (y === 0 || y === height - 1)) {
        current.cells.set(i, { x, y, color })
        current.cells.set((height - 1 - y) * width + x, { x, y: height - 1 - y, color })
      } else if ((p.mode === 'paint' || p.mode === 'region' || p.mode === 'protected-repair') && flags.charCodeAt(i) > 0) {
        current.cells.set(i, { x, y, color })
      } else {
        current.blocked = (x === 0 || x === width - 1 || y === 0 || y === height - 1) ? 'edge'
          : part.picture.protectedRepair && atob(part.picture.protectedRepair).charCodeAt(i) ? 'mortar' : 'other'
      }
    }
    current.last = local
    current.part = index
    setStaged([...current.cells.values()])
  }
  const moveCrop = ({ x, y }: CellPoint) => {
    if (!p.crop || !cropDown.current) return null
    const tile = p.parts[0].picture
    const next = {
      x: Math.max(0, Math.min(p.width - tile.width, x - cropDown.current.x)),
      y: Math.max(0, Math.min(p.height - tile.height, y - cropDown.current.y))
    }
    setMoved(next)
    return next
  }
  return <div className="tw-canvas-frame" ref={host}><div className="tw-scroll" ref={viewport} onScroll={(e) => p.onScroll?.(e.currentTarget.scrollLeft, e.currentTarget.scrollTop)}>
    <div className="tw-surface">
      <div className={`tw-drawing tw-mode-${p.mode}`} ref={surface} style={{ width, height }}
        onPointerDown={(e) => {
          if (e.button !== 0 || p.mode === 'view') return
          const at = point(e)
          if (p.mode === 'crop' && p.crop && p.editable) {
            const tile = p.parts[0].picture
            const x = at.x - p.crop.x
            const y = at.y - p.crop.y
            cropDown.current = x >= 0 && x < tile.width && y >= 0 && y < tile.height
              ? { x, y } : { x: Math.floor(tile.width / 2), y: Math.floor(tile.height / 2) }
            moveCrop(at)
            e.currentTarget.setPointerCapture(e.pointerId)
            return
          }
          const index = hit(at)
          if (p.mode === 'arrange') {
            // Prefer the visible tile where parts overlap. A transparent tile still occupies a room cell.
            const part = p.parts[index] ?? p.parts.findLast((part) => part.roomIndex !== undefined && contains(part, at))
            if (part?.roomIndex !== undefined) p.onArrange?.(part.roomIndex, part.cut)
            return
          }
          const part = p.parts[index]
          if (!part) return
          if (!p.editable || (!p.color && p.mode !== 'region')) return
          p.onSelect(part.cut)
          stroke.current = { cut: part.cut, cells: new Map(), last: null, part: index }
          paint(at)
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (cropDown.current) moveCrop(point(e))
          if (stroke.current) paint(point(e))
        }}
        onPointerUp={(e) => {
          if (cropDown.current) {
            const next = moveCrop(point(e))
            cropDown.current = null
            setMoved(null)
            if (next) p.onCrop(next.x, next.y)
          }
          const current = stroke.current
          if (!current) return
          paint(point(e))
          stroke.current = null
          const cells = [...current.cells.values()]
          if (cells.length) {
            if (p.mode === 'region') p.onRegion(current.cut, cells.map(({ x, y }) => ({ x, y })))
            else p.onPaint(current.cut, cells, p.mode === 'horizontal' || p.mode === 'vertical' ? p.mode : undefined)
          }
          if (current.blocked) p.onProtected(current.blocked)
          setStaged([])
        }}
        onLostPointerCapture={() => {
          stroke.current = null
          cropDown.current = null
          setMoved(null)
          setStaged([])
        }}>
        {repeat ? bitmap && <>
          <canvas ref={canvas} aria-label={p.label} data-mode={p.mode} className="tw-raster" {...bitmap} />
          {showGrid && <canvas ref={gridCanvas} aria-hidden="true" className="tw-raster tw-grid" {...bitmap} />}
        </> : <canvas ref={canvas} aria-label={p.label} data-mode={p.mode} width={p.width} height={p.height} style={{ width, height }} />}
        {p.roomDots}
        {p.guides && !repeat ? <svg className="tw-guides" aria-hidden="true" viewBox={`0 0 ${p.width} ${p.height}`} style={{ width, height }}>
          {(['rim', 'foot', 'pieces'] as const).map((band) => <path key={band} className={`tw-guide-${band}`}
            d={p.guides![band]?.map(([x1, y1, x2, y2]) => `M${x1} ${y1}L${x2} ${y2}`).join('')} />)}
        </svg> : null}
      </div>
    </div>
  </div>
    <DesignReferenceWindow control={p.reference} host={host} viewport={viewport} art={surface}
      repeat={p.referenceRepeat} framing={p.referenceFraming} />
  </div>
}
