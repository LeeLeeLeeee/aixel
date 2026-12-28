import { watchPendingEdits, untilSaved } from '../common/pendingEdits'
import { ownsEditingKeys } from '../common/ownsEditingKeys'
import { DesignReferenceButton, useDesignReference } from '../common/DesignReference'
import type { EditorStageReturn, EditorStart, LayerExitGuard } from './editorEntry'
import { LAYER_PAINT_LAYER, MASK_PALETTE_WHY, parseLayerPaintStage, TILE_MOTION_PAINT } from '../../shared/layered/paint'
import { useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import {
  areaCells,
  cellAt,
  floodFill,
  inRect,
  linePoints,
  nearestColor,
  replaceColor,
  strokeEdits,
  underlayColors,
  withEdits,
  type Area,
  type CellEdit,
  type Grid,
  type ColorSource,
  type PaintColor,
  type Point,
  type Rect
} from '../../core/methods/pixel/tools'
import type { PendingPaint, EditorAction, EditorInputRecord, EditorLayer, EditorResult, EditorRig, EditorRigJoint, EditorRigPart, EditorTarget, EditorVersion, EditorView } from '../../shared/editor'
import { partLabel } from '../../core/methods/pixel/rigNames'
import { shapeCopyName } from '../../shared/rig'
import { DitherPanel } from './DitherDialog'
import { FinishPanel, type EffectPreview } from './FinishDialog'
import { GuidePanel, RampRow } from './RigPanel'
import { TurnRow, useTurnPreview } from './TurnPreview'
import { GuideProblemPixels } from '../common/GuideProblemPixels'
import { GuideOverlay, JointBones, RigHandles } from './RigHandles'
import { RigLayers } from './RigLayers'
import icon from '../assets/icon-64.png'
import { Canvas, typesText, type CanvasPreview, type Look } from './Canvas'
import { useCanvasBackground } from './canvasDisplay'
import type { CompareMode } from '../stage/Picture'
import { shortcutKey } from '../common/shortcutKey'
import { resolveEditorKey, TOOL_KEYS, TOOL_LABELS, type DrawingTool, type Popup } from './editorKeys'
import { LayerMenu } from './LayerMenu'
import { ShortcutDialog } from './ShortcutDialog'
import { EditorRun, MotionEditorRun } from './EditorRun'
import { ErrorDetail, errorDetailOf } from './ErrorDetail'
import { compositeCells, colorShownAt, effectLayerCells, gridOf, layerAtCell } from './paint'
import { HistoryPanel, PalettePanel, type PaletteNote } from './Panels'
import { useLayerOpacity } from './layerOpacity'
import { drawnCanvas, hasChangedDrawnPose, MODEL_LAYER_ID } from './drawnCuts'
import { partRangeView, partsAt, pointedOutline, RANGE_STRENGTH, strokeOwner } from './partRange'
import type { CutEdit } from '../../core/methods/pixel/cutEdits'
import { usePartDrawer } from './PartDrawer'
import { MoveFrame } from './MoveFrame'
import { HandleTags, type HandleTag } from '../workspace/effects/HandleTags'
import { useCutSplit, type Split } from './CutSplit'
import { CursorPop, PalettePop, RegionBar, ToolPop, type RegionAction } from './QuickPanels'
import { CheckPanel, numbered, useEditorRecheck, useOtherCharacters, useTouchStage } from './StagePanels'
import { recordWho } from '../stage/stageModel'
import { formatDay } from '../stage/tasks/TaskPieces'
import { turnCheck } from '../stage/CheckSettings'
import { rowOffKey, settingByKey } from '../../shared/checkSettings'
import { CONFIRM_REASON_LIMIT } from '../../shared/tileKinds'
import { index as cutIndexOf, TagEditor, tagsAt, type TagDraft } from './Timeline'
import { useAssetRuns, type Crumb } from '../common/TopBar'
import { canvasWords, innerStageName, isEnded, limbSwapWords, mapWords, stageRun, workerLabel } from '../stage/words'
import { GUIDE_SHAPES, useGuideTools, useRigTools, type RigTool } from './useRigTools'
import { useAreaSelection, type AreaTool } from './useAreaSelection'
import { layerTarget, partTarget, toShape, type LayerTarget, type PaintTarget } from './paintTarget'
import { PastRuns } from '../stage/tasks/TaskPieces'
import type { CanvasBarProps } from '../workspace/CanvasBar'
import { POSE_VIEW_NAMES } from '../stage/tasks/PoseFirst'
import { bodyPartNames, lookCheckText } from '../../shared/bodyWords'
import { strayCells } from '../../shared/strayCells'
import { checkKey, flexSheetHint, QualityFinding, qualityRows } from '../stage/Cards'
import { isJointModelCheck } from '../../shared/characterSteps'
import { cutRuleText, guideStopLines } from '../stage/tasks/PoseTask'
import { PoseParts } from '../stage/tasks/PoseParts'
import { pictureShortcutBlocked, WorkspaceFrame } from '../workspace/WorkspaceFrame'
import { ToolGroup, ToolSep, type WorkspaceTool } from '../workspace/WorkspaceTools'
import { IconButton, type IconName } from '../common/IconButton'
import { GROUP_ROW, motionVersion, MotionVersionTimeline, PixelTimeline, type MotionVersion } from '../workspace/timeline/PixelTimeline'
import { STRIDE_ROOM, StrideGround } from '../workspace/stride/StrideGround'
import type { WorkspaceCheck, WorkspaceCommand, WorkspaceTask, WorkspaceView } from '../workspace/contract'
import { assetViewOf, placeOf, rememberAssetView, rememberPlace } from '../workspace/place'
import { CharacterStageContext } from '../workspace/assets/CharacterStage'
import type { CharacterSlots } from '../workspace/assets/types'
import { LAYERS_STAGE } from '../../shared/characterLayers'
import { PicturePicks, type PictureItem } from '../workspace/assets/PicturePicks'
import { BodyLines, FenceOverlay, usePartFence, PartRows, partsPicture, withoutParts } from '../workspace/assets/PartRows'
import '../workspace/assets/assets.css'
import type { LimbDepthWarning, StageCheck, StageView } from '../../shared/stages'
import { isMotionStage } from '../../shared/motions'
import type { RunView } from '../../shared/runs'
import { EditorComparison, useEditorComparison, EditorOpacity, FloatingPreview, GamePreview, PictureAtGameSize, PreviewModes, usePictureSize } from './EditorPreview'
import { JointTimeline, useJointModel } from './EditorJoints'
import { EffectOverlayAction } from './EffectOverlay'
import './editor.css'

function InputRecords({ target, stageLabel, version, runs }: {
  target: EditorTarget; stageLabel: string; version: EditorVersion | undefined; runs: readonly RunView[]
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [records, setRecords] = useState<EditorInputRecord[] | null | 'error'>(null)
  useEffect(() => {
    if (!open) return
    let current = true
    void window.aixelEditor.editorInputRecords(target, version?.version ?? null).then((rows) => {
      if (current) setRecords(rows)
    }, () => {
      if (current) setRecords('error')
    })
    return () => { current = false }
  }, [open, target, version?.version])

  return <details className="task-records" onToggle={({ currentTarget }) => setOpen(currentTarget.open)}>
    <summary>{canvasWords.records}</summary>
    <table className="task-records-table">
      <thead><tr><th scope="col">단계</th><th scope="col">판</th><th scope="col">누가 · 언제</th></tr></thead>
      <tbody>
        <tr><th scope="row">{stageLabel}</th>
          <td>{version ? `${version.version}판` : canvasWords.draft}</td>
          <td>{version ? recordWho(version, runs, formatDay) : '확정 전'}</td>
        </tr>
        {!Array.isArray(records) ? <tr><td colSpan={3}>{records === 'error' ? '기록을 읽지 못했습니다.' : '기록 읽는 중'}</td></tr>
          : records.map(({ ref, assetName, stageLabel, record }) => <tr key={JSON.stringify([ref.assetId, ref.stageId, ref.version, ref.hash])}>
            <th scope="row">{assetName ? `${assetName} · ` : ''}{innerStageName(ref.stageId, stageLabel)}</th>
            <td>{record?.preview ? <details><summary>{ref.version}판</summary><img className="px" src={record.preview} alt={`${ref.version}판 그림`} /></details> : `${ref.version}판`}</td>
            <td>{record ? recordWho(record, runs, formatDay) : '기록 없음'}</td>
          </tr>)}
      </tbody>
    </table>
  </details>
}

let heldDrawing: { name: string; stored: boolean } | null = null
if (typeof window !== 'undefined') watchPendingEdits(() => heldDrawing)

type Tool = DrawingTool | RigTool
type CellHandler = ComponentProps<typeof Canvas>['onCell']
const seenUnderlays = new Set<string>()

/** Part tools, shown only for an asset that moves by parts; which ones depends on the stage. */
const RIG_TOOLS: { id: RigTool; label: string; d: string; hint?: string; stages: EditorRig['stage'][] }[] = [
  { id: 'part', label: '부위 고르기', d: 'M4 3 L15 10 L10 11 L7.5 16 Z', stages: ['joints', 'parts', 'directions', 'motion', 'other'] },
  { id: 'joint', label: '관절', d: 'M5 15 L10 10 L15 5 M10 10 m-2 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0', hint: '관절 · 점 끌어 옮기기', stages: ['joints'] },
  { id: 'anchor', label: '붙는 점', d: 'M10 3 V17 M3 10 H17 M10 10 m-2.5 0 a2.5 2.5 0 1 0 5 0 a2.5 2.5 0 1 0 -5 0', hint: '붙는 점 · 누른 픽셀로 옮김 · 나누지 않은 도는 점도 함께', stages: ['parts'] },
  { id: 'pivot', label: '도는 점', d: 'M4 4 H16 V16 H4 Z M10 7 V13 M7 10 H13', hint: '도는 점 · 누른 픽셀로 옮김 · 붙는 점과 같은 픽셀이면 나눔', stages: ['parts'] },
  { id: 'guide', label: '울타리', d: 'M4 6 H16 V14 H4 Z M4 4 V16 M16 4 V16 M8 6 V14 M12 6 V14', stages: ['parts'] },
  { id: 'move', label: '픽셀 옮기기', d: 'M3 3 H8 V8 H3 Z M12 12 H17 V17 H12 Z M8 8 L12 12 M12 9 V12 H9', hint: '픽셀 옮기기 · 끈 픽셀을 고른 부위로 · 합친 그림 그대로', stages: ['parts'] }
]

/** W82 작업 화면 도구 아이콘(캔버스 「아이콘 · 툴팁 글 · 키」 판). */
const TOOL_ICONS: Record<string, IconName> = {
  pencil: 'pencil', eraser: 'eraser', picker: 'picker', fill: 'fill', swap: 'swap', select: 'select', wand: 'wand', lasso: 'lasso', layer: 'layer_pick', finish: 'outline',
  part: 'cursor', joint: 'joint', anchor: 'attach', pivot: 'pivot', guide: 'fence', move: 'move'
}

const TOOLS: { id: Tool | 'finish'; label: string; key: string; d: string; hint: string }[] = [
  { id: 'pencil', label: TOOL_LABELS.pencil, key: TOOL_KEYS.pencil, d: 'M3 17 L4 13 L13.5 3.5 L16.5 6.5 L7 16 Z M11.5 5.5 L14.5 8.5', hint: '연필 (B) · 1픽셀 선' },
  { id: 'eraser', label: TOOL_LABELS.eraser, key: TOOL_KEYS.eraser, d: 'M8.5 16 L3.5 11 L11 3.5 L16.5 9 L9.5 16 Z M7 7.5 L12.5 13 M9.5 16 H17', hint: '지우개 (E) · 투명하게' },
  { id: 'picker', label: TOOL_LABELS.picker, key: TOOL_KEYS.picker, d: 'M13 3 L17 7 L15 9 L11 5 Z M12.5 6.5 L5 14 L4 16 L6 15 L13.5 7.5', hint: '스포이트 (I) · 팔레트 밖 색은 거절' },
  {
    id: 'fill',
    label: TOOL_LABELS.fill,
    key: TOOL_KEYS.fill,
    d: 'M9 3.5 L15.5 10 L9.5 16 L3.5 10 L8 5.5 M3.5 10 H15.5 M17 12.5 C18 14 18 15.5 17 15.5 C16 15.5 16 14 17 12.5',
    hint: '채우기 (G) · 이어진 같은 색 · 선택이 있으면 그 안만'
  },
  { id: 'swap', label: TOOL_LABELS.swap, key: TOOL_KEYS.swap, d: 'M3 3 H9 V9 H3 Z M11 11 H17 V17 H11 Z M12 5 H15 V8.5 M13.5 7 L15 8.5 L16.5 7', hint: '색 바꾸기 (R) · 레이어의 같은 색 모두 · 선택이 있으면 그 안만' },
  {
    id: 'select',
    label: TOOL_LABELS.select,
    key: TOOL_KEYS.select,
    d: 'M3.5 4.5 H6 M8.5 4.5 H11.5 M14 4.5 H16.5 V7 M16.5 9 V11 M16.5 13 V15.5 H14 M11.5 15.5 H8.5 M6 15.5 H3.5 V13 M3.5 11 V9 M3.5 7 V4.5',
    hint: '사각형 선택 (M) · Shift 더하기 · Alt+Shift 빼기 · 끌어 옮김 · 화살표 1픽셀 · Esc 풀기'
  },
  { id: 'wand', label: TOOL_LABELS.wand, key: TOOL_KEYS.wand, d: 'M3 17 L12 8 M11 6 L14 9 M15 2 V5 M18 5 H15 M16 8 L15 7', hint: '같은 색 선택 (W) · 이어진 같은 색 · Shift 더하기 · Alt+Shift 빼기' },
  { id: 'lasso', label: TOOL_LABELS.lasso, key: TOOL_KEYS.lasso, d: 'M10 3 C16 3 18 6 17 9 C16 12 12 13 8 12 C3 11 2 7 4 5 C5 4 7 3 10 3 M7 12 C6 14 7 15 8 17', hint: '둘러 그려 선택 (L) · Shift 더하기 · Alt+Shift 빼기' },
  { id: 'layer', label: TOOL_LABELS.layer, key: TOOL_KEYS.layer, d: 'M9 3 L16 6.5 L9 10 L2 6.5 Z M10 10 L18 13.5 L14.5 14.5 L13 18 Z', hint: '레이어 선택 (V) · 그림을 누르면 그 레이어를 고름' },
  { id: 'finish', label: '외곽선 그리기', key: TOOL_KEYS.finish, d: 'M4 4 H16 V16 H4 Z M7 7 H13 V13 H7 Z', hint: '외곽선 그리기 · 외곽선, 그늘색, 안티에일리어싱' }
]

/** The answer names the layer to work on next: nothing is drawn on the old one meanwhile. */
const NEW_LAYER_ACTIONS = new Set<EditorAction['type']>(['addLayer', 'duplicateLayer', 'cellsToLayer', 'mergeDown', 'mergeVisible'])
/** The new layer's name is typed on its row at once. */
const NAMED_LAYER_ACTIONS = new Set<EditorAction['type']>(['cellsToLayer', 'duplicateLayer'])
const isAreaTool = (tool: string): tool is AreaTool => tool === 'select' || tool === 'wand' || tool === 'lasso'

/** Where a problem of 부위 is mended: on the joints, or by giving pixels to another part. */
const JOINT_ISSUES = new Set(['joints', 'fit', 'stand', 'stub', 'boneOnPart', 'flex'])
const PAINT_ISSUES = new Set(['emptyParts', 'tinyParts', 'crumbs', 'whole', 'brokenParts', 'partReach'])

const GUIDE_LOCK = '울타리 바뀜 · 먼저 다시 잘라 주세요'
const GUIDE_LOCKED_TOOLS = new Set<Tool | 'finish'>(['pencil', 'eraser', 'fill', 'swap', 'move', 'finish'])
const POP_HINT = 'P 팔레트, T 도구'
/** W70b 30번: the wash of the cut before and after under the picture. */
const ONION_BEFORE = '#ff5a5a'
const ONION_AFTER = '#4aa3ff'
interface Note {
  text: string
  refused: boolean
  scope?: 'swap' | 'finish' | 'dither' | 'underlay'
  /** W77 Z4: a failure's original error, folded under 「자세한 오류」. */
  detail?: string
}

function firstEditable(view: EditorView): string | null {
  return [...view.layers].reverse().find((l) => l.lockedWhy === null)?.id ?? null
}

function fitZoom(width: number, height: number, box: HTMLElement, below = 0): number {
  const z = Math.floor(Math.min((box.clientWidth - 48) / width, (box.clientHeight - (below ? below + 4 : 24)) / height))
  return Math.max(1, Math.min(32, z))
}

/** `onStage` opens the stage screen (확정은 거기서); null for an asset without stages, which confirms here. */
/** Stage labels carry their number (`04 손질`); the work screen shows the name only. */
const plainStage = (label: string): string => label.replace(/^\d+\s+/, '')

function cellKey(c: { x: number; y: number }): string {
  return `${c.x},${c.y}`
}

/** Hatching over the cells of a layer that the picture does not show. */
function GuessedCells({ cells, width, height, zoom, flip }: { cells: number[]; width: number; height: number; zoom: number; flip: boolean }): React.JSX.Element {
  return <svg className="ed-guide-overlay" aria-hidden="true" width={width * zoom} height={height * zoom} viewBox={`0 0 ${width} ${height}`}>
    <defs><pattern id="ed-guessed" width=".5" height=".5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width=".5" height=".5" fill="#fff" fillOpacity=".25" /><rect width=".2" height=".5" fill="#111" fillOpacity=".85" />
    </pattern></defs>
    <path fill="url(#ed-guessed)" transform={flip ? `translate(${width} 0) scale(-1 1)` : undefined}
      d={cells.map((cell) => `M${cell % width} ${Math.floor(cell / width)}h1v1h-1z`).join('')} />
  </svg>
}

export interface MotionCutEditor {
  rebuildRequestedCuts(frameIds: string[], draftHash: string): Promise<string>
}

const JOINT_ARROWS: Record<string, { x: number; y: number }> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 }
}

