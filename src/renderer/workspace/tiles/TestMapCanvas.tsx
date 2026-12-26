import { AIR_EDGE_PAINT, edgePiecePixels, edgeShape, edgeSidePixels } from '../../../shared/tileEdgeShape'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { QuarterSides } from '../../../shared/quarterSides'
import {
  quarterMapCell, quarterMapPoint, testMapBrush, testMapFill, testMapPiece, testMapPixels, testMapShape, testMapWith, type TestMapCells, type TestMapEdge, type TestMapRect
} from '../../../shared/tileTestMap'
import { clipQuarterMapTop, quarterMapPainter, quarterMapWithSides, underDiamond } from './quarterTestMap'
import { areaCorners } from './savedAreaPictures'
import type { Underlay } from './underlay'

export type TestMapTool = 'brush' | 'fill' | 'erase' | 'hand' | 'zoom' | 'pick' | 'collect'

/** A rectangle of map pixels (unscaled) for 「고른 영역 맞춰 보기」. */
export interface TestMapArea { x: number; y: number; width: number; height: number }

type Props = {
  map: TestMapCells
  tileSize: number
  upperColor: string
  lowerColor: string
  lowerEmpty?: boolean
  /** W84: what the 빈 곳 shows when `lowerEmpty` (보기 설정); none = the 빈 곳 colour (`lowerColor`). */
  underlay?: Underlay
  /** W83 qmap: diamond cells (쿼터뷰); pieces are tileSize × ceil(tileSize / 2). */
  quarter?: boolean
  /** Quarter view: the floor's sides below the map (게임 두께), drawn by the shared `paintQuarterSides`. */
  sides?: { thickness: number; style: QuarterSides } | null
  /** W83 E1fix: the saved 경계 모양 the two colours follow (none = the straight shape). */
  edge?: TestMapEdge | null
  /** The 16 pieces by number, drawn instead of the two colours when `pictures` is on. */
  pieces: CanvasImageSource[] | null
  pictures: boolean
  /** 경계 층: off draws the cells themselves as colour blocks. */
  border: boolean
  /** 게임 칸 선 and the half-cell 조각 격자. */
  grid: boolean
  half: boolean
  scale: number
  tool: TestMapTool
  brush: number
  /** 칠할 재질: 1 위, 0 아래. The eraser always paints 0. */
  ink: 0 | 1
  editable: boolean
  /** Pieces to outline (shifted-layer corners), e.g. the places of a picked piece; `blue`: changed places. */
  marks?: { x: number; y: number }[]
  blue?: { x: number; y: number }[]
  /** The one place outlined in white (the place that was pressed). */
  pressed?: { x: number; y: number } | null
  /** W83 E1 고정점 보기: white dots at map pixels (unscaled). */
  dots?: { x: number; y: number }[]
  /** 시험 전용 swaps: piece number shown at a place instead of its own ("x,y" → number). */
  swaps?: ReadonlyMap<string, number>
  /** 밀어 보기: the same map with other pieces, left of the line. */
  compare?: { pieces: CanvasImageSource[]; before: string; after: string } | null
  /** Things drawn over the map in its own pixels × scale (a small window by a place). */
  over?: React.ReactNode
  savedMarks?: { rect: TestMapRect; id: string; number: number }[]
  collection?: { rect: TestMapRect | null; unavailable: boolean; busy: boolean; onSelect(rect: TestMapRect | null): void; onKeep(): void }
  onPickPlace?(place: { x: number; y: number }): void
  /** Kept scroll of the area, restored when the screen opens again. */
  scroll: { left: number; top: number }
  onScroll(left: number, top: number): void
  /** One drag or one fill: the map after it. */
  onStroke(next: TestMapCells, changed: number): void
  onZoomArea(area: TestMapArea | null, at: { x: number; y: number }): void
  /** Size of the area the map is shown in, for 맞춰 보기. */
  onArea(width: number, height: number): void
}

function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [n >> 16, (n >> 8) & 255, n & 255]
}

