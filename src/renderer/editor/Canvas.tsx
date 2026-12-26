import { DesignReferenceWindow, type ReferenceControl } from '../common/DesignReference'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { areaOutline, type Area, type Point, type Rect } from '../../core/methods/pixel/tools'
import type { ColorSource } from '../../core/methods/pixel/tools'
import type { EditorLayer, EditorView } from '../../shared/editor'
import { gridColors, hoverBadgePlacement, type CanvasBackground } from './canvasDisplay'
import { PAN_KEY } from './editorKeys'
import { defaultLayerOpacity } from './layerOpacity'
import {
  beginPixelDraw, drawPixelGrid, drawPixelImage, pixelCanvasProps, pixelCell, pixelEdge, PixelGeometryContext, pixelPosition, usePixelViewport, type PixelGeometry
} from './pixelCanvas'
import { cellsCanvas, colorShownAt, compositeCells, drawComposite } from './paint'

export type Look = 'plain' | 'shape' | 'grey'

const FILTERS: Record<Look, string> = { plain: 'none', shape: 'brightness(0) invert(1)', grey: 'grayscale(1)' }

/** The modifier keys held with a press on the picture. */
export interface PressKeys {
  shift: boolean
  alt: boolean
}

interface Props {
  reference?: ReferenceControl
  view: EditorView
  layers: Map<string, EditorLayer>
  zoom: number
  flip: boolean
  grid: boolean
  background: CanvasBackground
  look: Look
  fadeAbove: string | null
  compare: boolean
  compareOpacity?: number
  poseWipeCells?: EditorLayer['cells']
  poseWipeModel?: EditorLayer
  poseChange?: { cells: EditorLayer['cells']; opacity: number }
  underlayView: boolean
  underlayOpacity?: number
  underlayDiff?: number[]
  selection: Area | null
  /** Squares on cells (a picked check, a proposal), with an optional label on the first. */
  marks: { cell: Point; label: string | null }[]
  /** Row under the feet (바닥선), or null when the picture is empty. */
  ground: number | null
  /** The cuts drawn faint under the picture (앞 컷, M47 뒤 컷 겹쳐 보기), in order, each tinted (W70b 30번), or null. */
  onion?: { cells: (string | null)[]; tint: string }[] | null
  onionOpacity?: number
  /** M5 rig: these cells drawn at full strength over a faint picture, with a label in the corner. */
  focus?: { cells: (string | null)[]; label: string; faint?: number } | null
  /** W70b 부위 범위 보기: the chosen part's cells under other parts, drawn out over them at `alpha`. */
  pulled?: { cells: (string | null)[]; own: (string | null)[]; alpha: number } | null
  /** W70b: lines round cell groups (the chosen part solid, its hidden cells dashed, the part under the pointer white). */
  outlines?: { cells: number[]; color: string; dashed: boolean }[] | null
  /** The visible part on the cell under the pointer. */
  pointerTag?: string | null
  /** M5 rig: dots on cells (anchors, joints); a strong one is orange and labelled. */
  points?: { id?: string; x: number; y: number; label: string | null; strong: boolean; tone?: 'joint' | 'problem' }[]
  /** View-only images behind the drawing. */
  behind?: React.ReactNode
  /** Interaction layers live above the drawing hit area and stay within the picture. */
  overlay?: React.ReactNode
  /** Space held or middle button: drag moves the view instead of drawing. */
  onCell: (kind: 'down' | 'move' | 'up', cell: Point, pointer: Point, pixels: PixelGeometry | null, keys: PressKeys) => void
  onCellCancel?: () => void
  onWheelZoom: (delta: 1 | -1) => void
  /** M13a: the cell under the pointer, or null when it leaves the picture. */
  onHover?: (cell: Point | null) => void
  paintSource?: ColorSource | null
  /** Cells highlighted over the darkened picture. Effect results are drawn as part of their layer. */
  preview?: CanvasPreview | null
  /** U4: px at the bottom covered by an open drawer; the picture centres in the space above it. */
  inset?: number
  /** M18b: a cut being played from the bottom bar, drawn in place of the picture being edited. */
  playCells?: (string | null)[] | null
  /** The new timeline keeps visible reference layers behind the playing cut. */
  playFrameId?: string | null
  /** M18b 「그 칸 보기」: the canvas scrolls this area to the middle of what shows; a new `key` scrolls again. */
  spot?: { area: Rect; key: number } | null
  compareControls?: React.ReactNode
  /** W70b 레이어 투명도: each layer's view opacity, 0–100. */
  layerOpacity?: (layer: EditorLayer) => number
  /** W70b 리뷰2 7: the rig layer's view opacity (0–1) on the part drawn whole and its cells drawn out. */
  focusOpacity?: number
  /** W70b 부위 범위 보기: part colours washed over cells, each at its own strength. */
  wash?: { index: number; color: string; alpha: number }[] | null
  /** W70b: 「지금 부위: 왼 위팔 · 보이는 칸 34 · 가려진 칸 12」 over the picture, in the part and motion editors. */
  partLine?: string | null
  /** W81 F2b: the work screen says the part line on its status bar, not over the picture. */
  noTag?: boolean
  /** W70b: the stroke being drawn on a see-through or washed picture, drawn whole on top while the pointer is down. */
  strokeOnTop?: { x: number; y: number; after: string | null }[] | null
}

