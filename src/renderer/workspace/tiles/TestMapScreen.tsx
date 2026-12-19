import { DesignReferenceButton, useDesignReference } from '../../common/DesignReference'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { StageCheck, StageTarget } from '../../../shared/stages'
import { TILESET_FINISH_STAGE } from '../../../shared/tileKinds'
import { wordRo } from '../../../shared/korean'
import type { TileInk, TileWorkspaceView } from '../../../shared/tileWorkspace'
import {
  quarterMapPoint, TEST_MAP_GROW_LABELS, TEST_MAP_MAX, TEST_MAP_MIN, testMapChanged, testMapPixels, testMapLost, testMapRedo, testMapResize, testMapSizeProblem,
  testMapPiece, testMapPlaces, testMapUndo, testMapUpperCount, testMapUses, type TestMapCells, type TestMapEdge, type TestMapFile, type TestMapGrow, type TestMapView
} from '../../../shared/tileTestMap'
import { Icon, IconButton } from '../../common/IconButton'
import type { WorkspaceCommand, WorkspaceTaskGroup } from '../contract'
import { WorkspaceFrame } from '../WorkspaceFrame'
import { ToolGroup, ToolSep } from '../WorkspaceTools'
import { TestMapCanvas, type TestMapArea, type TestMapTool } from './TestMapCanvas'
import { PiecePixels } from './PiecePixels'
import { PieceSheet } from './PieceSheet'
import { failureWords, mapSavesOf, retryInLine, saveInLine, untilSaved } from './mapSaves'
import { useUnderlay } from './underlay'
import './testMap.css'

type Props = {
  target: StageTarget
  name: string
  tasks: WorkspaceTaskGroup[]
  next: WorkspaceCommand | null
  onLibrary(): void
  /** Other work going on (a run): the map is shown but not painted. */
  lockedWhy: string | null
  /** Opens the tileset's 마무리 (after 같은 맵으로 다시 검사). */
  onFinishStage(): void
}

/** 칠하기: the map; 배치: press a place to reach its piece; 픽셀: paint that piece; 재검사: the same map before ↔ after. */
type Mode = 'paint' | 'place' | 'pixel' | 'recheck'
const MODE_LABELS: Record<Exclude<Mode, 'recheck'>, string> = { paint: '칠하기', place: '배치', pixel: '픽셀' }

function loadImages(urls: string[]): Promise<HTMLImageElement[]> {
  return Promise.all(urls.map((url) => new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('조각 그림을 열 수 없습니다.'))
    image.src = url
  })))
}

/** Reads of a recheck's state that may fail in a row before it is said unread. */
const RECHECK_UNREAD_LIMIT = 6
const CHECK_UNREAD = '검사 결과를 읽지 못함 · 다시 검사'

export type Zoom = 'fit' | 1 | 2 | 4 | 'area'
export const ZOOM_LABELS: Record<Exclude<Zoom, 'area'>, string> = { fit: '맞춰 보기', 1: '1배', 2: '2배', 4: '4배' }
/** Under this many screen px a 게임 칸 line is too dense to help. */
const GRID_MIN_PX = 20

// The scroll and zoom of each map, kept while the app is open.
// W83 E1: 경계 모양 shows the same map at the same place and zoom.
export const kept = new Map<string, { zoom: Zoom; area: TestMapArea | null; left: number; top: number }>()

const QUARTER_GROW_LABELS: Readonly<Record<TestMapGrow, string>> = {
  'right-down': '오른쪽 아래 · 왼쪽 아래', 'left-down': '왼쪽 위 · 왼쪽 아래',
  'right-up': '오른쪽 아래 · 오른쪽 위', 'left-up': '왼쪽 위 · 오른쪽 위'
}

/**
 * 시험 맵 크기. `lost` says what falls outside for a size (the road map's 위 재질 cells by default), `grown` what the new
 * cells become; the 바탕 map passes its own (고정 칸 · 장식).
 */