/** The 16 pieces drawn in two colours from their shape (python `tile_shape`), one small canvas each. */
function colourPieces(size: number, upper: string, lower: string, edge: TestMapEdge | null | undefined, quarter: boolean, lowerEmpty: boolean): HTMLCanvasElement[] {
  const up = hexRgb(upper), low = hexRgb(lower)
  return Array.from({ length: 16 }, (_, mask) => {
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = quarter ? Math.ceil(size / 2) : size
    const ctx = canvas.getContext('2d')!
    const image = ctx.createImageData(canvas.width, canvas.height)
    if (quarter) {
      // Diamond pieces: off the face transparent, an empty lower side transparent (the sky shows behind).
      const grid = { width: size, height: canvas.height, quarter: true }
      const shape = edgeShape(mask, grid, edge?.values ?? null, edge?.brush[String(mask)])
      image.data.set(edgePiecePixels(shape, grid, { color: up }, lowerEmpty ? AIR_EDGE_PAINT : { color: low }, 0, 0))
      ctx.putImageData(image, 0, 0)
      return canvas
    }
    const shape = testMapShape(mask, size, edge)
    if (edge?.values.side) {
      const grid = { width: size, height: size, quarter: false }
      const base = edgePiecePixels(shape, grid, { color: up }, AIR_EDGE_PAINT, 0, 0)
      image.data.set(edgeSidePixels(base, shape, grid, edge.values.side))
    } else {
      // An empty lower side stays see-through: the 빈 곳 바탕 shows there.
      for (let i = 0; i < shape.length; i++) if (shape[i] || !lowerEmpty) image.data.set([...(shape[i] ? up : low), 255], i * 4)
    }
    ctx.putImageData(image, 0, 0)
    return canvas
  })
}

/** The cells on the straight line from one cell to another, both ends included (Bresenham). */
export function lineCells(x0: number, y0: number, x1: number, y1: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = []
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1
  let err = dx + dy, x = x0, y = y0
  for (;;) {
    out.push({ x, y })
    if (x === x1 && y === y1) return out
    const e2 = 2 * err
    if (e2 >= dy) { err += dy; x += sx }
    if (e2 <= dx) { err += dx; y += sy }
  }
}

