import { DesignReferenceButton, DesignReferenceWindow, useDesignReference } from '../../common/DesignReference'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { QuarterSides } from '../../../shared/quarterSides'
import type { StageTarget } from '../../../shared/stages'
import {
  brushCount, edgeAnchorPoints, edgeAnchorRange, edgeChangedCount, edgeLocked, edgeLockRadius, edgePiecePixels, edgeShape, edgeSidePixels, AIR_EDGE_PAINT, EDGE_SEED_MAX, EDGE_SIDE_DEFAULTS, EDGE_SIDE_DEPTH,
  proposedEdge, withEdgeSideDefaults, type EdgeGrid, type EdgePaint, type TileEdgeFile, type TileEdgeKey, type TileEdgeSideValues, type TileEdgeValues
} from '../../../shared/tileEdgeShape'
import type { TileEdgeView } from '../../../shared/tileEdgeView'
import { testMapInUse, testMapPiece, testMapPixels, testMapPlaces, testMapUses, type TestMapSide } from '../../../shared/tileTestMap'
import { IconButton } from '../../common/IconButton'
import { beginPixelDraw, drawPixelGrid, drawPixelImage, pixelCanvasProps, pixelCell, pixelEdge, usePixelViewport } from '../../editor/pixelCanvas'
import type { WorkspaceCommand, WorkspaceTaskGroup } from '../contract'
import { DragHandle } from '../effects/DragHandle'
import { HandleTags, TagInput, type HandleTag } from '../effects/HandleTags'
import { WorkspaceFrame } from '../WorkspaceFrame'
import { ToolGroup, ToolSep } from '../WorkspaceTools'
import { mapSavesOf, resolveInLine, retryInLine, saveInLine } from './mapSaves'
import { reapplyShape, type ShapeSave } from './mapReapply'
import { SaveRecovery } from './SaveRecovery'
import { QuarterMapPreview } from './QuarterMapPreview'
import { quarterEdgeSpot, quarterTestMap } from './quarterTestMap'
import { lineCells, TestMapCanvas, type TestMapArea } from './TestMapCanvas'
import { MAP_SIDES } from './MapEdges'
import { kept, ZOOM_LABELS, type Zoom } from './TestMapScreen'
import { useUnderlay } from './underlay'
import { useQuarterSides } from './useQuarterSides'
import './testMap.css'
import './edgeShape.css'

type Props = {
  target: StageTarget
  name: string
  tasks: WorkspaceTaskGroup[]
  /** 「16조각 요청으로」. */
  next: WorkspaceCommand | null
  onLibrary(): void
  /** Other work going on (a run): the shape is shown but not changed. */
  lockedWhy: string | null
}

/** One undo step: restore the values, brushes, and whether they had a file. */
type Shape = Pick<TileEdgeFile, 'values' | 'brush'> & { stored: boolean }
function shapeOf(read: TileEdgeView): ShapeSave {
  return {
    schemaVersion: 1, revision: read.file?.revision ?? 0, stored: !!read.file, brush: read.file?.brush ?? {},
    values: withEdgeSideDefaults(read.file?.values ?? proposedEdge(read.tileSize), read.side, read.palette)
  }
}

const HISTORY = 50
// The shape's 되돌리기 · 다시 하기, kept while the app is open (one value changed = one step, one brush drag = one step).
const histories = new Map<string, { undo: Shape[]; redo: Shape[] }>()

const SIDE_DIRECTIONS = ['위', '아래', '옆'] as const

type View = 'map' | 'piece'
type Tool = 'pick' | 'upper' | 'lower' | 'erase' | 'hand' | 'zoom'

const ANCHOR_TIP = '경계가 조각 변을 지나는 자리 · 위 재질 모서리에서 잰 거리'
/** Screen px one px of the 테두리 or 덮개 lever takes at least: 0–2 px could not be dragged at the map's own scale. */
const LINE_STEP = 12
const CAP_STEP = 8
const LINE_TIP = '위 재질 가장자리를 어둡게 칠하는 굵기'
const DARK_TIP = '테두리를 어둡게 하는 정도'
const SIDE_TIPS = { cap: '윗면 덮개의 두께', drape: '밑면의 그늘과 아래로 늘어지는 뿌리의 양', brightness: '옆면의 밝기' }

const PERCENT_ROWS: { key: Extract<TileEdgeKey, 'wobble' | 'round' | 'jag'>; name: string; tip: string }[] = [
  { key: 'wobble', name: '구불거림', tip: '경계가 크게 굽이치는 정도' },
  { key: 'round', name: '둥글기', tip: '모서리가 둥근 정도 · 낮으면 네모남' },
  { key: 'jag', name: '삐져나옴', tip: '경계에서 픽셀 덩어리가 삐져나오는 정도' }
]

function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [n >> 16, (n >> 8) & 255, n & 255]
}

function loadPaint(side: TestMapSide): Promise<EdgePaint> {
  if (side.empty) return Promise.resolve(AIR_EDGE_PAINT)
  if (!side.picture) return Promise.resolve({ color: hexRgb(side.color) })
  return new Promise((resolve) => {
    const image = new Image()
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(image, 0, 0)
      resolve({ width: canvas.width, height: canvas.height, data: ctx.getImageData(0, 0, canvas.width, canvas.height).data })
    }
    image.onerror = () => resolve({ color: hexRgb(side.color) })
    image.src = side.picture!
  })
}

function pieceCanvas(pixels: Uint8ClampedArray, grid: EdgeGrid): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = grid.width
  canvas.height = grid.height
  const image = new ImageData(grid.width, grid.height)
  image.data.set(pixels)
  const ctx = canvas.getContext('2d')!
  ctx.putImageData(image, 0, 0)
  return canvas
}

/** A copy of a piece with the sky behind its see-through pixels. */
function skyBehind(piece: HTMLCanvasElement, sky: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = piece.width
  canvas.height = piece.height
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(piece, 0, 0)
  return canvas
}

