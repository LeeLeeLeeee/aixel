import { useEffect, useRef, useState } from 'react'
import { MATERIAL_FINISH_STAGE, TILESET_FINISH_STAGE, tilesetCanvas, type TileKindSettings } from '../../shared/tileKinds'
import type { RunResult } from '../../shared/runs'
import type { CellPoint, StageCheck, StageTarget, StageView } from '../../shared/stages'
import type { TileWorkspaceEdit, TileWorkspaceView } from '../../shared/tileWorkspace'
import { Band } from '../stage/TileMotionCard'
import { TileCanvas, type TileCanvasMode, type TileCanvasPart } from './TileCanvas'
import { ErrorCanvasArrival } from '../errors/ErrorPicture'
import { WorkspaceFrame } from './WorkspaceFrame'
import type { WorkspaceCommand } from './contract'
import { assetViewOf, onSettingsArrival, placeOf, rememberAssetView, rememberPlace } from './place'
import { WorkspaceTimeline } from './timeline/WorkspaceTimeline'
import { timelineFrameIndex, timelineSpans, useTimelinePlayback } from './timeline/playback'
import './tileWorkspace.css'
import { IconButton, type IconName } from '../common/IconButton'
import { hasTestMap, testMapUpperCount } from '../../shared/tileTestMap'
import { TestMapScreen } from './tiles/TestMapScreen'
import { BaseMapScreen } from './tiles/BaseMapScreen'

type Props = {
  target: StageTarget
  kind: TileKindSettings['kind']
  name: string
  stages: StageView[]
  stage: StageView
  busy: boolean
  going: boolean
  waiting: boolean
  result: RunResult | null
  next: WorkspaceCommand | null
  /**
   * W82: the stage's newest run failed: its reason and what can be done next, said in place of the picture (or on the
   * second line over a picture kept from before); `also`: a way that is not a button here.
   */
  failed?: { title: string; reason: string; actions: WorkspaceCommand[]; also?: string; openError?: () => void } | null
  message: string | null
  onLibrary(): void
  onStage(id: string): void
  onPick(id: string): void
  onEdit(view: StageView): void
  onRegion?: (cut: string, layer: string, cells: CellPoint[], reason: string) => void
  onRecheck?: () => void
  settings: React.ReactNode
  worker: React.ReactNode
  candidate?: {
    view: TileWorkspaceView
    onPaint(edit: Extract<TileWorkspaceEdit, { kind: 'paint' }>): Promise<void>
    onFillHoles?(cut: string): void
  }
}

const draftLabels = { material: '재질', tileset: '타일셋', wall: '벽 세트' }

// W82 T1: whether an asset's 길 칠하기 tab is the open one, kept while the app is open (stage tabs close it).
const mapOpenOf = new Map<string, boolean>()

