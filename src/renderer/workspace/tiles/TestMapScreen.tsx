import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { StageTarget } from '../../../shared/stages'
import {
  TEST_MAP_GROW_LABELS, TEST_MAP_MAX, TEST_MAP_MIN, testMapChanged, testMapLost, testMapRedo, testMapResize, testMapSizeProblem,
  testMapUndo, testMapUpperCount, type TestMapCells, type TestMapFile, type TestMapGrow, type TestMapView
} from '../../../shared/tileTestMap'
import { Icon, IconButton } from '../../common/IconButton'
import type { WorkspaceCommand, WorkspaceTaskGroup } from '../contract'
import { WorkspaceFrame } from '../WorkspaceFrame'
import { ToolGroup, ToolSep } from '../WorkspaceTools'
import { TestMapCanvas, type TestMapArea, type TestMapTool } from './TestMapCanvas'
import './testMap.css'

type Props = {
  target: StageTarget
  name: string
  tasks: WorkspaceTaskGroup[]
  next: WorkspaceCommand | null
  onLibrary(): void
  /** Other work going on (a run): the map is shown but not painted. */
  lockedWhy: string | null
}

type Zoom = 'fit' | 1 | 2 | 4 | 'area'
const ZOOM_LABELS: Record<Exclude<Zoom, 'area'>, string> = { fit: '맞춰 보기', 1: '1배', 2: '2배', 4: '4배' }
/** Under this many screen px a 게임 칸 line is too dense to help. */
const GRID_MIN_PX = 20

// The scroll and zoom of each map, kept while the app is open.
const kept = new Map<string, { zoom: Zoom; area: TestMapArea | null; left: number; top: number }>()

function SizeWindow(p: { map: TestMapCells; tileSize: number; at: { left: number; top: number }; onCancel(): void; onApply(cols: number, rows: number, grow: TestMapGrow): void }): React.JSX.Element {
  const [cols, setCols] = useState(String(p.map.cols))
  const [rows, setRows] = useState(String(p.map.rows))
  const [grow, setGrow] = useState<TestMapGrow>('right-down')
  const c = Number(cols), r = Number(rows)
  const problem = testMapSizeProblem(c, r)
  const lost = problem ? 0 : testMapLost(p.map, c, r, grow)
  const same = c === p.map.cols && r === p.map.rows
  const px = (value: string) => Number.isFinite(Number(value)) ? String(Number(value) * p.tileSize) : ''
  const fromPx = (value: string) => String(Math.round(Number(value) / p.tileSize))
  const field = (label: string, value: string, set: (value: string) => void) => <div className="tm-size-row">
    <span>{label}</span>
    <input aria-label={`${label} 칸`} inputMode="numeric" value={value} onChange={(event) => set(event.target.value.replace(/\D/g, ''))} />
    <span>칸 =</span>
    <input aria-label={`${label} px`} inputMode="numeric" value={px(value)} onChange={(event) => set(fromPx(event.target.value.replace(/\D/g, '')))} />
    <span>px</span>
  </div>
  // Drawn over the window (not inside the second line), so opening it never moves the line's buttons.
  return createPortal(<div className="tm-size" role="dialog" aria-label="시험 맵 크기" style={{ left: p.at.left, top: p.at.top }}
    onKeyDown={(event) => { if (event.key === 'Escape') p.onCancel() }}>
    <strong>시험 맵 크기</strong>
    {field('가로', cols, setCols)}
    {field('세로', rows, setRows)}
    <div className="tm-size-row"><span>한 칸</span><span className="tm-size-fixed">{p.tileSize} px · 타일셋 설정</span></div>
    <label className="tm-size-row"><span>늘릴 쪽</span>
      <select className="ws-btn" aria-label="늘릴 쪽" value={grow} onChange={(event) => setGrow(event.target.value as TestMapGrow)}>
        {(Object.keys(TEST_MAP_GROW_LABELS) as TestMapGrow[]).map((key) => <option key={key} value={key}>{TEST_MAP_GROW_LABELS[key]}</option>)}
      </select>
    </label>
    <span className={problem || lost ? 'tm-size-warn' : 'tm-size-note'} role={problem || lost ? 'alert' : undefined}>
      {problem ?? (lost ? `밖으로 나가는 위 재질 ${lost}칸` : `${TEST_MAP_MIN}~${TEST_MAP_MAX}칸 · 늘린 칸은 아래 재질`)}
    </span>
    <div className="tm-size-actions">
      <button type="button" className="ws-btn" onClick={p.onCancel}>취소</button>
      <button type="button" className="ws-btn tm-apply" disabled={!!problem || same} title={same ? '크기가 같습니다' : problem ?? undefined}
        onClick={() => p.onApply(c, r, grow)}>적용</button>
    </div>
  </div>, document.body)
}