export function TestMapCanvas(p: Props): React.JSX.Element {
  const area = useRef<HTMLDivElement | null>(null)
  const picture = useRef<HTMLCanvasElement | null>(null)
  const overlay = useRef<HTMLCanvasElement | null>(null)
  const working = useRef<TestMapCells>(p.map)
  const stroke = useRef<{ changed: Set<number>; last: { x: number; y: number } | null } | null>(null)
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const collectStart = useRef<{ x: number; y: number } | null>(null)
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [lastMs, setLastMs] = useState<number | null>(null)
  const T = p.tileSize
  const quarter = !!p.quarter
  const thickness = quarter ? p.sides?.thickness ?? 0 : 0
  const { width: W, height: H } = testMapPixels(p.map, T, quarter, thickness)
  const sources = useRef<CanvasImageSource[]>([])
  const paintQuarter = useRef<ReturnType<typeof quarterMapPainter> | null>(null)
  const paintFrame = useRef<number | null>(null)
  const before = useRef<HTMLCanvasElement | null>(null)
  const [wipe, setWipe] = useState(50)
  const wiping = useRef(false)

  if (!stroke.current) working.current = p.map
  const under: Underlay = p.underlay ?? { kind: 'color' }
  const underTile = p.lowerEmpty && under.kind === 'material' ? under : null
  /** Quarter view: the material spread over every diamond piece, as its pure piece would be (마름모 투영). */
  const underPainter = useRef<ReturnType<typeof quarterMapPainter> | null>(null)
  /** Quarter view: the whole map at once (diamonds overlap, and an empty lower side leaves see-through pixels). */
  const drawQuarter = (ctx: CanvasRenderingContext2D, map: TestMapCells, paint: ReturnType<typeof quarterMapPainter>, withSides: boolean, swaps?: ReadonlyMap<string, number>, blocks = false): void => {
    const { width, height } = testMapPixels(map, T, true)
    const top = document.createElement('canvas')
    top.width = width
    top.height = height
    const tctx = top.getContext('2d')!
    let rgba: ImageData
    // W84: a material laid under the 빈 곳 is drawn first, so the pieces' see-through pixels show it.
    if (underTile && underPainter.current) underPainter.current(tctx, map)
    if (!blocks) {
      paint(tctx, map, swaps)
      rgba = tctx.getImageData(0, 0, width, height)
      clipQuarterMapTop(rgba, map, T)
    } else {
      // 경계 층 off: the cells themselves as colour diamonds, by pixel centre; an empty lower cell shows what is under it.
      rgba = underTile ? tctx.getImageData(0, 0, width, height) : tctx.createImageData(width, height)
      const up = hexRgb(p.upperColor), low = hexRgb(p.lowerColor)
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const { u, v } = quarterMapCell(x + 0.5, y + 0.5, map.rows, T)
        const cx = Math.floor(u), cy = Math.floor(v)
        if (cx < 0 || cy < 0 || cx >= map.cols || cy >= map.rows) continue
        const upper = map.cells[cy * map.cols + cx] === '1'
        if (upper || !p.lowerEmpty) rgba.data.set([...(upper ? up : low), 255], (y * width + x) * 4)
      }
      if (underTile) clipQuarterMapTop(rgba, map, T)
    }
    // A material under the 빈 곳 is ground: its cells get sides too, in the colour of the pixels above them.
    const shown = withSides && p.sides ? quarterMapWithSides(rgba, map, T, p.sides.thickness, !!p.lowerEmpty && !underTile, p.sides.style) : rgba
    const image = ctx.createImageData(shown.width, shown.height)
    image.data.set(shown.data)
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
    ctx.putImageData(image, 0, 0)
  }
  /**
   * Top-down 빈 곳 under one piece (or cell): cleared, then the material's first tile repeated from the pieces' corner
   * (half a cell up and left of the map), as the game lays a pure piece there. The checker and the colour are the
   * drawing's background (see-through here).
   */
  const underAt = (ctx: CanvasRenderingContext2D, px: number, py: number): void => {
    ctx.clearRect(px, py, T, T)
    if (!underTile) return
    const pattern = ctx.createPattern(underTile.tile, 'repeat')!
    pattern.setTransform(new DOMMatrix([1, 0, 0, 1, -T / 2, -T / 2]))
    ctx.fillStyle = pattern
    ctx.fillRect(px, py, T, T)
  }
  const drawPieces = (ctx: CanvasRenderingContext2D, map: TestMapCells, xs: [number, number], ys: [number, number]): void => {
    for (let y = ys[0]; y <= ys[1]; y++) for (let x = xs[0]; x <= xs[1]; x++) {
      if (x < 0 || y < 0 || x > map.cols || y > map.rows) continue
      if (!p.border) continue
      const px = (x - 0.5) * T, py = (y - 0.5) * T
      if (p.lowerEmpty) underAt(ctx, px, py)
      ctx.drawImage(sources.current[p.swaps?.get(`${x},${y}`) ?? testMapPiece(map, x, y)], px, py, T, T)
    }
    if (!p.border) {
      for (let y = Math.max(0, ys[0] - 1); y <= Math.min(map.rows - 1, ys[1]); y++) for (let x = Math.max(0, xs[0] - 1); x <= Math.min(map.cols - 1, xs[1]); x++) {
        const upper = map.cells[y * map.cols + x] === '1'
        if (!upper && p.lowerEmpty) {
          underAt(ctx, x * T, y * T)
          continue
        }
        ctx.fillStyle = upper ? p.upperColor : p.lowerColor
        ctx.fillRect(x * T, y * T, T, T)
      }
    }
  }
  const drawAll = (): void => {
    const canvas = picture.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    ctx.imageSmoothingEnabled = false
    const started = performance.now()
    const map = working.current
    if (paintQuarter.current) drawQuarter(ctx, map, paintQuarter.current, true, p.swaps, !p.border)
    else drawPieces(ctx, map, [0, map.cols], [0, map.rows])
    canvas.setAttribute('data-draw-ms', (performance.now() - started).toFixed(2))
  }

  useLayoutEffect(() => {
    sources.current = p.pictures && p.pieces ? p.pieces : colourPieces(T, p.upperColor, p.lowerColor, p.edge, quarter, !!p.lowerEmpty)
    paintQuarter.current = quarter ? quarterMapPainter(T, sources.current) : null
    underPainter.current = quarter && underTile ? quarterMapPainter(T, Array<CanvasImageSource>(16).fill(underDiamond(T, underTile.paint))) : null
    drawAll()
    const old = before.current
    if (old && p.compare && quarter) drawQuarter(old.getContext('2d')!, p.map, quarterMapPainter(T, p.compare.pieces), false)
    else if (old && p.compare) {
      const ctx = old.getContext('2d')!
      ctx.imageSmoothingEnabled = false
      for (let y = 0; y <= p.map.rows; y++) for (let x = 0; x <= p.map.cols; x++) {
        if (p.lowerEmpty) underAt(ctx, (x - 0.5) * T, (y - 0.5) * T)
        ctx.drawImage(p.compare.pieces[testMapPiece(p.map, x, y)], (x - 0.5) * T, (y - 0.5) * T, T, T)
      }
    }
    return () => {
      if (paintFrame.current === null) return
      cancelAnimationFrame(paintFrame.current)
      paintFrame.current = null
    }
  }, [p.map, T, W, H, p.upperColor, p.lowerColor, p.lowerEmpty, p.edge, p.pieces, p.pictures, p.border, p.swaps, p.compare, quarter, p.sides, underTile?.tile])

  // Lines and marks at screen resolution, so a line stays one pixel at any scale.
  const shownW = Math.round(W * p.scale), shownH = Math.round(H * p.scale)
  const cellPx = T * p.scale
  useLayoutEffect(() => {
    const canvas = overlay.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    const line = (x0: number, y0: number, x1: number, y1: number) => { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke() }
    if (quarter) {
      // Diamond lines between cells (u or v whole) and between pieces (half), in map pixels × scale.
      const at = (u: number, v: number) => { const pt = quarterMapPoint(u, v, p.map.rows, T); return [pt.x * p.scale, pt.y * p.scale] as const }
      const cellLines = (offset: number) => {
        for (let k = 0; k < p.map.cols; k++) { const u = k + offset; if (u > 0 && u < p.map.cols) line(...at(u, 0), ...at(u, p.map.rows)) }
        for (let k = 0; k < p.map.rows; k++) { const v = k + offset; if (v > 0 && v < p.map.rows) line(...at(0, v), ...at(p.map.cols, v)) }
      }
      if (p.grid) {
        ctx.strokeStyle = 'rgba(255,255,255,.18)'
        ctx.lineWidth = 1
        cellLines(0)
      }
      if (p.half) {
        ctx.strokeStyle = 'rgba(0,0,0,.35)'
        ctx.setLineDash([4, 4])
        cellLines(0.5)
        ctx.setLineDash([])
      }
      const diamonds = (places: { x: number; y: number }[] | undefined, colour: string) => {
        if (!places?.length) return
        ctx.strokeStyle = colour
        ctx.lineWidth = 2
        for (const { x, y } of places) {
          ctx.beginPath()
          ctx.moveTo(...at(x - 0.5, y - 0.5))
          ctx.lineTo(...at(x + 0.5, y - 0.5))
          ctx.lineTo(...at(x + 0.5, y + 0.5))
          ctx.lineTo(...at(x - 0.5, y + 0.5))
          ctx.closePath()
          ctx.stroke()
        }
      }
      diamonds(p.marks, '#ff7a3d')
      diamonds(p.blue, '#60a5fa')
      diamonds(p.pressed ? [p.pressed] : undefined, '#ffffff')
      return
    }
    if (p.grid) {
      ctx.strokeStyle = 'rgba(255,255,255,.18)'
      ctx.lineWidth = 1
      for (let x = 1; x < p.map.cols; x++) line(Math.round(x * cellPx) + 0.5, 0, Math.round(x * cellPx) + 0.5, shownH)
      for (let y = 1; y < p.map.rows; y++) line(0, Math.round(y * cellPx) + 0.5, shownW, Math.round(y * cellPx) + 0.5)
    }
    if (p.half) {
      ctx.strokeStyle = 'rgba(0,0,0,.35)'
      ctx.setLineDash([4, 4])
      for (let x = 0; x <= p.map.cols; x++) line(Math.round((x + 0.5) * cellPx) + 0.5, 0, Math.round((x + 0.5) * cellPx) + 0.5, shownH)
      for (let y = 0; y <= p.map.rows; y++) line(0, Math.round((y + 0.5) * cellPx) + 0.5, shownW, Math.round((y + 0.5) * cellPx) + 0.5)
      ctx.setLineDash([])
    }
    const outline = (places: { x: number; y: number }[] | undefined, colour: string) => {
      if (!places?.length) return
      ctx.strokeStyle = colour
      ctx.lineWidth = 2
      for (const { x, y } of places) ctx.strokeRect(Math.round((x - 0.5) * cellPx) + 1, Math.round((y - 0.5) * cellPx) + 1, Math.round(cellPx) - 2, Math.round(cellPx) - 2)
    }
    outline(p.marks, '#ff7a3d')
    outline(p.blue, '#60a5fa')
    outline(p.pressed ? [p.pressed] : undefined, '#ffffff')
    for (const { x, y } of p.dots ?? []) {
      ctx.beginPath()
      ctx.arc(x * p.scale, y * p.scale, 4.5, 0, Math.PI * 2)
      ctx.fillStyle = '#ffffff'
      ctx.fill()
      ctx.lineWidth = 2
      ctx.strokeStyle = '#e5484d'
      ctx.stroke()
    }
  }, [p.grid, p.half, p.marks, p.blue, p.pressed, p.dots, shownW, shownH, cellPx, p.map.cols, p.map.rows, quarter, T, p.scale])

  useEffect(() => {
    const el = area.current
    if (!el) return
    const observer = new ResizeObserver(() => p.onArea(el.clientWidth, el.clientHeight))
    observer.observe(el)
    p.onArea(el.clientWidth, el.clientHeight)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const el = area.current
    if (el) { el.scrollLeft = p.scroll.left; el.scrollTop = p.scroll.top }
  }, [p.scale])

  const cellAt = (event: React.PointerEvent): { x: number; y: number; px: number; py: number } => {
    const rect = picture.current!.getBoundingClientRect()
    const px = (event.clientX - rect.left) / rect.width * W, py = (event.clientY - rect.top) / rect.height * H
    if (!quarter) return { x: Math.floor(px / T), y: Math.floor(py / T), px, py }
    const { u, v } = quarterMapCell(px, py, p.map.rows, T)
    return { x: Math.floor(u), y: Math.floor(v), px, py }
  }
  const selectTo = (at: { x: number; y: number }): void => {
    const start = collectStart.current
    if (!start) return
    const x = Math.max(0, Math.min(p.map.cols - 1, at.x))
    const y = Math.max(0, Math.min(p.map.rows - 1, at.y))
    p.collection?.onSelect({ x: Math.min(x, start.x), y: Math.min(y, start.y), width: Math.abs(x - start.x) + 1, height: Math.abs(y - start.y) + 1 })
  }
  const selectionPoints = (rect: TestMapRect) => areaCorners(rect, p.map.rows, T, quarter)
    .map(({ x, y }) => ({ x: x * shownW / W, y: y * shownH / H }))
  const outline = (rect: TestMapRect) => selectionPoints(rect).map(({ x, y }) => `${x},${y}`).join(' ')
  const selection = p.collection?.rect
  const keepAt = selection ? selectionPoints(selection) : null
  const keepPosition = keepAt ? {
    left: Math.max(0, Math.min(shownW - 94, Math.max(...keepAt.map(({ x }) => x)) - 94)),
    top: Math.min(shownH - 32, Math.max(...keepAt.map(({ y }) => y)) + 6)
  } : undefined
  const paintAt = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= working.current.cols || y >= working.current.rows) return
    const started = performance.now()
    const map = working.current
    const value: 0 | 1 = p.tool === 'erase' ? 0 : p.ink
    const cells = (p.tool === 'fill' ? testMapFill(map, x, y, value) : testMapBrush(map, x, y, p.brush))
      .filter((i) => map.cells[i] !== String(value))
    if (!cells.length) return
    const next = testMapWith(map, cells, value)
    working.current = next
    cells.forEach((i) => stroke.current?.changed.add(i))
    if (quarter) {
      if (paintFrame.current !== null) return
      paintFrame.current = requestAnimationFrame(() => {
        paintFrame.current = null
        const started = performance.now()
        drawAll()
        setLastMs(Math.round((performance.now() - started) * 100) / 100)
      })
      return
    }
    const ctx = picture.current!.getContext('2d')!
    ctx.imageSmoothingEnabled = false
    const xs = cells.map((i) => i % map.cols), ys = cells.map((i) => Math.floor(i / map.cols))
    // A cell's four corners touch pieces (x..x+1, y..y+1): only those are drawn again.
    drawPieces(ctx, next, [Math.min(...xs), Math.max(...xs) + 1], [Math.min(...ys), Math.max(...ys) + 1])
    setLastMs(Math.round((performance.now() - started) * 100) / 100)
  }
  const finish = (): void => {
    const done = stroke.current
    stroke.current = null
    if (done?.changed.size) p.onStroke(working.current, done.changed.size)
  }

  const painting = p.editable && (p.tool === 'brush' || p.tool === 'erase' || p.tool === 'fill')
  return <div ref={area} className={`tm-area tm-tool-${p.tool}`} onScroll={(event) => p.onScroll(event.currentTarget.scrollLeft, event.currentTarget.scrollTop)}>
    <div className="tm-surface">
      <div className={p.lowerEmpty && under.kind === 'checker' ? 'tm-drawing tm-under-checker' : 'tm-drawing'} data-underlay={p.lowerEmpty ? under.kind : undefined} data-picture=""
        style={{ width: shownW, height: shownH, backgroundSize: p.collection ? `${16 * p.scale}px ${16 * p.scale}px` : undefined, backgroundColor: p.lowerEmpty && under.kind === 'color' ? p.lowerColor : undefined }}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.currentTarget.setPointerCapture(event.pointerId)
          const at = cellAt(event)
          if (p.tool === 'collect') {
            if (!p.collection || p.collection.unavailable || at.x < 0 || at.y < 0 || at.x >= p.map.cols || at.y >= p.map.rows) return
            collectStart.current = at
            selectTo(at)
            return
          }
          if (p.tool === 'hand') {
            pan.current = { x: event.clientX, y: event.clientY, left: area.current!.scrollLeft, top: area.current!.scrollTop }
            return
          }
          if (p.tool === 'zoom') {
            setBox({ x0: at.px, y0: at.py, x1: at.px, y1: at.py })
            return
          }
          if (p.tool === 'pick') {
            if (quarter && (at.x < 0 || at.y < 0 || at.x >= p.map.cols || at.y >= p.map.rows)) return
            // The piece under the pointer: pieces sit on corners, half a cell off the cells.
            const corner = quarter ? quarterMapCell(at.px, at.py, p.map.rows, T) : { u: at.px / T, v: at.py / T }
            const x = Math.max(0, Math.min(p.map.cols, Math.round(corner.u))), y = Math.max(0, Math.min(p.map.rows, Math.round(corner.v)))
            p.onPickPlace?.({ x, y })
            return
          }
          if (!painting) return
          stroke.current = { changed: new Set(), last: null }
          paintAt(at.x, at.y)
          if (p.tool === 'fill') finish()
          else stroke.current && (stroke.current.last = { x: at.x, y: at.y })
        }}
        onPointerMove={(event) => {
          if (collectStart.current) {
            selectTo(cellAt(event))
            return
          }
          if (pan.current && area.current) {
            area.current.scrollLeft = pan.current.left - (event.clientX - pan.current.x)
            area.current.scrollTop = pan.current.top - (event.clientY - pan.current.y)
            return
          }
          if (box) {
            const at = cellAt(event)
            setBox({ ...box, x1: Math.max(0, Math.min(W, at.px)), y1: Math.max(0, Math.min(H, at.py)) })
            return
          }
          if (!stroke.current) return
          const at = cellAt(event)
          const last = stroke.current.last
          if (last && last.x === at.x && last.y === at.y) return
          // Kept as x and y, not a cell index: a point outside the map must not read as a cell of another row.
          stroke.current.last = { x: at.x, y: at.y }
          // A fast drag skips cells between two pointer events: the line between them is painted too.
          const from = last ?? at
          for (const cell of lineCells(from.x, from.y, at.x, at.y).slice(last === null ? 0 : 1)) paintAt(cell.x, cell.y)
        }}
        onPointerUp={(event) => {
          if (collectStart.current) {
            selectTo(cellAt(event))
            collectStart.current = null
            return
          }
          pan.current = null
          if (box) {
            const area = { x: Math.min(box.x0, box.x1), y: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }
            setBox(null)
            p.onZoomArea(area.width > T / 2 && area.height > T / 2 ? area : null, { x: box.x0, y: box.y0 })
            return
          }
          finish()
        }}
        onPointerCancel={() => {
          if (collectStart.current) p.collection?.onSelect(null)
          collectStart.current = null
          pan.current = null
          setBox(null)
          finish()
        }}>
        <canvas ref={picture} className="tm-picture" width={W} height={H} aria-label={quarter ? '쿼터뷰 시험 맵' : '시험 맵'} role="img"
          data-paint-ms={lastMs ?? undefined} style={{ width: shownW, height: shownH,
            // Each side of the line shows only its own canvas: the see-through 「before」 side (빈 곳, quarter sides) must
            // not let this one show through.
            clipPath: p.compare ? `inset(0 0 0 ${wipe}%)` : undefined }} />
        {p.compare ? <canvas ref={before} className="tm-picture tm-before" width={W} height={H} aria-label={p.compare.before} role="img"
          style={{ width: shownW, height: shownH, clipPath: `inset(0 ${100 - wipe}% 0 0)` }} /> : null}
        <canvas ref={overlay} className="tm-overlay" width={shownW} height={shownH} aria-hidden="true" />
        {p.compare ? <>
          <span className="tm-tag tm-tag-left">{p.compare.before}</span><span className="tm-tag tm-tag-right">{p.compare.after}</span>
          <div className="tm-wipe" style={{ left: `${wipe}%` }}>
            <button type="button" className="tm-wipe-grip" aria-label="밀어 보기 선" title="밀어 보기 선 · 끌거나 ← → 키"
              onPointerDown={(event) => { event.stopPropagation(); wiping.current = true; event.currentTarget.setPointerCapture(event.pointerId) }}
              onPointerMove={(event) => {
                if (!wiping.current) return
                const rect = picture.current!.getBoundingClientRect()
                setWipe(Math.max(0, Math.min(100, (event.clientX - rect.left) / rect.width * 100)))
              }}
              onPointerUp={() => { wiping.current = false }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowLeft') setWipe((v) => Math.max(0, v - 2))
                if (event.key === 'ArrowRight') setWipe((v) => Math.min(100, v + 2))
              }}><span aria-hidden="true">⇔</span></button>
          </div>
        </> : null}
        {selection || p.savedMarks?.length ? <svg className="tm-area-outlines" width={shownW} height={shownH} aria-hidden="true">
          {p.savedMarks?.map(({ rect, id, number }) => {
            const [label] = selectionPoints(rect)
            return <g key={id}><polygon className="tm-area-saved" points={outline(rect)} />
              <text x={label.x + 4} y={label.y > 20 ? label.y - 6 : label.y + 16}>자리 {number}</text></g>
          })}
          {selection ? <polygon className="tm-area-selection" points={outline(selection)} /> : null}
        </svg> : null}
        {keepAt && p.collection ? <button type="button" className="ws-next tm-area-keep" disabled={p.collection.unavailable || p.collection.busy}
          style={keepPosition}
          onPointerDown={(event) => event.stopPropagation()} onClick={p.collection.onKeep}>모아 두기</button> : null}
        {p.over}
        {box ? <span className="tm-zoom-box" style={{ left: Math.min(box.x0, box.x1) * p.scale, top: Math.min(box.y0, box.y1) * p.scale,
          width: Math.abs(box.x1 - box.x0) * p.scale, height: Math.abs(box.y1 - box.y0) * p.scale }} /> : null}
      </div>
    </div>
  </div>
}