export function TileWorkspace(p: Props): React.JSX.Element {
  const { target, stage, result } = p
  const { root, assetId, stageId } = target
  const place = useRef(placeOf(root, assetId, stageId))
  // W82: the zoom and scroll last used on this asset in any 단계 come first (the tile zoom is a step over each picture's
  // own fit, so it carries between pictures of different sizes).
  const carried = useRef(assetViewOf(root, assetId, 0, 0))
  const [view, setView] = useState<TileWorkspaceView | null>(null)
  const [selected, setSelected] = useState(place.current?.frameId ?? '')
  const [zoom, setZoom] = useState(carried.current?.zoom ?? place.current?.view?.zoom ?? 5)
  const [repeat, setRepeat] = useState(2)
  const [grid, setGrid] = useState(true)
  const [mode, setMode] = useState<TileCanvasMode>('paint')
  const [draftLayout, setDraftLayout] = useState<'room' | 'sheet' | 'cut'>('room')
  const [repairLayout, setRepairLayout] = useState<'room' | 'sheet' | 'cut'>('cut')
  const layout = p.candidate ? repairLayout : draftLayout
  const setLayout = p.candidate ? setRepairLayout : setDraftLayout
  useEffect(() => {
    if (!p.candidate) {
      setRepairLayout('cut')
      setMode((current) => current === 'protected-repair' ? 'paint' : current)
    }
  }, [!!p.candidate])
  const [showSettings, setShowSettings] = useState(false)
  useEffect(() => onSettingsArrival(root, assetId, stageId, () => setShowSettings(true)), [root, assetId, stageId])
  const [compare, setCompare] = useState(false)
  const [corrections, setCorrections] = useState(false)
  const [color, setColor] = useState<string | null>(null)
  const [region, setRegion] = useState<CellPoint[]>([])
  const [reason, setReason] = useState('')
  const [pickedCheck, setPickedCheck] = useState<number | null>(null)
  useEffect(() => {
    setPickedCheck(null)
    setMode((current) => current === 'protected-repair' ? 'paint' : current)
  }, [result?.runId])
  const [pairNo, setPairNo] = useState(0)
  const [focus, setFocus] = useState<(CellPoint & { serial: number }) | null>(null)
  const [note, setNote] = useState('')
  const [editing, setEditing] = useState(false)
  const [placed, setPlaced] = useState<Record<number, string>>({})
  const [playing, setPlaying] = useState(false)
  const [loop, setLoop] = useState(true)
  const scroll = useRef({ left: (carried.current ?? place.current?.view)?.scrollLeft ?? 0, top: (carried.current ?? place.current?.view)?.scrollTop ?? 0 })
  const hash = stage.def.candidates ? undefined : stage.draft?.documentHash
  const checkedAt = p.kind === 'wall' ? stage.checks?.checkedAt : undefined
  useEffect(() => {
    let live = true
    if (hash) void window.aixelStages.readTileWorkspace({ root, assetId, stageId }).then(
      (data) => { if (live) setView(data) },
      (error: unknown) => { if (live) setNote(error instanceof Error ? error.message : String(error)) }
    )
    return () => { live = false }
  }, [root, assetId, stageId, hash, checkedAt])

  const work = p.candidate?.view ?? (view?.hash === hash ? view : null)
  const cuts = work?.cuts ?? []
  const cut = cuts.find(({ id }) => id === selected) ?? cuts[0]
  const palette = work?.palette ?? []
  const ink = color && palette.includes(color) ? color : palette[0] ?? null
  const blocked = [...(result?.tileProtection ?? []), ...(result?.tileChecks ?? []), ...(!p.waiting ? stage.checks?.checks ?? [] : [])].filter(({ ok }) => !ok)
  const finding = pickedCheck === null ? undefined : blocked[pickedCheck]
  const pair = finding?.tilePairs?.[pairNo]
  const check = pair && finding ? { ...finding, areas: undefined, cells: pair } : finding
  const savedMotion = stage.kindPanel?.tileMotion
  const motion = p.candidate || p.going || check ? null : p.waiting ? result?.tileMotion : savedMotion
  const draftPicture = stage.draft?.preview ?? stage.versions.at(-1)?.preview
  const design = stage.design?.candidates ?? []
  const designPicture = design.find(({ id }) => id === stage.design?.pickedId) ?? design[0]
  const settings = work?.settings ?? p.stages.find(({ kindPanel }) => kindPanel?.tileSettings)?.kindPanel?.tileSettings
  // W82 T1: a 16-piece tileset (not quarter view) has a 시험 맵; the main process says so with the map itself.
  const [mapOn, setMapOn] = useState(settings?.kind === 'tileset' && hasTestMap(settings.tileset))
  const mapKey = `${root}\n${assetId}`
  const [mapOpen, setMapOpen] = useState(mapOpenOf.get(mapKey) ?? false)
  const openMap = (open: boolean) => { mapOpenOf.set(mapKey, open); setMapOpen(open) }
  const [painted, setPainted] = useState(false)
  useEffect(() => {
    if (p.kind === 'material' && !mapOpen) {
      let live = true
      // W82 T3: every material has a 바탕과 장식 map (its variants mixed by ratio); 끝 once it is confirmed.
      void window.aixelStages.readBaseMap(target).then((data) => {
        if (!live) return
        setMapOn(!!data)
        setPainted(!!data?.map.confirmed)
      }, () => undefined)
      return () => { live = false }
    }
    if (p.kind !== 'tileset' || mapOpen) return
    let live = true
    void window.aixelStages.readTestMap(target).then((data) => {
      if (!live) return
      setMapOn(!!data)
      setPainted(!!data && testMapUpperCount(data.map) > 0)
    }, () => undefined)
    return () => { live = false }
  }, [p.kind, mapOpen, root, assetId])
  const room = work?.room ?? (!p.candidate ? stage.kindPanel?.review.find(({ label }) => label.includes('견본 방'))?.image : null)
  const placements = work?.placements ?? []
  const locked = p.busy || p.going || editing || (!!stage.heldWhy && !p.candidate)
  const canEdit = !!work && !locked && (!p.waiting || !!p.candidate)
  const canRegion = canEdit && !p.candidate && !!p.onRegion
  const hold = (frameId: string, scale: number) => {
    const shown = { zoom: scale, scrollLeft: scroll.current.left, scrollTop: scroll.current.top }
    rememberPlace(root, { assetId, stageId, frameId, view: shown })
    rememberAssetView(root, assetId, 0, 0, shown)
  }
  const pick = (id: string) => {
    if (id !== cut?.id) setRegion([])
    setSelected(id)
    hold(id, zoom)
  }
  const scale = (value: number) => {
    const next = Math.max(1, Math.min(24, value))
    setZoom(next)
    hold(cut?.id ?? '', next)
  }
  const edit = async (change: TileWorkspaceEdit) => {
    if (!work || !canEdit) return
    setNote('')
    setEditing(true)
    try {
      if (p.candidate && change.kind === 'paint') await p.candidate.onPaint(change)
      else if (!p.candidate) {
        const reply = await window.aixelStages.editTileWorkspace(target, work.hash, change)
        if (reply.ok) p.onEdit(reply.stage)
        else setNote(reply.error)
      }
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    } finally {
      setEditing(false)
    }
  }

  let width = cut?.width ?? designPicture?.width ?? 1
  let height = cut?.height ?? designPicture?.height ?? 1
  let parts: TileCanvasPart[] = cut ? [{ cut: cut.id, x: 0, y: 0, picture: cut }] : []
  let background: string | undefined
  let canvasLabel = '픽셀 작업 캔버스'
  let repeatCanvas = false
  const repairMode = mode === 'protected-repair' && !!cut?.protectedRepair
  const activeTool = repairMode ? mode : p.candidate || mode === 'protected-repair' ? 'paint' : mode
  let canvasMode: TileCanvasMode = canEdit ? activeTool : 'view'
  const crop = canEdit && mode === 'crop' ? work?.crop : null
  const compose = stage.def.candidates && designPicture?.tileJoinCorrections !== undefined
  const resultPicture = !!result && !p.candidate
  if (compose || (designPicture && !work)) {
    background = designPicture.preview ?? undefined
    canvasMode = 'view'
    canvasLabel = compose ? '합성 견본 방' : `${draftLabels[p.kind]} 시안`
  } else if (crop) {
    width = crop.width
    height = crop.height
    background = crop.preview
    canvasLabel = '재질 자동 사각형'
  } else if (cut && p.kind === 'material' && !resultPicture) {
    width *= repeat
    height *= repeat
    parts = Array.from({ length: repeat ** 2 }, (_, i) => ({ cut: cut.id, x: i % repeat * cut.width, y: Math.floor(i / repeat) * cut.height, picture: cut }))
    canvasLabel = `재질 ${repeat}×${repeat} 반복`
    repeatCanvas = true
  } else if (!resultPicture && settings?.kind === 'tileset' && placements.length && layout !== 'cut') {
    ;({ width, height } = tilesetCanvas(settings.tileset))
    parts = placements.flatMap((position, index) => {
      const id = placed[index] ?? position.cut
      const picture = cuts.find(({ id: value }) => value === id)
      return picture ? [{ ...position, cut: id, picture }] : []
    })
    canvasLabel = settings.tileset.view === 'quarter' ? '쿼터뷰 견본 방' : '타일셋 견본 방'
  }
  if (resultPicture && result.tileResultSize) ({ width, height } = result.tileResultSize)
  if (pair && placements.length && settings?.kind === 'tileset') {
    ;({ width, height } = tilesetCanvas(settings.tileset))
    parts = placements.flatMap((position) => {
      const picture = cuts.find(({ id }) => id === position.cut)
      return picture ? [{ ...position, picture }] : []
    })
  }
  const normalScale = stage.def.candidates ? Math.min(5, 560 / Math.max(width, height))
    : placements.length && layout === 'room' ? Math.min(5, Math.max(1, Math.floor(920 / width))) : 5
  const canvasScale = zoom / 5 * normalScale

  const columns = motion
    ? motion.durations.map((durationMs, i) => ({ id: String(i), label: `${i + 1}컷`, durationMs }))
    : cuts.map(({ id }, i) => ({ id, label: p.kind === 'material' ? `변형 ${i + 1}` : `조각 ${i + 1}`, blocked: blocked.some((value) => value.frameId === id) }))
  const spans = timelineSpans(columns)
  const playback = useTimelinePlayback({ startMs: 0, endMs: spans.at(-1)?.endMs ?? 0, selectedMs: spans[Number(selected)]?.startMs ?? 0,
    playing, setPlaying, repeat: loop, setRepeat: setLoop })
  const motionFrame = Math.max(0, timelineFrameIndex(spans, playback.sceneMs))
  const showMotion = motion && (motion.island || motion.river)
  const showRoom = p.kind === 'wall' && layout === 'room' && room && !resultPicture
  // The canvas shows a picture (else a failure is said in its place).
  const hasPicture = !!(showMotion || showRoom || resultPicture || result?.afterPreview || draftPicture || parts.length || background || check)
  const tools = [
    ...(work?.crop && !p.candidate ? [{ id: 'crop', label: '사각형 옮기기', icon: 'move' }] : []),
    ...(placements.length && !p.candidate ? [{ id: 'arrange', label: '칸 배치', icon: 'grid' }] : []),
    { id: 'paint', label: '픽셀 칠하기', icon: 'pencil' },
    ...(cut?.protectedRepair ? [{ id: 'protected-repair', label: '보호 칸 고치기', icon: 'shield' }] : []),
    ...(p.kind === 'material' && !p.candidate ? [{ id: 'horizontal', label: '가로 쌍 고치기', icon: 'side' }, { id: 'vertical', label: '세로 쌍 고치기', icon: 'stack' }] : []),
    ...(canRegion ? [{ id: 'region', label: 'AI 영역', icon: 'wand' }] : [])
  ] as { id: TileCanvasMode; label: string; icon: IconName }[]
  const focusCheck = (index: number, item: StageCheck, pairIndex = 0) => {
    setPickedCheck(index)
    setPairNo(pairIndex)
    setMode('paint')
    if (item.tilePairs?.length) setLayout('room')
    else if (item.frameId && cuts.some(({ id }) => id === item.frameId)) {
      pick(item.frameId)
      setLayout('cut')
    } else if (p.kind === 'wall') setLayout('sheet')
    const points = item.tilePairs?.[pairIndex]
    const at = points ? { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 }
      : item.cells[0] ?? item.areas?.[0]
    if (at) {
      setZoom((current) => Math.max(8, current))
      setFocus((current) => ({ x: at.x, y: at.y, serial: (current?.serial ?? 0) + 1 }))
    }
  }
  const emptyText = p.kind === 'tileset' && stage.def.candidates ? '확정 재질 두 장을 고르거나 글로 섬 시안을 요청하세요.' : '아직 그림이 없습니다.'
  const paints = canEdit && (canvasMode === 'paint' || canvasMode === 'protected-repair' || canvasMode === 'horizontal' || canvasMode === 'vertical')
  // W82: 시안 and pieces are not time: they are a list in the right column (176), each with its picture and its words
  // (고름 · 지금, 견본 방 쓰임, 검사). The timeline stays for 움직이는 타일 only.
  const useCount = (id: string): number => placements.filter((at, index) => (placed[index] ?? at.cut) === id).length
  const listItems = stage.def.candidates ? design.map(({ id, number, preview }) => ({ id, name: `시안 ${number}`, preview,
    words: id === stage.design?.pickedId ? '고름' : '', current: id === stage.design?.pickedId }))
    : motion ? [] : cuts.map(({ id, preview }, i) => ({ id, name: columns[i]?.label ?? `조각 ${i + 1}`, preview, current: id === cut?.id,
      words: [id === cut?.id ? '지금' : '', placements.length ? `쓰임 ${useCount(id)}곳` : '', blocked.filter(({ frameId }) => frameId === id).map(({ label }) => label).join(' · ')].filter(Boolean).join(' · ') }))
  const pickItem = (id: string): void => {
    if (stage.def.candidates) return p.onPick(id)
    setPlaying(false)
    pick(id)
  }
  const pieceList = listItems.length ? <div className="tw-list" role="group" aria-label={stage.def.candidates ? '시안' : p.kind === 'material' ? '변형' : '조각'}>
    {listItems.map((item) => <button key={item.id} type="button" className="tw-list-item" aria-label={item.name} aria-pressed={item.current}
      title={item.words || undefined} onClick={() => pickItem(item.id)}>
      <img className="tw-thumb" src={item.preview ?? undefined} alt="" />
      <span className="tw-list-name">{item.name}</span>
      <span className="tw-list-words">{item.words}</span>
    </button>)}
  </div> : null
  const uses = !stage.def.candidates && placements.length && cut ? ` · 쓰임 ${useCount(cut.id)}곳` : ''
  const stageTabs = p.stages.map((item) => ({ id: item.def.id, label: item.def.label, current: !mapOpen && item.def.id === stageId,
    status: item.state === 'confirmed' ? '끝' : !mapOpen && item.def.id === stageId ? '지금' : '남음', open: () => { openMap(false); p.onStage(item.def.id) } }))
  const mapTab = mapOn ? [{ id: 'test-map', label: p.kind === 'material' ? '바탕과 장식' : '길 칠하기', current: mapOpen,
    status: mapOpen ? '지금' : painted ? '끝' : '남음', open: () => openMap(true) }] : []
  const tasks = [{ tasks: p.kind === 'material' ? [...stageTabs, ...mapTab] : [...mapTab, ...stageTabs] }]
  if (mapOn && mapOpen && p.kind === 'material') {
    return <BaseMapScreen key={assetId} target={target} name={p.name} tasks={tasks} onLibrary={p.onLibrary}
      lockedWhy={p.going ? '실행 중에는 바꾸지 않음' : null}
      onMaterialStage={(frameId) => {
        // The picked variant opens in 마무리, whether that stage is open now or opens next.
        if (frameId) {
          rememberPlace(root, { ...(placeOf(root, assetId, MATERIAL_FINISH_STAGE) ?? {}), assetId, stageId: MATERIAL_FINISH_STAGE, frameId })
          if (stageId === MATERIAL_FINISH_STAGE) setSelected(frameId)
        }
        openMap(false)
        p.onStage(MATERIAL_FINISH_STAGE)
      }} />
  }
  if (mapOn && mapOpen) {
    const first = p.stages[0]
    return <TestMapScreen key={assetId} target={target} name={p.name} tasks={tasks} onLibrary={p.onLibrary}
      lockedWhy={p.going ? '실행 중에는 칠하지 않음' : null}
      next={first ? { id: 'to-pieces', label: '16장 만들기로', run: () => { openMap(false); p.onStage(first.def.id) } } : null}
      onFinishStage={() => { openMap(false); p.onStage(TILESET_FINISH_STAGE) }} />
  }
  return <WorkspaceFrame root={root} crumbs={[{ label: '라이브러리', onClick: p.onLibrary }, { label: p.name }]}
    task={stage.def.label} tasks={tasks}
    state={p.going ? '실행 중' : p.failed ? '실행 실패' : p.candidate ? '후보 손질 중' : p.waiting ? '결과 확인' : stage.state === 'confirmed' ? '확정함' : work ? '작업본' : draftLabels[p.kind]}
    next={p.next}
    editMenu={[{ id: 'setup', label: '작업 값·실행', run: () => setShowSettings(true) }]}
    viewMenu={[{ id: 'zoomIn', label: '확대', run: () => scale(zoom + 1) }, { id: 'zoomOut', label: '축소', run: () => scale(zoom - 1) },
      ...(repeatCanvas ? [{ id: 'grid', label: '격자', on: grid, run: () => setGrid(!grid) }] : [])]}
    bar={<div className="tw-bar">
      {p.failed && hasPicture ? <><span className="tw-failed-line" role="alert">{p.failed.title} · {p.failed.reason}</span>
        {p.failed.openError && <button type="button" className="ws-btn" onClick={p.failed.openError}>오류 자세히</button>}</> : null}
      {p.kind === 'material' && cut && !crop && !resultPicture ? [2, 3].map((n) => <button key={n} className="ws-btn" aria-pressed={n === repeat} onClick={() => setRepeat(n)}>{n}×{n} 반복</button>) : null}
      {p.kind !== 'material' && !stage.def.candidates ? <>
        <button className="ws-btn" aria-pressed={layout === 'room'} onClick={() => { setPickedCheck(null); setLayout('room') }}>견본 방</button>
        <button className="ws-btn" aria-pressed={layout !== 'room'} onClick={() => { setPickedCheck(null); setLayout(p.kind === 'wall' ? 'sheet' : 'cut') }}>{p.kind === 'wall' ? '조각 시트' : '타일 보기'}</button>
      </> : null}
      {compose ? <button className="ws-btn" aria-pressed={corrections} onClick={() => setCorrections(!corrections)}>경계 보정 {designPicture.tileJoinCorrections?.length ?? 0}칸</button> : null}
      {finding?.tilePairs && finding.tilePairs.length > 1 ? <select className="ws-btn" aria-label="연결 쌍" value={pairNo}
        onChange={(event) => { if (pickedCheck !== null) focusCheck(pickedCheck, finding, Number(event.target.value)) }}>
        {finding.tilePairs.map((_, i) => <option key={i} value={i}>연결 쌍 {i + 1}/{finding.tilePairs?.length}</option>)}
      </select> : null}
      {result?.beforePreview && result.afterPreview ? <button className="ws-btn" aria-pressed={compare} onClick={() => setCompare(!compare)}>전후 비교</button> : null}
      {cut && p.candidate?.onFillHoles ? <button className="ws-btn" disabled={!canEdit} onClick={() => {
        p.candidate?.onFillHoles?.(cut.id)
        setCompare(true)
      }}>구멍 메우기</button> : null}
      {mode === 'region' ? <span className="tw-region"><input aria-label="손질할 내용" value={reason} onChange={(e) => setReason(e.target.value)} />
        <button className="ws-btn" disabled={!cut || !work?.layerId || !region.length || !reason.trim() || !canRegion} onClick={() => {
          if (cut && work?.layerId) p.onRegion?.(cut.id, work.layerId, region, reason.trim())
        }}>선택한 {region.length}칸 다시 요청</button></span> : null}
    </div>}
    tools={<>
      {tools.map(({ id, label, icon }) => <IconButton key={id} icon={icon} label={label} tip="right" pressed={activeTool === id}
        disabledWhy={canEdit ? null : !work ? '작업본 없음' : locked ? '다른 일 진행 중' : '결과를 받거나 버린 뒤'} onClick={() => {
        setMode(id)
        setNote('')
        if ((id === 'region' || id === 'paint') && p.kind === 'wall') setLayout('sheet')
        if (id === 'arrange' && placements.length) setLayout('room')
        if (id === 'protected-repair' && cut?.protectedRepair) {
          setPickedCheck(null)
          setLayout('sheet')
          const first = atob(cut.protectedRepair).search(/[\x01\x02]/)
          setFocus((current) => ({ x: first % cut.width, y: Math.floor(first / cut.width), serial: (current?.serial ?? 0) + 1 }))
        }
      }} />)}
      {savedMotion && !p.waiting && !p.going ? <IconButton icon="loop" label="움직임 편집" tip="right" onClick={() => setShowSettings(true)} /> : null}
    </>}
    right={pieceList ? 'list' : undefined}
    palette={paints || pieceList ? <>{paints ? <div className="tw-palette" aria-label="팔레트">
      {palette.map((value) => <button key={value} title={value} aria-label={value} aria-pressed={ink === value}
        style={{ background: value }} onClick={() => setColor(value)} />)}
    </div> : null}{pieceList}</> : null}
    canvas={<div className="tw-layout">
      <ErrorCanvasArrival root={root} assetId={assetId} stageId={stageId} />
      {showMotion ? <div className="tw-preview"><Band url={layout === 'room' ? motion.island : motion.river} cuts={columns.length} k={motionFrame}
        label={motion.view === 'quarter' ? '움직이는 쿼터뷰 타일' : '움직이는 견본 방'} /></div>
      : showRoom ? <div className="tw-preview"><img src={room} alt="인물을 세운 견본 방" /></div>
      : resultPicture && !check ? <div className="tw-preview">{result.afterPreview ? <img src={result.afterPreview} alt="후보 그림" /> : null}</div>
      : !parts.length && !background && (result?.afterPreview ?? draftPicture) && !check ? <div className="tw-preview"><img src={(result?.afterPreview ?? draftPicture)!} alt="작업 그림" /></div>
      : parts.length || background || check ? <TileCanvas label={canvasLabel} width={width} height={height}
        scale={canvasScale} grid={repeatCanvas ? grid : undefined} parts={resultPicture && !pair ? [] : parts} background={resultPicture && !pair ? check?.pictureUrl ?? result.afterPreview : background} mode={canvasMode}
        selected={cut?.id ?? null} editable={canEdit} color={ink} crop={crop} check={check} focus={focus} region={region}
        corrections={corrections ? designPicture?.tileJoinCorrections : undefined} scroll={scroll.current}
        onScroll={(left, top) => { scroll.current = { left, top }; hold(cut?.id ?? '', zoom) }}
        onSelect={pick} onRegion={(_id, cells) => setRegion(cells)} onCrop={(x, y) => { if (cut) void edit({ kind: 'crop', cut: cut.id, x, y }) }}
        onArrange={(index) => {
          const at = placements[index]
          if (!at) return
          if (cuts.some(({ id }) => id === selected)) setPlaced((all) => ({ ...all, [index]: selected }))
          else pick(placed[index] ?? at.cut)
        }}
        onPaint={(id, cells, seam) => void edit({ kind: 'paint', cut: id, cells, seam, ...(repairMode && { repairProtected: true }) })}
        onProtected={() => setNote(repairMode ? '검사에 나온 보호 칸을 골라 주세요.' : '보호 칸이나 투명 칸에는 칠할 수 없습니다.')} />
      : p.failed && !hasPicture ? <div className="tw-empty tw-failed" role="alert">
        <strong>{p.failed.title}</strong>
        <span>{p.failed.reason}</span>
        <span className="tw-failed-actions">{p.failed.openError && <button type="button" className="ws-btn" onClick={p.failed.openError}>오류 자세히</button>}{p.failed.actions.map((action) => <button key={action.id} className="ws-btn"
          disabled={!!action.disabledWhy} title={action.disabledWhy ?? undefined} onClick={action.run}>{action.label}</button>)}</span>
        {p.failed.also ? <span className="tw-failed-also">{p.failed.also}</span> : null}
      </div>
      : <div className="tw-empty">{emptyText}<button className="ws-btn" onClick={() => setShowSettings(true)}>만들기 방법</button></div>}
      {corrections && designPicture?.tileJoinBefore ? <div className="tw-preview tw-compare"><span>경계 보정 전</span><img src={designPicture.tileJoinBefore} alt="경계 보정 전" /></div> : null}
      {compare && result?.beforePreview ? <div className="tw-preview tw-compare"><span>손질 전</span><img src={result.beforePreview} alt="손질 전" /></div> : null}
    </div>}
    // W82: the timeline is for time only (움직이는 타일). 시안 are picked in the list at the right, pieces on the canvas;
    // a piece's 견본 방 쓰임 is on the status line and the checks are in the check list.
    timeline={motion ? <WorkspaceTimeline axis={{ kind: 'columns', columns: stage.def.candidates ? design.map(({ id, number }) => ({ id, label: `시안 ${number}` })) : columns, columnWidth: 106 }}
      selection={{ rowId: 'pieces', cutId: stage.def.candidates ? stage.design?.pickedId ?? null : motion ? columns.find(({ id }) => id === selected)?.id ?? '0' : cut?.id ?? null }}
      playback={motion ? playback : undefined} rows={[
        { id: 'pieces', name: stage.def.candidates ? '시안' : motion ? '움직이는 타일' : '원본 조각',
          cells: Object.fromEntries((stage.def.candidates ? design : cuts).map(({ id, preview }) => [id, <img className="tw-thumb" src={preview ?? undefined} alt="" />])) },
        ...(placements.length ? [{ id: 'uses', name: '견본 방 쓰임',
          cells: Object.fromEntries(cuts.map(({ id }) => [id, `쓰임 ${placements.filter((at, index) => (placed[index] ?? at.cut) === id).length}곳`])) }] : []),
        ...(blocked.length ? [{ id: 'checks', name: '검사', cells: Object.fromEntries(cuts.map(({ id }) => [id,
          blocked.filter(({ frameId }) => frameId === id).map(({ label }) => label).join(' · ')])) }] : [])
      ]} onCommand={(command) => {
        if (command.type !== 'selectCell' && command.type !== 'selectCut') return
        if (stage.def.candidates) p.onPick(command.cutId)
        else {
          setPlaying(false)
          pick(command.cutId)
          if (command.type === 'selectCell' && command.rowId === 'checks') {
            const index = blocked.findIndex(({ frameId }) => frameId === command.cutId)
            if (index >= 0) focusCheck(index, blocked[index])
          }
        }
      }} /> : null}
    checks={blocked.map((item, index) => ({ id: String(index), label: item.label, level: item.level === 'block' ? 'block' : 'warn', where: item.amount,
      ...(item.cells.length || item.areas?.length || item.pictureUrl || item.tilePairs?.length
        ? { spot: { frameId: item.frameId ?? undefined, cells: item.cells } } : {}) }))}
    checked={!!result || !!stage.checks}
    onCheck={({ id }) => { const index = Number(id); if (blocked[index]) focusCheck(index, blocked[index]) }}
    checkActions={p.onRecheck ? [{ id: 'recheck', label: '다시 검사', run: p.onRecheck, disabledWhy: locked ? '처리하는 중입니다' : null }] : undefined}
    undo={{ id: 'undo', label: '되돌리기', disabledWhy: !canEdit || !work?.undo || !!p.candidate ? '되돌릴 편집 없음' : null, run: () => void edit({ kind: 'undo' }) }}
    redo={{ id: 'redo', label: '다시 하기', disabledWhy: !canEdit || !work?.redo || !!p.candidate ? '다시 할 편집 없음' : null, run: () => void edit({ kind: 'redo' }) }}
    note={note || (repairMode ? '조각 안은 칠하고, 밖은 지웁니다.' : '') || check?.text || p.message || (p.kind === 'material' && canEdit ? '이음새 잠김' : '')}
    info={`${width}×${height} · ${Number(canvasScale.toFixed(2))}배${uses}`}>
    {showSettings ? <div className="tw-dialog-back"><section className="tw-dialog" role="dialog" aria-modal="true" aria-label="작업 값·실행">
      <button className="ws-btn tw-close" onClick={() => setShowSettings(false)}>닫기</button>
      {p.settings}
    </section></div> : null}
    {mode === 'region' ? <div className="tw-worker">{p.worker}</div> : null}
  </WorkspaceFrame>
}