export function Editor({
  target: { root, assetId, stageId },
  onBack,
  onStage,
  returnLabel = '단계 화면으로',
  onRedoCuts,
  start,
  onLayerPainted,
  layerExitGuard,
  onOpenStage,
  motionCutEditor,
  onLost,
  character
}: {
  target: EditorTarget
  /** Kept for the character motion caller during its migration. */
  workspace?: boolean
  /** W81 「하는 일 ▾」: open another stage of this asset. */
  onOpenStage?: (stageId: string) => void
  /** W81 F: a character's 자세 확인 and motion cuts in the work screen (path choices, tasks, next action, send box). */
  character?: CharacterSlots
  motionCutEditor?: React.Ref<MotionCutEditor>
  onLost?: (error: string) => void
  onBack: () => void
  onStage: ((request?: EditorStageReturn) => void) | null
  /** M37f: a layer picture (`layerpaint-…` stage) was put into the layer; the app goes back to 레이어 편집 with these words. */
  onLayerPainted?: (message: string) => void
  layerExitGuard?: { current: LayerExitGuard | null }
  /** 「고른 컷만 다시 요청」: the motion stage screen takes the checked cut IDs. Left out: the button is off with its reason. */
  onRedoCuts?: (frameIds: string[], current: boolean) => void
  returnLabel?: string
  start?: EditorStart
}): React.JSX.Element {
  // A library refresh can pass a new object for the same draft. Keep the session and its selected cut.
  const target = useMemo<EditorTarget>(() => ({ root, assetId, stageId }), [root, assetId, stageId])
  const { issueCell, frameId, partId: initialPartId, guideGroupId, guideProblemCells: initialProblemCells, retryGuideCut, tool: initialTool, showHidden: initialShowHidden } = start ?? {}
  const reference = useDesignReference(target, character?.poseView === 'parts' ? 'rig-parts' :
    character?.poseView === 'pose' ? 'rig-pose' : undefined, !!character?.map, !!character?.map)
  const [view, setView] = useState<EditorView | null>(null)
  const [openError, setOpenError] = useState<{ text: string; detail?: string } | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  // W89 a1: a new run end said by the character (its note, under a new key) is newer than the editor's last result;
  // the same run read again keeps an editor note made since.
  const characterNoteKey = character?.noteKey ?? null
  useEffect(() => { if (characterNoteKey) setNote(null) }, [characterNoteKey])
  const [tool, setTool] = useState<Tool>('pencil')
  const [dither, setDither] = useState<{
    layerId: string
    partId: string | null
    grid: Grid
    rect: Area
    editable?: (x: number, y: number) => boolean
    apply: (edits: CellEdit[]) => boolean
  } | null>(null)
  const [finishOpen, setFinishOpen] = useState(false)
  const [putting, setPutting] = useState(false)
  const puttingLayer = useRef(false)
  const [solo, setSolo] = useState(false)
  const [namingLayer, setNamingLayer] = useState<string | null>(null)
  const [layerMenu, setLayerMenu] = useState<{ x: number; y: number } | null>(null)
  const [pendingLayerAdds, setPendingLayerAdds] = useState(0)
  const addingLayer = pendingLayerAdds > 0
  /** U4: what an open effect panel would change, drawn on the picture before anything changes. */
  const [fxPreview, setFxPreview] = useState<EffectPreview | null>(null)
  const currentFrameId = useRef<string | null>(null)
  /** The draft of the last answer, and how many edits were refused: `savedHash` reads both once the queue is done. */
  const answered = useRef({ docHash: '', refused: 0 })
  const [wsPlaying, setWsPlaying] = useState(false)
  const [wsPlayFrame, setWsPlayFrame] = useState<string | null>(null)
  /** W201 바닥 눈금: the play's time, and the picture's corner on the canvas. */
  const playClock = useRef(0)
  const pictureCorner = useRef<HTMLSpanElement>(null)
  const [wsPlayTag, setWsPlayTag] = useState<string | null>(null)
  const [wsTagEdit, setWsTagEdit] = useState<{ name: string | null; draft: TagDraft } | null>(null)
  const playing = wsPlaying
  const stopPlayback = useCallback(() => {
    setWsPlaying(false)
    setWsPlayFrame(null)
  }, [])
  /** M18b 「그 칸 보기」: the check whose cells the canvas was last brought to, and the area it scrolled to. */
  const [spot, setSpot] = useState<{ checkId: string; area: Rect; key: number } | null>(null)
  /** W81: the work screen's check list is open (its marks show like the checks drawer's). */
  const [wsChecksOpen, setWsChecksOpen] = useState(false)
  const setChecksOpen = useCallback((open: boolean) => {
    setWsChecksOpen(open)
    if (!open) setWsProposalOpen(false)
  }, [])
  /** W81 F 자세 확인: 「몸 틀 겹치기」 and 「부위 펼치기」 on the work screen. */
  const [wsBody, setWsBody] = useState(character?.poseView !== 'parts')
  /** W85: 관절 화면의 「부위」에서 붙는 점·도는 점을 켜고 끔(옛 편집기의 「붙는 점 보기」). */
  const [wsPoints, setWsPoints] = useState(true)
  const [wsSpread, setWsSpread] = useState(false)
  /** W81 F2b: a motion check's cells, marked while the check list is open (the character gives its own checks). */
  const [wsSpotMark, setWsSpotMark] = useState<{ id: string; frameId: string; cells: { x: number; y: number }[]; label: string } | null>(null)
  /** W81 F2b 자세 확인: parts hidden from view (보기만; the picture and its parts stay as they are). */
  const [wsHiddenParts, setWsHiddenParts] = useState<ReadonlySet<string>>(new Set())
  const [partPopup, setPartPopup] = useState<'range' | 'shapes' | 'palette' | 'turn' | null>(null)
  const [hoverPart, setHoverPart] = useState<string | null>(null)
  const [focusPart, setFocusPart] = useState<string | null>(null)
  const [frameMove, setFrameMove] = useState<{ frameId: string; hash: string; x: number; y: number } | null>(null)
  const frameGrab = useRef<Point | null>(null)
  /** W81: a layer dialog of the edit menu (rename, view opacity). */
  const [wsLayerDialog, setWsLayerDialog] = useState<{ kind: 'rename' | 'opacity' | 'group' | 'part'; layerId: string; name: string } | null>(null)
  /** U4-4: the cell under the mouse while 색 바꾸기 is the tool. */
  const [swapAt, setSwapAt] = useState<Point | null>(null)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [color, setColor] = useState<string | null>(null)
  const [useUnderlay, setUseUnderlay] = useState(false)
  const [underlayView, setUnderlayView] = useState(false)
  const [highlightedUnderlay, setHighlightedUnderlay] = useState<{ layerId: string; frameId: string } | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [pointerCell, setPointerCell] = useState<Point | null>(null)
  const [look, setLook] = useState<Look>('plain')
  const [flip, setFlip] = useState(false)
  const [grid, setGrid] = useState(true)
  const background = useCanvasBackground()
  const [compare, setCompare] = useState(false)
  const [compareMode, setCompareMode] = useState<CompareMode>('wipe')
  const [compareOpacity, setCompareOpacity] = useState(50)
  const [wsPreview, setWsPreview] = useState(false)
  const layerPaint = parseLayerPaintStage(target.stageId)
  const inherited = useContext(CharacterStageContext)
  const mapped = !!character?.map && !layerPaint
  const sources = character?.canvasSources
  const [previewChoice, setPreviewChoice] = useState<'game' | 'design' | 'base' | 'rig' | 'none'>(
    character?.poseView && character.map ? 'none' : character?.poseView ? 'rig' : 'game')
  const [canvasTarget, setCanvasTarget] = useState<string | null>(null)
  const versionRequest = useRef(0)
  const [archive, setArchive] = useState<number | MotionVersion | null>(null)
  const saved = archive && typeof archive !== 'number' ? archive : null
  const canvasVersion = typeof archive === 'number' ? archive : saved?.source.version ?? null
  const selectSavedCut = (index: number): void => {
    if (!saved) return
    stopPlayback()
    setArchive({ ...saved, selected: index, ms: saved.spans[index].startMs })
  }
  const [reviewMarks, setReviewMarks] = useState(true)
  const base = sources?.baseVersions.at(-1)
  const versions = view?.motionVersions ?? sources?.versions ?? []
  const oldVersion = versions.find(({ version }) => version === canvasVersion)
  const savedFrame = (wsPlaying && saved?.preview.frames.find(frame => frame.id === wsPlayFrame)) || saved?.preview.frames[saved.selected]
  const oldPicture = savedFrame?.picture ?? oldVersion?.preview
  const [restoringVersion, setRestoringVersion] = useState(false)
  const stillSize = usePictureSize(saved ? undefined : oldPicture)
  const oldPictureSize = saved?.preview ?? stillSize
  const showDesignReference = !mapped || previewChoice === 'design'
  const [wsCompareTarget, setWsCompareTarget] = useState<string | null>(null)
  const [wsPoseReadOnly, setWsPoseReadOnly] = useState(false)
  const [layerExit, setLayerExit] = useState<((message?: string) => void) | null>(null)
  const [wsProposalOpen, setWsProposalOpen] = useState(false)
  const [jointSymmetry, setJointSymmetry] = useState(false)
  const [jointOpacity, setJointOpacity] = useState(45)
  const [qualityKey, setQualityKey] = useState<string | null>(null)
  const [bodyPopup, setBodyPopup] = useState<{ kind: 'review' | 'tools'; finding?: string } | null>(null)
  const [jointModel, setJointModel] = useState(false)
  const [underlayOpacity, setUnderlayOpacity] = useState(50)
  const [onionOpacity, setOnionOpacity] = useState(50)
  const [showHidden, setShowHidden] = useState(initialShowHidden === true)
  const [onion, setOnion] = useState(false)
  const [onionNext, setOnionNext] = useState(false)
  /** Ignore the rest of a press that started during playback or a layer save. */
  const ignorePress = useRef(false)
  /** The key that stopped the play; its held-down repeats do nothing until it comes up or another key is pressed. */
  const stopKey = useRef<string | null>(null)
  /** Cuts ticked on the timeline for 「고른 컷만 다시 요청」. */
  const [checked, setChecked] = useState<string[]>(() => start?.checkedCuts ?? [])
  /** 「고른 컷」: recolouring, moving and clearing go to the ticked cuts instead of the shown one. */
  const [acrossCuts, setAcrossCuts] = useState(false)
  const redoFrames = useMemo(() => view?.frames.filter(({ id }) => checked.includes(id)).map(({ id }) => id) ?? [], [view?.frames, checked])
  const currentCut = view?.frameId
  const onRedoSelection = character?.onRedoSelection
  useLayoutEffect(() => {
    if (currentCut) onRedoSelection?.(redoFrames.length ? redoFrames : [currentCut], redoFrames.length === 0)
  }, [currentCut, redoFrames, onRedoSelection])
  // A drawn motion's 자세 그림 and 모형 are display-only.
  const [poseCompare, setPoseCompare] = useState<CompareMode | null>(null)
  const [poseOpacity, setPoseOpacity] = useState(50)
  const [modelShown, setModelShown] = useState(false)
  const [modelOpacity, setModelOpacity] = useState(50)
  /** W71 4-3: the cuts a 「다시 그리기」 button put in the send box; `seq` opens it again on each press. */
  const [fittedZoom, setFittedZoom] = useState(0)
  const [manualZoom, setManualZoom] = useState<number | null>(null)
  const autoFit = manualZoom === null
  const zoom = manualZoom ?? fittedZoom
  /** M13a: the palette or tool window open by the mouse, at the pointer's screen place when it opened. */
  const [pop, setPop] = useState<{ kind: Popup; x: number; y: number } | null>(null)
  const pointer = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  const [palNote, setPalNote] = useState<PaletteNote>({ kind: 'none' })
  /** The stroke being drawn, shown before it is saved. */
  const [live, setLive] = useState<{ layerId: string; cells: CellEdit[] } | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  /**
   * The drag in progress. A pencil or eraser stroke keeps the layer and cells it started on: its `before`
   * values come from what the person saw, so a cell the AI changes mid-stroke is refused, not overwritten.
   */
  const stroke = useRef<{ samples: Point[]; start: Point; layer?: EditorLayer; paint?: PaintColor; colors?: Map<string, string | null | undefined>; draw?: 'pencil' | 'eraser'; frameId?: string } | null>(null)
  const editorQueue = useRef<Promise<void>>(Promise.resolve())
  const queue = character?.planOrder?.queue ?? editorQueue
  // M19: bumped after a check is turned off or back on, so the check list is read again.
  const [checksRevision, setChecksRevision] = useState(0)
  const [checkBusy, setCheckBusy] = useState(false)
  const layerOpacity = useLayerOpacity(target.root, target.assetId)
  const touch = useTouchStage(target, view?.docHash ?? null, checksRevision)
  const runs = useAssetRuns(target.root, target.assetId)
  const others = useOtherCharacters(target)
  const [checkId, setCheckId] = useState<string | null>(null)
  // 정리 제안: the one being walked through, cells skipped, and cells taken whose save has not come back in 04 yet.
  const [proposalId, setProposalId] = useState<string | null>(null)
  const [skipped, setSkipped] = useState<Set<string>>(new Set())
  const [taken, setTaken] = useState<Set<string>>(new Set())
  const touchHash = touch?.draft?.documentHash ?? null
  useEffect(() => setTaken(new Set()), [touchHash])

  const closeEffects = useCallback(() => {
    setDither(null)
    setFinishOpen(false)
    setFxPreview(null)
  }, [])

  const guidesChangedRef = useRef(false)
  /** W81 F2 리뷰 2: the cut a click asked for, until the answer shows it; drawing waits so a stroke lands on the cut shown. */
  const switchingCut = useRef<{ frameId: string } | null>(null)
  /** W81 F2 리뷰 3: an answer that comes after this editor closed (the character screen moved on) is told to that screen. */
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const characterRef = useRef(character)
  characterRef.current = character
  const onLostRef = useRef(onLost ?? character?.onLost)
  onLostRef.current = onLost ?? character?.onLost
  const accept = useCallback((result: EditorResult) => {
    if (!mounted.current) {
      if (!result.ok) onLostRef.current?.(result.error)
      return
    }
    if (result.view) {
      if (currentFrameId.current !== result.view.frameId) {
        closeEffects()
        setFrameMove(null)
      }
      currentFrameId.current = result.view.frameId
      answered.current.docHash = result.view.docHash
      guidesChangedRef.current = result.view.rig?.guidesChanged === true
      setView(result.view)
      if (result.ok && result.addedLayerId && result.view.layers.some((layer) => layer.id === result.addedLayerId)) {
        setActiveId(result.addedLayerId)
      }
    }
    if (!result.ok) {
      answered.current.refused++
      setNote({ text: result.error, refused: true, detail: errorDetailOf(result) })
    } else if (result.message) setNote({ text: result.message, refused: false })
  }, [closeEffects])

  const scratchOpen = layerPaint !== null
  const pendingPaint = useRef<PendingPaint[]>([])
  const [paintHold, setPaintHold] = useState<{ reason: string; count: number; retryHash?: string | null } | null>(null)

  const keepPaint = useCallback(async (reason: string) => {
    const waiting = pendingPaint.current
    try {
      await window.aixelEditor.keepLayerPaint(target, waiting)
      heldDrawing = waiting.length ? { name: '레이어 그림', stored: true } : null
      setPaintHold(waiting.length ? { reason, count: waiting.length } : null)
    } catch {
      heldDrawing = { name: '레이어 그림', stored: false }
      setPaintHold({ reason: '보관 실패 · ' + reason, count: waiting.length })
    }
  }, [target])

  // Once a stroke fails, later edits depend on it. Keep the actual actions, including edits already queued.
  const savePaint = useCallback(async (call: () => Promise<EditorResult>, action?: PendingPaint) => {
    const pending = pendingPaint.current
    if (pending.length) {
      if (!action) return
      pending.push(action)
      return keepPaint('앞선 획을 저장하지 못했습니다.')
    }
    try {
      const result = await call()
      if (result.ok || typeof action !== 'object' || action.type !== 'cells') return accept(result)
      throw new Error(result.error)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      if (typeof action !== 'object' || action.type !== 'cells') return setNote({ text: reason, refused: true })
      pending.push(action)
      await keepPaint(reason)
      if (!mounted.current) onLostRef.current?.(reason)
    }
  }, [accept, keepPaint])

  /** Sends one action. Calls run one after another; the draft answer replaces the optimistic picture. */
  const send = useCallback(
    (call: () => Promise<EditorResult>, settled?: () => void, step?: 'history' | 'commit', action?: PendingPaint) => {
      if (scratchOpen) {
        queue.current = untilSaved(queue.current.then(() => savePaint(call, action)).finally(settled))
        return
      }
      const order = characterRef.current?.planOrder
      const result = order && step ? order.run(call, step === 'history') : queue.current.then(call)
      queue.current = result.then(accept).catch((error) => {
        const text = error instanceof Error ? error.message : String(error)
        answered.current.refused++
        if (mounted.current) setNote({ text, refused: true })
        else onLostRef.current?.(text)
      }).finally(settled)
    },
    [accept, queue, scratchOpen, savePaint]
  )
  /** W144: a stroke shows before it is saved. An AI request waits for it, so it goes with the draft the person sees. */
  const savedHash = async (): Promise<string> => {
    const { refused } = answered.current
    await queue.current
    if (answered.current.refused !== refused) throw new Error('방금 고친 것을 저장하지 못했습니다. 그림을 확인하고 다시 보내 주세요.')
    return answered.current.docHash
  }
  // M51: 「판 확정」 on a motion whose review said 「아니요」 asks for the reason here; a new draft asks again.
  const [reasonFor, setReasonFor] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const confirming = useRef(false)
  const [confirmingDraft, setConfirmingDraft] = useState(false)
  const commit = (why?: string): void => {
    if (!view || confirming.current) return
    confirming.current = true
    setConfirmingDraft(true)
    send(async () => {
      const hash = character?.planOrder ? await character.planOrder.hash() : view.docHash
      if (!hash) throw new Error('확정할 작업본이 없습니다.')
      const result = await window.aixelEditor.editorCommit(target, hash, why)
      if (result.ok) setReasonFor(result.reasonFor ?? null)
      if (result.ok && !result.reasonFor) setReason('')
      return result
    }, () => {
      confirming.current = false
      if (mounted.current) setConfirmingDraft(false)
    }, 'commit')
  }
  const editingLocked = useRef(false)
  const act = useCallback((action: EditorAction, settled?: () => void) => {
    if (editingLocked.current && action.type !== 'selectFrame') return
    if (((action.type === 'selectFrame' || action.type === 'moveFrame') && action.frameId !== currentFrameId.current) ||
        action.type === 'addFrame' || action.type === 'duplicateFrame' || action.type === 'appendReturnCuts' || action.type === 'deleteFrame') {
      closeEffects()
      setFrameMove(null)
    }
    const call = async (): Promise<EditorResult> => {
      const result = await window.aixelEditor.editorAct(target, action)
      if (result.ok && result.addedLayerId && NAMED_LAYER_ACTIONS.has(action.type)) setNamingLayer(result.addedLayerId)
      return result
    }
    if (NEW_LAYER_ACTIONS.has(action.type)) {
      closeEffects()
      setPendingLayerAdds((count) => count + 1)
      return send(call, () => setPendingLayerAdds((count) => count - 1), undefined, action)
    }
    send(call, settled, undefined, action)
  }, [send, target, closeEffects])

  useImperativeHandle(motionCutEditor, () => ({
    rebuildRequestedCuts(frameIds, draftHash) {
      const prepare = queue.current.then(async () => {
        if (!mounted.current) throw new Error('동작 편집 화면을 다시 열어 주세요.')
        const { openEditor, editorAct } = window.aixelEditor
        const opened = await openEditor(target)
        if (!mounted.current) throw new Error('동작 편집 화면을 다시 열어 주세요.')
        if (!opened.ok) throw new Error(opened.error)
        if (opened.view.docHash !== draftHash) {
          accept(opened)
          throw new Error('보고 있던 작업본이 바뀌었습니다. 다시 보고 실행해 주세요.')
        }
        const rig = opened.view.rig
        if (!rig) return draftHash
        const dirty = rig.rebuildCuts.filter((id) => frameIds.includes(id))
        if (!dirty.length) return draftHash
        if (rig.rebuildWhy) throw new Error(rig.rebuildWhy)
        const result = await editorAct(target, { type: 'rigRebuildAll', frameIds: dirty, expectedHash: draftHash })
        accept(result)
        if (!result.ok) throw new Error(result.error)
        if (!mounted.current) throw new Error('동작 편집 화면을 다시 열어 주세요.')
        return result.view.docHash
      })
      queue.current = prepare.then(() => undefined, () => undefined)
      return prepare
    }
  }), [accept, target])

  useEffect(() => {
    let closed = false
    let highlightTimer: number | undefined
    void window.aixelEditor.openEditor(target).then((result) => {
      if (closed) return
      if (!result.ok && !result.view) setOpenError({ text: result.error, detail: errorDetailOf(result) })
      accept(result)
      const opened = result.view
      if (!opened) return
      if (result.ok && result.pendingPaint?.length) {
        pendingPaint.current = result.pendingPaint
        heldDrawing = { name: '레이어 그림', stored: true }
        setPaintHold({ reason: '지난번에 저장하지 못한 편집입니다.', count: result.pendingPaint.length })
      }
      const stage = opened.rig?.stage
      const requested = initialTool === 'pencil' || (stage && RIG_TOOLS.some(({ id, stages }) => id === initialTool && stages.includes(stage)))
      const nextTool = requested && initialTool ? initialTool : stage === 'joints' ? 'joint' : stage === 'parts' ? 'part' : target.stageId === LAYERS_STAGE ? 'layer' : 'pencil'
      setTool(nextTool === 'guide' && !opened.rig?.guidesEditable ? 'part'
        : opened.rig?.guidesChanged && GUIDE_LOCKED_TOOLS.has(nextTool) ? 'guide' : nextTool)
      const underlay = opened.layers.findLast((layer) =>
        layer.kind === 'reference' && layer.visible && (layer.referenceFrameId === undefined || layer.referenceFrameId === opened.frameId)
        && (layer.name === 'AI 결과' || layer.name.startsWith('AI 결과 · 실행 ')
          || (layer.name.startsWith('밑바탕 · ') && layer.name.includes(' · 실행 '))))
      if (!underlay || seenUnderlays.has(underlay.id)) return
      seenUnderlays.add(underlay.id)
      setHighlightedUnderlay({ layerId: underlay.id, frameId: opened.frameId })
      highlightTimer = window.setTimeout(() => setHighlightedUnderlay(null), 5000)
    })
    const off = window.aixelEditor.onEditorChanged(({ target: changed, result }) => {
      if (closed || changed.root !== target.root || changed.assetId !== target.assetId ||
        changed.stageId !== (target.stageId ?? '04-touch')) return
      accept(result)
    })
    return () => {
      closed = true
      window.clearTimeout(highlightTimer)
      off()
      void window.aixelEditor.editorClose()
    }
  }, [target, accept, initialTool])

  const width = view?.width
  const height = view?.height
  const ready = !!view
  const requestLayerExit: LayerExitGuard = useCallback((leave) => {
    if (puttingLayer.current || pendingPaint.current.length) return false
    setLayerExit(() => leave)
    return true
  }, [])
  useLayoutEffect(() => {
    if (!scratchOpen || !layerExitGuard) return
    layerExitGuard.current = requestLayerExit
    return () => { layerExitGuard.current = null }
  }, [layerExitGuard, requestLayerExit, scratchOpen])
  const baseTargets = [...(sources?.baseVersions ?? [])].reverse().flatMap(({ version, preview }) => preview ? [{
    id: version === base?.version ? 'base' : `base:${version}`, name: canvasWords.base(version), src: preview
  }] : [])
  const pictureTargets: { id: string; name: string; src: string; size?: { width: number; height: number } }[] = [
    ...baseTargets,
    ...(reference.picture?.src && mapped ? [{ id: 'design', name: canvasWords.design, src: reference.picture.src }] : []),
    ...others.flatMap(({ assetId, name, preview, previewSize }) => preview && previewSize
      ? [{ id: assetId, name, src: preview, size: previewSize }] : [])
  ]
  const currentCutIndex = view?.frames.findIndex(({ id }) => id === view.frameId) ?? -1
  const frameTargets = view && mapped && currentCutIndex >= 0 ? [-1, 1].flatMap((offset) => {
    const frame = view.frames[currentCutIndex + offset]
    return frame ? [{
      id: `neighbor:${offset}`, name: `${offset < 0 ? '이전' : '다음'} 컷 ${currentCutIndex + offset + 1}`,
      width: view.width, height: view.height, cells: frame.cells
    }] : []
  }) : []
  const lostComparison = wsCompareTarget?.startsWith('neighbor:') && !frameTargets.some(({ id }) => id === wsCompareTarget)
  const lostCanvasTarget = canvasTarget?.startsWith('neighbor:') && !frameTargets.some(({ id }) => id === canvasTarget)
  useLayoutEffect(() => {
    if (lostComparison) setWsCompareTarget(null)
    if (lostCanvasTarget) setCanvasTarget(null)
  }, [lostComparison, lostCanvasTarget])
  const pictureTarget = pictureTargets.find(({ id }) => id === wsCompareTarget)
  const pictureSize = usePictureSize(pictureTarget?.src)
  const targetSize = pictureTarget?.size ?? pictureSize
  const otherCompare = pictureTarget && targetSize
    ? { name: pictureTarget.name, src: pictureTarget.src, ...targetSize }
    : frameTargets.find(({ id }) => id === wsCompareTarget) ?? null
  const comparing = !!oldPicture || compare || !!otherCompare || !!pictureTarget || (wsPoseReadOnly && poseCompare !== null)
  const stride = layerPaint ? null : character?.stride ?? null
  const strideOn = !!stride?.on && !comparing
  editingLocked.current = putting || !!paintHold || comparing || restoringVersion
  const draftHash = view?.docHash
  const onDraft = character?.onDraft
  useEffect(() => {
    if (draftHash) onDraft?.(draftHash)
  }, [draftHash, onDraft])
  // With 다시 하기 too: a step undone the moment after it came from outside is still seen.
  const historyTop = view ? `${view.history.length}:${view.history[0]?.id ?? ''}:${view.canRedo}` : null
  const onHistory = character?.onHistory
  useEffect(() => {
    if (historyTop) onHistory?.(historyTop)
  }, [historyTop, onHistory])
  useLayoutEffect(() => {
    const area = stageRef.current
    if (!area || !width || !height || !autoFit) return
    const update = (): void => setFittedZoom(fitZoom(width, height, area, strideOn ? STRIDE_ROOM : 0))
    update()
    const watch = new ResizeObserver(update)
    watch.observe(area)
    return () => watch.disconnect()
  }, [width, height, autoFit, strideOn])
  // Pick the front-most layer that can be drawn and the first palette colour.
  useEffect(() => {
    if (!view) return
    // On the rig screen the rig layer comes first; plain and fx layers of the same picture may be chosen after.
    // W71: a drawn motion opens on its 「그린 컷」; the rig layer there is the hidden 자세 그림.
    if (!activeId || !view.layers.some((l) => l.id === activeId)) setActiveId(view.drawn ? view.drawn.drawLayerId : view.rig ? view.rig.layerId : firstEditable(view))
    if (color === null) setColor(view.palette[0] ?? null)
  }, [view, activeId, color])
  const rig = view?.rig ?? null
  const shownRig = useMemo(() => rig && wsHiddenParts.size ? withoutParts(rig, wsHiddenParts) : rig, [rig, wsHiddenParts])
  // Keep every part selectable, but take pixels only from the front-most visible part.
  const rigView = tool === 'move' && view && rig && shownRig && rig !== shownRig
    ? { ...view, rig: { ...rig, owners: shownRig.owners } } : view
  const { part, setPartId, boneId, setBoneId, joined, splitPivot, joinPivot, rangeMode, setRange, rangeStrength, setRangeStrength, pointView, setPointView,
    orderScope, setOrderScope, jointDrag, focusedJointId, setFocusedJointId, pickedJoint, setPickedJoint, moveJoint, onRigCell } = useRigTools({ view: rigView, zoom, flip, act, setNote, initialPartId, initialJointId: initialTool === 'joint' ? initialPartId : undefined, hiddenParts: wsHiddenParts, symmetric: mapped && jointSymmetry })
  const poseView = character?.poseView ?? (rig?.stage === 'joints' ? 'joints' : undefined)
  const bodyWork = character?.bodyWork
  const guideWork = poseView === 'pose' ? bodyWork?.pose : null
  /** 부위: parts are picked on the picture, and what is known of one shows beside it. */
  const onPicture = !!bodyWork && poseView === 'pose' && mapped
  /** 레이어: layers are picked on the picture, and what can be done with one shows beside it. */
  const layerWork = mapped ? character?.layerWork : undefined
  /** The problem opened from 「막힘·알림」 and the part it is on (null: the whole picture). */
  const [issue, setIssue] = useState<{ id: string; part: string | null } | null>(null)
  const strays = useMemo(() => onPicture && issue?.id.split(':')[0] === 'misassigned' && rig && view ? strayCells(rig, view.width, view.palette) : [], [onPicture, issue, rig, view])
  const rememberPart = useRef(bodyWork?.onPart)
  rememberPart.current = onPicture ? bodyWork.onPart : undefined
  const partNow = part?.id
  useEffect(() => {
    if (!partNow) return
    rememberPart.current?.(partNow)
    setIssue((now) => now?.part === partNow ? now : null)
  }, [partNow])
  const stoppedGuide = guideWork?.guideStatus === '멈춤'
  const guideProblemCells = stoppedGuide
    ? guideWork.guideProblems?.filter(problem => problem.kind === 'no-owner').flatMap(problem => problem.cells)
    : initialProblemCells
  const bodyStage = sources?.stages.find(({ def }) => def.id === target.stageId)
  const bodyChecks = bodyStage?.checks?.checks ?? []
  const flaggedJoints = new Set(bodyChecks.find(({ id }) => id === 'modelJoints')?.joints ?? [])
  const attention = rig?.joints.filter(({ kind, name }) => kind === 'pivot' && flaggedJoints.has(name)) ?? []
  const picked = jointDrag ?? rig?.joints.find((j) => j.name === pickedJoint?.name && j.kind === pickedJoint.kind) ?? null
  const pickJoint = (joint: EditorRigJoint): void => {
    setPickedJoint({ kind: joint.kind, name: joint.name })
    setFocusedJointId(joint.kind === 'pivot' ? joint.name : undefined)
    setPointView(true)
  }
  const fittedModel = useJointModel(target, poseView === 'joints', width, height)
  useEffect(() => {
    if (poseView !== 'parts' && poseView !== 'pose') return
    setWsBody(poseView === 'pose' && !onPicture)
    setWsPoints(!onPicture)
    if (onPicture) setRangeStrength(100)
    setTool('part')
  }, [poseView])
  const fence = usePartFence(poseView === 'parts' ? part?.id : undefined, zoom, width ?? 0, flip)
  const [cutting, setCutting] = useState(false)
  useEffect(() => {
    if (poseView === 'joints' && jointDrag) setPickedJoint({ kind: jointDrag.kind, name: jointDrag.name })
  }, [poseView, jointDrag, setPickedJoint])
  const guidesChanged = rig?.guidesChanged === true
  const guideTool = tool === 'guide' && rig?.guidesEditable === true
  const guideEnabled = guideTool && !comparing && !playing
  const guides = useGuideTools({ view, zoom, flip, enabled: guideEnabled, act, partId: initialPartId, groupId: guideGroupId ?? guideWork?.guideProblems?.find(problem => problem.group)?.group })
  useEffect(() => {
    if (guidesChanged && GUIDE_LOCKED_TOOLS.has(tool)) setTool('guide')
    if (guidesChanged) closeEffects()
  }, [guidesChanged, tool, closeEffects])
  const returnFromGuides = (recut = false): void => {
    guides.cancel()
    void queue.current.then(() => {
      if (!onStage) return
      if (!recut) onStage()
      else if (guidesChangedRef.current || retryGuideCut) onStage({ recutGuides: true })
    })
  }
  const rigLayers = rig?.stage === 'parts' || rig?.stage === 'motion'
  const multipleCuts = (saved?.columns.length ?? view?.frames.length ?? 0) > 1
  const partToolWhy = rig?.parts.length === 0 ? '부위 단계 먼저' : null
  // A ticked cut that was deleted (or undone away) is no longer ticked.
  useEffect(() => {
    if (!view) return
    setChecked((ids) => (ids.every((id) => view.frames.some((f) => f.id === id)) ? ids : ids.filter((id) => view.frames.some((f) => f.id === id))))
  }, [view])

  const layers = useMemo(() => new Map((view?.layers ?? []).map((l) => [l.id, l])), [view])
  const composite = useMemo(() => (view ? compositeCells(view, layers) : []), [view, layers])
  const confirmedCompare = compare && view?.compare
    ? { name: view.compare.label, width: view.width, height: view.height, cells: view.compare.cells }
    : null
  const previewComparison = otherCompare ?? confirmedCompare
  const comparison = useEditorComparison(view, composite, previewComparison, !!character?.map && wsCompareTarget !== 'design')
  const shownFrameId = view?.frameId
  const underlayDiff = useMemo(() => {
    const underlay = highlightedUnderlay && highlightedUnderlay.frameId === shownFrameId ? layers.get(highlightedUnderlay.layerId) : null
    if (!underlay?.visible) return []
    const changed: number[] = []
    underlay.cells.forEach((cell, i) => {
      if (cell !== composite[i]) changed.push(i)
    })
    return changed
  }, [highlightedUnderlay, shownFrameId, layers, composite])
  const ground = useMemo(() => {
    if (!view) return null
    if (view.footRow !== undefined) return view.footRow + 1
    for (let y = view.height - 1; y >= 0; y--) {
      for (let x = 0; x < view.width; x++) if (composite[y * view.width + x]) return y + 1
    }
    return null
  }, [view, composite])
  const checks = numbered(touch)
  const chosen = checks.find((c) => c.check.id === checkId || checkKey(c.check) === checkId) ?? null
  const played = wsPlaying ? view?.frames.find((frame) => frame.id === (wsPlayFrame ?? view.frameId)) ?? null : null
  // Moving to another cut (‹ ›, the timeline) stops the play.
  const editingCut = view?.frameId
  useEffect(stopPlayback, [editingCut, stopPlayback])
  const report = touch?.checks
  const staleProposal = !!report && (report.documentHash !== view?.docHash || report.checks.some((c) => c.amount === '다시 검사 필요'))
  const proposal = touch?.proposals.find((p) => p.id === proposalId) ?? null
  const proposalGrid = view && proposal && !proposal.shapeId && proposal.frameId === view.frameId
    ? layers.get(proposal.layerId) : null
  const available = proposal?.cells.filter((c) => !taken.has(cellKey(c))) ?? []
  const matching = proposalGrid && view
    ? available.filter((c) => c.x >= 0 && c.x < view.width && c.y >= 0 && c.y < view.height &&
      proposalGrid.cells[c.y * view.width + c.x] === c.before)
    : available
  const changedProposalCells = proposal
    ? (proposal.changedCellCount ?? 0) + available.length - matching.length
    : touch?.proposals.reduce((count, p) => count + (p.changedCellCount ?? 0), 0) ?? 0
  const proposalLeft = matching.filter((c) => !skipped.has(cellKey(c)))
  const proposalCell = proposalLeft[0] ?? null
  const marks = (() => {
    // A picked check or proposal marks its cells only while the checks drawer is open (U4-1).
    if (proposal && wsChecksOpen) {
      return proposalLeft.map((c, i) => ({ cell: { x: c.x, y: c.y }, label: i === 0 ? `제안 · 남은 ${proposalLeft.length}픽셀` : null }))
    }
    if (issueCell && issueCell.frameId === view?.frameId) {
      return [{ cell: issueCell, label: `검사 픽셀 (${issueCell.x}, ${issueCell.y})` }]
    }
    if (wsSpotMark && wsChecksOpen) return wsSpotMark.frameId === view?.frameId
      ? wsSpotMark.cells.map((cell, i) => ({ cell, label: i === 0 ? wsSpotMark.label : null })) : []
    if (strays.length) return strays.flatMap(({ cells }) => cells.map((cell) => ({ cell, label: null })))
    if (!chosen || !wsChecksOpen && !(onPicture && issue)) return []
    return chosen.check.cells.map((cell, i) => ({ cell, label: i === 0 ? `${chosen.n} ${chosen.check.label}` : null }))
  })()
  const touchRun = touch ? stageRun(touch, runs) : null
  const recheck = useEditorRecheck(touch, runs, target, draftHash)
  /** Cuts the stage's AI run may change (정한 컷만 다시) while it is not ended. */
  const aiCuts = touchRun && !isEnded(touchRun) && touchRun.task.kind === 'redo' && touchRun.task.redo.kind === 'cuts' ? touchRun.task.redo.frameIds : null
  const aiCutText = aiCuts && view ? ` · 컷 ${aiCuts.map((id) => view.frames.findIndex((f) => f.id === id) + 1).join(', ')}` : ''
  const runText = (() => {
    if (!touchRun) return null
    if (touchRun.state === 'queued') return `실행 ${touchRun.number} · ${workerLabel(touchRun.worker)} 기다림`
    if (!isEnded(touchRun)) return `실행 ${touchRun.number} · ${workerLabel(touchRun.worker)} 도는 중${aiCutText}`
    return `실행 ${touchRun.number} · ${workerLabel(touchRun.worker)} 끝남 · 단계 화면에서 확인`
  })()
  const active = activeId ? (layers.get(activeId) ?? null) : null
  /** The group whose row is chosen: it ends when another layer is chosen or the group is gone. */
  const [groupPick, setGroupPick] = useState<string | null>(null)
  const [shutGroups, setShutGroups] = useState<ReadonlySet<string>>(() => new Set())
  const group = active?.groupId !== undefined && active.groupId === groupPick ? view?.groups.find(({ id }) => id === groupPick) ?? null : null
  const pickGroup = (id: string): void => {
    const front = view?.layers.filter(({ groupId }) => groupId === id).at(-1)
    if (!front) return
    setActiveId(front.id)
    setGroupPick(id)
  }
  /** The rig layer is the one being edited (not a plain or fx layer of the same picture). */
  const rigActive = rig !== null && activeId === rig.layerId
  // W71 리뷰 2: a drawing tool paints the 「그린 컷」, or the drawn layer chosen beside it, never the 자세 그림. Choosing a part from the list keeps the tool, so the chosen
  // layer goes back to the 그린 컷 at once instead of painting the part shape every cut shares.
  const drawLayerId = view?.drawn?.drawLayerId ?? null
  const ownLayer = active?.kind === 'pixel' || active?.kind === 'fx'
  // A group takes the edits that go to all its layers (`across`); a stroke needs one layer of it.
  const paintLayer = useMemo(() => {
    const layer = drawLayerId && !ownLayer ? layers.get(drawLayerId) ?? null : active
    return layer && group ? { ...layer, lockedWhy: '묶음 안 레이어 고르기 먼저' } : layer
  }, [drawLayerId, ownLayer, layers, active, group?.id])
  const paintRig = !drawLayerId && rigActive
  const poseTool = RIG_TOOLS.some((t) => t.id === tool)
  useEffect(() => {
    if (drawLayerId && rigActive && !poseTool) setActiveId(drawLayerId)
  }, [drawLayerId, rigActive, poseTool])
  const finishInput = useMemo(() => {
    if (!finishOpen || !view || !paintLayer) return null
    const grid = paintRig && part ? { width: view.width, height: view.height, cells: part.cells } : gridOf(view, paintLayer)
    const otherParts = paintRig && rig && part ? rig.owners.map((id) => id !== null && id !== part.id) : undefined
    return { grid, otherParts }
  }, [view, paintLayer, part, rig, paintRig, finishOpen])
  const fxLayer = dither ? layers.get(dither.layerId) ?? null : paintLayer
  const fxPart = dither ? rig?.parts.find((p) => p.id === dither.partId) ?? null : paintRig ? part : null
  const preview = dither || finishOpen ? fxPreview : null
  const showEffectResult = preview?.mode === 'result'
  const resultEdits = showEffectResult && preview.edits.length ? preview.edits : null
  const shownEdits = useMemo(() => {
    if (!view) return layers
    if (resultEdits && fxLayer) {
      const cells = effectLayerCells(view, fxLayer, fxPart, resultEdits)
      return new Map(layers).set(fxLayer.id, { ...fxLayer, cells })
    }
    const layer = live ? layers.get(live.layerId) : undefined
    if (!live || !layer) return layers
    return new Map(layers).set(layer.id, { ...layer, cells: withEdits(gridOf(view, layer), live.cells).cells })
  }, [view, layers, live, fxLayer, fxPart, resultEdits])
  // W81 F2b: hidden parts leave the rig picture (the parts behind them show through).
  const shown = useMemo(() => {
    const layer = rig && wsHiddenParts.size ? shownEdits.get(rig.layerId) : undefined
    if (!rig || !layer) return shownEdits
    return new Map(shownEdits).set(layer.id, { ...layer, cells: partsPicture(rig, wsHiddenParts) })
  }, [shownEdits, rig, wsHiddenParts])
  /** 「이 레이어만 보기」: the canvas alone leaves the others out; the document, its small previews and what is sent do not change. */
  const soloed = useMemo(() => solo && active && !compare
    ? new Map([...shown].map(([id, layer]) => [id, { ...layer, visible: group ? layer.groupId === group.id : id === active.id }])) : shown, [solo, active?.id, group?.id, compare, shown])
  // The version comparison uses the work itself, so it leaves out both display-only layers.
  const activePoseCompare = compare ? null : poseCompare
  const poseShown = activePoseCompare === 'overlay'
  const poseLayer = view?.drawn ? layers.get(view.drawn.poseLayerId) : null
  const drawnCut = view?.drawn?.cuts[view.frameId]
  const drawnPosePreview = rig?.stage === 'motion' && drawnCut !== undefined && drawnCut.state !== 'missing'
  const poseChanged = rig?.stage === 'motion' && hasChangedDrawnPose(drawnCut)
  const poseChangeCells = poseChanged && !compare && !showEffectResult && !played && activePoseCompare !== 'wipe' ? poseLayer?.cells : undefined
  const poseChangeOpacity = poseOpacity / 100
  const poseBehind = poseShown && !poseChangeCells && !showEffectResult
  const canvasShown = useMemo(() => view ? drawnCanvas(view, soloed, { pose: poseBehind, model: modelShown && !compare }) : null, [view, soloed, poseBehind, modelShown, compare])
  const poseWipeCells = activePoseCompare === 'wipe' && !played && !showEffectResult ? poseLayer?.cells : undefined
  const canvasOpacity = useCallback((layer: Pick<EditorLayer, 'id' | 'kind'>): number => layer.id === MODEL_LAYER_ID ? modelOpacity
    : view?.drawn?.poseLayerId === layer.id ? poseOpacity : layerOpacity.of(layer), [view?.drawn?.poseLayerId, modelOpacity, poseOpacity, layerOpacity.of])
  /** A hidden rig layer hides its marks too: points and the part focus are drawn over the canvas, not in the layer. */
  const rigHiddenWhy = rig && !(poseShown && poseChangeCells) && (canvasShown?.layers ?? layers).get(rig.layerId)?.visible === false
    ? view?.drawn ? '겹쳐 보기 켜기 먼저' : '부위 레이어 숨김' : null
  const hiddenWhy = rigActive ? rigHiddenWhy ?? (!rig?.parts.length ? '부위 단계용' : null) : null
  const hiddenView = showHidden && !hiddenWhy
  // W81 F2b 리뷰 5: with parts hidden from view, the range, outlines and picking see the rig as it is shown.
  const shownPart = part && shownRig?.parts.includes(part) ? part : null
  const pictureItems = useMemo((): PictureItem[] => rig?.parts.map(({ id, name, cells }) => ({
    id, name, cells, unseen: cells.every((cell) => cell === null) ? '비어 있음' : rig.owners.includes(id) ? null : '가려짐'
  })) ?? [], [rig])
  // W70b 부위 범위 보기: the parts on the cell under the pointer, front first.
  const pointedParts = useMemo(() => {
    if (!view || !shownRig || rigHiddenWhy || (shownRig.stage !== 'parts' && shownRig.stage !== 'motion') || !pointerCell) return null
    if (pointerCell.x < 0 || pointerCell.y < 0 || pointerCell.x >= view.width || pointerCell.y >= view.height) return null
    return partsAt(shownRig, pointerCell.y * view.width + pointerCell.x)
  }, [view, shownRig, rigHiddenWhy, pointerCell])
  // W70b 부위 범위 보기: the 지금 부위 line, the chosen part brought forward with its rims, or every part in its colour.
  const partRange = useMemo(() => {
    if (!view || !shownRig || rigHiddenWhy || guideTool) return null
    return partRangeView({
      rig: shownRig, chosen: rigActive ? shownPart : null, rigActive, inspected: shownRig.parts.find((p) => p.id === (hoverPart ?? focusPart)) ?? null,
      cellsOf: (p) => (resultEdits && fxPart === p ? withEdits({ width: view.width, height: view.height, cells: p.cells }, resultEdits).cells : p.cells),
      picture: resultEdits || shownRig !== rig ? compositeCells(view, shown) : composite,
      mode: rangeMode, strength: rangeStrength, hiddenView, paintTool: !RIG_TOOLS.some((t) => t.id === tool)
    })
  }, [view, rig, hoverPart, focusPart, shownRig, shownPart, rigActive, rigHiddenWhy, guideTool, hiddenView, rangeMode, rangeStrength, tool, resultEdits, fxPart, shown, composite])
  // W70b 리뷰2 5: the pointer moves only the white rim, and only when the part under it changes; the range above is
  // made again when the parts, the picture or the settings change.
  const pointedId = pointedParts?.[0]?.id ?? null
  const rangeOutlines = useMemo(() => {
    if (!shownRig || !partRange) return null
    const rim = pointedOutline(shownRig, pointedId, partRange.targetId)
    return rim.length ? [...partRange.outlines, ...rim] : partRange.outlines
  }, [shownRig, partRange, pointedId])
  const layerPicks = useMemo(() => {
    if (!layerWork || !view) return null
    const owners: (string | null)[] = view.layers[0] ? Array<string | null>(view.width * view.height).fill(null) : []
    for (const id of view.drawOrder) {
      const layer = layers.get(id)
      if (layer?.visible && layer.kind !== 'reference') layer.cells.forEach((cell, i) => { if (cell !== null) owners[i] = id })
    }
    const items: PictureItem[] = view.layers.filter(({ kind }) => kind !== 'reference').map(({ id, name, cells, visible }) => ({
      id, name, cells, unseen: cells.every((cell) => cell === null) ? '비어 있음' : !visible ? '숨김' : owners.includes(id) ? null : '가려짐' }))
    return { items, owners }
  }, [!!layerWork, view, layers])
  const [listedLayer, setListedLayer] = useState<string | null>(null)
  const pointedLayer = listedLayer ?? (layerPicks && view && pointerCell && pointerCell.x >= 0 && pointerCell.y >= 0 && pointerCell.x < view.width && pointerCell.y < view.height
    ? layerAtCell(view, soloed, pointerCell.y * view.width + pointerCell.x) : null)
  const layerOutlines = useMemo(() => layerPicks && [pointedLayer !== activeId && { id: pointedLayer, color: '#ffffff' }, { id: activeId, color: '#fb794d' }]
    .flatMap((rim) => rim && rim.id ? [{ cells: layerPicks.owners.flatMap((owner, i) => owner === rim.id ? [i] : []), color: rim.color, dashed: false }] : []), [layerPicks, pointedLayer, activeId])
  /** Cells of the picked layer another one covers: the AI guessed them. */
  const guessed = layerPicks && active ? active.cells.flatMap((cell, i) => cell !== null && layerPicks.owners[i] !== null && layerPicks.owners[i] !== active.id ? [i] : []) : []
  const focus = partRange?.focus ?? null
  const turn = useTurnPreview(target, partPopup === 'turn' ? part?.id ?? null : null,
    part?.name ?? null, `${view?.docHash}:${view?.frameId}`, rig?.turnWhy ?? null)
  /** The chosen colour counts only while it is in the palette (an undo can take a colour away). */
  const paintColor = view && color && view.palette.includes(color) ? color : null
  const references = view ? view.drawOrder.flatMap((id) => {
    const layer = layers.get(id)
    return layer?.kind === 'reference' && layer.visible && (layer.referenceFrameId === undefined || layer.referenceFrameId === view.frameId)
      ? [gridOf(view, layer)] : []
  }) : []
  const underlaySource = view && references.length ? underlayColors(references, view.palette) : null
  const otherUnderlay = underlaySource ? undefined : view?.layers.findLast((layer) =>
    layer.kind === 'reference' && layer.visible && layer.referenceFrameId !== undefined && layer.referenceFrameId !== view.frameId)
  const otherCut = view?.frames.findIndex(({ id }) => id === otherUnderlay?.referenceFrameId) ?? -1
  const scopeNote = !otherUnderlay ? null : otherCut === -1 ? '밑바탕 컷 지워짐' : `컷 ${otherCut + 1} 밑바탕`
  const missingUnderlay = scopeNote ?? '밑바탕 없음'
  const underlayHelp = underlaySource ? '켜고 따라 칠하기' : scopeNote
  const underlayViewWhy = !underlaySource ? scopeNote ?? '보이는 밑바탕 없음'
    : comparing ? '비교 끄기 먼저'
      : look !== 'plain' ? '그대로 보기에서만' : undefined
  const showUnderlay = underlayView && !underlayViewWhy
  const wsPlayedId = wsPlaying ? played?.id : undefined
  const canvasUnderlay = wsPlayedId ? underlayView && !compare && look === 'plain' && !!view?.layers.some((layer) =>
    layer.kind === 'reference' && layer.visible && (layer.referenceFrameId === undefined || layer.referenceFrameId === wsPlayedId)) : showUnderlay
  const toggleUnderlay = (): void => {
    if (!useUnderlay && !underlaySource) setNote({ text: missingUnderlay, refused: true, scope: 'underlay' })
    setUseUnderlay(!useUnderlay)
  }
  const hasUnderlay = !!underlaySource
  useEffect(() => {
    setNote((current) => {
      switch (current?.scope) {
        case 'swap': return tool === 'swap' ? current : null
        case 'finish': return finishOpen ? current : null
        case 'dither': return dither ? current : null
        case 'underlay': return useUnderlay && !hasUnderlay ? current : null
        default: return current
      }
    })
  }, [tool, finishOpen, dither, useUnderlay, hasUnderlay])
  // W70b 리뷰2 3·6·7: what of the part range is drawn now. The stroke, the eyedropper and the canvas go by the same.
  const focusShown = showUnderlay || played ? null : focus
  const pulledShown = showUnderlay || played || compare ? null : partRange?.pulled ?? null
  const rigOpacity = rig ? canvasOpacity(layers.get(rig.layerId) ?? { id: rig.layerId, kind: 'rig-part' }) / 100 : 1
  const colorSource: ColorSource = useUnderlay ? underlaySource ?? (() => undefined) : () => paintColor ?? undefined
  const requirePaint = (): boolean => {
    if (useUnderlay && !underlaySource) {
      setNote({ text: missingUnderlay, refused: true, scope: 'underlay' })
      return false
    }
    if (!useUnderlay && !paintColor) {
      setNote({ text: '색 고르기 먼저', refused: true })
      return false
    }
    return true
  }

  const openedIssue = useRef(false)
  const selectingIssueFrame = useRef(false)
  useEffect(() => {
    const focusFrame = issueCell?.frameId ?? frameId
    if (openedIssue.current || !focusFrame || !view?.frames.some(({ id }) => id === focusFrame)) return
    if (view.frameId !== focusFrame) {
      if (!selectingIssueFrame.current) {
        selectingIssueFrame.current = true
        act({ type: 'selectFrame', frameId: focusFrame })
      }
      return
    }
    openedIssue.current = true
    if (!issueCell || !view.rig) return
    const owner = issueCell.partId ?? view.rig.owners[issueCell.y * view.width + issueCell.x]
    if (owner && view.rig.parts.some(({ id }) => id === owner)) {
      setActiveId(view.rig.layerId)
      setPartId(owner)
    }
  }, [act, frameId, issueCell, view, setPartId])

  const rigPaintPending = useRef(0)
  const [savingRigPaint, setSavingRigPaint] = useState(false)
  /**
   * Saves the cells as one edit bundle where they go. A layer's cells go on the given cut and change on screen at once
   * when that cut is shown; a part's shape (in this cut) changes when the save comes back.
   */
  const paintCells = (to: PaintTarget, cells: CellEdit[], how: { frameId?: string; reason?: string; dither?: true; finish?: true } = {}): void => {
    if (!view || paintHold || addingLayer || guidesChanged || cells.length === 0) return
    if (switchingCut.current) return setNote({ text: '컷 바꾸는 중 · 다시 칠하기', refused: true })
    if (to.kind === 'part') {
      if (editingLocked.current) return
      rigPaintPending.current++
      setSavingRigPaint(true)
      return act({ type: 'rigPaint', shapeId: to.placed.shapeId, finish: how.finish, dither: how.dither, cells: toShape(to.placed, cells) }, () => {
        if (--rigPaintPending.current === 0 && mounted.current) setSavingRigPaint(false)
      })
    }
    const { layer } = to
    const cut = how.frameId ?? view.frameId
    if (cut === view.frameId) {
      const next = withEdits(gridOf(view, layers.get(layer.id) ?? layer), cells)
      setView({ ...view, layers: view.layers.map((l) => (l.id === layer.id ? { ...l, cells: next.cells } : l)) })
    }
    act({ type: 'cells', layerId: layer.id, cells, frameId: cut, reason: how.reason, dither: how.dither })
  }

  /** The chosen layer for a layer-wide edit, or null with the reason shown. */
  const drawable = (): LayerTarget | null => {
    const to = layerTarget(paintLayer)
    if (to.kind === 'layer') return to
    setNote({ text: to.why, refused: true })
    return null
  }

  const savingLayer = '새 레이어 저장 중'
  const finishBlockerOf = (layer: EditorLayer | null, onRig: boolean): string | null => comparing ? '비교 끄기 먼저'
    : !layer ? '레이어 고르기 먼저'
    : layer.lockedWhy ?? (!layer.visible ? '숨긴 레이어'
      : onRig && rig?.stage !== 'motion' ? '기준 그림 외곽선은 손질 단계에서'
      : onRig && !part?.placed ? '부위 고르기 먼저' : null)
  const finishBlocker = finishBlockerOf(paintLayer, paintRig)

  const selectTool = (id: Tool | 'finish'): void => {
    if (comparing || (poseView && character?.tools && !character.tools.includes(id))) return
    if (fence.kind) fence.clear()
    if (guidesChanged && GUIDE_LOCKED_TOOLS.has(id)) return setNote({ text: GUIDE_LOCK, refused: true })
    if (id === 'guide' && !rig?.guidesEditable) return
    if (id !== 'guide') guides.cancel()
    if (id === 'part' && partToolWhy) return setNote({ text: partToolWhy, refused: true })
    // W71: a pose tool works on the hidden 자세 그림 (and shows it); every other tool on the 「그린 컷」.
    const onPose = RIG_TOOLS.some((t) => t.id === id)
    const to = view?.drawn && rig ? (onPose ? rig.layerId : ownLayer ? null : view.drawn.drawLayerId) : null
    if (to && to !== activeId) setActiveId(to)
    if (to && onPose) setPoseCompare('overlay')
    startFilter(null)
    if (id !== 'finish') return setTool(id)
    if (addingLayer) return
    // 리뷰 6: checked on the layer the outline goes on, which may be the one just chosen above.
    const blocker = to ? finishBlockerOf(layers.get(to) ?? null, to === rig?.layerId) : finishBlocker
    if (blocker) return setNote({ text: blocker, refused: true })
    setFinishOpen(true)
  }

  const applyFinish = (edits: CellEdit[]): void => {
    setFinishOpen(false)
    if (!view || !paintLayer || finishBlocker) return
    // finishBlocker has already refused a rig layer with no part placed in this cut.
    const to = paintRig ? partTarget(part) : { kind: 'layer' as const, layer: paintLayer }
    if (to.kind === 'refused') return
    paintCells(to, edits, { frameId: view.frameId, reason: `외곽선 그리기 · ${edits.length}칸`, finish: true })
  }

  const wideTool = tool === 'swap' || isAreaTool(tool)
  const canGoWide = !!view?.timeline && view.frames.length > 1 && !layerPaint && rig?.stage !== 'parts' && (paintLayer?.kind === 'pixel' || paintLayer?.kind === 'fx')
  const wideCuts = acrossCuts && canGoWide && wideTool && redoFrames.length > 0 ? redoFrames : null
  const [split, setSplit] = useState<Split | null>(null)
  /** One edit on the chosen layer or the whole group, in this cut or the ticked ones. */
  const editAcross = (edit: CutEdit, area: Area | null, refused?: () => void): void => {
    if (!view || !paintLayer || paintHold || addingLayer || guidesChanged || editingLocked.current || switchingCut.current) return refused?.()
    if (split) {
      setNote({ text: '여러 컷에서 떼기를 마친 뒤 옮기거나 지우기', refused: true })
      return refused?.()
    }
    const layerIds = group ? view.layers.filter(({ groupId }) => groupId === group.id).map(({ id }) => id) : [paintLayer.id]
    const hidden = layerIds.map((id) => layers.get(id)).find((layer) => layer && !layer.visible)
    if (hidden) {
      setNote({ text: `「${hidden.name}」 숨긴 레이어`, refused: true })
      return refused?.()
    }
    send(async () => {
      const result = await window.aixelEditor.editorAct(target, { type: 'editCuts', layerIds, frameIds: wideCuts ?? [view.frameId], edit, ...(area && { area }) })
      if (!result.ok) refused?.()
      return result.ok ? { ...result, message: result.view.history[0]?.reason } : result
    })
  }
  const across = group || wideCuts || split ? editAcross : null

  const {
    joined: joinedOnly, setJoined: setJoinedOnly, filter, startFilter, selection, deselect, select, shownSel, selecting, draggingArea, hasClip, setPasteAt, cancelAreaDrag,
    region, onSelectCell, moveBy, copy, cut, paste, clearArea, clearOutsideArea, flipArea, fillArea
  } = useAreaSelection({ view, active: paintLayer, part, stroke, setNote, setLive, setTool, paintCells, requirePaint, colorSource, rigPaintPending, across })
  const drawer = usePartDrawer({ target, view, ground, checked: redoFrames, act, setNote, replaces: layerWork && active ? active : null })
  const openDrawer = (): void => {
    setSplit(null)
    closeEffects()
    void drawer.load()
  }
  const cutSplit = useCutSplit({ split, setSplit, target, view, layerId: paintLayer?.id ?? null, selection, select, selectCut: (id) => selectCut(id), act, setNote })

  // W81 진입과 복귀: the work screen opens on the cut, layer, zoom, scroll and selection it was left at (workspace/place.ts).
  // A start from a to-do or check (its own cut and cell) comes first.
  const restored = useRef(false)
  /** The cut being put back: the place is not written until the editor has moved there (a write before would keep cut 1). */
  const restoringCut = useRef<string | null>(null)
  const placeScroll = useRef<{ left: number; top: number } | null>(null)
  const scrolled = useRef({ left: 0, top: 0 })
  const placeNow = useRef<() => void>(() => undefined)
  useEffect(() => {
    if (!view || restored.current) return
    restored.current = true
    const found = placeOf(target.root, target.assetId, target.stageId ?? null)
    // W82: the zoom and scroll last used on this asset (a picture of the same size, any 단계) come first; the 단계's own
    // saved view keeps its selection and is used when nothing was carried.
    const carried = assetViewOf(target.root, target.assetId, view.width, view.height)
    const shownView = carried ? { ...carried, selection: found?.view?.selection } : found?.view
    const place = found ? { ...found, view: shownView } : carried ? { assetId: target.assetId, stageId: target.stageId ?? null, view: carried } : null
    if (!place) return
    if (place.layerId && view.layers.some((l) => l.id === place.layerId)) setActiveId(place.layerId)
    if (!frameId && !issueCell && place.frameId && place.frameId !== view.frameId && view.frames.some((f) => f.id === place.frameId)) {
      restoringCut.current = place.frameId
      act({ type: 'selectFrame', frameId: place.frameId }, () => { restoringCut.current = null })
    }
    if (!place.view || issueCell) return
    setManualZoom(place.view.zoomed ? place.view.zoom : null)
    placeScroll.current = { left: place.view.scrollLeft, top: place.view.scrollTop }
    const sel = place.view.selection
    if (sel && sel.x + sel.w <= view.width && sel.y + sel.h <= view.height) select({ x: sel.x, y: sel.y, width: sel.w, height: sel.h, ...(sel.mask && { mask: sel.mask }) })
  }, [view, target, frameId, issueCell, act, select])
  useLayoutEffect(() => {
    const box = stageRef.current?.querySelector<HTMLElement>('.ed-scroll')
    const want = placeScroll.current
    if (!box || !want || zoom <= 0) return
    placeScroll.current = null
    box.scrollLeft = want.left
    box.scrollTop = want.top
  })
  useEffect(() => {
    const area = stageRef.current
    if (!area) return
    let timer = 0
    const keep = (e: Event): void => {
      const box = e.target as HTMLElement
      if (!box.classList?.contains('ed-scroll')) return
      scrolled.current = { left: box.scrollLeft, top: box.scrollTop }
      window.clearTimeout(timer)
      timer = window.setTimeout(() => placeNow.current(), 300)
    }
    area.addEventListener('scroll', keep, true)
    return () => {
      window.clearTimeout(timer)
      area.removeEventListener('scroll', keep, true)
    }
  }, [ready, zoom])
  placeNow.current = () => {
    if (!view || !restored.current || restoringCut.current || zoom <= 0) return
    const shown: WorkspaceView = { zoom, ...(manualZoom !== null && { zoomed: true }), scrollLeft: scrolled.current.left, scrollTop: scrolled.current.top,
      selection: selection ? { x: selection.x, y: selection.y, w: selection.width, h: selection.height, ...(selection.mask && { mask: selection.mask }) } : null }
    rememberPlace(target.root, {
      assetId: target.assetId, stageId: target.stageId ?? null, frameId: view.frameId, layerId: activeId ?? undefined, view: shown
    })
    rememberAssetView(target.root, target.assetId, view.width, view.height, shown)
  }
  useEffect(() => { placeNow.current() }, [view?.frameId, activeId, zoom, autoFit, selection])
  useEffect(() => () => placeNow.current(), [])
  /** 「하는 일 ▾」: this asset's stages. */
  const [stageList, setStageList] = useState<StageView[]>([])
  useEffect(() => {
    if (!ready) return
    let live = true
    void window.aixelStages.listStages({ root: target.root, assetId: target.assetId }).then((r) => { if (live && r.ok) setStageList(r.stages) }, () => undefined)
    return () => { live = false }
  }, [ready, target.root, target.assetId, view?.docHash])
  const [wsCell, setWsCell] = useState<Point | null>(null)

  /** U4-4: with 색 바꾸기 chosen, the cells a click under the mouse would change, shown before the click. */
  const swapView = (() => {
    if (tool !== 'swap' || !swapAt || !view || comparing || finishOpen || dither) return null
    if (!paintLayer || paintLayer.kind === 'rig-part' || paintLayer.lockedWhy || !paintLayer.visible) return null
    const g = gridOf(view, paintLayer)
    const from = cellAt(g, swapAt.x, swapAt.y)
    if (from === null) return null
    return { from, edits: replaceColor(g, from, colorSource, selection ?? undefined) }
  })()
  const openDither = (): void => {
    if (addingLayer || guidesChanged || comparing || !selection) return
    if (paintLayer && !paintLayer.visible) return setNote({ text: '숨긴 레이어', refused: true })
    const r = region()
    if (!r || !paintLayer) return
    const editable = paintRig && rig?.stage === 'parts'
      ? (x: number, y: number) => rig.owners[y * r.grid.width + x] !== part?.id
      : undefined
    setDither({ layerId: paintLayer.id, partId: paintRig ? part?.id ?? null : null, grid: r.grid, rect: selection, editable, apply: (edits) => r.apply(edits, true) })
  }

  const undo = (): void => { if (!editingLocked.current) send(() => window.aixelEditor.editorUndo(target), undefined, 'history', 'undo') }
  /**
   * M18b 「그 칸 보기」: picks the check, moves to its cut, and zooms so its cells and what is around them fill the
   * space above the open drawer; the canvas then scrolls them to the middle of that space.
   */
  const turnCheckRow = async (key: string, on: boolean): Promise<void> => {
    setCheckBusy(true)
    const r = await turnCheck({ root: target.root, assetId: target.assetId }, key, on).catch((e: unknown) => ({ ok: false as const, error: String(e) }))
    setCheckBusy(false)
    if (!r.ok) return setNote({ text: `검사 설정 저장 실패 · ${r.error}`, refused: true })
    const label = settingByKey(key)?.label ?? key
    setChecksRevision((n) => n + 1)
    if (on) return setNote({ text: `${label} 다시 켬`, refused: false })
    if (checkId && touch && rowOffKey(touch.def.id, { id: checkId, level: 'notice' }) === key) {
      setCheckId(null)
      setProposalId(null)
    }
    setNote({ text: `${label} 끔`, refused: false })
  }
  const checkSpot = (check: StageCheck): WorkspaceCheck['spot'] => {
    if (check.cells.length) return { frameId: check.frameId ?? undefined, cells: check.cells }
    const suggested = touch?.proposals.find((p) => p.id === check.proposalId)
    if (suggested?.cells.length) return { frameId: suggested.frameId, cells: suggested.cells }
  }
  const checkFocus = character?.asset?.checkFocus
  const appliedFocus = useRef<typeof checkFocus>(undefined)
  useEffect(() => {
    if (!view || !touch || !checkFocus || appliedFocus.current === checkFocus) return
    appliedFocus.current = checkFocus
    if (checkFocus.recheck) {
      if (recheck && !recheck.why) recheck.onRun()
      return
    }
    if (checkFocus.checkKey) showCell(checkFocus.checkKey)
  }, [checkFocus, touch, view, recheck])
  const showCell = (id: string): void => {
    const found = checks.find((c) => c.check.id === id || checkKey(c.check) === id)?.check
    if (!view || !found) return
    const location = checkSpot(found)
    setCheckId(id)
    setProposalId(found.proposalId ?? null)
    setSkipped(new Set())
    if (location?.cells?.length) showArea(id, location.frameId, location.cells)
  }
  const selectCut = (frameId: string): void => {
    stopPlayback()
    if (frameId === (switchingCut.current?.frameId ?? currentFrameId.current)) return
    setLive(null)
    // Even for 1 → 2 → 1, only the last request may unlock drawing.
    const request = { type: 'selectFrame', frameId } as const
    switchingCut.current = request
    act(request, () => { if (switchingCut.current === request) switchingCut.current = null })
  }

  /** The cut of `cells` shown, zoomed so they and what is near them are in view. */
  const showArea = (id: string, frameId: string | undefined, cells: { x: number; y: number }[]): void => {
    if (!view || cells.length === 0) return
    if (frameId && view.frames.some((f) => f.id === frameId)) selectCut(frameId)
    // The cells with at least 24 cells around them across, so what is near them still shows.
    const side = (lo: number, hi: number, size: number): [number, number] => {
      const span = Math.min(size, Math.max(24, hi - lo + 9))
      const from = Math.max(0, Math.min(size - span, Math.round((lo + hi + 1) / 2 - span / 2)))
      return [from, span]
    }
    const xs = cells.map((c) => c.x)
    const ys = cells.map((c) => c.y)
    const [x, width] = side(Math.min(...xs), Math.max(...xs), view.width)
    const [y, height] = side(Math.min(...ys), Math.max(...ys), view.height)
    const area = { x, y, width, height }
    const box = stageRef.current
    const room = box ? { w: box.clientWidth - 48, h: box.clientHeight - 48 } : { w: 600, h: 300 }
    const close = Math.max(1, Math.floor(Math.min(room.w / width, room.h / height)))
    // Larger up to 24 times, but never so large that the area no longer fits: a cell at the picture's edge would stay
    // off screen.
    setManualZoom(Math.min(close, Math.max(zoom, Math.min(24, close))))
    setSpot({ checkId: id, area, key: Date.now() })
  }
  const redo = (): void => { if (!editingLocked.current) send(() => window.aixelEditor.editorRedo(target), undefined, 'history', 'redo') }
  const openShortcuts = (): void => {
    setPop(null)
    setShortcutsOpen(true)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Typing boxes, lists (the motion range), radios and the motion dialog keep their own keys; arrows there never
      // move cells. A ticked cut box does not, so tool keys still work right after ticking a cut.
      if (layerExit && e.key === 'Escape' && !puttingLayer.current) {
        setLayerExit(null)
        return
      }
      if (frameMove) {
        if (e.defaultPrevented) return
        const by = typesText(e.target) || e.metaKey || e.ctrlKey ? undefined : JOINT_ARROWS[e.key]
        if (by) setFrameMove({ ...frameMove, x: frameMove.x + (flip ? -by.x : by.x), y: frameMove.y + by.y })
        else if (e.key === 'Escape') setFrameMove(null)
        else return
        e.preventDefault()
        return
      }
      if (e.defaultPrevented || e.altKey || layerExit || paintHold || putting || shortcutsOpen || finishOpen || dither || typesText(e.target) || (e.target instanceof HTMLInputElement && e.target.type === 'radio')) return
      if (drawer.isOpen && e.key === 'Escape') {
        drawer.back()
        e.preventDefault()
        return
      }
      const step = drawer.placing && !e.metaKey && !e.ctrlKey ? JOINT_ARROWS[e.key] : undefined
      if (step) {
        drawer.nudge(flip ? -step.x : step.x, step.y)
        e.preventDefault()
        return
      }
      if (e.key === 'Escape' && filter) {
        startFilter(null)
        setNote({ text: '색 고르기 끝', refused: false })
        e.preventDefault()
        return
      }
      if (e.key === 'Escape' && partPopup) {
        setPartPopup(null)
        setHoverPart(null)
        setFocusPart(null)
        e.preventDefault()
        return
      }
      if (ownsEditingKeys(e.target)) return
      if (bodyWork && poseView === 'joints' && !comparing && !playing && !e.shiftKey && !e.metaKey && !e.ctrlKey && !pictureShortcutBlocked(e)) {
        if (e.key.toLowerCase() === 'n' && attention.length) {
          const index = attention.findIndex(({ kind, name }) => kind === picked?.kind && name === picked.name)
          pickJoint(attention[(index + 1) % attention.length])
          e.preventDefault()
          return
        }
        const arrow = JOINT_ARROWS[e.key]
        if (picked && arrow) {
          moveJoint(picked, { x: picked.x + (flip ? -arrow.x : arrow.x), y: picked.y + arrow.y })
          e.preventDefault()
          return
        }
      }
      // The held-down key that stopped the play repeats into nothing; a fresh press acts as usual.
      if (e.repeat && stopKey.current === shortcutKey(e)) {
        e.preventDefault()
        return
      }
      if (!e.repeat) stopKey.current = null
      if (e.key === 'Escape' && guides.cancel()) {
        e.preventDefault()
        return
      }
      const decision = resolveEditorKey({ key: e.key, code: e.code, mod: e.metaKey || e.ctrlKey, shift: e.shiftKey, altKey: e.altKey }, {
        popup: pop?.kind ?? null,
        playing,
        comparing,
        hasSelection: !!selection && !!view,
        draggingArea,
        multipleCuts
      })
      if (!decision) return
      if (decision.preventDefault) e.preventDefault()
      const { action } = decision
      switch (action.type) {
        case 'underlay':
          if (!e.repeat) toggleUnderlay()
          return
        case 'togglePopup':
                if (e.repeat) return
          return setPop(pop?.kind === action.popup ? null : { kind: action.popup, x: pointer.current.x, y: pointer.current.y })
        case 'showShortcuts':
          if (view && !e.repeat) openShortcuts()
          return
        case 'closePopup': return setPop(null)
        case 'tool':
          selectTool(action.tool)
          if (pop) setPop(null)
          return
        case 'stopPlayback':
          stopKey.current = shortcutKey(e)
          stopPlayback()
          return setNote({ text: '재생 멈춤 · 다시 눌러 고치기', refused: false })
        case 'compareWarning':
          return setNote({ text: '비교 중 · 고치기 잠김', refused: true })
        case 'undo': return undo()
        case 'redo': return redo()
        case 'copy': return void copy()
        case 'paste': return guidesChanged ? undefined : paste(action.inPlace)
        case 'cut': return guidesChanged ? undefined : cut()
        case 'flipArea': return guidesChanged ? undefined : flipArea(action.axis)
        case 'fillArea': return guidesChanged ? undefined : fillArea()
        case 'dither': return openDither()
        case 'moveArea': return guidesChanged ? undefined : moveBy(flip ? -action.dx : action.dx, action.dy)
        case 'cancelDrag':
          cancelAreaDrag()
          setLive(null)
          return setNote({ text: '영역 끌기 취소함', refused: false })
        case 'deselect': return deselect()
        case 'stepCut': {
          if (saved) return selectSavedCut((saved.selected + action.step + saved.columns.length) % saved.columns.length)
          if (!view) return
          const at = cutIndexOf(view)
          const next = view.frames[(at + action.step + view.frames.length) % view.frames.length]
          setLive(null)
          if (draggingArea) {
            cancelAreaDrag()
            setNote({ text: '컷 바꿈 · 영역 끌기 취소함', refused: false })
          }
          return act({ type: 'selectFrame', frameId: next.id })
        }
        case 'clearArea': return guidesChanged ? undefined : clearArea()
        case 'clearOutsideArea': return guidesChanged ? undefined : clearOutsideArea()
      }
    }
    window.addEventListener('keydown', onKey)
    const onKeyUp = (e: KeyboardEvent): void => {
      if (shortcutKey({ key: e.key, code: e.code }) === stopKey.current) stopKey.current = null
    }
    const onBlur = (): void => {
      stopKey.current = null
    }
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  })
  useEffect(() => {
    const move = (e: PointerEvent): void => {
      pointer.current = { x: e.clientX, y: e.clientY }
    }
    window.addEventListener('pointermove', move)
    return () => window.removeEventListener('pointermove', move)
  }, [])

  const tilePaint = layerPaint?.layerId === TILE_MOTION_PAINT
  const putLabel = tilePaint ? '움직임에 넣기' : '레이어에 넣기'
  const leaveForParent = (message?: string): void => {
    heldDrawing = null
    if (message && onLayerPainted) onLayerPainted(message)
    else onStage?.()
  }
  const finishLayer = (put: boolean, leave = leaveForParent, retryHash?: string) => untilSaved(finishDrawing(put, leave, retryHash))
  async function finishDrawing(put: boolean, leave: (message?: string) => void, retryHash?: string): Promise<void> {
    if (puttingLayer.current) return
    puttingLayer.current = true
    setPutting(true)
    try {
      await queue.current
      if (pendingPaint.current.length && (put || !paintHold)) return
      if (!put) {
        const discarded = await window.aixelEditor.discardLayerPaint(target)
        if (!discarded.ok) {
          if (paintHold) setPaintHold({ ...paintHold, reason: discarded.error })
          else setNote({ text: discarded.error, refused: true })
          return
        }
        heldDrawing = null
        leave()
        return
      }
      const result = await window.aixelEditor.applyLayerPaint(target, retryHash)
      if (result.ok) leave(result.message)
      else if (result.retryHash !== undefined) {
        heldDrawing = { name: '레이어 그림', stored: true }
        setPaintHold({ reason: result.error, count: 0, retryHash: result.retryHash })
      } else if (paintHold) setPaintHold({ ...paintHold, reason: result.error })
      else setNote({ text: result.error, refused: true })
    } catch (error) {
      setNote({ text: error instanceof Error ? error.message : String(error), refused: true })
    } finally {
      puttingLayer.current = false
      setPutting(false)
      setLayerExit(null)
    }
  }
  const retryPaint = async (): Promise<void> => {
    if (!paintHold || puttingLayer.current) return
    if (paintHold.retryHash) return finishLayer(true, leaveForParent, paintHold.retryHash)
    puttingLayer.current = true
    setPutting(true)
    try {
      await queue.current
      const waiting = pendingPaint.current
      while (waiting.length) {
        const action = waiting[0]
        const result = await (action === 'undo' ? window.aixelEditor.editorUndo(target)
          : action === 'redo' ? window.aixelEditor.editorRedo(target) : window.aixelEditor.editorAct(target, action))
        if (!result.ok) throw new Error(result.error)
        accept(result)
        waiting.shift()
        await keepPaint('남은 편집 보관을 다시 시도해 주세요.')
      }
      if (heldDrawing) await keepPaint('보관 기록을 정리할 수 없습니다.')
    } catch (error) {
      await keepPaint(error instanceof Error ? error.message : String(error))
    } finally {
      puttingLayer.current = false
      setPutting(false)
    }
  }
  const libraryCrumb: Crumb = {
    label: '라이브러리', onClick: scratchOpen ? () => requestLayerExit(onBack) : onBack,
    disabledWhy: putting ? '처리하는 중' : null
  }
  const layerExitDialog = paintHold ? <div className="ws-dialog" role="dialog" aria-modal="true" aria-label="레이어 그림 저장 보류">
    <p>{paintHold.count ? `저장하지 못한 획과 뒤 편집 ${paintHold.count}개` : '넣지 못한 레이어 그림'} · {paintHold.reason}</p>
    <p>최신으로 다시 열면 이 화면에서 그린 내용을 버립니다.</p>
    <div className="ws-dialog-row">
      <button type="button" className="ws-btn" disabled={putting || paintHold.retryHash === null} onClick={() => void untilSaved(retryPaint())}>다시 적용</button>
      <button type="button" className="ws-btn ws-btn-quiet" disabled={putting} onClick={() => void finishLayer(false)}>최신으로 다시 열기</button>
    </div>
  </div> : layerExit ? <div className="ws-dialog" role="dialog" aria-modal="true" aria-label="레이어 그림 편집을 끝낼까요?">
    <div className="ws-dialog-row">
      <button type="button" className="ws-btn" disabled={putting || !view} onClick={() => void finishLayer(true, layerExit)}>넣기</button>
      <button type="button" className="ws-btn" disabled={putting} onClick={() => void finishLayer(false, layerExit)}>버리기</button>
      <button type="button" className="ws-btn ws-btn-quiet" autoFocus disabled={putting} onClick={() => setLayerExit(null)}>계속 그리기</button>
    </div>
  </div> : null

  if (!view) {
    const loading = <>
      {layerExitDialog}
      <p className="note ed-open-note">{openError ? `편집기 열기 실패 · ${openError.text}` : '작업본 읽는 중…'}</p>
      <ErrorDetail detail={openError?.detail} className="ed-open-detail" />
    </>
    // Keep navigation mounted through restore and show stage controls with the restored view.
    const navigation = character ?? inherited
    if (navigation?.map) return (
      <WorkspaceFrame {...navigation} root={target.root} crumbs={[libraryCrumb]} state={openError?.text ?? mapWords.loading}
        bar={undefined} next={null} tools={null} palette={null} info="" showCanvasBackground
        canvas={<div className="ws-stage-content">{loading}</div>} checks={[]} checked={false} onChecksOpen={setChecksOpen}
        undo={{ id: 'undo', label: mapWords.undo, disabledWhy: mapWords.beforeEdit, run: () => undefined }}
        redo={{ id: 'redo', label: mapWords.redo, disabledWhy: mapWords.beforeEdit, run: () => undefined }} />
    )
    return <div className="app"><EditorHeader name="" stage="" onBack={onBack} crumbs={[libraryCrumb]} />{loading}</div>
  }

  const pickCell: CellHandler = (kind, cell) => {
    if (kind === 'move') return
    const seen = drawLayerId
      ? (paintLayer ? cellAt(gridOf(view, paintLayer), cell.x, cell.y) : null)
      : colorShownAt(view, layers, cell.x, cell.y, {
          focus: compare ? null : focusShown, pulled: pulledShown, focusOpacity: rigOpacity, opacity: showUnderlay ? undefined : layerOpacity.of
        })
    if (seen === null) {
      setNote({ text: '투명 픽셀 · 집을 색 없음', refused: false })
      return
    }
    if (view.palette.includes(seen)) {
      setColor(seen)
      setPalNote({ kind: 'none' })
      return
    }
    const from = drawLayerId ? paintLayer
      : [...view.drawOrder].reverse().map((id) => layers.get(id)).find((l) => l?.visible && l.cells[cell.y * view.width + cell.x] === seen)
    setPalNote({ kind: 'refused', picked: seen, nearest: nearestColor(seen, view.palette), from: from ? `「${from.name}」` : '그림' })
    if (rig?.stage === 'parts') setPartPopup('palette')
  }

  const brushCell = (brush: 'pencil' | 'eraser'): CellHandler => (kind, cell) => {
    if (kind === 'down') {
      if (switchingCut.current) return setNote({ text: '컷 바꾸는 중 · 다시 칠하기', refused: true })
      if (brush === 'pencil' && !requirePaint()) return
      const colors = new Map<string, string | null | undefined>()
      if (brush === 'pencil') colors.set(cellKey(cell), colorSource(cell.x, cell.y))
      stroke.current = { samples: [cell], start: cell, layer: paintLayer ?? undefined, colors, paint: brush === 'pencil' ? (x, y) => colors.get(cellKey({ x, y })) : null, draw: brush, frameId: view.frameId }
    } else if (stroke.current && stroke.current.frameId === view.frameId) {
      const previous = stroke.current.samples.at(-1)
      if (previous && (previous.x !== cell.x || previous.y !== cell.y)) {
        for (const point of linePoints(previous, cell).slice(1)) {
          stroke.current.colors?.set(cellKey(point), colorSource(point.x, point.y))
        }
        stroke.current.samples.push(cell)
      }
    }
    const current = stroke.current
    if (!current) return
    // The stroke stays on the cut it started on, even if , or . shows another cut before the pointer lifts.
    const { samples, layer: from, paint = null, draw, frameId } = current
    const usable = from && !from.lockedWhy && (paint || draw === 'eraser') && frameId === view.frameId
    if (kind !== 'up') {
      setLive(usable ? { layerId: from.id, cells: strokeEdits(gridOf(view, from), samples, paint) } : null)
      return
    }
    stroke.current = null
    setLive(null)
    if (!from) return void drawable()
    if (from.lockedWhy) return setNote({ text: from.lockedWhy, refused: true })
    if (draw === 'pencil' && !paint) return setNote({ text: '색 고르기 먼저', refused: true })
    if (from.kind !== 'rig-part') return paintCells({ kind: 'layer', layer: from }, strokeEdits(gridOf(view, from), samples, paint, { dither: from.dither }), { frameId })
    // On the rig layer the cells go to the chosen part's shape in this cut.
    if (frameId !== view.frameId) return
    // W60m (audit-w60k 중 4): in a motion a stroke that starts on a cell another part shows paints that part, picked
    // for the person, instead of refusing the cell as outside the chosen part's shape.
    const start = samples[0]
    // W70b 부위 범위 보기: a cell of the chosen part drawn out over the part in front paints the chosen part; only
    // where it is drawn out now (리뷰2 3: under 밑바탕 보기, or with the rig layer at 0 %, the part in front shows).
    const owner = rig?.stage === 'motion' && start ? strokeOwner({
      owners: rig.owners, index: start.y * view.width + start.x, chosenId: part?.id ?? null,
      pulled: rigOpacity > 0 ? pulledShown?.cells ?? null : null, hiddenShown: hiddenView && !!focusShown
    }) : null
    const shown = owner && owner !== part?.id ? rig?.parts.find(({ id }) => id === owner) ?? null : null
    if (shown) {
      setPartId(shown.id)
      setNote({ text: `${shown.name} 골라 칠함`, refused: false })
    }
    const to = partTarget(shown ?? part)
    if (to.kind === 'refused') return setNote({ text: to.why, refused: true })
    paintCells(to, strokeEdits({ width: view.width, height: view.height, cells: to.part.cells }, samples, paint, { dither: to.part.dither }))
  }

  const swapAcross = (cell: Point): void => {
    if (useUnderlay) return setNote({ text: '밑바탕 색은 이 컷의 레이어 하나에만', refused: true })
    if (!requirePaint() || !paintColor) return
    // The front layer of the group that has a colour here says which colour is changed.
    const from = view.layers.filter((layer) => group ? layer.groupId === group.id : layer.id === paintLayer?.id)
      .map((layer) => cellAt(gridOf(view, layer), cell.x, cell.y)).filter((color) => color !== null).at(-1)
    if (!from) return setNote({ text: '누른 곳에 바꿀 색 없음', refused: false, scope: 'swap' })
    editAcross({ kind: 'recolor', from, to: paintColor }, selection)
  }

  const recolorCell = (colorTool: 'fill' | 'swap'): CellHandler => (kind, cell) => {
    if (kind !== 'down') return
    if (colorTool === 'swap' && across) return swapAcross(cell)
    const to = drawable()
    if (!to) return
    if (!requirePaint()) return
    const g = gridOf(view, to.layer)
    if (colorTool === 'fill') return paintCells(to, floodFill(g, cell.x, cell.y, colorSource, selection ?? undefined))
    const from = cellAt(g, cell.x, cell.y)
    if (from === null) return setNote({ text: '투명 픽셀은 채우기로', refused: false, scope: 'swap' })
    const edits = replaceColor(g, from, colorSource, selection ?? undefined)
    if (edits.length > 0) setNote({ text: `${from} · ${edits.length}픽셀 ${selection ? '(선택 안)' : '(레이어 전체)'}`, refused: false, scope: 'swap' })
    paintCells(to, edits)
  }

  const pickLayer: CellHandler = (kind, cell) => {
    if (kind !== 'down' || cell.x < 0 || cell.y < 0 || cell.x >= view.width || cell.y >= view.height) return
    const id = layerAtCell(view, soloed, cell.y * view.width + cell.x)
    if (!id) return setNote({ text: '누른 곳에 그림 없음', refused: false })
    setGroupPick(null)
    setActiveId(id)
    setNote({ text: `「${layers.get(id)?.name}」 레이어 고름`, refused: false })
  }

  const swapCell = recolorCell('swap')
  const rigCell = (rigTool: Exclude<RigTool, 'guide'>): CellHandler => (kind, cell, pointer, pixels, keys) => {
    if (rigTool === 'part' && partToolWhy) return
    if (!rig) return swapCell(kind, cell, pointer, pixels, keys)
    setActiveId(rig.layerId)
    onRigCell(kind, cell, pointer, rigTool, pixels)
  }
  const pointerHandlers: Record<Tool, CellHandler> = {
    pencil: brushCell('pencil'),
    eraser: brushCell('eraser'),
    picker: pickCell,
    fill: recolorCell('fill'),
    swap: swapCell,
    select: onSelectCell('select'),
    wand: onSelectCell('wand'),
    lasso: onSelectCell('lasso'),
    layer: pickLayer,
    part: rigCell('part'),
    anchor: rigCell('anchor'),
    pivot: rigCell('pivot'),
    move: rigCell('move'),
    joint: rigCell('joint'),
    guide: guides.onCell
  }

  const onCell: CellHandler = (kind, cell, pointer, pixels, keys) => {
    if (putting || paintHold || layerExit || comparing) return
    if (kind === 'down') {
      ignorePress.current = playing || addingLayer
      if (playing) stopPlayback()
    }
    if (ignorePress.current) {
      if (kind === 'up') ignorePress.current = false
      return
    }
    if (frameMove) {
      if (kind === 'down') frameGrab.current = { x: cell.x - frameMove.x, y: cell.y - frameMove.y }
      const from = frameGrab.current
      if (from) setFrameMove({ ...frameMove, x: cell.x - from.x, y: cell.y - from.y })
      if (kind === 'up') frameGrab.current = null
      return
    }
    if (drawer.placing) return drawer.drag(kind, cell)
    if (finishOpen || dither) {
      if (kind === 'down') setNote({ text: `${finishOpen ? '외곽선 그리기' : '두 색 섞기'} 닫기 먼저`, refused: true, scope: finishOpen ? 'finish' : 'dither' })
      return
    }
    if (guidesChanged && GUIDE_LOCKED_TOOLS.has(tool)) return
    if (guidesChanged && isAreaTool(tool) && kind === 'down' && !keys.shift && selection && inRect(selection, cell.x, cell.y)) return
    if (fence.kind) {
      if (!cutting) fence.onCell(kind, pointer)
      return
    }
    pointerHandlers[tool](kind, cell, pointer, pixels, keys)
  }

  const at = cutIndexOf(view)
  const onionCells = at > 0 ? view.frames[at - 1].cells : null
  // M47: the cut after too (Aseprite's onion skin both ways), each with its own switch.
  const nextCells = at < view.frames.length - 1 ? view.frames[at + 1].cells : null
  // W70b 30번: the cut before is washed red and the cut after blue, so the two can be told apart.
  const onionShown = [onion && onionCells ? { cells: onionCells, tint: ONION_BEFORE } : null, onionNext && nextCells ? { cells: nextCells, tint: ONION_AFTER } : null]
    .filter((cut): cut is { cells: (string | null)[]; tint: string } => cut !== null)
  const rigTools = rig ? RIG_TOOLS.filter((t) => t.stages.includes(rig.stage) && (t.id !== 'guide' || rig.guidesEditable))
    .map((t) => t.id === 'move' && rig.guidesEditable ? { ...t, label: '픽셀 옮기기', hint: undefined } : t) : []
  const wash = showUnderlay || played || compare ? null : partRange?.wash ?? null
  const hint = addingLayer ? savingLayer : compare
    ? '비교 중 · 그리기 잠김 · 「전후 비교」 끄기'
    : comparing ? '비교 중 · 그리기 잠김'
    : finishOpen ? '외곽선 그리기 · 미리 보기 중'
    : dither ? '두 색 섞기 · 미리 보기 중'
    : tool === 'part' ? partToolWhy ?? ''
    : `${TOOLS.find((t) => t.id === tool)?.hint ?? rigTools.find((t) => t.id === tool)?.hint ?? ''} · ${partToolWhy ?? (rig?.stage === 'parts' && rigActive && (tool === 'pencil' || tool === 'eraser')
      // W70b 20번: said before the first refused stroke.
      ? '부위 단계 · 가려진 픽셀만 칠함' : POP_HINT)}`
  // 앵커와 관절은 기준 자세의 칸 자리라 05·06 기준 그림에서만 그림과 맞습니다.
  const points = (() => {
    if (!rig || compare || played || rigHiddenWhy) return []
    if (rig.stage === 'joints') {
      if (!pointView) return []
      return rig.joints.map((j) => {
        const drag = jointDrag && jointDrag.kind === j.kind && jointDrag.name === j.name ? jointDrag : null
        const at = drag ?? j
        const strong = jointDrag ? drag !== null : pickedJoint ? j.kind === pickedJoint.kind && j.name === pickedJoint.name
          : j.kind === 'pivot' && j.name === focusedJointId
        const problem = j.kind === 'pivot' && flaggedJoints.has(j.name)
        return { id: `${j.kind}:${j.name}`, x: at.x, y: at.y, strong, tone: bodyWork ? problem ? 'problem' as const : 'joint' as const : undefined,
          label: (bodyWork ? problem : strong) ? `${j.label} (${at.x}, ${at.y})` : null }
      })
    }
    if (rig.stage !== 'parts') return []
    if ((poseView === 'parts' || onPicture && tool !== 'anchor' && tool !== 'pivot') && !wsPoints) return []
    const others = pointView || poseView === 'parts'
      ? rig.parts.filter((p) => p.id !== part?.id).map((p) => ({ ...p.anchor, strong: false, label: null })) : []
    if (!part?.placed || !rigActive) return others
    // W70b 붙는 점 하나로: a joined point is one 붙는 점; a split one shows its 도는 점 too, even on the same cell.
    const own = [{ ...part.anchor, strong: true, label: '붙는 점' }]
    if (!joined(part)) own.push({ ...part.pivot, strong: true, label: '도는 점' })
    return [...others, ...own]
  })()
  // Splitting works on the person's own drawn layers, not on part shapes or a layer painted for a scene.
  const partStage = rig?.stage === 'parts'
  const ownLayers = !partStage && !layerPaint
  const toLayer = (keep: boolean): void => {
    if (!selection || !paintLayer) return
    act({ type: 'cellsToLayer', layerId: paintLayer.id, keep, cuts: [{ frameId: view.frameId,
      cells: areaCells(view, selection).map((i) => ({ x: i % view.width, y: Math.floor(i / view.width) })) }] })
  }
  const splitCuts = redoFrames.length ? [...new Set([view.frameId, ...redoFrames])] : view.frames.map(({ id }) => id)
  const toLayerWhy = addingLayer ? savingLayer : !paintLayer ? '레이어 고르기 먼저' : paintLayer.kind !== 'pixel' && paintLayer.kind !== 'fx' ? '그림이나 이펙트 레이어 고르기 먼저' : null
  const allRegionActions: RegionAction[] = [
    ...(ownLayers ? [
      { id: 'toLayer', label: '새 레이어로 떼기', keys: '', why: toLayerWhy ?? paintLayer?.lockedWhy ?? null, run: () => toLayer(false) },
      { id: 'copyToLayer', label: '새 레이어로 복사', keys: '', why: toLayerWhy, run: () => toLayer(true) }
    ] : []),
    { id: 'copy', label: '복사', keys: '⌘C', why: null, run: () => void copy() },
    { id: 'cut', label: '잘라내기', keys: '⌘X', why: null, run: cut },
    { id: 'paste', label: '제자리 붙이기', keys: '⌘⇧V', why: !hasClip ? '복사한 것 없음' : paintRig && savingRigPaint ? '모양 그림 저장 중' : null, run: () => paste(true) },
    { id: 'clear', label: '지우기', keys: 'Delete', why: null, run: clearArea },
    { id: 'clearOutside', label: '밖 지우기', keys: '⇧Delete', why: null, run: clearOutsideArea },
    { id: 'flipX', label: '좌우 뒤집기', keys: '⇧H', why: null, run: () => flipArea('x') },
    { id: 'flipY', label: '위아래 뒤집기', keys: '⇧V', why: null, run: () => flipArea('y') },
    { id: 'fill', label: '색 채우기', keys: '⇧F', why: useUnderlay ? (underlaySource ? null : missingUnderlay) : paintColor ? null : '색 고르기 먼저', run: fillArea },
    { id: 'dither', label: '섞기', keys: '⇧D', why: addingLayer ? savingLayer : comparing ? '비교 끄기 먼저' : paintLayer?.lockedWhy ?? null, run: openDither }
  ]
  const regionActions = allRegionActions.map((action) => guidesChanged && action.id !== 'copy' ? { ...action, why: GUIDE_LOCK }
    : paintLayer?.locked && action.id !== 'copy' && action.id !== 'copyToLayer' ? { ...action, why: paintLayer.lockedWhy } : action)
  const fxTarget = fxPart ? `${fxPart.name} 모양` : `${fxLayer?.name ?? ''} 레이어`
  const fxPanel = dither ? (
    <DitherPanel grid={dither.grid} rect={dither.rect} palette={view.palette} editable={dither.editable} target={fxTarget}
      onWhole={!dither.rect.mask && dither.rect.width === view.width && dither.rect.height === view.height ? null : () => {
        deselect()
        setDither({ ...dither, rect: { x: 0, y: 0, width: view.width, height: view.height } })
      }}
      onPreview={setFxPreview}
      onClose={() => setDither(null)}
      onApply={(edits) => {
        setDither(null)
        if (dither.apply(edits)) setNote({ text: `${edits.filter((c) => c.before !== c.after).length}픽셀 섞음`, refused: false })
      }} />
  ) : finishInput && !finishBlocker ? (
    <FinishPanel
      grid={finishInput.grid}
      options={{ palette: view.palette, rect: selection ?? undefined, otherParts: finishInput.otherParts }}
      paint={paintColor}
      onPaint={setColor}
      target={fxTarget}
      onWhole={deselect}
      onPreview={setFxPreview}
      onApply={applyFinish}
      onClose={() => setFinishOpen(false)}
    />
  ) : null
  // The split and the drawer lie where the small preview is, so it is put away while they are open.
  const coversPreview = !!frameMove || !fxPanel && (split !== null || drawer.isOpen)
  // 「컷 전체 옮기기」: the cut's painted box, and the whole picture drawn where it would land.
  const cutCells = !frameMove ? [] : composite.flatMap((color, i) => color ? [{ x: i % view.width, y: Math.floor(i / view.width), color }] : [])
  const cutBox = !frameMove || !cutCells.length ? null : ((left: number, top: number) => ({
    left, top, x: left + frameMove.x, y: top + frameMove.y,
    width: Math.max(...cutCells.map(({ x }) => x)) + 1 - left, height: Math.max(...cutCells.map(({ y }) => y)) + 1 - top
  }))(Math.min(...cutCells.map(({ x }) => x)), Math.min(...cutCells.map(({ y }) => y)))
  const cutPreview: CanvasPreview | null = !frameMove ? null : { bright: true, cells: [
    ...cutCells.map(({ x, y }) => ({ x, y, color: null })),
    ...cutCells.map(({ x, y, color }) => ({ x: x + frameMove.x, y: y + frameMove.y, color })).filter(({ x, y }) => x >= 0 && y >= 0 && x < view.width && y < view.height)
  ] }
  const facing = flip ? -1 : 1
  const moveTags: HandleTag[] = !frameMove ? drawer.tags : [{ key: 'cut', label: '컷 전체', numbers: [
    { name: '가로', unit: 'px', value: frameMove.x * facing || 0, min: -view.width, max: view.width, save: (x) => setFrameMove({ ...frameMove, x: Math.round(x) * facing }) },
    { name: '세로', unit: 'px', value: frameMove.y, min: -view.height, max: view.height, save: (y) => setFrameMove({ ...frameMove, y: Math.round(y) }) }
  ] }]
  const movePanel = !frameMove ? null : <section className="ed-parts" role="region" aria-label="컷 전체 옮기기">
    <header><strong>컷 전체 옮기기</strong></header>
    <p>그림에서 끌거나 화살표로 옮기기</p>
    <div className="ed-parts-row">
      <button type="button" className="ws-btn ws-btn-primary" disabled={!frameMove.x && !frameMove.y} onClick={() => {
        act({ type: 'translateFrame', frameId: frameMove.frameId, dx: frameMove.x, dy: frameMove.y, expectedHash: frameMove.hash })
        setFrameMove(null)
      }}>옮기기</button>
      <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setFrameMove(null)}>닫기</button>
    </div>
  </section>
  const sidePanel = movePanel ?? fxPanel ?? cutSplit.panel ?? drawer.panel
  const selectedTool = fxPanel ? null : tool
  const swapPreview: CanvasPreview | null = swapView ? { cells: swapView.edits.map((c) => ({ x: c.x, y: c.y, color: c.after })) } : null
  const cutAt = cutIndexOf(view)
  const checkPanel = (compact = false): React.JSX.Element => (
    <CheckPanel
      stage={touch}
      compact={compact}
      recheck={recheck}
      selected={checkId}
      onShow={showCell}
      onCheckSetting={(key, on) => void turnCheckRow(key, on)}
      checkBusy={checkBusy}
      onSelect={(id) => {
        const next = checkId === id ? null : id
        setCheckId(next)
        setProposalId(checks.find((c) => c.check.id === next)?.check.proposalId ?? null)
        setSkipped(new Set())
      }}
      proposal={proposal}
      staleProposal={staleProposal}
      changedProposalCells={changedProposalCells}
      cell={proposalCell}
      remaining={proposalLeft.length}
      onProposal={(id) => {
        setProposalId(id)
        setCheckId(checks.find((c) => c.check.proposalId === id)?.check.id ?? null)
        setSkipped(new Set())
      }}
      onTake={() => {
        if (editingLocked.current || !proposal || !proposalCell) return
        if (proposal.frameId !== view.frameId) return setNote({ text: '다른 컷의 제안', refused: true })
        const key = cellKey(proposalCell)
        send(async () => {
          const result = await window.aixelEditor.editorAct(target, { type: 'cells', layerId: proposal.layerId, cells: [proposalCell], reason: proposal.reason })
          if (result.ok) setTaken((t) => new Set(t).add(key))
          return result
        })
      }}
      onSkip={() => proposalCell && setSkipped(new Set(skipped).add(cellKey(proposalCell)))}
    />
  )
  const canvasOf = (): React.JSX.Element => (
              <Canvas
                reference={showDesignReference ? reference : undefined}
                view={canvasShown?.view ?? view}
                layers={layerWork && drawer.placing && active ? new Map([...canvasShown?.layers ?? soloed, [active.id, { ...active, visible: false }]]) : canvasShown?.layers ?? soloed}
                zoom={zoom}
                flip={flip}
                grid={grid}
                background={background}
                look={look}
                fadeAbove={hiddenView && !rigActive ? activeId : null}
                layerOpacity={canvasOpacity}
                strokeOnTop={live && (wash?.length || focus || layerOpacity.of(layers.get(live.layerId) ?? { id: live.layerId, kind: 'pixel' }) < 100) ? live.cells : null}
                focus={focusShown}
                focusOpacity={rigOpacity}
                wash={wash}
                pulled={pulledShown}
                outlines={showUnderlay || played || compare || drawer.placing ? null : layerOutlines ?? rangeOutlines}
                pointerTag={played || onPicture ? null : pointedParts?.[0]?.name}
                partLine={showUnderlay || played ? null : partRange?.line}
                noTag
                points={guideTool ? [] : points}
                compare={compare}
                compareOpacity={compareMode === 'overlay' ? compareOpacity : undefined}
                poseWipeCells={poseWipeCells}
                poseWipeModel={poseWipeCells && (look === 'plain' || showUnderlay) ? canvasShown?.layers.get(MODEL_LAYER_ID) : undefined}
                poseChange={poseChangeCells ? { cells: poseChangeCells, opacity: poseChangeOpacity } : undefined}
                underlayView={canvasUnderlay}
                underlayOpacity={canvasUnderlay ? underlayOpacity : undefined}
                underlayDiff={compare || showUnderlay || look !== 'plain' ? undefined : underlayDiff}
                selection={played || comparing ? null : shownSel}
                marks={compare || played || !reviewMarks ? [] : marks}
                playCells={played?.cells ?? null}
                playFrameId={wsPlayedId}
                spot={spot}
                ground={ground}
                paintSource={useUnderlay ? underlaySource : null}
                onion={onionShown.length && !showUnderlay && !compare ? onionShown : null}
                onionOpacity={onionShown.length && !showUnderlay && !compare ? onionOpacity : undefined}
                preview={(preview?.mode === 'lit' ? preview.overlay : null) ?? cutPreview ?? drawer.preview ?? swapPreview}
                inset={strideOn ? STRIDE_ROOM : undefined}
                overlay={played || comparing ? strideOn && <span ref={pictureCorner} className="st-corner" /> : <>
                  {strideOn ? <span ref={pictureCorner} className="st-corner" /> : null}
                  {jointModel && fittedModel.picture ? <img className="ed-ws-model" src={fittedModel.picture} alt=""
                    width={view.width * zoom} height={view.height * zoom} style={{ transform: flip ? 'scaleX(-1)' : undefined, opacity: bodyWork ? jointOpacity / 100 : undefined }} /> : null}
                  {guideEnabled ? <GuideOverlay guides={guides} width={view.width} height={view.height} zoom={zoom} flip={flip} /> : null}
                  {guideProblemCells?.length ? (
                    <svg className="ed-guide-overlay" aria-hidden="true" width={view.width * zoom} height={view.height * zoom}
                      viewBox={`-.5 -.5 ${view.width} ${view.height}`}>
                      <GuideProblemPixels cells={guideProblemCells} transform={flip ? `translate(${view.width - 1} 0) scale(-1 1)` : undefined} />
                    </svg>
                  ) : null}
                  {guessed.length && !drawer.placing ? <GuessedCells cells={guessed} width={view.width} height={view.height} zoom={zoom} flip={flip} /> : null}
                  {fence.kind ? <FenceOverlay shapes={fence.drawn} width={view.width} height={view.height} zoom={zoom} flip={flip} /> : null}
                  {wsBody && !fence.kind && rig?.stage === 'parts' ? <BodyLines rig={rig} width={view.width} height={view.height} zoom={zoom} flip={flip} /> : null}
                  {character?.body && rig?.stage === 'motion' ? <BodyLines rig={rig} width={view.width} height={view.height} zoom={zoom} flip={flip} posed /> : null}
                  {reviewMarks && character?.overlay?.({ frameId: view.frameId, width: view.width, height: view.height, zoom, flip })}
                  {rig?.stage === 'joints' && points.length ? <JointBones joints={rig.joints} drag={jointDrag} focusedJointId={focusedJointId} pickedJoint={pickedJoint ?? undefined} width={view.width} height={view.height} zoom={zoom} flip={flip} /> : null}
                  {/* W70b 37번: the handles show with the part tools only, so a stroke of the pencil is never under them. */}
                  {poseView !== 'parts' && !(onPicture && tool === 'part') && rig && (rig.stage === 'parts' || rig.stage === 'motion') && rigActive && part && !guideTool && rigTools.some((t) => t.id === tool) ? <RigHandles
                    key={drawnPosePreview ? `${view.frameId}/${part.id}/${boneId ?? ''}` : undefined}
                    rig={rig} part={part} joined={joined(part)} bone={boneId} frameId={view.frameId} width={view.width} height={view.height}
                    zoom={zoom} flip={flip} act={act} drawnTurnOpacity={drawnPosePreview ? poseChangeOpacity : undefined}
                    onNote={(text) => setNote({ text, refused: false })} /> : null}
                  {frameMove && cutBox ? <MoveFrame name="cut" label="컷 전체 끌기" box={cutBox} zoom={zoom} flip={flip} width={view.width}
                    onMove={(x, y) => setFrameMove({ ...frameMove, x: x - cutBox.left, y: y - cutBox.top })} /> : null}
                  {!frameMove && drawer.frame ? <MoveFrame name="part" label="부품 끌기" box={drawer.frame} zoom={zoom} flip={flip} width={view.width} onMove={drawer.moveTo} /> : null}
                  {!guideTool && selection && !draggingArea && !selecting && !finishOpen && !dither && !filter && !split && !drawer.isOpen && !frameMove ? <RegionBar sel={selection} zoom={zoom} flip={flip} width={view.width} height={view.height} cells={composite} actions={regionActions} /> : null}
                  {!guideTool && rig && rigLayers ? <RigLayers parts={shownRig?.parts ?? rig.parts} width={view.width} height={view.height} zoom={zoom} flip={flip} selected={part?.id ?? null}
                    blocked={draggingArea || selecting || !!pop || finishOpen || shortcutsOpen} pinned={wsSpread}
                    onSelect={(id) => { setPartId(id); setActiveId(rig.layerId) }}
                    onMove={(id, to) => act({ type: 'rigReorder', frameId: view.frameId, partId: id, to, scope: orderScope })} /> : null}
                </>}
                onCell={onCell}
                onCellCancel={fence.kind ? fence.cancel : guides.cancel}
                onWheelZoom={(d) => setManualZoom((current) => Math.max(1, Math.min(48, (current ?? zoom) + d)))}
                onHover={(cell) => {
                  setPasteAt(cell)
                  setWsCell((now) => (now && cell && now.x === cell.x && now.y === cell.y) || now === cell ? now : cell)
                  if (rig || layerWork) setPointerCell((now) => (now && cell && now.x === cell.x && now.y === cell.y) || now === cell ? now : cell)
                  if (tool === 'swap') setSwapAt((now) => (now && cell && now.x === cell.x && now.y === cell.y) || now === cell ? now : cell)
                }}
              />
  )
  const palettePanel = (
          <PalettePanel
            view={view}
            lockedWhy={parseLayerPaintStage(target.stageId)?.part === 'mask' ? MASK_PALETTE_WHY : null}
            color={paintColor}
            note={palNote}
            onPick={(hex) => {
              setColor(hex)
              setPalNote(palNote.kind === 'refused' && hex === palNote.nearest ? { kind: 'nearest', color: hex } : { kind: 'none' })
            }}
            onNote={setPalNote}
            onAdd={(hex) => {
              act({ type: 'addColor', color: hex })
              setColor(hex)
            }}
            onEdit={(from, to) => {
              act({ type: 'editColor', from, to })
              setColor(to)
            }}
          />
  )
  const frame = view.frames[cutAt]
  const itemAnimation = view.itemAnimationLoop !== undefined
  const reasonWords = reasonFor ?? (character?.next === undefined && !onStage && !view.commitWhy ? character?.confirmReasonFor ?? null : null)
  const nextStep: WorkspaceCommand | null = confirmingDraft
    ? { id: 'confirming', label: '확정 중', pending: true, disabledWhy: '확정 중', run: () => undefined }
    : layerPaint && onStage
    ? { id: 'put-layer', label: putLabel, run: () => void finishLayer(true), disabledWhy: paintHold ? '저장 보류 중' : putting ? '넣는 중' : comparing ? '비교 끄기 먼저' : null }
    : reasonWords
    ? { id: 'commit-reason', label: '까닭 적고 확정',
        reasonField: <input className="ws-input" aria-label="확정 까닭" placeholder="그대로 확정하는 까닭" maxLength={CONFIRM_REASON_LIMIT}
          value={reason} onChange={(e) => setReason(e.target.value)} />,
        run: () => commit(reason), pending: !reason.trim(), disabledWhy: !reason.trim() ? '확정 까닭 먼저' : character?.commitWait ?? null }
    : fence.kind && part ? { id: 'fence', label: '울타리로 다시 자르기',
      disabledWhy: cutting ? '자르는 중' : wsHiddenParts.has(part.id) ? '부위 보이기 먼저' : !fence.shapes.length ? '울타리 그리기 먼저' : null,
      run: () => {
        setCutting(true)
        send(async () => {
          const result = await window.aixelEditor.editorAct(target, {
            type: 'rigFence', partId: part.id, shapes: fence.shapes, includeHidden: fence.includeHidden,
            ...(wsHiddenParts.size && { hiddenPartIds: [...wsHiddenParts] })
          })
          if (!result.ok) return { ...result, error: part.name + ' · ' + result.error }
          fence.clear()
          setNote({ text: part.name + ' 울타리 적용함', refused: false })
          return result
        }, () => setCutting(false))
      } }
    : character?.onRecutGuides && (guidesChanged || retryGuideCut) ? { id: 'recut', label: '울타리로 다시 자르기', run: () => {
      const recut = character.onRecutGuides!
      guides.cancel()
      void queue.current.then(recut)
    } }
    : character?.next !== undefined ? character.next
      : onStage && rig?.guidesEditable && (guidesChanged || retryGuideCut)
        ? { id: 'recut-guides', label: '돌아가서 다시 자르기', run: () => returnFromGuides(true) }
      : onStage && !itemAnimation ? { id: 'back', label: returnLabel, run: () => rig?.guidesEditable ? returnFromGuides() : onStage() }
        : view.commitWhy && character?.afterCommit ? character.afterCommit
          : { id: 'commit', label: view.propAnimation ? view.propAnimation.takeOut ? '성공 연출 빼기' : '성공 연출 확정' : itemAnimation ? '애니메이션 확정' : character?.commitLabel ?? '판 확정', run: () => commit(), pending: !view.commitWhy && !!character?.commitWait, disabledWhy: view.commitWhy ?? character?.commitWait ?? null }
  const stateText = confirmingDraft ? (reasonWords ? '확정 중' : '확인 창에서 「판 확정」 또는 「그만두기」를 선택하세요')
    : layerPaint ? `${tilePaint ? '움직임' : '레이어'}에 넣기 전` : fence.kind ? '울타리 ' + fence.shapes.length + (cutting ? ' · 자르는 중' : ' · 자르기 전') : reasonWords ? `그림 검토 · ${reasonWords}` : character?.state ?? (onStage && !itemAnimation ? view.stateText : view.commitWhy ?? view.stateText)
  // W81 F 자세 확인: the part tools come first; a task can keep only its own tools.
  const partList = (partStage && !character) || poseView === 'parts'
  const poseControls = poseView === 'pose' || (partStage && !poseView && (!character?.timeline || character.tools?.includes('pivot')))
  const wsTools = [...rigTools.map((t) => ({ ...t, key: undefined as string | undefined })), ...TOOLS.map((t) => ({ ...t, key: t.key as string | undefined }))]
    .filter((t) => !character?.tools || character.tools.includes(t.id))
    .filter((t) => !partStage || t.id !== 'finish')
  const partOrder = (p: NonNullable<typeof part>, delta: 1 | -1): void => {
    if (p.frameOrder === null) return
    act({ type: 'rigReorder', frameId: view.frameId, partId: p.id, to: p.frameOrder + delta, scope: orderScope })
  }
  const partRows = rig && shownRig ? <PartRows rig={rig} owners={shownRig.owners} fencing={!!fence.kind} picked={part} hidden={wsHiddenParts}
    onPick={(id) => { setHoverPart(null); setPartId(id); setActiveId(rig.layerId) }} onOrder={partOrder} onHover={setHoverPart} onFocus={setFocusPart}
    onVisible={(id, visible) => setWsHiddenParts((now) => {
      const next = new Set(now)
      if (visible) next.delete(id)
      else next.add(id)
      return next
    })} /> : null
  const taskRows: WorkspaceTask[] = stageList.map((stage) => {
    const current = stage.def.id === target.stageId
    const status = stage.state === 'confirmed' ? `끝 · ${stage.versions.length}판` : stage.state === 'upstream-changed' ? '앞이 바뀜'
      : stage.state === 'empty' ? '남음' : current ? '지금' : '작업본'
    const open = current || !onOpenStage ? undefined : () => onOpenStage(stage.def.id)
    return { id: stage.def.id, label: plainStage(stage.def.label), status, current, open: scratchOpen && open ? () => requestLayerExit(open) : open }
  })
  const ownChecks: WorkspaceCheck[] | null = touch ? checks.filter(({ check }) => !check.ok).map(({ check }) => {
    const spot = checkSpot(check)
    const frameId = spot?.frameId ?? check.frameId
    return {
      id: mapped ? checkKey(check) : check.id, level: check.level === 'block' ? 'block' : 'warn', label: check.label,
      text: mapped || character?.legacyRig ? check.text : undefined,
      where: [frameId ? `컷 ${view.frames.findIndex((f) => f.id === frameId) + 1}` : null, check.amount].filter(Boolean).join(' · '),
      spot
    }
  }) : null
  // A motion supplies its own check list. The joint editor also shows the stage’s pixel proposals.
  const useOwnChecks = character?.checks === undefined || poseView === 'joints' || poseView === 'pose' || poseView === 'parts'
  const limbWarnings = onPicture && bodyWork.parts ? bodyStage?.limbDepthWarnings ?? [] : []
  const limbChecks: WorkspaceCheck[] = limbWarnings.filter(({ applied }) => !applied).map((warning) => ({
    id: `limb-${warning.chain}`, level: 'warn', label: limbSwapWords(warning, false).text, where: '', spot: { cells: [] }
  }))
  const allChecks = useOwnChecks && ownChecks ? [...ownChecks, ...(character?.checks ?? []).filter((c) => !ownChecks.some(({ id }) => id === c.id))]
    : character?.checks ?? ownChecks
  // The reason shows beside the part, not here too.
  const wsChecks = onPicture && allChecks
    ? [...allChecks.map((c) => ({ ...c, text: undefined, spot: c.spot ?? { cells: [] } })), ...limbChecks] : allChecks
  const onWsCheck = (c: WorkspaceCheck): void => {
    if (onPicture) return openIssue(c)
    const own = useOwnChecks ? checks.find(({ check }) => check.id === c.id || checkKey(check) === c.id)?.check : undefined
    if (own) {
      setWsSpotMark(null)
      showCell(c.id)
      setWsProposalOpen(!!own.proposalId)
      return
    }
    setWsProposalOpen(false)
    const frameId = c.spot?.frameId ?? view.frameId
    const cells = c.spot?.cells ?? []
    setWsSpotMark(cells.length ? { id: c.id, frameId, cells, label: c.label } : null)
    if (cells.length) showArea(c.id, frameId, cells)
    else selectCut(frameId)
  }
  const boneIn = (warning: LimbDepthWarning, p: EditorRigPart): boolean =>
    warning.pairs.some(({ near, far }) => [near, far].some((bone) => bone === p.id || p.turnBones.some(({ id }) => id === bone)))
  const openIssue = (c: WorkspaceCheck): void => {
    if (!rig) return
    const warning = limbWarnings.find(({ chain }) => c.id === `limb-${chain}`)
    const check = checks.find((one) => one.check.id === c.id || checkKey(one.check) === c.id)?.check
    const cell = check && checkSpot(check)?.cells?.[0]
    const owner = cell && rig.owners[cell.y * view.width + cell.x]
    const found = warning ? rig.parts.find((p) => rig.owners.includes(p.id) && boneIn(warning, p)) ?? rig.parts.find((p) => boneIn(warning, p))
      : rig.parts.find(({ id }) => id === owner)
        // The bend check names whole limbs, not one part.
        ?? (check && check.id !== 'flex' ? [...rig.parts].filter(({ name }) => check.text.includes(name))
          .sort((a, b) => check.text.indexOf(a.name) - check.text.indexOf(b.name) || b.name.length - a.name.length)[0] : undefined)
    setNote(null)
    if (found) { setPartId(found.id); setActiveId(rig.layerId) }
    setCheckId(check ? c.id : null)
    setProposalId(check?.proposalId ?? null)
    setWsProposalOpen(!!check?.proposalId)
    setIssue({ id: c.id, part: found?.id ?? null })
  }
  const zoomTo = (z: number): void => setManualZoom(Math.max(1, Math.min(48, z)))
  const strideShow: WorkspaceCommand[] = stride ? [{ id: 'stride', label: '바닥 눈금', on: stride.on,
    disabledWhy: comparing ? '비교 끄기 먼저' : null, run: () => { setManualZoom(null); stride.toggle() } }] : []
  const viewMenu: WorkspaceCommand[] = [
    ...(character?.legacyRig && (partStage || character.legacyJointsOnly) && onOpenStage ? [{
      id: 'stage', label: mapped ? '부위 검사와 확정' : '단계 화면',
      run: () => onOpenStage(character.legacyJointsOnly ? '05-joints' : '06-parts')
    }] : []),
    ...([['plain', '그대로'], ['shape', '실루엣'], ['grey', '흑백']] as const).map(([id, label]) => ({ id: `look-${id}`, label, on: look === id, run: () => setLook(id) })),
    { id: 'flip', label: '좌우 뒤집어 보기', on: flip, run: () => setFlip(!flip) },
    { id: 'grid', label: '격자', on: grid, run: () => setGrid(!grid) },
    ...(!mapped ? strideShow : []),
    ...(!mapped ? [{ id: 'preview-1x', label: '1배 미리 보기', on: wsPreview, run: () => setWsPreview(!wsPreview) }] : []),
    ...(partStage ? [{ id: 'part-turn', label: '±15° 돌려 보기', on: partPopup === 'turn',
      disabledWhy: !part ? '부위 고르기 먼저' : rig.turnWhy, run: () => togglePartPopup('turn') }] : []),
    ...(!mapped ? [{ id: 'compare-target', label: '다른 대상과 견주기', on: wsCompareTarget !== null && wsCompareTarget !== 'confirmed', run: () => {
      selectComparison(wsCompareTarget === null || wsCompareTarget === 'confirmed' ? '' : null)
    }, disabledWhy: view.compare || others.length ? null : '견줄 그림 없음' },
    { id: 'compare-confirmed', label: '전후 비교', on: compare, disabledWhy: view.compare ? null : '확정한 판 없음', run: () => {
      selectComparison(compare ? null : 'confirmed')
    } }] : []),
    ...(!layerPaint ? [{ id: 'underlay', label: '위 그림 옅게', on: showUnderlay, run: () => setUnderlayView(!underlayView), disabledWhy: underlayViewWhy ?? null }] : []),
    { id: 'hidden', label: '가려진 곳 보기', on: hiddenView, run: () => setShowHidden(!showHidden), disabledWhy: hiddenWhy ?? null },
    { id: 'zoom-in', label: '크게 보기', run: () => zoomTo(zoom + 1), disabledWhy: zoom >= 48 ? '가장 큼' : null },
    { id: 'zoom-out', label: '작게 보기', run: () => zoomTo(zoom - 1), disabledWhy: zoom <= 1 ? '가장 작음' : null },
    { id: 'zoom-fit', label: '화면에 맞추기', run: () => setManualZoom(null) },
    ...(view.drawn ? [{ id: 'model', label: '모형 보기', on: modelShown, run: () => setModelShown(!modelShown), disabledWhy: view.drawn.modelWhy }] : [])
  ]
  // The timeline's selected row is the layer used by these commands.
  const layerAt = active ? view.layers.indexOf(active) : -1
  const pickWhy = active ? null : '레이어 고르기 먼저'
  const layerTools: (WorkspaceCommand & { icon: IconName })[] = [
    { id: 'layer-solo', icon: 'layer_solo', label: group ? '이 묶음만 보기' : '이 레이어만 보기', on: solo && !!active && !wsPlaying, disabledWhy: pickWhy, run: () => setSolo(!solo) },
    { id: 'layer-copy', icon: 'layer_copy', label: '레이어 복사', disabledWhy: pickWhy ?? (ownLayer ? null : '그림이나 이펙트 레이어 고르기 먼저'), run: () => active && act({ type: 'duplicateLayer', layerId: active.id }) },
    { id: 'layer-down', icon: 'layer_down', label: '아래와 합치기', disabledWhy: pickWhy ?? active?.mergeDownWhy ?? null, run: () => active && act({ type: 'mergeDown', layerId: active.id }) },
    { id: 'layer-flat', icon: 'layer_flat', label: '보이는 것 모두 합치기', disabledWhy: view.mergeVisibleWhy, run: () => act({ type: 'mergeVisible' }) },
    { id: 'layer-delete', icon: 'trash', label: '레이어 지우기', disabledWhy: pickWhy ?? active?.deleteWhy ?? null, run: () => active && act({ type: 'deleteLayer', layerId: active.id }) }
  ]
  /** `id`: a layer, or a group with all its layers. */
  const savePart = async (id: string, name: string): Promise<void> => {
    const inside = view.layers.filter((layer) => layer.groupId === id || layer.id === id).map((layer) => layer.id)
    try {
      await savedHash()
      const saved = await window.aixelEditor.editorSavePart(target, inside, name)
      setNote(saved.ok ? { text: `「${name}」 부품 서랍에 저장함`, refused: false } : { text: saved.error, refused: true })
      if (saved.ok && drawer.isOpen) await drawer.load()
    } catch (error) {
      setNote({ text: error instanceof Error ? error.message : String(error), refused: true })
    }
  }
  const groupCommands: WorkspaceCommand[] = group ? [
    ...layerTools.slice(0, 1).map(({ icon: _icon, ...command }) => command),
    { id: 'group-front', label: '묶음 앞으로', disabledWhy: view.layers.at(-1)?.groupId === group.id ? '맨 앞' : null, run: () => act({ type: 'moveGroup', groupId: group.id, delta: 1 }) },
    { id: 'group-back', label: '묶음 뒤로', disabledWhy: view.layers[0]?.groupId === group.id ? '맨 뒤' : null, run: () => act({ type: 'moveGroup', groupId: group.id, delta: -1 }) },
    { id: 'group-rename', label: '묶음 이름 바꾸기', run: () => setWsLayerDialog({ kind: 'group', layerId: group.id, name: group.name }) },
    { id: 'group-part', label: '부품으로 저장', run: () => setWsLayerDialog({ kind: 'part', layerId: group.id, name: group.name }) },
    { id: 'group-merge', label: '묶음을 한 레이어로 합치기', disabledWhy: group.mergeWhy, run: () => act({ type: 'mergeGroup', groupId: group.id }) },
    { id: 'group-loose', label: '묶음 풀기', run: () => act({ type: 'ungroup', groupId: group.id }) }
  ] : []
  const layerCommands: WorkspaceCommand[] = [
    ...layerTools.map(({ icon: _icon, ...command }) => command),
    { id: 'layer-group', label: '아래 레이어와 묶기', disabledWhy: pickWhy ?? active?.groupDownWhy ?? null, run: () => active && act({ type: 'groupDown', layerId: active.id }) },
    ...(active?.groupId !== undefined ? [{ id: 'layer-leave', label: '묶음에서 빼기', disabledWhy: active.leaveGroupWhy ?? null, run: () => act({ type: 'leaveGroup', layerId: active.id }) }] : []),
    { id: 'layer-part', label: '부품으로 저장', disabledWhy: pickWhy ?? (ownLayer ? null : '그림이나 이펙트 레이어 고르기 먼저'), run: () => active && setWsLayerDialog({ kind: 'part', layerId: active.id, name: active.name }) },
    { id: 'layer-lock', label: active?.locked ? '레이어 잠금 풀기' : '레이어 잠그기', disabledWhy: pickWhy ?? (ownLayer ? null : '그림이나 이펙트 레이어 고르기 먼저'), run: () => active && act({ type: 'setLayerLocked', layerId: active.id, locked: !active.locked }) },
    { id: 'layer-front', label: '고른 레이어 앞으로', disabledWhy: pickWhy ?? (layerAt === view.layers.length - 1 ? '맨 앞' : null), run: () => active && act({ type: 'moveLayer', layerId: active.id, delta: 1 }) },
    { id: 'layer-back', label: '고른 레이어 뒤로', disabledWhy: pickWhy ?? (layerAt === 0 ? '맨 뒤' : null), run: () => active && act({ type: 'moveLayer', layerId: active.id, delta: -1 }) },
    { id: 'layer-rename', label: '고른 레이어 이름 바꾸기', disabledWhy: pickWhy, run: () => active && setWsLayerDialog({ kind: 'rename', layerId: active.id, name: active.name }) },
    { id: 'layer-opacity', label: '고른 레이어 보기 투명도', disabledWhy: pickWhy, run: () => active && setWsLayerDialog({ kind: 'opacity', layerId: active.id, name: active.name }) },
    { id: 'layer-fx', label: '이펙트 레이어 더하기', run: () => act({ type: 'addLayer', kind: 'fx', name: 'fx.이펙트' }) },
    { id: 'reference-delete', label: '고른 밑바탕 지우기', disabledWhy: pickWhy ?? active?.referenceDeleteWhy ?? null, run: () => active && act({ type: 'deleteReference', layerId: active.id }) }
  ]
  const dialogGroup = wsLayerDialog?.kind === 'group' ? view.groups.find(({ id }) => id === wsLayerDialog.layerId) ?? null : null
  const dialogLayer = wsLayerDialog ? view.layers.find((l) => l.id === wsLayerDialog.layerId) ?? null : null
  const partWhy = part ? null : '부위 고르기 먼저'
  const rigCommands: WorkspaceCommand[] = rig && (rig.stage === 'parts' || rig.stage === 'motion') ? [
    ...(rig.stage === 'parts' ? [part && !joined(part)
      ? { id: 'pivot-join', label: '도는 점 합치기', run: () => joinPivot(part) }
      : { id: 'pivot-split', label: '도는 점 나누기', disabledWhy: partWhy, run: () => part && splitPivot(part.id) }] : []),
    { id: 'order-all', label: '순서 바꾸기는 모든 컷에', on: orderScope === 'all', run: () => setOrderScope(orderScope === 'all' ? 'frame' : 'all') },
    { id: 'order-reset', label: '이 컷 부위 순서 되돌리기', disabledWhy: view.frames.find((f) => f.id === view.frameId)?.rigOrderChanged ? null : '바꾼 순서 없음',
      run: () => act({ type: 'rigResetOrder', frameId: view.frameId }) }
  ] : []
  const editMenu: WorkspaceCommand[] = [
    { id: 'undo', label: '되돌리기', key: '⌘Z', run: undo, disabledWhy: comparing ? '비교 끄기 먼저' : view.canUndo ? null : '되돌릴 것 없음' },
    { id: 'redo', label: '다시 하기', key: '⇧⌘Z', run: redo, disabledWhy: comparing ? '비교 끄기 먼저' : view.canRedo ? null : '다시 할 것 없음' },
    ...(isMotionStage(target.stageId ?? '') ? [{
      id: 'translate-frame', label: '컷 전체 옮기기',
      disabledWhy: comparing ? '비교 끄기 먼저' : playing ? '재생을 멈춰 주세요' : confirmingDraft || editingLocked.current ? '진행 중인 편집을 마쳐 주세요' : null,
      run: () => setFrameMove({ frameId: view.frameId, hash: view.docHash, x: 0, y: 0 })
    }] : []),
    ...rigCommands,
    ...(partStage ? [] : layerPaint ? layerCommands.filter(({ id }) => id === 'layer-fx') : group ? groupCommands : layerCommands),
    ...(ownLayers ? [{ id: 'parts', label: '부품 서랍', run: openDrawer }] : []),
    { id: 'layer', label: '레이어 더하기', run: () => act({ type: 'addLayer', kind: 'pixel', name: '새 레이어' }) },
    ...(!layerPaint ? [
      { id: 'reference', label: '참고 그림 넣기', run: () => send(() => window.aixelEditor.editorAddReference(target)) }
    ] : []),
    { id: 'shortcuts', label: '단축키', key: '?', run: openShortcuts }
  ]
  const blockedCuts = new Set(checks.flatMap(({ check }) => !check.ok && check.level === 'block' && check.frameId ? [check.frameId] : []))
  const copyCut = { id: 'cut-copy', label: '컷 복제', disabledWhy: view.cutsWhy ?? null,
    run: () => act({ type: 'duplicateFrame', frameId: view.frameId }) }
  if (view.timeline) {
    const frameId = view.frameId
    const structureWhy = view.cutsWhy ?? null
    const checkedFrames = view.frames.filter(({ id }) => checked.includes(id))
    editMenu.push(
      { id: 'cut-add', label: '빈 컷 추가', disabledWhy: structureWhy, run: () => act({ type: 'addFrame', after: frameId }) },
      copyCut,
      { id: 'cut-prev', label: '컷을 앞으로 옮기기', disabledWhy: structureWhy ?? (cutAt === 0 ? '첫 컷' : null),
        run: () => act({ type: 'moveFrame', frameId, toIndex: cutAt - 1 }) },
      { id: 'cut-next', label: '컷을 뒤로 옮기기', disabledWhy: structureWhy ?? (cutAt === view.frames.length - 1 ? '끝 컷' : null),
        run: () => act({ type: 'moveFrame', frameId, toIndex: cutAt + 1 }) },
      { id: 'cut-delete', label: '컷 삭제', disabledWhy: structureWhy ?? (view.frames.length === 1 ? '마지막 한 컷은 못 지움' : null),
        run: () => act({ type: 'deleteFrame', frameId }) },
      { id: 'cut-restore', label: '이 컷 되돌리기', disabledWhy: view.restoreWhy, run: () => act({ type: 'restoreFrame', frameId }) },
      { id: 'tag-add', label: '컷 구간 이름 붙이기', disabledWhy: view.tagsWhy, run: () => setWsTagEdit({
        name: null, draft: { name: '', from: checkedFrames[0]?.id ?? frameId, to: checkedFrames.at(-1)?.id ?? frameId, loop: true }
      }) }
    )
    if (rig?.stage === 'motion' && !view.drawn) {
      const rebuildWhy = rig.rebuildWhy ?? (!rigActive ? '리그 레이어 고르기 먼저' : null)
      editMenu.push(
        { id: 'cut-rebuild', label: '이 자세로 다시 만들기',
          disabledWhy: rebuildWhy ?? (!rig.rebuildCuts.includes(frameId) ? '이 컷은 다시 만들 것 없음' : null),
          run: () => act({ type: 'rigPose', frameId, rot: rig.pose?.rot ?? {} }) },
        { id: 'cuts-rebuild', label: '남은 컷 모두 다시 만들기' + (rig.rebuildCuts.length ? ` · ${rig.rebuildCuts.length}컷` : ''),
          disabledWhy: rebuildWhy ?? (!rig.rebuildCuts.length ? '다시 만들 컷 없음' : null),
          run: () => act({ type: 'rigRebuildAll' }) }
      )
    }
    // W81 F2b: on a character's motion the request is asked on the second line; no picked cut means the shown one.
    const askCuts = character?.onRedoCuts
    const redoCuts = askCuts ?? onRedoCuts
    const current = redoFrames.length === 0
    const frameIds = current ? [frameId] : redoFrames
    if (redoCuts) editMenu.push({
      id: 'cut-request', label: '고른 컷만 다시 요청',
      disabledWhy: current && !askCuts && !isMotionStage(target.stageId ?? '') ? '컷 머리에서 고르기 먼저'
        : frameIds.includes(view.frames[0].id) ? view.firstCutWhy : null,
      run: () => redoCuts(frameIds, current)
    })
    const held = tagsAt(view)
    for (const tag of held) {
      editMenu.push({
        id: `tag-edit-${tag.name}`, label: `구간 「${tag.name}」 편집`, disabledWhy: view.tagsWhy,
        run: () => setWsTagEdit({ name: tag.name, draft: { name: tag.name, from: tag.from, to: tag.to, loop: tag.repeat === 0 } })
      })
      if (held.length > 1) viewMenu.push({
        id: `tag-play-${tag.name}`, label: `재생 구간 「${tag.name}」`, on: tag.name === (held.find(({ name }) => name === wsPlayTag) ?? held[0]).name,
        run: () => { stopPlayback(); setWsPlayTag(tag.name) }
      })
    }
  }
  const selectComparison = (id: string | null): void => {
    setWsCompareTarget(id)
    setCompare(id === 'confirmed')
    setPoseCompare(null)
    setWsPoseReadOnly(false)
    stopPlayback()
    closeEffects()
    deselect()
  }
  const weaponArm = picked?.weaponArm
  const fixRig = (): void => {
    selectTool(poseView === 'joints' ? 'joint' : 'part')
  }
  const togglePartPopup = (which: typeof partPopup): void => {
    setHoverPart(null)
    setFocusPart(null)
    setPartPopup(partPopup === which ? null : which)
  }
  const rigPreview = poseView === 'joints' ? canvasWords.jointPreview : canvasWords.flex
  const targets = [
    ...baseTargets.map(({ id, name }) => ({ id, label: name })),
    ...(view.compare ? [{ id: 'confirmed', label: view.compare.label }] : []),
    ...frameTargets.map(({ id, name }) => ({ id, label: name })),
    ...pictureTargets.slice(baseTargets.length).map(({ id, name, size }) => ({
      id, label: size ? `${name} · ${size.width} × ${size.height}` : name
    }))
  ]
  const selectedTarget = targets.find(({ id }) => id === canvasTarget)?.id
    ?? (sources?.motion && baseTargets[0] ? baseTargets[0].id : view.compare ? 'confirmed' : targets[0]?.id)
  const chosenTarget = (id: string): void => {
    setCanvasTarget(id)
    if (previewComparison || pictureTarget) selectComparison(id)
  }
  const clearVersion = (): void => {
    versionRequest.current++
    setArchive(null)
  }
  const setCanvasMode = (mode: CompareMode | null): void => {
    if (mode === null || !selectedTarget) return selectComparison(null)
    clearVersion()
    selectComparison(selectedTarget)
    setCompareMode(mode)
  }
  const displays: WorkspaceCommand[] = [
    ...(wsChecks?.length || character?.overlay ? [{ id: 'marks', label: canvasWords.review, on: reviewMarks,
      run: () => setReviewMarks(!reviewMarks) }] : []),
    ...(poseView === 'joints' ? [{ id: 'model', label: POSE_VIEW_NAMES.model, on: jointModel,
      disabledWhy: fittedModel.picture ? null : '모형 읽는 중', run: () => setJointModel(!jointModel) }] : []),
    ...(partStage || character?.onRowVisible ? [{ id: 'boundary', label: canvasWords.boundary,
      on: partStage ? wsBody : !!character?.body,
      run: () => partStage ? setWsBody(!wsBody) : character?.onRowVisible?.('body', !character.body) }] : []),
    ...(poseView === 'joints' || partStage ? [{ id: 'points', label: POSE_VIEW_NAMES.joints,
      on: poseView === 'joints' ? pointView : wsPoints,
      run: () => poseView === 'joints' ? setPointView(!pointView) : setWsPoints(!wsPoints) }] : []),
    ...(partStage ? [{ id: 'colours', label: POSE_VIEW_NAMES.parts, on: rangeMode === 'all',
      run: () => setRange(rangeMode === 'all' ? 'none' : 'all') }] : []),
    ...(rigLayers ? [{ id: 'hidden', label: POSE_VIEW_NAMES.hidden, on: hiddenView,
      disabledWhy: hiddenWhy ?? null, run: () => setShowHidden(!showHidden) }] : []),
    ...strideShow,
    ...(character?.sequence ? [character.sequence] : [])
  ]
  const viewVersion = async (version: number | null): Promise<void> => {
    const request = ++versionRequest.current
    const row = view.motionVersions?.find(item => item.version === version)
    if (!row) {
      selectComparison(null)
      setArchive(version)
      return
    }
    const source = { target, version: row.version, hash: row.documentHash }
    const ms = wsPlaying ? playClock.current : saved?.ms ?? playClock.current
    const result = await window.aixelExport.previewMotionGif(source)
    if (!mounted.current || request !== versionRequest.current) return
    if (!result.ok) return setNote({ text: result.error, refused: true })
    selectComparison(null)
    setArchive(motionVersion(source, result.preview, ms))
  }
  const restoreVersion = view.versionRestore
  const restoreOldVersion = (): void => {
    if (!oldVersion || !restoreVersion || restoringVersion) return
    if (!window.confirm(`지금 작업본을 보관하고 ${oldVersion.version}판에서 다시 시작할까요?`)) return
    setRestoringVersion(true)
    send(async () => {
      const result = await window.aixelEditor.editorRestoreVersion(target, oldVersion.version, restoreVersion.draftHash)
      if (mounted.current && result.ok) clearVersion()
      return result
    }, () => { if (mounted.current) setRestoringVersion(false) }, 'history')
  }
  const endedRuns = sources?.runs ?? []
  const restoringBlocked = restoringVersion || restoreVersion?.pending || confirmingDraft ||
    runs.some((entry) => entry.target.stageId === target.stageId && !isEnded(entry))
  const recutGuides = (): void => {
    if (!bodyWork) return
    guides.cancel()
    void queue.current.then(async () => {
      const result = await window.aixelStages.readCharacterTasks(target)
      if (!result.ok) throw new Error(result.error)
      if (mounted.current) bodyWork.recut(result.view)
    }).catch((error: unknown) => { if (mounted.current) setNote({ text: error instanceof Error ? error.message : String(error), refused: true }) })
  }
  const swapLimbs = (chain: string): void => {
    const work = bodyWork?.parts
    const documentHash = bodyStage?.draft?.documentHash ?? bodyStage?.versions.at(-1)?.documentHash
    if (!work || !bodyStage || !documentHash) return
    work.setBusy(true)
    void queue.current.then(async () => {
      const result = await window.aixelStages.swapReferenceLimbs({ root: work.root, assetId: work.assetId, stageId: bodyStage.def.id }, { documentHash, chain })
      if (!result.ok) throw new Error(result.error)
      if (mounted.current) setNote({ text: result.message ?? '', refused: false })
    }).catch((error: unknown) => { if (mounted.current) setNote({ text: error instanceof Error ? error.message : String(error), refused: true }) })
      .then(work.reload).finally(() => work.setBusy(false))
  }
  const showHiddenTools = (): void => {
    selectTool('pencil')
    setShowHidden(true)
  }
  const bodyCommands: WorkspaceCommand[] = bodyWork && poseView === 'pose' ? [
    { id: 'pivot', label: '도는 점 나누기', disabledWhy: comparing ? '비교 끄기 먼저' : null, run: () => selectTool('pivot') },
    { id: 'part-tools', label: '무기 관절 · 가려진 픽셀 · 몸 틀', run: () => setBodyPopup({ kind: 'tools' }) },
    ...(bodyWork.aiJoints ? [{ id: 'ai-joints', label: 'AI로 관절 놓기', run: bodyWork.aiJoints }] : []),
    { ...bodyWork.newCut, run: () => {
      if (window.confirm('새 규칙으로 부위를 다시 자를까요?')) bodyWork.newCut.run()
    } }
  ] : []
  const bodyReview: WorkspaceCommand = { id: 'part-review', label: '부위 검토 · AI ▾', run: () => setBodyPopup({ kind: 'review' }) }
  const bodyTodo = bodyWork && poseView === 'pose' && character?.todo && !character.todo.secondary
    ? { ...character.todo, secondary: [bodyReview] as [WorkspaceCommand] } : character?.todo
  const canvasBar: CanvasBarProps = {
    controls: bodyWork && poseView === 'joints' ? <>
      {bodyWork.aiJoints && <button type="button" className="ws-btn" onClick={bodyWork.aiJoints}>AI로 관절 놓기</button>}
      {bodyWork.redoJoints && <button type="button" className="ws-btn" disabled={!!bodyWork.redoJoints.disabledWhy}
        title={bodyWork.redoJoints.disabledWhy ?? undefined} onClick={bodyWork.redoJoints.run}>{bodyWork.redoJoints.label}</button>}
      <button type="button" className="ws-btn" aria-pressed={jointSymmetry}
      disabled={comparing} onClick={() => setJointSymmetry(!jointSymmetry)}>대칭으로 옮기기</button></>
      : bodyWork && poseView === 'pose' ? <>
        <details className="ed-body-guide" data-ws-menu>
          <summary className="ws-btn">울타리 ▾</summary>
          <div className="ws-pop" onClick={event => {
            if (event.target instanceof HTMLButtonElement) event.currentTarget.closest('details')?.removeAttribute('open')
          }}>
            <button type="button" className="ws-btn" disabled={comparing || !rig?.guidesEditable}
              onClick={() => {
                // The picked part may have no fence: the one there is opens, not an empty form.
                const [first] = rig?.guides?.groups ?? []
                if (first && !guides.selected) guides.selectGroup(first)
                selectTool('guide')
              }}>{guideWork?.guides?.groups.length ? '울타리 고치기' : '울타리 그리기'}</button>
            {stoppedGuide && guideStopLines(guideWork, bodyWork.parts?.parts.body).map((line, i) => <div role="status" key={i}>{line}</div>)}
            {(!stoppedGuide || guideTool) && <button type="button" className="ws-btn"
              disabled={comparing || !!bodyWork.stopCut || !!guideWork?.recut || !!guideWork?.upstream?.asking || !guideWork?.guideAction}
              onClick={recutGuides}>{stoppedGuide ? '고친 울타리로 다시 자르기' : '울타리로 다시 자르기'}</button>}
            <button type="button" className="ws-btn" onClick={bodyWork.guideDetails}>울타리 비교와 자르기 기록</button>
            {bodyWork.stopCut ? <button type="button" className="ws-btn" onClick={bodyWork.stopCut.run}>자르기 그만두기</button> : null}
            {guideWork?.guideCounts?.map(({ id, order, losingPixels, hiddenArea }) => <p key={id}>울타리 {order} · 빠질 픽셀 {losingPixels} · 가려진 범위 {hiddenArea}
              {guideWork.guideJoints?.some((joint) => joint.group === id) ? ' · 관절 밖' : ''}</p>)}
            {guideWork?.guideLoss ? <p>{guideWork.guideLoss}</p> : null}
            {guideWork?.guideError && <p role="alert">{guideWork.guideError}</p>}
          </div>
        </details>
      </> : undefined,
    comparison: {
      mode: previewComparison || pictureTarget ? compareMode : null, setMode: setCanvasMode,
      target: targets.find(({ id }) => id === selectedTarget)?.label ?? canvasWords.noTarget,
      available: !!selectedTarget, diff: comparison.diff,
      shortcut: sources?.motion || target.stageId === '04-touch' && !poseView,
      targets: targets.map((item) => ({ ...item, on: selectedTarget === item.id, run: () => chosenTarget(item.id) })),
      options: <><button type="button" className="ws-btn" disabled={!selectedTarget} onClick={() => setCanvasMode('split')}>나란히</button>
        <EditorOpacity label="투명도" disabled={!previewComparison || compareMode !== 'overlay'} value={compareOpacity} onChange={setCompareOpacity} /></>
    },
    versions: {
      label: canvasVersion === null ? canvasWords.draft : `${canvasVersion}판`,
      items: [
        { id: 'draft', label: canvasWords.draft, on: canvasVersion === null, run: () => viewVersion(null) },
        ...[...versions].reverse().map(({ version, preview }) => ({
          id: String(version), label: `${version}판`, on: version === canvasVersion,
          disabledWhy: preview ? null : '이 판의 그림 없음', run: () => viewVersion(version)
        })),
        ...(restoreVersion ? [{ id: 'restore', label: canvasWords.restore,
          disabledWhy: !oldVersion ? '판을 먼저 골라 주세요'
            : restoringBlocked ? '작업 중' : null, run: restoreOldVersion }] : [])
      ],
      records: restoreVersion && <InputRecords target={target} stageLabel={view.stageLabel} version={oldVersion}
        key={oldVersion?.version ?? restoreVersion.draftHash} runs={runs} />,
      pastRuns: <PastRuns inCanvasBar runs={endedRuns} />
    },
    displays,
    preview: <select className="ws-btn ws-preview-choice" aria-label={canvasWords.preview} value={previewChoice}
      onChange={({ currentTarget }) => {
        const choice = currentTarget.value
        if (choice !== 'game' && choice !== 'design' && choice !== 'base' && choice !== 'rig' && choice !== 'none') return
        if (choice === 'design' && !reference.layout.open) reference.setLayout({ ...reference.layout, open: true })
        if (choice !== 'game') stopPlayback()
        setQualityKey(null)
        setPreviewChoice(choice)
      }}>
      <option value="game">{canvasWords.game}</option>
      <option value="design">{canvasWords.design}</option>
      <option value="base" disabled={!base}>{base ? canvasWords.base(base.version) : canvasWords.basePicture}</option>
      {poseView && (poseView !== 'joints' || sources?.rigPreview) && <option value="rig">{rigPreview}</option>}
      <option value="none">{'미리 보기 닫기'}</option>
    </select>
  }
  const jointTimeline = poseView === 'joints' && rig ? <JointTimeline joints={rig.joints} picked={picked}
    frameId={view.frameId} docHash={view.docHash} onPick={pickJoint} /> : null
  const partChecks = qualityRows(bodyStage)
  const finding = partChecks.find(check => checkKey(check) === qualityKey) ?? partChecks.find(({ id }) => id === (poseView === 'joints' ? 'modelOverlap' : 'flex'))
  const jointChecks = bodyChecks.filter(isJointModelCheck)
  const jointAttention = attention.length + jointChecks.filter(({ id, ok }) =>
    !ok && (id === 'modelOverlap' || !attention.length)).length
  const weaponMissing = bodyChecks.some(({ id, ok }) => id === 'weapon' && !ok)
  /** 관절: the joints are on the picture; this list is for the keyboard and for ones that lie on each other. */
  const onJoints = !!bodyWork && !!rig && poseView === 'joints' && mapped
  const jointBar = bodyWork && rig && poseView === 'joints' ? <>
      <details className="ed-joint-list">
        <summary className="ws-btn">관절{jointAttention ? ` · 확인할 점 ${jointAttention}` : ''} ▾</summary>
        <div role="group" aria-label="관절">
          {jointChecks.filter(({ ok }) => !ok).map((check) => <button className="ws-btn ed-joint-check" type="button" key={check.id} title={check.text}
            onClick={() => { setQualityKey(checkKey(check)); setPreviewChoice('rig') }}>{check.label} · {check.amount}</button>)}
          {[...attention, ...rig.joints.filter((joint) => !attention.includes(joint))].map((joint) =>
          <button className="ws-btn" type="button" key={`${joint.kind}:${joint.name}`} aria-pressed={joint === picked} onClick={(event) => {
            event.currentTarget.closest('details')?.removeAttribute('open')
            pickJoint(joint)
          }}>{joint.label}{attention.includes(joint) ? ' · 확인' : ''}</button>)}</div>
      </details>
      {weaponMissing && <button className="ws-btn" type="button" disabled={comparing} onClick={() => {
        const hand = rig.joints.find((joint) => joint.weaponArm)
        if (!hand?.weaponArm) return
        pickJoint(hand)
        act({ type: 'rigAddWeapon', arm: hand.weaponArm, expectedHash: view.docHash })
      }}>무기 못 찾음 · 만들기</button>}
  </> : null
  const rail = bodyWork ? null : jointTimeline
  const bar = <>
        {!previewComparison ? <>
        {fence.kind ? <>
          <div className="wa-seg wa-pick-switch" role="group" aria-label="자를 범위">
            <button type="button" aria-pressed={!fence.includeHidden} onClick={() => fence.setHidden(false)}>보이는 픽셀만</button>
            <button type="button" aria-pressed={fence.includeHidden} onClick={() => fence.setHidden(true)}>가려진 픽셀까지</button>
          </div>
          <IconButton icon="trash" label="마지막 울타리 지우기" tip="below" onClick={fence.remove} disabledWhy={!fence.shapes.length ? '울타리 없음' : null} />
          <IconButton icon="x" label="울타리 닫기" tip="below" onClick={() => { fence.clear(); setNote(null) }} />
        </> : character?.bar}
        {itemAnimation && onStage ? <button type="button" className="ws-btn" onClick={() => onStage()}>마무리로 돌아가기</button> : null}
        {nextStep?.id === 'recut-guides' ? <button type="button" className="ws-btn"
          disabled={comparing} onClick={() => returnFromGuides()}>{returnLabel}</button> : null}
        {initialProblemCells?.length ? <span role="status">받을 부위 없는 픽셀 {initialProblemCells.length}</span> : null}
        {character?.legacyRig ? <button type="button" className="ws-btn" disabled={comparing}
          onClick={fixRig}>직접 고치기</button> : null}
        {poseView === 'joints' && weaponArm ? <button type="button" className="ws-btn" disabled={comparing}
          onClick={() => act({ type: 'rigAddWeapon', arm: weaponArm, expectedHash: view.docHash })}>무기 관절 만들기</button> : null}
        {partStage && !onPicture ? <>
          <button type="button" className="ws-btn" aria-haspopup="dialog" aria-expanded={partPopup === 'range'}
            onClick={() => togglePartPopup('range')}>부위 범위</button>
          <button type="button" className="ws-btn" aria-haspopup="dialog" aria-expanded={partPopup === 'shapes'}
            disabled={!part || comparing} onClick={() => togglePartPopup('shapes')}>모양</button>
          <button type="button" className="ws-btn" aria-haspopup="dialog" aria-expanded={partPopup === 'palette'}
            disabled={comparing} onClick={() => togglePartPopup('palette')}>팔레트</button>
        </> : null}
        {rig?.stage === 'motion' && rigActive && poseTool && part && part.turnBones.length > 0 ? (
          <select className="ws-input ed-ws-bone-select" aria-label="돌릴 관절" disabled={comparing}
            value={part.turnBones.find(({ id }) => id === boneId)?.id ?? part.turnBones[0].id}
            onChange={(event) => setBoneId(event.currentTarget.value)}>
            {part.turnBones.map(({ id }) => <option key={id} value={id}>{partLabel(id, rig.partNames)} · {rig.pose?.rot[id] ?? 0}°</option>)}
          </select>
        ) : null}
        {layerPaint && onStage ? <>
          <button className="ws-btn" type="button" aria-pressed={showUnderlay} disabled={!!underlayViewWhy}
            title={underlayViewWhy} onClick={() => setUnderlayView(!underlayView)}>위 그림 옅게</button>
          <EditorOpacity label="보기 투명도" value={underlayOpacity} onChange={setUnderlayOpacity} disabled={!showUnderlay} />
          <button className="ws-btn ws-btn-quiet" type="button" disabled={putting || !!paintHold} onClick={() => void finishLayer(false)}>넣지 않고 돌아가기</button>
        </> : null}
        {poseView === 'joints' && !onJoints && fittedModel.model ? <>
          {!character?.bar ? <select className="ws-input ed-ws-model-select" aria-label="마네킹" value={jointModel ? 'model' : ''}
            onChange={(event) => setJointModel(event.currentTarget.value === 'model')}>
            <option value="">모형 없음</option>
            <option value="model">{fittedModel.model.plan.name}</option>
          </select> : null}
          <IconButton icon="overlay" label="모형 겹치기" tip="below" toggle={jointModel}
            disabledWhy={fittedModel.picture ? null : '모형 읽는 중'} onClick={() => setJointModel(!jointModel)} />
        </> : null}
        {poseView === 'pose' && !onPicture ? <IconButton icon="eye" label="숨긴 부위 모두 보이기" tip="below"
          disabledWhy={wsHiddenParts.size ? null : '숨긴 부위 없음'} onClick={() => setWsHiddenParts(new Set())} /> : null}
        {(poseView || poseControls) && !fence.kind && !onPicture && !onJoints ? <IconButton icon="skeleton" label="몸 틀 겹치기" tip="below"
          toggle={poseView === 'joints' ? pointView : wsBody}
          onClick={() => poseView === 'joints' ? setPointView(!pointView) : setWsBody(!wsBody)} /> : null}
        {poseView === 'parts' && !fence.kind ? <IconButton icon="attach" label="붙는 점 보기" tip="below"
          toggle={wsPoints} onClick={() => setWsPoints(!wsPoints)} /> : null}
        {partStage && !character?.timeline && !onPicture ? <IconButton icon="explode" label="부위 펼쳐 보기" tip="below"
          toggle={wsSpread} keyHint="⌥" onClick={() => setWsSpread(!wsSpread)} /> : null}
        {poseControls && !onPicture ? <IconButton icon="split" label={part && !joined(part) ? '도는 점 합치기' : '도는 점 나누기'} tip="below"
          disabledWhy={part ? null : '부위 고르기 먼저'} onClick={() => part && (joined(part) ? splitPivot(part.id) : joinPivot(part))} /> : null}
        {rig?.directionSetup && !fence.kind ? <>
          {rig.directionSetup.review.length > 0 ? <details>
            <summary>직접 확인할 관절 {rig.directionSetup.review.length}개</summary>
            <span>{rig.directionSetup.review.map((id) => partLabel(id, rig.partNames)).join(', ')}</span>
          </details> : null}
          <span>회전 연결부 밑칠 {rig.directionSetup.seamCells}칸</span>
        </> : null}
        {part && rig?.repairEndParts?.includes(part.id) && !fence.kind && !onPicture ? <button className="ws-btn" type="button"
          disabled={comparing}
          onClick={() => act({ type: 'rigRepairEnd', partId: part.id })}>끝점 다시 맞추기</button> : null}
        {!layerPaint && (showUnderlay || onionShown.length) ? <EditorOpacity label="보기 투명도" value={showUnderlay ? underlayOpacity : onionOpacity}
          onChange={showUnderlay ? setUnderlayOpacity : setOnionOpacity} /> : null}
        </> : null}
        {!mapped && wsCompareTarget !== null ? <select className="ws-input ed-ws-compare-select" aria-label="견줄 것" value={wsCompareTarget}
          onChange={(event) => selectComparison(event.currentTarget.value)}>
          <option value="">견줄 것 없음</option>
          {view.compare ? <optgroup label="같은 에셋"><option value="confirmed">{view.compare.label}</option></optgroup> : null}
          {others.length ? <optgroup label="다른 에셋">{others.map((item) => <option key={item.assetId} value={item.assetId}>
            {item.name} · {item.previewSize?.width} × {item.previewSize?.height}
          </option>)}</optgroup> : null}
        </select> : null}
        {!mapped && previewComparison ? <PreviewModes mode={compareMode} setMode={setCompareMode} opacity={compareOpacity} setOpacity={setCompareOpacity} /> : null}
        {!comparing ? <>
          {tool === 'wand' ? <button type="button" className="ws-btn" aria-pressed={joinedOnly} title="끄면 떨어진 같은 색도 모두 고름" onClick={() => setJoinedOnly(!joinedOnly)}>{joinedOnly ? '✓ ' : ''}이어진 칸만</button> : null}
          {selection && isAreaTool(tool) && paintLayer ? ([['keep', '이 색만 남기기'], ['drop', '이 색 모두 빼기']] as const).map(([kind, label]) =>
            <button key={kind} type="button" className="ws-btn" aria-pressed={filter === kind} onClick={() => {
              if (filter === kind) return startFilter(null)
              startFilter(kind)
              setNote({ text: `영역 안에서 ${kind === 'keep' ? '남길' : '뺄'} 색을 누르거나 그어 지나가기 · Esc로 끝`, refused: false })
            }}>{label}</button>) : null}
          {selection && isAreaTool(tool) && canGoWide && ownLayers && !split ? <button type="button" className="ws-btn" disabled={!!(toLayerWhy ?? paintLayer?.lockedWhy) || cutSplit.finding}
            title={toLayerWhy ?? paintLayer?.lockedWhy ?? '다른 컷에서 같은 모양을 찾아 한 레이어로 뗌'} onClick={() => { drawer.close(); void cutSplit.start(splitCuts) }}>{cutSplit.finding ? '찾는 중' : '여러 컷에서 떼기'}</button> : null}
          {canGoWide && wideTool && !split ? <div className="wa-seg ed-cut-scope" role="group" aria-label="고칠 컷" title="색 바꾸기, 옮기기, 지우기가 가는 컷">
            <button type="button" aria-pressed={!wideCuts} onClick={() => setAcrossCuts(false)}>이 컷만</button>
            <button type="button" aria-pressed={!!wideCuts} disabled={redoFrames.length === 0} title={redoFrames.length ? undefined : '시간표에서 컷에 표시하기 먼저'}
              onClick={() => setAcrossCuts(true)}>고른 컷{redoFrames.length ? ` ${redoFrames.length}` : ''}</button>
          </div> : null}
        </> : null}
        {tool === 'swap' && swapView && !wideCuts && !comparing ? <span className="ws-bar-note">{swapView.edits.length.toLocaleString()}픽셀 바뀜</span> : null}
        {view.drawn && !previewComparison ? <>
          <span className="wa-sep" aria-hidden="true" />
          <div className="wa-seg" role="group" aria-label="자세 그림 비교">
            {([['wipe', '자세 그림 밀어 보기'], ['overlay', '자세 그림 겹쳐 보기']] as const).map(([mode, label]) => (
              <button key={mode} type="button" aria-pressed={activePoseCompare === mode} onClick={() => {
                const next = activePoseCompare === mode ? null : mode
                setCompare(false)
                setPoseCompare(next)
                setWsPoseReadOnly(next !== null)
                closeEffects()
              }}>{activePoseCompare === mode ? '✓' : ''}{label}</button>
            ))}
          </div>
          {activePoseCompare ? <EditorOpacity label="자세 그림 투명도" value={poseOpacity} onChange={setPoseOpacity} disabled={activePoseCompare !== 'overlay'} /> : null}
          {modelShown && view.drawn.model ? <EditorOpacity label="모형 투명도" value={modelOpacity} onChange={setModelOpacity} /> : null}
        </> : null}
        {!comparing && target.stageId?.startsWith('motion-') && character ? <MotionEditorRun target={{ ...target, stageId: target.stageId }} docHash={view.docHash} savedHash={savedHash} canvas={view}
          layer={active} selection={selection} checked={checked} fitWarnings={character.redoFitWarnings} readWhy={character.redoReadWhy ?? null} ask={null}
          onStarted={(text) => setNote({ text, refused: false })} /> : null}
        {!comparing && isMotionStage(target.stageId ?? '') ? <EffectOverlayAction view={view} stageId={target.stageId!} tag={wsPlayTag} /> : null}
        {onStage && !itemAnimation && !layerPaint && !comparing ? (target.stageId?.startsWith('motion-') ? null : <EditorRun character={!!character?.map} omitDirectionPack={character?.basis?.directionPack?.omit} target={target} stage={touch} run={touchRun} savedHash={savedHash} canvas={view} layer={active} selection={selection}
          onStarted={(text) => setNote({ text, refused: false })} />) : null}
        {runText ? <span className="ws-bar-note">{runText}</span> : null}
      </>
  const folded: WorkspaceCommand[] = [
    { id: 'range', label: '부위 범위', run: () => togglePartPopup('range') },
    { id: 'shapes', label: '모양', disabledWhy: !part ? '부위 고르기 먼저' : comparing ? '비교 끄기 먼저' : null, run: () => togglePartPopup('shapes') },
    { id: 'palette', label: '팔레트', disabledWhy: comparing ? '비교 끄기 먼저' : null, run: () => togglePartPopup('palette') },
    { id: 'show-all', label: '숨긴 부위 모두 보이기', disabledWhy: wsHiddenParts.size ? null : '숨긴 부위 없음', run: () => setWsHiddenParts(new Set()) },
    { id: 'spread', label: '부위 펼쳐 보기', on: wsSpread, run: () => setWsSpread(!wsSpread) },
    { id: 'base', label: '기준 그림과 비교', disabledWhy: baseTargets[0] ? null : '기준 그림 없음', run: () => chosenTarget(baseTargets[0].id) }
  ]
  const pickPart = (id: string): void => {
    if (!rig) return
    setIssue(null)
    setCheckId(null)
    setNote(null)
    setPartId(id)
    setActiveId(rig.layerId)
  }
  /** What is wrong, and the button that mends it. */
  const issueOf = (): React.ReactNode => {
    if (!issue || !bodyWork) return null
    // Read from the parts as they are now: moving one patch voids the check but leaves the others to mend.
    if (issue.id.split(':')[0] === 'misassigned') {
      const nameOf = (id: string): string => rig?.parts.find((p) => p.id === id)?.name ?? id
      const moves = new Map<string, typeof strays>()
      for (const stray of strays) moves.set(`${stray.from}/${stray.to}`, [...moves.get(`${stray.from}/${stray.to}`) ?? [], stray])
      return <div className="pp-issue">
        <p>{strays.length ? '이웃 부위의 색과 같아 잘못 나뉜 듯한 픽셀입니다. 표시한 곳을 보고 옮겨 주세요.' : '잘못 나뉜 듯한 픽셀이 없습니다.'}</p>
        <div className="pp-actions">
          {[...moves].map(([key, group]) => {
            const cells = group.flatMap(({ from, cells: found }) => found.map((cell) => ({ ...cell, from })))
            return <button key={key} type="button" className="ws-btn" disabled={comparing}
              onClick={() => act({ type: 'rigMoveCells', to: group[0].to, cells })}>{nameOf(group[0].from)} {cells.length}픽셀 → {nameOf(group[0].to)}</button>
          })}
          {strays.length ? <button type="button" className="ws-btn" onClick={() => selectTool('move')}>직접 칠하기</button>
            : recheck ? <button type="button" className="ws-btn" disabled={!!recheck.why} title={recheck.why ?? undefined} onClick={recheck.onRun}>다시 검사</button> : null}
        </div>
      </div>
    }
    const own = checks.find(({ check }) => check.id === issue.id || checkKey(check) === issue.id)?.check
    const stale = character?.checks?.find(({ id }) => id === issue.id)
    if (!own || own.ok) return stale ? <div className="pp-issue"><p>{stale.label}</p><div className="pp-actions">
      <button type="button" className="ws-btn" onClick={() => bodyWork.motion(stale.id.slice('stale-'.length))}>동작 열기</button></div></div> : null
    const look = own.id.startsWith('look-')
    return <div className="pp-issue"><div className="ed-quality">{look ? lookCheckText(own.text, bodyPartNames(bodyWork.parts?.parts.body))
      : <QualityFinding check={own.id === 'flex' ? { ...own, text: own.text.split(':')[0] } : own} onReason={bodyWork.onReason} />}
      {(own.id === 'brokenParts' || own.id === 'partReach') && !bodyWork.onReason && bodyStage?.confirmWhy ? <p>{bodyStage.confirmWhy}</p> : null}</div>
      <div className="pp-actions">
        {look ? <button type="button" className="ws-btn" onClick={() => setBodyPopup({ kind: 'review', finding: checkKey(own) })}>검토에서 고치기</button> : null}
        {own.amount === '다시 검사 필요' && recheck ? <button type="button" className="ws-btn" disabled={!!recheck.why} title={recheck.why ?? undefined} onClick={recheck.onRun}>다시 검사</button> : null}
        {(own.id === 'brokenParts' || own.id === 'partReach') && sources?.stages.some(({ def }) => def.id === 'mannequin')
          ? <button type="button" className="ws-btn" onClick={bodyWork.model}>모형 칸 열기</button> : null}
        {own.id === 'recompose' ? <button type="button" className="ws-btn" disabled={!baseTargets[0]} onClick={() => chosenTarget(baseTargets[0].id)}>기준 그림과 비교</button> : null}
        {own.id === 'weapon' ? <button type="button" className="ws-btn" onClick={() => setBodyPopup({ kind: 'tools' })}>무기 관절 고치기</button> : null}
        {own.id === 'flex' && sources?.rigPreview ? <button type="button" className="ws-btn" onClick={() => setPreviewChoice('rig')}>꺾어 보기</button> : null}
        {JOINT_ISSUES.has(own.id) && onOpenStage ? <button type="button" className="ws-btn" onClick={() => onOpenStage('05-joints')}>관절 고치기</button> : null}
        {PAINT_ISSUES.has(own.id) ? <button type="button" className="ws-btn" onClick={() => selectTool('move')}>부위 칠하기</button> : null}
      </div>
    </div>
  }
  const hasHidden = !!part && !!rig && part.cells.some((cell, i) => cell !== null && rig.owners[i] !== part.id)
  const partWarning = part && limbWarnings.find((warning) => issue?.id === `limb-${warning.chain}` || boneIn(warning, part))
  const issueShown = issueOf()
  const wholeIssue = !!issueShown && issue?.part === null
  const picks = onPicture && rig && part && !played && !comparing && !oldPicture && !guideTool && !bodyPopup && zoom > 0
    ? <PicturePicks area={stageRef} width={view.width} zoom={zoom} flip={flip} items={pictureItems} picked={wholeIssue ? null : part.id}
      pointed={hoverPart ?? pointedId} kind="부위" onPick={pickPart} onPoint={setHoverPart}>
      {wholeIssue ? null : <>
        {partWarning ? <p>{limbSwapWords(partWarning, !!bodyStage?.draft && !bodyStage.draft.matchesLatest).text}</p> : null}
        <div className="pp-actions">
          {partWarning ? <button type="button" className="ws-btn" disabled={!!bodyWork.parts?.busy || restoringBlocked || !!bodyStage?.heldWhy}
            onClick={() => swapLimbs(partWarning.chain)}>{limbSwapWords(partWarning, false).action}</button> : null}
          {hasHidden || part.hiddenText ? <button type="button" className="ws-btn" disabled={!!hiddenWhy} title={hiddenWhy ?? undefined}
            onClick={showHiddenTools}>가려진 곳 칠하기</button> : null}
          {rig.repairEndParts?.includes(part.id) ? <button type="button" className="ws-btn"
            onClick={() => act({ type: 'rigRepairEnd', partId: part.id })}>끝점 다시 맞추기</button> : null}
          <button type="button" className="ws-btn" onClick={() => joined(part) ? splitPivot(part.id) : joinPivot(part)}>{joined(part) ? '도는 점 나누기' : '도는 점 합치기'}</button>
        </div>
      </>}
      {issueShown}
      {issueShown ? <button type="button" className="ws-btn ws-btn-quiet" onClick={() => { setIssue(null); setCheckId(null) }}>닫기</button> : null}
    </PicturePicks> : null
  const layerCards = layerWork && layerPicks && active && !played && !comparing && !oldPicture && !drawer.isOpen && zoom > 0
    ? <PicturePicks area={stageRef} width={view.width} zoom={zoom} flip={flip} items={layerPicks.items} picked={active.id} pointed={pointedLayer} kind="레이어"
      onPick={(id) => { setGroupPick(null); setActiveId(id) }} onPoint={setListedLayer}>
      {layerWork.card(active) ?? <div className="pp-actions">
        <button type="button" className="ws-btn" aria-pressed={solo} onClick={() => setSolo(!solo)}>이 레이어만 보기</button>
        <button type="button" className="ws-btn" aria-pressed={tool === 'swap'} onClick={() => selectTool(tool === 'swap' ? 'layer' : 'swap')}>색 바꾸기</button>
        <button type="button" className="ws-btn" onClick={openDrawer}>바꿔 끼우기</button>
        <button type="button" className="ws-btn" disabled={!!layerWork.redrawWhy} title={layerWork.redrawWhy ?? undefined} onClick={() => layerWork.onRedraw(active)}>이 레이어만 다시 그리기 · AI</button>
      </div>}
    </PicturePicks> : null
  return (
    <WorkspaceFrame
      primaryShortcut={!!bodyWork && poseView === 'pose'}
      root={target.root}
      crumbs={[libraryCrumb, { label: view.assetName, onClick: layerPaint && onStage ? () => requestLayerExit(leaveForParent) : undefined,
        disabledWhy: putting ? '처리하는 중' : null },
        ...(layerPaint ? [{ label: view.layers.find(({ id }) => id === LAYER_PAINT_LAYER)?.name ?? view.stageLabel }] : [])]}
      crumbMenus={bodyCommands.length ? [...character?.crumbMenus ?? [], { id: 'parts', label: '부위', menuLabel: '부위', items: bodyCommands,
        note: guideWork?.cutRule ? cutRuleText(guideWork.cutRule.edited, false, guideWork.status === 'confirmed') : undefined }] : character?.crumbMenus}
      side={character?.side}
      editMenu={comparing ? editMenu.map((item) => item.id === 'shortcuts' ? item : { ...item, disabledWhy: '비교 끄기 먼저' }) : editMenu}
      editMenuNote={rig?.structureWhy}
      viewMenu={viewMenu}
      canvasBar={!mapped ? undefined : onJoints ? {
        ...canvasBar, controls: <>{canvasBar.controls}{bar}{jointBar}</>,
        displays: displays.filter(({ id }) => id !== 'marks'), folded: displays.filter(({ id }) => id === 'marks'),
        preview: <><EditorOpacity label="모형 투명도" value={jointOpacity} onChange={setJointOpacity} disabled={!jointModel || comparing} />{canvasBar.preview}</>
      } : layerWork ? { ...canvasBar, controls: <>{canvasBar.controls}{bar}</> } : !onPicture ? canvasBar : {
        ...canvasBar, controls: <>{canvasBar.controls}{bar}</>,
        displays: displays.filter(({ id }) => id === 'colours' || id === 'hidden'),
        folded: [...displays.filter(({ id }) => id !== 'colours' && id !== 'hidden'), ...folded]
      }}
      showCanvasBackground
      task={layerPaint ? '레이어 그림' : character?.task ?? plainStage(view.stageLabel)}
      asset={character?.asset}
      goal={layerPaint ? undefined : character?.goal} map={layerPaint ? undefined : character?.map} todo={layerPaint ? undefined : bodyTodo}
      tasks={layerPaint ? [] : character?.tasks ?? [{ tasks: taskRows.length ? taskRows : [{ id: 'now', label: plainStage(view.stageLabel), status: '지금', current: true }] }]}
      toolWidth={partStage ? 640 : undefined}
      measureTools={character?.measureTools}
      bar={onPicture || onJoints || layerWork ? undefined : bar}
      state={stateText.replace(/^작업본에 저장됨 · (\d+)판 뒤로 고친 것 있음$/, '작업본 저장 · $1판 뒤 수정')}
      stateDetail={character?.state === stateText ? character?.stateDetail : stateText}
      next={nextStep && comparing ? { ...nextStep, disabledWhy: '비교 끄기 먼저' } : nextStep}
      tools={(() => {
        // W82: 아이콘 + 툴팁(이름 · 키). 그리기 · 고르기 · 색 묶음; 시간표가 있으면 색 묶음을 한 단추로 접는다.
        const toolOf = (t: (typeof wsTools)[number]): WorkspaceTool => ({
          id: t.id, icon: TOOL_ICONS[t.id], label: t.label, keyHint: t.key?.toUpperCase(), pressed: !comparing && selectedTool === t.id,
          note: t.hint?.split(' · ').slice(1).join(' · ') || null,
          disabledWhy: comparing ? '비교 끄기 먼저' : putting ? '넣는 중' : t.id === 'part' && partToolWhy ? partToolWhy : guidesChanged && GUIDE_LOCKED_TOOLS.has(t.id as RigTool) ? '울타리를 바꾼 뒤 · 다시 자르기 먼저' : null,
          run: () => selectTool(t.id)
        })
        const group = (ids: readonly string[]): WorkspaceTool[] => wsTools.filter((t) => ids.includes(t.id)).map(toolOf)
        const rigGroup = group(RIG_TOOLS.map(({ id }) => id))
        if (poseView) return <>
          <ToolGroup tools={rigGroup.map((t) => ({ ...t, pressed: !fence.kind && t.pressed,
            label: t.id === 'move' ? '부위 칠하기' : t.label }))} />
          {poseView === 'pose' ? <><ToolSep /><ToolGroup tools={group(['pencil', 'eraser', 'picker', 'select'])} /></> : null}
          {showDesignReference && poseView !== 'joints' ? <DesignReferenceButton control={reference} /> : null}
          {poseView === 'parts' ? <><ToolSep /><ToolGroup tools={(['capsule', 'circle', 'rect'] as const).map((kind) => ({
            id: kind, icon: kind, label: '울타리 ' + GUIDE_SHAPES[kind], pressed: fence.kind === kind,
            disabledWhy: guidesChanged ? GUIDE_LOCK : !part?.placed ? '부위 고르기 먼저' : wsHiddenParts.has(part.id) ? '부위 보이기 먼저' : null,
            run: () => { setNote(null); fence.setKind(kind) }
          }))} /></> : null}
        </>
        const draw = group(['pencil', 'eraser', 'fill', 'picker'])
        const pick = group(['select', 'wand', 'lasso'])
        const colour = [...group(['swap', 'finish']), { id: 'underlay', icon: 'base' as const, label: '밑바탕 색', keyHint: 'U', toggle: useUnderlay,
          note: underlayHelp ?? null, disabledWhy: comparing ? '비교 끄기 먼저' : null, run: toggleUnderlay }]
        return <>
          {rigGroup.length ? <><ToolGroup tools={rigGroup} /><ToolSep /></> : null}
          <ToolGroup tools={draw} />
          {pick.length ? <><ToolSep /><ToolGroup tools={pick} fold label="영역 고르기" /><ToolGroup tools={group(['layer'])} /></> : null}
          <ToolSep />
          <ToolGroup tools={colour} fold label="색 도구" />
          {showDesignReference && <DesignReferenceButton control={reference} />}
        </>
      })()}
      canvas={<div className="ed-canvas-area ws-canvas-area" ref={stageRef}>
        {oldPicture ? <img className="ed-ws-archived px" src={oldPicture} alt={`${canvasVersion}판`}
          style={saved ? { position: 'absolute', inset: 0, width: saved.preview.width * zoom, height: saved.preview.height * zoom } : undefined} />
          : previewComparison && comparison.images ? <EditorComparison view={view} {...comparison.images} target={previewComparison} mode={compareMode} opacity={compareOpacity} />
          : zoom > 0 ? canvasOf() : null}
        {strideOn && stride && zoom > 0 ? <StrideGround work={stride} anchor={pictureCorner} clock={playClock} playing={wsPlaying}
          at={stride.view.frameIds.indexOf(view.frameId)} width={view.width} zoom={zoom} flip={flip} /> : null}
        {!mapped && wsPreview ? <FloatingPreview view={view} cells={composite} /> : null}
        {/* The ground's handles need the room of the small preview. */}
        {mapped && previewChoice === 'game' && !strideOn && !coversPreview ? (oldPicture
          ? oldPictureSize && <PictureAtGameSize src={oldPicture} width={oldPictureSize.width} height={oldPictureSize.height}
            playing={wsPlaying} onPlay={saved && multipleCuts ? () => setWsPlaying(!wsPlaying) : undefined} />
          : <GamePreview view={view} cells={played?.cells ?? composite}
            playing={wsPlaying} onPlay={view.frames.length > 1 && !comparing ? () => setWsPlaying(!wsPlaying) : undefined} />) : null}
        {mapped && !coversPreview && (previewChoice === 'base' || previewChoice === 'rig' || previewChoice === 'design' && (previewComparison || oldPicture)) ? <aside className="ed-ws-preview ed-ws-preview-picture"
          aria-label={previewChoice === 'rig' ? rigPreview : previewChoice === 'design' ? canvasWords.design : canvasWords.basePicture}>
          <header>{previewChoice === 'rig' ? rigPreview : previewChoice === 'design' ? canvasWords.design : base ? canvasWords.base(base.version) : canvasWords.basePicture}</header>
          {(previewChoice === 'rig' ? sources?.rigPreview : previewChoice === 'design' ? reference.picture?.src : base && base.preview)
            ? <img className="px" src={(previewChoice === 'rig' ? sources?.rigPreview : previewChoice === 'design' ? reference.picture?.src : base && base.preview) || undefined} alt="" />
            : <span className="hint">미리 볼 그림 없음</span>}
          {previewChoice === 'rig' && onPicture && sources?.rigPreview ? <p className="hint" title={bodyChecks.find(({ id }) => id === 'flex')?.text}>{flexSheetHint(bodyStage?.body)}</p> : null}
          {previewChoice === 'rig' && !onPicture && finding && <div className="ed-quality">
            {sources?.rigPreview && poseView !== 'joints' && <p>{flexSheetHint(bodyStage?.body)}</p>}
            <QualityFinding check={finding} onReason={bodyWork?.onReason} />
            {!finding.ok && !bodyWork?.onReason && bodyStage?.confirmWhy && <p>{bodyStage.confirmWhy}</p>}
          </div>}
        </aside> : null}
        {picks}{layerCards}
        {character?.bodyDialog}
        {bodyPopup && bodyWork?.parts ? <section className="ws-pop ed-body-pop" role="dialog"
          aria-label={bodyPopup.kind === 'review' ? '부위 검토' : '부위 도구'} data-ws-menu>
          <button className="ws-btn" type="button" onClick={() => setBodyPopup(null)}>닫기</button>
          <PoseParts {...bodyWork.parts} rig={rig ? { bones: rig.joints.flatMap(({ kind, name, from, x, y }) =>
            kind === 'pivot' ? [{ id: name, parent: from, pivot: { x, y } }] : []) } : null} key={bodyPopup.finding ?? bodyPopup.kind} display={bodyPopup.kind} initialFinding={bodyPopup.finding} picked={part?.id ?? null} onPick={setPartId}
            onHover={setHoverPart}
            setMessage={(text) => setNote(text ? { text, refused: false } : null)} />
        </section> : null}
        {sidePanel ? <div data-avoid className="ws-side-pop">{sidePanel}</div> : null}
        {moveTags.length && !comparing ? <HandleTags key={moveTags[0].key} of={moveTags[0].numbers.map(({ value }) => value).join()} tags={moveTags} first={[moveTags[0].key]} disabled={false} /> : null}
        {guideTool && !fence.kind && (!character || bodyWork) && !comparing ? <div className="ed-ws-guide ws-pop">
          {guideProblemCells?.length ? <span role="status">받을 부위 없는 픽셀 {guideProblemCells.length}</span> : null}
          <GuidePanel guides={guides} locked={!guideEnabled || !guides.available || guides.saving} />
        </div> : null}
        {wsChecksOpen && wsProposalOpen ? <div className="ws-pop ws-pop-history ed-ws-proposal" role="dialog" aria-label="픽셀 정리 제안" data-ws-menu>
          <div className="ws-pop-body">{checkPanel(true)}</div>
          <div className="ws-pop-foot"><button type="button" className="ws-btn ws-btn-quiet" onClick={() => setWsProposalOpen(false)}>닫기</button></div>
        </div> : null}
      </div>}
      right={partList ? 'wide' : undefined}
      palette={partList ? partRows : fxPanel || partStage || poseView === 'joints' || (layerWork && tool === 'layer') ? null : layerWork ? <div className="ed-layer-palette">{palettePanel}</div> : palettePanel}
      timeline={saved ? <MotionVersionTimeline key={canvasVersion} version={saved} onSelect={selectSavedCut}
        playing={wsPlaying} onPlaying={setWsPlaying} onPlayFrame={setWsPlayFrame} clock={playClock} />
        : rail ? rail
        : character?.timeline !== undefined ? character.timeline : (poseView || partList ? null
        // A still picture with one shown layer has nothing for the timeline; a hidden one keeps its row to show it again.
        : !layerPaint && !view.timeline && view.layers.length < 2 && view.layers.every((l) => l.visible && !l.locked) ? null
        : <PixelTimeline view={view} activeId={activeId} checked={checked} blockedCuts={blockedCuts} aiCuts={aiCuts}
        gif={view.timeline && !layerPaint && (isMotionStage(target.stageId ?? '') ||
          (!!character && (target.stageId ?? '04-touch') === '04-touch' && view.tags.length > 0))
          && (!comparing || oldVersion) ? { target, hash: oldVersion?.documentHash ?? view.docHash, version: oldVersion?.version } : undefined}
        headAction={<>
          {view.timeline ? <>
            <IconButton icon="onion_prev" label="앞 컷 겹치기" tip="above" toggle={onion && onionCells !== null && !wsPlaying} onClick={() => setOnion(!onion)}
              disabledWhy={onionCells === null ? '첫 컷 · 앞 컷 없음' : null} />
            <IconButton icon="onion_next" label="뒤 컷 겹치기" tip="above" toggle={onionNext && nextCells !== null && !wsPlaying} onClick={() => setOnionNext(!onionNext)}
              disabledWhy={nextCells === null ? '마지막 컷 · 뒤 컷 없음' : null} />
          </> : null}
          {ownLayers ? layerTools.slice(0, 1).map(({ id, icon, label, on, disabledWhy, run }) => <IconButton key={id} icon={icon} label={label} tip="above"
            {...(on !== undefined && { toggle: on })} disabledWhy={disabledWhy} onClick={run} />) : null}
          {ownLayers ? <IconButton icon="drawer" label="부품 서랍" tip="above" toggle={drawer.isOpen} disabledWhy={comparing ? '비교 끄기 먼저' : null} onClick={() => drawer.isOpen ? drawer.close() : openDrawer()} /> : null}
          <IconButton icon="layer_add" label="레이어 더하기" tip="above" onClick={() => act({ type: 'addLayer', kind: 'pixel', name: '새 레이어' })} />
        </>}
        columnsEnd={view.timeline ? <>
          <IconButton icon="frame_add" label="컷 더하기" tip="above" disabledWhy={view.cutsWhy ?? null}
            onClick={() => act({ type: 'addFrame', after: view.frameId })} />
          <IconButton icon="frame_copy" label={copyCut.label} tip="above" disabledWhy={copyCut.disabledWhy} onClick={copyCut.run} />
        </> : null}
        act={act} onNote={(text, refused) => setNote({ text, refused })} onSelectCut={selectCut} onSelectLayer={(id) => {
          if (layerPaint && layers.get(id)?.kind === 'reference') return
          setGroupPick(null)
          setActiveId(id)
        }}
        group={{ id: group?.id ?? null, shut: shutGroups, onSelect: pickGroup,
          onOpen: (id, open) => setShutGroups(new Set(open ? [...shutGroups].filter((shut) => shut !== id) : [...shutGroups, id])),
          editing: across && !split && active ? { rowIds: group ? view.layers.filter(({ groupId }) => groupId === group.id).map(({ id }) => id) : [active.id], cutIds: wideCuts ?? [view.frameId] } : undefined }} onChecked={setChecked}
        canLock={ownLayers}
        naming={namingLayer ? { rowId: namingLayer, undo, done: (name) => {
          setNamingLayer(null)
          if (name) act({ type: 'renameLayer', layerId: namingLayer, name, fresh: true })
        } } : null}
        onLayerMenu={ownLayers ? (id, at) => {
          if (id.startsWith(GROUP_ROW)) pickGroup(id.slice(GROUP_ROW.length))
          else {
            setGroupPick(null)
            setActiveId(id)
          }
          setLayerMenu(at)
        } : undefined}
        canCheck={!comparing && view.timeline && (!!onRedoCuts || !!character?.onRedoCuts || !view.tagsWhy)}
        rowsFor={layerPaint ? (rows) => rows.map((row) => layers.get(row.id)?.kind === 'reference'
          ? { ...row, name: `밑바탕 · ${row.name}`, visible: undefined } : row) : character?.timelineRows} onOtherRowVisible={character?.onRowVisible}
        playing={wsPlaying} onPlaying={setWsPlaying} onPlayFrame={setWsPlayFrame} clock={playClock} tag={wsPlayTag} />)}
      checks={wsChecks}
      checked={character?.checks !== undefined || !!touch?.checks}
      onChecksOpen={setChecksOpen}
      openChecks={character?.openChecks}
      checkDetail={touch && useOwnChecks ? checkPanel() : undefined}
      selectedCheck={onPicture ? issue?.id : chosen ? checkId : wsSpotMark?.id} onCheck={onWsCheck} closeChecksOnPick={onPicture}
      onFixCheck={character?.legacyRig && !comparing ? fixRig : undefined}
      report={mapped && useOwnChecks ? report : null} recheck={recheck}
      checkActions={character?.checkActions ?? (!mapped && recheck ? [{ id: 'recheck', label: '다시 검사', run: recheck.onRun, disabledWhy: recheck.why ?? null }] : [])}
      checkNote={character?.checkNote}
      undo={{ id: 'undo', label: '되돌리기', key: '⌘Z', run: undo, disabledWhy: comparing ? '비교 끄기 먼저' : view.canUndo ? null : '되돌릴 것 없음' }}
      redo={{ id: 'redo', label: '다시 하기', key: '⇧⌘Z', run: redo, disabledWhy: comparing ? '비교 끄기 먼저' : view.canRedo ? null : '다시 할 것 없음' }}
      history={<HistoryPanel rows={view.history} />}
      note={note ? <span className={note.refused ? 'ed-msg-refused' : undefined} title={note.text}>{note.refused ? `거절함 · ${note.text}` : note.text}</span>
        : character?.note ? <span title={character.note}>{character.note}</span> : fence.kind ? '울타리 ' + GUIDE_SHAPES[fence.kind] + ' · 끌어서 그리고 손잡이로 조절' : hint}
      // W81 F2b: the part line (지금 부위 …) is said here, not over the picture.
      info={[partRange?.line && !played ? onPicture ? partRange.line.split(' · ')[0] : partRange.line : null, `${view.width} × ${view.height}`, `${zoom}배`, wsCell ? `픽셀 ${wsCell.x}, ${wsCell.y}` : null,
        savedFrame ? `컷 ${savedFrame.number} · ${savedFrame.ms}ms` : view.timeline && frame ? `컷 ${cutAt + 1} · ${frame.durationMs}ms` : null].filter(Boolean).join(' · ')}
    >
      {layerExitDialog}
      {partPopup === 'range' && partStage ? <div className="ws-dialog ed-part-popup" role="dialog" aria-label="부위 범위">
        <div className="wa-seg" role="group" aria-label="부위 색">
          {([['none', '끔'], ['part', '고른 부위'], ['all', '부위 색 모두 보기']] as const).map(([mode, label]) => (
            <button key={mode} type="button" aria-pressed={rangeMode === mode} onClick={() => setRange(mode)}>{label}</button>
          ))}
        </div>
        <div className="wa-seg" role="group" aria-label={rangeMode === 'all' ? '부위 색 진하기' : '다른 부위 진하기'}>
          <button type="button" disabled={rangeMode === 'none'} aria-pressed={rangeStrength === RANGE_STRENGTH}
            onClick={() => setRangeStrength(RANGE_STRENGTH)}>옅게</button>
          <button type="button" disabled={rangeMode === 'none'} aria-pressed={rangeStrength === 100}
            onClick={() => setRangeStrength(100)}>진하게</button>
        </div>
        {!partList && !bodyWork ? partRows : null}
        <button type="button" className="ws-btn ws-btn-quiet" onClick={() => togglePartPopup(null)}>닫기</button>
      </div> : null}
      {partPopup === 'shapes' && partStage && part ? <div className="ws-dialog ed-part-popup" role="dialog" aria-label="모양">
        <strong>{part.name}</strong>
        <ul className="ed-part-shapes">
          {part.shapes.map((shape) => <li key={shape.id} className="ws-dialog-row">
            <span>{shape.id}{shape.angle ? ` ${shape.angle}` : ''}{shape.id === part.placed?.shapeId ? ' · 이 컷' : ''}{shape.touched ? ' · 손수정' : ''}{shape.usedIn ? ` · ${shape.usedIn}` : ''}</span>
            <button type="button" className="ws-btn" disabled={comparing || !rigActive} onClick={() => act({
              type: 'rigDuplicateShape', shapeId: shape.id, name: shapeCopyName(shape, part.id, part.shapes.map(({ id }) => id))
            })}>복제</button>
            <button type="button" className="ws-btn" disabled={comparing || !rigActive || !!shape.deleteWhy}
              title={shape.deleteWhy ?? undefined} onClick={() => act({ type: 'rigDeleteShape', shapeId: shape.id })}>지우기</button>
          </li>)}
        </ul>
        {rig.ramps.filter(({ name }) => !part.ramps.length || part.ramps.includes(name)).map((ramp) => (
          <fieldset key={ramp.name} className="ed-rig-lock" disabled={comparing || !rigActive}>
            <RampRow ramp={ramp} paintColor={paintColor} act={act} />
          </fieldset>
        ))}
        <button type="button" className="ws-btn ws-btn-quiet" onClick={() => togglePartPopup(null)}>닫기</button>
      </div> : null}
      {partPopup === 'palette' && partStage && !comparing ? <div className="ws-dialog ed-part-popup ed-part-palette" role="dialog" aria-label="팔레트">
        {palettePanel}
        <button type="button" className="ws-btn ws-btn-quiet" onClick={() => togglePartPopup(null)}>닫기</button>
      </div> : null}
      {partPopup === 'turn' && partStage && part ? <div className="ws-dialog ed-part-popup" role="dialog" aria-label="±15° 돌려 보기">
        <TurnRow state={turn} boxW={88} label={part.name} />
        <button type="button" className="ws-btn ws-btn-quiet" onClick={() => togglePartPopup(null)}>닫기</button>
      </div> : null}
      {wsTagEdit ? <TagEditor view={view} editing={wsTagEdit.name} initial={wsTagEdit.draft}
        onClose={() => setWsTagEdit(null)}
        onAppend={() => {
          if (wsTagEdit.name !== null) act({ type: 'appendReturnCuts', name: wsTagEdit.name })
          setWsTagEdit(null)
        }}
        onSave={(draft) => {
          const next = { name: draft.name, from: draft.from, to: draft.to, repeat: draft.loop ? 0 : 1 }
          act(wsTagEdit.name === null ? { type: 'addTag', ...next } : { type: 'editTag', name: wsTagEdit.name, next })
          setWsTagEdit(null)
        }}
        onDelete={() => {
          if (wsTagEdit.name !== null) act({ type: 'deleteTag', name: wsTagEdit.name })
          setWsTagEdit(null)
        }} /> : null}
      {shortcutsOpen ? <ShortcutDialog multipleCuts={multipleCuts} rigLayers={rigLayers} mac={navigator.platform.startsWith('Mac')} onClose={() => setShortcutsOpen(false)} /> : null}
      {layerMenu ? <LayerMenu at={layerMenu} items={group ? groupCommands : layerCommands.filter(({ id }) => id.startsWith('layer-') && id !== 'layer-fx')} close={() => setLayerMenu(null)} /> : null}
      {wsLayerDialog && dialogGroup ? <div className="ws-dialog" role="dialog" aria-label="묶음 이름 바꾸기">
        <form onSubmit={(e) => {
          e.preventDefault()
          const name = wsLayerDialog.name.trim()
          if (name && name !== dialogGroup.name) act({ type: 'renameGroup', groupId: dialogGroup.id, name })
          setWsLayerDialog(null)
        }}>
          <input className="ws-input" aria-label="묶음 이름" autoFocus value={wsLayerDialog.name} onChange={(e) => setWsLayerDialog({ ...wsLayerDialog, name: e.target.value })} />
          <button type="submit" className="ws-btn">저장</button>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setWsLayerDialog(null)}>닫기</button>
        </form>
      </div> : null}
      {wsLayerDialog?.kind === 'part' ? <div className="ws-dialog" role="dialog" aria-label="부품으로 저장">
        <form onSubmit={(e) => {
          e.preventDefault()
          const name = wsLayerDialog.name.trim()
          if (!name) return
          setWsLayerDialog(null)
          void savePart(wsLayerDialog.layerId, name)
        }}>
          <input className="ws-input" aria-label="부품 이름" autoFocus value={wsLayerDialog.name} onChange={(e) => setWsLayerDialog({ ...wsLayerDialog, name: e.target.value })} />
          <button type="submit" className="ws-btn">저장</button>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setWsLayerDialog(null)}>닫기</button>
        </form>
      </div> : null}
      {wsLayerDialog && wsLayerDialog.kind !== 'part' && dialogLayer ? (
        <div className="ws-dialog" role="dialog" aria-label={wsLayerDialog.kind === 'rename' ? '레이어 이름 바꾸기' : '레이어 보기 투명도'}>
          {wsLayerDialog.kind === 'rename' ? (
            <form onSubmit={(e) => {
              e.preventDefault()
              const name = wsLayerDialog.name.trim()
              if (name && name !== dialogLayer.name) act({ type: 'renameLayer', layerId: dialogLayer.id, name })
              setWsLayerDialog(null)
            }}>
              <input className="ws-input" aria-label="레이어 이름" autoFocus value={wsLayerDialog.name}
                onChange={(e) => setWsLayerDialog({ ...wsLayerDialog, name: e.target.value })} />
              <button type="submit" className="ws-btn">저장</button>
              <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setWsLayerDialog(null)}>닫기</button>
            </form>
          ) : (
            <div className="ws-dialog-row">
              <span>{dialogLayer.name}</span>
              <EditorOpacity label="보기 투명도" value={layerOpacity.of(dialogLayer)} onChange={(next) => layerOpacity.set(dialogLayer, next)} />
              <span className="ws-bar-note">보기만 옅게 · 결과 그림은 그대로</span>
              <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setWsLayerDialog(null)}>닫기</button>
            </div>
          )}
        </div>
      ) : null}
      {pop ? (
        <CursorPop at={pop} label={pop.kind === 'palette' ? '마우스 옆 팔레트' : '마우스 옆 도구'} onClose={() => setPop(null)}>
          {pop.kind === 'palette' ? (
            <PalettePop palette={view.palette} color={paintColor} onPick={(hex) => { setColor(hex); setPalNote({ kind: 'none' }); setPop(null) }} />
          ) : (
            <ToolPop tools={TOOLS} tool={tool} onPick={(id) => { const t = TOOLS.find((x) => x.id === id); if (t) selectTool(t.id); setPop(null) }} />
          )}
        </CursorPop>
      ) : null}
    </WorkspaceFrame>
  )
}

