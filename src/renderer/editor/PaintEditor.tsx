import { DesignReferenceButton, DesignReferenceWindow, useDesignReference } from '../common/DesignReference'
import { shortcutKey } from '../common/shortcutKey'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { paintCutRect, type PaintChange, type PaintLayerSettings, type PaintPoint, type PaintRect, type PaintTile, type PaintTileChange } from '../../shared/paint'
import { PAINT_EDITOR_STAGE, type PaintComparison, type PaintEditorTarget, type PaintEditorView } from '../../shared/paintEditor'
import type { StageView } from '../../shared/stages'
import { StageWorkspace, stageWorkspaceTasks } from '../workspace/assets/StageWorkspace'
import { placeOf, rememberPlace } from '../workspace/place'
import { StepChips } from '../common/StepChips'
import { errorMessage, useDraftEditor } from '../common/useDraftEditor'
import { PaintRedraw, useRedrawResult } from './PaintRedraw'
import { CompareView, Single, Slider, type CompareMode } from '../stage/Picture'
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
import { IconButton, type IconName } from '../common/IconButton'

const TOOLS = {
  brush: '붓', eraser: '지우개', rectangle: '사각형 선택', lasso: '자유 선택', transform: '이동·변형',
  mask: '마스크 붓', unmask: '마스크 지움', pan: '화면 이동'
} as const
type Tool = keyof typeof TOOLS
/** W82: the shared icon set, as on the pixel editor's tool column. */
const TOOL_ICONS: Record<Tool, IconName> = {
  brush: 'brush', eraser: 'eraser', rectangle: 'rect', lasso: 'lasso', transform: 'move', mask: 'mask', unmask: 'unmask', pan: 'hand'
}
const INITIAL: TransformValues = { dx: 0, dy: 0, degrees: 0, scale: 1 }
const CHANGED_DRAFT = '그사이 작업본이 바뀌었습니다. 다시 읽고 고쳐 주세요.'
import { BackgroundLayers } from './BackgroundLayers'

const BACKGROUND_STAGE = '03-remove-background'

type Gesture =
  | { kind: 'pan'; origin: PaintPoint; initial: PaintPoint }
  | { kind: 'transform'; origin: PaintPoint; initial: TransformValues; hash: string }
  | { kind: 'rectangle' | 'lasso'; points: PaintPoint[]; area: HTMLCanvasElement }
  | { kind: 'brush' | 'eraser' | 'mask' | 'unmask'; last: PaintPoint; coverage: HTMLCanvasElement; base: HTMLCanvasElement; result: HTMLCanvasElement; selection: HTMLCanvasElement | null }

type Loaded = { view: PaintEditorView; images: TileImages }
type DraftEditorProps = Omit<MethodEditorProps, 'target'> & { target: PaintEditorTarget }

async function load(target: PaintEditorTarget, view: PaintEditorView, prior: TileImages): Promise<Loaded> {
  const doc = view.document
  const hashes = [...new Set([...doc.layers.flatMap((layer) => layer.tiles), ...(doc.source?.tiles ?? []), ...(doc.selection ?? []), ...(doc.redrawMask?.tiles ?? [])].map((tile) => tile.png.hash))]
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
  if (stageId !== PAINT_EDITOR_STAGE) return <div className="ed-open-note"><button type="button" className="btn" onClick={props.onBack}>라이브러리</button><p>다듬기에서 편집기를 열어 주세요.</p></div>
  return <DraftEditor key={assetId} {...props} target={target} />
}