export function TestMapScreen(p: Props): React.JSX.Element {
  const { root, assetId } = p.target
  const key = `${root}\n${assetId}`
  const [view, setView] = useState<TestMapView | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [tool, setTool] = useState<TestMapTool>('brush')
  const [brush, setBrush] = useState(1)
  const [ink, setInk] = useState<0 | 1>(1)
  const [grid, setGrid] = useState(true)
  const [half, setHalf] = useState(false)
  const [pictures, setPictures] = useState(false)
  const [border, setBorder] = useState(true)
  const [sizing, setSizing] = useState(false)
  const [sizeAt, setSizeAt] = useState({ left: 0, top: 0 })
  const [zoom, setZoom] = useState<Zoom>(kept.get(key)?.zoom ?? 'fit')
  const [zoomArea, setZoomArea] = useState<TestMapArea | null>(kept.get(key)?.area ?? null)
  const [space, setSpace] = useState({ width: 1056, height: 592 })
  const scroll = useRef({ left: kept.get(key)?.left ?? 0, top: kept.get(key)?.top ?? 0 })
  const [images, setImages] = useState<HTMLImageElement[] | null>(null)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const savedRevision = useRef(0)

  useEffect(() => {
    let live = true
    window.aixelStages.readTestMap(p.target).then((data) => {
      if (!live) return
      if (!data) return setError('이 타일셋에는 시험 맵이 없습니다.')
      savedRevision.current = data.map.revision
      setView(data)
    },
      (cause: unknown) => { if (live) setError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { live = false }
  }, [root, assetId])
  useEffect(() => {
    if (!view?.pieces) return setImages(null)
    let live = true
    void Promise.all(view.pieces.map((url) => new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve(image)
      image.onerror = () => reject(new Error('조각 그림을 열 수 없습니다.'))
      image.src = url
    }))).then((loaded) => { if (live) setImages(loaded) }, (cause: Error) => setError(cause.message))
    return () => { live = false }
  }, [view?.pieces])
  const remember = (patch: Partial<{ zoom: Zoom; area: TestMapArea | null; left: number; top: number }>) => {
    kept.set(key, { zoom, area: zoomArea, left: scroll.current.left, top: scroll.current.top, ...kept.get(key), ...patch })
  }

  const map = view?.map
  const T = view?.tileSize ?? 32
  // Saves run one after another, each from the revision the last one gave back. `latest` is the map as painted, which
  // can be ahead of the last saved revision.
  const latest = useRef<TestMapFile | null>(null)
  if (map && !latest.current) latest.current = map
  const save = (next: (file: TestMapFile) => TestMapFile | null): void => {
    const current = latest.current
    if (!current) return
    const changed = next(current)
    if (!changed) return
    latest.current = changed
    setView((shown) => shown && { ...shown, map: changed })
    queue.current = queue.current.then(async () => {
      setSaving(true)
      const reply = await window.aixelStages.saveTestMap(p.target, { ...changed, revision: savedRevision.current })
      setSaving(false)
      if (!reply.ok) return setError(reply.error)
      setError('')
      savedRevision.current = reply.map.revision
    })
  }
  const lockedWhy = p.lockedWhy ?? (!map ? '시험 맵을 읽는 중' : null)

  const fitScale = map ? Math.max(0.1, Math.min((space.width - 32) / (map.cols * T), (space.height - 32) / (map.rows * T))) : 1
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
      if (sizing || (event.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(event.target.tagName))) return
      const meta = event.metaKey || event.ctrlKey
      if (meta && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (!lockedWhy) save(event.shiftKey ? testMapRedo : testMapUndo)
        return
      }
      if (meta || event.altKey) return
      const picked = ({ b: 'brush', g: 'fill', e: 'erase', h: 'hand', z: 'zoom' } as const)[event.key.toLowerCase()]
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
    return <button type="button" className="tm-side" aria-pressed={ink === value} aria-label={`칠할 재질 · ${side?.name ?? ''}`}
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

  return <WorkspaceFrame root={root} crumbs={[{ label: '라이브러리', onClick: p.onLibrary }, { label: p.name }]}
    task="길 칠하기" tasks={p.tasks}
    state={error ? '저장 실패' : saving ? '저장하는 중' : `${view?.upper.name ?? '위 재질'} ${upperCount}칸`}
    next={p.next}
    editMenu={[]}
    viewMenu={[
      ...(['fit', 1, 2, 4] as const).map((value) => ({ id: `zoom-${value}`, label: ZOOM_LABELS[value], on: zoom === value, run: () => setZoomTo(value) })),
      { id: 'grid', label: '게임 칸 선', on: grid, run: () => setGrid(!grid) },
      { id: 'half', label: '조각 격자', on: half, run: () => setHalf(!half) }
    ]}
    bar={<div className="tm-bar">
      <span className="tm-size-anchor">
        <button type="button" className="ws-btn" aria-expanded={sizing} aria-label={`시험 맵 크기 · ${map?.cols ?? 0} × ${map?.rows ?? 0}칸`}
          disabled={!!lockedWhy} title={lockedWhy ?? undefined} onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect()
            setSizeAt({ left: box.left, top: box.bottom + 6 })
            setSizing(!sizing)
          }}>
          <Icon name="size" size={16} />{map ? `${map.cols} × ${map.rows}칸` : '…'}</button>
        {sizing && map ? <SizeWindow map={map} tileSize={T} at={sizeAt} onCancel={() => setSizing(false)} onApply={(cols, rows, grow) => {
          setSizing(false)
          save((file) => testMapChanged(file, testMapResize(file, cols, rows, grow)))
          setZoomTo('fit')
        }} /> : null}
      </span>
      <select className="ws-btn" aria-label="붓 크기" value={brush} onChange={(event) => setBrush(Number(event.target.value))}>
        {[1, 2, 3].map((n) => <option key={n} value={n}>붓 {n}칸</option>)}
      </select>
      <span className="tm-sep" />
      <IconButton icon="grid" label="게임 칸 선" toggle={gridShown} pressed={gridShown} tip="below"
        disabledWhy={grid && !gridShown ? '이 배율에서는 칸이 촘촘해 숨김 · 1배 이상에서 보임' : null} onClick={() => setGrid(!grid)} />
      <IconButton icon="split" label="조각 격자(반 칸 옮김)" toggle={half} pressed={half} tip="below" onClick={() => setHalf(!half)} />
      <IconButton icon="image" label="조각 그림 입혀 보기" toggle={pictures && !!images} pressed={pictures && !!images} tip="below"
        disabledWhy={images ? null : '아직 16장이 없음 · 마무리에서 조각을 만들면 켤 수 있음'} onClick={() => setPictures(!pictures)} />
      <span className="tm-sep" />
      <select className="ws-btn" aria-label="배율" value={zoom === 'area' ? 'area' : String(zoom)}
        onChange={(event) => { const v = event.target.value; if (v !== 'area') setZoomTo(v === 'fit' ? 'fit' : Number(v) as 1 | 2 | 4) }}>
        {(['fit', 1, 2, 4] as const).map((value) => <option key={value} value={String(value)}>{ZOOM_LABELS[value]}</option>)}
        {zoom === 'area' ? <option value="area">고른 영역</option> : null}
      </select>
    </div>}
    tools={<>
      <ToolGroup tools={[tool_('brush', 'brush', '붓', 'B', true), tool_('fill', 'fill', '연결 영역 채우기', 'G', true), tool_('erase', 'eraser', '지우개 · 아래 재질로', 'E', true)]} />
      <ToolSep />
      <ToolGroup tools={[tool_('hand', 'hand', '손 · 끌어 옮기기', 'H', false), tool_('zoom', 'zoom_in', '확대 · 끌면 그 영역 맞춰 보기', 'Z', false),
        { id: 'fit', icon: 'fit', label: '맞춰 보기', pressed: zoom === 'fit', run: () => setZoomTo('fit') }]} />
    </>}
    right="list"
    palette={<div className="tm-right">
      <h2>칠할 재질</h2>
      {sideButton(1)}
      {sideButton(0)}
      <p className="tm-dim">지우면 {view?.lower.name ?? '아래 재질'}로</p>
      <h2>층</h2>
      {layerRow('경계', '자동', border, setBorder, true)}
      {layerRow('지형', '칠함', true, null, false)}
      <p className="tm-dim">경계는 앱이 그림 · 끄면 칠한 칸</p>
    </div>}
    canvas={map && view ? <TestMapCanvas map={map} tileSize={T} upperColor={view.upper.color} lowerColor={view.lower.color}
      pieces={images} pictures={pictures && !!images} border={border} grid={gridShown} half={half} scale={scale} tool={tool} brush={brush} ink={ink}
      editable={!lockedWhy} scroll={scroll.current}
      onScroll={(left, top) => { scroll.current = { left, top }; remember({ left, top }) }}
      onStroke={(next) => save((file) => testMapChanged(file, next))}
      onZoomArea={(area) => { if (area) setZoomTo('area', area); else setZoomTo(typeof zoom === 'number' ? (zoom === 4 ? 4 : zoom * 2 as 2 | 4) : 1) }}
      onArea={(width, height) => setSpace((now) => now.width === width && now.height === height ? now : { width, height })} />
      : <div className="tw-empty" role={error ? 'alert' : undefined}>{error || '시험 맵을 읽는 중'}</div>}
    checks={null}
    undo={{ id: 'undo', label: '되돌리기', key: '⌘Z', disabledWhy: lockedWhy ?? (map?.undo.length ? null : '되돌릴 칠하기 없음'), run: () => save(testMapUndo) }}
    redo={{ id: 'redo', label: '다시 하기', key: '⇧⌘Z', disabledWhy: lockedWhy ?? (map?.redo.length ? null : '다시 할 칠하기 없음'), run: () => save(testMapRedo) }}
    note={error || '끌어 그린 한 번 = 되돌리기 한 번'}
    info={map ? `${map.cols} × ${map.rows}칸 · ${map.cols * T} × ${map.rows * T} px · ${Number(scale.toFixed(2))}배` : ''} />
}