export function SizeWindow(p: { map: Pick<TestMapCells, 'cols' | 'rows'> & Partial<TestMapCells>; tileSize: number; quarter?: boolean; at: { left: number; top: number }; opener: RefObject<HTMLButtonElement | null>; onCancel(): void
  onApply(cols: number, rows: number, grow: TestMapGrow): void; lost?(cols: number, rows: number, grow: TestMapGrow): string | null; grown?: string; unit?: string }): React.JSX.Element {
  const [cols, setCols] = useState(String(p.map.cols))
  const [rows, setRows] = useState(String(p.map.rows))
  const [grow, setGrow] = useState<TestMapGrow>('right-down')
  const [pictureDraft, setPictureDraft] = useState<{ axis: 'width' | 'height'; text: string } | null>(null)
  const { opener, onCancel } = p
  const cancel = useCallback(() => {
    onCancel()
    opener.current?.focus()
  }, [onCancel, opener])
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [cancel])
  const c = Number(cols), r = Number(rows)
  const problem = testMapSizeProblem(c, r)
  const lost = problem ? null : p.lost ? p.lost(c, r, grow) : p.map.cells && testMapLost(p.map as TestMapCells, c, r, grow) ? `밖으로 나가는 위 재질 ${testMapLost(p.map as TestMapCells, c, r, grow)}칸` : null
  const same = c === p.map.cols && r === p.map.rows
  const px = (value: string) => Number.isFinite(Number(value)) ? String(Number(value) * p.tileSize) : ''
  const fromPx = (value: string) => String(Math.round(Number(value) / p.tileSize))
  const field = (label: string, value: string, set: (value: string) => void, autoFocus = false) => <div className="tm-size-row">
    <span>{label}</span>
    <input aria-label={`${label} 칸`} inputMode="numeric" autoFocus={autoFocus} value={value} onChange={(event) => set(event.target.value.replace(/\D/g, ''))} />
    <span>{p.quarter ? '칸' : '칸 ='}</span>
    {p.quarter ? null : <>
      <input aria-label={`${label} px`} inputMode="numeric" value={px(value)} onChange={(event) => set(fromPx(event.target.value.replace(/\D/g, '')))} />
      <span>px</span>
    </>}
  </div>
  const picture = testMapPixels({ cols: c, rows: r }, p.tileSize, true)
  const pictureField = (label: string, axis: 'width' | 'height', step: number, other: number, set: (value: string) => void) =>
    <input aria-label={label} inputMode="numeric" value={pictureDraft?.axis === axis ? pictureDraft.text : problem ? '' : picture[axis]}
      onChange={(event) => {
        const text = event.target.value.replace(/\D/g, '')
        setPictureDraft({ axis, text })
        set(text ? String(Math.round(Number(text) / step) - other) : '')
      }} onBlur={() => setPictureDraft(null)} />
  const growLabels = p.quarter ? QUARTER_GROW_LABELS : TEST_MAP_GROW_LABELS
  // Drawn over the window (not inside the second line), so opening it never moves the line's buttons.
  return createPortal(<div className="tm-size" role="dialog" aria-label="시험 맵 크기" style={{ left: p.at.left, top: p.at.top }}>
    <strong>시험 맵 크기</strong>
    {field('가로', cols, setCols, true)}
    {field('세로', rows, setRows)}
    {p.quarter ? <div className="tm-size-row" role="group" aria-label="그림 크기">
      <span>그림</span>
      {pictureField('그림 가로 px', 'width', p.tileSize / 2, r, setCols)}
      <span>×</span>
      {pictureField('그림 세로 px', 'height', p.tileSize / 4, c, setRows)}
      <span>px</span>
    </div> : null}
    <div className="tm-size-row"><span>한 칸</span><span className="tm-size-fixed">{p.tileSize} px · {p.unit ?? '타일셋'} 설정</span></div>
    <label className="tm-size-row"><span>늘릴 쪽</span>
      <select className="ws-btn" aria-label="늘릴 쪽" value={grow} onChange={(event) => setGrow(event.target.value as TestMapGrow)}>
        {(Object.keys(growLabels) as TestMapGrow[]).map((key) => <option key={key} value={key}>{growLabels[key]}</option>)}
      </select>
    </label>
    <span className={problem || lost ? 'tm-size-warn' : 'tm-size-note'} role={problem || lost ? 'alert' : undefined}>
      {problem ?? lost ?? `${TEST_MAP_MIN}~${TEST_MAP_MAX}칸 · 늘린 칸은 ${p.grown ?? '아래 재질'}`}
    </span>
    <div className="tm-size-actions">
      <button type="button" className="ws-btn" onClick={cancel}>취소</button>
      <button type="button" className="ws-btn tm-apply" disabled={!!problem || same} title={same ? '크기가 같습니다' : problem ?? undefined}
        onClick={() => { p.onApply(c, r, grow); opener.current?.focus() }}>적용</button>
    </div>
  </div>, document.body)
}