export function ToggleButton(o: { label: string; shortLabel?: string; on: boolean; w?: number; set: () => void; disabledWhy?: string; offWord?: string }): React.JSX.Element {
  const disabled = o.disabledWhy !== undefined
  const status = disabled ? (o.offWord ?? '판 없음') : o.on ? '켬' : '끔'
  return (
    <button
      type="button"
      aria-pressed={o.on}
      aria-label={o.shortLabel ? `${o.label} ${status}` : undefined}
      disabled={disabled}
      title={o.disabledWhy}
      className="ed-toggle"
      style={{ width: o.w, background: o.on ? '#404040' : 'transparent', color: o.on ? '#ffffff' : disabled ? '#8f8f8f' : '#a3a3a3' }}
      onClick={o.set}
    >
      {o.shortLabel ?? o.label} <span style={{ color: o.on ? '#ffffff' : '#8f8f8f' }}>{status}</span>
    </button>
  )
}

// 2판 2-7: every editor is called 「편집기」; a screen with its own job (모형 맞추기) passes its own title.
// W70d 33: an editor opened from somewhere other than the library passes the way it came (`crumbs`) instead of 「라이브러리」.
export function EditorHeader({ name, stage, title, onBack, crumbs, children }: { name: string; stage: string; title?: string; onBack: () => void; crumbs?: Crumb[]; children?: React.ReactNode }): React.JSX.Element {
  return (
    <header className="top">
      <img src={icon} alt="" width={24} height={24} />
      <span className="brand">aixel</span>
      {(crumbs ?? [{ label: '라이브러리', onClick: onBack }]).map((crumb, i) => (
        <span key={`${crumb.label}-${i}`} className="crumb-wrap">
          <span className="crumb-sep">/</span>
          {crumb.onClick ? <button type="button" className="ed-crumb-link" onClick={crumb.onClick} disabled={!!crumb.disabledWhy} title={crumb.disabledWhy ?? undefined}>{crumb.label}</button> : <span className="ed-crumb-dim">{crumb.label}</span>}
        </span>
      ))}
      <span className="crumb-sep">/</span>
      <span className="ed-crumb-dim">{name}</span>
      <span className="crumb-sep">/</span>
      <h1 className="ed-title">{title ?? (stage ? `${stage} · 편집기` : '편집기')}</h1>
      <div className="ed-head-right">{children}</div>
    </header>
  )
}