const tintedCanvases = new WeakMap<(string | null)[], Map<string, HTMLCanvasElement>>()
export const POSE_CHANGE_TINT = '#64dfff'

/** Wash with one colour while preserving the cut's transparent pixels. */
export function tintedCanvas(width: number, height: number, cells: (string | null)[], tint: string): HTMLCanvasElement {
  const byTint = tintedCanvases.get(cells) ?? new Map<string, HTMLCanvasElement>()
  tintedCanvases.set(cells, byTint)
  const cached = byTint.get(tint)
  if (cached) return cached
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return canvas
  ctx.drawImage(cellsCanvas(width, height, cells), 0, 0)
  ctx.globalCompositeOperation = 'source-atop'
  ctx.globalAlpha = 0.6
  ctx.fillStyle = tint
  ctx.fillRect(0, 0, width, height)
  byTint.set(tint, canvas)
  return canvas
}

/**
 * W70b 부위 범위 보기: a line along the outer edges of a group of cells, dark under the colour so it shows on light
 * and dark pictures alike. Dashed for the cells under other parts.
 */
function drawOutline(ctx: CanvasRenderingContext2D, rim: { cells: number[]; color: string; dashed: boolean }, columns: number, zoom: number, ratio: number, cellRect: (x: number, y: number) => readonly [number, number, number, number]): void {
  if (!rim.cells.length) return
  const inside = new Set(rim.cells)
  const path = new Path2D()
  for (const i of rim.cells) {
    const col = i % columns
    const [x, y, w, h] = cellRect(col, Math.floor(i / columns))
    if (!inside.has(i - columns)) { path.moveTo(x, y); path.lineTo(x + w, y) }
    if (!inside.has(i + columns)) { path.moveTo(x, y + h); path.lineTo(x + w, y + h) }
    if (col === 0 || !inside.has(i - 1)) { path.moveTo(x, y); path.lineTo(x, y + h) }
    if (col === columns - 1 || !inside.has(i + 1)) { path.moveTo(x + w, y); path.lineTo(x + w, y + h) }
  }
  const dash = rim.dashed ? [Math.max(2, zoom / 3) * ratio, Math.max(2, zoom / 4) * ratio] : []
  ctx.save()
  ctx.lineCap = 'square'
  ctx.setLineDash(dash)
  // The hidden cells' dashed line is 2px at any zoom, so it is not lost on a dark figure.
  const line = rim.dashed || zoom >= 8 ? 2 : 1.5
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.8)'
  ctx.lineWidth = (line + 2) * ratio
  ctx.stroke(path)
  ctx.strokeStyle = rim.color
  ctx.lineWidth = line * ratio
  ctx.stroke(path)
  ctx.restore()
}

export interface CanvasPreview {
  cells: { x: number; y: number; color: string | null }[]
  /** The picture stays at full strength under them (placing a part). */
  bright?: true
}

/**
 * Boxes that take typing keep Space for a space; checkboxes and radios (the cut ticks) do not take text, so
 * Space there pans like anywhere else.
 */
export function typesText(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable || target.closest('textarea, select, dialog, [role="dialog"]')) return true
  return target instanceof HTMLInputElement && target.type !== 'checkbox' && target.type !== 'radio'
}