export function TestMapScreen(p: Props): React.JSX.Element {
  const { root, assetId } = p.target
  const reference = useDesignReference(p.target, 'test-map-pixels')
  const key = `${root}\n${assetId}`
  const [view, setView] = useState<TestMapView | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  // W82 Tfix2: why the map's last save failed; the painted map stays and 다시 시도 saves it again.
  const [saveFailed, setSaveFailed] = useState<string | null>(null)
  const [edgeSaveFailed, setEdgeSaveFailed] = useState<string | null>(null)
  const [tool, setTool] = useState<TestMapTool>('brush')
  const [brush, setBrush] = useState(1)
  const [ink, setInk] = useState<0 | 1>(1)
  const [grid, setGrid] = useState(true)
  const [half, setHalf] = useState(false)
  const [pictures, setPictures] = useState(false)
  const [border, setBorder] = useState(true)
  const [sizing, setSizing] = useState(false)
  const sizeButton = useRef<HTMLButtonElement>(null)
  const [sizeAt, setSizeAt] = useState({ left: 0, top: 0 })
  const [zoom, setZoom] = useState<Zoom>(kept.get(key)?.zoom ?? 'fit')
  const [zoomArea, setZoomArea] = useState<TestMapArea | null>(kept.get(key)?.area ?? null)
  const [space, setSpace] = useState({ width: 1056, height: 592 })
  const scroll = useRef({ left: kept.get(key)?.left ?? 0, top: kept.get(key)?.top ?? 0 })
  const [images, setImages] = useState<HTMLImageElement[] | null>(null)
  const line = mapSavesOf<TestMapFile>('test', root, assetId)
  const edgeLine = mapSavesOf<TestMapEdge & { stored: boolean }>('edge', root, assetId)

  useEffect(() => {
    let live = true
    // Saves still on their way (from this screen opened before) land first, then the map is read.
    Promise.all([line.queue, edgeLine.queue]).then(() => window.aixelStages.readTestMap(p.target)).then((data) => {
      if (!live) return
      if (!data) return setError('이 타일셋에는 시험 맵이 없습니다.')
      const edge = edgeLine.failed && edgeLine.latest ? (edgeLine.latest.stored ? edgeLine.latest : null) : data.edge
      setEdgeSaveFailed(edgeLine.failed)
      // A save that failed after the screen was left keeps the painted map: it is shown, not the one on disk.
      if (line.failed && line.latest) {
        setSaveFailed(line.failed)
        return setView({ ...data, map: line.latest, edge })
      }
      line.saved = data.map.revision
      line.latest = data.map
      setView({ ...data, edge })
    },
      (cause: unknown) => { if (live) setError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { live = false }
  }, [root, assetId])
  // W82 T2: the 마무리 draft holds the pieces that can be painted; without one, a confirmed version's pieces are shown only.
  const finishTarget = { ...p.target, stageId: TILESET_FINISH_STAGE }
  const [finish, setFinish] = useState<TileWorkspaceView | null>(null)
  // The draft hash the next pixel edit starts from: each edit waits for the one before and reads the new hash.
  const finishHash = useRef<string | null>(null)
  const pixelLine = useRef<Promise<void>>(Promise.resolve())
  // Pixel edits not saved yet, in the order they were drawn: one that cannot be sent stays here for 다시 시도.
  const pixelsWaiting = useRef<Parameters<typeof window.aixelStages.editTileWorkspace>[2][]>([])
  const [pixelsFailed, setPixelsFailed] = useState<string | null>(null)
  /** False when the draft could not be read: the pieces shown stay, and no edit is sent until it is read. */
  const readFinish = async (): Promise<boolean> => {
    let data: TileWorkspaceView | null
    try {
      data = await window.aixelStages.readTileWorkspace(finishTarget)
    } catch {
      finishHash.current = null
      return false
    }
    const usable = data?.tiles?.length === 16 ? data : null
    finishHash.current = usable?.hash ?? null
    setFinish(usable)
    return true
  }
  useEffect(() => { void readFinish() }, [root, assetId])
  const pieceUrls = finish?.tiles ? finish.tiles.map((id) => finish.cuts.find((cut) => cut.id === id)?.preview ?? '') : view?.pieces ?? null
  useEffect(() => {
    if (!pieceUrls) return setImages(null)
    let live = true
    void loadImages(pieceUrls).then((loaded) => { if (live) setImages(loaded) }, (cause: Error) => setError(cause.message))
    return () => { live = false }
  }, [pieceUrls?.join('\n')])
  const [mode, setMode] = useState<Mode>('paint')
  const [picked, setPicked] = useState<number | null>(null)
  const [pressed, setPressed] = useState<{ x: number; y: number } | null>(null)
  const [swapAt, setSwapAt] = useState<{ x: number; y: number } | null>(null)
  const [swaps, setSwaps] = useState<ReadonlyMap<string, number>>(new Map())
  // The pieces as this screen first saw them: a piece differs from them once it is painted, undone or redone here, so
  // 같은 맵으로 다시 검사 counts it whichever way it changed.
  const [beforeUrls, setBeforeUrls] = useState<string[] | null>(null)
  const [before, setBefore] = useState<HTMLImageElement[] | null>(null)
  if (finish?.tiles && pieceUrls && !beforeUrls) setBeforeUrls(pieceUrls)
  useEffect(() => {
    if (!beforeUrls) return
    let live = true
    void loadImages(beforeUrls).then((loaded) => { if (live) setBefore(loaded) }, () => undefined)
    return () => { live = false }
  }, [beforeUrls])
  const edited: ReadonlySet<number> = new Set(beforeUrls && pieceUrls ? pieceUrls.flatMap((url, i) => url !== beforeUrls[i] ? [i] : []) : [])
  const [pxColor, setPxColor] = useState<string | null>(null)
  const [pxTool, setPxTool] = useState<'pencil' | 'picker'>('pencil')
  const [pxNote, setPxNote] = useState('')
  const [check, setCheck] = useState<{ state: 'running' | 'done' | 'failed'; rows: StageCheck[]; note?: string } | null>(null)
  const remember = (patch: Partial<{ zoom: Zoom; area: TestMapArea | null; left: number; top: number }>) => {
    kept.set(key, { zoom, area: zoomArea, left: scroll.current.left, top: scroll.current.top, ...kept.get(key), ...patch })
  }

  const map = view?.map
  const T = view?.tileSize ?? 32
  const quarter = view?.quarter ?? false
  const size = map ? testMapPixels(map, T, quarter) : null
  const { underlay, picker: underPicker } = useUnderlay(p.target, T, !!view?.lower.empty)
  // Saves run one after another on the asset's save line, each from the revision the last one gave back.
  const save = (next: (file: TestMapFile) => TestMapFile | null): void => {
    const current = line.latest
    if (!current) return
    const changed = next(current)
    if (!changed) return
    line.latest = changed
    setView((shown) => shown && { ...shown, map: changed })
    saveInLine(line, changed, (file) => window.aixelStages.saveTestMap(p.target, file), saveState)
  }
  const saveState = (busy: boolean, failed: string | null): void => {
    setSaving(busy)
    setSaveFailed(failed)
  }
  const retrySave = (): void => retryInLine(line, async () => {
    const data = await window.aixelStages.readTestMap(p.target)
    if (!data) throw new Error('이 타일셋에는 시험 맵이 없습니다.')
    return data.map.revision
  }, (file) => window.aixelStages.saveTestMap(p.target, file), saveState)
  const lockedWhy = p.lockedWhy ?? (!map ? '시험 맵을 읽는 중' : null)

  const fitScale = size ? Math.max(0.1, Math.min((space.width - 32) / size.width, (space.height - 32) / size.height)) : 1
  const scale = zoom === 'fit' ? fitScale : zoom === 'area' && zoomArea
    ? Math.max(0.1, Math.min((space.width - 32) / zoomArea.width, (space.height - 32) / zoomArea.height)) : typeof zoom === 'number' ? zoom : fitScale
  const gridShown = grid && T * scale >= GRID_MIN_PX
  const setZoomTo = (value: Zoom, area: TestMapArea | null = null) => {
    setZoom(value)
    setZoomArea(area)
    if (area) scroll.current = { left: Math.max(0, area.x * scaleFor(area) - 16), top: Math.max(0, area.y * scaleFor(area) - 16) }
    remember({ zoom: value, area, left: scroll.current.left, top: scroll.current.top })
  }
  const scaleFor = (area: TestMapArea) => Math.max(0.1, Math.min((space.width - 32) / area.width, (space.height - 32) / area.height))

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target
      if (sizing || (target instanceof HTMLElement && (target.isContentEditable || target.matches('input, select, textarea')))) return
      const key = event.key.toLowerCase()
      const meta = event.metaKey || event.ctrlKey
      if (meta && key === 'z') {
        event.preventDefault()
        if (mode === 'paint' && !lockedWhy) save(event.shiftKey ? testMapRedo : testMapUndo)
        return
      }
      if (meta || event.altKey || mode === 'recheck') return
      if (mode === 'pixel') {
        if (key === 'i') setPxTool('picker')
        if (key === 'b') setPxTool('pencil')
        return
      }
      if (mode === 'place' && key !== 'h' && key !== 'z') return
      const picked = ({ b: 'brush', g: 'fill', e: 'erase', h: 'hand', z: 'zoom' } as const)[key]
      if (picked) setTool(picked)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const upperCount = map ? testMapUpperCount(map) : 0
  const tool_ = (id: TestMapTool, icon: Parameters<typeof IconButton>[0]['icon'], label: string, keyHint: string, paints: boolean) => ({
    id, icon, label, keyHint, pressed: tool === id, disabledWhy: paints ? lockedWhy : null, run: () => setTool(id)
  })
  const sideButton = (value: 0 | 1) => {
    const side = value ? view?.upper : view?.lower
    return <button type="button" className="tm-side" aria-pressed={ink === value} aria-label={side?.empty ? '빈 곳 칠하기' : `칠할 재질 · ${side?.name ?? ''}`}
      title={`${side?.name ?? ''} · ${value ? '위 재질' : '아래 재질'}${ink === value ? ' · 고름' : ''}`} onClick={() => { setInk(value); if (tool === 'erase' || tool === 'hand' || tool === 'zoom') setTool('brush') }}>
      {side?.picture ? <img src={side.picture} alt="" /> : <span className="tm-swatch" style={{ background: side?.color }} />}
      <span className="tm-side-name">{side?.name ?? ''}</span>
      <span className="tm-side-where">{value ? '위' : '아래'}</span>
    </button>
  }
  // 층: the name picks the layer (지형 is the one painted; 경계 is drawn by the app, so it cannot be picked), 보임 and
  // 잠금 are words.
  const layerRow = (name: string, note: string, on: boolean, setOn: ((on: boolean) => void) | null, locked: boolean) => <div className="tm-layer">
    <button type="button" className="tm-layer-name" aria-pressed={!locked} aria-disabled={locked || undefined}
      title={locked ? `${name} 층 · 앱이 그려서 고를 수 없음` : `${name} 층 고르기 · 고름`}>
      <b>{name}</b><span>{note}</span><span className="tm-layer-pick">{locked ? '' : '고름'}</span></button>
    <span className="tm-layer-toggles">
      <button type="button" className="ws-btn" aria-pressed={on} aria-disabled={!setOn || undefined}
        title={setOn ? `${name} 보이기 · ${on ? '보임' : '숨김'}` : `${name} 보이기 · 보임 · 칠하는 층이라 늘 보임`} onClick={() => setOn?.(!on)}>
        <Icon name={on ? 'eye' : 'eye_off'} size={16} />{on ? '보임' : '숨김'}</button>
      <span className="tm-layer-lock" title={`${name} 잠금 · ${locked ? '잠김' : '풀림'}`}><Icon name={locked ? 'lock' : 'unlock'} size={16} />{locked ? '잠김' : '풀림'}</span>
    </span>
  </div>

  // ── W82 T2: 배치 · 픽셀 · 재검사 ──
  const uses = map ? testMapUses(map) : Array<number>(16).fill(0)
  const places = map && picked !== null ? testMapPlaces(map, picked) : []
  const editedPlaces = map ? [...edited].flatMap((n) => testMapPlaces(map, n)) : []
  const pieceWhy = images ? null : '아직 16장이 없음 · 마무리에서 조각을 만든 뒤'
  const pixelWhy = pieceWhy ?? (finish ? null : '마무리 작업본이 없음 · 마무리 단계에서 작업본을 열면 고칠 수 있음')
  const pickedCut = finish?.tiles && picked !== null ? finish.cuts.find(({ id }) => id === finish.tiles![picked]) : undefined
  const goMode = (next: Mode): void => {
    setMode(next)
    setPressed(null)
    setSwapAt(null)
    if (next !== 'paint') setPictures(true)
    if (next === 'pixel' && picked === null) setPicked(uses.findIndex((n) => n > 0))
  }
  const pickPiece = (n: number): void => {
    if (swapAt && map) {
      const key = `${swapAt.x},${swapAt.y}`
      setSwaps((now) => {
        const next = new Map(now)
        if (n === testMapPiece(map, swapAt.x, swapAt.y)) next.delete(key)
        else next.set(key, n)
        return next
      })
      setSwapAt(null)
      return
    }
    setPicked(n)
    setPressed(null)
  }
  // Pixel edits go one after another, each from the hash the one before left, so a quick second stroke is saved too.
  // An edit is sent only from a draft hash read after the one before; when the draft cannot be read or the call fails,
  // it and the ones after it wait (저장 못 함 · 다시 시도) instead of being dropped. One the draft refuses is dropped
  // with its reason.
  const sendPixels = (): void => {
    pixelLine.current = untilSaved(pixelLine.current.then(async () => {
      while (pixelsWaiting.current.length) {
        if (!finishHash.current && !(await readFinish())) return setPixelsFailed('마무리 작업본을 다시 읽지 못함')
        const hash = finishHash.current
        if (!hash) return setPixelsFailed('마무리 작업본이 없음')
        try {
          const reply = await window.aixelStages.editTileWorkspace(finishTarget, hash, pixelsWaiting.current[0])
          if (!reply.ok) setPxNote(reply.error)
        } catch (cause) {
          return setPixelsFailed(failureWords(cause))
        }
        pixelsWaiting.current.shift()
        finishHash.current = null
        if (!(await readFinish()) && pixelsWaiting.current.length) return setPixelsFailed('마무리 작업본을 다시 읽지 못함')
      }
      setPixelsFailed(null)
    }))
  }
  const editPieces = (edit: Parameters<typeof window.aixelStages.editTileWorkspace>[2]): void => {
    setPxNote('')
    setCheck(null)
    pixelsWaiting.current.push(edit)
    sendPixels()
  }
  const paintPiece = (cells: TileInk[]): void => {
    if (!finish?.tiles || picked === null) return
    editPieces({ kind: 'paint', cut: finish.tiles[picked], cells })
  }
  const pieceHistory = (kind: 'undo' | 'redo'): void => {
    if (finish) editPieces({ kind })
  }
  // 같은 맵으로 다시 검사: the 마무리 check runs on the painted pieces, and the map shows before ↔ after on the same path.
  const recheck = async (): Promise<void> => {
    if (!finish) return
    goMode('recheck')
    setCheck({ state: 'running', rows: [] })
    // The check runs on the draft with every pixel edit drawn so far saved.
    await pixelLine.current
    if (pixelsWaiting.current.length || !finishHash.current) return setCheck({ state: 'failed', rows: [], note: '픽셀 저장 못 함 · 픽셀에서 다시 시도' })
    const hash = finishHash.current
    const started = await window.aixelRuns.startRun({ target: finishTarget, task: { kind: 'check', question: '알림 검사를 지금 작업본으로 다시 합니다' },
      worker: { type: 'app', job: 'script', name: '마무리 검사' }, seenDraftHash: hash })
    if (!started.ok) return setCheck({ state: 'failed', rows: [], note: started.error })
    // The result counts only once this run has ended: the checks already on the stage can carry the same hash.
    // A state that cannot be read a few times in a row ends the wait: the check is said unread, not left 「검사 중」.
    let run = started.run
    let unread = 0
    while (run.state === 'queued' || run.state === 'running') {
      await new Promise((resolve) => window.setTimeout(resolve, 500))
      const seen = (await window.aixelRuns.batchRuns(root, [run.runId]).catch(() => [])).find(({ runId }) => runId === run.runId)
      if (seen) {
        run = seen
        unread = 0
      } else if (++unread >= RECHECK_UNREAD_LIMIT) return setCheck({ state: 'failed', rows: [], note: CHECK_UNREAD })
    }
    if (run.state !== 'done') return setCheck({ state: 'failed', rows: [], note: run.failure?.reason ?? (run.state === 'canceled' ? '검사를 멈췄습니다' : '검사가 끝나지 않았습니다') })
    const read = await window.aixelStages.readStage(finishTarget).catch(() => null)
    const report = read?.ok ? read.stage.checks : null
    if (!read?.ok) return setCheck({ state: 'failed', rows: [], note: CHECK_UNREAD })
    if (report?.documentHash !== hash || (run.startedAt && report.checkedAt < run.startedAt)) return setCheck({ state: 'failed', rows: [], note: '이 작업본의 검사 결과가 없습니다' })
    setCheck({ state: 'done', rows: report.checks })
  }
  const blocks = check?.rows.filter(({ ok, level }) => !ok && level === 'block').length ?? 0
  const notes = check?.rows.filter(({ ok, level }) => !ok && level !== 'block').length ?? 0

  // The pressed place in map pixels (its piece's centre): a corner of square cells, or of diamonds in quarter view.
  const pressedAt = pressed && map ? quarter ? quarterMapPoint(pressed.x, pressed.y, map.rows, T) : { x: pressed.x * T, y: pressed.y * T } : null
  const pop = mode === 'place' && pressedAt && picked !== null && images ? <div className="tm-pop" role="dialog" aria-label={`조각 ${picked}`}
    style={{ left: Math.min(pressedAt.x * scale + 0.6 * T * scale, Math.max(0, (size?.width ?? 0) * scale - 250)), top: Math.max(4, pressedAt.y * scale - 1.9 * T * scale) }}
    onPointerDown={(event) => event.stopPropagation()}>
    <div className="tm-pop-head"><img src={pieceUrls?.[picked]} alt="" /><div><b>조각 {picked}</b></div></div>
    <div><span className="tm-pop-uses">맵에서 {places.length}곳</span><span className="tm-dim"> 에 쓰임 · 고치면 모두 바뀜</span></div>
    <button type="button" className="ws-btn" aria-disabled={!!pixelWhy || undefined} title={pixelWhy ?? '픽셀로 고치기 · 게임에도 반영'}
      onClick={() => { if (!pixelWhy) goMode('pixel') }}>픽셀로 고치기 · 게임에도 반영</button>
    <button type="button" className="ws-btn ws-btn-quiet" title="이 자리만 바꿔 보기 · 시험 전용"
      onClick={() => { setSwapAt(pressed); setPressed(null) }}>이 자리만 바꿔 보기</button>
    <span className="tm-dim">「이 자리만」은 시험 맵 전용 · 게임은 지형 칸으로 번호를 다시 셈</span>
  </div> : null

  const modeBar = <span className="tm-mode" role="group" aria-label="시험 맵 모드">
    {(['paint', 'place', 'pixel'] as const).map((value) => {
      const why = value === 'place' ? pieceWhy : value === 'pixel' ? pixelWhy : null
      return <button key={value} type="button" aria-pressed={mode === value || (mode === 'recheck' && value === 'place')} aria-disabled={!!why || undefined}
        title={why ? `${MODE_LABELS[value]} · ${why}` : MODE_LABELS[value]} onClick={() => { if (!why) goMode(value) }}>{MODE_LABELS[value]}</button>
    })}
  </span>
  const mapCanvas = (extra: Partial<React.ComponentProps<typeof TestMapCanvas>>) => map && view ? <TestMapCanvas map={map} tileSize={T} quarter={quarter}
    upperColor={view.upper.color} lowerColor={view.lower.color} lowerEmpty={view.lower.empty} underlay={underlay} edge={view.edge} pieces={images} pictures={pictures && !!images} border={border}
    grid={gridShown} half={half} scale={scale} tool={tool} brush={brush} ink={ink} editable={!lockedWhy} scroll={scroll.current}
    onScroll={(left, top) => { scroll.current = { left, top }; remember({ left, top }) }}
    onStroke={(next) => { setSwaps(new Map()); save((file) => testMapChanged(file, next)) }}
    onZoomArea={(area) => { if (area) setZoomTo('area', area); else setZoomTo(typeof zoom === 'number' ? (zoom === 4 ? 4 : zoom * 2 as 2 | 4) : 1) }}
    onArea={(width, height) => setSpace((now) => now.width === width && now.height === height ? now : { width, height })} {...extra} />
    : <div className="tw-empty" role={error ? 'alert' : undefined}>{error || '시험 맵을 읽는 중'}</div>

  let canvas: React.ReactNode
  if (mode === 'place') canvas = mapCanvas({ tool: tool === 'hand' || tool === 'zoom' ? tool : 'pick', editable: false, swaps, marks: places, pressed: swapAt ?? pressed, over: pop,
    onPickPlace: (place) => { if (!map) return; setPicked(testMapPiece(map, place.x, place.y)); setPressed(place); setSwapAt(null) } })
  else if (mode === 'recheck') canvas = mapCanvas({ tool: 'hand', editable: false, blue: editedPlaces,
    compare: before ? { pieces: before, before: '고치기 전', after: '고친 뒤' } : null })
  else if (mode === 'pixel' && pickedCut) {
    const miniScale = Math.min(480 / (size?.width ?? 16 * T), 320 / (size?.height ?? 10 * T))
    canvas = <div className="tm-pxview">
      <div className="tm-pxside"><b>조각 {picked} · 고친 픽셀은 바로 저장</b>
        <PiecePixels reference={reference} picture={pickedCut.preview} size={pickedCut.width} height={pickedCut.height} editable={pickedCut.editable} scale={Math.floor(416 / pickedCut.width)}
          color={pxColor ?? finish?.palette[0] ?? null} tool={pxTool} disabledWhy={lockedWhy} onPaint={paintPiece}
          onPickColor={(color) => { setPxColor(color); setPxTool('pencil') }} onLocked={() => setPxNote('잠근 픽셀(맞닿는 변 한 줄)은 칠하지 않음')} /></div>
      <div className="tm-pxside"><b>바뀔 자리 {places.length}곳 · 고치는 대로 보임</b>
        <div className="tm-mini" style={{ width: Math.round((size?.width ?? 0) * miniScale), height: Math.round((size?.height ?? 0) * miniScale) }}>
          {mapCanvas({ scale: miniScale, tool: 'hand', editable: false, grid: false, half: false, marks: places, onArea: () => undefined, pictures: true })}
        </div>
        <span className="tm-dim">잠근 픽셀(맞닿는 변 한 줄)은 칠해지지 않음</span></div>
    </div>
  } else canvas = mapCanvas({})

  const sheet = pieceUrls && images ? <PieceSheet pieces={pieceUrls} uses={uses} picked={picked} size={172} label="16장에서 고르기" onPick={pickPiece} /> : null
  const paintRight = <div className="tm-right">
    {edgeSaveFailed ? <p className="tm-size-warn" role="alert">경계 저장 못 함 · 저장 안 된 모양을 표시 중. {edgeSaveFailed}</p> : null}
    <h2>칠할 재질</h2>
    {sideButton(1)}
    {sideButton(0)}
    {underPicker}
    <p className="tm-dim">지우면 {view?.lower.name ?? '아래 재질'}{wordRo(view?.lower.name ?? '아래 재질')}</p>
    <h2>층</h2>
    {layerRow('경계', '자동', border, setBorder, true)}
    {layerRow('지형', '칠함', true, null, false)}
    <p className="tm-dim">경계는 앱이 그림 · 끄면 칠한 칸</p>
  </div>
  const pieceRight = <div className="tm-right">
    <h2>{swapAt ? '바꿔 볼 조각 고르기' : '16장에서 고르기'}</h2>
    {sheet}
    {picked !== null ? <div className="tm-row"><b>조각 {picked}</b><span>쓰인 자리 {uses[picked]}</span></div> : <p className="tm-dim">맵이나 시트에서 조각을 고름</p>}
    {swaps.size ? <div className="tm-row"><span>바꿔 본 자리</span><span>{swaps.size} · 시험 전용</span></div> : null}
    {mode === 'pixel' && finish ? <>
      <h2>팔레트 {finish.palette.length}색</h2>
      <div className="tm-palette" role="group" aria-label="팔레트">{finish.palette.map((color) => <button key={color} type="button" aria-label={color} title={color}
        aria-pressed={(pxColor ?? finish.palette[0]) === color} style={{ background: color }} onClick={() => { setPxColor(color); setPxTool('pencil') }} />)}</div>
    </> : null}
  </div>
  const recheckRight = <div className="tm-right">
    <h2>다시 검사</h2>
    <div className="tm-row"><span>칠한 맵</span><b>그대로</b></div>
    <div className="tm-row"><span>고친 조각</span><b>{edited.size}</b></div>
    <div className="tm-row"><span>바뀐 자리</span><b>{editedPlaces.length}</b></div>
    <h2>마무리 검사</h2>
    {check?.state === 'running' ? <p className="tm-dim">검사 중</p> : check?.state === 'failed' ? <><p className="tm-size-warn" role="alert">검사 실패 · {check.note}</p>
      <button type="button" className="ws-btn" onClick={() => void recheck()}>다시 검사</button></>
      : check ? <>{check.rows.filter(({ ok }) => !ok).map((row) => <div key={row.id} className="tm-row" title={row.text}><span>{row.label}</span>
        <b>{`${row.level === 'block' ? '막힘' : '알림'} ${row.amount}`}</b></div>)}
        <div className="tm-row"><span>통과</span><b>{check.rows.filter(({ ok }) => ok).length} / {check.rows.length}</b></div></> : null}
  </div>

  const state = mode === 'paint' ? (saveFailed ? '저장 못 함 · 다시 시도' : error ? '저장 실패' : saving ? '저장하는 중' : `${view?.upper.name ?? '위 재질'} ${upperCount}칸`)
    : mode === 'recheck' ? (check?.state === 'running' ? '검사 중' : check?.state === 'failed' ? '검사 실패' : `막힘 ${blocks} · 알림 ${notes}`)
    : picked === null ? '조각 고르기' : mode === 'pixel' ? `조각 ${picked} · ${pixelsFailed ? '저장 못 함 · 다시 시도' : pxNote ? '저장 안 됨' : '저장됨'}` : `조각 ${picked} · 맵에서 ${uses[picked]}곳`
  const retry: WorkspaceCommand | null = mode === 'paint' && saveFailed ? { id: 'retry', label: '다시 시도', run: retrySave, disabledWhy: saving ? '저장하는 중' : null }
    : mode === 'pixel' && pixelsFailed ? { id: 'retry', label: '다시 시도', run: sendPixels } : null
  const next: WorkspaceCommand | null = retry ?? (mode === 'paint' ? p.next
    : mode === 'recheck' ? { id: 'finish', label: '마무리로', run: p.onFinishStage, disabledWhy: check?.state === 'running' ? '검사 중' : null }
    : { id: 'recheck', label: '같은 맵으로 다시 검사', run: () => void recheck(), disabledWhy: edited.size ? null : '고친 조각 없음' })
  const pixelTools = [
    { id: 'pencil', icon: 'pencil' as const, label: '연필', keyHint: 'B', pressed: pxTool === 'pencil', run: () => setPxTool('pencil') },
    { id: 'picker', icon: 'picker' as const, label: '스포이트', keyHint: 'I', pressed: pxTool === 'picker', run: () => setPxTool('picker') }
  ]

  return <WorkspaceFrame root={root} crumbs={[{ label: '라이브러리', onClick: p.onLibrary }, { label: p.name }]}
    task="맵 칠하기" tasks={p.tasks}
    state={state}
    next={next}
    editMenu={[]}
    viewMenu={[
      ...(['fit', 1, 2, 4] as const).map((value) => ({ id: `zoom-${value}`, label: ZOOM_LABELS[value], on: zoom === value, run: () => setZoomTo(value) })),
      { id: 'grid', label: '게임 칸 선', on: grid, run: () => setGrid(!grid) },
      { id: 'half', label: '조각 격자', on: half, run: () => setHalf(!half) }
    ]}
    bar={<div className="tm-bar">
      {modeBar}
      {mode === 'paint' ? <>
        <span className="tm-size-anchor">
          <button ref={sizeButton} type="button" className="ws-btn" aria-expanded={sizing} aria-label={`시험 맵 크기 · ${map?.cols ?? 0} × ${map?.rows ?? 0}칸`}
            disabled={!!lockedWhy} title={lockedWhy ?? undefined} onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect()
              setSizeAt({ left: box.left, top: box.bottom + 6 })
              setSizing(!sizing)
            }}>
            <Icon name="size" size={16} />{map ? `${map.cols} × ${map.rows}칸` : '…'}</button>
          {sizing && map ? <SizeWindow map={map} tileSize={T} quarter={quarter} at={sizeAt} opener={sizeButton} onCancel={() => setSizing(false)} onApply={(cols, rows, grow) => {
            setSizing(false)
            setSwaps(new Map())
            save((file) => testMapChanged(file, testMapResize(file, cols, rows, grow)))
            setZoomTo('fit')
          }} /> : null}
        </span>
        <select className="ws-btn" aria-label="붓 크기" value={brush} onChange={(event) => setBrush(Number(event.target.value))}>
          {[1, 2, 3].map((n) => <option key={n} value={n}>붓 {n}칸</option>)}
        </select>
      </> : null}
      <span className="tm-sep" />
      <IconButton icon="grid" label="게임 칸 선" toggle={gridShown} pressed={gridShown} tip="below"
        disabledWhy={grid && !gridShown ? '이 배율에서는 칸이 촘촘해 숨김 · 1배 이상에서 보임' : null} onClick={() => setGrid(!grid)} />
      <IconButton icon="split" label="조각 격자(반 칸 옮김)" toggle={half} pressed={half} tip="below" onClick={() => setHalf(!half)} />
      <IconButton icon="image" label="조각 그림 입혀 보기" toggle={pictures && !!images} pressed={pictures && !!images} tip="below"
        disabledWhy={pieceWhy ?? (mode !== 'paint' ? '배치 · 픽셀에서는 늘 켜짐' : null)} onClick={() => setPictures(!pictures)} />
      {mode !== 'pixel' ? <><span className="tm-sep" />
        <select className="ws-btn" aria-label="배율" value={zoom === 'area' ? 'area' : String(zoom)}
          onChange={(event) => { const v = event.target.value; if (v !== 'area') setZoomTo(v === 'fit' ? 'fit' : Number(v) as 1 | 2 | 4) }}>
          {(['fit', 1, 2, 4] as const).map((value) => <option key={value} value={String(value)}>{ZOOM_LABELS[value]}</option>)}
          {zoom === 'area' ? <option value="area">고른 영역</option> : null}
        </select></> : null}
    </div>}
    tools={mode === 'pixel' ? <><ToolGroup tools={pixelTools} /><DesignReferenceButton control={reference} /></> : <>
      {mode === 'paint' ? <><ToolGroup tools={[tool_('brush', 'brush', '붓', 'B', true), tool_('fill', 'fill', '연결 영역 채우기', 'G', true), tool_('erase', 'eraser', view?.lower.empty ? '지우개 · 빈 곳으로' : '지우개 · 아래 재질로', 'E', true)]} />
        <ToolSep /></> : mode === 'place' ? <><ToolGroup tools={[{ id: 'pick', icon: 'cursor', label: '자리 누르기 · 그 조각 고르기', pressed: tool !== 'hand' && tool !== 'zoom', run: () => setTool('brush') }]} /><ToolSep /></> : null}
      <ToolGroup tools={[tool_('hand', 'hand', '손 · 끌어 옮기기', 'H', false), tool_('zoom', 'zoom_in', '확대 · 끌면 그 영역 맞춰 보기', 'Z', false),
        { id: 'fit', icon: 'fit', label: '맞춰 보기', pressed: zoom === 'fit', run: () => setZoomTo('fit') }]} />
    </>}
    right="wide"
    palette={mode === 'paint' ? paintRight : mode === 'recheck' ? recheckRight : pieceRight}
    canvas={canvas}
    checks={null}
    undo={mode === 'pixel'
      ? { id: 'undo', label: '되돌리기', disabledWhy: finish?.undo ? null : '되돌릴 픽셀 없음', run: () => pieceHistory('undo') }
      : { id: 'undo', label: '되돌리기', key: '⌘Z', disabledWhy: mode !== 'paint' ? '칠하기에서 되돌림' : lockedWhy ?? (map?.undo.length ? null : '되돌릴 칠하기 없음'), run: () => save(testMapUndo) }}
    redo={mode === 'pixel'
      ? { id: 'redo', label: '다시 하기', disabledWhy: finish?.redo ? null : '다시 할 픽셀 없음', run: () => pieceHistory('redo') }
      : { id: 'redo', label: '다시 하기', key: '⇧⌘Z', disabledWhy: mode !== 'paint' ? '칠하기에서 다시 함' : lockedWhy ?? (map?.redo.length ? null : '다시 할 칠하기 없음'), run: () => save(testMapRedo) }}
    note={mode === 'paint' ? (saveFailed || error || '끌어 그린 한 번 = 되돌리기 한 번')
      : mode === 'pixel' ? (pixelsFailed || pxNote || `조각 ${picked ?? ''}을 고치면 맵의 ${places.length}곳이 함께 바뀜`)
      : mode === 'recheck' ? `고친 조각 ${edited.size} · 바뀐 자리 ${editedPlaces.length}곳 · 파란 테두리`
      : swapAt ? '오른쪽 16장에서 이 자리에 놓아 볼 조각을 고름 · 시험 전용'
      : '어색한 자리를 누르거나 16장에서 고름'}
    info={map && size ? `${map.cols} × ${map.rows}칸 · ${size.width} × ${size.height} px · ${Number(scale.toFixed(2))}배${quarter ? ' · 쿼터뷰' : ''}` : ''} />
}
