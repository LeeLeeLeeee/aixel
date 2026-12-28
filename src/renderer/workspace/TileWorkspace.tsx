import { DesignReferenceButton, useDesignReference } from '../common/DesignReference'
import { useEffect, useRef, useState } from 'react'
import { BOX_SEAMS_CHECK, MATERIAL_FINISH_STAGE, MATERIAL_VARIANT_LIMIT, TILESET_FINISH_STAGE, WALL_FINISH_STAGE, isBoxWall, tilesetCanvas, type TileKindSettings, type TileTransform } from '../../shared/tileKinds'
import type { RunResult } from '../../shared/runs'
import type { CellPoint, StageCheck, StageResult, StageTarget, StageView, TilePreviewResult } from '../../shared/stages'
import { TILE_PACK_BORDER_CHECK } from '../../shared/tilePack'
import type { TileWorkspaceEdit, TileWorkspaceView } from '../../shared/tileWorkspace'
import { soleDesignCandidate } from '../stage/words'
import { Band } from '../stage/TileMotionCard'
import { MaterialPatternNotice, useWallMaterialPattern, WallMaterialNotice } from '../stage/MaterialPatternNotice'
import { TileCanvas, type TileCanvasMode, type TileCanvasPart } from './TileCanvas'
import { ErrorCanvasArrival } from '../errors/ErrorPicture'
import { WorkspaceFrame } from './WorkspaceFrame'
import { RUN_END_WORDS } from './runEndWords'
import { GROUP_BUTTON_FROM, type WorkspaceCommand } from './contract'
import { assetViewOf, onSettingsArrival, openSettingsOnArrival, placeOf, rememberAssetView, rememberPlace } from './place'
import { WorkspaceTimeline } from './timeline/WorkspaceTimeline'
import { timelineFrameIndex, timelineSpans, useTimelinePlayback } from './timeline/playback'
import './tileWorkspace.css'
import { IconButton, type IconName } from '../common/IconButton'
import { hasTestMap, testMapUpperCount } from '../../shared/tileTestMap'
import { edgeOpenOf, mapOpenOf } from './tileTabs'
import { TestMapScreen } from './tiles/TestMapScreen'
import { EdgeShapeScreen } from './tiles/EdgeShapeScreen'
import { EdgePiecesScreen, type EdgeRunControl } from './tiles/EdgePiecesScreen'
import { gameRoomZoom, repeatedLines } from '../../shared/roomSample'
import { RoomDots, RoomTools } from './tiles/RoomTools'
import { BaseMapScreen } from './tiles/BaseMapScreen'
import { SampleRoom } from './tiles/SampleRoom'
import { PieceGrid } from './tiles/PieceGrid'
import { PieceCompare } from './tiles/PieceCompare'
import { confirmedDesign, goalBoxOf, markedPiece, marksOf, roomCutAt, targetOf, wallPieces, wallSheetPicture } from './tiles/tileKindViews'
import { mapSavesOf } from './tiles/mapSaves'
import { PieceCrop } from './tiles/PieceCrop'
import { REBUILD_WEIGHTS_KEPT, REBUILD_WEIGHTS_LOST, TilesetVariantRows, TilesetWeightControls, variantRow, type TilesetFinish, type VariantSide } from './tiles/TilesetVariants'
import { fitZoom, useArea } from '../common/pictureZoom'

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
  /** Shown last on the tool bar: the game to send to. */
  bar?: React.ReactNode
  /**
   * W82: the stage's newest run failed: its reason and what can be done next, said in place of the picture (or on the
   * second line over a picture kept from before); `also`: a way that is not a button here.
   */
  failed?: { title: string; reason: string; actions: WorkspaceCommand[]; also?: string; openError?: () => void; gridRetry?: React.ReactNode } | null
  message: string | null
  onLibrary(): void
  onStage(id: string): void
  onClassic?: () => void
  /** W96: 「이 벽에 맞는 문틀 벌 만들기」 on a confirmed box wall set's 05: 새 에셋 as 문틀 벌 with this wall set picked. */
  onMakeDoorSet?: () => void
  onPick(id: string, automatic?: boolean): void
  onEdit(view: StageView): void
  materialRedoReason?: string
  onRegion?: (cut: string, layer: string, cells: CellPoint[], reason: string) => void
  onRecheck?: () => void
  /** W83 E2: the 디자인 단계's runs, for 16조각 요청 (a tileset joined from two materials). */
  edgeRun?: EdgeRunControl
  onRemakeTileset?: () => void
  /** W83 W2: the stage is being opened (its 작업본 made from the stage before, as after 받기): not read yet. */
  opening?: boolean
  settings(close: () => void): React.ReactNode
  onSaveTileset?: (finish: TilesetFinish) => void
  screenHeight?: number
  nativeTileset?: boolean
  tilePack?: { worker: React.ReactNode; start(part: string | string[] | null): Promise<string | null> }
  worker: React.ReactNode
  candidate?: {
    view: TileWorkspaceView
    onPaint(edit: Extract<TileWorkspaceEdit, { kind: 'paint' }>): Promise<void>
    onFillHoles?(cut: string): void
  }
}

const draftLabels = { material: '재질', tileset: '타일셋', wall: '벽 세트', door: '문틀 벌' }

/**
 * W99 g3 (B17): the 맵 칠하기 tab's state word. A tileset's map is optional: left empty it is 건너뜀, not 남음. A material's
 * 바탕과 장식 is ended by confirming it, so it stays 남음 until then.
 */
export function mapTabStatus(kind: Props['kind'], open: boolean, painted: boolean): '지금' | '끝' | '남음' | '건너뜀' {
  return open ? '지금' : painted ? '끝' : kind === 'tileset' ? '건너뜀' : '남음'
}

/**
 * W99 g3 (B04): what 「다시 요청」 sends in the AI 영역 tool. A material redraws all its variants together, so with no cell
 * picked (as when 「굵은 무늬로 다시 요청」 brought the person here from a wall) it asks for the whole cut, not 0칸.
 */
export function regionRequest(kind: Props['kind'], region: CellPoint[], cut: { width: number; height: number }): { label: string; cells: CellPoint[] } {
  if (region.length || kind !== 'material') return { label: `선택한 ${region.length}칸 다시 요청`, cells: region }
  return { label: '전체 다시 요청', cells: Array.from({ length: cut.width * cut.height }, (_, i) => ({ x: i % cut.width, y: Math.floor(i / cut.width) })) }
}
// W83 E2: the stages that make the 16 pieces, one 「16조각」 tab.
const PIECE_STAGES = ['01-design', '02-pixel', '03-clean'] as const

// W83 E2fix: in the 「16조각」 tab, whether a stage screen (디자인 · 픽셀 · 정리) is open instead of the 16조각 request.
const pieceStageOf = new Map<string, boolean>()

/** A picture alone in the canvas: grown or shrunk to it at `zoom` 1, or its own size at null. */
function FitPicture({ src, alt, zoom, onScale }: { src: string; alt: string; zoom: number | null; onScale: (scale: number | null) => void }): React.JSX.Element {
  const { ref, area } = useArea<HTMLDivElement>()
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const scale = size && area ? zoom === null ? 1 : fitZoom(size, area) * zoom : null
  useEffect(() => { onScale(scale) }, [scale])
  useEffect(() => () => onScale(null), [])
  return <div className="tw-fit" ref={ref}>
    <img src={src} alt={alt} style={size && scale ? { width: size.width * scale, height: size.height * scale } : { visibility: 'hidden' }}
      onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => setSize({ width: naturalWidth, height: naturalHeight })} />
  </div>
}

