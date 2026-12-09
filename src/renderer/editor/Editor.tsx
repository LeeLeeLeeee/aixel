import type { RigMotionIssueCell } from '../../shared/motions'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  cellAt,
  clearOutside,
  clearRect,
  colorsOutside,
  copyRect,
  fillRect,
  flipRect,
  floodFill,
  linePoints,
  moveRect,
  nearestColor,
  pasteEdits,
  rectFromCorners,
  replaceColor,
  strokeEdits,
  underlayColors,
  withEdits,
  type CellEdit,
  type Clip,
  type Grid,
  type ColorSource,
  type PaintColor,
  type Point,
  type Rect
} from '../../core/methods/pixel/tools'
import type { EditorAction, EditorLayer, EditorResult, EditorRig, EditorTarget, EditorView } from '../../shared/editor'
import { jointLabel } from '../../core/methods/pixel/rigNames'
import { DitherPanel } from './DitherDialog'
import { FinishPanel, type EffectPreview } from './FinishDialog'
import { RigPanel } from './RigPanel'
import { JointBones, jointIndexAt, RigHandles } from './RigHandles'
import { RigLayers } from './RigLayers'
import { TurnRow, useTurnPreview } from './TurnPreview'
import icon from '../assets/icon-64.png'
import { Canvas, typesText, type CanvasPreview, type Look } from './Canvas'
import { EditorRun, MotionEditorRun } from './EditorRun'
import { compositeCells, colorSeenAt, effectLayerCells, gridOf } from './paint'
import { HistoryPanel, LayersPanel, OneXPreview, PalettePanel, type PaletteNote } from './Panels'
import { CursorPop, PalettePop, RegionBar, ToolPop, type RegionAction } from './QuickPanels'
import { CheckPanel, checkWords, numbered, OthersRow, useOtherCharacters, useTouchStage } from './StagePanels'
import { wordJosa } from '../../shared/korean'
import { turnCheck } from '../stage/CheckSettings'
import { rowOffKey, settingByKey } from '../../shared/checkSettings'
import { index as cutIndexOf, playRange, Timeline } from './Timeline'
import { useAssetRuns } from '../common/TopBar'
import { isEnded, stageRun, workerLabel } from '../stage/words'
import './editor.css'

type Tool = 'pencil' | 'eraser' | 'picker' | 'fill' | 'swap' | 'select' | RigTool
type RigTool = 'part' | 'anchor' | 'pivot' | 'move' | 'joint'
type Drawer = 'timeline' | 'preview' | 'history' | 'checks' | null
const seenUnderlays = new Set<string>()

/** Part tools, shown only for an asset that moves by parts; which ones depends on the stage. */
const RIG_TOOLS: { id: RigTool; label: string; d: string; hint: string; stages: EditorRig['stage'][] }[] = [
  { id: 'part', label: '부위 고르기', d: 'M4 3 L15 10 L10 11 L7.5 16 Z', hint: '부위 고르기 · 누른 칸을 보이는 부위를 고름', stages: ['joints', 'parts', 'directions', 'motion', 'other'] },
  { id: 'joint', label: '관절', d: 'M5 15 L10 10 L15 5 M10 10 m-2 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0', hint: '관절 · 관절 점 가까이를 눌러 새 자리로 끌어 놓음', stages: ['joints'] },
  { id: 'anchor', label: '붙는 점', d: 'M10 3 V17 M3 10 H17 M10 10 m-2.5 0 a2.5 2.5 0 1 0 5 0 a2.5 2.5 0 1 0 -5 0', hint: '붙는 점 · 누른 칸이 고른 부위가 부모에 붙는 자리가 됨', stages: ['parts'] },
  { id: 'pivot', label: '도는 점', d: 'M4 4 H16 V16 H4 Z M10 7 V13 M7 10 H13', hint: '도는 점 · 누른 칸이 고른 부위가 도는 자리가 됨', stages: ['parts'] },
  { id: 'move', label: '칸 옮기기', d: 'M3 3 H8 V8 H3 Z M12 12 H17 V17 H12 Z M8 8 L12 12 M12 9 V12 H9', hint: '칸 옮기기 · 끈 칸을 고른 부위로 넘김, 합친 그림은 그대로', stages: ['parts'] }
]

const TOOLS: { id: Tool | 'finish'; label: string; key: string; d: string; hint: string }[] = [
  { id: 'pencil', label: '연필', key: 'b', d: 'M3 17 L4 13 L13.5 3.5 L16.5 6.5 L7 16 Z M11.5 5.5 L14.5 8.5', hint: '연필 (B) · 한 칸씩, 끌면 한 칸 굵기 선' },
  { id: 'eraser', label: '지우개', key: 'e', d: 'M8.5 16 L3.5 11 L11 3.5 L16.5 9 L9.5 16 Z M7 7.5 L12.5 13 M9.5 16 H17', hint: '지우개 (E) · 칸을 투명하게' },
  { id: 'picker', label: '스포이트', key: 'i', d: 'M13 3 L17 7 L15 9 L11 5 Z M12.5 6.5 L5 14 L4 16 L6 15 L13.5 7.5', hint: '스포이트 (I) · 보이는 색을 집음, 팔레트 밖 색은 거절' },
  {
    id: 'fill',
    label: '채우기',
    key: 'g',
    d: 'M9 3.5 L15.5 10 L9.5 16 L3.5 10 L8 5.5 M3.5 10 H15.5 M17 12.5 C18 14 18 15.5 17 15.5 C16 15.5 16 14 17 12.5',
    hint: '채우기 (G) · 이어진 같은 색 칸을 칠함, 선택이 있으면 그 안만'
  },
  { id: 'swap', label: '색 바꾸기', key: 'r', d: 'M3 3 H9 V9 H3 Z M11 11 H17 V17 H11 Z M12 5 H15 V8.5 M13.5 7 L15 8.5 L16.5 7', hint: '색 바꾸기 (R) · 칸에 마우스를 올리면 함께 바뀔 칸이 밝게 보입니다. 사각형으로 고른 곳이 있으면 그 안만 바뀝니다' },
  {
    id: 'select',
    label: '사각형 선택',
    key: 'm',
    d: 'M3.5 4.5 H6 M8.5 4.5 H11.5 M14 4.5 H16.5 V7 M16.5 9 V11 M16.5 13 V15.5 H14 M11.5 15.5 H8.5 M6 15.5 H3.5 V13 M3.5 11 V9 M3.5 7 V4.5',
    hint: '사각형 선택 (M) · 영역 안을 끌면 옮김, 화살표로 한 칸씩, 영역 옆 줄에 복사·뒤집기·채우기, Esc 풀기'
  },
  { id: 'finish', label: '외곽선 그리기', key: '', d: 'M4 4 H16 V16 H4 Z M7 7 H13 V13 H7 Z', hint: '외곽선 그리기 · 외곽선, 그늘색, 안티에일리어싱' }
]

/** M13a: keys that open the small windows by the mouse. They stay clear of the tool keys above, , . and Space. */
const POP_KEYS: Record<string, 'palette' | 'tools'> = { p: 'palette', t: 'tools' }
const POP_HINT = 'P 팔레트, T 도구'
/** 24번: the first editor opened on this computer says once what P and T do. */
const POP_INTRO_KEY = 'aixel.editor.popKeysIntro'

const ARROWS: Record<string, [number, number]> = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }

interface Note {
  text: string
  refused: boolean
  /** M19: 되돌리기 beside the note (a check just turned off). */
  undo?: () => void
}

function firstEditable(view: EditorView): string | null {
  return [...view.layers].reverse().find((l) => l.lockedWhy === null)?.id ?? null
}

const CANVAS_TOP = 44

function fitZoom(width: number, height: number, box: HTMLElement, inset: number): number {
  const z = Math.floor(Math.min((box.clientWidth - 48) / width, (box.clientHeight - CANVAS_TOP - inset - 48) / height))
  return Math.max(1, Math.min(32, z))
}

/** `onStage` opens the stage screen (확정은 거기서); null for an asset without stages, which confirms here. */
function cellKey(c: { x: number; y: number }): string {
  return `${c.x},${c.y}`
}