function DraftEditor({ target, onBack, onStage, onOpenStage, workScreen }: DraftEditorProps): React.JSX.Element {
  const reference = useDesignReference(target)
  const [place] = useState(() => workScreen ? placeOf(target.root, target.assetId, target.stageId) : null)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const loadedRef = useRef<Loaded | null>(null)
  const renderedRef = useRef<Loaded | null>(null)
  const mounted = useRef(false)
  const publishedImages = useRef(new Set<ImageBitmap>())
  const editingImages = useRef<TileImages | null>(null)
  const [activeId, setActiveId] = useState(place?.layerId ?? '')
  const [tool, setTool] = useState<Tool>('brush')
  const [color, setColor] = useState('#ff9159')
  const [size, setSize] = useState(16)
  const [opacity, setOpacity] = useState(100)
  const [zoom, setZoom] = useState(place?.view?.zoom ?? 1)
  const [zoomWhy, setZoomWhy] = useState<string | null>(null)
  const [pan, setPan] = useState<PaintPoint>({ x: place?.view?.scrollLeft ?? 0, y: place?.view?.scrollTop ?? 0 })
  const [workspace, setWorkspace] = useState({ width: 1, height: 1 })
  const [position, setPosition] = useState<PaintPoint | null>(null)
  const [values, setValues] = useState(INITIAL)
  const [transformLimit, setTransformLimit] = useState<string | null>(null)
  const [selectionPreview, setSelectionPreview] = useState<HTMLCanvasElement | null>(null)
  const [manual, setManual] = useState(false)
  const [seam, setSeam] = useState<'가로' | '세로' | null>(null)
  const seamPicture = useRef<HTMLCanvasElement>(null)
  const [compare, setCompare] = useState(false)
  const [compareMode, setCompareMode] = useState<CompareMode>('wipe')
  const [compareOpacity, setCompareOpacity] = useState(50)
  const [comparison, setComparison] = useState<PaintComparison | null>(null)
  const [baseline, setBaseline] = useState(0)
  const [showMask, setShowMask] = useState(true)
  const [showResult, setShowResult] = useState<string | null>()
  const [overlap, setOverlap] = useState(false)
  const [revision, redraw] = useState(0)
  const drawing = useRef<Gesture | null>(null)
  const display = useRef<HTMLCanvasElement>(null)
  const workspaceRef = useRef<HTMLDivElement>(null)
  const view = loaded?.view
  const doc = view?.document
  const layer = doc?.layers.find(({ id }) => id === activeId) ?? doc?.layers.at(-1)
  const resetTransform = useCallback(() => {
    setValues(INITIAL)
    setTransformLimit(null)
  }, [])
  const closeUnusedImages = useCallback(() => {
    const current = loadedRef.current
    // Until React commits the newest snapshot, any published snapshot may still be rendered.
    if (current !== renderedRef.current) return
    const kept = new Set(current?.images.values())
    for (const image of editingImages.current?.values() ?? []) kept.add(image)
    for (const image of publishedImages.current) {
      if (kept.has(image)) continue
      image.close()
      publishedImages.current.delete(image)
    }
  }, [])
  const show = useCallback(async (snapshot: PaintEditorView, isCurrent: () => boolean): Promise<void> => {
    const previous = loadedRef.current
    const prior = previous?.images ?? new Map<string, ImageBitmap>()
    const next = await load(target, snapshot, prior)
    if (!mounted.current || !isCurrent()) {
      for (const [key, image] of next.images) if (!prior.has(key)) image.close()
      return
    }
    for (const image of next.images.values()) publishedImages.current.add(image)
    loadedRef.current = next
    if (previous && previous.view.hash !== snapshot.hash) resetTransform()
    setLoaded(next)
  }, [target, resetTransform])
  const inGesture = useCallback(() => drawing.current !== null, [])
  const { busy, busyRef, error, setError, perform, publish, run, runWords, versionWords, stage, confirmWhy, confirm } = useDraftEditor({
    target, stageId: target.stageId, view, open: window.aixelPaintEditor.open, show, inGesture
  })
  const [stages, setStages] = useState<StageView[]>([])
  const version = view?.version
  useEffect(() => {
    if (!workScreen) return
    let live = true
    void window.aixelStages.listStages(target).then((reply) => {
      if (live && reply.ok) setStages(reply.stages)
    }, () => { /* The editor can still show its own stage. */ })
    return () => { live = false }
  }, [target, version, workScreen])
  const confirmed = !!view && stage?.state === 'confirmed' && stage.draft?.matchesLatest && stage.draft.documentHash === view.hash
  const backgroundWhy = confirmed && !busy ? null : confirmWhy
  const goToBackground = onOpenStage && !view?.background ? () => {
    if (backgroundWhy || busyRef.current || inGesture()) return
    const open = () => onOpenStage(BACKGROUND_STAGE)
    if (confirmed) open()
    else void confirm(open)
  } : undefined
  const stageTasks = onOpenStage && stages.length ? stageWorkspaceTasks(stages, target.stageId, (id) => {
    if (id !== target.stageId) onOpenStage(id)
  }).map((group) => ({
    ...group, tasks: group.tasks.map((task) => task.id === BACKGROUND_STAGE
      ? { ...task, open: goToBackground, disabledWhy: backgroundWhy }
      : task)
  })) : [{ tasks: [{ id: target.stageId, label: '다듬기', status: '지금', current: true, open: () => {} }] }]
  const waitingId = run?.state === 'done' && run.decision === 'waiting' ? run.runId : null
  const resultRead = useRedrawResult(waitingId, view?.hash ?? null)
  const result = resultRead?.result ?? null
  const comparingRun = !!waitingId && (showResult === waitingId || (workScreen === true && showResult === undefined))

  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      loadedRef.current = null
      renderedRef.current = null
      closeUnusedImages()
    }
  }, [closeUnusedImages])
  useLayoutEffect(() => {
    renderedRef.current = loaded
    closeUnusedImages()
  }, [loaded, closeUnusedImages])

  useEffect(() => {
    if (!workScreen || !layer) return
    rememberPlace(target.root, { assetId: target.assetId, stageId: target.stageId,
      layerId: layer.id, view: { zoom, scrollLeft: pan.x, scrollTop: pan.y } })
  }, [workScreen, target, layer?.id, zoom, pan])

  const showLayers = !!loaded && !!view?.background && (!manual || view.document.schemaVersion !== 1)
  useLayoutEffect(() => {
    const box = workspaceRef.current
    if (!box) return
    const observer = new ResizeObserver(([entry]) => setWorkspace({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(box)
    return () => observer.disconnect()
  }, [workScreen, showLayers])

  useEffect(() => {
    if (!compare || !view) return
    let active = true
    void window.aixelPaintEditor.compare(target, view.hash).then((result) => {
      if (!active) return
      if (result.ok) setComparison(result.value)
      else setError(result.error)
    }).catch((e: unknown) => { if (active) setError(errorMessage(e)) })
    return () => { active = false }
  }, [target, compare, view, setError])

  const selected = useMemo(() => doc && loaded && doc.selection !== null ? rasterize(doc.canvas, doc.selection, loaded.images) : null, [doc, loaded])
  const maskBounds = useMemo(() => {
    if (!doc || !loaded || !doc.redrawMask) return null
    const mask = rasterize(doc.canvas, doc.redrawMask.tiles, loaded.images)
    if (selected) applyMask(mask, selected, 'destination-in')
    return alphaBounds(mask)
  }, [doc, loaded, selected])
  const maskWhy = !loaded ? '작업본 읽는 중' : !doc?.redrawMask ? '마스크 붓으로 다시 그릴 곳 표시 먼저' :
    !maskBounds ? '마스크와 선택이 겹치는 곳 없음' : null
  const pad = maskBounds ? Math.max(32, Math.ceil(Math.max(maskBounds.width, maskBounds.height) / 4)) : 0
  const sourceBounds = doc && maskBounds ? onCanvas({
    x: maskBounds.x - pad, y: maskBounds.y - pad, width: maskBounds.width + 2 * pad, height: maskBounds.height + 2 * pad
  }, doc.canvas.width, doc.canvas.height) : null
  const transformBase = useMemo(() => tool === 'transform' && loaded && doc && layer?.visible ?
    transformSource(rasterize(doc.canvas, layer.tiles, loaded.images), selected) : null, [tool, doc, layer, loaded, selected])
  const transforming = values.dx !== 0 || values.dy !== 0 || values.degrees !== 0 || values.scale !== 1
  const transformWhy = !Object.values(values).every(Number.isFinite) || values.scale < 0.01 || values.scale > 4 ||
    doc && (Math.abs(values.dx) > doc.canvas.width || Math.abs(values.dy) > doc.canvas.height) ?
    '이동은 캔버스 크기, 배율은 1–400%에서 멈춤' : null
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
  }, [loaded, doc, layer, preview, selected, selectionPreview, showMask, revision, compare, comparingRun, seam, showLayers])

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

  function performWithTiles(source: Loaded, operation: () => Promise<void>) {
    return perform(async () => {
      editingImages.current = source.images
      try { await operation() } finally {
        editingImages.current = null
        closeUnusedImages()
      }
    })
  }

  const chooseTool = (next: Tool) => {
    if (drawing.current) return
    setTool(next)
    resetTransform()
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
    if (!(event.ctrlKey || event.metaKey) || shortcutKey(event) !== 'z' || /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName)) return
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
  const toolWhy = !doc || !layer ? '작업본 불러오는 중' :
    (tool === 'mask' || tool === 'unmask') && wrongMask ? '마스크가 다른 레이어에 있음 · 그 레이어 고르기나 마스크 지우기' :
      ['brush', 'eraser', 'mask', 'unmask', 'transform'].includes(tool) && !layer.visible ? '숨긴 레이어 · 레이어 보이기 먼저' :
        ['brush', 'eraser', 'transform'].includes(tool) && emptySelection ? '선택한 곳 없음 · 선택 해제나 새로 그리기' : null

  function begin(event: PointerEvent<HTMLCanvasElement>) {
    if (!doc || !layer || !loaded || busyRef.current || drawing.current || (event.button !== 0 && event.button !== 1)) return
    if (toolWhy && event.button !== 1) return
    const at = point(event)
    const origin = { x: event.clientX, y: event.clientY }
    if (tool === 'pan' || event.button === 1) drawing.current = { kind: 'pan', origin, initial: pan }
    else if (tool === 'transform') drawing.current = { kind: 'transform', origin, initial: values, hash: loaded.view.hash }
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
      else if (doc && loadedRef.current?.view.hash === gesture.hash) {
        const dx = gesture.initial.dx + Math.round(x / scale)
        const dy = gesture.initial.dy + Math.round(y / scale)
        setTransformLimit(Math.abs(dx) > doc.canvas.width || Math.abs(dy) > doc.canvas.height ? '이동은 캔버스 크기에서 멈춤' : null)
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
      if (!transformCurrent(gesture.hash)) return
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
    void performWithTiles(loaded, async () => {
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
    await performWithTiles(loaded, async () => {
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

  function transformCurrent(hash: string): boolean {
    if (loadedRef.current?.view.hash === hash) return true
    resetTransform()
    setError(CHANGED_DRAFT)
    return false
  }

  async function saveTransform(next: TransformValues) {
    if (!loaded || !doc || !layer || !transformBase || !transformCurrent(loaded.view.hash)) return
    const preview = transformed(transformBase, next)
    if (!preview || preview.clipped.length) return
    await performWithTiles(loaded, async () => {
      const tiles = await tilesFor(preview.result, layer.tiles, loaded, layer.id)
      const changes: PaintChange[] = []
      if (tiles.length) changes.push({ type: 'paint-tiles', layerId: layer.id, operation: 'transform', source: preview.source,
        destination: onCanvas(preview.destination, doc.canvas.width, doc.canvas.height), tiles })
      if (preview.selected && doc.selection) {
        const shifted = await tilesFor(preview.selected, doc.selection, loaded)
        if (shifted.length) changes.push({ type: 'paint-selection', before: doc.selection, after: withUpdatedTiles(doc.selection, shifted) })
      }
      if (changes.length) await edit('이동·변형', loaded.view, changes)
      else {
        // A symmetric transform can skip both tile upload and edit, which normally check the hash.
        const current = await window.aixelPaintEditor.open(target)
        if (!current.ok) throw new Error(current.error)
        if (current.value.hash !== loaded.view.hash) {
          resetTransform()
          throw new Error(CHANGED_DRAFT)
        }
      }
      resetTransform()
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
  const addWhy = busy ? '작업본 저장 중' : !doc ? '작업본 읽는 중' :
    doc.layers.length >= LAYER_LIMIT ? `레이어는 ${LAYER_LIMIT}개까지` : null
  const removeWhy = busy ? '작업본 저장 중' : !doc ? '작업본 읽는 중' :
    doc.layers.length <= 1 ? '마지막 레이어는 못 지움' : null
  const orderWhy = busy ? '작업본 저장 중' : doc?.layers.length === 1 ? '레이어 하나뿐' :
    layerIndex === (doc?.layers.length ?? 0) - 1 ? '맨 앞 레이어' : layerIndex === 0 ? '맨 뒤 레이어' : null
  const applyWhy = busy ? '작업본 저장 중' : toolWhy ?? transformWhy ?? (
    preview?.clipped.length ? '캔버스 밖은 잘림 · 표시한 가장자리 안으로 옮기기' :
      !preview ? '그림이나 손잡이 끌기 먼저' : null)
  const undoWhy = busy ? '작업본 저장 중' : !view?.undoId ? '되돌릴 편집 없음' : null
  const redoWhy = busy ? '작업본 저장 중' : !view?.redoId ? '다시 할 편집 없음' : null
  const selectWhy = busy ? '작업본 저장 중' : selectionPreview ? '「선택 적용」으로 선택' : '캔버스에 영역 그리기 먼저'
  const clearWhy = busy ? '작업본 저장 중' : doc?.selection === null ? '선택한 영역 없음' : ''
  const maskClearWhy = busy ? '작업본 저장 중' : !doc?.redrawMask ? '지울 마스크 없음' : ''
  const before = comparison?.before[baseline] ?? comparison?.before[0]
  const paintFields = tool === 'brush' || tool === 'eraser' || tool === 'mask' || tool === 'unmask'

  function zoomBy(delta: number) {
    if (drawing.current) return
    const next = clamp(zoom + delta, 0.25, 4)
    setZoom(next)
    setZoomWhy(next === 0.25 || next === 4 ? '보기 크기는 ' + Math.round(next * 100) + '%에서 멈춤' : null)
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
        if (!view || busyRef.current || !transformCurrent(view.hash)) return null
        const arm = Math.max(16, box.height * scale / 2 + 24)
        const span = Math.max(16, Math.hypot(box.width, box.height) * scale / 2)
        return (dx, dy, commit, keyboard) => {
          if (!transformCurrent(view.hash)) return
          const ratio = (dx + dy) / Math.SQRT2 / span
          const degrees = keyboard ? dx - dy : Math.atan2(dx, arm - dy) * 180 / Math.PI
          const requested = kind === 'scale' ? Math.round(100 * values.scale * (1 + ratio)) / 100 : Math.round(values.degrees + degrees)
          const n = kind === 'scale' ? clamp(requested, 0.01, 4) : clamp(requested, -180, 180)
          const next = { ...values, [kind === 'scale' ? 'scale' : 'degrees']: n }
          setTransformLimit(n === requested ? null : kind === 'scale' ? '그림 크기는 1–400%에서 멈춤' : '회전은 반 바퀴에서 멈춤')
          if (!commit) setValues(next)
          else if (dx || dy) finishTransform(next)
          else setValues(values)
        }
      }}
      cancel={() => {
        if (loadedRef.current?.view.hash === view?.hash) setValues(values)
        setTransformLimit(null)
      }}>{kind === 'rotation' ? '↻' : '↘'}</DragHandle>)}
  </>

  const overlayOpacity = compareMode === 'overlay' ? compareOpacity : undefined
  const hasPair = comparingRun ? !!result?.beforePreview && !!result.afterPreview && !(overlap && result.detail.overlapPreview)
    : compare && !!before && !!comparison?.after
  const openResult = () => { setCompare(false); setOverlap(false); setShowResult(waitingId) }
  const toggleCompare = () => { setComparison(null); setShowResult(null); setCompare(!compare) }
  const tools = (Object.entries(TOOLS) as [Tool, string][]).filter(([value]) =>
    !view?.background || (value !== 'mask' && value !== 'unmask')
  ).map(([value, label]) => (
    <IconButton key={value} icon={TOOL_ICONS[value]} label={label} tip="right" pressed={tool === value} onClick={() => chooseTool(value)} />
  ))
  const seamWidth = (doc?.canvas.width ?? 0) * (seam === '가로' ? 2 : 1)
  const seamHeight = (doc?.canvas.height ?? 0) * (seam === '세로' ? 2 : 1)
  useLayoutEffect(() => {
    if (!seamPicture.current || !doc || !loaded) return
    const ctx = context(seamPicture.current)
    ctx.clearRect(0, 0, seamWidth, seamHeight)
    ctx.save()
    for (let copy = 0; copy < 2; copy++) {
      for (const layer of doc.layers) {
        if (!layer.visible) continue
        ctx.globalAlpha = layer.opacity / 255
        drawTiles(ctx, layer.tiles, loaded.images)
      }
      ctx.translate(seamWidth - doc.canvas.width, seamHeight - doc.canvas.height)
    }
    ctx.restore()
  }, [doc, loaded, seamWidth, seamHeight])
  const seamButton = view?.background && (seam
    ? <button className="ws-btn" type="button" aria-pressed onClick={() => setSeam(null)}>편집으로 돌아가기</button>
    : <span className="pe-work-field">이음새
        {(['가로', '세로'] as const).map(axis => <button key={axis} aria-label={axis + ' 이음새 보기'} aria-pressed={false}
          className="ws-btn" type="button" disabled={busy || !doc} onClick={() => { setCompare(false); setSeam(axis) }}>{axis}</button>)}
      </span>)
  const canvas = (
    <div className="pe-view" ref={workspaceRef}>
      {comparingRun ? result?.beforePreview && result.afterPreview ?
        overlap && result.detail.overlapPreview ?
          <Single src={result.detail.overlapPreview} label="겹친 픽셀 표시" marks={[]} paint={null} backdrop="dark" /> :
          <Slider before={result.beforePreview} beforeLabel="AI가 받은 그림" after={result.afterPreview}
            afterLabel="AI 그림" marks={[]} backdrop="dark" opacity={overlayOpacity} /> : <p>다시 그린 그림 읽는 중…</p> :
        compare ? before && comparison ? <Slider before={before.png} beforeLabel={before.label}
        after={comparison.after} afterLabel="지금 작업본" marks={[]} backdrop="dark" opacity={overlayOpacity} /> : <p>{comparison ? '비교할 판 없음' : '비교할 그림 읽는 중…'}</p> :
          doc && seam ? <canvas className="pe-seam" aria-label="배경 두 장을 이은 미리 보기" ref={seamPicture}
            width={seamWidth} height={seamHeight}
            style={{ width: Math.min(workspace.width, workspace.height * seamWidth / seamHeight) }} /> :
          doc ? <><canvas className="pe-canvas" aria-label="2D 그림 캔버스" ref={display} width={doc.canvas.width} height={doc.canvas.height}
            style={{ width: doc.canvas.width * scale, height: doc.canvas.height * scale, translate: `calc(-50% + ${pan.x}px) calc(-50% + ${pan.y}px)`,
              cursor: tool === 'pan' || tool === 'transform' ? 'grab' : 'crosshair' }}
            onPointerDown={begin} onPointerMove={move} onPointerUp={(e) => end(e)} onPointerCancel={(e) => end(e, true)}
            onLostPointerCapture={(e) => end(e, true)} onPointerLeave={() => setPosition(null)}
            onWheel={(e) => { if (e.deltaY) zoomBy(e.deltaY > 0 ? -0.25 : 0.25) }} />
            {view?.cuts ? <svg className="pe-cuts" aria-hidden="true" viewBox={`0 0 ${doc.canvas.width} ${doc.canvas.height}`}
              style={{ width: doc.canvas.width * scale, height: doc.canvas.height * scale, translate: `calc(-50% + ${pan.x}px) calc(-50% + ${pan.y}px)` }}>
              {Array.from({ length: view.cuts.count }, (_, i) => <rect key={i} {...paintCutRect(doc.canvas, view.cuts!, i)} />)}
            </svg> : null}
            {transformHandles}
            <DesignReferenceWindow control={reference} host={workspaceRef} viewport={workspaceRef} art={display} />
          </> : <p>작업본 읽는 중…</p>}
      {compare || comparingRun ? <CompareView pair={hasPair} mode={compareMode} setMode={setCompareMode} opacity={compareOpacity} setOpacity={setCompareOpacity} /> : null}
    </div>
  )
  const footerControls = (
    <footer className="pe-footer">
      {!workScreen && seamButton}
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
  )
  const redrawPanel = (
    <PaintRedraw target={target} run={run} hash={view?.hash ?? null} blocked={maskWhy}
      smaller={!!sourceBounds && Math.max(sourceBounds.width, sourceBounds.height) > 1024}
      busy={busy} result={result} resultError={resultRead?.error} perform={perform} refresh={publish}
      showResult={openResult} />
  )
  const toolProperties = (
    <section className="ed-side-sec pe-props">
      <h2>도구 · {TOOLS[tool]}</h2>
      {!workScreen && paintFields && <div className="pe-fields">
        <StepChips stacked label="붓 크기" value={size} steps={[
          { value: 2, text: '아주 가늘게' }, { value: 8, text: '가늘게' }, { value: 16, text: '보통' },
          { value: 32, text: '굵게' }, { value: 64, text: '아주 굵게' }
        ]} format={(n) => `${n}px`} onPick={setSize} />
        {(tool === 'brush' || tool === 'eraser') && <StepChips stacked label="붓 불투명도" value={opacity}
          steps={[{ value: 25, text: '연하게' }, { value: 65, text: '중간' }, { value: 100, text: '진하게' }]}
          format={(n) => `${n}%`} onPick={setOpacity} />}
        {/* W74 e2eA: the brush colour sits beside the sample, so the brush's settings fit the fixed height with 36px chips. */}
        <div className="pe-brush-row">
          {tool === 'brush' && <label>색 <input aria-label="붓 색" type="color" value={color} onChange={(e) => setColor(e.target.value)} /></label>}
          <div className="pe-brush-sample" aria-hidden="true"><span style={{
            width: size / 2, height: size / 2, background: tool === 'brush' ? color : '#ffb665',
            opacity: tool === 'brush' || tool === 'eraser' ? opacity / 100 : 1
          }} /></div>
        </div>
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
        <p className="dim-text pe-line">↻ 회전 · ↘ 크기</p>
        <div className="pe-actions">
          <button className="ed-btn-sm" type="button" onClick={resetTransform}>변형 취소</button>
          <button className="ed-btn-sm" type="button" disabled={!!applyWhy} onClick={() => void saveTransform(values)}>변형 적용</button>
        </div>
        <p className="dim-text pe-line">{[applyWhy, transformLimit].filter(Boolean).join(' · ')}</p>
      </div>}
      {tool !== 'transform' && <p className="dim-text pe-line">{toolWhy ?? ''}</p>}
    </section>
  )
  const addLayer = () => {
    if (!doc || !view || addWhy) return
    const id = crypto.randomUUID()
    void perform(async () => {
      await edit('레이어 추가', view, [{ type: 'paint-layer-presence', index: doc.layers.length, before: null,
        after: { id, name: `레이어 ${doc.layers.length + 1}`, visible: true, opacity: 255, blend: 'normal', tiles: [] } }])
      setActiveId(id)
    })
  }
  const layerList = <>
    <div className="ed-side-head">
      <h2>레이어</h2>
      <span className="dim-text">고른 레이어: {layer?.name ?? '없음'}</span>
      {workScreen && <IconButton icon="layer_add" label="레이어 추가" disabledWhy={addWhy} onClick={addLayer} />}
    </div>
    <div className="pe-layers">
      {doc && [...doc.layers].reverse().map((row) => <button className="pe-layer" key={row.id} type="button"
        aria-pressed={row.id === layer?.id} onClick={() => { if (!drawing.current) { setActiveId(row.id); setValues(INITIAL) } }}
        style={{ background: row.id === layer?.id ? '#262626' : 'transparent', color: row.id === layer?.id ? '#ffffff' : '#a3a3a3' }}>
        {row.name} · {row.visible ? `${Math.round(row.opacity * 100 / 255)}%` : '숨김'}
      </button>)}
    </div>
  </>
  const layerProperties = (
    <section className="ed-side-sec">
      {!workScreen && layerList}
      {layer && <div className="pe-fields">
        <label>레이어 이름 <input key={layer.id + layer.name} defaultValue={layer.name} maxLength={120} disabled={busy}
          onBlur={(e) => { const name = e.target.value.trim(); if (name) void layerSettings({ name }); else e.target.value = layer.name }}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} /></label>
        <StepChips stacked label="레이어 불투명도" value={layer.opacity}
          steps={[{ value: 0, text: '투명' }, { value: 64, text: '연하게' }, { value: 166, text: '중간' }, { value: 255, text: '불투명' }]}
          disabledWhy={busy ? '작업본 저장 중' : null}
          format={(n) => `${Math.round(n * 100 / 255)}%`} onPick={(opacity) => void layerSettings({ opacity })} />
        <label><input type="checkbox" checked={layer.visible} disabled={busy} onChange={(e) => void layerSettings({ visible: e.target.checked })} /> 레이어 보이기</label>
        <div className="pe-actions">
          <button className="ed-btn-sm" type="button" disabled={busy || layerIndex === doc!.layers.length - 1} onClick={() => void layerSettings({}, 1)}>앞으로</button>
          <button className="ed-btn-sm" type="button" disabled={busy || layerIndex === 0} onClick={() => void layerSettings({}, -1)}>뒤로</button>
        </div>
        <p className="dim-text pe-reason">{orderWhy}</p>
      </div>}
      <div className="pe-actions">
        {!workScreen && <button className="ed-btn-sm" type="button" disabled={!!addWhy} onClick={addLayer}>레이어 추가</button>}
        <button className="ed-btn-sm" type="button" disabled={!!removeWhy} onClick={() => {
          if (view && layer) void perform(() => edit('레이어 삭제', view, [{ type: 'paint-layer-presence', index: layerIndex, before: layer, after: null }]))
        }}>레이어 삭제</button>
      </div>
      <p className="dim-text pe-reason">{[addWhy, removeWhy].filter(Boolean).filter((value, i, all) => all.indexOf(value) === i).join(' ')}</p>
    </section>
  )
  const maskProperties = (
    <section className="ed-side-sec ed-side-grow" aria-label="마스크">
      <div className="ed-side-head">
        <h2>다시 그릴 마스크</h2>
        {workScreen && !doc?.redrawMask && <IconButton icon="mask" label="마스크 추가" pressed={tool === 'mask'}
          disabledWhy={busy ? '작업본 저장 중' : null} onClick={() => chooseTool('mask')} />}
        <span className="dim-text">{doc?.redrawMask ? `레이어 ${doc.layers.find(({ id }) => id === doc.redrawMask?.layerId)?.name ?? ''}` : '칠한 곳 없음'}</span>
      </div>
      <div className="pe-actions">
        <label className="pe-check"><input type="checkbox" checked={showMask} onChange={(e) => setShowMask(e.target.checked)} /> 마스크 보이기</label>
        <button className="ed-btn-sm" type="button" disabled={!!maskClearWhy} onClick={() => {
          if (view && doc) void perform(() => edit('마스크 지움', view, [{ type: 'paint-redraw-mask', before: doc.redrawMask, after: null }]))
        }}>마스크 지우기</button>
      </div>
      <p className="dim-text pe-reason">{maskClearWhy}</p>
      {redrawPanel}
    </section>
  )
  if (showLayers) {
    return <BackgroundLayers key={String(view.document.schemaVersion !== 1)} target={target} view={view} images={loaded.images} run={run} busy={busy}
      message={error} why={confirmWhy} confirm={() => void confirm()} back={onBack} stage={onStage ?? onBack}
      confirmed={!!confirmed} design={() => onOpenStage?.('01-design')} history={history} paint={() => setManual(true)} perform={perform} refresh={publish}
      edit={(changes, label = '겹 빠르기') => perform(() => edit(label, view, changes))} />
  }
  if (workScreen) return <div className="f3-paint"  onKeyDown={key}>
    <StageWorkspace root={target.root}
      crumbs={[{ label: '라이브러리', onClick: onBack }, { label: view?.name ?? '2D 그림', onClick: onStage ?? undefined }]}
      task={view?.background ? '배경 그림' : '2D 그림 다듬기'} tasks={stageTasks}
      state={runWords || versionWords} checks={(view?.checks ?? []).map(({ text }, index) => ({ id: String(index), label: text, level: 'warn', where: '' }))}
      note={error || (busy ? '작업본 저장 중…' : zoomWhy)} info={doc ? `${doc.canvas.width}×${doc.canvas.height}px · ${Math.round(zoom * 100)}%` : ''}
      next={waitingId ? comparingRun ? null : { id: 'compare', label: '보정 결과 비교', disabledWhy: resultRead?.error ?? (!result ? '결과 읽는 중' : null), run: openResult }
        : { id: 'confirm', label: goToBackground ? '배경 지우기로' : '판 확정',
          disabledWhy: goToBackground ? backgroundWhy : confirmWhy,
          run: goToBackground ?? (() => void confirm()) }}
      bar={<>
        {view?.background && <button className="ws-btn" onClick={() => { setSeam(null); setManual(false) }}>겹으로 나누기</button>}
        {onStage && <button className="ws-btn" type="button" onClick={onStage}>단계 화면으로</button>}
        {!comparingRun && <>
          <label className="pe-work-field">붓 크기
            <select className="f3-select" value={size} disabled={!paintFields}
              onChange={(event) => setSize(Number(event.currentTarget.value))}>
              {[2, 8, 16, 32, 64].map((value) => <option key={value} value={value}>{value}px</option>)}
            </select>
          </label>
          <label className="pe-work-field">불투명도
            <select className="f3-select" value={opacity} disabled={tool !== 'brush' && tool !== 'eraser'}
              onChange={(event) => setOpacity(Number(event.currentTarget.value))}>
              {[25, 65, 100].map((value) => <option key={value} value={value}>{value}%</option>)}
            </select>
          </label>
        </>}
        {seamButton}
        {!seam && !comparingRun && <button className="ws-btn" type="button" aria-pressed={compare} onClick={toggleCompare}>전후 비교</button>}
      </>}
      tools={<>{tools}{!view?.background && <DesignReferenceButton control={reference} />}{goToBackground && <IconButton icon="bg_erase" label="배경 지우기 단계" tip="right"
        disabledWhy={backgroundWhy} onClick={goToBackground} />}</>}
      undo={{ id: 'undo', label: '되돌리기', key: '⌘Z', disabledWhy: undoWhy, run: () => void history('undo') }}
      redo={{ id: 'redo', label: '다시 하기', key: '⇧⌘Z', disabledWhy: redoWhy, run: () => void history('redo') }}
      canvas={<div className="f3-paint-picture">{canvas}{footerControls}</div>}
      right="list"
      properties={comparingRun ? <section className="ed-side-sec pe-work-properties"><h2>보정 결과</h2>{redrawPanel}</section>
        : doc?.layers.length ? <div className="pe-work-properties">
            <section className="ed-side-sec" aria-label="레이어 목록">{layerList}</section>{!view?.background && maskProperties}
            <section className="ed-side-sec">
              <label className="pe-work-field">붓 색 <input type="color" value={color} onChange={(event) => setColor(event.currentTarget.value)} /></label>
            </section>
          </div> : undefined}
      settingsLabel="도구·레이어 설정" settings={comparingRun ? undefined : <>{toolProperties}{layerProperties}</>} />
  </div>
  return (
    <div className="app ed-app pe-app" onKeyDown={key}>
      <EditorHeader name={view?.name ?? '2D 그림'} stage="다듬기" onBack={onBack}>
        <span className="ed-run-text">{runWords}</span>
        {onStage && <button type="button" className="ed-toggle pe-head-btn" onClick={onStage}>단계 화면으로</button>}
        <ToggleButton label="전후 비교" on={compare} w={120} set={toggleCompare} />
        <span className="ed-state">{confirmWhy ?? `${versionWords} · 확정 가능`}</span>
        <button type="button" className="ed-commit" disabled={confirmWhy !== null} onClick={() => void confirm()}>판 확정</button>
      </EditorHeader>
      <div className="ed-body">
        <nav className="ed-tools" aria-label="도구">
          <span className="ed-tools-label">도구</span>
          {tools}
          <DesignReferenceButton control={reference} />
        </nav>
        <section className="pe-center">
          {canvas}
          {footerControls}
          <div className="pe-status" aria-live="polite">
            <span>{error || (busy ? '작업본 저장 중…' : zoomWhy || view?.checks.map(({ text }) => text).join(' · ') || '작업본')}</span>
          </div>
        </section>
        <aside className="ed-side">
          {toolProperties}{layerProperties}{!view?.background && maskProperties}
        </aside>
      </div>
    </div>
  )
}
