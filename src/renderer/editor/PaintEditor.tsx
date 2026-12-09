import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import type { PaintChange, PaintLayerSettings, PaintPoint, PaintRect, PaintTile, PaintTileChange } from '../../shared/paint'
import { PAINT_EDITOR_STAGE, type PaintComparison, type PaintEditorTarget, type PaintEditorView } from '../../shared/paintEditor'
import type { StageView } from '../../shared/stages'
import { StepChips } from '../common/StepChips'
import { useAssetRuns } from '../common/TopBar'
import { PaintRedraw, useRedrawResult } from './PaintRedraw'
import { Single, Slider } from '../stage/Picture'
import { useFocusCount } from '../useFocus'
import { clamp, DragHandle } from '../scene/DragHandle'
import { EditorHeader, ToggleButton } from './Editor'
import type { MethodEditorProps } from './methodEditors'
import {
  alphaBounds, applyMask, binary, changedTiles, context, drawTiles, LAYER_LIMIT, rasterize, selectionShape, stroke, surface,
  transformed, transformSource, type TileImages, type TransformValues
} from './paintRaster'
import './editor.css'
import './paintEditor.css'
import '../scene/sceneEditor.css'

const TOOLS = {
  brush: '붓', eraser: '지우개', rectangle: '사각형 선택', lasso: '자유 선택', transform: '이동·변형',
  mask: '마스크 붓', unmask: '마스크 지움', pan: '화면 이동'
} as const
type Tool = keyof typeof TOOLS
/** Icons drawn like the pixel editor's tool rail (20×20, stroke only). */
const TOOL_ICONS: Record<Tool, string> = {
  brush: 'M4 16 C6 16 7 14.5 7 13 L14 4 L16 6 L8.5 13.5 C8.5 15 6.5 17 4 16 Z',
  eraser: 'M8.5 16 L3.5 11 L11 3.5 L16.5 9 L9.5 16 Z M7 7.5 L12.5 13 M9.5 16 H17',
  rectangle: 'M4 4 H7 M10 4 H13 M16 4 V7 M16 10 V13 M16 16 H13 M10 16 H7 M4 16 V13 M4 10 V7',
  lasso: 'M10 4 C15 4 17 7 16 9.5 C15 12.5 10 12.5 7 11.5 C4 10.5 3 8 5 6 C6 4.6 8 4 10 4 M7 11.5 C6 13.5 7 16 9 16',
  transform: 'M10 3 V17 M3 10 H17 M8 5 L10 3 L12 5 M8 15 L10 17 L12 15 M5 8 L3 10 L5 12 M15 8 L17 10 L15 12',
  mask: 'M3.5 15.5 C5.5 15.5 6.5 14 6.5 12.5 L12 5 L14 7 L8 12.5 C8 14 6 16.5 3.5 15.5 Z M12 12 H17 V17 H12 Z',
  unmask: 'M7.5 15 L3 10.5 L9.5 4 L14 8.5 L8.5 15 Z M6 7.5 L10.5 12 M12 12 H17 V17 H12 Z',
  pan: 'M7 10 V5.5 a1.2 1.2 0 0 1 2.4 0 V9 V4.5 a1.2 1.2 0 0 1 2.4 0 V9 V5.5 a1.2 1.2 0 0 1 2.4 0 V11 C14.2 15 12.2 17 9.6 17 C7.2 17 5.6 15.6 4.6 13.2 L3.8 11.2 a1.2 1.2 0 0 1 2.2 -1 L7 11'
}
const INITIAL: TransformValues = { dx: 0, dy: 0, degrees: 0, scale: 1 }

type Gesture =
  | { kind: 'pan'; origin: PaintPoint; initial: PaintPoint }
  | { kind: 'transform'; origin: PaintPoint; initial: TransformValues }
  | { kind: 'rectangle' | 'lasso'; points: PaintPoint[]; area: HTMLCanvasElement }
  | { kind: 'brush' | 'eraser' | 'mask' | 'unmask'; last: PaintPoint; coverage: HTMLCanvasElement; base: HTMLCanvasElement; result: HTMLCanvasElement; selection: HTMLCanvasElement | null }

type Loaded = { view: PaintEditorView; images: TileImages }
type DraftEditorProps = Omit<MethodEditorProps, 'target'> & { target: PaintEditorTarget }

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function load(target: PaintEditorTarget, view: PaintEditorView, prior: TileImages): Promise<Loaded> {
  const doc = view.document
  const hashes = [...new Set([...doc.layers.flatMap((layer) => layer.tiles), ...(doc.selection ?? []), ...(doc.redrawMask?.tiles ?? [])].map((tile) => tile.png.hash))]
  const images = new Map<string, ImageBitmap>()
  const missing = hashes.filter((hash) => {
    const bitmap = prior.get(hash)
    if (bitmap) images.set(hash, bitmap)
    return !bitmap
  })
  try {
    for (let idx = 0; idx < missing.length; idx += 32) {
      const result = await window.aixelPaintEditor.readTiles(target, view.hash, missing.slice(idx, idx + 32))
      if (!result.ok) throw new Error(result.error)
      for (const [hash, png] of Object.entries(result.value)) {
        images.set(hash, await createImageBitmap(new Blob([png], { type: 'image/png' }), { colorSpaceConversion: 'none' }))
      }
    }
    return { view, images }
  } catch (error) {
    for (const [hash, image] of images) if (!prior.has(hash)) image.close()
    throw error
  }
}

function tileKey({ x, y }: PaintPoint): string { return `${x},${y}` }