export function Editor({
  target,
  onBack,
  onStage,
  onRedoCuts,
  issueCell,
  frameId
}: {
  target: EditorTarget
  onBack: () => void
  onStage: (() => void) | null
  /** 「고른 컷만 다시 요청」: the motion stage screen takes the checked cut IDs. Left out: the button is off with its reason. */
  onRedoCuts?: (frameIds: string[]) => void
  issueCell?: RigMotionIssueCell
  frameId?: string
}): React.JSX.Element {
  const [view, setView] = useState<EditorView | null>(null)
  const [openError, setOpenError] = useState<string | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  const [tool, setTool] = useState<Tool>('pencil')
  const [dither, setDither] = useState<{
    layerId: string
    partId: string | null
    grid: Grid
    rect: Rect
    editable?: (x: number, y: number) => boolean
    apply: (edits: CellEdit[]) => boolean
  } | null>(null)
  const [finishOpen, setFinishOpen] = useState(false)
  /** U4: what an open effect panel would change, drawn on the picture before anything changes. */
  const [fxPreview, setFxPreview] = useState<EffectPreview | null>(null)
  const currentFrameId = useRef<string | null>(null)
  /** U4-1: the one drawer open over the bottom of the canvas; all folded when the editor opens. */
  const [drawer, setDrawer] = useState<Drawer>(null)
  const [drawerH, setDrawerH] = useState(0)
  const drawerRef = useRef<HTMLDivElement>(null)
  /** M18b: the place in the play range of the cut the bottom bar's 「재생」 shows on the canvas, or null when stopped. */
  const [playAt, setPlayAt] = useState<number | null>(null)
  /** M18b 「그 칸 보기」: the check whose cells the canvas was last brought to, and the area it scrolled to. */
  const [spot, setSpot] = useState<{ checkId: string; area: Rect; key: number } | null>(null)
  /** U4-4: the cell under the mouse while 색 바꾸기 is the tool. */
  const [swapAt, setSwapAt] = useState<Point | null>(null)
  /** 24번: P and T told once, over the picture, on the first editor opened on this computer. */
  const [popIntro, setPopIntro] = useState(false)
  const [color, setColor] = useState<string | null>(null)
  const [underlayHeld, setUnderlayHeld] = useState(false)
  const [underlayToggle, setUnderlayToggle] = useState(false)
  const [underlayView, setUnderlayView] = useState(false)
  const [highlightedUnderlay, setHighlightedUnderlay] = useState<{ layerId: string; frameId: string } | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [look, setLook] = useState<Look>('plain')
  const [flip, setFlip] = useState(false)
  const [grid, setGrid] = useState(true)
  const [compare, setCompare] = useState(false)
  const [hiddenView, setHiddenView] = useState(false)
  const [onion, setOnion] = useState(false)
  /** M5 rig: the chosen part, the 「어느 부위 칸인지 보기」 and 「앵커 보기」 toggles, the joint being dragged. */
  const [partId, setPartId] = useState<string | null>(null)
  const [boneId, setBoneId] = useState<string | null>(null)
  const [ownerView, setOwnerView] = useState(false)
  const [pointView, setPointView] = useState(true)
  const [orderScope, setOrderScope] = useState<'frame' | 'all'>('frame')
  const [jointDrag, setJointDrag] = useState<{ kind: 'pivot' | 'end' | 'tip'; name: string; x: number; y: number } | null>(null)
  const moving = useRef<Map<string, { x: number; y: number }>>(new Map())
  /** True from a press that stopped the play until its pointer comes up, so the whole press only stops it. */
  const stopPress = useRef(false)
  /** The key that stopped the play; its held-down repeats do nothing until it comes up or another key is pressed. */
  const stopKey = useRef<string | null>(null)
  /** Cuts ticked on the timeline for 「고른 컷만 다시 요청」. */
  const [checked, setChecked] = useState<string[]>([])
  const [fittedZoom, setFittedZoom] = useState(0)
  const [manualZoom, setManualZoom] = useState<number | null>(null)
  const autoFit = manualZoom === null
  const zoom = manualZoom ?? fittedZoom
  const [selection, setSelection] = useState<Rect | null>(null)
  const [clip, setClip] = useState<Clip | null>(null)
  /** M13a: the palette or tool window open by the mouse, at the pointer's screen place when it opened. */
  const [pop, setPop] = useState<{ kind: 'palette' | 'tools'; x: number; y: number } | null>(null)
  const pointer = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  /** The picture cell under the pointer (⌘V pastes there), or null when the pointer is off the picture. */
  const hover = useRef<Point | null>(null)
  /** M13a: dragging the selected area: where the drag started and the area it started from. */
  /** `frameId`, `layerId`, `partId`: what the drag started on; a drag let go on another cut, layer or part moves nothing. */
  const [areaDrag, setAreaDrag] = useState<{ start: Point; from: Rect; dx: number; dy: number; frameId: string; layerId: string | null; partId: string | null } | null>(null)
  const [selecting, setSelecting] = useState(false)
  const [palNote, setPalNote] = useState<PaletteNote>({ kind: 'none' })
  /** The stroke being drawn, shown before it is saved. */
  const [live, setLive] = useState<{ layerId: string; cells: CellEdit[] } | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  /**
   * The drag in progress. A pencil or eraser stroke keeps the layer and cells it started on: its `before`
   * values come from what the person saw, so a cell the AI changes mid-stroke is refused, not overwritten.
   */
  const stroke = useRef<{ samples: Point[]; start: Point; layer?: EditorLayer; paint?: PaintColor; colors?: Map<string, string | null | undefined>; draw?: 'pencil' | 'eraser'; frameId?: string } | null>(null)
  const queue = useRef<Promise<void>>(Promise.resolve())
  // M19: bumped after a check is turned off or back on, so the check list is read again.
  const [checksRevision, setChecksRevision] = useState(0)
  const [checkBusy, setCheckBusy] = useState(false)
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

  const accept = useCallback((result: EditorResult) => {
    if (result.view) {
      if (currentFrameId.current !== result.view.frameId) closeEffects()
      currentFrameId.current = result.view.frameId
      setView(result.view)
    }
    if (!result.ok) setNote({ text: result.error, refused: true })
    else if (result.message) setNote({ text: result.message, refused: false })
  }, [closeEffects])

  useEffect(() => {
    let closed = false
    let highlightTimer: number | undefined
    void window.aixelEditor.openEditor(target).then((result) => {
      if (closed) return
      if (!result.ok && !result.view) setOpenError(result.error)
      accept(result)
      const opened = result.view
      if (!opened) return
      setTool(opened.rig?.stage === 'joints' ? 'joint' : opened.rig?.stage === 'parts' ? 'part' : 'pencil')
      if (!localStorage.getItem(POP_INTRO_KEY)) {
        localStorage.setItem(POP_INTRO_KEY, '1')
        setPopIntro(true)
      }
      const underlay = opened.layers.findLast((layer) =>
        layer.kind === 'reference' && layer.visible && (layer.referenceFrameId === undefined || layer.referenceFrameId === opened.frameId)
        && (layer.name === 'AI 결과' || layer.name.startsWith('AI 결과 · 실행 ')
          || (layer.name.startsWith('밑바탕 · ') && layer.name.includes(' · 실행 '))))
      if (!underlay || seenUnderlays.has(underlay.id)) return
      seenUnderlays.add(underlay.id)
      setHighlightedUnderlay({ layerId: underlay.id, frameId: opened.frameId })
      highlightTimer = window.setTimeout(() => setHighlightedUnderlay(null), 5000)
    })
    const off = window.aixelEditor.onEditorChanged(accept)
    return () => {
      closed = true
      window.clearTimeout(highlightTimer)
      off()
      void window.aixelEditor.editorClose()
    }
  }, [target, accept])

  const width = view?.width
  const height = view?.height
  useLayoutEffect(() => {
    const area = stageRef.current
    const panel = drawerRef.current
    if (!area || !panel || !width || !height) return
    const update = (): void => {
      const inset = drawer ? panel.offsetHeight : 0
      setDrawerH(inset)
      if (autoFit) setFittedZoom(fitZoom(width, height, area, inset))
    }
    update()
    if (!drawer && !autoFit) return
    const watch = new ResizeObserver(update)
    if (drawer) watch.observe(panel)
    if (autoFit) watch.observe(area)
    return () => watch.disconnect()
  }, [width, height, drawer, autoFit])
  // Pick the front-most layer that can be drawn and the first palette colour.
  useEffect(() => {
    if (!view) return
    // On the rig screen the rig layer comes first; plain and fx layers of the same picture may be chosen after.
    if (!activeId || !view.layers.some((l) => l.id === activeId)) setActiveId(view.rig ? view.rig.layerId : firstEditable(view))
    if (view.rig && !view.rig.parts.some((p) => p.id === partId)) setPartId(view.rig.parts[0]?.id ?? null)
    if (color === null) setColor(view.palette[0] ?? null)
  }, [view, activeId, color, partId])
  // A ticked cut that was deleted (or undone away) is no longer ticked.
  useEffect(() => {
    if (!view) return
    setChecked((ids) => (ids.every((id) => view.frames.some((f) => f.id === id)) ? ids : ids.filter((id) => view.frames.some((f) => f.id === id))))
  }, [view])

  const layers = useMemo(() => new Map((view?.layers ?? []).map((l) => [l.id, l])), [view])
  const composite = useMemo(() => (view ? compositeCells(view, layers) : []), [view, layers])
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
    for (let y = view.height - 1; y >= 0; y--) {
      for (let x = 0; x < view.width; x++) if (composite[y * view.width + x]) return y + 1
    }
    return null
  }, [view, composite])
  const checks = numbered(touch)
  const chosen = checks.find((c) => c.check.id === checkId) ?? null
  // M18b: the bottom bar plays the same cuts the timeline's 1× preview would, on the canvas itself.
  const range = useMemo(() => (view ? playRange(view) : null), [view])
  const played = playAt !== null && range ? (range.frames[playAt % range.frames.length] ?? null) : null
  useEffect(() => {
    if (playAt === null || !range || range.frames.length === 0) return
    const last = playAt % range.frames.length === range.frames.length - 1
    const timer = setTimeout(() => setPlayAt(last && range.once ? null : (playAt + 1) % range.frames.length), range.frames[playAt % range.frames.length].durationMs)
    return () => clearTimeout(timer)
  }, [playAt, range])
  // Moving to another cut (‹ ›, the timeline) stops the play.
  const editingCut = view?.frameId
  useEffect(() => setPlayAt(null), [editingCut])
  const proposal = proposalId ? (touch?.proposals.find((p) => p.id === proposalId) ?? null) : null
  // Found by place, not by index: the 04 list drops a cell once it is taken.
  const proposalLeft = proposal ? proposal.cells.filter((c) => !skipped.has(cellKey(c)) && !taken.has(cellKey(c))) : []
  const proposalCell = proposalLeft[0] ?? null
  const marks = (() => {
    // A picked check or proposal marks its cells only while the checks drawer is open (U4-1).
    if (proposal && drawer === 'checks') {
      return proposalLeft.map((c, i) => ({ cell: { x: c.x, y: c.y }, label: i === 0 ? `제안 · 남은 ${proposalLeft.length}칸` : null }))
    }
    if (issueCell && issueCell.frameId === view?.frameId) {
      return [{ cell: issueCell, label: `검사 칸 (${issueCell.x}, ${issueCell.y})` }]
    }
    if (!chosen || drawer !== 'checks') return []
    return chosen.check.cells.map((cell, i) => ({ cell, label: i === 0 ? `${chosen.n} ${chosen.check.label}` : null }))
  })()
  const touchRun = touch ? stageRun(touch, runs) : null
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
  const rig = view?.rig ?? null
  const part = rig?.parts.find((p) => p.id === partId) ?? null
  /** The rig layer is the one being edited (not a plain or fx layer of the same picture). */
  const rigActive = rig !== null && activeId === rig.layerId
  const finishInput = useMemo(() => {
    if (!finishOpen || !view || !active) return null
    const grid = rigActive && part ? { width: view.width, height: view.height, cells: part.cells } : gridOf(view, active)
    const otherParts = rigActive && rig && part ? rig.owners.map((id) => id !== null && id !== part.id) : undefined
    return { grid, otherParts }
  }, [view, active, part, rig, rigActive, finishOpen])
  const fxLayer = dither ? layers.get(dither.layerId) ?? null : active
  const fxPart = dither ? rig?.parts.find((p) => p.id === dither.partId) ?? null : rigActive ? part : null
  const preview = dither || finishOpen ? fxPreview : null
  const resultEdits = preview?.mode === 'result' ? preview.edits : null
  const shown = useMemo(() => {
    if (!view) return layers
    if (resultEdits && fxLayer) {
      const cells = effectLayerCells(view, fxLayer, fxPart, resultEdits)
      return new Map(layers).set(fxLayer.id, { ...fxLayer, cells })
    }
    const layer = live ? layers.get(live.layerId) : undefined
    if (!live || !layer) return layers
    return new Map(layers).set(layer.id, { ...layer, cells: withEdits(gridOf(view, layer), live.cells).cells })
  }, [view, layers, live, fxLayer, fxPart, resultEdits])
  /** A hidden rig layer hides its marks too: points and the part focus are drawn over the canvas, not in the layer. */
  const rigHiddenWhy = rig && layers.get(rig.layerId)?.visible === false ? '리그 레이어를 숨겨 그리지 않습니다' : null
  const focus = useMemo(() => {
    if (!view || !rig || !part || !rigActive || rigHiddenWhy || (!hiddenView && !ownerView)) return null
    const partCells = resultEdits && fxPart === part
      ? withEdits({ width: view.width, height: view.height, cells: part.cells }, resultEdits).cells
      : part.cells
    if (hiddenView) return { cells: partCells, label: `가려진 곳 보기 · ${part.name}만 진하게, 다른 부위는 흐리게` }
    const cells = resultEdits ? compositeCells(view, shown) : composite
    return {
      cells: cells.map((c, i) => (rig.owners[i] === part.id || (rig.owners[i] === null && partCells[i] !== null) ? c : null)),
      label: `부위 칸 보기 · ${part.name}의 칸만 진하게`
    }
  }, [view, rig, part, rigActive, rigHiddenWhy, hiddenView, ownerView, resultEdits, fxPart, shown, composite])
  const turn = useTurnPreview(target, part?.id ?? null, part?.name ?? null, `${view?.docHash}:${view?.frameId}`, rig ? rig.turnWhy : '부위 리그가 없습니다')
  /** The chosen colour counts only while it is in the palette (an undo can take a colour away). */
  const paintColor = view && color && view.palette.includes(color) ? color : null
  const references = view ? view.drawOrder.flatMap((id) => {
    const layer = layers.get(id)
    return layer?.kind === 'reference' && layer.visible && (layer.referenceFrameId === undefined || layer.referenceFrameId === view.frameId)
      ? [gridOf(view, layer)] : []
  }) : []
  const useUnderlay = underlayHeld || underlayToggle
  const underlaySource = view && references.length ? underlayColors(references, view.palette) : null
  const otherUnderlay = underlaySource ? undefined : view?.layers.findLast((layer) =>
    layer.kind === 'reference' && layer.visible && layer.referenceFrameId !== undefined && layer.referenceFrameId !== view.frameId)
  const otherCut = view?.frames.findIndex(({ id }) => id === otherUnderlay?.referenceFrameId) ?? -1
  const scopeNote = !otherUnderlay ? null : otherCut === -1 ? '밑바탕을 받은 컷이 지워졌습니다' : `컷 ${otherCut + 1}의 밑바탕입니다`
  const missingUnderlay = scopeNote ?? '밑바탕이 없습니다'
  const underlayHelp = underlaySource ? '켜고 따라 칠하기' : scopeNote
  const showUnderlay = underlayView && !!underlaySource && !compare
  const colorSource: ColorSource = useUnderlay ? underlaySource ?? (() => undefined) : () => paintColor ?? undefined
  /** U4-4: with 색 바꾸기 chosen, the cells a click under the mouse would change, shown before the click. */
  const swapView = (() => {
    if (tool !== 'swap' || !swapAt || !view || compare || finishOpen || dither) return null
    if (!active || active.kind === 'rig-part' || active.lockedWhy || !active.visible) return null
    const g = gridOf(view, active)
    const from = cellAt(g, swapAt.x, swapAt.y)
    if (from === null) return null
    return { from, edits: replaceColor(g, from, colorSource, selection ?? undefined) }
  })()
  const requirePaint = (): boolean => {
    if (useUnderlay && !underlaySource) {
      setNote({ text: missingUnderlay, refused: true })
      return false
    }
    if (!useUnderlay && !paintColor) {
      setNote({ text: '칠할 색을 팔레트에서 골라 주세요', refused: true })
      return false
    }
    return true
  }

  /** Sends one action. Calls run one after another; the draft answer replaces the optimistic picture. */
  const send = useCallback(
    (call: () => Promise<EditorResult>) => {
      queue.current = queue.current.then(async () => accept(await call()))
    },
    [accept]
  )
  const act = useCallback((action: EditorAction) => {
    if (((action.type === 'selectFrame' || action.type === 'moveFrame') && action.frameId !== currentFrameId.current) ||
        action.type === 'addFrame' || action.type === 'duplicateFrame' || action.type === 'deleteFrame') closeEffects()
    send(() => window.aixelEditor.editorAct(target, action))
  }, [send, target, closeEffects])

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
  }, [act, frameId, issueCell, view])

  /** Saves the cells as one edit bundle on the given cut; the picture changes at once only when that cut is on screen. */
  const applyCells = (layer: EditorLayer, cells: CellEdit[], frameId?: string, reason?: string, dither?: true): void => {
    if (!view || cells.length === 0) return
    const cut = frameId ?? view.frameId
    if (cut === view.frameId) {
      const next = withEdits(gridOf(view, layers.get(layer.id) ?? layer), cells)
      setView({ ...view, layers: view.layers.map((l) => (l.id === layer.id ? { ...l, cells: next.cells } : l)) })
    }
    act({ type: 'cells', layerId: layer.id, cells, frameId: cut, reason, dither })
  }

  const drawable = (): EditorLayer | null => {
    if (!active) {
      setNote({ text: '그릴 레이어가 없습니다. 레이어를 하나 만들어 주세요', refused: true })
      return null
    }
    if (active.lockedWhy) {
      setNote({ text: active.lockedWhy, refused: true })
      return null
    }
    if (active.kind === 'rig-part') {
      setNote({ text: '부위 모양은 연필, 지우개, 외곽선 그리기로 고칩니다', refused: true })
      return null
    }
    return active
  }

  /** Pencil or eraser on the rig layer: the cells go to the chosen part's shape in this cut, in shape coordinates. */
  const paintPart = (samples: Point[], paint: PaintColor): void => {
    if (!view || !part) return setNote({ text: '고칠 부위를 먼저 고르세요', refused: true })
    const placed = part.placed
    if (!placed) return setNote({ text: `이 컷에 ${part.name}가 없습니다`, refused: true })
    const edits = strokeEdits({ width: view.width, height: view.height, cells: part.cells }, samples, paint, { dither: part.dither })
    if (edits.length === 0) return
    act({ type: 'rigPaint', shapeId: placed.shapeId, cells: edits.map((c) => ({ x: c.x - placed.x, y: c.y - placed.y, before: c.before, after: c.after })) })
  }

  const finishBlocker = compare ? '전후 비교를 끄고 외곽선을 그려 주세요'
    : !active ? '그릴 레이어를 먼저 골라 주세요'
    : active.lockedWhy ?? (!active.visible ? '숨겨진 레이어입니다'
      : rigActive && rig?.stage !== 'motion' ? '기준 그림의 외곽선은 손질 단계에서 그려 주세요'
      : rigActive && !part?.placed ? '이 컷에서 그릴 부위를 골라 주세요' : null)

  const selectTool = (id: Tool | 'finish'): void => {
    if (id !== 'finish') return setTool(id)
    if (finishBlocker) return setNote({ text: finishBlocker, refused: true })
    setFinishOpen(true)
  }

  const applyFinish = (edits: CellEdit[]): void => {
    setFinishOpen(false)
    if (!view || !active || finishBlocker) return
    const placed = rigActive ? part?.placed : null
    if (placed) {
      act({ type: 'rigPaint', finish: true, shapeId: placed.shapeId, cells: edits.map((c) => ({ ...c, x: c.x - placed.x, y: c.y - placed.y })) })
      return
    }
    applyCells(active, edits, view.frameId, `외곽선 그리기 · ${edits.length}칸`)
  }

  /**
   * M13a. What an area action changes: the chosen layer, or on the rig layer the chosen part's shape in this cut,
   * so only that part's cells change. Null (with the reason shown) when nothing may be changed.
   */
  const region = (): { grid: Grid; apply: (edits: CellEdit[], dither?: true) => boolean } | null => {
    if (!view) return null
    if (active?.kind !== 'rig-part') {
      const layer = drawable()
      return layer ? { grid: gridOf(view, layer), apply: (edits, dither) => (applyCells(layer, edits, undefined, dither ? '섞기' : undefined, dither), true) } : null
    }
    const refuse = (text: string): null => {
      setNote({ text, refused: true })
      return null
    }
    if (active.lockedWhy) return refuse(active.lockedWhy)
    if (!part) return refuse('고칠 부위를 먼저 고르세요')
    const placed = part.placed
    if (!placed) return refuse(`이 컷에 ${part.name}가 없습니다`)
    // 리뷰 중간 1: the shape's own picture (not its painted cells, which a cut empties) is what the part may hold. An
    // action reaching past it is refused whole: dropping those cells would erase what moved out.
    const x0 = Math.max(0, placed.x)
    const y0 = Math.max(0, placed.y)
    const x1 = Math.min(view.width, placed.x + placed.width) - 1
    const y1 = Math.min(view.height, placed.y + placed.height) - 1
    return {
      grid: { width: view.width, height: view.height, cells: part.cells },
      apply: (edits, dither) => {
        const off = edits.filter((c) => c.x < x0 || c.x > x1 || c.y < y0 || c.y > y1).length
        if (off > 0) {
          setNote({ text: `${part.name} 모양 그림(${placed.width}×${placed.height}칸) 밖으로 ${off}칸이 나가 아무것도 바꾸지 않았습니다. 모양 그림 안에서 옮기거나 붙여 주세요`, refused: true })
          return false
        }
        act({ type: 'rigPaint', shapeId: placed.shapeId, dither, cells: edits.map((c) => ({ x: c.x - placed.x, y: c.y - placed.y, before: c.before, after: c.after })) })
        return true
      }
    }
  }

  const openDither = (): void => {
    if (compare || !selection) return
    if (active && !active.visible) return setNote({ text: '숨겨진 레이어입니다', refused: true })
    const r = region()
    if (!r || !active) return
    const editable = rigActive && rig?.stage === 'parts'
      ? (x: number, y: number) => rig.owners[y * r.grid.width + x] !== part?.id
      : undefined
    setDither({ layerId: active.id, partId: rigActive ? part?.id ?? null : null, grid: r.grid, rect: selection, editable, apply: (edits) => r.apply(edits, true) })
  }

  /** Runs one area action on the selection as one edit (one history row, one undo). */
  const onArea = (make: (grid: Grid, rect: Rect) => CellEdit[], empty: string, done: (n: number) => string): void => {
    if (!selection) return setNote({ text: '먼저 사각형 선택(M)으로 영역을 고르세요', refused: false })
    const r = region()
    if (!r) return
    const edits = make(r.grid, selection)
    if (edits.length === 0) return setNote({ text: empty, refused: false })
    if (r.apply(edits)) setNote({ text: done(edits.length), refused: false })
  }

  const clearArea = (): void => onArea(clearRect, '영역에 지울 칸이 없습니다', (n) => `영역의 ${n}칸을 지웠습니다`)
  const clearOutsideArea = (): void => onArea(clearOutside, '영역 밖에 지울 칸이 없습니다', (n) => `영역 밖 ${n}칸을 지웠습니다`)
  const flipArea = (axis: 'x' | 'y'): void => {
    const way = axis === 'x' ? '좌우' : '위아래'
    onArea((g, rect) => flipRect(g, rect, axis), `${way}가 같아 바뀔 칸이 없습니다`, (n) => `영역을 ${way}로 뒤집었습니다 · ${n}칸 바뀜`)
  }
  const fillArea = (): void => {
    if (!requirePaint()) return
    onArea((g, rect) => fillRect(g, rect, colorSource), '영역에 바뀔 칸이 없습니다', (n) => `영역의 ${n}칸을 채웠습니다`)
  }

  const onRigCell = (kind: 'down' | 'move' | 'up', cell: Point, pointer: Point, t: RigTool, r: EditorRig): void => {
    if (!view) return
    const owner = r.owners[cell.y * view.width + cell.x] ?? null
    if (t === 'part') {
      if (kind !== 'down') return
      if (!owner) return setNote({ text: '이 칸은 어느 부위에도 없습니다', refused: false })
      setPartId(owner)
      return setNote({ text: `${r.parts.find((p) => p.id === owner)?.name ?? owner} 고름`, refused: false })
    }
    if (t === 'anchor' || t === 'pivot') {
      if (kind !== 'down') return
      if (!part) return setNote({ text: '옮길 부위를 먼저 고르세요', refused: true })
      const before = part[t]
      if (before.x === cell.x && before.y === cell.y) return
      return act({ type: 'rigPoint', partId: part.id, which: t, before, after: cell })
    }
    if (t === 'move') {
      if (kind === 'down') moving.current = new Map()
      if (owner && part && owner !== part.id) moving.current.set(cellKey(cell), cell)
      if (kind !== 'up') return
      if (!part) return setNote({ text: '칸을 받을 부위를 먼저 고르세요', refused: true })
      const cells = [...moving.current.values()].map((c) => ({ x: c.x, y: c.y, from: r.owners[c.y * view.width + c.x] ?? '' })).filter((c) => c.from)
      moving.current = new Map()
      if (cells.length === 0) return setNote({ text: '옮길 칸이 없습니다. 다른 부위의 칸을 끌어 주세요', refused: false })
      return act({ type: 'rigMoveCells', to: part.id, cells })
    }
    if (kind === 'down') {
      const index = jointIndexAt(r.joints, pointer, { width: view.width, zoom, flip })
      if (index === null) return setNote({ text: '가까운 관절이 없습니다. 관절 점 가까이를 눌러 끌어 주세요', refused: false })
      return setJointDrag({ ...r.joints[index] })
    }
    if (!jointDrag) return
    if (kind === 'move') return setJointDrag({ ...jointDrag, x: cell.x, y: cell.y })
    const before = r.joints.find((j) => j.kind === jointDrag.kind && j.name === jointDrag.name)
    setJointDrag(null)
    if (!before || (before.x === cell.x && before.y === cell.y)) return
    act({ type: 'rigJoint', kind: jointDrag.kind, name: jointDrag.name, before: { x: before.x, y: before.y }, after: cell })
  }

  const pick = (cell: Point): void => {
    if (!view) return
    const seen = colorSeenAt(view, layers, cell.x, cell.y)
    if (seen === null) {
      setNote({ text: '투명한 칸이라 집을 색이 없습니다', refused: false })
      return
    }
    if (view.palette.includes(seen)) {
      setColor(seen)
      setPalNote({ kind: 'none' })
      return
    }
    const from = [...view.drawOrder].reverse().map((id) => layers.get(id)).find((l) => l?.visible && l.cells[cell.y * view.width + cell.x] === seen)
    setPalNote({ kind: 'refused', picked: seen, nearest: nearestColor(seen, view.palette), from: from ? `「${from.name}」` : '그림' })
  }

  const onCell = (kind: 'down' | 'move' | 'up', cell: Point, pointer: Point): void => {
    if (!view) return
    // A press on the playing picture stops the play; the whole press, up to the pointer coming up, does nothing else
    // with any tool, since the cut shown is not the one edited.
    if (kind === 'down') stopPress.current = playAt !== null
    if (stopPress.current) {
      if (kind === 'down') setPlayAt(null)
      if (kind === 'up') stopPress.current = false
      return
    }
    if (finishOpen || dither) {
      if (kind === 'down') setNote({ text: `${finishOpen ? '외곽선 그리기' : '두 색 섞기'}를 닫은 뒤 그려 주세요`, refused: true })
      return
    }
    if (rig && (tool === 'part' || tool === 'anchor' || tool === 'pivot' || tool === 'move' || tool === 'joint')) {
      setActiveId(rig.layerId)
      return onRigCell(kind, cell, pointer, tool, rig)
    }
    if (tool === 'picker') {
      if (kind !== 'move') pick(cell)
      return
    }
    if (tool === 'select') {
      if (kind === 'down' && selection && cell.x >= selection.x && cell.y >= selection.y && cell.x < selection.x + selection.width && cell.y < selection.y + selection.height) {
        return setAreaDrag({ start: cell, from: selection, dx: 0, dy: 0, frameId: view.frameId, layerId: active?.id ?? null, partId: part?.id ?? null })
      }
      if (areaDrag) return dragArea(kind, cell)
      if (kind === 'down') {
        stroke.current = { samples: [], start: cell }
        setSelecting(true)
      }
      const start = stroke.current?.start
      if (start) setSelection(rectFromCorners({ width: view.width, height: view.height, cells: [] }, start, cell))
      if (kind === 'up') {
        stroke.current = null
        setSelecting(false)
      }
      return
    }
    if (tool === 'pencil' || tool === 'eraser') {
      if (kind === 'down') {
        if (tool === 'pencil' && !requirePaint()) return
        const colors = new Map<string, string | null | undefined>()
        if (tool === 'pencil') colors.set(cellKey(cell), colorSource(cell.x, cell.y))
        stroke.current = { samples: [cell], start: cell, layer: active ?? undefined, colors, paint: tool === 'pencil' ? (x, y) => colors.get(cellKey({ x, y })) : null, draw: tool, frameId: view.frameId }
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
      if (draw === 'pencil' && !paint) return setNote({ text: '칠할 색을 팔레트에서 골라 주세요', refused: true })
      if (from.kind === 'rig-part') return frameId === view.frameId ? paintPart(samples, paint) : undefined
      return applyCells(from, strokeEdits(gridOf(view, from), samples, paint, { dither: from.dither }), frameId)
    }
    if (kind !== 'down') return
    const layer = drawable()
    if (!layer) return
    if (!requirePaint()) return
    const g = gridOf(view, layer)
    if (tool === 'fill') return applyCells(layer, floodFill(g, cell.x, cell.y, colorSource, selection ?? undefined))
    const from = cellAt(g, cell.x, cell.y)
    if (from === null) return setNote({ text: '투명한 칸은 색 바꾸기로 바꾸지 않습니다. 채우기를 써 주세요', refused: false })
    const edits = replaceColor(g, from, colorSource, selection ?? undefined)
    if (edits.length > 0) setNote({ text: `${from} · ${edits.length}칸 ${selection ? '(선택 안)' : '(레이어 전체)'}`, refused: false })
    applyCells(layer, edits)
  }

  /** M13a: dragging inside the selection shows the area moved, and moves its cells when the button comes up. */
  const dragArea = (kind: 'down' | 'move' | 'up', cell: Point): void => {
    if (!view || !areaDrag) return
    const dx = cell.x - areaDrag.start.x
    const dy = cell.y - areaDrag.start.y
    const moved = { ...areaDrag.from, x: areaDrag.from.x + dx, y: areaDrag.from.y + dy }
    if (kind !== 'up') {
      setAreaDrag({ ...areaDrag, dx, dy })
      const layer = active && active.kind !== 'rig-part' && !active.lockedWhy ? active : null
      const shown = layer ? moveRect(gridOf(view, layer), areaDrag.from, dx, dy) : null
      setLive(layer && shown?.ok ? { layerId: layer.id, cells: shown.edits } : null)
      return
    }
    setAreaDrag(null)
    setLive(null)
    if (dx === 0 && dy === 0) return
    // 리뷰 중간 2: , or . (or a click) showing another cut, layer or part while dragging must not move that one.
    if (view.frameId !== areaDrag.frameId || (active?.id ?? null) !== areaDrag.layerId || (active?.kind === 'rig-part' && (part?.id ?? null) !== areaDrag.partId)) {
      return setNote({ text: '끄는 사이 컷이나 레이어가 바뀌어 영역을 옮기지 않았습니다', refused: true })
    }
    const r = region()
    if (!r) return
    const result = moveRect(r.grid, areaDrag.from, dx, dy)
    if (!result.ok) return setNote({ text: result.reason, refused: true })
    if (result.edits.length === 0) return setSelection(moved)
    if (!r.apply(result.edits)) return
    setSelection(moved)
    setNote({ text: `영역을 (${dx > 0 ? '+' : ''}${dx}, ${dy > 0 ? '+' : ''}${dy})칸 옮겼습니다`, refused: false })
  }

  const moveBy = (dx: number, dy: number): void => {
    if (!view) return
    if (selection) {
      const r = region()
      if (!r) return
      const result = moveRect(r.grid, selection, dx, dy)
      if (!result.ok) return setNote({ text: result.reason, refused: true })
      if (result.edits.length === 0 || r.apply(result.edits)) setSelection(result.rect)
      return
    }
    const layer = drawable()
    if (!layer) return
    const result = moveRect(gridOf(view, layer), { x: 0, y: 0, width: view.width, height: view.height }, dx, dy)
    if (!result.ok) return setNote({ text: result.reason, refused: true })
    applyCells(layer, result.edits)
  }

  const copy = (): boolean => {
    if (!view || !active) return false
    const rect = selection ?? { x: 0, y: 0, width: view.width, height: view.height }
    // On the rig layer the chosen part's cells are copied, the same cells the area actions change.
    const rigPart = active.kind === 'rig-part' ? part : null
    setClip(copyRect(rigPart ? { width: view.width, height: view.height, cells: rigPart.cells } : gridOf(view, active), rect))
    setNote({ text: `「${rigPart?.name ?? active.name}」의 ${rect.width}×${rect.height}칸을 복사했습니다`, refused: false })
    return true
  }

  /** ⌘X: copies the area, then clears it as one edit. */
  const cut = (): void => {
    if (!selection) return setNote({ text: '먼저 사각형 선택(M)으로 영역을 고르세요', refused: false })
    const r = region()
    if (!r || !copy()) return
    const edits = clearRect(r.grid, selection)
    if (edits.length === 0) return setNote({ text: `${selection.width}×${selection.height}칸을 복사했습니다 · 지울 칸이 없습니다`, refused: false })
    if (r.apply(edits)) setNote({ text: `${edits.length}칸을 잘라냈습니다`, refused: false })
  }

  /**
   * ⌘V puts the copied cells with their top-left at the cell under the mouse; off the picture, at the selection's
   * top-left, else where they were copied from. `inPlace` (⌘⇧V, 「제자리 붙이기」) always uses where they came from.
   */
  const paste = (inPlace: boolean): void => {
    if (!view) return
    if (!clip) return setNote({ text: '붙일 것이 없습니다. 먼저 ⌘C나 ⌘X로 복사해 주세요', refused: false })
    const outside = colorsOutside(clip, view.palette)
    if (outside.length > 0) return setNote({ text: `팔레트 밖 색이 있어 붙이지 않았습니다: ${outside.slice(0, 4).join(', ')}`, refused: true })
    const r = region()
    if (!r) return
    const at = inPlace ? clip.origin : (hover.current ?? (selection ? { x: selection.x, y: selection.y } : clip.origin))
    const edits = pasteEdits(r.grid, clip, at)
    if (edits.length > 0 && !r.apply(edits)) return
    setSelection({ x: at.x, y: at.y, width: clip.width, height: clip.height })
    setTool('select')
    setNote({ text: edits.length ? `${edits.length}칸을 붙였습니다` : '붙여넣을 칸에 바뀔 내용이 없습니다', refused: false })
  }

  const undo = (): void => send(() => window.aixelEditor.editorUndo(target))
  /**
   * M18b 「그 칸 보기」: picks the check, moves to its cut, and zooms so its cells and what is around them fill the
   * space above the open drawer; the canvas then scrolls them to the middle of that space.
   */
  /** M19 「이 검사 끄기」 in the check drawer; 되돌리기 beside the note turns it back on. */
  const turnCheckRow = async (key: string, on: boolean): Promise<void> => {
    setCheckBusy(true)
    const r = await turnCheck({ root: target.root, assetId: target.assetId }, key, on).catch((e: unknown) => ({ ok: false as const, error: String(e) }))
    setCheckBusy(false)
    if (!r.ok) return setNote({ text: `검사 설정을 저장하지 못했습니다: ${r.error}`, refused: true })
    const label = settingByKey(key)?.label ?? key
    setChecksRevision((n) => n + 1)
    if (on) return setNote({ text: `${label}${wordJosa(label, '을', '를')} 다시 켰습니다`, refused: false })
    if (checkId && touch && rowOffKey(touch.def.id, { id: checkId, level: 'notice' }) === key) {
      setCheckId(null)
      setProposalId(null)
    }
    setNote({ text: `${label}${wordJosa(label, '을', '를')} 껐습니다`, refused: false, undo: () => void turnCheckRow(key, true) })
  }
  const showCell = (id: string): void => {
    const found = checks.find((c) => c.check.id === id)?.check
    if (!view || !found || found.cells.length === 0) return
    setCheckId(id)
    setProposalId(found.proposalId ?? null)
    setSkipped(new Set())
    if (found.frameId && found.frameId !== view.frameId && view.frames.some((f) => f.id === found.frameId)) {
      setLive(null)
      act({ type: 'selectFrame', frameId: found.frameId })
    }
    // The cells with at least 24 cells around them across, so what is near them still shows.
    const side = (lo: number, hi: number, size: number): [number, number] => {
      const span = Math.min(size, Math.max(24, hi - lo + 9))
      const from = Math.max(0, Math.min(size - span, Math.round((lo + hi + 1) / 2 - span / 2)))
      return [from, span]
    }
    const xs = found.cells.map((c) => c.x)
    const ys = found.cells.map((c) => c.y)
    const [x, width] = side(Math.min(...xs), Math.max(...xs), view.width)
    const [y, height] = side(Math.min(...ys), Math.max(...ys), view.height)
    const area = { x, y, width, height }
    const box = stageRef.current
    const room = box ? { w: box.clientWidth - 48, h: box.clientHeight - CANVAS_TOP - drawerH - 48 } : { w: 600, h: 300 }
    const close = Math.max(1, Math.floor(Math.min(room.w / width, room.h / height)))
    // Larger up to 24 times, but never so large that the area no longer fits: a cell at the picture's edge would stay
    // off screen.
    setManualZoom(Math.min(close, Math.max(zoom, Math.min(24, close))))
    setSpot({ checkId: id, area, key: Date.now() })
  }
  const redo = (): void => send(() => window.aixelEditor.editorRedo(target))

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Typing boxes, lists (the motion range), radios and the motion dialog keep their own keys; arrows there never
      // move cells. A ticked cut box does not, so tool keys still work right after ticking a cut.
      if (finishOpen || dither || typesText(e.target) || (e.target instanceof HTMLInputElement && e.target.type === 'radio')) return
      // Option belongs to the part stack when editing a rig.
      if (e.altKey && rig && (rig.stage === 'parts' || rig.stage === 'motion')) return
      const mod = e.metaKey || e.ctrlKey
      const key = e.key.toLowerCase()
      // The held-down key that stopped the play repeats into nothing; a fresh press acts as usual.
      if (e.repeat && stopKey.current === key) {
        e.preventDefault()
        return
      }
      if (!e.repeat) stopKey.current = null
      if (key === 'u' && !mod && !e.altKey && !e.shiftKey) {
        if (!e.repeat && !underlaySource) setNote({ text: missingUnderlay, refused: true })
        setUnderlayHeld(true)
        return
      }
      const popKey = !mod && !e.shiftKey && !e.altKey ? POP_KEYS[key] : undefined
      if (popKey) {
        setPopIntro(false)
        if (e.repeat) return
        return setPop(pop?.kind === popKey ? null : { kind: popKey, x: pointer.current.x, y: pointer.current.y })
      }
      // While a window by the mouse is open only Esc and the tool keys (tool window) do anything.
      if (pop) {
        if (key === 'escape') return setPop(null)
        const t = pop.kind === 'tools' && !mod ? TOOLS.find((x) => x.key === key) : undefined
        if (t) {
          selectTool(t.id)
          setPop(null)
        }
        return
      }
      const shiftArea = e.shiftKey && !mod && (key === 'h' || key === 'v' || key === 'f' || key === 'd')
      const changesCells = (mod && (key === 'v' || key === 'x')) || key in ARROWS || key === 'delete' || key === 'backspace' || shiftArea
      // While playing, the cut on screen is not the one edited: a key that changes cells (or undoes) only stops the play.
      if (playAt !== null && (changesCells || (mod && key === 'z'))) {
        e.preventDefault()
        stopKey.current = key
        setPlayAt(null)
        return setNote({ text: '재생을 멈췄습니다. 고치던 컷에서 다시 눌러 주세요', refused: false })
      }
      if (mod && key === 'z') {
        e.preventDefault()
        return e.shiftKey ? redo() : undo()
      }
      if (mod && key === 'c') return void copy()
      if (compare && changesCells) {
        // Arrows stay with the focused comparison slider; nothing here edits cells while comparing.
        if (!(key in ARROWS)) setNote({ text: '전후 비교 중에는 칸을 바꾸지 않습니다. 비교를 끄고 고쳐 주세요', refused: true })
        return
      }
      if (mod && key === 'v') {
        e.preventDefault()
        return paste(e.shiftKey)
      }
      if (mod && key === 'x') {
        e.preventDefault()
        return cut()
      }
      if (mod) return
      if (shiftArea && key === 'h') return flipArea('x')
      if (shiftArea && key === 'v') return flipArea('y')
      if (shiftArea && key === 'f') return fillArea()
      if (shiftArea && key === 'd' && !e.altKey) {
        e.preventDefault()
        return openDither()
      }
      const arrow = ARROWS[key]
      if (arrow) {
        e.preventDefault()
        return moveBy(flip ? -arrow[0] : arrow[0], arrow[1])
      }
      if (key === 'escape' && areaDrag) {
        // 리뷰 중간 2: Esc while dragging the area drops the drag; the selection stays where it was.
        setAreaDrag(null)
        setLive(null)
        return setNote({ text: '영역 끌기를 취소했습니다', refused: false })
      }
      if (key === 'escape') return setSelection(null)
      if ((key === ',' || key === '.') && view && view.frames.length > 1) {
        const at = cutIndexOf(view)
        const next = view.frames[(at + (key === ',' ? -1 : 1) + view.frames.length) % view.frames.length]
        setLive(null)
        if (areaDrag) {
          setAreaDrag(null)
          setNote({ text: '컷을 바꿔 영역 끌기를 취소했습니다', refused: false })
        }
        return act({ type: 'selectFrame', frameId: next.id })
      }
      if ((key === 'delete' || key === 'backspace') && selection && view) {
        return e.shiftKey ? clearOutsideArea() : clearArea()
      }
      const t = TOOLS.find((x) => x.key === key)
      if (t) selectTool(t.id)
    }
    window.addEventListener('keydown', onKey)
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() === stopKey.current) stopKey.current = null
      if (e.code === 'KeyU') setUnderlayHeld(false)
    }
    const onBlur = (): void => {
      stopKey.current = null
      setUnderlayHeld(false)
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

  if (!view) {
    return (
      <div className="app">
        <EditorHeader name="" stage="" onBack={onBack} />
        <p className="note ed-open-note">{openError ? `편집기를 열지 못했습니다: ${openError}` : '작업본을 읽는 중입니다…'}</p>
      </div>
    )
  }

  const at = cutIndexOf(view)
  const onionCells = at > 0 ? view.frames[at - 1].cells : null
  const rigTools = rig ? RIG_TOOLS.filter((t) => t.stages.includes(rig.stage)) : []
  const hint = compare
    ? '전후 비교 중에는 그리지 않습니다 · 가운데 선을 밀어 보세요'
    : finishOpen ? '외곽선 그리기 · 체크를 바꾸면 그림 위 미리 보기가 바로 바뀝니다. 그리기를 눌러야 그려집니다'
    : dither ? '두 색 섞기 · 조합이나 폭을 바꾸면 그림 위 미리 보기가 바로 바뀝니다. 섞기를 눌러야 칠해집니다'
    : `${TOOLS.find((t) => t.id === tool)?.hint ?? rigTools.find((t) => t.id === tool)?.hint ?? ''} · ${POP_HINT}`
  // 앵커와 관절은 기준 자세의 칸 자리라 05·06 기준 그림에서만 그림과 맞습니다.
  const pointsFit = rig?.stage === 'joints' || rig?.stage === 'parts'
  const points = (() => {
    if (!rig || !pointView || !pointsFit || compare || rigHiddenWhy) return []
    if (rig.stage === 'joints') {
      return rig.joints.map((j) => {
        const drag = jointDrag && jointDrag.kind === j.kind && jointDrag.name === j.name ? jointDrag : null
        const at = drag ?? j
        return { x: at.x, y: at.y, strong: drag !== null, label: drag ? `${jointLabel(j.kind, j.name)} (${at.x}, ${at.y})` : null }
      })
    }
    const others = rig.parts.filter((p) => p.id !== part?.id).map((p) => ({ x: p.anchor.x, y: p.anchor.y, strong: false, label: null }))
    if (!part) return others
    const own = [{ x: part.anchor.x, y: part.anchor.y, strong: true, label: `${part.name} 붙는 점 (${part.anchor.x}, ${part.anchor.y})` }]
    if (part.pivot.x !== part.anchor.x || part.pivot.y !== part.anchor.y) own.push({ x: part.pivot.x, y: part.pivot.y, strong: true, label: `도는 점 (${part.pivot.x}, ${part.pivot.y})` })
    return [...others, ...own]
  })()
  const shownSel = areaDrag ? { ...areaDrag.from, x: areaDrag.from.x + areaDrag.dx, y: areaDrag.from.y + areaDrag.dy } : selection
  const regionActions: RegionAction[] = [
    { id: 'copy', label: '복사', keys: '⌘C', why: null, run: () => void copy() },
    { id: 'cut', label: '잘라내기', keys: '⌘X', why: null, run: cut },
    { id: 'paste', label: '제자리 붙이기', keys: '⌘⇧V', why: clip ? null : '복사한 것이 없습니다', run: () => paste(true) },
    { id: 'clear', label: '지우기', keys: 'Delete', why: null, run: clearArea },
    { id: 'clearOutside', label: '밖 지우기', keys: '⇧Delete', why: null, run: clearOutsideArea },
    { id: 'flipX', label: '좌우 뒤집기', keys: '⇧H', why: null, run: () => flipArea('x') },
    { id: 'flipY', label: '위아래 뒤집기', keys: '⇧V', why: null, run: () => flipArea('y') },
    { id: 'fill', label: '색 채우기', keys: '⇧F', why: useUnderlay ? (underlaySource ? null : missingUnderlay) : paintColor ? null : '팔레트에서 색을 고르세요', run: fillArea },
    { id: 'dither', label: '섞기', keys: '⇧D', why: compare ? '전후 비교를 끄고 섞어 주세요' : active?.lockedWhy ?? null, run: openDither }
  ]
  const toggles = [
    { label: '좌우 뒤집어 보기', shortLabel: '좌우 뒤집기', on: flip, set: () => setFlip(!flip) },
    { label: '격자', on: grid, set: () => setGrid(!grid) },
    { label: '전후 비교', on: compare, set: () => setCompare(!compare), disabledWhy: view.compare ? undefined : '확정한 판이 없어 견줄 것이 없습니다' }
  ]

  const fxTarget = fxPart ? `${fxPart.name} 모양` : `${fxLayer?.name ?? ''} 레이어`
  const fxPanel = dither ? (
    <DitherPanel grid={dither.grid} rect={dither.rect} palette={view.palette} editable={dither.editable} target={fxTarget}
      onWhole={dither.rect.width === view.width && dither.rect.height === view.height ? null : () => {
        setSelection(null)
        setDither({ ...dither, rect: { x: 0, y: 0, width: view.width, height: view.height } })
      }}
      onPreview={setFxPreview}
      onClose={() => setDither(null)}
      onApply={(edits) => {
        setDither(null)
        if (dither.apply(edits)) setNote({ text: `${edits.filter((c) => c.before !== c.after).length}칸을 섞었습니다`, refused: false })
      }} />
  ) : finishInput && !finishBlocker ? (
    <FinishPanel
      grid={finishInput.grid}
      options={{ palette: view.palette, rect: selection ?? undefined, otherParts: finishInput.otherParts }}
      paint={paintColor}
      onPaint={setColor}
      target={fxTarget}
      onWhole={() => setSelection(null)}
      onPreview={setFxPreview}
      onApply={applyFinish}
      onClose={() => setFinishOpen(false)}
    />
  ) : null
  const selectedTool = fxPanel ? null : tool
  const swapPreview: CanvasPreview | null = swapView ? { cells: swapView.edits.map((c) => ({ x: c.x, y: c.y, color: c.after })) } : null
  const cutAt = cutIndexOf(view)
  const drawerButton = (id: Exclude<Drawer, null>, title: string, text: string): React.JSX.Element => (
    <button type="button" className="ed-bar-btn" aria-expanded={drawer === id} aria-pressed={drawer === id} onClick={() => setDrawer(drawer === id ? null : id)}>
      <strong>{title}</strong>
      <span className="dim-text">{text}</span>
      <span className="ed-bar-fold">{drawer === id ? '▾ 접기' : '▸ 펼치기'}</span>
    </button>
  )

  return (
    <div className="app ed-app">
      <EditorHeader name={view.assetName} stage={view.stageLabel} onBack={onBack}>
        {onStage ? (
          <>
            {runText && touchRun && isEnded(touchRun) ? (
              <button type="button" className="ed-run-link" onClick={onStage}>
                {runText}
              </button>
            ) : (
              <span className="ed-run-text">{runText ?? ''}</span>
            )}
            {target.stageId?.startsWith('motion-') ? (
              <MotionEditorRun target={{ ...target, stageId: target.stageId }} docHash={view.docHash} canvas={view} layer={active} selection={selection}
                checked={checked} onStarted={(text) => setNote({ text, refused: false })} />
            ) : (
              <EditorRun target={target} stage={touch} run={touchRun} docHash={view.docHash} canvas={view} layer={active} selection={selection}
                onStarted={(text) => setNote({ text, refused: false })} />
            )}
            <span className="ed-state ed-state-short">{view.stateText}</span>
            <button type="button" className={fxPanel ? 'ed-commit ed-commit-quiet' : 'ed-commit'} onClick={onStage}>
              단계 화면으로
            </button>
          </>
        ) : (
          <>
            <span className="ed-state">{view.commitWhy ?? view.stateText}</span>
            <button type="button" className="ed-commit" disabled={view.commitWhy !== null} onClick={() => send(() => window.aixelEditor.editorCommit(target, view.docHash))}>
              판 확정
            </button>
          </>
        )}
      </EditorHeader>
      <div className="ed-body">
        <nav className="ed-tools" aria-label="도구">
          <span className="ed-tools-label">도구</span>
          {TOOLS.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={selectedTool === t.id}
              className="ed-tool"
              aria-label={t.label}
              aria-keyshortcuts={t.key ? t.key.toUpperCase() : undefined}
              style={{ background: selectedTool === t.id ? '#262626' : 'transparent', color: selectedTool === t.id ? '#ffffff' : '#a3a3a3' }}
              onClick={() => selectTool(t.id)}
            >
              <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20">
                <path d={t.d} />
              </svg>
              <span>{t.label}</span>
              {t.key ? <span aria-hidden="true" className="ed-tool-key">{t.key.toUpperCase()}</span> : null}
            </button>
          ))}
          <button type="button" className="ed-tool ed-underlay-color" aria-label="밑바탕 색 (U)" aria-describedby={underlayHelp ? 'ed-underlay-help' : undefined} aria-pressed={!fxPanel && underlayToggle} onClick={() => {
            if (!underlayToggle && !underlaySource) return setNote({ text: missingUnderlay, refused: true })
            setUnderlayToggle(!underlayToggle)
          }}>
            <span>밑바탕 색 (U)</span>
            {underlayHelp ? <span id="ed-underlay-help" className="ed-underlay-help">{underlayHelp}</span> : null}
          </button>
          {rigTools.length > 0 ? (
            <>
              <div aria-hidden="true" className="ed-tools-sep" />
              <span className="ed-tools-label">부위 도구</span>
              {rigTools.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={selectedTool === t.id}
                  className="ed-tool"
                  style={{ background: selectedTool === t.id ? '#262626' : 'transparent', color: selectedTool === t.id ? '#ffffff' : '#a3a3a3' }}
                  onClick={() => setTool(t.id)}
                >
                  <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20">
                    <path d={t.d} />
                  </svg>
                  <span>{t.label}</span>
                </button>
              ))}
            </>
          ) : null}
        </nav>
        <section className="ed-center">
          <div className="ed-viewbar">
            <span className="dim-text">보기</span>
            <div className="ed-seg">
              {(
                [
                  ['plain', '그대로'],
                  ['shape', '실루엣'],
                  ['grey', '흑백']
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={look === id}
                  style={{ background: look === id ? '#404040' : 'transparent', color: look === id ? '#ffffff' : '#a3a3a3' }}
                  onClick={() => setLook(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            {toggles.map((o) => (
              <ToggleButton key={o.label} {...o} />
            ))}
            <ToggleButton label="밑바탕 보기" shortLabel="밑바탕" on={showUnderlay} set={() => setUnderlayView(!underlayView)}
              disabledWhy={!underlaySource ? scopeNote ?? '보이는 밑바탕이 없습니다' : compare ? '전후 비교를 끈 뒤 볼 수 있습니다' : undefined} offWord="끔" />
            {rig && pointsFit ? <ToggleButton label={rig.stage === 'joints' ? '관절 보기' : '붙는 점 보기'} shortLabel={rig.stage === 'joints' ? '관절' : '붙는 점'} on={pointView && !rigHiddenWhy} set={() => setPointView(!pointView)} disabledWhy={rigHiddenWhy ?? undefined} offWord="숨김" /> : null}
            {view.timeline ? (
              <ToggleButton
                label="앞 컷 겹쳐 보기"
                shortLabel="앞 컷 겹치기"
                on={onion && onionCells !== null}
                set={() => setOnion(!onion)}
                disabledWhy={onionCells === null ? '첫 컷이라 앞 컷이 없습니다' : undefined}
                offWord="없음"
              />
            ) : null}
            <details className="ed-view-more">
              <summary className="ed-toggle">더 보기</summary>
              <div className="ed-view-more-panel">
                <ToggleButton label="가려진 곳 보기" on={hiddenView} set={() => setHiddenView(!hiddenView)} />
                {rig ? <ToggleButton label="부위 칸 보기" on={ownerView && !rigHiddenWhy} set={() => setOwnerView(!ownerView)} disabledWhy={rigHiddenWhy ?? undefined} offWord="숨김" /> : null}
              </div>
            </details>
            <div className="ed-zoom">
              <button type="button" aria-label="작게 보기" disabled={zoom <= 1} onClick={() => setManualZoom(Math.max(1, zoom - 1))}>
                −
              </button>
              <span>{zoom}배</span>
              <button type="button" aria-label="크게 보기" disabled={zoom >= 48} onClick={() => setManualZoom(Math.min(48, zoom + 1))}>
                +
              </button>
            </div>
          </div>
          <div className="ed-canvas-area" ref={stageRef}>
            {zoom > 0 ? (
              <Canvas
                view={view}
                layers={shown}
                zoom={zoom}
                flip={flip}
                grid={grid}
                look={look}
                fadeAbove={hiddenView && !rigActive ? activeId : null}
                focus={showUnderlay ? null : focus}
                points={points}
                compare={compare}
                underlayView={showUnderlay}
                underlayDiff={compare || showUnderlay ? undefined : underlayDiff}
                selection={played ? null : shownSel}
                marks={compare || played ? [] : marks}
                playCells={played?.cells ?? null}
                spot={spot}
                ground={ground}
                paintSource={useUnderlay ? underlaySource : null}
                onion={onion && !showUnderlay ? onionCells : null}
                preview={(preview?.mode === 'lit' ? preview.overlay : null) ?? swapPreview}
                inset={drawer ? drawerH : 0}
                overlay={played ? null : <>
                  {rig?.stage === 'joints' && points.length ? <JointBones joints={rig.joints} drag={jointDrag} width={view.width} height={view.height} zoom={zoom} flip={flip} /> : null}
                  {rig && (rig.stage === 'parts' || rig.stage === 'motion') && rigActive && part && tool !== 'select' ? <RigHandles rig={rig} part={part} bone={boneId} frameId={view.frameId} width={view.width} height={view.height} zoom={zoom} flip={flip} act={act} onNote={(text) => setNote({ text, refused: false })} /> : null}
                  {selection && !areaDrag && !selecting && !finishOpen && !dither ? <RegionBar sel={selection} zoom={zoom} flip={flip} width={view.width} height={view.height} cells={composite} actions={regionActions} /> : null}
                  {rig && (rig.stage === 'parts' || rig.stage === 'motion') ? <RigLayers parts={rig.parts} width={view.width} height={view.height} zoom={zoom} flip={flip} selected={part?.id ?? null}
                    blocked={!!areaDrag || selecting || !!pop || finishOpen}
                    onSelect={(id) => { setPartId(id); setActiveId(rig.layerId) }}
                    onMove={(id, to) => act({ type: 'rigReorder', frameId: view.frameId, partId: id, to, scope: orderScope })} /> : null}
                </>}
                onCell={onCell}
                onWheelZoom={(d) => setManualZoom((current) => Math.max(1, Math.min(48, (current ?? zoom) + d)))}
                onHover={(cell) => {
                  hover.current = cell
                  if (tool === 'swap') setSwapAt((now) => (now && cell && now.x === cell.x && now.y === cell.y) || now === cell ? now : cell)
                }}
              />
            ) : null}
            {played ? (
              <span className="ed-cut-chip" role="status">
                재생 중 · 컷 {view.frames.findIndex((f) => f.id === played.id) + 1} · {played.durationMs}ms · 그림을 누르면 멈춥니다
              </span>
            ) : view.timeline ? (
              <span className="ed-cut-chip">
                컷 {cutAt + 1}{view.frames[cutAt]?.rigOrderChanged ? ' · 순서 바꿈' : ''} · {view.frames[cutAt]?.durationMs}ms
              </span>
            ) : null}
            {fxPanel ? (
              <span className={preview ? 'ed-fx-tag ed-fx-tag-on' : 'ed-fx-tag'} role="status">
                {preview ? '미리 보기 · 아직 그리지 않았습니다' : '미리 보기 · 바뀔 칸 없음'}
              </span>
            ) : tool === 'swap' && !compare ? (
              <span className="ed-swap-chip" role="status">
                {swapView ? (
                  <>
                    <span aria-hidden="true" className="ed-chip ed-chip-lg" style={{ background: swapView.from }} />
                    <span aria-hidden="true">→</span>
                    <span aria-hidden="true" className="ed-chip ed-chip-lg" style={{ background: useUnderlay ? 'transparent' : paintColor ?? 'transparent' }} />
                    <strong>{swapView.edits.length.toLocaleString()}칸</strong>
                    <span className="dim-text">{selection ? '사각형 선택 안' : '레이어 전체'} · {useUnderlay ? '밑바탕 색으로 · ' : ''}마우스 밑 칸을 누르면 바뀝니다</span>
                  </>
                ) : <span className="dim-text">칸에 마우스를 올리면 함께 바뀔 칸을 먼저 보여 줍니다</span>}
              </span>
            ) : drawer === 'checks' && spot && spot.checkId === checkId ? <span className="ed-drawer-note">그 칸을 크게 · 검사 칸에 가리지 않는 자리로 옮겼습니다</span>
              : drawer && drawerH > 0 ? <span className="ed-drawer-note">펼친 칸에 가리지 않게 그림을 위로 올렸습니다</span> : null}
            {popIntro ? (
              <div className="ed-pop-intro" role="status">
                <span><kbd>P</kbd> 마우스 옆에 팔레트 · <kbd>T</kbd> 마우스 옆에 도구. 그리던 자리에서 바로 고릅니다.</span>
                <button type="button" className="ed-btn-sm" onClick={() => setPopIntro(false)}>알겠어요</button>
              </div>
            ) : null}
            <div className="ed-drawer" ref={drawerRef} hidden={drawer === null}>
              <div hidden={drawer !== 'timeline'}>
                {view.timeline ? (
                  <Timeline
                    view={view}
                    checked={checked}
                    onChecked={setChecked}
                    act={(action) => {
                      if (action.type === 'selectFrame') setLive(null)
                      act(action)
                    }}
                    onNote={(text, refused) => setNote({ text, refused })}
                    onRedoCuts={onRedoCuts ?? null}
                    aiCuts={aiCuts}
                  />
                ) : null}
              </div>
              <div hidden={drawer !== 'preview'}>
                {!view.timeline ? (
                  <OneXPreview view={view} cells={composite}>
                    {rig ? (
                      <div className="ed-others">
                        <TurnRow state={turn} boxW={120} label="고른 부위를 ±15° 돌려 보기 · 1배" />
                      </div>
                    ) : (
                      <OthersRow rows={others} />
                    )}
                  </OneXPreview>
                ) : null}
              </div>
              <div hidden={drawer !== 'history'}>
                <HistoryPanel rows={view.history} />
              </div>
              <div hidden={drawer !== 'checks'}>
                {touch ? (
                  <CheckPanel
                    stage={touch}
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
                    cell={proposalCell}
                    remaining={proposalLeft.length}
                    onProposal={(id) => {
                      setProposalId(id)
                      setCheckId(checks.find((c) => c.check.proposalId === id)?.check.id ?? null)
                      setSkipped(new Set())
                    }}
                    onTake={() => {
                      if (!proposal || !proposalCell) return
                      if (proposal.frameId !== view.frameId) return setNote({ text: '이 제안은 지금 보이는 프레임의 것이 아닙니다', refused: true })
                      const key = cellKey(proposalCell)
                      send(async () => {
                        const result = await window.aixelEditor.editorAct(target, { type: 'cells', layerId: proposal.layerId, cells: [proposalCell], reason: proposal.reason })
                        if (result.ok) setTaken((t) => new Set(t).add(key))
                        return result
                      })
                    }}
                    onSkip={() => proposalCell && setSkipped(new Set(skipped).add(cellKey(proposalCell)))}
                  />
                ) : null}
              </div>
            </div>
          </div>
          <div className="ed-status">
            <span className="ed-hint">{hint}</span>
            <span className={note?.refused ? 'ed-msg ed-msg-refused' : 'ed-msg'} title={note?.text}>
              {note ? (note.refused ? `거절함 · ${note.text}` : note.text) : ''}
            </span>
            {note?.undo ? <button type="button" className="ed-btn-sm" disabled={checkBusy} onClick={note.undo}>되돌리기</button> : null}
          </div>
          <div className="ed-bar">
            {view.timeline ? (
              <>
                {drawerButton('timeline', '타임라인', `컷 ${cutAt + 1}/${view.frames.length}`)}
                <button type="button" className="ed-btn-sm ed-bar-step" aria-label="이전 컷 보기" onClick={() => act({ type: 'selectFrame', frameId: view.frames[(cutAt - 1 + view.frames.length) % view.frames.length].id })}>‹</button>
                {view.frames.length > 1 && range ? (
                  <button type="button" className="ed-btn-sm ed-bar-play" aria-pressed={playAt !== null}
                    title={`${range.label} · 그림 칸에서 1배로 재생`}
                    onClick={() => setPlayAt(playAt !== null ? null : Math.max(0, range.frames.findIndex((f) => f.id === view.frameId)))}>
                    {playAt !== null ? '멈춤' : '재생'}
                  </button>
                ) : null}
                <button type="button" className="ed-btn-sm ed-bar-step" aria-label="다음 컷 보기" onClick={() => act({ type: 'selectFrame', frameId: view.frames[(cutAt + 1) % view.frames.length].id })}>›</button>
              </>
            ) : drawerButton('preview', '1배 미리 보기', rig ? '고른 부위 돌려 보기' : '다른 캐릭터와 나란히')}
            <div className="ed-history-btns">
              <button type="button" className="ed-btn-sm" aria-label="되돌리기" aria-keyshortcuts="Meta+Z" disabled={!view.canUndo} onClick={undo}>
                되돌리기 <span className="dim-text">⌘Z</span>
              </button>
              <button type="button" className="ed-btn-sm" aria-label="다시 하기" aria-keyshortcuts="Meta+Shift+Z" disabled={!view.canRedo} onClick={redo}>
                다시 하기
              </button>
            </div>
            {drawerButton('history', '편집 기록', `수정 ${view.history.length}건`)}
            {touch ? drawerButton('checks', '검사', checkWords(touch).bar) : null}
          </div>
        </section>
        <aside className="ed-side">
          {fxPanel ?? (<>
          <PalettePanel
            view={view}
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
          {view.directionsText ? (
            <section className="ed-side-sec">
              <p className="dim-text ed-layer-why">방향 · {view.directionsText}</p>
            </section>
          ) : null}
          <LayersPanel
            compact={rig !== null}
            view={view}
            activeId={activeId}
            onActive={setActiveId}
            onVisible={(layer) => act({ type: 'setLayerVisible', layerId: layer.id, visible: !layer.visible })}
            onMove={(layer, delta) => act({ type: 'moveLayer', layerId: layer.id, delta })}
            onRename={(layer, name) => act({ type: 'renameLayer', layerId: layer.id, name })}
            onAdd={(kind) => act({ type: 'addLayer', kind, name: kind === 'fx' ? 'fx.이펙트' : '새 레이어' })}
            onAddReference={() => send(() => window.aixelEditor.editorAddReference(target))}
            onDeleteReference={(layer) => act({ type: 'deleteReference', layerId: layer.id })}
          />
          {rig ? (
            <RigPanel
              rig={rig}
              frameId={view.frameId}
              selected={part}
              onSelect={(id) => {
                setPartId(id)
                setActiveId(rig.layerId)
              }}
              bone={part?.turnBones.some((bone) => bone.id === boneId) ? boneId : part?.turnBones[0]?.id ?? null}
              onBone={(id) => { const owner = rig.parts.find((p) => p.turnBones.some((bone) => bone.id === id)); if (owner) { setPartId(owner.id); setBoneId(id); setActiveId(rig.layerId) } }}
              rigActive={rigActive}
              turn={turn}
              paintColor={paintColor}
              scope={orderScope}
              onScope={setOrderScope}
              orderChanged={view.frames.find((frame) => frame.id === view.frameId)?.rigOrderChanged ?? false}
              act={act}
            />
          ) : null}
          </>)}
        </aside>
      </div>
      {pop ? (
        <CursorPop at={pop} label={pop.kind === 'palette' ? '마우스 옆 팔레트' : '마우스 옆 도구'} onClose={() => setPop(null)}>
          {pop.kind === 'palette' ? (
            <PalettePop
              palette={view.palette}
              color={paintColor}
              onPick={(hex) => {
                setColor(hex)
                setPalNote({ kind: 'none' })
                setPop(null)
              }}
            />
          ) : (
            <ToolPop
              tools={[...TOOLS, ...rigTools]}
              tool={tool}
              onPick={(id) => {
                const t = [...TOOLS, ...rigTools].find((x) => x.id === id)
                if (t) selectTool(t.id)
                setPop(null)
              }}
            />
          )}
        </CursorPop>
      ) : null}
    </div>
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

export function EditorHeader({ name, stage, onBack, children }: { name: string; stage: string; onBack: () => void; children?: React.ReactNode }): React.JSX.Element {
  return (
    <header className="top">
      <img src={icon} alt="" width={24} height={24} />
      <span className="brand">aixel</span>
      <span className="crumb-sep">/</span>
      <button type="button" className="ed-crumb-link" onClick={onBack}>
        라이브러리
      </button>
      <span className="crumb-sep">/</span>
      <span className="ed-crumb-dim">{name}</span>
      <span className="crumb-sep">/</span>
      <h1 className="ed-title">{stage ? `${stage} · 손질 화면` : '손질 화면'}</h1>
      <div className="ed-head-right">{children}</div>
    </header>
  )
}