export function canvasPoint(event: { clientX: number; clientY: number }, hit: Element): Point {
  const rect = hit.getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}

/** The zoomed canvas: layers, grid, selection, before/after slider and the cursor cell chip. */
export function Canvas(props: Props): React.JSX.Element {
  const { view, layers, zoom, flip, background } = props
  const stageRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const artRef = useRef<HTMLCanvasElement>(null)
  const beforeRef = useRef<HTMLCanvasElement>(null)
  const gridRef = useRef<HTMLCanvasElement>(null)
  const poseChangeRef = useRef<HTMLCanvasElement>(null)
  const [cursor, setCursor] = useState<Point | null>(null)
  const [badge, setBadge] = useState<ReturnType<typeof hoverBadgePlacement>>(null)
  const [pos, setPos] = useState(50)
  const [posePos, setPosePos] = useState(50)
  const [space, setSpace] = useState(false)
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const width = view.width * zoom
  const height = view.height * zoom
  const area = usePixelViewport(surfaceRef, scrollRef, width, height)
  const bitmap = area && pixelCanvasProps(area)
  const showGrid = props.grid && zoom >= 4 && !props.playCells
  const beforeCells = props.poseWipeCells ?? (props.compare ? view.compare?.cells : undefined)
  const poseChangeCells = props.poseChange?.cells
  const { compare, look, fadeAbove, underlayView, underlayOpacity, layerOpacity, playCells } = props

  const composite = useMemo(() => {
    if (playCells) return null
    const one = document.createElement('canvas')
    one.width = view.width
    one.height = view.height
    const ctx = one.getContext('2d')
    if (!ctx) return null
    drawComposite(ctx, view, layers, {
      references: !compare && look === 'plain', fadeAbove, underlayView, underlayOpacity, opacity: layerOpacity
    })
    return one
  }, [view, layers, compare, look, fadeAbove, underlayView, underlayOpacity, layerOpacity, playCells])

  useLayoutEffect(() => {
    if (!area || !poseChangeCells) return
    const draw = beginPixelDraw(poseChangeRef.current, area, flip)
    if (!draw) return
    drawPixelImage(draw.ctx, tintedCanvas(view.width, view.height, poseChangeCells, POSE_CHANGE_TINT), area.width, area.height, draw.clip)
  }, [view.width, view.height, poseChangeCells, area, flip])

  useLayoutEffect(() => {
    if (!area || !showGrid) return
    const draw = beginPixelDraw(gridRef.current, area, flip)
    if (draw) drawPixelGrid(draw.ctx, area, draw.clip, view.width, view.height, gridColors(background), flip)
  }, [showGrid, view.width, view.height, area, background, flip])

  useLayoutEffect(() => {
    if (!area) return
    const draw = beginPixelDraw(artRef.current, area, flip)
    if (!draw) return
    const { ctx, clip } = draw
    const { width: bitmapWidth, height: bitmapHeight, ratio } = area
    const paint = (image: HTMLCanvasElement) => drawPixelImage(ctx, image, bitmapWidth, bitmapHeight, clip)
    if (props.playCells) {
      if (props.playFrameId && !props.compare && props.look === 'plain') {
        for (const id of view.drawOrder) {
          const layer = layers.get(id)
          if (layer?.kind !== 'reference' || !layer.visible) continue
          if (layer.referenceFrameId !== undefined && layer.referenceFrameId !== props.playFrameId) continue
          const cells = layer.referenceCells ?? layer.cells
          ctx.globalAlpha = props.underlayView ? 1 : (props.layerOpacity?.(layer) ?? defaultLayerOpacity(layer.kind)) / 100
          paint(cellsCanvas(view.width, view.height, cells))
        }
        ctx.globalAlpha = props.underlayView ? (props.underlayOpacity ?? 50) / 100 : 1
      }
      paint(cellsCanvas(view.width, view.height, props.playCells))
      ctx.globalAlpha = 1
      return
    }
    if (!composite) return
    for (const { cells, tint } of props.onion ?? []) paint(tintedCanvas(view.width, view.height, cells, tint))
    const opacity = props.onion?.length ? (props.onionOpacity ?? 50) / 100 : 1
    if (props.focus) {
      ctx.globalAlpha = opacity * (props.focus.faint ?? 0.3)
      paint(composite)
      ctx.globalAlpha = opacity * (props.focusOpacity ?? 1)
      paint(cellsCanvas(view.width, view.height, props.focus.cells))
      if (props.pulled) {
        ctx.globalAlpha = opacity * (props.focusOpacity ?? 1) * props.pulled.alpha
        paint(cellsCanvas(view.width, view.height, props.pulled.cells))
      }
    } else {
      ctx.globalAlpha = opacity
      paint(composite)
    }
    const cellRect = (x: number, y: number) => {
      const left = pixelEdge(x, bitmapWidth, view.width)
      const top = pixelEdge(y, bitmapHeight, view.height)
      return [left, top, pixelEdge(x + 1, bitmapWidth, view.width) - left,
        pixelEdge(y + 1, bitmapHeight, view.height) - top] as const
    }
    for (const { index, color, alpha } of props.wash ?? []) {
      ctx.globalAlpha = alpha
      ctx.fillStyle = color
      ctx.fillRect(...cellRect(index % view.width, Math.floor(index / view.width)))
    }
    ctx.globalAlpha = 1
    for (const rim of props.outlines ?? []) drawOutline(ctx, rim, view.width, zoom, ratio, cellRect)
    for (const c of props.strokeOnTop ?? []) {
      if (c.after === null) continue
      ctx.fillStyle = c.after
      ctx.fillRect(...cellRect(c.x, c.y))
    }
    if (props.preview) {
      if (!props.preview.bright) {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.6)'
        ctx.fillRect(clip.x, clip.y, clip.width, clip.height)
      }
      for (const c of props.preview.cells) {
        if (c.color === null) {
          ctx.clearRect(...cellRect(c.x, c.y))
          continue
        }
        ctx.fillStyle = c.color
        ctx.fillRect(...cellRect(c.x, c.y))
      }
    }
    for (const i of props.underlayDiff ?? []) {
      const [x, y, w, h] = cellRect(i % view.width, Math.floor(i / view.width))
      if (zoom < 5) {
        ctx.fillStyle = '#73f1ff'
        ctx.fillRect(x, y, w, h)
        continue
      }
      ctx.lineWidth = ratio
      ctx.strokeStyle = '#171717'
      ctx.strokeRect(x + ratio / 2, y + ratio / 2, w - ratio, h - ratio)
      ctx.strokeStyle = '#73f1ff'
      ctx.strokeRect(x + 1.5 * ratio, y + 1.5 * ratio, w - 3 * ratio, h - 3 * ratio)
    }
  }, [view, layers, zoom, area, flip, composite, props.onion?.[0]?.cells, props.onion?.[0]?.tint, props.onion?.[1]?.cells, props.onion?.[1]?.tint, props.onionOpacity, props.focus,
    props.compare, props.look, props.underlayView, props.underlayOpacity, props.underlayDiff, props.preview, props.playCells, props.playFrameId,
    props.layerOpacity, props.strokeOnTop, props.wash, props.pulled, props.outlines, props.focusOpacity])

  // 「그 칸 보기」: after the zoom has taken effect (set in the same render), the area's middle goes to the middle of the
  // space above the drawer. Only a new press scrolls; zooming or panning afterwards stays where the person puts it.
  const spot = props.spot
  useEffect(() => {
    const box = scrollRef.current
    const art = box?.firstElementChild
    if (!spot || !box || !(art instanceof HTMLElement)) return
    const x = flip ? view.width - spot.area.x - spot.area.width : spot.area.x
    box.scrollLeft = art.offsetLeft + (x + spot.area.width / 2) * zoom - box.clientWidth / 2
    box.scrollTop = art.offsetTop + (spot.area.y + spot.area.height / 2) * zoom - box.clientHeight / 2
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spot?.key])

  useLayoutEffect(() => {
    if (!area || !beforeCells) return
    const draw = beginPixelDraw(beforeRef.current, area, flip)
    if (!draw) return
    const { ctx, clip } = draw
    if (props.poseWipeModel) {
      ctx.globalAlpha = props.underlayView ? 1 : (props.layerOpacity?.(props.poseWipeModel) ?? 100) / 100
      drawPixelImage(ctx, cellsCanvas(view.width, view.height, props.poseWipeModel.cells), area.width, area.height, clip)
      ctx.globalAlpha = 1
    }
    drawPixelImage(ctx, cellsCanvas(view.width, view.height, beforeCells), area.width, area.height, clip)
  }, [beforeCells, view.width, view.height, area, flip, props.poseWipeModel, props.layerOpacity, props.underlayView])

  useEffect(() => {
    const down = (e: KeyboardEvent): void => {
      if (e.code !== PAN_KEY || e.altKey || e.defaultPrevented || typesText(e.target)) return
      // Space is reserved for panning here, even when a canvas toolbar button still has focus.
      e.preventDefault()
      setSpace(true)
    }
    const up = (e: KeyboardEvent): void => {
      if (e.code !== PAN_KEY) return
      setSpace(false)
      // A focused checkbox or button acts on the key coming up; Space was the pan key here, so it does not.
      if (!e.altKey && !typesText(e.target)) e.preventDefault()
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [])

  const diffCount = useMemo(() => {
    if (!view.compare) return 0
    const now = compositeCells(view, layers)
    return now.reduce((n, hex, i) => n + (hex !== view.compare?.cells[i] ? 1 : 0), 0)
  }, [view, layers])

  const cellOf = (event: React.PointerEvent): Point => pixelCell(event, event.currentTarget.getBoundingClientRect(),
    view.width, view.height, window.devicePixelRatio, flip)

  const startPan = (e: React.PointerEvent): boolean => {
    const box = scrollRef.current
    if (!box || !(space || e.button === 1)) return false
    pan.current = { x: e.clientX, y: e.clientY, left: box.scrollLeft, top: box.scrollTop }
    return true
  }

  const movePan = (e: React.PointerEvent): boolean => {
    const box = scrollRef.current
    if (!pan.current || !box) return false
    box.scrollLeft = pan.current.left - (e.clientX - pan.current.x)
    box.scrollTop = pan.current.top - (e.clientY - pan.current.y)
    return true
  }

  const onDown = (e: React.PointerEvent): void => {
    e.currentTarget.setPointerCapture(e.pointerId)
    if (startPan(e)) return
    if (e.button !== 0) return
    const pointer = canvasPoint(e, e.currentTarget)
    props.onCell('down', cellOf(e), pointer, area, { shift: e.shiftKey, alt: e.altKey })
  }
  const onMove = (e: React.PointerEvent): void => {
    const pointer = canvasPoint(e, e.currentTarget)
    const cell = cellOf(e)
    setCursor(cell)
    props.onHover?.(cell)
    if (movePan(e)) return
    const box = scrollRef.current
    if (box) {
      const rect = box.getBoundingClientRect()
      const offsetX = rect.left - e.clientX + pointer.x
      const offsetY = rect.top - e.clientY + pointer.y
      const x = Math.max(0, offsetX)
      const y = Math.max(0, offsetY)
      setBadge(hoverBadgePlacement(pointer, {
        x, y, width: Math.min(width, offsetX + box.clientWidth) - x, height: Math.min(height, offsetY + box.clientHeight) - y
      }, width))
    }
    if (e.buttons & 1) props.onCell('move', cell, pointer, area, { shift: e.shiftKey, alt: e.altKey })
  }
  const onUp = (e: React.PointerEvent): void => {
    if (pan.current) {
      pan.current = null
      return
    }
    if (e.button !== 0) return
    const pointer = canvasPoint(e, e.currentTarget)
    props.onCell('up', cellOf(e), pointer, area, { shift: e.shiftKey, alt: e.altKey })
  }

  const inside = cursor && cursor.x >= 0 && cursor.y >= 0 && cursor.x < view.width && cursor.y < view.height ? cursor : null
  const seen = inside
    ? colorShownAt(view, layers, inside.x, inside.y, {
      focus: props.compare ? null : props.focus, pulled: props.compare ? null : props.pulled, focusOpacity: props.focusOpacity,
      opacity: props.underlayView ? undefined : props.layerOpacity
    })
    : null
  const filter = props.look === 'shape' && background === 'white' ? 'brightness(0)' : FILTERS[props.look]
  const sel = props.selection
  const lineLeft = Math.round(width * (props.poseWipeCells ? posePos : pos) / 100)
  const comparing = props.compare && !!view.compare
  const overlaid = comparing && props.compareOpacity !== undefined
  const pictureMask = {
    clipPath: beforeCells && !overlaid ? `inset(0 0 0 ${lineLeft}px)` : undefined,
    opacity: overlaid ? props.compareOpacity! / 100 : undefined
  }
  const at = (x: number, y: number) => area ? pixelPosition(area, x, y, view.width, view.height, flip)
    : { x: (flip ? view.width - x : x) * zoom, y: y * zoom }
  const selOutline = useMemo(() => sel ? areaOutline(sel) : '', [sel])
  const selStart = sel && at(sel.x, sel.y)
  const selEnd = sel && at(sel.x + sel.width, sel.y + sel.height)

  return (
    <div className="ed-stage" ref={stageRef} style={props.inset ? { bottom: props.inset } : undefined}>
      <div
        ref={scrollRef}
        className="ed-scroll"
        onScroll={() => setBadge(null)}
        onWheel={(e) => {
          if (!e.ctrlKey && !e.metaKey) return
          props.onWheelZoom(e.deltaY < 0 ? 1 : -1)
        }}
      >
        <div ref={surfaceRef} data-picture className="ed-art" data-background={background}
          style={{ width, height, cursor: space ? 'grab' : 'crosshair', '--ed-picture-filter': filter } as React.CSSProperties}>
          {props.behind}
          {beforeCells && bitmap ? <div className="ed-before" style={{ width: overlaid ? width : lineLeft, height }}>
            <canvas ref={beforeRef} {...bitmap} className="ed-layer" />
          </div> : null}
          <div className="ed-layer" style={pictureMask}>
            {bitmap && <canvas ref={artRef} {...bitmap} className="ed-layer" />}
          </div>
          {props.poseChange && bitmap ? <canvas ref={poseChangeRef} aria-hidden="true" {...bitmap}
            className="ed-layer ed-pose-change" style={{ ...bitmap.style, opacity: props.poseChange.opacity }} /> : null}
          {showGrid && bitmap ? <div className="ed-grid-clip" style={pictureMask}>
            <canvas ref={gridRef} aria-hidden="true" {...bitmap} className="ed-grid" />
          </div> : null}
          {sel && selStart && selEnd ? (
            <div
              aria-hidden="true"
              className="ed-sel"
              style={{ left: Math.min(selStart.x, selEnd.x), top: selStart.y, width: Math.abs(selEnd.x - selStart.x), height: selEnd.y - selStart.y }}
            >
              <svg viewBox={`0 0 ${sel.width} ${sel.height}`} preserveAspectRatio="none" style={{ transform: flip ? 'scaleX(-1)' : undefined }}>
                <path d={selOutline} />
                <path d={selOutline} className="ed-sel-dash" />
              </svg>
            </div>
          ) : null}
          {props.ground !== null ? (
            <>
              <div aria-hidden="true" className="ed-ground" style={{ top: at(0, props.ground).y, width }} />
              <span className="ed-ground-tag">바닥선 · {props.ground - 1}줄</span>
            </>
          ) : null}
          {props.marks.map((m, i) => {
            const { x, y } = at(m.cell.x + 0.5, m.cell.y + 0.5)
            const s = Math.max(6, zoom)
            const left = x - s / 2 - 2
            const top = y - s / 2 - 2
            return (
              <span key={`${m.cell.x},${m.cell.y},${i}`} aria-hidden="true">
                <span className="ed-mark" style={{ left, top, width: s + 4, height: s + 4 }} />
                {m.label ? (
                  <span className="ed-mark-label" style={{ left, top: top + s + 8 }}>
                    {m.label}
                  </span>
                ) : null}
              </span>
            )
          })}
          {(props.points ?? []).map((p) => {
            const { x, y } = at(p.x + 0.5, p.y + 0.5)
            const s = p.strong ? 12 : 8
            return (
              <span key={p.id ?? `${p.x},${p.y},${p.label ?? ''}`} aria-hidden="true">
                <span className={['ed-point', p.strong && 'ed-point-strong', p.tone && 'ed-point-' + p.tone].filter(Boolean).join(' ')} style={{ left: x - s / 2, top: y - s / 2, width: s, height: s }} />
                {p.label ? (
                  <span className="ed-mark-label" style={{ left: x + 10, top: y - 22 }}>
                    {p.label}
                  </span>
                ) : null}
              </span>
            )
          })}
          {comparing && view.compare ? (
            <>
              {overlaid ? null : <>
                <div aria-hidden="true" className="ed-line" style={{ left: lineLeft - 1, height }} />
                <div aria-hidden="true" className="ed-grip" style={{ left: lineLeft - 16, top: height / 2 - 16 }}>
                  <svg width="16" height="16" viewBox="0 0 16 16">
                    <path d="M6 4 L2.5 8 L6 12 M10 4 L13.5 8 L10 12" />
                  </svg>
                </div>
                <input className="ed-slide" type="range" min={0} max={100} value={pos}
                  onChange={(e) => setPos(Number(e.target.value))} aria-label="전후 비교 선 위치" />
              </>}
              <span className="ed-tag" style={{ left: 12 }}>고치기 전 · {view.compare.label}</span>
              <span className="ed-tag" style={{ right: 12 }}>지금 작업본 · {diffCount}픽셀 다름</span>
            </>
          ) : (
            <div className="ed-hit" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
              onLostPointerCapture={() => { pan.current = null; props.onCellCancel?.() }} onPointerLeave={() => {
                setCursor(null)
                props.onHover?.(null)
              }} />
          )}
          {props.poseWipeCells ? (
            <>
              <div className="pic-line ed-pose-line" style={{ left: lineLeft }}>
                <button type="button" className="pic-grip" role="slider" aria-label="자세 그림 비교 선"
                  aria-valuemin={0} aria-valuemax={100} aria-valuenow={posePos}
                  onPointerDown={(e) => {
                    if (startPan(e) || e.button === 0) e.currentTarget.setPointerCapture(e.pointerId)
                  }}
                  onPointerMove={(e) => {
                    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
                    if (movePan(e)) return
                    const art = e.currentTarget.closest('.ed-art')
                    if (!art) return
                    setPosePos(Math.max(0, Math.min(100, Math.round(100 * canvasPoint(e, art).x / width))))
                  }}
                  onLostPointerCapture={() => { pan.current = null }}
                  onKeyDown={(e) => {
                    const positions: Partial<Record<string, number>> = {
                      ArrowLeft: posePos - 2, ArrowRight: posePos + 2, ArrowDown: posePos - 2, ArrowUp: posePos + 2, Home: 0, End: 100
                    }
                    const next = positions[e.key]
                    if (next === undefined) return
                    e.preventDefault()
                    setPosePos(Math.max(0, Math.min(100, next)))
                  }}>
                  <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14">
                    <path d="M5 3 L1 7 L5 11 M9 3 L13 7 L9 11" />
                  </svg>
                </button>
              </div>
              <span className="ed-tag ed-pose-tag" style={{ left: 12 }}>자세 그림</span>
              <span className="ed-tag ed-pose-tag" style={{ right: 12 }}>그린 컷</span>
            </>
          ) : null}
          {!props.compare ? <PixelGeometryContext.Provider value={area}>{props.overlay}</PixelGeometryContext.Provider> : null}
          {inside && badge && !props.compare && (props.paintSource || props.pointerTag) ? (
            <div className="ed-hover-layer">
              <div className="ed-hover-badge" style={badge}>
                {props.paintSource ? (() => {
                  const color = props.paintSource(inside.x, inside.y)
                  return <span className="ed-source-chip" aria-label={`밑바탕 색 ${color ?? '투명'}`} style={{ background: color ?? 'transparent' }} />
                })() : null}
                {props.pointerTag ? <span className="ed-pointer-tag" role="status">{props.pointerTag}</span> : null}
              </div>
            </div>
          ) : null}
        </div>
      </div>
      <DesignReferenceWindow control={props.reference} host={stageRef} viewport={scrollRef} art={surfaceRef} flip={flip} />
      <div className="ed-compare-controls">{props.compareControls}</div>
      {(props.partLine ?? props.focus?.label) && !props.compare && !props.noTag ? <span className="ed-focus-tag" role="status">{props.partLine ?? props.focus?.label}</span> : null}
      {props.underlayDiff?.length ? <span className="ed-underlay-tag" role="status">밑바탕과 다른 픽셀 {props.underlayDiff.length}개</span> : null}
      <span className="ed-cursor mono">
        {inside ? `픽셀 (${inside.x}, ${inside.y}) · ${seen ?? '투명'}` : '캔버스 밖'}
        {seen ? <span aria-hidden="true" className="ed-chip" style={{ background: seen }} /> : null}
      </span>
    </div>
  )
}