function withUpdatedTiles(before: PaintTile[], updates: PaintTileChange[]): PaintTile[] {
  const tiles = new Map(before.map((tile) => [tileKey(tile), tile]))
  for (const { x, y, after } of updates) {
    if (after) tiles.set(tileKey({ x, y }), { x, y, png: after })
    else tiles.delete(tileKey({ x, y }))
  }
  return [...tiles.values()].sort((a, b) => a.y - b.y || a.x - b.x)
}

function onCanvas(rect: PaintRect, width: number, height: number): PaintRect {
  const x = Math.max(0, rect.x)
  const y = Math.max(0, rect.y)
  return {
    x, y, width: Math.min(width, rect.x + rect.width) - x,
    height: Math.min(height, rect.y + rect.height) - y
  }
}

export function PaintEditor(props: MethodEditorProps): React.JSX.Element {
  const { root, assetId, stageId } = props.target
  const target = useMemo((): PaintEditorTarget => ({ root, assetId, stageId: PAINT_EDITOR_STAGE }), [root, assetId])
  if (stageId !== PAINT_EDITOR_STAGE) return <div className="ed-open-note"><button type="button" className="btn" onClick={props.onBack}>라이브러리</button><p>02 다듬기에서 편집기를 열어 주세요.</p></div>
  return <DraftEditor key={assetId} {...props} target={target} />
}