/** A value changed by dragging left or right (or the arrow keys), or typed after a press or Enter; `bar` draws the value as a bar inside the box. */
function DragNumber(p: { label: string; description: string; value: number; min: number; max: number; unit: string; bar?: boolean; disabledWhy: string | null
  onPreview(value: number | null): void; onCommit(value: number): void }): React.JSX.Element {
  const drag = useRef<{ x: number; from: number; now: number } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const [typing, setTyping] = useState(false)
  const clamp = (v: number) => Math.max(p.min, Math.min(p.max, Math.round(v)))
  const perPx = Math.max(0.05, (p.max - p.min) / 160)
  if (typing) return <TagInput label={`${p.label} ${p.unit.trim()}`} number={{ value: p.value, min: p.min, max: p.max, save: (value) => p.onCommit(clamp(value)) }}
    done={(back) => { flushSync(() => setTyping(false)); if (back) box.current?.focus() }} />
  return <div ref={box} className="es-num" role="slider" tabIndex={0} aria-label={p.label} aria-description={p.description} aria-valuemin={p.min} aria-valuemax={p.max} aria-valuenow={p.value}
    aria-valuetext={`${p.value}${p.unit}`} aria-disabled={p.disabledWhy ? true : undefined} title={p.disabledWhy ?? `${p.label} · 좌우로 끌거나 ← →, 눌러서 적기`}
    onPointerDown={(event) => {
      if (p.disabledWhy || event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { x: event.clientX, from: p.value, now: p.value }
    }}
    onPointerMove={(event) => {
      const d = drag.current
      if (!d) return
      const now = clamp(d.from + (event.clientX - d.x) * perPx)
      if (now !== d.now) { d.now = now; p.onPreview(now) }
    }}
    onPointerUp={() => {
      const d = drag.current
      drag.current = null
      if (!d) return
      p.onPreview(null)
      if (d.now !== d.from) p.onCommit(d.now)
      else setTyping(true)
    }}
    onPointerCancel={() => { drag.current = null; p.onPreview(null) }}
    onKeyDown={(event) => {
      if (p.disabledWhy) return
      if (event.key === 'Enter') { event.preventDefault(); setTyping(true); return }
      const step = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1
        : event.key === 'PageUp' ? 10 : event.key === 'PageDown' ? -10 : 0
      if (!step) return
      event.preventDefault()
      const now = clamp(p.value + step)
      if (now !== p.value) p.onCommit(now)
    }}>
    {p.bar ? <span className="es-num-bar" style={{ width: `${(p.value - p.min) / (p.max - p.min) * 100}%` }} /> : null}
    <span className="es-num-text">{p.value}{p.unit}</span>
  </div>
}

export function EdgeShapeScreen(p: Props): React.JSX.Element {
  const { root, assetId } = p.target
  const reference = useDesignReference(p.target, 'edge-shape-pixels')
  const key = `${root}\n${assetId}`
  const [data, setData] = useState<TileEdgeView | null>(null)
  const [error, setError] = useState('')
  const line = mapSavesOf<ShapeSave>('edge', root, assetId)
  const [shape, setShape] = useState<Shape | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState<string | null>(null)
  const [paints, setPaints] = useState<{ upper: EdgePaint; lower: EdgePaint } | null>(null)
  const history = histories.get(key) ?? { undo: [], redo: [] }
  if (!histories.has(key)) histories.set(key, history)
  const [, redraw] = useState(0)

  useEffect(() => {
    let live = true
    Promise.all([line.queue, mapSavesOf('test', root, assetId).queue]).then(() => window.aixelStages.readEdgeShape(p.target)).then((read) => {
      if (!live) return
      if (!read) return setError('이 타일셋에는 경계 모양이 없습니다.')
      const fromDisk = shapeOf(read)
      // A save that failed after the screen was left keeps the changed shape: it is shown, not the one on disk.
      if (line.failed && line.latest) {
        setSaveFailed(line.failed)
        setShape(line.latest)
      } else {
        if (line.base?.revision !== fromDisk.revision || JSON.stringify(line.base.values) !== JSON.stringify(fromDisk.values) ||
          JSON.stringify(line.base.brush) !== JSON.stringify(fromDisk.brush)) {
          history.undo = []
          history.redo = []
        }
        line.base = fromDisk
        line.latest = fromDisk
        setShape(fromDisk)
      }
      setData(read)
      void Promise.all([loadPaint(read.upper), loadPaint(read.lower)]).then(([upper, lower]) => { if (live) setPaints({ upper, lower }) })
    }, (cause: unknown) => { if (live) setError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { live = false }
  }, [root, assetId])

  const T = data?.tileSize ?? 32
  const quarter = data?.quarter ?? false
  const grid: EdgeGrid = { width: T, height: quarter ? Math.ceil(T / 2) : T, quarter }
  const map = data?.map ?? null
  const quarterSides = useQuarterSides(p.target, quarter)
  const floorThickness = quarterSides.floorThickness
  // W83 qmap: a quarter-view map painted in 맵 칠하기 is shown like a flat one; before any paint, the app's 예시 맵.
  const paintedQuarter = quarter && !!map && testMapInUse(map, true)
  const mapShown = !!map && (!quarter || paintedQuarter)
  const exampleMap = quarter && !paintedQuarter && floorThickness ? quarterTestMap : null
  const thickCompare = paintedQuarter && !!floorThickness
  const [sidesPreview, setSidesPreview] = useState<Partial<QuarterSides> | null>(null)
  const quarterStyle = useMemo(() => ({ ...quarterSides.value, ...sidesPreview }), [quarterSides.value, sidesPreview])
  const proposed = useMemo(() => withEdgeSideDefaults(proposedEdge(T), data?.side ?? false, data?.palette ?? []), [T, data])
  const sky = !quarter && data?.lower.empty ? data.lower.color : undefined
  const { underlay, picker: underPicker } = useUnderlay(p.target, T, !!data?.lower.empty && mapShown)
  const [direction, setDirection] = useState<(typeof SIDE_DIRECTIONS)[number]>('위')
  const lockedWhy = p.lockedWhy ?? (!shape ? '경계 모양을 읽는 중' : null)

  const [view, setView] = useState<View>('map')
  const [tool, setTool] = useState<Tool>('pick')
  const [brushSize, setBrushSize] = useState(2)
  const [pictures, setPictures] = useState(true)
  const [dots, setDots] = useState(true)
  const [wipe, setWipe] = useState(false)
  const [picked, setPicked] = useState<number | null>(null)
  const [preview, setPreview] = useState<Partial<TileEdgeValues> | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const [spotKey, setSpotKey] = useState<string | null>(null)
  const [held, setHeld] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<TileEdgeValues | null>(null)
  const [zoom, setZoom] = useState<Zoom>(kept.get(key)?.zoom ?? 'fit')
  const [zoomArea, setZoomArea] = useState<TestMapArea | null>(kept.get(key)?.area ?? null)
  const [space, setSpace] = useState({ width: 1056, height: 592 })
  const scroll = useRef({ left: kept.get(key)?.left ?? 0, top: kept.get(key)?.top ?? 0 })
  const remember = (patch: Partial<{ zoom: Zoom; area: TestMapArea | null; left: number; top: number }>) => {
    kept.set(key, { zoom, area: zoomArea, left: scroll.current.left, top: scroll.current.top, ...kept.get(key), ...patch })
  }

  const values: TileEdgeValues = { ...(shape?.values ?? proposed), ...preview }
  const brush = shape?.brush ?? {}
  const brushOf = (m: number): string | undefined => (m === picked && draft !== null ? draft : brush[String(m)])
  const paintsShown = useMemo<{ upper: EdgePaint; lower: EdgePaint } | null>(() => pictures && paints ? paints
    : data ? { upper: { color: hexRgb(data.upper.color) }, lower: data.lower.empty ? AIR_EDGE_PAINT : { color: hexRgb(data.lower.color) } } : null, [pictures, paints, data])

  // The 16 pieces as the app makes them: shapes, then pictures (the two materials, 테두리 with pictures on).
  const shapes = useMemo(() => Array.from({ length: 16 }, (_, m) => edgeShape(m, grid, values, brushOf(m))),
    [T, quarter, JSON.stringify(values), brush, draft, picked])
  // W84: the map gets the pieces see-through (its 빈 곳 바탕 shows there); the 16장 and the work window keep the sky.
  const mapPieces = useMemo(() => paintsShown ? shapes.map((s, m) => {
    const rgba = edgePiecePixels(s, grid, paintsShown.upper, paintsShown.lower,
      pictures ? values.line : 0, values.dark, { mask: m, anchor: values.anchor })
    return pieceCanvas(edgeSidePixels(rgba, s, grid, data?.side ? values.side : undefined), grid)
  }) : null, [shapes, paintsShown, pictures, values.line, values.dark, values.anchor, JSON.stringify(values.side), data?.side])
  const pieces = useMemo(() => sky && mapPieces ? mapPieces.map((piece) => skyBehind(piece, sky)) : mapPieces, [mapPieces, sky])
  const samplePieces = useMemo(() => {
    if (!exampleMap || !paintsShown || data?.lower.empty) return pieces
    return shapes.map((s, m) => pieceCanvas(edgePiecePixels(s, grid, paintsShown.upper, AIR_EDGE_PAINT,
      pictures ? values.line : 0, values.dark, { mask: m, anchor: values.anchor }), grid))
  }, [exampleMap, paintsShown, data?.lower.empty, pieces, shapes, T, pictures, values.line, values.dark, values.anchor])
  const straight = useMemo(() => paintsShown && wipe ? Array.from({ length: 16 }, (_, m) => pieceCanvas(edgePiecePixels(edgeShape(m, grid, null), grid,
    paintsShown.upper, paintsShown.lower, 0, 0), grid)) : null, [paintsShown, wipe, T, quarter])
  const urls = useMemo(() => pieces?.map((canvas) => canvas.toDataURL()) ?? null, [pieces])

  // ── saving and history ──
  const saveState = (busy: boolean, failed: string | null): void => {
    setSaving(busy)
    setSaveFailed(failed)
  }
  const send = async ({ stored, ...file }: ShapeSave) => {
    const reply = await window.aixelStages.saveEdgeShape(p.target, file, !stored, line.base?.stored ? line.base : null)
    return reply.ok ? { ok: true as const, map: { ...reply.map, stored } } : reply
  }
  const apply = (next: Shape): void => {
    setShape(next)
    const file: ShapeSave = { ...next, schemaVersion: 1, revision: line.base?.revision ?? 0 }
    line.latest = file
    saveInLine(line, file, send, saveState)
  }
  const commit = (next: Omit<Shape, 'stored'>): void => {
    if (!shape || lockedWhy) return
    history.undo = [...history.undo, shape].slice(-HISTORY)
    history.redo = []
    apply({ ...next, stored: true })
    redraw((n) => n + 1)
  }
  const step = (from: 'undo' | 'redo'): void => {
    const to = from === 'undo' ? 'redo' : 'undo'
    const back = history[from].at(-1)
    if (!back || !shape || lockedWhy) return
    history[from] = history[from].slice(0, -1)
    history[to] = [...history[to], shape].slice(-HISTORY)
    setDraft(null)
    apply(back)
    redraw((n) => n + 1)
  }
  const retrySave = (): void => retryInLine(line, send, saveState)
  const resolveSave = (reapply: boolean): void => resolveInLine(line, async () => {
    const read = await window.aixelStages.readEdgeShape(p.target)
    if (!read) throw new Error('이 타일셋에는 경계 모양이 없습니다.')
    return { map: shapeOf(read) }
  }, reapply ? reapplyShape : null, (next, fresh) => {
    history.undo = reapply ? [fresh.map] : []
    history.redo = []
    setShape(next)
    setDraft(null)
  }, send, saveState)

  const brushed = Object.keys(brush).filter((k) => brushCount(brush[k]) > 0).map(Number)
  const change = (patch: Partial<TileEdgeValues>): void => {
    if (!shape) return
    const next = { ...shape.values, ...patch }
    if (JSON.stringify(next) === JSON.stringify(shape.values)) return
    // A new anchor moves every piece's edge: brushed pieces would no longer meet their neighbours, so it asks first.
    if (next.anchor !== shape.values.anchor && brushed.length) return setConfirm(next)
    commit({ values: next, brush })
  }

  // ── the piece brush ──
  const pickedLocked = picked !== null ? edgeLocked(picked, grid, values.anchor) : null
  const boundless = picked === 0 || picked === 15
  const brushing = tool === 'upper' || tool === 'lower' || tool === 'erase'
  const brushWhy = lockedWhy ?? (quarter ? '쿼터뷰는 안쪽 모양만 · 붓 없음' : picked === null ? '조각을 고른 뒤' : boundless ? '경계 없는 조각 · 잠김' : null)
  const paintBrush = (x: number, y: number, into: string[]): void => {
    if (picked === null || !pickedLocked || !brushing) return
    const half = Math.floor(brushSize / 2)
    for (let dy = 0; dy < brushSize; dy++) for (let dx = 0; dx < brushSize; dx++) {
      const px = x - half + dx, py = y - half + dy
      if (px < 0 || py < 0 || px >= grid.width || py >= grid.height) continue
      const i = py * grid.width + px
      if (pickedLocked[i]) continue
      into[i] = tool === 'upper' ? '1' : tool === 'lower' ? '0' : '.'
    }
  }
  const finishStroke = (pixels: string): void => {
    if (picked === null) return
    const next = { ...brush }
    if (brushCount(pixels)) next[String(picked)] = pixels
    else delete next[String(picked)]
    setDraft(null)
    if (pixels !== (brush[String(picked)] ?? '.'.repeat(pixels.length))) commit({ values: shape!.values, brush: next })
  }
  const clearBrush = (): void => {
    if (picked === null || !brush[String(picked)]) return
    const next = { ...brush }
    delete next[String(picked)]
    commit({ values: shape!.values, brush: next })
  }

  // ── map ──
  const mapSize = map ? testMapPixels(map, T, quarter, quarter ? floorThickness ?? 0 : 0) : null
  const fitScale = mapSize ? Math.max(0.1, Math.min((space.width - (quarter ? 32 : MAP_SIDES)) / mapSize.width, (space.height - 32) / mapSize.height)) : 1
  const scaleFor = (area: TestMapArea) => Math.max(0.1, Math.min((space.width - 32) / area.width, (space.height - 32) / area.height))
  const scale = zoom === 'fit' ? fitScale : zoom === 'area' && zoomArea ? scaleFor(zoomArea) : typeof zoom === 'number' ? zoom : fitScale
  const setZoomTo = (value: Zoom, area: TestMapArea | null = null) => {
    setZoom(value)
    setZoomArea(area)
    if (area) scroll.current = { left: Math.max(0, area.x * scaleFor(area) - 16), top: Math.max(0, area.y * scaleFor(area) - 16) }
    remember({ zoom: value, area, left: scroll.current.left, top: scroll.current.top })
  }
  const uses = map ? testMapUses(map) : Array<number>(16).fill(0)
  const places = map && picked !== null ? testMapPlaces(map, picked) : []
  // Where the boundary crosses the piece sides: `dir` is the way a larger anchor moves it, away from the upper material.
  const spots = useMemo(() => {
    if (!map || quarter) return []
    const seen = new Map<string, { key: string; x: number; y: number; dir: { x: number; y: number } }>()
    for (let y = 0; y <= map.rows; y++) for (let x = 0; x <= map.cols; x++) {
      const piece = testMapPiece(map, x, y)
      const further = edgeAnchorPoints(piece, T, values.anchor + 1)
      for (const [i, at] of edgeAnchorPoints(piece, T, values.anchor).entries()) {
        const point = { key: `${x},${y},${i}`, x: (x - 0.5) * T + at.x, y: (y - 0.5) * T + at.y, dir: { x: further[i].x - at.x, y: further[i].y - at.y } }
        if (point.x >= 0 && point.y >= 0 && point.x <= map.cols * T && point.y <= map.rows * T && !seen.has(`${point.x},${point.y}`)) seen.set(`${point.x},${point.y}`, point)
      }
    }
    return [...seen.values()]
  }, [map, values.anchor, T, quarter])
  const mapDots = useMemo(() => dots ? spots : [], [dots, spots])
  // ── what is dragged on the map: the white dot under the pointer, and 테두리 and 덮개 beside it ──
  const nearestSpot = <S extends { x: number; y: number }>(from: readonly S[], at: { x: number; y: number }): S | null =>
    from.reduce<S | null>((best, one) => !best || Math.hypot(one.x - at.x, one.y - at.y) < Math.hypot(best.x - at.x, best.y - at.y) ? one : best, null)
  const onMap = view === 'map' && !wipe && mapShown && !quarter && spots.length > 0
  const spot = onMap ? spots.find(({ key }) => key === spotKey) ?? nearestSpot(spots, { x: map!.cols * T / 2, y: map!.rows * T / 2 }) : null
  const capSpot = spot && data?.side && values.side?.cap ? spot.dir.y < 0 ? spot : nearestSpot(spots.filter(({ dir }) => dir.y < 0), spot) : null
  const dropMap = view === 'map' && floorThickness ? exampleMap ?? (thickCompare ? map : null) : null
  const dropSpot = dropMap ? quarterEdgeSpot(dropMap, T, !!data?.lower.empty) : null

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target
      if (confirm || (target instanceof HTMLElement && (target.isContentEditable || target.matches('input, select, textarea')))) return
      const meta = event.metaKey || event.ctrlKey
      if (meta && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        step(event.shiftKey ? 'redo' : 'undo')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const goView = (next: View, piece: number | null = picked): void => {
    setView(next)
    setDraft(null)
    setTool('pick')
    if (next === 'map') return
    // Without a piece picked, the first one the map uses that has a boundary.
    const used = uses.findIndex((n, m) => n > 0 && m !== 0 && m !== 15)
    setPicked(piece ?? (used >= 0 ? used : 6))
  }
  const pickPiece = (m: number): void => {
    if (view === 'map') return goView('piece', m)
    setPicked(m)
    setDraft(null)
  }

  // ── the work window: the picked piece large over the map ──
  const winScale = Math.max(2, Math.floor(288 / T))
  const winWidth = grid.width * winScale, winHeight = grid.height * winScale
  const winOpen = view === 'piece' && picked !== null && !quarter
  const winSurface = useRef<HTMLDivElement>(null)
  const winArea = usePixelViewport(winSurface, null, winWidth, winHeight, winOpen)
  const winBitmap = winArea ? pixelCanvasProps(winArea) : null
  const strokeRef = useRef<{ into: string[]; x: number; y: number } | null>(null)
  const winAt = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = winSurface.current!.getBoundingClientRect()
    const { x, y } = pixelCell(event, rect, grid.width, grid.height, window.devicePixelRatio)
    return { x: Math.max(-1, Math.min(grid.width, x)), y: Math.max(-1, Math.min(grid.height, y)) }
  }
  const extendStroke = (event: React.PointerEvent<HTMLCanvasElement>): string | null => {
    const stroke = strokeRef.current
    if (!stroke) return null
    const { x, y } = winAt(event)
    for (const cell of lineCells(stroke.x, stroke.y, x, y).slice(1)) paintBrush(cell.x, cell.y, stroke.into)
    stroke.x = x
    stroke.y = y
    return stroke.into.join('')
  }
  const winCanvas = useRef<HTMLCanvasElement | null>(null)
  useLayoutEffect(() => {
    if (!winArea || picked === null || !pieces || !pickedLocked) return
    const draw = beginPixelDraw(winCanvas.current, winArea)
    if (!draw) return
    const { ctx, clip } = draw
    const { width, height } = winArea
    drawPixelImage(ctx, pieces[picked], width, height, clip)
    ctx.fillStyle = 'rgba(96,165,250,.45)'
    for (let i = 0; i < pickedLocked.length; i++) {
      if (!pickedLocked[i]) continue
      const col = i % grid.width, row = Math.floor(i / grid.width)
      const x = pixelEdge(col, width, grid.width), y = pixelEdge(row, height, grid.height)
      ctx.fillRect(x, y, pixelEdge(col + 1, width, grid.width) - x, pixelEdge(row + 1, height, grid.height) - y)
    }
    drawPixelGrid(ctx, winArea, clip, grid.width, grid.height, ['#00000020', '#00000020'])
    if (!dots) return
    for (const at of edgeAnchorPoints(picked, T, values.anchor)) {
      ctx.beginPath()
      ctx.arc(at.x * width / grid.width, at.y * height / grid.height, 6 * winArea.ratio, 0, Math.PI * 2)
      ctx.fillStyle = '#ffffff'
      ctx.fill()
      ctx.lineWidth = 2 * winArea.ratio
      ctx.strokeStyle = '#e5484d'
      ctx.stroke()
    }
  }, [pieces, picked, pickedLocked, winArea, grid.width, grid.height, dots, T, values.anchor])
  const pickedBrush = picked !== null ? brushCount(brushOf(picked)) : 0
  const lockR = edgeLockRadius(T)
  const workWindow = winOpen ? <div className="es-win" role="dialog" aria-label="고른 조각" onPointerDown={(event) => event.stopPropagation()}>
    <div className="es-win-head">
      <b>고른 조각</b>
      <span className="es-win-count">{boundless ? '잠김' : `붓 ${pickedBrush}픽셀`}</span>
      <button type="button" className="ws-btn" disabled={!pickedBrush || !!lockedWhy} onClick={clearBrush}>붓질 지우기</button>
      <IconButton icon="x" label="닫기" onClick={() => goView('map')} />
    </div>
    <div ref={winSurface} style={{ position: 'relative', width: winWidth, height: winHeight }}>
      <canvas ref={winCanvas} className="es-win-canvas" {...winBitmap} role="img" aria-label="조각 픽셀"
        style={{ ...winBitmap?.style, cursor: !brushing ? 'default' : brushWhy ? 'not-allowed' : 'crosshair' }}
        onPointerDown={(event) => {
          if (brushWhy || event.button !== 0 || picked === null || !brushing) return
          event.currentTarget.setPointerCapture(event.pointerId)
          const into = (brush[String(picked)] ?? '.'.repeat(grid.width * grid.height)).split('')
          const { x, y } = winAt(event)
          strokeRef.current = { into, x, y }
          paintBrush(x, y, into)
          setDraft(into.join(''))
        }}
        onPointerMove={(event) => {
          const next = extendStroke(event)
          if (next !== null && next !== draft) setDraft(next)
        }}
        onPointerUp={(event) => {
          const next = extendStroke(event)
          strokeRef.current = null
          if (next !== null) finishStroke(next)
        }}
        onPointerCancel={() => { strokeRef.current = null; setDraft(null) }} />
      <DesignReferenceWindow control={reference} host={winSurface} viewport={winSurface} art={winSurface} />
    </div>
    <span className="es-win-note">파랑 = 잠김 · 고정점 근처 {Number(lockR.toFixed(1))} px와 바깥 줄</span>
  </div> : null

  const [anchorLow, anchorHigh] = edgeAnchorRange(T)
  const upperName = data?.upper.name ?? '위 재질'
  const lowerName = data?.lower.name ?? '아래 재질'

  // ── 고정점 바꾸기 확인 ──
  const confirmWindow = confirm && shape ? <div className="es-confirm-back"><section className="es-confirm" role="dialog" aria-modal="true" aria-label="고정점 바꾸기">
    <div className="es-anchor-head"><b>고정점 바꾸기</b><IconButton icon="x" label="닫기" onClick={() => { setConfirm(null); setPreview(null) }} /></div>
    <p>고정점을 <b>{shape.values.anchor} → {confirm.anchor} px</b>로 바꾸면 붓으로 고친 조각이 이웃과 이어지지 않습니다.</p>
    <div className="es-confirm-list">
      {brushed.map((m) => <div key={m} className="es-confirm-row">
        {urls ? <img src={urls[m]} alt="" /> : null}
        <span><b>붓으로 고친 조각</b><span>맵에서 {uses[m]}곳에 쓰임</span><span>붓질 {brushCount(brush[String(m)])}픽셀이 지워짐</span></span>
      </div>)}
    </div>
    <p className="tm-dim">바꾼 뒤에도 되돌리기 한 번이면 붓질과 고정점이 함께 돌아옵니다.</p>
    <div className="es-confirm-actions">
      <button type="button" className="ws-btn" autoFocus onClick={() => { setConfirm(null); setPreview(null) }}>취소</button>
      <button type="button" className="ws-btn es-primary" onClick={() => { const next = confirm; setConfirm(null); setPreview(null); commit({ values: next, brush: {} }) }}>붓질 지우고 바꾸기</button>
    </div>
  </section></div> : null

  // ── right column: the 16 pieces and the values ──
  const sheetCell = 36
  const sheet = urls ? <div className="es-sheet" role="group" aria-label="16조각" style={{ width: sheetCell * 4, height: sheetCell * (quarter ? 2 : 4) }}>
    {urls.map((url, m) => quarter ? <img key={m} className="es-sheet-piece" src={url} alt={`조각 ${m}`} aria-current={picked === m && view === 'piece' ? 'true' : undefined}
      style={{ left: (m % 4) * sheetCell, top: Math.floor(m / 4) * sheetCell / 2, width: sheetCell, height: sheetCell / 2 }} /> : (() => {
      const words = view === 'piece' && (m === 0 || m === 15) ? '잠김' : brushCount(brushOf(m)) ? '붓' : ''
      return <button key={m} type="button" className="es-sheet-piece" aria-pressed={picked === m && view === 'piece'} aria-label={`조각 ${m}`}
        title={`${map ? (uses[m] ? `맵에서 ${uses[m]}곳` : '안 쓰임') : ''}${words ? ` · ${words}` : ''}`}
        style={{ left: (m % 4) * sheetCell, top: Math.floor(m / 4) * sheetCell, width: sheetCell, height: sheetCell }}
        onClick={() => pickPiece(m)}>
        <img src={url} alt="" />
        {dots ? edgeAnchorPoints(m, T, values.anchor).map((at, i) => <span key={i} className="es-dot"
          style={{ left: at.x / T * sheetCell, top: at.y / T * sheetCell }} />) : null}
        {words ? <span className="es-sheet-word">{words}</span> : null}
      </button>
    })())}
  </div> : <div className="es-sheet" style={{ width: sheetCell * 4, height: sheetCell * 4 }} />
  const changedMark = (k: TileEdgeKey) => <span className="es-changed">{values[k] !== proposed[k] ? '바꿈' : ''}</span>
  const percentRow = ({ key: k, name, tip }: typeof PERCENT_ROWS[number]) => <div key={k} className="es-row">
    <span className="es-row-name" title={tip}>{name}</span>{changedMark(k)}
    <DragNumber label={name} description={tip} value={values[k]} min={0} max={100} unit="%" bar disabledWhy={lockedWhy}
      onPreview={(v) => setPreview(v === null ? null : { [k]: v })} onCommit={(v) => change({ [k]: v })} />
  </div>
  const capColor = proposed.side?.capColor ?? EDGE_SIDE_DEFAULTS.capColor
  const side = values.side ?? { cap: 0, capColor, drape: 0, brightness: 100 }
  const sideChanged = (Object.keys(EDGE_SIDE_DEFAULTS) as (keyof typeof EDGE_SIDE_DEFAULTS)[])
    .filter((key) => data?.side && side[key] !== proposed.side?.[key]).length
  const changed = shape ? edgeChangedCount(values, T) + sideChanged : 0
  const changeSide = (patch: Partial<TileEdgeSideValues>) => change({ side: { ...side, ...patch } })
  const changeEffect = (key: 'cap' | 'drape', value: number): void => {
    const previous = key === 'cap' ? 'capBeforeOff' : 'drapeBeforeOff'
    changeSide({ [key]: value, [previous]: value === 0 ? side[key] : undefined })
  }
  const sideNumber = (key: 'cap' | 'drape' | 'brightness', label: string, max: number, unit: string) =>
    <div className="es-row">
      <span className="es-row-name">{label}</span>
      <DragNumber label={label} description={SIDE_TIPS[key]} value={side[key]} min={0} max={max} unit={unit} bar={unit === '%'} disabledWhy={lockedWhy}
        onPreview={(v) => setPreview(v === null ? null : { side: { ...side, [key]: v } })}
        onCommit={(v) => key === 'brightness' ? changeSide({ brightness: v }) : changeEffect(key, v)} />
    </div>
  // A value dragged on the map has no box here; without that place on screen (조각, 밀어 보기, 고정점 숨김, 쿼터뷰) the box stays.
  const basic = <>
    {spot && dots ? null : <div className="es-row">
      <span className="es-row-name" title={ANCHOR_TIP}>고정점</span>{changedMark('anchor')}
      <DragNumber label="고정점" description={ANCHOR_TIP} value={values.anchor} min={anchorLow} max={anchorHigh} unit=" px" disabledWhy={lockedWhy}
        onPreview={(v) => setPreview(v === null ? null : { anchor: v })} onCommit={(v) => change({ anchor: v })} />
    </div>}
    {PERCENT_ROWS.map(percentRow)}
    <h2>테두리</h2>
    {spot ? null : <div className="es-row">
      <span className="es-row-name" title={LINE_TIP}>굵기</span>{changedMark('line')}
      <DragNumber label="테두리 굵기" description={LINE_TIP} value={values.line} min={0} max={2} unit=" px" disabledWhy={lockedWhy}
        onPreview={(v) => setPreview(v === null ? null : { line: v as 0 | 1 | 2 })} onCommit={(v) => change({ line: v as 0 | 1 | 2 })} />
    </div>}
    <div className="es-row">
      <span className="es-row-name" title={DARK_TIP}>진하기</span>{changedMark('dark')}
      <DragNumber label="테두리 진하기" description={DARK_TIP} value={values.dark} min={0} max={100} unit="%" bar disabledWhy={lockedWhy}
        onPreview={(v) => setPreview(v === null ? null : { dark: v })} onCommit={(v) => change({ dark: v })} />
    </div>
    <div className="es-row">
      <span className="es-row-name" title="경계 굴곡의 무늬 · 재질 그림은 그대로">무늬 {values.seed}번</span>{changedMark('seed')}
      <span className="es-row-buttons">
        <IconButton icon="mix" label="무늬 다시 섞기" disabledWhy={lockedWhy} onClick={() => change({ seed: values.seed % EDGE_SEED_MAX + 1 })} />
        <IconButton icon="undo" label="앱 제시값으로" disabledWhy={lockedWhy ?? (changed ? null : '앱 제시값 그대로')} onClick={() => change(proposed)} />
      </span>
    </div>
  </>
  const quarterLocked = lockedWhy ?? (floorThickness === undefined ? '게임 두께를 읽는 중' : null)
  const quarterNumber = (key: 'left' | 'right' | 'drop', name: string, tip: string) => {
    const drop = key === 'drop'
    return <div className="es-row">
      <span className="es-row-name" title={tip}>{name}</span>
      <DragNumber label={name} description={tip} value={quarterStyle[key]} min={0} max={drop ? 64 : 100}
        unit={drop ? ' px' : '%'} bar={!drop} disabledWhy={quarterLocked}
        onPreview={(value) => setSidesPreview(value === null ? null : { [key]: value })}
        onCommit={(value) => quarterSides.save({ [key]: value })} />
    </div>
  }
  const quarterControls = quarter && data ? <>
    <details className="es-fold" open={!floorThickness}><summary>기본 모양</summary>{basic}</details>
    <details className="es-fold" open>
      <summary>두께 · 옆면</summary>
      <div className="es-row es-game-thickness">
        <span className="es-row-name">게임 두께 <span className="tm-dim">게임 설정에서 바꿈</span></span>
        <strong>{floorThickness === undefined ? '—' : floorThickness ? `${floorThickness} px` : '두께 없음'}</strong>
      </div>
      {quarterNumber('left', '왼 옆면 밝기', '위에서 봤을 때 왼쪽 앞면의 밝기')}
      {quarterNumber('right', '오른 옆면 밝기', '위에서 봤을 때 오른쪽 앞면의 밝기')}
      <label className="es-row es-side-color">
        <span className="es-row-name">옆면 색</span>
        <select aria-label="옆면 색 출처" value={quarterStyle.color ? 'color' : 'material'} disabled={!!quarterLocked}
          onChange={(event) => quarterSides.save({ color: event.target.value === 'color' ? data.upper.color : undefined })}>
          <option value="material">위 재질 따름</option><option value="color">색 고르기</option>
        </select>
      </label>
      {quarterStyle.color ? <label className="es-row">
        <span className="es-row-name">{quarterStyle.color}</span>
        <input type="color" aria-label="옆면 색" className="es-quarter-color" value={quarterStyle.color}
          disabled={!!quarterLocked} onChange={(event) => quarterSides.save({ color: event.target.value })} />
      </label> : null}
      {dropSpot ? null : quarterNumber('drop', '덮개 내림', '위 재질을 앞면에 그대로 내리는 길이')}
      {quarterSides.loadError || quarterSides.savedError ? <div role="alert" className="es-quarter-error">
        {quarterSides.loadError || quarterSides.savedError}
        <button type="button" className="ws-btn" disabled={!!p.lockedWhy}
          onClick={() => quarterSides.loadError ? quarterSides.retryLoad() : quarterSides.save({})}>다시 시도</button>
      </div> : null}
    </details>
  </> : null
  const right = <div className="tm-right es-right">
    <h2>16조각</h2>
    {sheet}
    <p className="tm-dim">{quarter ? '쿼터뷰 · 안쪽 모양만' : view === 'piece' ? '경계 없는 두 조각은 붓 잠김' : dots ? '흰 점 = 고정점 · 맵에서 끌기 · 16조각 공통' : '16조각 공통 값'}</p>
    {quarterControls ?? (data?.side ? <>
      <details className="es-fold"><summary>기본 모양</summary>{basic}</details>
      <details className="es-fold" open>
        <summary>위 · 아래 · 옆</summary>
        <div className="seg es-direction" role="group" aria-label="경계 방향">
          {SIDE_DIRECTIONS.map((name) => <button key={name} type="button" aria-pressed={direction === name} onClick={() => setDirection(name)}>{name}</button>)}
        </div>
        {direction === '위' ? <>
          <label className="es-row"><input type="checkbox" checked={side.cap > 0} disabled={!!lockedWhy}
            onChange={(e) => changeEffect('cap', e.target.checked ? side.capBeforeOff ?? EDGE_SIDE_DEFAULTS.cap : 0)} />윗면 덮개</label>
          {side.cap > 0 ? <>
            {capSpot ? null : sideNumber('cap', '덮개 두께', EDGE_SIDE_DEPTH, ' px')}
            <label className="es-row es-side-color">덮개 출처
              <select aria-label="덮개 출처" value={side.capColor === null ? 'material' : 'color'} disabled={!!lockedWhy}
                onChange={(e) => changeSide({ capColor: e.target.value === 'material' ? null : capColor })}>
                <option value="color">{data.palette.length ? '팔레트에서 고르기' : '색 직접 고르기'}</option><option value="material">위 재질 따름</option>
              </select>
            </label>
            {side.capColor && (data.palette.length ? <label className="es-row es-side-color">
              <span className="es-color-chip" style={{ backgroundColor: side.capColor }} aria-hidden="true" />
              <select aria-label="덮개 색" value={side.capColor} disabled={!!lockedWhy}
                onChange={(e) => changeSide({ capColor: e.target.value })}>
                {[...new Set([side.capColor, ...data.palette])].map((color) => <option key={color} value={color}>{color}</option>)}
              </select>
            </label> : <input type="color" aria-label="덮개 색" value={side.capColor} disabled={!!lockedWhy}
              onChange={(e) => changeSide({ capColor: e.target.value })} />)}
          </> : null}
        </> : direction === '아래' ? <>
          <label className="es-row"><input type="checkbox" checked={side.drape > 0} disabled={!!lockedWhy}
            onChange={(e) => changeEffect('drape', e.target.checked ? side.drapeBeforeOff ?? EDGE_SIDE_DEFAULTS.drape : 0)} />밑면 드리움</label>
          {side.drape > 0 ? sideNumber('drape', '드리움 양', 100, '%') : null}
        </> : sideNumber('brightness', '옆면 밝기', 100, '%')}
      </details>
    </> : <><h2>모양 값</h2>{basic}</>)}
  </div>

  // ── handles on the map ──
  const mapDrag = (name: string, from: number, min: number, max: number, along: (dx: number, dy: number) => number, show: (value: number | null) => void, save: (value: number) => void) => {
    const at = (value: number): number => Math.max(min, Math.min(max, Math.round(value)))
    return {
      name, disabled: !!lockedWhy,
      start: () => {
        let now = from
        const done = (): void => { setHeld(null); show(null) }
        setHeld(name)
        return {
          move: (dx: number, dy: number) => { const next = at(from + along(dx, dy)); if (next !== now) { now = next; show(next) } },
          end: () => { done(); if (now !== from) save(now) },
          cancel: done
        }
      },
      nudge: (dx: number, dy: number, big: boolean) => {
        const next = at(from + Math.sign(along(dx, dy)) * (big ? 8 : 1))
        if (next !== from) save(next)
      }
    }
  }
  /** Beside the boundary at `at`: `aside` screen px along it, then `depth` screen px into the upper material. */
  const beside = (at: { x: number; y: number; dir: { x: number; y: number } }, aside: number, depth: number) =>
    ({ x: at.x * scale + Math.abs(at.dir.y) * aside - at.dir.x * depth, y: at.y * scale + Math.abs(at.dir.x) * aside - at.dir.y * depth })
  const place = ({ x, y }: { x: number; y: number }) => ({ left: x, top: y })
  const lineStep = Math.max(LINE_STEP, scale), capStep = Math.max(CAP_STEP, scale)
  const lineAt = spot && beside(spot, 24, 12 + values.line * lineStep), capAt = capSpot && beside(capSpot, -24, side.cap * capStep)
  const stem = (at: { x: number; y: number }, from: { x: number; y: number }) => <line x1={from.x} y1={from.y} x2={at.x} y2={at.y} />
  const mapHandles = spot ? <div className="es-handles" data-through={tool !== 'pick' || undefined}>
    <svg aria-hidden="true">{stem(lineAt!, beside(spot, 24, 0))}{capAt ? stem(capAt, beside(capSpot!, -24, 0)) : null}</svg>
    {dots ? <DragHandle label="고정점" value={`${values.anchor} px · ${ANCHOR_TIP}`} className="es-point" style={place({ x: spot.x * scale, y: spot.y * scale })}
      {...mapDrag('anchor', values.anchor, anchorLow, anchorHigh, (dx, dy) => (dx * spot.dir.x + dy * spot.dir.y) / scale,
        (v) => setPreview(v === null ? null : { anchor: v }), (v) => change({ anchor: v }))} /> : null}
    <DragHandle label="테두리 굵기" value={`${values.line} px · ${LINE_TIP}`} className="es-point" style={place(lineAt!)}
      {...mapDrag('line', values.line, 0, 2, (dx, dy) => -(dx * spot.dir.x + dy * spot.dir.y) / lineStep,
        (v) => setPreview(v === null ? null : { line: v as 0 | 1 | 2 }), (v) => change({ line: v as 0 | 1 | 2 }))} />
    {capAt ? <DragHandle label="덮개 두께" value={`${side.cap} px · ${SIDE_TIPS.cap}`} className="es-point" style={place(capAt)}
      {...mapDrag('cap', side.cap, 0, EDGE_SIDE_DEPTH, (_, dy) => dy / capStep,
        (v) => setPreview(v === null ? null : { side: { ...side, cap: Math.max(1, v) } }), (v) => changeEffect('cap', v))} /> : null}
  </div> : null
  const dropHandle = (perPx: number, style: React.CSSProperties) => <DragHandle label="덮개 내림" value={`${quarterStyle.drop} px · 위 재질을 앞면에 그대로 내리는 길이`} className="es-point" style={style}
    {...mapDrag('drop', quarterStyle.drop, 0, 64, (_, dy) => dy / perPx, (v) => setSidesPreview(v === null ? null : { drop: v }), (v) => quarterSides.save({ drop: v }))} disabled={!!quarterLocked} />
  const tags: HandleTag[] = [
    ...(spot && dots ? [{ key: 'anchor', label: '고정점', numbers: [{ unit: ' px', value: values.anchor, min: anchorLow, max: anchorHigh, save: (v: number) => change({ anchor: Math.round(v) }) }] }] : []),
    ...(spot ? [{ key: 'line', label: '테두리 굵기', numbers: [{ unit: ' px', value: values.line, min: 0, max: 2, save: (v: number) => change({ line: Math.round(v) as 0 | 1 | 2 }) }] }] : []),
    ...(capSpot ? [{ key: 'cap', label: '덮개 두께', numbers: [{ unit: ' px', value: side.cap, min: 0, max: EDGE_SIDE_DEPTH, save: (v: number) => changeEffect('cap', Math.round(v)) }] }] : []),
    ...(dropSpot ? [{ key: 'drop', label: '덮개 내림', numbers: [{ unit: ' px', value: quarterStyle.drop, min: 0, max: 64, save: (v: number) => quarterSides.save({ drop: Math.round(v) }) }] }] : [])
  ]
  const handleTags = <HandleTags of={key} tags={tags} first={['anchor', 'line', 'cap', 'drop']} held={held} disabled={!!(quarter ? quarterLocked : lockedWhy)} />
  /** The white dot under the pointer is the one to drag. */
  const pointAt = (event: React.PointerEvent<HTMLElement>): void => {
    if (!spot || !dots || held || event.buttons || tool !== 'pick' || !(event.target instanceof Element) || event.target.closest('[data-handle], [data-tag]')) return
    const drawing = event.currentTarget.querySelector('.tm-drawing')?.getBoundingClientRect()
    if (!drawing) return
    const at = { x: (event.clientX - drawing.left) / scale, y: (event.clientY - drawing.top) / scale }
    const near = nearestSpot(spots, at)
    if (near && near.key !== spot.key && Math.hypot(near.x - at.x, near.y - at.y) * scale <= 9) setSpotKey(near.key)
  }

  // ── canvas ──
  const after = shape?.stored ? '저장한 모양' : '앱 제시 모양'
  // W83 qmap: the painted quarter map's 밀어 보기 is 두께 0 ↔ 게임 두께, the same pieces without and with sides.
  const thicknessCompare = useMemo(() => mapPieces && floorThickness ? { pieces: mapPieces, before: '두께 0 px', after: `게임 두께 ${floorThickness} px` } : null, [mapPieces, floorThickness])
  let canvas: React.ReactNode
  if (!data || !shape || !pieces) canvas = <div className="tw-empty" role={error ? 'alert' : undefined}>{error || '경계 모양을 만드는 중'}</div>
  else if (exampleMap && view === 'map') {
    canvas = <div className="es-stage"><QuarterMapPreview map={exampleMap} tileSize={T} pieces={samplePieces ?? pieces} label={data.map ? '예시 맵 · 맵 칠하기에서 칠하면 그 맵으로' : '예시 맵'}
      floorThickness={floorThickness ?? 0} style={quarterStyle} sky={data.lower.empty ? data.lower.color : '#82d9e6'}
      over={dropSpot ? (width, height, perPx) => dropHandle(perPx, { left: `${dropSpot.x / width * 100}%`, top: `${(dropSpot.y + Math.min(quarterStyle.drop, floorThickness! + 4)) / height * 100}%` }) : undefined} />
      {handleTags}</div>
  } else if (!map || !mapShown) {
    const s = Math.max(1, Math.floor(Math.min((space.width - 64) / (4 * T), 6)))
    canvas = <div className="es-quarter" aria-label="16조각 크게">
      {urls!.map((url, m) => <img key={m} src={url} alt={`조각 ${m}`} style={{ width: T * s, height: grid.height * s }} />)}
    </div>
  } else {
    canvas = <div className="es-stage" onPointerMove={pointAt}>
      <TestMapCanvas map={map} tileSize={T} upperColor={data.upper.color} lowerColor={data.lower.color} pieces={mapPieces} pictures border
        quarter={quarter} lowerEmpty={data.lower.empty} underlay={underlay} sides={thickCompare ? { thickness: floorThickness!, style: quarterStyle } : null}
        grid={false} half={false} scale={scale} tool={view === 'map' ? (tool === 'hand' || tool === 'zoom' ? tool : 'pick') : tool === 'hand' || tool === 'zoom' ? tool : 'pick'}
        brush={1} ink={1} editable={false} scroll={scroll.current} dots={mapDots} marks={view === 'piece' ? places : undefined}
        compare={thickCompare ? (view === 'map' ? thicknessCompare : null) : wipe && straight && view === 'map' ? { pieces: straight, before: '직선 경계', after } : null}
        over={mapHandles ?? (dropSpot ? dropHandle(scale, place({ x: dropSpot.x * scale, y: (dropSpot.y + Math.min(quarterStyle.drop, floorThickness! + 4)) * scale })) : undefined)}
        onPickPlace={(place) => pickPiece(testMapPiece(map, place.x, place.y))}
        onScroll={(left, top) => { scroll.current = { left, top }; remember({ left, top }) }}
        onStroke={() => undefined}
        onZoomArea={(area) => { if (area) setZoomTo('area', area); else setZoomTo(typeof zoom === 'number' ? (zoom === 4 ? 4 : zoom * 2 as 2 | 4) : 1) }}
        onArea={(width, height) => setSpace((now) => now.width === width && now.height === height ? now : { width, height })} />
      {view === 'map' && !wipe && !thickCompare ? <span className="tm-tag tm-tag-right" data-avoid="">{after}</span> : null}
      {view === 'piece' && picked !== null ? <span className="tm-tag tm-tag-left">쓰인 자리 {places.length}곳 · {quarter ? '쿼터뷰는 안쪽 모양만 · 붓 없음' : brushing ? '칠하는 대로 보임' : '붓을 골라 칠하기'}</span> : null}
      {view === 'map' ? handleTags : null}
      {workWindow}
      {confirmWindow}
    </div>
  }

  const brushTools = [
    { id: 'upper', icon: 'brush' as const, label: `${upperName} 쪽 붓`, pressed: tool === 'upper', disabledWhy: brushWhy, run: () => setTool('upper') },
    { id: 'lower', icon: 'pencil' as const, label: `${lowerName} 쪽 붓`, pressed: tool === 'lower', disabledWhy: brushWhy, run: () => setTool('lower') },
    { id: 'erase', icon: 'eraser' as const, label: '붓질 지우개 · 앱이 만든 모양으로', pressed: tool === 'erase', disabledWhy: brushWhy, run: () => setTool('erase') }
  ]
  const viewTools = [
    { id: 'pick', icon: 'cursor' as const, label: '조각 고르기 · 자리를 누름', pressed: tool === 'pick', run: () => setTool('pick') },
    { id: 'hand', icon: 'hand' as const, label: '손 · 끌어 옮기기', pressed: tool === 'hand', run: () => setTool('hand') },
    { id: 'zoom', icon: 'zoom_in' as const, label: '확대 · 끌면 그 영역 맞춰 보기', pressed: tool === 'zoom', run: () => setTool('zoom') },
    { id: 'fit', icon: 'fit' as const, label: '맞춰 보기', pressed: zoom === 'fit', run: () => setZoomTo('fit') }
  ]

  const state = saveFailed ? '저장 못 함 · 다시 시도' : saving ? '저장하는 중' : confirm ? '고정점 바꾸는 중'
    : view === 'piece' && picked !== null ? (boundless ? '고른 조각 · 잠김' : pickedBrush ? '고른 조각 · 붓 고침' : '고른 조각')
    : changed ? `고친 값 ${changed}` : brushed.length ? `붓 고친 조각 ${brushed.length}` : after
  const retry: WorkspaceCommand | null = saveFailed ? { id: 'retry', label: '다시 시도', run: retrySave, disabledWhy: saving ? '저장하는 중' : null } : null
  // W85: going on with the 앱 제시 모양 keeps it as the shape, so the step is 끝 like one whose values were changed.
  const next: WorkspaceCommand | null = p.next && shape && !shape.stored && !lockedWhy
    ? { ...p.next, run: () => { apply({ ...shape, stored: true }); p.next!.run() } } : p.next
  return <WorkspaceFrame root={root} crumbs={[{ label: '라이브러리', onClick: p.onLibrary }, { label: p.name }]}
    task="경계 모양" tasks={p.tasks}
    state={state}
    next={retry ?? next}
    editMenu={[{ id: 'reset', label: '앱 제시값으로', run: () => change(proposed), disabledWhy: lockedWhy ?? (changed ? null : '앱 제시값 그대로') },
      { id: 'reseed', label: '무늬 다시 섞기', run: () => change({ seed: values.seed % EDGE_SEED_MAX + 1 }), disabledWhy: lockedWhy }]}
    viewMenu={mapShown ? (['fit', 1, 2, 4] as const).map((value) => ({ id: `zoom-${value}`, label: ZOOM_LABELS[value], on: zoom === value, run: () => setZoomTo(value) })) : []}
    bar={<div className="tm-bar">
      {mapShown || exampleMap ? <span className="tm-mode" role="group" aria-label="경계 모양 보기">
        {(['map', 'piece'] as const).map((value) => <button key={value} type="button" aria-pressed={view === value}
          onClick={() => quarter && !paintedQuarter ? setView(value) : goView(value)}>{value === 'map' ? '맵' : '조각'}</button>)}
      </span> : null}
      {view === 'piece' && !quarter ? <select className="ws-btn" aria-label="붓 크기" value={brushSize} onChange={(event) => setBrushSize(Number(event.target.value))}>
        {[1, 2, 3].map((n) => <option key={n} value={n}>붓 {n} px</option>)}
      </select> : null}
      <span className="tm-sep" />
      {underPicker}
      {view === 'map' && map && !quarter ? <IconButton icon="slide" label="밀어 보기 · 직선 경계와" toggle={wipe} onClick={() => setWipe(!wipe)} /> : null}
      {view === 'map' || quarter ? <IconButton icon="image" label="그림 입혀 보기" toggle={pictures} disabledWhy={paints ? null : '재질 그림을 읽는 중'} onClick={() => setPictures(!pictures)} /> : null}
      {!quarter ? <IconButton icon="anchor" label="고정점 보기" toggle={dots} onClick={() => setDots(!dots)} /> : null}
      {mapShown ? <><span className="tm-sep" />
        <select className="ws-btn" aria-label="배율" value={zoom === 'area' ? 'area' : String(zoom)}
          onChange={(event) => { const v = event.target.value; if (v !== 'area') setZoomTo(v === 'fit' ? 'fit' : Number(v) as 1 | 2 | 4) }}>
          {(['fit', 1, 2, 4] as const).map((value) => <option key={value} value={String(value)}>{ZOOM_LABELS[value]}</option>)}
          {zoom === 'area' ? <option value="area">고른 영역</option> : null}
        </select></> : null}
    </div>}
    tools={mapShown ? <>{view === 'piece' ? <><ToolGroup tools={brushTools} /><ToolSep />{!quarter ? <DesignReferenceButton control={reference} /> : null}</> : null}<ToolGroup tools={viewTools} /></> : null}
    right="wide"
    palette={<>
      {saveFailed && <SaveRecovery reason={saveFailed} busy={saving || !!p.lockedWhy} resolve={resolveSave} />}
      {right}
    </>}
    canvas={canvas}
    checks={null}
    undo={{ id: 'undo', label: '되돌리기', key: '⌘Z', disabledWhy: lockedWhy ?? (history.undo.length ? null : '되돌릴 바꿈 없음'), run: () => step('undo') }}
    redo={{ id: 'redo', label: '다시 하기', key: '⇧⌘Z', disabledWhy: lockedWhy ?? (history.redo.length ? null : '다시 할 바꿈 없음'), run: () => step('redo') }}
    note={saveFailed || error || (view === 'piece' && !quarter ? brushing ? '끌어 칠한 한 번 = 되돌리기 한 번' : '붓을 고르면 칠할 수 있습니다.' : changed || brushed.length ? '값 하나 바꿈 = 되돌리기 한 번' : '앱이 만든 모양 · AI 실행 없음')}
    info={exampleMap && view === 'map' ? `예시 맵 · ${exampleMap.cols} × ${exampleMap.rows}칸`
      : map && mapShown ? `${map.cols} × ${map.rows}칸 · ${Number(scale.toFixed(2))}배${quarter ? ' · 쿼터뷰' : view === 'piece' && picked !== null ? ` · 작업 창 ${winScale}배` : ''}` : `조각 ${T} × ${grid.height} px`} />
}