export function TileWorkspace(p: Props): React.JSX.Element {
  const { target, stage, result } = p
  const reference = useDesignReference(target)
  const { root, assetId, stageId } = target
  const place = useRef(placeOf(root, assetId, stageId))
  // W82: the zoom and scroll last used on this asset in any 단계 come first (the tile zoom is a step over each picture's
  // own fit, so it carries between pictures of different sizes).
  const carried = useRef(assetViewOf(root, assetId, 0, 0))
  const [view, setView] = useState<TileWorkspaceView | null>(null)
  const [selected, setSelected] = useState(place.current?.frameId ?? '')
  const selectionRevision = useRef(0)
  const gameZoom = p.screenHeight ? gameRoomZoom(p.screenHeight, window.screen) : undefined
  const [roomZoom, setRoomZoom] = useState<number | null>()
  const [markRepeats, setMarkRepeats] = useState(true)
  /** 「1배로 보기」: one picture cell is one pixel of the screen, until the next zoom. */
  const [actual, setActual] = useState(false)
  const [shownScale, setShownScale] = useState<number | null>(null)
  const [zoom, setZoom] = useState(carried.current?.zoom ?? place.current?.view?.zoom ?? 5)
  const [repeat, setRepeat] = useState(3)
  const [grid, setGrid] = useState(true)
  const [mode, setMode] = useState<TileCanvasMode>(p.materialRedoReason ? 'region' : 'paint')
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
  const weightInput = useRef<HTMLInputElement>(null)
  const [focusWeight, setFocusWeight] = useState(false)
  const [orientation, setOrientation] = useState<{
    hash: string
    transform: TileTransform
    result: Extract<TilePreviewResult, { ok: true }>
  } | null>(null)
  const [checkingOrientation, setCheckingOrientation] = useState(false)
  const [compare, setCompare] = useState(false)
  const [corrections, setCorrections] = useState(false)
  const [color, setColor] = useState<string | null>(null)
  const [region, setRegion] = useState<CellPoint[]>([])
  const [reason, setReason] = useState(p.materialRedoReason ?? '')
  const [pickedCheck, setPickedCheck] = useState<number | null>(null)
  const [comparePiece, setComparePiece] = useState<number | null>(null)
  // The candidate as it was when 구멍 메우기 was pressed: the comparison's 메우기 전.
  const [fillBefore, setFillBefore] = useState<string | null>(null)
  useEffect(() => {
    setPickedCheck(null)
    setFillBefore(null)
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
  // W83 W2: the 작업본 that could not be read (its hash), so the screen says the error, not 읽는 중.
  const [readFailed, setReadFailed] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    if (hash) void window.aixelStages.readTileWorkspace({ root, assetId, stageId }).then(
      (data) => { if (live) setView(data) },
      (error: unknown) => { if (live) { setReadFailed(hash); setNote(error instanceof Error ? error.message : String(error)) } }
    )
    return () => { live = false }
  }, [root, assetId, stageId, hash, checkedAt])

  const work = p.candidate?.view ?? (view?.hash === hash ? view : null)
  const tileFinish = stage.kindPanel?.finish
  const finish = stageId === TILESET_FINISH_STAGE && !p.candidate && !p.waiting && tileFinish?.kind === 'tileset' ? tileFinish : null
  const shownWork = work ?? (finish ? view : null)
  const cuts = shownWork?.cuts ?? []
  const finishPieces = finish ? [...finish.tiles, ...(finish.lower ? [finish.lower] : [])] : null
  const finishVariants = finish ? [...finish.variants.upper, ...finish.variants.lower] : []
  const picked = finishPieces?.includes(selected) || finishVariants.includes(selected) ? selected : finish?.tiles.at(-1) ?? selected
  const cut = cuts.find(({ id }) => id === picked) ?? cuts[0]
  const variantPicked = finishVariants.includes(picked)
  const previewOrientation = orientation?.hash === hash && orientation?.transform.cut === picked ? orientation : null
  const rebuildNote = p.message === REBUILD_WEIGHTS_LOST || p.message === REBUILD_WEIGHTS_KEPT ? p.message : null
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
  const sole = p.kind === 'material' ? soleDesignCandidate(stage, p.busy || p.going || !!p.opening) : null
  const autoPicked = useRef<string | null>(null)
  useEffect(() => {
    if (!sole || autoPicked.current === sole) return
    autoPicked.current = sole
    p.onPick(sole, true)
  }, [sole, p.onPick])
  const designPicture = design.find(({ id }) => id === stage.design?.pickedId) ?? design[0]
  const settings = work?.settings ?? p.stages.find(({ kindPanel }) => kindPanel?.tileSettings)?.kindPanel?.tileSettings
  // W82 T1: a 16-piece tileset has a 시험 맵 (W83 qmap: quarter view too); the main process says so with the map itself.
  const [mapOn, setMapOn] = useState(!!p.nativeTileset || (settings?.kind === 'tileset' && hasTestMap(settings.tileset)))
  const mapKey = `${root}\n${assetId}`
  const [mapOpen, setMapOpen] = useState(stage.def.kindPanel !== 'tile-motion' && (mapOpenOf.get(mapKey) ?? (!!p.nativeTileset && stage.state === 'empty')))
  const [edgeOpen, setEdgeOpen] = useState(edgeOpenOf.get(mapKey) ?? false)
  const openEdge = (open: boolean) => { edgeOpenOf.set(mapKey, open); setEdgeOpen(open); if (open) { mapOpenOf.set(mapKey, false); setMapOpen(false) } }
  const openMap = (open: boolean) => { mapOpenOf.set(mapKey, open); setMapOpen(open); if (open) { edgeOpenOf.set(mapKey, false); setEdgeOpen(false) } }
  const [pieceStage, setPieceStage] = useState(pieceStageOf.get(mapKey) ?? false)
  const openPieceStage = (open: boolean) => { pieceStageOf.set(mapKey, open); setPieceStage(open) }
  // W83 E1: a 16-piece tileset has 경계 모양; 끝 once a shape is saved.
  const [edgeOn, setEdgeOn] = useState(!p.nativeTileset && settings?.kind === 'tileset' && settings.tileset.layout === 16)
  const [edgeSaved, setEdgeSaved] = useState(false)
  // W83 E2: a 16-piece tileset joined from two materials asks its 16 pieces with the shape; `changed`: the shape moved
  // after 받기 (다시 요청 필요). null: asked the 16조각 way of before (a tileset asked in words).
  const [edgeAsk, setEdgeAsk] = useState<{ changed: boolean } | null>(null)
  useEffect(() => {
    if (p.nativeTileset || p.kind !== 'tileset' || edgeOpen) return
    let live = true
    void mapSavesOf('edge', root, assetId).queue.then(() => Promise.all([window.aixelStages.readEdgeShape(target), window.aixelStages.readEdgeAsk(target)])).then(([data, ask]) => {
      if (!live) return
      setEdgeOn(!!data)
      setEdgeSaved(!!data?.file)
      setEdgeAsk(ask ? { changed: ask.edgeChanged } : null)
    }, () => undefined)
    return () => { live = false }
  }, [p.nativeTileset, p.kind, edgeOpen, root, assetId, p.going])
  const [painted, setPainted] = useState(false)
  // Read when the map closes (its 끝 may have changed), and when it opens before anyone said there is one: a material
  // opened again with its map left open has no map tab until the read says so.
  const readMap = !mapOpen || !mapOn
  useEffect(() => {
    if (p.kind === 'material' && readMap) {
      let live = true
      // W82 T3: every material has a 바탕과 장식 map (its variants mixed by ratio); 끝 once it is confirmed.
      void window.aixelStages.readBaseMap(target).then((data) => {
        if (!live) return
        setMapOn(!!data)
        setPainted(!!data?.map.confirmed)
      }, () => undefined)
      return () => { live = false }
    }
    // An AI 타일 tileset keeps its tab without a 시험 맵 (47장 has none).
    if (p.kind !== 'tileset' || p.nativeTileset || !readMap) return
    let live = true
    void window.aixelStages.readTestMap(target).then((data) => {
      if (!live) return
      setMapOn(!!data)
      setPainted(!!data && testMapUpperCount(data.map) > 0)
    }, () => undefined)
    return () => { live = false }
  }, [p.kind, p.nativeTileset, readMap, root, assetId])
  const room = work?.room ?? (!p.candidate ? stage.kindPanel?.review.find(({ label }) => label.includes('견본 방'))?.image : null)
  const placements = shownWork?.placements ?? []
  const cutsById = new Map(cuts.map((piece) => [piece.id, piece]))
  const roomParts = placements.flatMap((position, roomIndex) => {
    const id = roomCutAt(placements, placed, roomIndex, !!pair)
    const picture = cutsById.get(id) ?? cutsById.get(position.cut)
    return picture ? [{ ...position, cut: picture.id, picture, roomIndex }] : []
  })
  const locked = p.busy || p.going || editing || (!!stage.heldWhy && !p.candidate)
  const canEdit = !!work && !locked && (!p.waiting || !!p.candidate)
  const compareWhy = checkingOrientation || previewOrientation ? '타일 비교 중' : null
  const finishWhy = !canEdit || !hash ? '지금 작업본을 고칠 수 없음' : compareWhy
  const paintWhy = variantPicked ? '변형 안쪽은 칠할 수 없음' : compareWhy
  const canRegion = canEdit && !p.candidate && !!p.onRegion
  useEffect(() => {
    if (focusWeight && !finishWhy) {
      weightInput.current?.focus()
      setFocusWeight(false)
    }
  }, [focusWeight, finishWhy])
  const hold = (frameId: string, scale: number) => {
    const shown = { zoom: scale, scrollLeft: scroll.current.left, scrollTop: scroll.current.top }
    rememberPlace(root, { assetId, stageId, frameId, view: shown })
    rememberAssetView(root, assetId, 0, 0, shown)
  }
  const pick = (id: string) => {
    if (id !== picked) selectionRevision.current++
    if (id !== cut?.id) { setRegion([]); setOrientation(null) }
    setSelected(id)
    hold(id, zoom)
  }
  const scale = (value: number) => {
    setRoomZoom(null)
    setActual(false)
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

  const editFinish = async (job: (seen: string) => Promise<StageResult>, edited?: (changed: TilesetFinish) => void) => {
    if (!hash || !canEdit) return
    setNote('')
    setEditing(true)
    try {
      const reply = await job(hash)
      if (!reply.ok) return setNote(reply.error)
      const next = reply.stage.kindPanel?.finish
      if (next?.kind === 'tileset') edited?.(next)
      p.onEdit(reply.stage)
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    } finally {
      setEditing(false)
    }
  }
  const changeVariant = (side: VariantSide, id?: string) => {
    if (finishWhy || !finish) return
    const selectionAtStart = selectionRevision.current
    void editFinish(
      (seen) => id ? window.aixelStages.removeTileVariant(target, side, id, seen) : window.aixelStages.addTileVariant(target, side, seen),
      (next) => {
        if (id) setPlaced((all) => Object.fromEntries(Object.entries(all).filter(([, cut]) => cut !== id)))
        if (selectionRevision.current !== selectionAtStart) return
        pick(id ? variantRow(next, side)[0] : next.variants[side].at(-1) ?? variantRow(next, side)[0])
      }
    )
  }
  const showOrientation = async (transform: TileTransform) => {
    if (!hash || finishWhy) return
    setNote('')
    setCheckingOrientation(true)
    try {
      const preview = await window.aixelStages.previewTileTransform(target, transform, hash)
      if (preview.ok) setOrientation({ hash, transform, result: preview })
      else setNote(preview.error)
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    } finally {
      setCheckingOrientation(false)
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
  const activeToolWhy = activeTool === 'arrange' ? compareWhy : paintWhy
  const crop = canEdit && mode === 'crop' ? work?.crop : null
  const compose = stage.def.candidates && designPicture?.tileJoinCorrections !== undefined
  const resultPicture = !!result && !p.candidate
  const showTileRoom = !resultPicture && settings?.kind === 'tileset' && placements.length > 0 && layout !== 'cut'
  const arrangeRoom = showTileRoom && layout === 'room' && !pair
  let canvasMode: TileCanvasMode = canEdit && !activeToolWhy && (activeTool !== 'arrange' || arrangeRoom) ? activeTool : 'view'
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
  } else if (showTileRoom) {
    ;({ width, height } = tilesetCanvas(settings.tileset))
    parts = roomParts
    canvasLabel = settings.tileset.view === 'quarter' ? '쿼터뷰 견본 방' : '타일셋 견본 방'
  }
  if (resultPicture && result.tileResultSize) ({ width, height } = result.tileResultSize)
  if (pair && placements.length && settings?.kind === 'tileset') {
    ;({ width, height } = tilesetCanvas(settings.tileset))
    parts = roomParts
  }
  // W82 Tkind: a tileset's pieces sit in an 8-column grid beside the 견본 방, which first fits beside it (맞춰 보기).
  const referenceCrop = work?.referenceCrop ?? work?.crop
  const cropReference = repeatCanvas && cut && referenceCrop ? {
    source: { x: referenceCrop.x / referenceCrop.width, y: referenceCrop.y / referenceCrop.height,
      width: cut.width / referenceCrop.width, height: cut.height / referenceCrop.height },
    result: { x: 0, y: 0, width: 1, height: 1 }
  } : undefined
  const pieceGrid = p.kind === 'tileset' && !stage.def.candidates && !motion && !resultPicture && (finishPieces?.length ?? cuts.length) > 1
  const previewOf = (id: string) => work?.cuts.find((piece) => piece.id === id)?.preview
    ?? stage.kindPanel?.tileCuts?.find((piece) => piece.id === id)?.preview
  const sheetPieces = finishPieces?.map((id) => ({ id, preview: previewOf(id) ?? null })) ?? cuts
  const materialInputs = finish ? p.stages.flatMap(({ assetInputs }) => assetInputs ?? []) : []
  const variantNames = {
    upper: settings?.kind === 'tileset' && settings.tileset.upper.source === 'words' ? settings.tileset.upper.description
      : materialInputs.find(({ slot }) => slot === 'upper')?.source?.name,
    lower: settings?.kind === 'tileset' && settings.tileset.lower.source === 'words' ? settings.tileset.lower.description
      : settings?.kind === 'tileset' && settings.tileset.lower.source === 'empty' ? '빈 곳'
        : materialInputs.find(({ slot }) => slot === 'lower')?.source?.name
  }
  const normalScale = stage.def.candidates ? Math.min(5, 560 / Math.max(width, height))
    : pieceGrid && placements.length && layout === 'room' ? Math.min(5, 560 / width, 480 / height)
    : placements.length && layout === 'room' ? Math.min(5, Math.max(1, Math.floor(920 / width))) : 5
  const sample = finish && showTileRoom && !pair && !motion && cut
  const repeats = sample ? repeatedLines(roomParts.map(({ x, y, cut }) => ({ x, y, id: cut })), sample.width, sample.height,
    ({ id }) => cutsById.get(id)?.motif) : []
  // Open at the game's size only when the whole room fits beside the pieces.
  const firstZoom = (gameZoom ?? 1) <= normalScale ? gameZoom ?? 1 : null
  const sampleZoom = sample ? roomZoom === undefined ? firstZoom : roomZoom : null
  const canvasScale = actual ? 1 : sampleZoom ?? zoom / 5 * normalScale

  const columns = motion
    ? motion.durations.map((durationMs, i) => ({ id: String(i), label: `${i + 1}컷`, durationMs }))
    : cuts.map(({ id }, i) => ({ id, label: p.kind === 'material' ? `변형 ${i + 1}` : `조각 ${i + 1}`, blocked: blocked.some((value) => value.frameId === id) }))
  const spans = timelineSpans(columns)
  const playback = useTimelinePlayback({ startMs: 0, endMs: columns.length > 1 ? spans.at(-1)?.endMs ?? 0 : 0, selectedMs: spans[Number(selected)]?.startMs ?? 0,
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
    ...(cut?.protectedRepair ? [{ id: 'protected-repair', label: p.kind === 'material' ? '줄눈 고치기' : '보호 칸 고치기', icon: 'shield' }] : []),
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
  const useCount = (id: string): number => roomParts.filter(({ cut }) => cut === id).length
  const listItems = stage.def.candidates ? design.map(({ id, number, preview }) => ({ id, name: `시안 ${number}`, preview,
    words: id === stage.design?.pickedId ? '고름' : '', current: id === stage.design?.pickedId }))
    : motion || p.kind === 'material' || pieceGrid ? [] : cuts.map(({ id, preview }, i) => ({ id, name: columns[i]?.label ?? `조각 ${i + 1}`, preview, current: id === cut?.id,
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
  const designStage = p.stages.find(({ def }) => def.candidates && def.id !== stageId)
  // W82 Tkind (KindWall): a wall's blocking check with marks: which piece it is in, and its cells on that piece.
  const pieces = wallPieces(settings)
  const boxWall = settings?.kind === 'wall' && isBoxWall(settings.wall)
  // W99 g3 (B04): the box wall's material, as its stages used it, checked at the wall's size on every wall stage.
  const asked = cut ? regionRequest(p.kind, region, cut) : null
  const wallMaterialInput = boxWall ? p.stages.flatMap(({ assetInputs }) => assetInputs ?? []).find(({ source }) => source?.kind === 'material') : undefined
  const wallMaterialPattern = useWallMaterialPattern(root, wallMaterialInput ? wallMaterialInput.used ?? wallMaterialInput.latest : null,
    settings?.kind === 'wall' && isBoxWall(settings.wall) ? settings.wall : null)
  // W95 5-5: 손질 of a box wall puts the edge lines of its broken joins back as the 정리 판 has them.
  const brokenSeams = boxWall && stageId === '04-touch' && !p.candidate && !p.waiting && !!stage.checks?.checks.some(({ id, ok }) => id === BOX_SEAMS_CHECK && !ok)
  // W95 리뷰 6: an input that changed is said in the state word (「재질 새 판」, 「앞 판 바뀜」); 「새 판 고르기」 opens 작업 값·실행,
  // where 그대로 쓰기 and 새 판에서 다시 are.
  const changedInput = stage.state === 'upstream-changed' && !p.going && !p.waiting ? stage.upstream[0] : undefined
  const changedWords = !changedInput ? null : changedInput.asset
    ? `${stage.assetInputs?.find(({ slot }) => slot === changedInput.asset?.slot)?.label ?? '입력'} 새 판` : '앞 판 바뀜'
  const wallBlock = pieces.length && layout !== 'room' ? blocked.find((item) => item.level === 'block' && (item.areas?.length || item.cells.length)) : undefined
  const wallFootBlock = boxWall && stageId === WALL_FINISH_STAGE ? blocked.find(({ id }) => id === 'boxFoot') : undefined
  const blockMarks = wallBlock ? marksOf(wallBlock) : []
  const blockPiece = wallBlock ? markedPiece(pieces, blockMarks) : -1
  const sheetPicture = wallSheetPicture({ resultShown: resultPicture, resultPicture: result?.afterPreview, checkPicture: wallBlock?.pictureUrl, cutPicture: cut?.preview })
  // W82 Tkind (KindWallEdit): a wall candidate being repaired compares one piece before and after (구멍 메우기).
  const wallCompare = pieces.length > 0 && !!p.candidate && compare && !!result?.beforePreview && !!result.afterPreview
  const shownPiece = wallCompare ? comparePiece ?? Math.max(0, blockPiece) : blockPiece
  const failedEmpty = !!p.failed && !hasPicture
  // W83 W2: while the stage opens or its 작업본 is read, the canvas says so in the empty picture's place and the size is
  // left blank (not 「아직 그림이 없습니다」 and 1×1).
  const reading = !stage.def.candidates && !result && !p.candidate && !p.failed && (!!p.opening || (!!hash && !work && readFailed !== hash))
  // A wall result with a blocking check is shown as the sheet itself, its cells marked and its piece outlined.
  const sheetCheck = check ?? (resultPicture && wallBlock && blockPiece >= 0 ? wallBlock : undefined)
  // The 시안 the stopped run started from: the one the 시안 단계 confirmed (a failure is said only while no newer one was
  // confirmed after the run), not one picked since and not confirmed.
  const designPicked = designStage ? confirmedDesign(designStage) : stage.design?.candidates.find(({ id }) => id === stage.design?.pickedId)
  const goal = settings ? targetOf(settings) : null
  const edgeShown = edgeOn && edgeOpen && p.kind === 'tileset'
  const inStage = !mapOpen && !edgeShown
  const stageTab = (item: StageView) => ({ id: item.def.id, label: item.def.label, current: inStage && item.def.id === stageId,
    status: item.state === 'confirmed' ? '끝' : item.state === 'upstream-changed' ? '바뀜' : inStage && item.def.id === stageId ? '지금' : '남음', open: () => { openMap(false); openEdge(false); p.onStage(item.def.id) } })
  // W83 E2: a 16-piece tileset's 디자인 · 픽셀 · 정리 are one 「16조각」 tab (the stages, their saves and runs as they were).
  const pieceStages = edgeOn && p.kind === 'tileset' ? p.stages.filter(({ def }) => (PIECE_STAGES as readonly string[]).includes(def.id)) : []
  const inPieces = inStage && pieceStages.some(({ def }) => def.id === stageId)
  const piecesTab = pieceStages.length ? {
    id: 'edge-pieces', label: '16조각', current: inPieces,
    status: inPieces ? '지금' : edgeAsk?.changed ? '바뀜' : pieceStages.every(({ state }) => state === 'confirmed') ? '끝' : '남음',
    open: () => {
      openMap(false)
      openEdge(false)
      openPieceStage(false)
      const to = edgeAsk ? pieceStages[0] : pieceStages.find(({ state }) => state !== 'confirmed') ?? pieceStages.at(-1)!
      p.onStage(to.def.id)
    }
  } : null
  // W83 E2fix: in the 「16조각」 tab the stages it joins stay one choice away (their 시안, 기록, 되돌리기 as before), and
  // the 16조각 request is the first choice when the tileset has one.
  const pieceSteps = pieceStages.length ? <select className="ws-btn tw-piece-step" aria-label="16조각 단계"
    value={edgeAsk && !pieceStage && stage.def.candidates ? 'request' : stageId} onChange={(event) => {
      const to = event.target.value
      openPieceStage(to !== 'request')
      p.onStage(to === 'request' ? pieceStages[0].def.id : to)
    }}>
    {edgeAsk ? <option value="request">16조각 요청</option> : null}
    {pieceStages.map(({ def, state }) => <option key={def.id} value={def.id}>{def.label}{state === 'confirmed' ? ' · 끝' : ''}</option>)}
  </select> : null
  // W83 E2fix2: the 16조각 tab is its request screen (받기 멈춤 · 이어서 하기 there) unless the person chose a stage in it.
  // The app opens an asset on its first open stage, and a tab pressed before the request is read lands there too.
  const toRequest = !!edgeAsk && inPieces && !pieceStage && !stage.def.candidates
  useEffect(() => {
    if (toRequest) p.onStage(pieceStages[0].def.id)
  }, [toRequest])
  // A tileset asked in words keeps the 16조각 way of before: its shape is not sent yet (알림).
  const wordsEdge = inPieces && !edgeAsk && edgeOn
  const stageTabs = p.stages.flatMap((item) => !piecesTab || !pieceStages.includes(item) ? [stageTab(item)] : item === pieceStages[0] ? [piecesTab] : [])
  const mapTab = mapOn ? [{ id: 'test-map', label: p.nativeTileset ? 'AI 타일' : p.kind === 'material' ? '바탕과 장식' : '맵 칠하기', current: mapOpen,
    status: mapTabStatus(p.kind, mapOpen, painted), open: () => openMap(true) }] : []
  const edgeTab = edgeOn && p.kind === 'tileset' ? [{ id: 'edge-shape', label: '경계 모양', current: edgeShown,
    status: edgeShown ? '지금' : edgeSaved ? '끝' : '남음', open: () => openEdge(true) }] : []
  // W83 E1: 맵 칠하기 · 경계 모양 · 16조각. Seven steps make the 묶음 단추 (결정 4): the map and the shape are one group, the
  // stages that make the 16 pieces the other.
  const tasks = p.kind === 'material' ? [{ tasks: [...stageTabs, ...mapTab] }]
    : mapTab.length + edgeTab.length + stageTabs.length >= GROUP_BUTTON_FROM
      ? [{ title: '맵과 경계', tasks: [...mapTab, ...edgeTab] }, { title: '16조각', tasks: stageTabs }]
      : [{ tasks: [...mapTab, ...edgeTab, ...stageTabs] }]
  const firstStage = p.stages[0]
  const priorTodo = p.stages.slice(0, p.stages.findIndex(({ def }) => def.id === stageId)).find(({ state }) => state !== 'confirmed')
  if (edgeShown) {
    return <EdgeShapeScreen key={assetId} target={target} name={p.name} tasks={tasks} onLibrary={p.onLibrary}
      lockedWhy={p.going ? '실행 중에는 바꾸지 않음' : null}
      next={firstStage ? { id: 'to-pieces', label: '16조각 요청으로', run: () => { openEdge(false); p.onStage(firstStage.def.id) } } : null} />
  }
  if (!edgeShown && !mapOpen && !pieceStage && edgeAsk && p.edgeRun && stage.def.candidates && p.kind === 'tileset') {
    return <EdgePiecesScreen key={assetId} target={target} name={p.name} tasks={tasks} run={p.edgeRun} candidates={design} steps={pieceSteps}
      onLibrary={p.onLibrary} onClassic={p.onClassic} onRemakeTileset={p.onRemakeTileset} onEdge={() => openEdge(true)}
      onReceived={() => { const touch = p.stages[p.stages.indexOf(pieceStages.at(-1)!) + 1]; if (touch) p.onStage(touch.def.id) }} />
  }
  if (mapOn && mapOpen && (p.kind === 'material' || p.nativeTileset)) {
    return <BaseMapScreen gameZoom={gameZoom} key={assetId} target={target} name={p.name} tasks={tasks} onLibrary={p.onLibrary}
      lockedWhy={p.going ? '실행 중에는 바꾸지 않음' : null} packOnly={p.nativeTileset} tilePack={p.tilePack}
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
    return <TestMapScreen key={assetId} target={target} name={p.name} tasks={tasks} onLibrary={p.onLibrary}
      lockedWhy={p.going ? '실행 중에는 칠하지 않음' : null}
      next={edgeOn ? { id: 'to-edge', label: '경계 모양으로', run: () => openEdge(true) }
        : firstStage ? { id: 'to-pieces', label: '16조각 요청으로', run: () => { openMap(false); p.onStage(firstStage.def.id) } } : null}
      onFinishStage={() => { openMap(false); p.onStage(TILESET_FINISH_STAGE) }} />
  }
  const layoutButtons = p.nativeTileset && stageId === MATERIAL_FINISH_STAGE
    ? <button className="ws-btn" onClick={() => openMap(true)}>견본 방</button>
    : !stage.def.candidates && p.kind !== 'material' ? <>
    <button className="ws-btn" aria-pressed={layout === 'room'} onClick={() => { setPickedCheck(null); setLayout('room') }}>견본 방</button>
    <button className="ws-btn" aria-pressed={layout !== 'room'} onClick={() => { setPickedCheck(null); setLayout(p.kind === 'wall' ? 'sheet' : 'cut') }}>{p.kind === 'wall' ? '조각 시트' : '타일 보기'}</button>
  </> : null
  const orientationWhy = finishWhy ?? (variantPicked ? '변형은 돌리거나 뒤집을 수 없음' : !finish?.tiles.includes(picked) ? '시트 타일을 골라 주세요.' : null)
  const rotateWhy = orientationWhy ?? (settings?.kind === 'tileset' && (settings.tileset.view === 'quarter' || cut?.width !== cut?.height)
    ? '쿼터뷰 · 뒤집기만 가능' : null)
  const variantControls = finish ? <div className="tw-finish-bar">
    <TilesetWeightControls key={JSON.stringify([picked, finish.weights])} finish={finish} picked={picked} why={finishWhy}
      input={weightInput} onSave={(next) => { setNote(''); p.onSaveTileset?.(next) }} onRemove={changeVariant} />
    <div className="tw-orientation-tools">
      <IconButton icon="redo" label="시계 방향 90°" disabledWhy={rotateWhy}
        onClick={() => void showOrientation({ cut: picked, rotate: 90, flipX: false, flipY: false })} />
      <IconButton icon="side" label="좌우 뒤집기" disabledWhy={orientationWhy}
        onClick={() => void showOrientation({ cut: picked, rotate: 0, flipX: true, flipY: false })} />
      <IconButton icon="stack" label="위아래 뒤집기" disabledWhy={orientationWhy}
        onClick={() => void showOrientation({ cut: picked, rotate: 0, flipX: false, flipY: true })} />
    </div>
  </div> : null
  return <WorkspaceFrame showCanvasBackground root={root} crumbs={[{ label: '라이브러리', onClick: p.onLibrary }, { label: p.name }]}
    task={stage.def.label} tasks={tasks}
    state={p.going ? '실행 중' : p.failed?.gridRetry ? RUN_END_WORDS.failed : failedEmpty ? '결과 없음 · 마지막 실행 실패' : p.failed ? RUN_END_WORDS.failed : p.candidate ? '후보 손질 중' : p.waiting ? '결과 확인' : changedWords ?? (stage.state === 'confirmed' ? '확정함' : work ? '작업본' : draftLabels[p.kind])}
    next={p.next}
    editMenu={[{ id: 'setup', label: '작업 값·실행', run: () => setShowSettings(true) }]}
    viewMenu={[{ id: 'zoomIn', label: '확대', run: () => scale(zoom + 1) }, { id: 'zoomOut', label: '축소', run: () => scale(zoom - 1) },
      { id: 'zoomActual', label: '1배로 보기', on: actual, run: () => setActual(true) }, { id: 'zoomFit', label: '화면에 맞추기', on: !actual && zoom === 5, run: () => scale(5) },
      ...(repeatCanvas ? [{ id: 'grid', label: '격자', on: grid, run: () => setGrid(!grid) }] : []),
      ...(p.onClassic ? [{ id: 'classic', label: '단계 화면', run: p.onClassic }] : [])]}
    bar={<div className="tw-bar">
      {inPieces ? pieceSteps : null}
      {p.failed && hasPicture ? <><span className="tw-failed-line" role="alert">{p.failed.title} · {p.failed.reason}</span>
        {p.failed.gridRetry}
        {p.failed.openError && <button type="button" className="ws-btn" onClick={p.failed.openError}>오류 자세히</button>}</> : null}
      {p.kind === 'material' && cut && !crop && !resultPicture ? <>
        <select className="ws-btn tw-select-repeat" aria-label="반복 보기" value={repeat} onChange={(event) => setRepeat(Number(event.target.value))}>
          {[1, 2, 3, 5].map((n) => <option key={n} value={n}>{n} × {n} 반복</option>)}
        </select>
        <button type="button" className="ws-btn" onClick={() => {
          setRepeat(5)
          setGrid(false)
          scale(gameZoom ?? 1)
        }}>{gameZoom ? '게임 크기로 이어 보기' : '1배로 이어 보기'}</button>
        {cuts.length > 1 || stageId === MATERIAL_FINISH_STAGE ? <select className="ws-btn tw-select-piece" aria-label="변형" value={cut.id} onChange={(event) => pickItem(event.target.value)}>
          {cuts.map(({ id }, i) => <option key={id} value={id}>변형 {i + 1}</option>)}
        </select> : null}
        {stageId === MATERIAL_FINISH_STAGE ? <IconButton icon="plus" label="변형 더하기"
          disabledWhy={!canEdit ? '작업본을 고칠 수 없음' : cuts.length >= MATERIAL_VARIANT_LIMIT ? `변형은 ${MATERIAL_VARIANT_LIMIT}장까지` : null}
          onClick={() => void edit({ kind: 'add-variant', cut: cut.id })} /> : null}
      </> : null}
      {variantControls ?? layoutButtons}
      {compose ? <button className="ws-btn" aria-pressed={corrections} onClick={() => setCorrections(!corrections)}>경계 보정 {designPicture.tileJoinCorrections?.length ?? 0}칸</button> : null}
      {finding?.tilePairs && finding.tilePairs.length > 1 ? <select className="ws-btn" aria-label="연결 쌍" value={pairNo}
        onChange={(event) => { if (pickedCheck !== null) focusCheck(pickedCheck, finding, Number(event.target.value)) }}>
        {finding.tilePairs.map((_, i) => <option key={i} value={i}>연결 쌍 {i + 1}/{finding.tilePairs?.length}</option>)}
      </select> : null}
      {result?.beforePreview && result.afterPreview ? <button className="ws-btn" aria-pressed={compare} onClick={() => setCompare(!compare)}>전후 비교</button> : null}
      {wallCompare ? <select className="ws-btn tw-select-piece" aria-label="비교할 조각" value={shownPiece} onChange={(event) => setComparePiece(Number(event.target.value))}>
        {pieces.map((_, i) => <option key={i} value={i}>조각 {i + 1}</option>)}
      </select> : null}
      {changedWords ? <button className="ws-btn" onClick={() => setShowSettings(true)}>새 판 고르기</button> : null}
      {boxWall && stageId === WALL_FINISH_STAGE && stage.state === 'confirmed' && p.onMakeDoorSet
        ? <button type="button" className="ws-btn" onClick={p.onMakeDoorSet}>이 벽에 맞는 문틀 벌 만들기</button> : null}
      {cut && brokenSeams ? <button className="ws-btn" disabled={!canEdit} onClick={() => void edit({ kind: 'restore-seams', cut: cut.id })}>이음 되돌리기</button> : null}
      {cut && p.candidate?.onFillHoles && !boxWall ? <button className="ws-btn" disabled={!canEdit} onClick={() => {
        setFillBefore(result?.afterPreview ?? null)
        p.candidate?.onFillHoles?.(cut.id)
        setCompare(true)
      }}>구멍 메우기</button> : null}
      {mode === 'region' && !paintWhy ? <span className="tw-region"><input aria-label="손질할 내용" value={reason} onChange={(e) => setReason(e.target.value)} />
        <button className="ws-btn" disabled={!cut || !work?.layerId || !asked?.cells.length || !reason.trim() || !canRegion} onClick={() => {
          if (cut && work?.layerId && asked) p.onRegion?.(cut.id, work.layerId, asked.cells, reason.trim())
        }}>{asked?.label ?? `선택한 ${region.length}칸 다시 요청`}</button></span> : null}
      {p.bar}
    </div>}
    tools={<>
      {tools.map(({ id, label, icon }) => <IconButton key={id} icon={icon} label={label} tip="right" pressed={activeTool === id}
        disabledWhy={(id === 'arrange' ? compareWhy : paintWhy) ?? (canEdit ? null : !work ? '작업본 없음' : locked ? '다른 일 진행 중' : '결과를 받거나 버린 뒤')} onClick={() => {
        setMode(id)
        setNote('')
        if ((id === 'region' || id === 'paint') && p.kind === 'wall') setLayout('sheet')
        if (id === 'arrange' && placements.length) {
          setPickedCheck(null)
          setLayout('room')
        }
        if (id === 'protected-repair' && p.kind === 'wall' && cut?.protectedRepair) {
          setPickedCheck(null)
          setLayout('sheet')
          const first = atob(cut.protectedRepair).search(/[\x01\x02]/)
          setFocus((current) => ({ x: first % cut.width, y: Math.floor(first / cut.width), serial: (current?.serial ?? 0) + 1 }))
        }
      }} />)}
      <DesignReferenceButton control={reference} />
      {savedMotion && !p.waiting && !p.going ? <IconButton icon="loop" label="움직임 편집" tip="right" onClick={() => setShowSettings(true)} /> : null}
    </>}
    right={pieceList ? 'list' : undefined}
    palette={paints || pieceList || finish ? <>{paints ? <div className="tw-palette" aria-label="팔레트">
      {palette.map((value) => <button key={value} title={value} aria-label={value} aria-pressed={ink === value}
        style={{ background: value }} onClick={() => setColor(value)} />)}
    </div> : null}{pieceList}</> : null}
    canvas={<div className="tw-layout">
      <ErrorCanvasArrival root={root} assetId={assetId} stageId={stageId} />
      <div className="tw-main-picture">
        {boxWall ? <WallMaterialNotice pattern={wallMaterialPattern} /> : null}
        {stageId === MATERIAL_FINISH_STAGE ? <MaterialPatternNotice
          checks={p.waiting ? result?.tileChecks : stage.checks?.checks} disabled={!canRegion || !!paintWhy}
          onRedo={(why) => {
            setPickedCheck(null)
            setMode('region')
            setNote('')
            setReason(why)
          }} /> : null}
        {result?.tileRepair?.pythonNotice ? <span className="hint" role="status" style={{ overflowWrap: 'anywhere' }}>{result.tileRepair.pythonNotice}</span> : null}
        {finish ? <div className="tw-room-bar">
          {layoutButtons}
          {sample && <RoomTools gameZoom={gameZoom} zoom={canvasScale} onZoom={value => { setActual(false); setRoomZoom(value) }}
            repeats={repeats} marked={markRepeats} onMark={setMarkRepeats} disabled={!!finishWhy} onPick={() => {
              const id = repeats[0].id
              pickItem(id)
              const side = variantRow(finish, 'upper').includes(id) ? '위' : '아래'
              setNote(`오른쪽 ${side} 재질에서 ＋를 눌러 변형을 더하세요.`)
            }} />}
          {rebuildNote ? <div className="tw-rebuild-note">
            <span role="status">{rebuildNote}</span>
            {rebuildNote === REBUILD_WEIGHTS_LOST ? <button type="button" className="ws-btn" onClick={() => {
              if (!variantRow(finish, 'upper').includes(picked) && !variantRow(finish, 'lower').includes(picked)) pick(variantRow(finish, 'upper')[0])
              setFocusWeight(true)
            }}>비율 정하기</button> : null}
          </div> : null}
        </div> : null}
        {checkingOrientation ? <div className="tw-empty" role="status">타일 검사 중</div>
        : previewOrientation && cut ? <div className="tw-preview">
          <PieceCompare before={cut.preview} after={previewOrientation.result.image}
            box={{ x: 0, y: 0, width: cut.width, height: cut.height }} size={280}
            beforeLabel="바꾸기 전" afterLabel="바꾼 뒤" transformCheck={previewOrientation.result} />
          <div className="tw-bar">
            <button type="button" className="ws-btn" onClick={() => setOrientation(null)}>비교 닫기</button>
            <button type="button" className="ws-btn" disabled={!canEdit} onClick={() => void editFinish(
              (seen) => window.aixelStages.transformTile(target, previewOrientation.transform, seen), () => setOrientation(null)
            )}>적용</button>
          </div>
        </div>
        : showMotion ? <div className="tw-preview"><Band url={layout === 'room' ? motion.island : motion.river} cuts={columns.length} k={motionFrame}
          label={motion.view === 'quarter' ? '움직이는 쿼터뷰 타일' : '움직이는 견본 방'} /></div>
        : showRoom && boxWall && settings.wall.view === 'quarter' ? <SampleRoom sheet={room} />
        : showRoom ? <div className="tw-preview"><img src={room} alt={boxWall ? '견본 방 · 十자 방과 네 방향 문 방' : settings?.kind === 'wall' && settings.wall.view === 'top-down' ? '견본 방 · 사각 방과 꺾인 방' : '인물을 세운 견본 방'} /></div>
        // W84: a tileset's result is its pieces on one sheet, over the checker (a 빈 곳 덮개's first piece is clear).
        : resultPicture && !sheetCheck ? <div className="tw-preview">{!result.afterPreview ? null : p.kind === 'tileset' ? <img src={result.afterPreview} alt="후보 그림" className="tw-result-sheet" style={{ width: width * canvasScale }} />
          : <FitPicture src={result.afterPreview} alt="후보 그림" zoom={actual ? null : zoom / 5} onScale={setShownScale} />}</div>
        : !parts.length && !background && (result?.afterPreview ?? draftPicture) && !check ? <div className="tw-preview"><FitPicture src={(result?.afterPreview ?? draftPicture)!} alt="작업 그림" zoom={actual ? null : zoom / 5} onScale={setShownScale} /></div>
        : parts.length || background || sheetCheck ? <TileCanvas reference={reference} referenceRepeat={repeatCanvas ? repeat : undefined}
          referenceFraming={crop ? null : cropReference} label={canvasLabel} width={width} height={height}
          scale={canvasScale} grid={repeatCanvas ? grid : undefined} parts={resultPicture && !pair ? [] : parts} background={resultPicture && !pair ? sheetCheck?.pictureUrl ?? result.afterPreview : background} mode={canvasMode}
          selected={cut?.id ?? null} editable={canEdit && !activeToolWhy} color={ink} crop={crop} check={sheetCheck} focus={focus} region={region}
          corrections={corrections ? designPicture?.tileJoinCorrections : undefined} scroll={scroll.current}
          guides={!resultPicture && !p.candidate ? work?.guides : undefined}
          roomDots={sample && markRepeats && <RoomDots cells={repeats} width={sample.width} height={sample.height} zoom={canvasScale} />}
          marked={pieceGrid && layout === 'room' && (!sample || selected) ? cut?.id ?? null : null} outline={shownPiece >= 0 ? pieces[shownPiece] : null}
          onScroll={(left, top) => { scroll.current = { left, top }; hold(finish ? picked : cut?.id ?? '', zoom) }}
          onSelect={pick} onRegion={(_id, cells) => setRegion(cells)} onCrop={(x, y) => { if (cut) void edit({ kind: 'crop', cut: cut.id, x, y }) }}
          onArrange={(index, id) => {
            if (cutsById.has(selected)) setPlaced((all) => ({ ...all, [index]: selected }))
            else pick(id)
          }}
          onPaint={(id, cells, seam) => void edit({ kind: 'paint', cut: id, cells, seam, ...(repairMode && { repairProtected: true }) })}
          onProtected={(blocked) => {
            if (p.kind !== 'material') return setNote(repairMode ? '검사에 나온 보호 칸을 골라 주세요.' : '보호 칸이나 투명 칸에는 칠할 수 없습니다.')
            if (p.candidate) return setNote('이음새와 줄눈은 결과를 받은 뒤 작업본에서 고치세요.')
            if (blocked === 'edge') return setNote('반복 이음새입니다. 양끝은 가로 쌍, 위아래는 세로 쌍으로 고치세요. 모서리는 잠겨 있습니다.')
            if (repairMode) return setNote('줄눈만 고칠 수 있습니다. 일반 칸은 픽셀 칠하기로 돌아가세요.')
            if (blocked === 'mortar') return setNote('줄눈을 보호하고 있습니다. 왼쪽 방패 모양의 줄눈 고치기를 선택하세요.')
            setNote('투명 칸이나 이음새 바깥은 칠할 수 없습니다.')
          }} />
        : p.failed && failedEmpty ? <div className="tw-empty tw-failed" role="alert">
          {/* W82 Tkind (KindTileEmpty): the result's place as a dashed frame of the target size, and why the run stopped. */}
          {goal ? (() => {
            return <div className="tw-goal" style={goalBoxOf(goal)}>
              <strong>결과 없음</strong>
              <span>목표 {goal.width} × {goal.height} px · {goal.columns} × {goal.rows}칸</span>
            </div>
          })() : null}
          <div className="tw-failed-side">
            <strong>마지막 실행이 멈춘 까닭</strong>
            <span className="tw-failed-reason">{p.failed.reason}</span>
            {p.failed.gridRetry}
            <span className="tw-failed-also">{[p.failed.title.replace(/ 실패$/, ''), designPicked ? `시안 ${designPicked.number}` : '', stage.def.label].filter(Boolean).join(' · ')}</span>
            {designPicked?.preview ? <img className="tw-failed-design" src={designPicked.preview} alt="그 실행의 시안" /> : null}
            <span className="tw-failed-actions">{p.failed.openError && <button type="button" className="ws-btn" onClick={p.failed.openError}>오류 자세히</button>}{p.failed.actions.map((action) => <button key={action.id} className="ws-btn"
              disabled={!!action.disabledWhy} title={action.disabledWhy ?? undefined} onClick={action.run}>{action.label}</button>)}</span>
            {p.failed.also ? <span className="tw-failed-also">{p.failed.also}</span> : null}
          </div>
        </div>
        : reading ? <div className="tw-empty" role="status">작업본을 읽는 중</div>
        : <div className="tw-empty">{emptyText}
          {priorTodo ? <button type="button" className="ws-btn" onClick={stageTab(priorTodo).open}>{priorTodo.def.label}로 가기</button>
            : <button type="button" className="ws-btn" onClick={() => setShowSettings(true)}>만들기 방법</button>}
        </div>}
      </div>
      {corrections && designPicture?.tileJoinBefore ? <div className="tw-preview tw-compare"><span>경계 보정 전</span><img src={designPicture.tileJoinBefore} alt="경계 보정 전" /></div> : null}
      {compare && result?.beforePreview && !wallCompare ? <div className="tw-preview tw-compare"><span>손질 전</span><img src={result.beforePreview} alt="손질 전" /></div> : null}
      {wallCompare && result?.beforePreview && result.afterPreview ? <aside className="tw-side" aria-label="조각 비교">
        <strong>조각 {shownPiece + 1} · 구멍 메우기 비교</strong>
        <PieceCompare before={fillBefore ?? result.beforePreview} after={result.afterPreview} box={pieces[shownPiece]} size={260}
          beforeLabel={fillBefore ? '메우기 전' : '손질 전'} afterLabel={fillBefore ? '메운 뒤' : '지금'} />
      </aside> : wallBlock && blockPiece >= 0 && sheetPicture && !boxWall ? <aside className="tw-side" aria-label="막힘 안내">
        <strong>막힘 · {wallBlock.label} {wallBlock.amount}</strong>
        <span className="tm-dim">{(() => {
          const shown = blockMarks.reduce((sum, mark) => sum + mark.width * mark.height, 0)
          return shown < wallBlock.cellCount ? `빨간 칸 ${wallBlock.cellCount} 중 ${shown} 표시` : `빨간 칸 ${wallBlock.cellCount}`
        })()}</span>
        <strong>조각 {blockPiece + 1}</strong>
        <span className="tw-side-crops">
          {result?.beforePreview ? <PieceCrop src={result.beforePreview} box={pieces[blockPiece]} scale={3} label="손질 전 조각" /> : null}
          <PieceCrop src={sheetPicture} box={pieces[blockPiece]} scale={3} marks={blockMarks} label="막힌 조각" />
        </span>
        <span className="tm-dim">{result?.beforePreview ? '손질 전 · 지금(빨간 칸)' : '지금(빨간 칸)'}</span>
        {wallBlock.id === 'alpha' ? <>
          <span className="tm-dim">색과 무관 · 손질보다 시안을 다시</span>
          {designStage ? <button type="button" className="ws-btn" onClick={() => { openSettingsOnArrival(root, assetId, designStage.def.id); p.onStage(designStage.def.id) }}>시안 다시 요청</button> : null}
        </> : null}
      </aside> : null}
      {pieceGrid ? <PieceGrid pieces={sheetPieces} picked={finish ? picked : cut?.id ?? null} uses={useCount} counted={placements.length > 0}
        lastIsLower={finish?.tiles.length === 47 && !!finish.lower} columns={finish?.tiles.length === 16 ? 4 : undefined} onPick={pickItem}>
        {finish ? <TilesetVariantRows finish={finish} names={variantNames} picked={picked} preview={previewOf}
          uses={placements.length ? useCount : undefined} why={finishWhy}
          onPick={pickItem} onAdd={changeVariant} /> : null}
      </PieceGrid> : null}
    </div>}
    // W82: the timeline is for time only (움직이는 타일). 시안 are picked in the list at the right, pieces on the canvas;
    // a piece's 견본 방 쓰임 is on the status line and the checks are in the check list.
    timeline={motion ? <WorkspaceTimeline axis={{ kind: 'columns', columns: stage.def.candidates ? design.map(({ id, number }) => ({ id, label: `시안 ${number}` })) : columns, columnWidth: 106 }}
      selection={{ rowId: 'pieces', cutId: stage.def.candidates ? stage.design?.pickedId ?? null : motion ? columns.find(({ id }) => id === selected)?.id ?? '0' : cut?.id ?? null }}
      playback={motion ? playback : undefined} rows={[
        { id: 'pieces', name: stage.def.candidates ? '시안' : motion ? '움직이는 타일' : '원본 조각',
          cells: Object.fromEntries((stage.def.candidates ? design : cuts).map(({ id, preview }) => [id, <img className="tw-thumb" src={preview ?? undefined} alt="" />])) },
        ...(placements.length ? [{ id: 'uses', name: '견본 방 쓰임',
          cells: Object.fromEntries(cuts.map(({ id }) => [id, `쓰임 ${useCount(id)}곳`])) }] : []),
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
    report={!p.waiting && stage.checks?.checks.some(({ id }) => id === TILE_PACK_BORDER_CHECK) ? stage.checks : undefined}
    checks={[...blocked.map((item, index) => ({ id: String(index), label: item.label, level: item.level === 'block' ? 'block' as const : 'warn' as const, where: item.amount,
      ...(item.id === TILE_PACK_BORDER_CHECK ? { text: item.text } : {}),
      ...(item.cells.length || item.areas?.length || item.pictureUrl || item.tilePairs?.length
        ? { spot: { frameId: item.frameId ?? undefined, cells: item.cells } } : {}) })),
      ...(wordsEdge ? [{ id: 'edge-words', label: '경계 모양은 글 재질에선 아직 안 씀', level: 'warn' as const, where: '16조각' }] : [])]}
    checked={!!result || !!stage.checks}
    onCheck={({ id }) => { const index = Number(id); if (blocked[index]) focusCheck(index, blocked[index]) }}
    checkActions={p.onRecheck ? [{ id: 'recheck', label: '다시 검사', run: p.onRecheck, disabledWhy: locked ? '처리하는 중입니다' : null }] : undefined}
    undo={{ id: 'undo', label: '되돌리기', disabledWhy: !canEdit || !work?.undo || !!p.candidate ? '되돌릴 편집 없음' : null, run: () => void edit({ kind: 'undo' }) }}
    redo={{ id: 'redo', label: '다시 하기', disabledWhy: !canEdit || !work?.redo || !!p.candidate ? '다시 할 편집 없음' : null, run: () => void edit({ kind: 'redo' }) }}
    note={note || (repairMode ? (p.kind === 'material' ? '표시된 줄눈만 칠합니다. 마치면 픽셀 칠하기로 돌아가세요.' : '조각 안은 칠하고, 밖은 지웁니다.') : '') || check?.text || wallFootBlock?.text || (boxWall && wallBlock ? `막힘 · ${wallBlock.label} ${wallBlock.amount} · ${wallBlock.text}` : '') || (!rebuildNote ? p.message : '') || (p.kind === 'material' && canEdit ? '이음새 잠김' : '')}
    info={reading ? '' : failedEmpty && goal ? `목표 ${goal.width} × ${goal.height} px`
      : !hasPicture ? '' : `${width}×${height} · ${Number((shownScale ?? canvasScale).toFixed(2))}배${uses}${repeatCanvas ? ` · ${repeat} × ${repeat} 반복` : ''}`}>
    {showSettings ? <div className="tw-dialog-back"><section className="tw-dialog" role="dialog" aria-modal="true" aria-label="작업 값·실행">
      <button className="ws-btn tw-close" onClick={() => setShowSettings(false)}>닫기</button>
      {p.settings(() => setShowSettings(false))}
    </section></div> : null}
    {mode === 'region' && !paintWhy ? <div className="tw-worker">{p.worker}</div> : null}
  </WorkspaceFrame>
}