function DraftEditor({ target, onBack, onStage }: DraftEditorProps): React.JSX.Element {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const loadedRef = useRef<Loaded | null>(null)
  const reading = useRef(0)
  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [activeId, setActiveId] = useState('')
  const [tool, setTool] = useState<Tool>('brush')
  const [color, setColor] = useState('#ff9159')
  const [size, setSize] = useState(16)
  const [opacity, setOpacity] = useState(100)
  const [zoom, setZoom] = useState(1)
  const [zoomWhy, setZoomWhy] = useState<string | null>(null)
  const [pan, setPan] = useState<PaintPoint>({ x: 0, y: 0 })
  const [workspace, setWorkspace] = useState({ width: 1, height: 1 })
  const [position, setPosition] = useState<PaintPoint | null>(null)
  const [values, setValues] = useState(INITIAL)
  const [transformLimit, setTransformLimit] = useState<string | null>(null)
  const [selectionPreview, setSelectionPreview] = useState<HTMLCanvasElement | null>(null)
  const [compare, setCompare] = useState(false)
  const [comparison, setComparison] = useState<PaintComparison | null>(null)
  const [baseline, setBaseline] = useState(0)
  const [showMask, setShowMask] = useState(true)
  const [showResult, setShowResult] = useState<string | null>(null)
  const [overlap, setOverlap] = useState(false)
  const [stage, setStage] = useState<StageView | null>(null)
  const [revision, redraw] = useState(0)
  const drawing = useRef<Gesture | null>(null)
  const transformStart = useRef(INITIAL)
  const display = useRef<HTMLCanvasElement>(null)
  const workspaceRef = useRef<HTMLDivElement>(null)
  const view = loaded?.view
  const doc = view?.document
  const layer = doc?.layers.find(({ id }) => id === activeId) ?? doc?.layers.at(-1)
  const focus = useFocusCount()
  const runs = useAssetRuns(target.root, target.assetId).filter((run) => run.target.stageId === target.stageId)
  const run = runs.find((item) => item.state === 'queued' || item.state === 'running' || item.decision === 'waiting') ?? runs[0]
  const waitingId = run?.state === 'done' && run.decision === 'waiting' ? run.runId : null
  const resultRead = useRedrawResult(waitingId, view?.hash ?? null)
  const result = resultRead?.result ?? null
  const comparingRun = showResult !== null && showResult === waitingId

  const publish = useCallback(async (snapshot?: PaintEditorView): Promise<void> => {
    const read = ++reading.current
    const answer = snapshot ? { ok: true as const, value: snapshot } : await window.aixelPaintEditor.open(target)
    if (read !== reading.current) return
    if (!answer.ok) throw new Error(answer.error)
    const prior = loadedRef.current?.images ?? new Map<string, ImageBitmap>()
    const next = await load(target, answer.value, prior)
    if (read !== reading.current) {
      for (const [key, image] of next.images) if (!prior.has(key)) image.close()
      return
    }
    for (const [key, image] of prior) if (!next.images.has(key)) image.close()
    loadedRef.current = next
    setLoaded(next)
  }, [target])

  const refresh = useCallback(() => {
    if (busyRef.current || drawing.current) return
    void publish().catch((e: unknown) => setError(message(e)))
  }, [publish])

  useEffect(() => {
    refresh()
    return () => { reading.current++ }
  }, [focus, refresh])

  useEffect(() => {
    return window.aixelStages.onStageChanged((changed) => {
      if (changed.assetId !== target.assetId || changed.def.id !== target.stageId) return
      setStage(changed)
      refresh()
    })
  }, [target, refresh])

  // The stage view says whether this draft can be confirmed (the same confirmWhy as the stage screen).
  const seenHash = loaded?.view.hash ?? null
  useEffect(() => {
    if (!seenHash) return
    let live = true
    void window.aixelStages.openStage(target).then((result) => {
      if (live && result.stage) setStage(result.stage)
    })
    return () => { live = false }
  }, [target, seenHash])

  useEffect(() => () => {
    for (const image of loadedRef.current?.images.values() ?? []) image.close()
    loadedRef.current = null
  }, [])

  useLayoutEffect(() => {
    const box = workspaceRef.current
    if (!box) return
    const observer = new ResizeObserver(([entry]) => setWorkspace({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(box)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!compare || !view) return
    let active = true
    void window.aixelPaintEditor.compare(target, view.hash).then((result) => {
      if (!active) return
      if (result.ok) setComparison(result.value)
      else setError(result.error)
    }).catch((e: unknown) => { if (active) setError(message(e)) })
    return () => { active = false }
  }, [target, compare, view])

  const selected = useMemo(() => doc && loaded && doc.selection !== null ? rasterize(doc.canvas, doc.selection, loaded.images) : null, [doc, loaded])
  const maskBounds = useMemo(() => {
    if (!doc || !loaded || !doc.redrawMask) return null
    const mask = rasterize(doc.canvas, doc.redrawMask.tiles, loaded.images)
    if (selected) applyMask(mask, selected, 'destination-in')
    return alphaBounds(mask)
  }, [doc, loaded, selected])
  const maskWhy = !loaded ? '작업본을 읽는 중입니다.' : !doc?.redrawMask ? '마스크 붓으로 다시 그릴 곳을 표시해 주세요.' :
    !maskBounds ? '마스크와 선택이 겹치는 곳이 없습니다.' : null
  const pad = maskBounds ? Math.max(32, Math.ceil(Math.max(maskBounds.width, maskBounds.height) / 4)) : 0
  const sourceBounds = doc && maskBounds ? onCanvas({
    x: maskBounds.x - pad, y: maskBounds.y - pad, width: maskBounds.width + 2 * pad, height: maskBounds.height + 2 * pad
  }, doc.canvas.width, doc.canvas.height) : null
  const transformBase = useMemo(() => tool === 'transform' && loaded && doc && layer?.visible ?
    transformSource(rasterize(doc.canvas, layer.tiles, loaded.images), selected) : null, [tool, doc, layer, loaded, selected])
  const transforming = values.dx !== 0 || values.dy !== 0 || values.degrees !== 0 || values.scale !== 1
  const transformWhy = !Object.values(values).every(Number.isFinite) || values.scale < 0.01 || values.scale > 4 ||
    doc && (Math.abs(values.dx) > doc.canvas.width || Math.abs(values.dy) > doc.canvas.height) ?
    '이동은 캔버스 크기 이내, 배율은 1–400%에서 멈춥니다.' : null
  const preview = useMemo(() => transforming && transformBase && !transformWhy ? transformed(transformBase, values) : null,
    [transformBase, transforming, transformWhy, values])

  useLayoutEffect(() => {
    if (!display.current || !loaded || !doc || !layer) return
    const ctx = context(display.current)
    const { width, height } = doc.canvas
    const gesture = drawing.current
    ctx.clearRect(0, 0, width, height)
    for (const row of doc.layers) {
      if (!row.visible) continue
      ctx.globalAlpha = row.opacity / 255
      if (row.id === layer.id && gesture && (gesture.kind === 'brush' || gesture.kind === 'eraser')) ctx.drawImage(gesture.result, 0, 0)
      else if (row.id === layer.id && preview) ctx.drawImage(preview.result, 0, 0)
      else drawTiles(ctx, row.tiles, loaded.images)
    }
    ctx.globalAlpha = 1
    const tint = (area: HTMLCanvasElement, color: string) => {
      const overlay = surface(doc.canvas)
      const mask = context(overlay)
      mask.drawImage(area, 0, 0)
      mask.globalCompositeOperation = 'source-in'
      mask.fillStyle = color
      mask.fillRect(0, 0, width, height)
      ctx.drawImage(overlay, 0, 0)
    }
    const selection = gesture && (gesture.kind === 'rectangle' || gesture.kind === 'lasso') ? gesture.area :
      selectionPreview ?? preview?.selected ?? selected
    if (selection) tint(selection, '#30bfff55')
    if (showMask || gesture && (gesture.kind === 'mask' || gesture.kind === 'unmask')) {
      const mask = gesture && (gesture.kind === 'mask' || gesture.kind === 'unmask') ? gesture.result :
        doc.redrawMask ? rasterize(doc.canvas, doc.redrawMask.tiles, loaded.images) : null
      if (mask) tint(mask, '#ef477690')
    }
    ctx.fillStyle = '#ff693d'
    for (const mark of [...loaded.view.checks.flatMap(({ marks }) => marks), ...(preview?.clipped ?? [])]) {
      ctx.fillRect(mark.x, mark.y, mark.width, mark.height)
    }
  }, [loaded, doc, layer, preview, selected, selectionPreview, showMask, revision, compare, comparingRun])

  async function perform(operation: () => Promise<void>) {
    if (busyRef.current || drawing.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (e) {
      setError(message(e))
      try { await publish() } catch { /* Keep the action's error visible. */ }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function edit(reason: string, snapshot: PaintEditorView, changes: PaintChange[]) {
    if (!changes.length) return
    const result = await window.aixelPaintEditor.act(target, { type: 'edit', reason, hash: snapshot.hash, changes })
    if (!result.ok) throw new Error(result.error)
    await publish(result.value)
  }

  async function tilesFor(next: HTMLCanvasElement, before: PaintTile[], source: Loaded, layerId?: string): Promise<PaintTileChange[]> {
    const tiles = await changedTiles(next, before, source.images)
    if (!tiles.length) return []
    const result = await window.aixelPaintEditor.putTiles({ target, baseHash: source.view.hash, tiles, layerId })
    if (!result.ok) throw new Error(result.error)
    const originals = new Map(before.map((tile) => [tileKey(tile), tile.png]))
    return result.value.tiles.flatMap(({ x, y, png: after }) => {
      const before = originals.get(tileKey({ x, y })) ?? null
      return before?.hash === after?.hash ? [] : [{ x, y, before, after }]
    })
  }

  const chooseTool = (next: Tool) => {
    if (drawing.current) return
    setTool(next)
    setValues(INITIAL)
    setTransformLimit(null)
    setSelectionPreview(null)
    if (next === 'mask' || next === 'unmask') setShowMask(true)
  }
  const history = async (type: 'undo' | 'redo') => {
    if (!view) return
    const id = type === 'undo' ? view.undoId : view.redoId
    if (!id) return
    await perform(async () => {
      const result = await window.aixelPaintEditor.act(target, { type, hash: view.hash, id })
      if (!result.ok) throw new Error(result.error)
      setValues(INITIAL)
      setSelectionPreview(null)
      await publish(result.value)
    })
  }

  function key(event: React.KeyboardEvent) {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z' || /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName)) return
    event.preventDefault()
    void history(event.shiftKey ? 'redo' : 'undo')
  }

  function point(event: PointerEvent<HTMLCanvasElement>): PaintPoint {
    const bounds = event.currentTarget.getBoundingClientRect()
    return { x: (event.clientX - bounds.left) * event.currentTarget.width / bounds.width,
      y: (event.clientY - bounds.top) * event.currentTarget.height / bounds.height }
  }

  function renderStroke(gesture: Extract<Gesture, { coverage: HTMLCanvasElement }>, next: PaintPoint) {
    stroke(context(gesture.coverage), gesture.last, next, size, '#fff')
    gesture.last = next
    const ctx = context(gesture.result)
    ctx.clearRect(0, 0, gesture.result.width, gesture.result.height)
    ctx.drawImage(gesture.base, 0, 0)
    const painted = surface(gesture.result)
    const ink = context(painted)
    ink.drawImage(gesture.coverage, 0, 0)
    if (gesture.selection) applyMask(painted, gesture.selection, 'destination-in')
    if (gesture.kind === 'brush') {
      ink.globalCompositeOperation = 'source-in'
      ink.fillStyle = color
      ink.fillRect(0, 0, painted.width, painted.height)
    }
    ctx.save()
    ctx.globalAlpha = gesture.kind === 'brush' || gesture.kind === 'eraser' ? opacity / 100 : 1
    ctx.globalCompositeOperation = gesture.kind === 'eraser' || gesture.kind === 'unmask' ? 'destination-out' : 'source-over'
    ctx.drawImage(painted, 0, 0)
    ctx.restore()
  }

  const wrongMask = !!(doc?.redrawMask && doc.redrawMask.layerId !== layer?.id)
  const emptySelection = doc?.selection?.length === 0
  const toolWhy = !doc || !layer ? '작업본을 불러오는 중입니다.' :
    (tool === 'mask' || tool === 'unmask') && wrongMask ? '마스크가 다른 레이어에 있습니다. 그 레이어를 고르거나 마스크를 지워 주세요.' :
      ['brush', 'eraser', 'mask', 'unmask', 'transform'].includes(tool) && !layer.visible ? '고른 레이어가 숨겨져 있습니다. 레이어를 표시해 주세요.' :
        ['brush', 'eraser', 'transform'].includes(tool) && emptySelection ? '선택한 곳이 없습니다. 선택을 해제하거나 새로 그려 주세요.' : null

  function begin(event: PointerEvent<HTMLCanvasElement>) {
    if (!doc || !layer || !loaded || busyRef.current || drawing.current || (event.button !== 0 && event.button !== 1)) return
    if (toolWhy && event.button !== 1) return
    const at = point(event)
    const origin = { x: event.clientX, y: event.clientY }
    if (tool === 'pan' || event.button === 1) drawing.current = { kind: 'pan', origin, initial: pan }
    else if (tool === 'transform') drawing.current = { kind: 'transform', origin, initial: values }
    else if (tool === 'rectangle' || tool === 'lasso') {
      const area = surface(doc.canvas)
      selectionShape(context(area), [at], tool === 'lasso')
      drawing.current = { kind: tool, points: [at], area }
    } else {
      const mask = tool === 'mask' || tool === 'unmask'
      const gesture = {
        kind: tool, last: at, coverage: surface(doc.canvas), result: surface(doc.canvas),
        base: rasterize(doc.canvas, mask ? doc.redrawMask?.tiles ?? [] : layer.tiles, loaded.images),
        selection: mask ? null : selected
      }
      renderStroke(gesture, at)
      drawing.current = gesture
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    redraw((n) => n + 1)
  }

  const fit = doc ? Math.min((workspace.width - 36) / doc.canvas.width, (workspace.height - 36) / doc.canvas.height, 4) : 1
  const scale = Math.max(0.01, fit) * zoom
  function move(event: PointerEvent<HTMLCanvasElement>) {
    const at = point(event)
    setPosition({ x: Math.floor(at.x), y: Math.floor(at.y) })
    const gesture = drawing.current
    if (!gesture) return
    if ('origin' in gesture) {
      const x = event.clientX - gesture.origin.x
      const y = event.clientY - gesture.origin.y
      if (gesture.kind === 'pan') setPan({ x: gesture.initial.x + x, y: gesture.initial.y + y })
      else if (doc) {
        const dx = gesture.initial.dx + Math.round(x / scale)
        const dy = gesture.initial.dy + Math.round(y / scale)
        setTransformLimit(Math.abs(dx) > doc.canvas.width || Math.abs(dy) > doc.canvas.height ? '이동은 캔버스 크기에서 멈춥니다.' : null)
        setValues((now) => ({ ...now, dx: Math.max(-doc.canvas.width, Math.min(doc.canvas.width, dx)), dy: Math.max(-doc.canvas.height, Math.min(doc.canvas.height, dy)) }))
      }
      return
    }
    if ('points' in gesture) {
      gesture.points.push(at)
      selectionShape(context(gesture.area), gesture.points, gesture.kind === 'lasso')
    } else renderStroke(gesture, at)
    redraw((n) => n + 1)
  }

  function end(event: PointerEvent<HTMLCanvasElement>, cancelled = false) {
    const gesture = drawing.current
    if (!gesture || !doc || !layer || !loaded) return
    if (!cancelled && !('origin' in gesture)) move(event)
    drawing.current = null
    redraw((n) => n + 1)
    if (gesture.kind === 'transform') {
      if (cancelled) { setValues(gesture.initial); setTransformLimit(null); return }
      const dx = clamp(gesture.initial.dx + Math.round((event.clientX - gesture.origin.x) / scale), -doc.canvas.width, doc.canvas.width)
      const dy = clamp(gesture.initial.dy + Math.round((event.clientY - gesture.origin.y) / scale), -doc.canvas.height, doc.canvas.height)
      if (dx !== gesture.initial.dx || dy !== gesture.initial.dy) finishTransform({ ...gesture.initial, dx, dy })
      return
    }
    if (cancelled || 'origin' in gesture) return
    if ('points' in gesture) {
      binary(gesture.area)
      setSelectionPreview(gesture.area)
      return
    }
    void perform(async () => {
      if (gesture.kind === 'mask' || gesture.kind === 'unmask') {
        binary(gesture.result)
        const originals = doc.redrawMask?.tiles ?? []
        const updates = await tilesFor(gesture.result, originals, loaded)
        if (!updates.length) return
        const tiles = withUpdatedTiles(originals, updates)
        return edit(TOOLS[gesture.kind], loaded.view, [{ type: 'paint-redraw-mask', before: doc.redrawMask,
          after: tiles.length ? { layerId: layer.id, tiles } : null }])
      }
      const tiles = await tilesFor(gesture.result, layer.tiles, loaded, layer.id)
      if (tiles.length) await edit(TOOLS[gesture.kind], loaded.view, [{ type: 'paint-tiles', layerId: layer.id, operation: gesture.kind, tiles }])
    })
  }

  async function saveSelection() {
    if (!selectionPreview || !loaded || !doc) return
    await perform(async () => {
      const start = doc.selection ?? []
      const tiles = withUpdatedTiles(start, await tilesFor(selectionPreview, start, loaded))
      if (JSON.stringify(doc.selection) !== JSON.stringify(tiles)) {
        await edit(TOOLS[tool], loaded.view, [{ type: 'paint-selection', before: doc.selection, after: tiles }])
      }
      setSelectionPreview(null)
    })
  }

  function finishTransform(next: TransformValues) {
    setValues(next)
    if (next.dx || next.dy || next.degrees || next.scale !== 1) void saveTransform(next)
  }

  async function saveTransform(next: TransformValues) {
    if (!loaded || !doc || !layer || !transformBase) return
    const preview = transformed(transformBase, next)
    if (!preview || preview.clipped.length) return
    await perform(async () => {
      const tiles = await tilesFor(preview.result, layer.tiles, loaded, layer.id)
      const changes: PaintChange[] = []
      if (tiles.length) changes.push({ type: 'paint-tiles', layerId: layer.id, operation: 'transform', source: preview.source,
        destination: onCanvas(preview.destination, doc.canvas.width, doc.canvas.height), tiles })
      if (preview.selected && doc.selection) {
        const shifted = await tilesFor(preview.selected, doc.selection, loaded)
        if (shifted.length) changes.push({ type: 'paint-selection', before: doc.selection, after: withUpdatedTiles(doc.selection, shifted) })
      }
      await edit('이동·변형', loaded.view, changes)
      setValues(INITIAL)
    })
  }

  async function layerSettings(patch: Partial<PaintLayerSettings>, shift = 0) {
    if (!view || !doc || !layer) return
    const before = doc.layers.map(({ tiles: _tiles, ...settings }) => settings)
    const index = before.findIndex(({ id }) => id === layer.id)
    const after = [...before]
    after.splice(index, 1)
    after.splice(index + shift, 0, { ...before[index], ...patch })
    if (JSON.stringify(before) === JSON.stringify(after)) return
    await perform(() => edit(shift ? '레이어 순서 바꿈' : '레이어 설정 변경', view, [{ type: 'paint-layers', before, after }]))
  }

  const layerIndex = layer && doc ? doc.layers.indexOf(layer) : -1
  const addWhy = busy ? '작업본 저장 중입니다.' : !doc ? '작업본을 읽는 중입니다.' :
    doc.layers.length >= LAYER_LIMIT ? `레이어는 ${LAYER_LIMIT}개까지 넣을 수 있습니다.` : null
  const removeWhy = busy ? '작업본 저장 중입니다.' : !doc ? '작업본을 읽는 중입니다.' :
    doc.layers.length <= 1 ? '마지막 레이어는 삭제할 수 없습니다.' : null
  const orderWhy = busy ? '작업본 저장 중입니다.' : doc?.layers.length === 1 ? '레이어가 하나라 순서를 바꿀 수 없습니다.' :
    layerIndex === (doc?.layers.length ?? 0) - 1 ? '맨 앞 레이어입니다.' : layerIndex === 0 ? '맨 뒤 레이어입니다.' : null
  const applyWhy = busy ? '작업본 저장 중입니다.' : toolWhy ?? transformWhy ?? (
    preview?.clipped.length ? '그림이 캔버스 밖에서 잘립니다. 표시한 가장자리 안으로 옮겨 주세요.' :
      !preview ? '그림이나 변형 손잡이를 끌어 주세요.' : null)
  const undoWhy = busy ? '작업본 저장 중' : !view?.undoId ? '되돌릴 편집 없음' : null
  const redoWhy = busy ? '작업본 저장 중' : !view?.redoId ? '다시 할 편집 없음' : null
  const selectWhy = busy ? '작업본 저장 중입니다.' : selectionPreview ? '「선택 적용」을 누르면 그린 영역을 선택합니다.' : '캔버스에서 영역을 그려 주세요.'
  const clearWhy = busy ? '작업본 저장 중입니다.' : doc?.selection === null ? '선택한 영역이 없습니다.' : ''
  const maskClearWhy = busy ? '작업본 저장 중입니다.' : !doc?.redrawMask ? '지울 마스크가 없습니다.' : ''
  const before = comparison?.before[baseline] ?? comparison?.before[0]
  const runWords = !run ? '' : run.state === 'queued' ? 'AI 대기 중' : run.state === 'running' ? 'AI 실행 중' :
    waitingId ? 'AI 결과 대기 중' : run.state === 'failed' ? 'AI 실행 실패' : ''
  const versionWords = view?.version ? `확정한 판 v${view.version}` : '확정한 판 없음'
  const confirmWhy = busy ? '작업본 저장 중입니다.' : !view || !stage ? '단계 상태를 읽는 중입니다.' :
    stage.draft?.documentHash !== view.hash ? '단계 상태를 다시 읽는 중입니다.' :
      stage.confirmReason ? '단계 화면에서 까닭을 적고 확정해 주세요.' : stage.confirmWhy
  const confirm = async (): Promise<void> => {
    if (confirmWhy || !view) return
    await perform(async () => {
      const result = await window.aixelStages.confirmStage(target, view.hash)
      if (result.stage) setStage(result.stage)
      if (!result.ok) throw new Error(result.error)
      await publish()
    })
  }
  const paintFields = tool === 'brush' || tool === 'eraser' || tool === 'mask' || tool === 'unmask'

  function zoomBy(delta: number) {
    if (drawing.current) return
    const next = clamp(zoom + delta, 0.25, 4)
    setZoom(next)
    setZoomWhy(next === 0.25 || next === 4 ? '보기 크기는 ' + Math.round(next * 100) + '%에서 멈춥니다.' : null)
  }
  const box = preview?.destination ?? transformBase?.source
  const paintPosition = (x: number, y: number) => ({
    left: `calc(50% + ${pan.x + (x - (doc?.canvas.width ?? 0) / 2) * scale}px)`,
    top: `calc(50% + ${pan.y + (y - (doc?.canvas.height ?? 0) / 2) * scale}px)`
  })
  const transformHandles = box && workspace.width > 1 && <>
    <div className="pe-transform-box" aria-hidden="true" style={{ ...paintPosition(box.x, box.y), width: box.width * scale, height: box.height * scale }} />
    {(['rotation', 'scale'] as const).map((kind) => <DragHandle key={kind} className="sc-handle"
      aria-label={kind === 'rotation' ? '그림 회전' : '그림 크기 바꾸기'} disabled={busy || !!toolWhy}
      style={paintPosition(box.x + box.width * (kind === 'rotation' ? 0.5 : 1), kind === 'rotation' ? box.y - 24 / scale : box.y + box.height)}
      start={() => {
        transformStart.current = values
        const arm = Math.max(16, box.height * scale / 2 + 24)
        const span = Math.max(16, Math.hypot(box.width, box.height) * scale / 2)
        return (dx, dy, commit, keyboard) => {
          const ratio = (dx + dy) / Math.SQRT2 / span
          const degrees = keyboard ? dx - dy : Math.atan2(dx, arm - dy) * 180 / Math.PI
          const requested = kind === 'scale' ? Math.round(100 * values.scale * (1 + ratio)) / 100 : Math.round(values.degrees + degrees)
          const n = kind === 'scale' ? clamp(requested, 0.01, 4) : clamp(requested, -180, 180)
          const next = { ...values, [kind === 'scale' ? 'scale' : 'degrees']: n }
          setTransformLimit(n === requested ? null : kind === 'scale' ? '그림 크기는 원래 크기의 1–400%에서 멈춥니다.' : '회전은 반 바퀴에서 멈춥니다.')
          if (!commit) setValues(next)
          else if (dx || dy) finishTransform(next)
          else setValues(values)
        }
      }}
      cancel={() => { setValues(transformStart.current); setTransformLimit(null) }}>{kind === 'rotation' ? '↻' : '↘'}</DragHandle>)}
  </>

  return (
    <div className="app ed-app pe-app" onKeyDown={key}>
      <EditorHeader name={view?.name ?? '2D 그림'} stage="02 다듬기" onBack={onBack}>
        <span className="ed-run-text">{runWords}</span>
        {onStage && <button type="button" className="ed-toggle pe-head-btn" onClick={onStage}>단계 화면으로</button>}
        <ToggleButton label="전후 비교" on={compare} w={120} set={() => { setComparison(null); setShowResult(null); setCompare(!compare) }} />
        <span className="ed-state">{confirmWhy ?? `${versionWords} · 지금 작업본을 확정할 수 있습니다`}</span>
        <button type="button" className="ed-commit" disabled={confirmWhy !== null} onClick={() => void confirm()}>판 확정</button>
      </EditorHeader>
      <div className="ed-body">
        <nav className="ed-tools" aria-label="도구">
          <span className="ed-tools-label">도구</span>
          {(Object.entries(TOOLS) as [Tool, string][]).map(([value, label]) => (
            <button key={value} type="button" className="ed-tool" aria-pressed={tool === value} onClick={() => chooseTool(value)}
              style={{ background: tool === value ? '#262626' : 'transparent', color: tool === value ? '#ffffff' : '#a3a3a3' }}>
              <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20"><path d={TOOL_ICONS[value]} /></svg>
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <section className="pe-center">
          <div className="pe-view" ref={workspaceRef}>
            {comparingRun ? result?.beforePreview && result.afterPreview ?
              overlap && result.detail.overlapPreview ?
                <Single src={result.detail.overlapPreview} label="겹친 픽셀 표시" marks={[]} paint={null} backdrop="dark" /> :
                <Slider before={result.beforePreview} beforeLabel="AI가 받은 그림" after={result.afterPreview}
                  afterLabel="AI 그림" marks={[]} backdrop="dark" /> : <p>다시 그린 그림을 읽는 중입니다…</p> :
              compare ? before && comparison ? <Slider before={before.png} beforeLabel={before.label}
              after={comparison.after} afterLabel="지금 작업본" marks={[]} backdrop="dark" /> : <p>{comparison ? '비교할 판이 없습니다.' : '비교할 그림을 읽는 중입니다…'}</p> :
                doc ? <><canvas className="pe-canvas" aria-label="2D 그림 캔버스" ref={display} width={doc.canvas.width} height={doc.canvas.height}
                  style={{ width: doc.canvas.width * scale, height: doc.canvas.height * scale, translate: `calc(-50% + ${pan.x}px) calc(-50% + ${pan.y}px)`,
                    cursor: tool === 'pan' || tool === 'transform' ? 'grab' : 'crosshair' }}
                  onPointerDown={begin} onPointerMove={move} onPointerUp={(e) => end(e)} onPointerCancel={(e) => end(e, true)}
                  onLostPointerCapture={(e) => end(e, true)} onPointerLeave={() => setPosition(null)}
                  onWheel={(e) => { if (e.deltaY) zoomBy(e.deltaY > 0 ? -0.25 : 0.25) }} />
                  {transformHandles}</> : <p>작업본을 읽는 중입니다…</p>}
          </div>
          <footer className="pe-footer">
            <span>{doc && `${doc.canvas.width}×${doc.canvas.height}px`}{position && doc &&
              position.x >= 0 && position.y >= 0 && position.x < doc.canvas.width && position.y < doc.canvas.height ? ` · (${position.x}, ${position.y})` : ''}</span>
            <button className="ed-btn-sm" type="button" disabled={!!undoWhy} onClick={() => void history('undo')}>되돌리기</button>
            <button className="ed-btn-sm" type="button" disabled={!!redoWhy} onClick={() => void history('redo')}>다시 하기</button>
            <span className="pe-history-why">{[undoWhy, redoWhy].filter(Boolean).filter((value, i, all) => all.indexOf(value) === i).join(' · ') ||
              `마지막 편집: ${view?.lastEdit?.reason ?? '없음'}`}</span>
            {comparingRun ? <>
              {result?.detail.overlapPreview && <label><input type="checkbox" checked={overlap}
                onChange={(e) => setOverlap(e.currentTarget.checked)} /> 겹친 픽셀 표시</label>}
              <button className="btn" type="button" onClick={() => setShowResult(null)}>편집으로 돌아가기</button>
            </> : compare ? <label>앞 그림 <select value={baseline} onChange={(e) => setBaseline(Number(e.target.value))}>
              {comparison?.before.length ? comparison.before.map(({ label }, i) => <option value={i} key={label}>{label}</option>) : <option value={0}>없음</option>}
            </select></label> : <div className="pe-zoom" role="group" aria-label="보기 크기">
              <button type="button" className="ed-btn-sm" aria-label="축소" onClick={() => zoomBy(-0.25)}>−</button>
              <output>{Math.round(zoom * 100)}%</output>
              <button type="button" className="ed-btn-sm" aria-label="확대" onClick={() => zoomBy(0.25)}>+</button>
            </div>}
            <button type="button" className="btn" onClick={() => { setPan({ x: 0, y: 0 }); setZoom(1); setZoomWhy(null) }}>화면 맞춤</button>
          </footer>
          <div className="pe-status" aria-live="polite">
            <span>{error || (busy ? '작업본 저장 중…' : zoomWhy || view?.checks.map(({ text }) => text).join(' · ') || '작업본')}</span>
          </div>
        </section>
        <aside className="ed-side">
          <section className="ed-side-sec pe-props">
            <h2>도구 · {TOOLS[tool]}</h2>
            {paintFields && <div className="pe-fields">
              {tool === 'brush' && <label>색 <input aria-label="붓 색" type="color" value={color} onChange={(e) => setColor(e.target.value)} /></label>}
              <StepChips stacked label="붓 크기" value={size} steps={[
                { value: 2, text: '아주 가늘게' }, { value: 8, text: '가늘게' }, { value: 16, text: '보통' },
                { value: 32, text: '굵게' }, { value: 64, text: '아주 굵게' }
              ]} format={(n) => `${n}px`} onPick={setSize} />
              {(tool === 'brush' || tool === 'eraser') && <StepChips stacked label="붓 불투명도" value={opacity}
                steps={[{ value: 25, text: '연하게' }, { value: 65, text: '중간' }, { value: 100, text: '진하게' }]}
                format={(n) => `${n}%`} onPick={setOpacity} />}
              <div className="pe-brush-sample" aria-hidden="true"><span style={{
                width: size / 2, height: size / 2, background: tool === 'brush' ? color : '#ffb665',
                opacity: tool === 'brush' || tool === 'eraser' ? opacity / 100 : 1
              }} /></div>
            </div>}
            {(tool === 'rectangle' || tool === 'lasso') && <div className="pe-fields">
              <button className="ed-btn-sm" type="button" disabled={busy || !selectionPreview} onClick={() => void saveSelection()}>선택 적용</button>
              <p className="dim-text pe-line">{selectWhy}</p>
              <button className="ed-btn-sm" type="button" disabled={busy || !view || doc?.selection === null} onClick={() => {
                if (view && doc) void perform(() => edit('선택 해제', view, [{ type: 'paint-selection', before: doc.selection, after: null }]))
              }}>선택 해제</button>
              <p className="dim-text pe-line">{clearWhy}</p>
            </div>}
            {tool === 'transform' && <div className="pe-fields">
              <p className="dim-text">그림을 끌어 옮깁니다. ↻는 회전, ↘는 크기를 바꿉니다.</p>
              <div className="pe-actions">
                <button className="ed-btn-sm" type="button" onClick={() => { setValues(INITIAL); setTransformLimit(null) }}>변형 취소</button>
                <button className="ed-btn-sm" type="button" disabled={!!applyWhy} onClick={() => void saveTransform(values)}>변형 적용</button>
              </div>
              <p className="dim-text pe-line">{[applyWhy, transformLimit].filter(Boolean).join(' · ')}</p>
            </div>}
            {tool === 'pan' && <p className="dim-text">캔버스를 끌어 화면만 옮깁니다. 그림은 바뀌지 않습니다.</p>}
            {tool !== 'transform' && <p className="dim-text pe-line">{toolWhy ?? ''}</p>}
          </section>
          <section className="ed-side-sec">
            <div className="ed-side-head">
              <h2>레이어</h2>
              <span className="dim-text">고른 레이어: {layer?.name ?? '없음'}</span>
            </div>
            <div className="pe-layers">
              {doc && [...doc.layers].reverse().map((row) => <button className="pe-layer" key={row.id} type="button"
                aria-pressed={row.id === layer?.id} onClick={() => { if (!drawing.current) { setActiveId(row.id); setValues(INITIAL) } }}
                style={{ background: row.id === layer?.id ? '#262626' : 'transparent', color: row.id === layer?.id ? '#ffffff' : '#a3a3a3' }}>
                {row.name} · {row.visible ? `${Math.round(row.opacity * 100 / 255)}%` : '숨김'}
              </button>)}
            </div>
            {layer && <div className="pe-fields">
              <label>레이어 이름 <input key={layer.id + layer.name} defaultValue={layer.name} maxLength={120} disabled={busy}
                onBlur={(e) => { const name = e.target.value.trim(); if (name) void layerSettings({ name }); else e.target.value = layer.name }}
                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} /></label>
              <StepChips stacked label="레이어 불투명도" value={layer.opacity}
                steps={[{ value: 0, text: '투명' }, { value: 64, text: '연하게' }, { value: 166, text: '중간' }, { value: 255, text: '불투명' }]}
                disabledWhy={busy ? '작업본 저장 중입니다.' : null}
                format={(n) => `${Math.round(n * 100 / 255)}%`} onPick={(opacity) => void layerSettings({ opacity })} />
              <label><input type="checkbox" checked={layer.visible} disabled={busy} onChange={(e) => void layerSettings({ visible: e.target.checked })} /> 레이어 보이기</label>
              <div className="pe-actions">
                <button className="ed-btn-sm" type="button" disabled={busy || layerIndex === doc!.layers.length - 1} onClick={() => void layerSettings({}, 1)}>앞으로</button>
                <button className="ed-btn-sm" type="button" disabled={busy || layerIndex === 0} onClick={() => void layerSettings({}, -1)}>뒤로</button>
              </div>
              <p className="dim-text pe-reason">{orderWhy}</p>
            </div>}
            <div className="pe-actions">
              <button className="ed-btn-sm" type="button" disabled={!!addWhy} onClick={() => {
                if (!doc || !view) return
                const id = crypto.randomUUID()
                void perform(async () => {
                  await edit('레이어 추가', view, [{ type: 'paint-layer-presence', index: doc.layers.length, before: null,
                    after: { id, name: `레이어 ${doc.layers.length + 1}`, visible: true, opacity: 255, blend: 'normal', tiles: [] } }])
                  setActiveId(id)
                })
              }}>레이어 추가</button>
              <button className="ed-btn-sm" type="button" disabled={!!removeWhy} onClick={() => {
                if (view && layer) void perform(() => edit('레이어 삭제', view, [{ type: 'paint-layer-presence', index: layerIndex, before: layer, after: null }]))
              }}>레이어 삭제</button>
            </div>
            <p className="dim-text pe-reason">{[addWhy, removeWhy].filter(Boolean).filter((value, i, all) => all.indexOf(value) === i).join(' ')}</p>
          </section>
          <section className="ed-side-sec ed-side-grow">
            <div className="ed-side-head">
              <h2>다시 그릴 마스크</h2>
              <span className="dim-text">{doc?.redrawMask ? `레이어 ${doc.layers.find(({ id }) => id === doc.redrawMask?.layerId)?.name ?? ''}` : '칠한 곳이 없습니다.'}</span>
            </div>
            <div className="pe-actions">
              <label className="pe-check"><input type="checkbox" checked={showMask} onChange={(e) => setShowMask(e.target.checked)} /> 마스크 보이기</label>
              <button className="ed-btn-sm" type="button" disabled={!!maskClearWhy} onClick={() => {
                if (view && doc) void perform(() => edit('마스크 지움', view, [{ type: 'paint-redraw-mask', before: doc.redrawMask, after: null }]))
              }}>마스크 지우기</button>
            </div>
            <p className="dim-text pe-reason">{maskClearWhy}</p>
            <PaintRedraw target={target} run={run} hash={view?.hash ?? null} blocked={maskWhy}
              smaller={!!sourceBounds && Math.max(sourceBounds.width, sourceBounds.height) > 1024}
              busy={busy} result={result} resultError={resultRead?.error} perform={perform} refresh={publish}
              showResult={() => { setCompare(false); setOverlap(false); setShowResult(waitingId) }} />
          </section>
        </aside>
      </div>
    </div>
  )
}
