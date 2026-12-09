import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CharacterTodo, TodoFocus } from '../../shared/characterTodos'
import { CharacterTodos, useCharacterTodos } from './CharacterTodos'
import { sendCount, type AssetGameInfo } from '../../shared/api'
import { SentNext } from '../common/SentNext'
import { partLabel } from '../../core/methods/pixel/rigNames'
import { AGY_ONE_DIRECTION, PIXEL_LOGICAL_SIZE_MAX, RUN_TOOL_LABELS, type OverlapCell, type RigRunJob, type RunCell, type RunLog, type RunResult, type RunTask, type RunTool, type RunView } from '../../shared/runs'
import { DIRECTION_WORDS as RIG_DIRECTION_WORDS, DIRECTION_SET_LABELS, DIRECTION_SETS, DIRECTIONS_STAGE, partsStageDirection, RIG_STAGES, type Direction, type DirectionPicture, type DirectionSetName } from '../../shared/rig'
import type { AssetFinishView, CellPoint, InputVersionRef, PixelGridResult, StageGraph, StageResult, StageVersionRow, StageView } from '../../shared/stages'
import { RunLoginHelp } from '../common/RunLoginHelp'
import { ModelNextActions } from '../mannequin/ModelNextActions'
import { RunChoiceFields, saveTool, useRunChoice } from '../common/RunChoice'
import { useDiffCells, useImageSize, usePaintedPreview, type PaintCell } from '../common/images'
import { TopBar, useAssetRuns } from '../common/TopBar'
import {
  checkKey, ChecksCard, ConfirmCard, confirmLabel, DesignBatchCard, numberChecks, RedoCard, ResultCard, RigQualityCard, RunCard, StartCard, StoppedCard, UpstreamCard, ZoomCard,
  type InputChoice
} from './Cards'
import { DirectionStrip, Mini, SideBySide, Single, Slider, type Backdrop, type Mark } from './Picture'
import { boxText, KindCard, numbers, type Field, type FinishEditing } from './kinds/KindCard'
import { PAINT_EDITOR_STAGE } from '../../shared/paintEditor'
import { SCENE_METHOD, SCENE_STAGES, type SceneCutKey } from '../../shared/scene'
import { SCENE_EDITOR_STAGES, SCENE_SEND_WHY, type SceneSetView } from '../../shared/sceneEditor'
import { useScenePreview } from '../scene/useScenePreview'
import { ScenePlayer } from '../scene/ScenePlayer'
import { useSceneRender } from '../scene/SceneRenderCard'
import { renderWithDefaults } from '../scene/renderWithDefaults'
import { SceneAiRequestCard, SceneResultCard, sceneDetail } from '../scene/SceneAiCards'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import type { BodyPlanItem } from '../../shared/mannequinLibrary'
import { DIRECTION_WORDS } from '../scene/sceneValues'
import type { SceneAiTask, SceneRunAccept } from '../../shared/sceneRuns'
import type { PaintDesignRunTask } from '../../shared/paint'
import type { PictureSetPick } from '../../shared/assetInputs'
import { CONFIRM_REASON_LIMIT, type MaterialEdge } from '../../shared/tileKinds'
import { TileCard } from './TileCard'
import { PaintScriptCard } from './PaintScriptCard'
import { AssetInputsCard } from './AssetInputsCard'
import { KIND_CARDS, KIND_JUDGED_STAGES, WEAPON_POSES } from '../../shared/kinds'
import { StateChip } from './StateChip'
import { NextAction, WorkerLine } from './NextAction'
import { JointOverlay, movedJoints } from './JointOverlay'
import { wordJosa } from '../../shared/korean'
import {
  frameTimeChange,
  brushCells, cellKey, designBatch, elapsedText, firstTask, isEnded, josa, ro, lastStoppedRun, nextVersion, overlapPicks, redoBlock, redoTask, scopeText, stageChip,
  sheetCell, stageRun, stageSub, stageWasSkipped, takesInputVersion, workerFor, workerLabel, workerScope, type RedoForm
} from './words'
import './stage.css'
import { FinishToggle, useFinishedPictures } from '../common/finish'
import { FINISH_OFF, FINISH_STEP_ON, finishWords, type FinishSettings } from '../../shared/finish'
import { useFocusCount } from '../useFocus'
import { StepChips } from '../common/StepChips'
import { CheckSettingsMenu, confirmOffWords, turnCheck, useCheckSettings } from './CheckSettings'
import { rowOffKey, settingByKey } from '../../shared/checkSettings'

export interface StageScreenProps {
  root: string
  assetId: string
  assetName: string
  stageId: string
  note: string | null
  /** 06 자세 and 04 프레임: the cuts picked in the editor's timeline, opening 정한 컷만 다시 with them. */
  cuts?: string[]
  todoFocus?: TodoFocus
  onTodo: (todo: CharacterTodo) => void
  onLibrary: () => void
  /** Starts a character from the cut being viewed in a confirmed 04 render. */
  onCreateFromRender: (source: { version: InputVersionRef; set: SceneSetView; cut: SceneCutKey }) => void
  onStage: (stageId: string, note?: string, todoFocus?: TodoFocus) => void
  /** Opens the editor on a stage's draft: 04 손질, 04 프레임 and 06 자세 of the M6a kinds, or 05–07 of a rig character (04 until they have one). */
  onEditor: (stageId: string, method: string, note?: string) => void
  onMotions: () => void
  /** M12d: opens the 몸 틀 drafted from this character's 06 (「몸 틀 열기」), coming back to this stage. */
  onOpenBody: (id: string, stageId: string) => void
}

const EMPTY_FORM: RedoForm = { kind: 'reason', reason: '', painted: [], count: 3, inputVersion: null, cuts: [] }
const DIRECTION_CHOICES = [
  ['n', 'e', 's', 'w'],
  ['ne', 'sw', 'nw']
] as const

type CompareWith = { kind: 'version'; version: number } | { kind: 'input' }

function refText(ref: Pick<InputVersionRef, 'stageId' | 'version'> | null | undefined, labels: Map<string, string>): string | null {
  if (!ref) return null
  return `${labels.get(ref.stageId) ?? ref.stageId} v${ref.version}`
}

function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!on) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [on])
  return now
}

/**
 * The profile line and the last bundle sent; read again whenever a version is sent (`key` changes), when the
 * window comes back to the front (the game may have written a newer profile), and on 다시 읽기 after a failure.
 */
function useGameInfo(root: string, assetId: string, key: string): { info: AssetGameInfo | null; error: string | null; reload: () => void } {
  const [info, setInfo] = useState<AssetGameInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tries, setTries] = useState(0)
  const focus = useFocusCount()
  useEffect(() => {
    let live = true
    void window.aixelExport.gameInfo({ root, assetId }).then((r) => {
      if (!live) return
      if (!r.ok) return setError(r.error)
      setError(null)
      setInfo(r.info)
    })
    return () => {
      live = false
    }
  }, [root, assetId, key, tries, focus])
  return { info, error, reload: () => setTries((n) => n + 1) }
}

export function StageScreen(props: StageScreenProps): React.JSX.Element {
  const { root, assetId, stageId } = props
  const [graph, setGraph] = useState<StageGraph | null>(null)
  const [stages, setStages] = useState<StageView[]>([])
  const [error, setError] = useState<string | null>(null)
  // A message belongs to the stage it was said on: an answer arriving after a switch does not show on another stage.
  const [said, setSaid] = useState<{ stageId: string; text: string | null }>({ stageId, text: props.note })
  const [busy, setBusy] = useState(false)
  const [relist, setRelist] = useState(0)
  const runs = useAssetRuns(root, assetId)

  useEffect(() => {
    let live = true
    void window.aixelStages.listStages({ root, assetId }).then((r) => {
      if (!live) return
      if (!r.ok) return setError(r.error)
      setGraph(r.graph)
      setStages(r.stages)
    })
    const off = window.aixelStages.onStageChanged((stage) => {
      if (stage.assetId !== assetId) return
      setStages((list) => list.map((s) => (s.def.id === stage.def.id ? stage : s)))
    })
    return () => {
      live = false
      off()
    }
  }, [root, assetId, relist])

  // Opening a stage makes its draft ready (04 starts from 03) and keeps it watched.
  useEffect(() => {
    void window.aixelStages.openStage({ root, assetId, stageId }).then((r) => {
      if (r.stage) {
        const opened = r.stage
        setStages((list) => list.map((s) => (s.def.id === opened.def.id ? opened : s)))
      }
      if (!r.ok) setSaid({ stageId, text: r.error })
    })
  }, [root, assetId, stageId])

  useEffect(() => setSaid({ stageId, text: props.note }), [props.note, stageId])

  const stage = stages.find((s) => s.def.id === stageId) ?? null
  const labels = useMemo(() => new Map(stages.map((s) => [s.def.id, s.def.label])), [stages])

  const applyStage = useCallback((r: StageResult, on: string) => {
    if (r.stage) {
      const next = r.stage
      setStages((list) => list.map((s) => (s.def.id === next.def.id ? next : s)))
    }
    setSaid({ stageId: on, text: r.ok ? r.message : r.error })
  }, [])

  if (error) {
    return (
      <div className="app">
        <TopBar crumbs={[{ label: '라이브러리', onClick: props.onLibrary }, { label: props.assetName }]} root={root} />
        <p className="note page">단계를 열지 못했습니다: {error}</p>
      </div>
    )
  }
  if (!graph || !stage) {
    return (
      <div className="app">
        <TopBar crumbs={[{ label: '라이브러리', onClick: props.onLibrary }, { label: props.assetName }]} root={root} />
        <p className="note page">단계를 읽는 중입니다…</p>
      </div>
    )
  }
  return (
    <StageBody
      {...props}
      key={`${assetId}/${stage.def.id}`}
      graph={graph}
      onGraphChanged={() => setRelist((n) => n + 1)}
      stage={stage}
      stages={stages}
      labels={labels}
      runs={runs}
      message={said.stageId === stage.def.id ? said.text : null}
      setMessage={(text) => setSaid({ stageId: stage.def.id, text })}
      busy={busy}
      setBusy={setBusy}
      applyStage={applyStage}
    />
  )
}

interface BodyProps extends StageScreenProps {
  graph: StageGraph
  /** Reads the stage list again (a direction set added 07). */
  onGraphChanged: () => void
  stage: StageView
  stages: StageView[]
  labels: Map<string, string>
  runs: RunView[]
  message: string | null
  setMessage: (m: string | null) => void
  busy: boolean
  setBusy: (b: boolean) => void
  applyStage: (r: StageResult, stageId: string) => void
}

function StageBody(p: BodyProps): React.JSX.Element {
  const { stage, graph, stages, labels, runs, root, assetId } = p
  const target = useMemo(() => ({ root, assetId, stageId: stage.def.id }), [root, assetId, stage.def.id])
  const stagePage = useRef<HTMLDivElement>(null)
  // M19 검사 켜고 끄기: the asset's settings (asset line), a row just turned off (되돌리기), and 할 일 read again after a change.
  const [checksOpen, setChecksOpen] = useState(false)
  const [checksRevision, setChecksRevision] = useState(0)
  const checkSettings = useCheckSettings({ root, assetId }, 0)
  const [checkUndo, setCheckUndo] = useState<{ key: string; label: string } | null>(null)
  const [checkBusy, setCheckBusy] = useState(false)
  const todos = useCharacterTodos({ root, assetId, current: stage.def.id, runs, revision: checksRevision, enabled: graph.kind === 'character' })
  const checksChanged = (): void => {
    setChecksRevision((n) => n + 1)
    p.onGraphChanged()
  }
  const turnCheckRow = async (key: string, on: boolean): Promise<void> => {
    setCheckBusy(true)
    const r = await turnCheck({ root, assetId }, key, on).catch((e: unknown) => ({ ok: false as const, error: String(e) }))
    setCheckBusy(false)
    if (!r.ok) return p.setMessage(`검사 설정을 저장하지 못했습니다: ${r.error}`)
    checkSettings.set(r.view)
    setCheckUndo(on ? null : { key, label: settingByKey(key)?.label ?? key })
    checksChanged()
  }
  // M12e: a 시안 request to Codex and agy shows both runs; the run card follows the first still going.
  const batch = stage.def.candidates ? designBatch(stage, runs) : []
  const run = batch.find((item) => !isEnded(item)) ?? stageRun(stage, runs)
  const going = run !== null && !isEnded(run)
  const waiting = run !== null && run.state === 'done' && run.decision === 'waiting'
  const scriptWaiting = waiting && run.worker.type === 'app'
  const paintRefine = p.graph.method === 'paint' && stage.def.id === PAINT_EDITOR_STAGE
  const paintDesign = p.graph.method === 'paint' && stage.def.candidates
  // 3D (M9): 01–03 show the off-screen preview stored per settings; 04 and 05 show the rendered set.
  const scene = p.graph.method === SCENE_METHOD
  const scenePreviewWords = useScenePreview(target, scene && SCENE_EDITOR_STAGES.includes(stage.def.id) ? stage.scene?.settingsHash ?? null : null,
    (stage.draft ?? stage.versions.at(-1))?.preview === null,
    () => void window.aixelStages.openStage(target).then((r) => p.applyStage(r, stage.def.id)))
  const designRedos = new Map<string, string | null>()
  if (stage.def.candidates) {
    for (const item of runs) {
      if (item.target.stageId !== stage.def.id) continue
      if (item.task.kind === 'redo') designRedos.set(item.runId, item.task.redo.reason)
      if (paintDesign && item.task.kind === 'method') {
        const { kind, reason, fromCandidate } = item.task.payload as PaintDesignRunTask['payload']
        if (kind === 'paint-design' && (reason || fromCandidate)) designRedos.set(item.runId, reason ?? null)
      }
    }
  }
  const stopped = run || batch.length ? null : lastStoppedRun(stage, runs)
  const now = useNow(going)

  // M20 16: a stage the app's script runs (픽셀, 정리) changes nothing on a reason alone, so 다시 요청 starts at 처음부터 다시.
  const baseKind: RedoForm['kind'] = stage.def.runner === 'script' ? 'restart' : 'reason'
  const [form, setForm] = useState<RedoForm>(p.cuts?.length ? { ...EMPTY_FORM, kind: 'cuts', cuts: p.cuts } : { ...EMPTY_FORM, kind: baseKind })
  const [confirmReason, setConfirmReason] = useState('')
  const [logicalWidth, setLogicalWidth] = useState('')
  const [logicalHeight, setLogicalHeight] = useState('')
  const [typingSize, setTypingSize] = useState(false)
  const [grid, setGrid] = useState<{ version: number; result: PixelGridResult | null } | null>(null)
  const [tileCut, setTileCut] = useState<string | null>(null)
  const [chosenDirections, setChosenDirections] = useState<Direction[] | null>(null)
  // U5 뒤 사용성 20: the parts to draw are picked by name; the run still gets their ids.
  const [hiddenParts, setHiddenParts] = useState<string[]>([])
  const [passReason, setPassReason] = useState('')
  // 다시 요청 starts from the AI, account and model of this stage's last run, else of the asset's last run.
  const lastChoice = [...runs].sort((a, b) => b.number - a.number)
    .filter((item) => item.worker.type === 'cli' && item.task.kind !== 'check' && item.target.assetId === assetId && !item.companionOf)
    .sort((a, b) => Number(b.target.stageId === stage.def.id) - Number(a.target.stageId === stage.def.id))
    .map((item) => item.worker.type === 'cli' ? item.worker.choice : null)[0] ?? null
  // M12e: agy draws new pictures only: 01 시안 (with 둘 다), 07 방향, and a kind's frame or pose sheet.
  const pickedWorker = useRunChoice(stage.def.candidates && !paintDesign ? 'pair'
    : [DIRECTIONS_STAGE, '04-frames', '06-poses'].includes(stage.def.id) ? 'pick' : 'none', lastChoice)
  const [backdrop, setBackdrop] = useState<Backdrop>('dark')
  const [split, setSplit] = useState(false)
  // Pixel 02: 나란히 at 1×, the 01 picture (a 3D render, say) beside the pixel result as the game shows them.
  const [splitOneToOne, setSplitOneToOne] = useState(false)
  const [compareWith, setCompareWith] = useState<CompareWith | null>(null)
  const [selectedCheck, setSelectedCheck] = useState<string | null>(null)
  const checksPanel = useRef<HTMLDivElement>(null)
  const statusLine = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    const target = p.todoFocus
    if (target?.kind === 'check' && target.checkKey) {
      setSelectedCheck(target.checkKey)
      checksPanel.current?.focus()
    } else if (target?.kind === 'status') {
      statusLine.current?.focus()
    }
  }, [p.todoFocus])
  const [brush, setBrush] = useState<{ erase: boolean; size: number }>({ erase: false, size: 2 })
  const [result, setResult] = useState<RunResult | null>(null)
  const [resultError, setResultError] = useState<string | null>(null)
  const [reread, setReread] = useState(0)
  const sending = useRef(false)
  const [log, setLog] = useState<RunLog | null>(null)
  const [keep, setKeep] = useState<Map<string, 'mine' | 'ai'>>(new Map())
  // M6a: finishing values typed or picked on the picture, until saved; reset when the stage's values change.
  const [finishValues, setFinishValues] = useState<Record<string, string>>({})
  const [picking, setPicking] = useState<Field | null>(null)
  const boxStart = useRef<CellPoint | null>(null)
  const finishKey = `${stage.def.id}|${JSON.stringify(stage.kindPanel?.finish ?? null)}`
  useEffect(() => {
    setFinishValues({})
    setPicking(null)
  }, [finishKey])

  // The result of a done run waits for the person; read it again when the draft or the run changes.
  const runKey = run ? `${run.runId}/${run.state}/${run.decision}/${stage.draft?.documentHash ?? ''}` : ''
  useEffect(() => {
    setResultError(null)
    if (!run || !waiting) return setResult(null)
    let live = true
    void window.aixelRuns.runResult(run.runId).then((r) => {
      if (!live) return
      if (!r.ok) {
        setResult(null)
        return setResultError(r.error)
      }
      setResult(r.result)
    })
    return () => {
      live = false
    }
  }, [runKey, reread])
  useEffect(() => setKeep(new Map()), [result?.aiHash, result?.draftHash])

  const logKey = run && going ? `${run.runId}/${run.progress.lastLine}/${run.state}` : ''
  useEffect(() => {
    if (!run || !going) return setLog(null)
    let live = true
    void window.aixelRuns.runLog(run.runId).then((l) => live && setLog(l))
    return () => {
      live = false
    }
  }, [logKey])

  // ── 입력과 비교 ──
  const inputStage = stage.def.inputs[0] ? stages.find((s) => s.def.id === stage.def.inputs[0]) ?? null : null
  const input: InputChoice | null = inputStage ? { label: inputStage.def.label, versions: inputStage.versions.map((v) => v.version) } : null
  const startedFrom = stage.draft?.startedFrom ?? null
  const startedPreview = (() => {
    if (!startedFrom) return null
    return inputPreview(stages, stage.def.id, startedFrom.stageId, startedFrom.version)
  })()
  const latest = stage.versions.at(-1) ?? null
  const compare: CompareWith | null = compareWith ?? (latest ? { kind: 'version', version: latest.version } : startedFrom ? { kind: 'input' } : null)
  const comparePreview = compare?.kind === 'version' ? stage.versions.find((v) => v.version === compare.version)?.preview ?? null : startedPreview
  const compareLabel = compare?.kind === 'version' ? `${latest && compare.version === latest.version ? '이전 판' : '판'} v${compare.version}` : refText(startedFrom, labels) ?? ''
  const activeTile = stage.kindPanel?.tileCuts?.find(({ id }) => id === tileCut)
    ?? (stage.kindPanel?.panel === 'material' ? stage.kindPanel.tileCuts?.[0] : undefined)
  const selectTile = (cut: string): void => {
    setTileCut(cut)
    setForm((current) => ({ ...current, painted: [] }))
  }
  const selectEdge = (cut: string, edge: MaterialEdge, side: number): void => {
    setTileCut(cut)
    setForm((current) => ({ ...current, kind: 'painted', painted: Array.from({ length: side }, (_, i) => {
      if (edge === 'left' || edge === 'right') return { x: edge === 'left' ? 0 : side - 1, y: i }
      return { x: i, y: edge === 'top' ? 0 : side - 1 }
    }) }))
  }
  const shownPreview = activeTile?.preview ?? stage.draft?.preview ?? latest?.preview ?? null
  // 07 판 비교: the compared version's row; the input it started from is the base picture alone.
  const baseDirection = (latest?.directionPictures ?? stage.directionPictures)?.find((d) => d.kind === 'base')?.direction ?? null
  const compareRowLabel = compare?.kind === 'version' ? `${compareLabel} · 방향마다` : `${compareLabel} · 기준 그림`
  const comparedPictures = compare?.kind === 'version' ? stage.versions.find((v) => v.version === compare.version)?.directionPictures ?? null
    : startedPreview && baseDirection ? [{ direction: baseDirection, kind: 'base' as const, preview: startedPreview }] : null
  const size = useImageSize(shownPreview)
  const diff = useDiffCells(graph.method === 'paint' || scene ? null : comparePreview, stage.draft?.preview ?? null)
  // M14b: previews of pictures that go to the game show 「마무리 후」 unless 「마무리 전」 is chosen; checks stay on the drawn picture.
  const finishFrame = stage.frameSheet ? { width: stage.frameSheet.width, height: stage.frameSheet.height } : undefined
  const [finishedShown, finishedDraft, finishedCompare] = useFinishedPictures([shownPreview, stage.draft?.preview ?? null, comparePreview], stage.finish, finishFrame)
  const finishedDirections = useFinishedPictures(stage.directionPictures?.map(({ preview }) => preview) ?? [], stage.finish)
  const finishedCompared = useFinishedPictures(comparedPictures?.map(({ preview }) => preview) ?? [], stage.finish)
  const shownDirections = stage.directionPictures?.map((d, i) => ({ ...d, preview: finishedDirections[i] ?? d.preview })) ?? null
  const shownCompared = comparedPictures?.map((d, i) => ({ ...d, preview: finishedCompared[i] ?? d.preview })) ?? null

  // ── 검사 표시 ──
  const numbered = numberChecks(stage.checks)
  const allNumbered = [...numbered.failing, ...numbered.notices]
  const chosen = allNumbered.find((n) => checkKey(n.check) === selectedCheck) ?? null
  // 07: a check names its direction's frame; zoom into that picture, not the document's first cut.
  const checkPreview = chosen?.check.frameId ? stage.directionPictures?.find((d) => d.frameId === chosen.check.frameId)?.preview ?? null : null
  const areaRows = chosen ? [chosen] : allNumbered.filter(({ check }) => check.areas?.length)
  const areaMarks: Mark[] = areaRows.flatMap(({ check, n }) => (check.areas ?? []).slice(0, 40).map((area, i) => ({
    key: `area-${check.id}-${i}`, cell: area, width: area.width, height: area.height, label: i === 0 ? `${n} ${check.label}` : null, strong: true
  })))
  const checkMarks: Mark[] = areaMarks.length ? areaMarks : chosen
    ? chosen.check.cells.slice(0, 40).flatMap((at, i) => {
      const cell = sheetCell(stage.frameSheet, chosen.check.frameId, at)
      return cell ? [{ key: `c${i}`, cell, label: i === 0 ? `${chosen.n} ${chosen.check.label}` : null, strong: true }] : []
    })
    : []

  // ── 칠하기 ──
  const painting = form.kind === 'painted' && !stage.def.candidates && !going && !waiting && stage.draft !== null
  const paintSet = useMemo(() => new Map(form.painted.map((c) => [`${c.x},${c.y}`, c])), [form.painted])
  const paintCell = (cell: CellPoint): void => {
    if (!size) return
    const next = new Map(paintSet)
    for (const c of brushCells(cell, brush.size, size.width, size.height)) {
      if (brush.erase) next.delete(`${c.x},${c.y}`)
      else next.set(`${c.x},${c.y}`, c)
    }
    setForm({ ...form, painted: [...next.values()] })
  }

  // ── 실행 요청 ──
  // A kind stage (05, 06, 04 프레임) opens with a copy of its input as the draft; the core says whether it still needs its first run.
  const firstRun = !!stage.kindPanel?.firstRun || (!stage.draft && stage.versions.length === 0 && !(stage.design && stage.design.candidates.length > 0))
  const directionStage = stage.def.id === DIRECTIONS_STAGE
  // 직접 고치기 always opens this stage's own draft (05, 06, 07 too: the part rig screen); with none yet it says why.
  const ownDraft = stage.draft !== null || stage.versions.length > 0
  const editWhy = ownDraft ? null : stage.def.runner === 'human' ? '앞 단계를 확정하면 고칠 작업본이 생깁니다.' : '이 단계를 한 번 실행하면 고칠 작업본이 생깁니다.'
  const directionAllowed: readonly Direction[] = DIRECTION_SETS[p.graph.directionSet ?? 'top-down'].allowed
  const directions = (chosenDirections ?? (latest?.directionPictures ?? stage.directionPictures ?? [])
    .filter(({ kind }) => kind === 'drawn').map(({ direction }) => direction))
    .filter((direction) => direction !== baseDirection && directionAllowed.includes(direction))
  const partsStage = stage.def.id === RIG_STAGES[1]
  // M10f: a direction's 08 is cut and checked like 06 (no AI review or hidden-part drawing there yet).
  const directionParts = stage.def.id.startsWith('08-parts-')
  const ordinaryTask = firstRun ? firstTask(stage, form.count) : redoTask(stage, form)
  const task: RunTask = directionStage && (ordinaryTask.kind === 'stage' || ordinaryTask.kind === 'redo') ? { ...ordinaryTask, directions }
    : ordinaryTask.kind === 'redo' && activeTile && stage.kindPanel?.panel === 'tileset' ? { ...ordinaryTask, tileCut: activeTile.id } : ordinaryTask
  const requestTask: RunTask = paintDesign ? {
    kind: 'method', payload: {
      kind: 'paint-design', count: form.count,
      ...(!firstRun && form.kind !== 'restart' && stage.design?.pickedId ? { fromCandidate: stage.design.pickedId } : {}),
      ...(!firstRun && form.reason.trim() ? { reason: form.reason.trim() } : {})
    } satisfies PaintDesignRunTask['payload']
  } : task
  const tileRedo = stage.def.redoRunner === 'ai' && task.kind === 'redo' && (task.redo.kind === 'reason' || task.redo.kind === 'painted')
  const pixel02 = graph.method === 'pixel' && stage.def.id === '02-pixel'
  const pixelOneToOne = pixel02 && split && splitOneToOne
  // 3D 04/05: the scene's render script runs as the app's off-screen render job.
  const sceneRenderStage = scene && (stage.def.id === SCENE_STAGES.render || stage.def.id === SCENE_STAGES.motion)
  const worker = tileRedo ? { type: 'cli' as const, choice: pickedWorker.choice }
    : sceneRenderStage ? { type: 'app' as const, job: 'render' as const, name: stage.def.label } : workerFor(stage.def, pickedWorker.choice)
  const pickInput = takesInputVersion(stage, task)
  const inputVersion = pickInput ? form.inputVersion : null
  // A run on the draft names the input version the draft started from, not the newest one.
  const draftInput = stage.draft?.startedFrom && input && stage.def.inputs.includes(stage.draft.startedFrom.stageId) ? stage.draft.startedFrom.version : null
  const pixelGrid = graph.method === 'pixel' && graph.kind === 'character' && stage.def.id === '02-pixel' &&
    (task.kind === 'stage' || (task.kind === 'redo' && task.redo.kind === 'restart'))
  const gridVersion = inputVersion ?? input?.versions.at(-1)
  const gridResult = grid?.version === gridVersion ? grid?.result : undefined
  const gridBusy = grid?.result === null
  const gridFound = gridResult?.ok && !('skipped' in gridResult) ? gridResult : undefined
  const logicalSize = pixelGrid && (logicalWidth || logicalHeight) ? { width: Number(logicalWidth), height: Number(logicalHeight) } : undefined
  const logicalWhy = logicalSize && ![logicalSize.width, logicalSize.height].every((n) => Number.isInteger(n) && n >= 1 && n <= PIXEL_LOGICAL_SIZE_MAX)
    ? `논리 크기의 가로·세로를 각각 1~${PIXEL_LOGICAL_SIZE_MAX}칸으로 적어 주세요.`
    : logicalSize && gridFound && (logicalSize.width > gridFound.source.width || logicalSize.height > gridFound.source.height)
      ? '논리 크기를 원본 PNG 이하로 적어 주세요.' : null
  const probeGrid = async (onlyFromScene = false): Promise<void> => {
    if (!gridVersion || gridBusy) return
    setGrid({ version: gridVersion, result: null })
    try {
      const result = await window.aixelStages.probePixelGrid(target, gridVersion, onlyFromScene)
      setGrid({ version: gridVersion, result })
    } catch (error) {
      setGrid({ version: gridVersion, result: { ok: false, error: error instanceof Error ? error.message : String(error) } })
    }
  }
  const fitText = gridFound ? `기준 키 ${gridFound.characterHeight}칸에 맞는 크기는 ${gridFound.suggested.width}×${gridFound.suggested.height}칸입니다.` : ''
  const gridText = gridBusy ? '시안의 픽셀 격자를 검사합니다…'
    : !gridVersion ? '격자를 검사할 01 확정 판이 필요합니다.'
    : gridFound ? gridFound.fromScene
      ? `${gridFound.coarse ? `찾은 ${gridFound.logical.width}×${gridFound.logical.height}칸 격자는 확신이 낮고 너무 거칠어 쓰지 않습니다. `
          : gridFound.found ? `${gridFound.logical.width}×${gridFound.logical.height}칸 격자를 찾았습니다. 쓰려면 그림 칸 크기에서 고르세요. ` : ''}${
        gridFound.suggested.width === gridFound.source.width && gridFound.suggested.height === gridFound.source.height
          ? `v${gridVersion}은 3D 렌더라 격자 대신 기준 키로 맞춥니다. 본체가 기준 키 ${gridFound.characterHeight}칸보다 작아, 「자동」이면 원본 ${gridFound.source.width}×${gridFound.source.height}px를 그대로 씁니다.`
          : `v${gridVersion}은 3D 렌더라 격자 대신 기준 키로 맞춥니다. 「자동」이면 ${gridFound.suggested.width}×${gridFound.suggested.height}칸으로 줄여 기준 키 ${gridFound.characterHeight}칸에 맞춥니다.`}`
      : gridFound.coarse
        ? `v${gridVersion}에서 찾은 ${gridFound.logical.width}×${gridFound.logical.height}칸 격자는 확신이 낮고 거칩니다. 그대로 보내면 큰 블록이 될 수 있습니다. ${fitText}`
        : gridFound.found
          ? `v${gridVersion}에서 ${gridFound.logical.width}×${gridFound.logical.height}칸 격자를 찾았습니다. ${fitText}`
          : `v${gridVersion}에서 격자를 찾지 못했습니다. 원본 ${gridFound.source.width}×${gridFound.source.height}px를 줄일 크기를 고를 수 있습니다. ${fitText}`
    : gridResult && !gridResult.ok ? gridResult.error : '칸을 복원하기 어렵다면 그림 칸 크기를 골라 줄일 수 있습니다.'
  // A design taken from a 3D render is checked as soon as 02 offers it. Other designs wait for the button.
  useEffect(() => {
    if (pixelGrid && gridVersion && grid?.version !== gridVersion) void probeGrid(true)
  }, [pixelGrid, gridVersion])
  // M15c: common sizes as chips, each kept to the design's shape once its size is known; typing comes after them.
  const sizeSteps = (() => {
    const steps: { value: string; text: string }[] = [{ value: '', text: gridFound?.fromScene ? `자동 ${gridFound.suggested.width}×${gridFound.suggested.height}` : '자동' }]
    const add = (w: number, h: number, text: string): void => {
      const value = `${w}×${h}`
      if (w >= 1 && h >= 1 && w <= PIXEL_LOGICAL_SIZE_MAX && h <= PIXEL_LOGICAL_SIZE_MAX && !steps.some((st) => st.value === value)) steps.push({ value, text })
    }
    if (!gridFound) return steps
    if (gridFound.found && !gridFound.coarse) add(gridFound.logical.width, gridFound.logical.height, `찾은 격자 ${gridFound.logical.width}×${gridFound.logical.height}`)
    if (!gridFound.fromScene) add(gridFound.suggested.width, gridFound.suggested.height, `기준 키 맞춤 ${gridFound.suggested.width}×${gridFound.suggested.height}`)
    const { width, height } = gridFound.source
    for (const n of [32, 48, 64, 96, 128]) {
      if (n > width) break
      const h = Math.max(1, Math.round(n * height / width))
      add(n, h, `${n}×${h}`)
    }
    return steps
  })()
  const gridPick = pixelGrid ? <div className="pixel-grid-options">
    <div>
      <button type="button" className="btn btn-sm" disabled={!gridVersion || gridBusy} onClick={() => void probeGrid(false)}>시안 격자 검사</button>
      {typingSize ? <>
        <label>가로 <input type="number" min={1} max={PIXEL_LOGICAL_SIZE_MAX} step={1} value={logicalWidth}
          placeholder={gridFound?.fromScene ? String(gridFound.suggested.width) : '자동'} onChange={(event) => setLogicalWidth(event.target.value)} /></label>
        <label>세로 <input type="number" min={1} max={PIXEL_LOGICAL_SIZE_MAX} step={1} value={logicalHeight}
          placeholder={gridFound?.fromScene ? String(gridFound.suggested.height) : '자동'} onChange={(event) => setLogicalHeight(event.target.value)} /></label>
        <button type="button" className="step-chips-type" onClick={() => setTypingSize(false)}>크기 칩으로</button>
      </> : <>
        <StepChips label="그림 칸 크기" value={logicalWidth || logicalHeight ? `${logicalWidth}×${logicalHeight}` : ''} steps={sizeSteps}
          onPick={(value) => { const [w = '', h = ''] = value ? value.split('×') : []; setLogicalWidth(w); setLogicalHeight(h) }} />
        <button type="button" className="step-chips-type" onClick={() => setTypingSize(true)}>직접 적기</button>
      </>}
    </div>
    <p className="hint" aria-live="polite">{gridText}</p>
  </div> : null
  const inputText = input ? `${input.label} v${inputVersion ?? (pickInput ? null : draftInput) ?? input.versions.at(-1) ?? '?'}` : null
  // Before a run the AI, 계정 and 모델 fields sit right under 범위, so the line names the AI only and keeps its height.
  const scope = scopeText(stage, task, inputText, workerLabel(worker))
  const stageWhy = firstRun
    ? going || waiting ? '이 단계의 실행이 끝난 뒤 요청할 수 있습니다.' : stage.redoWhy
    : redoBlock(stage, form, run)
  const tileWhy = tileRedo && stage.kindPanel?.panel === 'tileset' && !activeTile ? '고칠 타일을 골라 주세요.' : null
  const directionWhy = !directionStage ? null : !directions.length ? '그릴 방향을 하나 이상 골라 주세요.'
    : worker.type === 'cli' && worker.choice.tool === 'agy' && directions.length > 1 ? AGY_ONE_DIRECTION : null
  // M10c: 05 from the model starts from the newest confirmed 모형 fitted to the 04 version picked (core runs.ts).
  const modelStage = stage.def.id === '05-joints' && stage.def.inputs.includes(MANNEQUIN_STAGE) ? stages.find((s) => s.def.id === MANNEQUIN_STAGE) : undefined
  const touchVersion = inputVersion ?? input?.versions.at(-1) ?? null
  const fittedModel = modelStage && pickInput && touchVersion !== null
    ? [...modelStage.versions].reverse().find((v) => v.inputs.every((ref) => ref.stageId !== '04-touch' || ref.version === touchVersion)) ?? null
    : undefined
  const modelWhy = fittedModel === null ? `04 v${touchVersion}에 맞춘 확정 모형이 없습니다. 모형 단계에서 04 v${touchVersion}에 맞춰 확정해 주세요.` : null
  const runInput = input && fittedModel ? { ...input, model: fittedModel.version } : input
  const sendWhy = stageWhy ?? directionWhy ?? tileWhy ?? modelWhy ?? logicalWhy ?? (worker.type === 'cli' ? pickedWorker.why : null)
  const send = async (requested: RunTask = requestTask, scriptInput?: number): Promise<void> => {
    // A second press before the run shows up must not register a second run.
    if (sending.current || (scriptInput === undefined ? sendWhy : p.busy || going || waiting)) return
    sending.current = true
    p.setBusy(true)
    try {
      if (worker.type === 'cli') saveTool(worker.choice.tool, pickedWorker.offerBoth ? pickedWorker.both : undefined)
      const started = await window.aixelRuns.startRun({
        target, task: logicalSize && (requested.kind === 'stage' || requested.kind === 'redo') ? { ...requested, logicalSize } : requested,
        worker, seenDraftHash: stage.draft?.documentHash ?? null,
        ...(pickedWorker.both && stage.def.candidates && requested.kind !== 'check' ? { withAgy: true } : {}),
        ...((scriptInput ?? inputVersion) !== null ? { inputVersion: scriptInput ?? inputVersion! } : {})
      })
      if (!started.ok) return p.setMessage(started.error)
      p.setMessage(started.message)
      setChosenDirections(null)
      setForm({ ...EMPTY_FORM, kind: form.kind === 'painted' ? baseKind : form.kind, count: form.count })
    } finally {
      sending.current = false
      p.setBusy(false)
    }
  }

  // 02/03 3D: one AI run on chosen scene values (the method's own request, no input version).
  const sendSceneEdit = async (payload: SceneAiTask): Promise<void> => {
    if (sending.current || p.busy || going || waiting || worker.type !== 'cli') return
    sending.current = true
    p.setBusy(true)
    try {
      saveTool(worker.choice.tool)
      const started = await window.aixelRuns.startRun({ target, task: { kind: 'method', payload }, worker, seenDraftHash: stage.draft?.documentHash ?? null })
      p.setMessage(started.ok ? started.message : started.error)
    } finally {
      sending.current = false
      p.setBusy(false)
    }
  }

  // M20 1: the render card's choices; 「렌더 실행」 goes up to 「할 일」 while the draft has no render.
  const sceneRender = useSceneRender({
    on: sceneRenderStage, target, readKey: (stage.methodScript?.inputs.map(({ version }) => version) ?? []).join(','),
    draftHash: stage.draft?.documentHash ?? null,
    draftInput: stage.draft?.startedFrom?.stageId === SCENE_STAGES.camera ? stage.draft.startedFrom.version : null,
    busyWhy: p.busy ? '보내는 중입니다…' : null, onSend: (payload, version) => void send({ kind: 'method', payload }, version)
  })

  const runScope = (r: RunView): string => {
    const pinned = r.inputs?.find((i) => i.stageId === stage.def.inputs[0])
    const inText = r.task.kind === 'method' ? refText(pinned, labels) : r.task.kind === 'redo' && r.task.redo.kind === 'restart' ? (pinned ? refText(pinned, labels) : inputText) : null
    return scopeText(stage, r.task, inText, workerScope(r.worker))
  }
  const runReason = (r: RunView): string | null => (r.task.kind === 'redo' ? r.task.redo.reason : r.task.kind === 'check' ? r.task.question : null)

  // The picture accepting would leave: the draft now (with what the person changed meanwhile), the AI's own cells,
  // and each overlap as picked (not picked yet: the person's colour, as it is now).
  const mergedOnDraft = !!result && !!stage.draft && (result.mineCount > 0 || result.overlaps.length > 0)
  // On an effect's sheet of cuts (흠 12) each cell goes to its cut's place on the draft's sheet.
  const onDraft = (c: RunCell): PaintCell[] => {
    const at = sheetCell(stage.frameSheet, c.frameId, c)
    return at ? [{ x: at.x, y: at.y, color: c.ai }] : []
  }
  const mergePaints: PaintCell[] = mergedOnDraft && result
    ? [...result.aiCells.flatMap(onDraft), ...result.overlaps.filter((c) => keep.get(cellKey(c)) === 'ai').flatMap(onDraft)]
    : []
  const merged = usePaintedPreview(mergedOnDraft ? stage.draft?.preview ?? null : result?.afterPreview ?? null, mergePaints)
  const picks = result ? overlapPicks(result.overlaps, keep) : null
  const picksMissing = result ? result.overlaps.filter((c) => !keep.has(cellKey(c))).length : 0
  const accept = async (cellsOnly: boolean, detail?: SceneRunAccept, destination: 'cells' | 'underlay' = 'cells'): Promise<boolean> => {
    if (!run || !result || (destination === 'cells' && !picks)) return false
    p.setBusy(true)
    try {
      const r = await window.aixelRuns.acceptRun({
        runId: run.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: picks ?? [], destination, ...(cellsOnly ? { cellsOnly } : {}), ...(detail ? { detail } : {})
      })
      if (!r.ok) {
        p.setMessage(r.error)
        return false
      }
      const message = r.message ?? `실행 ${run.number} 결과를 작업본에 넣었습니다.`
      if (r.stage) p.applyStage({ ok: true, stage: r.stage, message }, stage.def.id)
      else p.setMessage(message)
      return true
    } finally {
      p.setBusy(false)
    }
  }
  const [underlayRun, setUnderlayRun] = useState<string | null>(null)
  const takeUnderlay = async (): Promise<void> => {
    if (!run) return
    const runId = run.runId
    // Only a take that went through leads to tracing; a refused one leaves the run for an ordinary accept.
    if (await accept(false, undefined, 'underlay')) setUnderlayRun(runId)
  }
  const discard = async (): Promise<void> => {
    if (!run) return
    p.setBusy(true)
    try {
      const r = await window.aixelRuns.discardRun(run.runId)
      p.setMessage(r.ok ? r.message ?? `실행 ${run.number} 결과를 버렸습니다. 기록은 남습니다.` : r.error)
    } finally {
      p.setBusy(false)
    }
  }
  // ── 다시 검사 (04): the app's Python checks on the draft now, queued like any run, no version made ──
  const checkRun = runs.filter((r) => r.target.stageId === stage.def.id && r.task.kind === 'check' && r.worker.type === 'app').sort((a, b) => b.number - a.number)[0] ?? null
  const checking = checkRun !== null && !isEnded(checkRun)
  // Rows judged on another picture say so in their amount (core: recheck.ts staleChecks).
  const stale = (stage.checks?.checks ?? []).some((c) => c.amount === '다시 검사 필요')
  // 다시 검사 also on finishing stages (05, 06): their 마무리 검사 row says 「다시 검사 필요」 once the draft changed.
  const recheck = !directionStage && (stage.def.editable || KIND_JUDGED_STAGES.includes(stage.def.id)) && stage.checks && !firstRun ? {
    why: checking ? '검사하는 중입니다…' : p.busy ? '보내는 중입니다…' : !stage.draft ? '검사할 작업본이 없습니다.' : !stale ? '검사 값이 모두 지금 작업본의 것입니다.' : null,
    note: !checking && checkRun?.state === 'failed' ? `실행 ${checkRun.number} 검사 실패 · ${checkRun.failure?.reason ?? '까닭을 남기지 않았습니다.'}` : null,
    onRun: () => void runCheck()
  } : null
  // 06 자세: the model that drew the poses (the first run, or a later 정한 컷만 다시 or 처음부터 다시) may not review them.
  const posesStage = stage.kindPanel?.panel === 'poses'
  const drawn = runs.filter((item) => item.target.stageId === stage.def.id && item.task.kind !== 'check' &&
    item.worker.type === 'cli' && item.decision === 'accepted').sort((a, b) => b.number - a.number)
  const reviewer = directionStage || partsStage ? drawn[0]?.worker
    : posesStage ? (drawn.find((item) => item.task.kind === 'redo' && (item.task.redo.kind === 'cuts' || item.task.redo.kind === 'restart')) ??
        drawn.filter((item) => item.task.kind === 'stage').at(-1))?.worker
      : undefined
  // The other model's review (06 부위 검토, 07 방향 검토) runs as a check; when it fails, why stays beside its button.
  const reviewRun = runs.filter((item) => item.target.stageId === stage.def.id && item.task.kind === 'check' && item.worker.type === 'cli')
    .sort((a, b) => b.number - a.number)[0] ?? null
  const reviewFailed = reviewRun?.state === 'failed'
    ? `실행 ${reviewRun.number} 검토 실패 · ${reviewRun.failure?.reason ?? '까닭을 남기지 않았습니다.'}${reviewRun.failure?.detail ? ` · ${reviewRun.failure.detail}` : ''}`
    : null
  const pickedTool = pickedWorker.choice.tool
  // agy does not review: with agy picked, the review goes to the model that did not draw (Codex unless Codex drew).
  const reviewTool = pickedTool === 'agy' ? reviewer?.type === 'cli' && reviewer.choice.tool === 'codex' ? 'claude' : 'codex'
    : reviewer?.type === 'cli' && reviewer.choice.tool === pickedTool
    ? pickedTool === 'claude' ? 'codex' : 'claude'
    : pickedTool
  // The account and model picked here belong to the picked tool; the other model reviews with its own CLI defaults.
  const reviewChoice = reviewTool === pickedTool ? pickedWorker.choice : { tool: reviewTool, account: null, model: null, effort: null }
  const runCheck = async (review = false, draftHash = stage.draft?.documentHash): Promise<void> => {
    if (!draftHash || sending.current) return
    sending.current = true
    p.setBusy(true)
    try {
      const started = await window.aixelRuns.startRun({
        target, task: { kind: 'check', question: review ? '지금 작업본의 그림을 검토합니다' : '알림 검사를 지금 작업본으로 다시 합니다' },
        worker: review ? { type: 'cli', choice: reviewChoice } : { type: 'app', job: 'script', name: `${stage.def.label} 검사` },
        seenDraftHash: draftHash
      })
      if (!started.ok) p.setMessage(started.error)
    } finally {
      sending.current = false
      p.setBusy(false)
    }
  }
  // 흠 23: a finishing stage that opens with 「다시 검사 필요」 (05 started again from a new 04, which keeps its values)
  // checks itself once per draft, as a save does; the person no longer meets 「막힘」 for a button press. A failed
  // check is not run again on its own: its reason stays beside 다시 검사.
  const autoChecked = useRef(new Set<string>())
  const autoCheck = KIND_JUDGED_STAGES.includes(stage.def.id) && recheck?.why === null && checkRun?.state !== 'failed' && stage.draft
    ? stage.draft.documentHash : null
  useEffect(() => {
    if (!autoCheck || autoChecked.current.has(autoCheck)) return
    autoChecked.current.add(autoCheck)
    void runCheck(false, autoCheck)
  }, [autoCheck])
  const pickedLook =chosen?.check.id.startsWith('look-') && chosen.check.amount !== '지난 결과' ? chosen.check : null
  const partsToDraw = hiddenParts.filter((id) => stage.partIds?.includes(id))
  // Each 06 action keeps one line under it: why it is off, otherwise what it does (the line never comes and goes).
  const rigBusyWhy = going || waiting ? '이 단계의 실행이 끝난 뒤 할 수 있습니다' : p.busy ? '처리하는 중입니다…' : null
  const poseFinish = stage.kindPanel?.finish?.kind === 'poses' ? stage.kindPanel.finish : null
  const poseLookWhy = rigBusyWhy ?? (!poseFinish || WEAPON_POSES.some((pose) => !poseFinish.poses[pose].grip || !poseFinish.poses[pose].tip)
    ? '네 자세에 잡는 점과 끝점을 모두 찍은 뒤 검토를 요청할 수 있습니다' : null)
  const drawWhy = rigBusyWhy ?? pickedWorker.why ?? (!partsToDraw.length ? '그릴 부위를 골라 주세요' : partsToDraw.length > 9 ? '한 번에 9개 부위까지 그릴 수 있습니다' : null)
  const lookPart = pickedLook?.text.split(' · ')[0] ?? ''
  // M19 (review 5): the AI review is what 「다른 모델의 검토」 and 「방향 그림」 turn off; the app's own checks still run.
  // Read from the asset's setting, not the stage's checksOff: that lists only rows the stage left out, none before a review.
  const reviewKey = partsStage ? 'look' : directionStage ? 'directions' : null
  const reviewOffWhy = reviewKey && checkSettings.view?.off.includes(reviewKey)
    ? `${settingByKey(reviewKey)?.label ?? reviewKey} 검사를 꺼 두어 요청하지 않습니다. 위 「검사」에서 켜면 요청할 수 있습니다` : null
  // Until the setting is read the review may be off: hold the button (M19b review 1).
  const reviewReadWhy = reviewKey && !checkSettings.view
    ? checkSettings.error ? `검사 설정을 읽지 못해 요청하지 않습니다: ${checkSettings.error}` : '검사 설정 읽는 중입니다…' : null
  const reviewWhy = rigBusyWhy ?? reviewOffWhy ?? reviewReadWhy
  const fixWhy = rigBusyWhy ?? reviewOffWhy ?? pickedWorker.why
  // M19c review 1: 07 has no 다시 검사, so with its AI review off the review's place runs the app's own direction checks
  // (size, floor, palette) without a model.
  const directionRecheck = directionStage && reviewOffWhy !== null
  const directionRecheckWhy = rigBusyWhy ?? (checking ? '검사하는 중입니다…' : null)
  const directionRecheckFailed = !checking && checkRun?.state === 'failed'
    ? `실행 ${checkRun.number} 검사 실패 · ${checkRun.failure?.reason ?? '까닭을 남기지 않았습니다.'}` : null
  const passWhy = rigBusyWhy ?? (!passReason.trim() ? '넘어가는 까닭을 적어 주세요' : null)
  // M12d (design-m12d 1-3): 「부위로 몸 틀 초안 만들기」 runs on the confirmed 06 and edits the character's 몸 틀 only.
  const partsBody = partsStage ? p.graph.partsBody ?? null : null
  const bodyRun = runs.filter((item) => item.target.stageId === stage.def.id && item.task.kind === 'body').sort((a, b) => b.number - a.number)[0] ?? null
  const bodyGoing = bodyRun !== null && !isEnded(bodyRun)
  const bodyEnded = bodyRun && isEnded(bodyRun) ? `${bodyRun.runId}:${bodyRun.state}` : null
  const graphChanged = useRef(p.onGraphChanged)
  graphChanged.current = p.onGraphChanged
  // The draft's line is read again once the run ends (the run changes the library plan, not this stage).
  useEffect(() => {
    if (bodyEnded) graphChanged.current()
  }, [bodyEnded])
  const bodyWhy = partsBody?.why ?? (bodyGoing ? `AI가 부위 ${partsBody?.parts ?? 0}개를 읽고 몸 틀 초안을 만드는 중입니다`
    : p.busy ? '처리하는 중입니다…' : pickedWorker.why)
  const bodyFailed = bodyRun && (bodyRun.state === 'failed' || bodyRun.state === 'canceled')
    ? `실행 ${bodyRun.number} ${bodyRun.state === 'failed' ? '실패' : '취소'} · ${bodyRun.failure?.reason ?? bodyRun.cancelReason ?? '까닭을 남기지 않았습니다.'}` : null
  const runBody = async (): Promise<void> => {
    if (sending.current || bodyWhy) return
    sending.current = true
    p.setBusy(true)
    try {
      saveTool(pickedTool)
      const started = await window.aixelRuns.startRun({
        target, task: { kind: 'body' }, worker: { type: 'cli', choice: pickedWorker.choice }, seenDraftHash: stage.draft?.documentHash ?? null
      })
      p.setMessage(started.ok ? started.message : started.error)
    } finally {
      sending.current = false
      p.setBusy(false)
    }
  }
  // M12d 이어서: a 직접 구성 05 is jointed by AI (`rig_set_skeleton`); 05 runs the app's script, so the card picks the AI.
  const aiJoints = stage.def.id === RIG_STAGES[0] && !!p.graph.aiJoints
  const jointsRun = aiJoints ? runs.filter((item) => item.target.stageId === stage.def.id && item.worker.type === 'cli').sort((a, b) => b.number - a.number)[0] ?? null : null
  const jointsWhy = !aiJoints ? null : !stage.draft ? '먼저 「실행」으로 05 작업본을 만든 뒤 AI로 관절을 놓습니다'
    : jointsRun && !isEnded(jointsRun) ? 'AI가 04를 보고 관절을 놓는 중입니다' : p.busy ? '처리하는 중입니다…' : pickedWorker.why
  const runJoints = async (): Promise<void> => {
    if (!stage.draft || sending.current || jointsWhy) return
    sending.current = true
    p.setBusy(true)
    try {
      saveTool(pickedTool)
      const started = await window.aixelRuns.startRun({
        target, task: { kind: 'stage' }, worker: { type: 'cli', choice: pickedWorker.choice }, seenDraftHash: stage.draft.documentHash
      })
      p.setMessage(started.ok ? started.message : started.error)
    } finally {
      sending.current = false
      p.setBusy(false)
    }
  }
  const runRigJob = async (rig: RigRunJob): Promise<void> => {
    if (!stage.draft || sending.current || pickedWorker.why) return
    sending.current = true
    p.setBusy(true)
    try {
      saveTool(pickedTool)
      const started = await window.aixelRuns.startRun({
        target, task: { kind: 'stage', rig }, worker: { type: 'cli', choice: pickedWorker.choice },
        seenDraftHash: stage.draft.documentHash
      })
      p.setMessage(started.ok ? started.message : started.error)
    } finally {
      sending.current = false
      p.setBusy(false)
    }
  }
  const passLook = async (): Promise<void> => {
    if (!stage.draft || !pickedLook || sending.current) return
    sending.current = true
    p.setBusy(true)
    try {
      const result = await window.aixelStages.passRigLook(target, {
        documentHash: stage.draft.documentHash, checkId: pickedLook.id, reason: passReason
      })
      p.applyStage(result, stage.def.id)
      if (result.ok) {
        setSelectedCheck(null)
        setPassReason('')
      }
    } finally {
      sending.current = false
      p.setBusy(false)
    }
  }
  const cancel = async (): Promise<void> => {
    if (!run) return
    // 둘 다: one 실행 취소 stops both AIs of the request.
    for (const item of batch.length ? batch.filter((b) => !isEnded(b)) : [run]) {
      const r = await window.aixelRuns.cancelRun(item.runId)
      if (!r.ok) p.setMessage(r.error)
    }
  }
  /**
   * M11d-2 (design v4 6-4): after 04 the model is fitted to the picture's painted box at the game's height angle (the
   * model's first draft). A first fit that passes the fitting check opens the model stage to look and confirm; one
   * that does not opens the editor to fit the body values by hand.
   */
  const fitModel = async (): Promise<void> => {
    const model = await window.aixelStages.openStage({ ...target, stageId: MANNEQUIN_STAGE })
    if (!model.ok || model.stage.versions.length || model.stage.state === 'upstream-changed') return
    const overlap = model.stage.checks?.checks.find(({ id }) => id === 'mannequin-overlap')
    if (overlap && !overlap.ok) return p.onEditor(MANNEQUIN_STAGE, graph.method, `체형 값을 손으로 맞춰 주세요. ${overlap.text}.`)
    p.onStage(MANNEQUIN_STAGE, `04를 확정하고 모형을 04 그림에 맞췄습니다${overlap ? ` · ${overlap.text}` : ''}. 겹쳐 보고 확정해 주세요.`)
  }
  const confirm = async (): Promise<void> => {
    if (!stage.draft) return
    p.setBusy(true)
    try {
      const note = stage.confirmReason ? { reason: confirmReason, checks: stage.confirmReason.checks } : undefined
      const result = await window.aixelStages.confirmStage(target, stage.draft.documentHash, note)
      p.applyStage(result, stage.def.id)
      if (result.ok) setConfirmReason('')
      // Confirming 07 lists one 08 stage per drawn direction; 06 opens 「부위로 몸 틀 초안 만들기」 and the 모형 may name
      // the character's plan (M12d 이어서: the 06 card stayed at 「06 부위를 확정하면」 until the asset was opened again).
      if (result.ok && (stage.def.id === DIRECTIONS_STAGE || partsStage || stage.def.id === MANNEQUIN_STAGE)) p.onGraphChanged()
      if (result.ok && stage.def.id === '04-touch' && stages.some((s) => s.def.id === MANNEQUIN_STAGE)) await fitModel()
    } finally {
      p.setBusy(false)
    }
  }
  const startDefaultRender = async (): Promise<void> => {
    if (!stage.draft || p.busy || going || sending.current) return
    sending.current = true
    p.setBusy(true)
    try {
      const result = await renderWithDefaults(target, stage.draft.documentHash)
      if (stagePage.current) p.onStage(result.stageId, result.message)
    } finally {
      sending.current = false
      p.setBusy(false)
    }
  }
  // ── 게임에 보내기 (04, the stage the bundle is made from): the confirmed version the draft is, or the latest ──
  const sentKey = stage.versions.map((v) => `${v.version}:${v.exportVersion ?? ''}`).join(',')
  const { info: game, error: gameError, reload: readGameAgain } = useGameInfo(root, assetId, sentKey)
  const exportStage = graph.exportStage ?? '04-touch'
  const pictureSet = graph.method === 'picture-set'
  const sendable = !pictureSet && !scene && latest && stage.def.id === exportStage && (isLatestDraft(stage, latest) || !stage.draft) ? latest : null
  const onEditor = stage.def.editable ? () => p.onEditor(stage.def.id, graph.method) : null
  // 흠 14: a refused send is said as an error on the send card, not in the line under the title.
  const [sendError, setSendError] = useState<{ version: number; text: string } | null>(null)
  const sendToGame = async (): Promise<void> => {
    if (!sendable || sending.current) return
    sending.current = true
    p.setBusy(true)
    try {
      const r = await window.aixelExport.sendToGame({ root, assetId }, sendable.version)
      setSendError(r.ok ? null : { version: sendable.version, text: `게임에 보내지 못했습니다. ${r.error}` })
      if (r.ok) {
        p.setMessage(r.message)
        p.onGraphChanged()
      }
    } finally {
      sending.current = false
      p.setBusy(false)
    }
  }
  const choose = async (inputStageId: string, choice: 'keep' | 'restart', selection?: PictureSetPick): Promise<void> => {
    p.setBusy(true)
    try {
      p.applyStage(await window.aixelStages.chooseUpstream(target, inputStageId, choice, selection), stage.def.id)
    } finally {
      p.setBusy(false)
    }
  }
  // M6a: values typed in the kind panel go in as one edit on the draft the person sees.
  const finishWhy = !stage.draft ? '작업본이 생긴 뒤 고칠 수 있습니다.' : p.busy ? '처리하는 중입니다…' : null
  // Saved or undone values are checked again at once, as an accepted run is (흠 8): no 다시 검사 to press before 확정.
  // Always, even when this draft was judged before: a check saved by an older script (one that read a point on a
  // transparent cell as 「없음」) would otherwise stand for the same picture and values.
  const finishSaved = (r: StageResult): void => {
    p.applyStage(r, stage.def.id)
    if (!r.ok || !r.stage.draft || r.stage.kindPanel?.firstRun || !KIND_JUDGED_STAGES.includes(r.stage.def.id)) return
    autoChecked.current.add(r.stage.draft.documentHash)
    void runCheck(false, r.stage.draft.documentHash)
  }
  const finishEditing: FinishEditing | null = stage.kindPanel?.panel === 'effect-frames' ? null : {
    why: finishWhy,
    onSave: (finish) => {
      const hash = stage.draft?.documentHash
      if (!hash) return
      p.setBusy(true)
      void window.aixelStages.setFinish(target, finish, hash).then((r) => {
        p.setBusy(false)
        finishSaved(r)
      }, () => p.setBusy(false))
    },
    values: finishValues,
    setValues: setFinishValues,
    picking: picking?.key ?? null,
    onPick: (field) => {
      boxStart.current = null
      setPicking(field)
    },
    undoWhy: finishWhy ?? (stage.kindPanel?.lastFinishEdit ? null : '가장 최근 편집이 마무리 값 저장이 아니라 되돌릴 것이 없습니다.'),
    onUndo: () => {
      const hash = stage.draft?.documentHash
      if (!hash) return
      p.setBusy(true)
      void window.aixelStages.undoFinish(target, hash).then((r) => {
        p.setBusy(false)
        finishSaved(r)
      }, () => p.setBusy(false))
    }
  }
  // 그림에서 찍기: a cell, a cell corner, or a box dragged from the cell first pressed.
  // On a sheet of cuts the values are the first cut's: picks land there, never on a later cut (흠 12).
  const pickSize = stage.frameSheet ? { width: stage.frameSheet.width, height: stage.frameSheet.height } : size
  const pickOnPicture = (cell: CellPoint, first: boolean, corner: CellPoint): void => {
    if (!picking || !pickSize) return
    if (picking.pick !== 'edge' && (cell.x >= pickSize.width || cell.y >= pickSize.height)) return
    if (picking.pick === 'edge' && (corner.x > pickSize.width || corner.y > pickSize.height)) return
    if (picking.pick === 'box') {
      if (first || !boxStart.current) boxStart.current = cell
      const a = boxStart.current
      const box = { x: Math.min(a.x, cell.x), y: Math.min(a.y, cell.y), width: Math.abs(a.x - cell.x) + 1, height: Math.abs(a.y - cell.y) + 1 }
      setFinishValues({ ...finishValues, [picking.key]: boxText(box) })
      return
    }
    const at = picking.pick === 'edge' ? corner : cell
    setFinishValues({ ...finishValues, [picking.key]: `${at.x}, ${at.y}` })
  }
  const editTile = async (job: (hash: string) => Promise<StageResult>): Promise<void> => {
    if (!stage.draft || rigBusyWhy) return
    p.setBusy(true)
    try {
      p.applyStage(await job(stage.draft.documentHash), stage.def.id)
    } finally {
      p.setBusy(false)
    }
  }
  const pickedCells = useMemo((): CellPoint[] => {
    if (!picking || !pickSize) return []
    const text = finishValues[picking.key] ?? picking.value
    const box = picking.pick === 'box' ? numbers(text, 4) : null
    if (box) {
      const cells: CellPoint[] = []
      for (let y = box[1]; y < Math.min(pickSize.height, box[1] + box[3]); y++) {
        for (let x = box[0]; x < Math.min(pickSize.width, box[0] + box[2]); x++) cells.push({ x, y })
      }
      return cells
    }
    const xy = numbers(text, 2)
    return xy ? [{ x: Math.min(pickSize.width - 1, xy[0]), y: Math.min(pickSize.height - 1, xy[1]) }] : []
  }, [picking, finishValues, pickSize?.width, pickSize?.height])
  const pickCandidate = async (id: string): Promise<void> => {
    p.applyStage(await window.aixelStages.pickCandidate(target, id), stage.def.id)
  }

  // ── 글 ──
  // The two input versions are on screen (side by side) only while no run is going or waiting.
  const internalUpstream = stage.upstream.find((item) => !item.asset)
  const upstreamShown = stage.state === 'upstream-changed' && !!internalUpstream && !going && !waiting
  const next = nextVersion(stage)
  // The draft or the picked candidate may be exactly the latest version: then it is 확정, not 확정 전.
  const isLatest = latest !== null &&
    (stage.def.candidates ? latest.candidateId === stage.design?.pickedId : isLatestDraft(stage, latest))
  const sameAsLatest = stage.state === 'confirmed' && isLatest
  // A rig stage brought in by migration (or confirmed elsewhere) has no script checks under its draft yet. When the
  // draft is the confirmed version unchanged, 다시 검사 runs once on opening instead of a red 「다시 검사 필요」.
  const rigAutoCheck = (partsStage || directionParts || stage.def.id === RIG_STAGES[0]) && sameAsLatest && !stage.heldWhy && recheck?.why === null &&
    checkRun?.state !== 'failed' && stage.draft ? stage.draft.documentHash : null
  useEffect(() => {
    if (!rigAutoCheck || autoChecked.current.has(rigAutoCheck)) return
    autoChecked.current.add(rigAutoCheck)
    void runCheck(false, rigAutoCheck)
  }, [rigAutoCheck])
  const chip = stageChip(stage, run, stages)
  const titleLine = (() => {
    if (stage.def.candidates) {
      const n = stage.design?.candidates.length ?? 0
      if (sameAsLatest && latest) return `시안 ${n}장 · 고른 시안이 v${latest.version}${ro(latest.version)} 확정됐습니다`
      return n > 0 ? `시안 ${n}장 · 하나를 골라 확정하면 ${stage.def.label} v${next}${josa(next, '이', '가')} 됩니다` : '아직 시안이 없습니다'
    }
    if (scriptWaiting) return '스크립트 결과 · 확인하고 받아들이거나 버려 주세요'
    if (sameAsLatest && latest) return `v${latest.version} 확정 · 작업본이 확정 판과 같습니다`
    if (stage.draft) {
      const from = startedFrom && startedFrom.stageId === stage.def.id ? `v${startedFrom.version}에서 이어 고치는 중` : `${refText(startedFrom, p.labels) ?? '빈 그림'}에서 시작`
      return `작업본 · ${from} · 확정하면 v${next}${josa(next, '이', '가')} 됩니다`
    }
    return latest ? `v${latest.version} 확정` : '아직 결과 없음'
  })()
  const messageLine = (() => {
    if (p.message) return p.message
    if (run && run.state === 'queued') return `실행 ${run.number} · ${workerLabel(run.worker)} · 대기열에 있습니다. ${run.ahead ? `앞 실행 ${run.ahead}개가 끝나면 시작합니다.` : '곧 시작합니다.'}`
    if (run && going) {
      if (stage.def.candidates && run.task.kind !== 'check') {
        return `실행 ${run.number} · ${workerLabel(run.worker)} · 시안을 만들고 있습니다. 끝나면 시안을 골라 확정할 수 있습니다.`
      }
      return run.worker.type === 'app'
        ? `실행 ${run.number} · ${stage.def.label} 스크립트가 돌고 있습니다. 끝나면 결과를 보고 받아들이거나 버립니다.`
        : `실행 ${run.number} · ${workerLabel(run.worker)}가 작업본의 사본(AI 작업본)에서 고치는 중입니다. AI는 이 작업본을 건드리지 않습니다. 기다리는 동안 직접 고쳐도 됩니다.`
    }
    if (run && waiting) {
      return `실행 ${run.number} · ${workerLabel(run.worker)} · ${elapsedText(run.startedAt, 0, run.endedAt)}${run.message ? ` · 남긴 말: ${run.message}` : ''} · 받아들이기 전에는 작업본이 바뀌지 않습니다.`
    }
    if (upstreamShown && internalUpstream) {
      const c = internalUpstream
      const name = p.labels.get(c.stageId) ?? c.stageId
      return `${name}에 새 판 v${c.latest.version}${josa(c.latest.version, '이', '가')} 생겼습니다. ${frameTimeChange(c) ? `${frameTimeChange(c)}. ` : ''}지금 ${stage.def.label}${wordJosa(stage.def.label, '은', '는')} ${name} v${c.used.version}${ro(c.used.version)} 만든 것입니다. 그대로 쓸지, v${c.latest.version}에서 다시 시작할지 고르세요.`
    }
    if (stopped?.state === 'canceled') {
      if (stage.methodScript) return `실행 ${stopped.number}${josa(stopped.number, '을', '를')} 취소했습니다. 작업본은 그대로입니다.`
      return `실행 ${stopped.number}${josa(stopped.number, '을', '를')} 취소했습니다 · 작업본은 그대로입니다. AI 작업본은 버리고 기록만 남겼습니다.${stopped.lateResultRefused ? ' 취소 뒤에 온 결과는 받지 않았습니다.' : ''}`
    }
    if (stopped?.state === 'failed') {
      // 3D renders fail with a fixed headline; what to do next (e.g. 「전체 렌더를 다시 실행해 주세요」) is in the detail.
      const detail = scene && stopped.failure?.detail ? ` · ${stopped.failure.detail}` : ''
      return `실행 ${stopped.number} 실패 · ${stopped.failure?.reason ?? '까닭을 남기지 않았습니다.'}${detail}`
    }
    const lastRun = runs.find((r) => r.runId === latest?.runId)
    if (lastRun?.message) return `실행 ${lastRun.number} · ${workerLabel(lastRun.worker)}가 남긴 말: ${lastRun.message}`
    // A 3D stage has no 「다시 요청」 card, so the pixel redo reason (「새 그림을 가져와…」) is not its message.
    return stage.inputCopyWarnings?.join(' ') || (scene ? '' : stage.redoWhy ?? '')
  })()

  // ── 그림 ──
  const resultMarks: Mark[] = [
    ...(result?.overlaps ?? []).flatMap((c: OverlapCell, i) => {
      const cell = sheetCell(result?.frameSheet, c.frameId, c)
      return cell ? [{ key: `o${i}`, cell, label: i === 0 ? '겹친 칸' : null, strong: true }] : []
    }),
    // 칠한 곳만 다시: cells the AI changed outside the painted area, marked apart from the overlaps.
    ...(result?.outsidePainted ?? []).slice(0, 40).map((cell, i) => ({ key: `p${i}`, cell, label: i === 0 ? '칠한 곳 밖' : null, strong: false }))
  ]
  // 07: the directions side by side instead of one cut; the slider choices and cell counts say nothing there.
  const stripShown = !stage.def.candidates && ((waiting && !!result?.directionPictures) ||
    (!(waiting && result?.afterPreview) && !upstreamShown && !painting && !!stage.directionPictures?.length))
  const joints = waiting && result?.jointComparison && !scriptWaiting
    ? { ...result.jointComparison, moved: movedJoints(result.jointComparison.before, result.jointComparison.after) } : null
  const jointsText = joints ? `관절 ${joints.after.bones.length}개를 놓음 · ${joints.before?.bones.length ? `실행 전과 다른 관절 ${joints.moved.size}개` : '실행 전에는 관절이 없었습니다'}` : null
  const picture = (() => {
    if (stage.def.candidates) {
      return <Candidates stage={stage} redos={designRedos} backdrop={backdrop} onPick={(id) => void pickCandidate(id)} disabled={p.busy} />
    }
    if (paintRefine && waiting && result?.afterPreview) {
      return <Slider before={result.beforePreview} after={result.afterPreview} beforeLabel="AI가 받은 그림"
        afterLabel="AI가 다시 그린 그림" marks={[]} backdrop={backdrop} />
    }
    if (waiting && result?.directionPictures) {
      return <DirectionStrip pictures={result.directionPictures} label="받아들이면 이렇게 됩니다 · 방향마다" backdrop={backdrop}
        compare={comparedPictures ? { pictures: comparedPictures, label: compareRowLabel } : null} />
    }
    const sceneResult = scene && waiting ? sceneDetail(result) : null
    if (sceneResult && result) {
      const where = `${DIRECTION_WORDS[sceneResult.cut.direction]} ${sceneResult.cut.direction} · 컷 ${sceneResult.cut.frame + 1}`
      return split ? (
        <SideBySide left={result.beforePreview} right={result.afterPreview} leftLabel={`AI가 받은 장면 · ${where}`} rightLabel={`AI 장면 · ${where}`}
          leftMarks={[]} rightMarks={[]} backdrop={backdrop} caption={null} />
      ) : (
        <Slider before={result.beforePreview} after={result.afterPreview} beforeLabel={`AI가 받은 장면 · ${where}`} afterLabel={`AI 장면 · ${where}`} marks={[]} backdrop={backdrop} />
      )
    }
    if (waiting && result && result.afterPreview && joints) {
      // U2 (4): a 관절 run compares the run's own before and after, joints drawn on both.
      const left = result.beforePreview
      const leftLabel = `실행 전 원본 · ${joints.before?.bones.length ? `관절 ${joints.before.bones.length}개` : '관절 없음'}`
      const rightLabel = `AI 결과 · 관절 ${joints.after.bones.length}개`
      const before = joints.before
      const beforeOverlay = before ? (scale: number) => <JointOverlay rig={before} moved={joints.moved} side="before" scale={scale} /> : undefined
      const afterOverlay = (scale: number) => <JointOverlay rig={joints.after} moved={joints.moved} side="after" scale={scale} />
      return split ? (
        <SideBySide left={left} right={result.afterPreview} leftLabel={leftLabel} rightLabel={rightLabel} leftMarks={[]} rightMarks={[]} backdrop={backdrop} caption={null}
          leftOverlay={beforeOverlay} rightOverlay={afterOverlay} />
      ) : (
        <Slider before={left} after={result.afterPreview} beforeLabel={leftLabel} afterLabel={rightLabel} marks={[]} backdrop={backdrop}
          beforeOverlay={beforeOverlay} afterOverlay={afterOverlay} />
      )
    }
    if (waiting && result && result.afterPreview) {
      const pinned = scriptWaiting ? run.inputs?.find((i) => i.stageId === inputStage?.def.id) : null
      const inputPreview = inputStage?.versions.find((v) => v.version === pinned?.version)?.preview
      const before = stage.draft?.preview ?? inputPreview ?? result.beforePreview ?? null
      const beforeLabel = stage.draft ? '지금 작업본' : scriptWaiting ? refText(pinned, labels) ?? '입력 그림' : 'AI가 받은 그림'
      const afterLabel = scriptWaiting ? '스크립트 결과' :
        picksMissing > 0 ? `받아들이면 · 고르기 전인 겹친 칸 ${picksMissing}개는 내 것으로 보임` : '받아들이면 이렇게 됩니다'
      return split ? (
        <SideBySide left={before} right={merged} leftLabel={beforeLabel} rightLabel={afterLabel} leftMarks={[]} rightMarks={resultMarks} backdrop={backdrop} caption={null} />
      ) : (
        <Slider before={before} after={merged} beforeLabel={beforeLabel} afterLabel={afterLabel} marks={resultMarks} backdrop={backdrop} />
      )
    }
    if (upstreamShown && internalUpstream) {
      const c = internalUpstream
      const used = inputPreview(stages, stage.def.id, c.stageId, c.used.version)
      const fresh = inputPreview(stages, stage.def.id, c.stageId, c.latest.version)
      const name = p.labels.get(c.stageId) ?? c.stageId
      const marks = c.changedCells.slice(0, 40).map((cell, i) => ({ key: `u${i}`, cell, label: null, strong: false }))
      return (
        <SideBySide
          left={used}
          right={fresh}
          leftLabel={`이 판이 쓴 앞 판 · ${name} v${c.used.version}`}
          rightLabel={`새 앞 판 · ${name} v${c.latest.version}`}
          leftMarks={[]}
          rightMarks={marks}
          backdrop={backdrop}
          caption={p.graph.method === 'paint' || scene ? '왼쪽은 이 단계가 쓴 판이고 오른쪽은 새로 확정한 판입니다.' : `왼쪽은 이 단계가 쓴 ${name} v${c.used.version}, 오른쪽은 새로 확정한 v${c.latest.version}입니다. 바뀐 칸을 네모로 표시했습니다.`}
        />
      )
    }
    if (picking && stage.draft) {
      return (
        <Single
          src={stage.draft.preview}
          label={`작업본 · ${picking.label} 찍는 중`}
          marks={picking.pick === 'box' ? [] : pickedCells.map((cell) => ({ key: 'picked', cell, label: `지금 ${picking.label}`, strong: true }))}
          backdrop={backdrop}
          paint={{ cells: picking.pick === 'box' ? pickedCells : [], onCell: pickOnPicture }}
        />
      )
    }
    if (painting) {
      return (
        <Single
          src={shownPreview}
          label="작업본 · 칠할 곳을 고르는 중"
          marks={[]}
          backdrop={backdrop}
          paint={{ cells: form.painted, onCell: (cell) => paintCell(cell) }}
        />
      )
    }
    if (sceneRenderStage) {
      const makeFrom = (version: StageVersionRow | null, why: string | null, secondary = false) => stage.def.id === SCENE_STAGES.render ? {
        why,
        secondary,
        onMake: (set: SceneSetView, cut: SceneCutKey) => {
          if (version) p.onCreateFromRender({ version: { assetId, stageId: stage.def.id, version: version.version, hash: version.documentHash }, set, cut })
        }
      } : undefined
      const makeWhy = latest && (sameAsLatest || !stage.draft) ? null : `확정한 판의 그림만 쓸 수 있습니다. 먼저 v${next}${ro(next)} 확정하세요.`
      const shown = (
        <ScenePlayer target={target} version={stage.draft ? null : latest?.version ?? null}
          readKey={stage.draft?.documentHash ?? latest?.documentHash ?? 'none'}
          label={stage.draft && !sameAsLatest ? '작업본 · 확정 전' : latest ? `v${latest.version} 확정` : '작업본 없음'}
          open={chosen ? { checkId: chosen.check.id, marks: checkMarks } : null} backdrop={backdrop}
          make={makeFrom(latest, makeWhy)} />
      )
      // A version card picked for comparison plays beside the shown set, unless it holds the same set.
      const compared = compare?.kind === 'version' ? stage.versions.find((v) => v.version === compare.version) ?? null : null
      const shownHash = stage.draft?.documentHash ?? latest?.documentHash ?? null
      if (!compared || compared.documentHash === shownHash) return shown
      return (
        <div className="scene-compare">
          <ScenePlayer target={target} version={compared.version} readKey={compared.documentHash}
            label={`v${compared.version} · 비교 중`} open={null} backdrop={backdrop} make={makeFrom(compared, null, true)} />
          {shown}
        </div>
      )
    }
    if (stage.directionPictures?.length) {
      // 판 비교: the compared version's row above, unless it is the picture already shown (no draft, latest compared).
      const same = !stage.draft && compare?.kind === 'version' && compare.version === latest?.version
      return (
        <DirectionStrip pictures={shownDirections ?? stage.directionPictures} label={stage.draft ? '작업본 · 방향마다' : latest ? `v${latest.version} · 방향마다` : '방향마다'} backdrop={backdrop}
          compare={shownCompared && !same ? { pictures: shownCompared, label: compareRowLabel } : null}
          marks={chosen?.check.frameId ? { frameId: chosen.check.frameId, marks: checkMarks } : null} />
      )
    }
    if (stage.draft && comparePreview && !going && !activeTile) {
      return split ? (
        <SideBySide left={finishedCompare ?? comparePreview} right={finishedDraft ?? stage.draft.preview} leftLabel={`${compareLabel}${pixelOneToOne ? ' · 1배' : ''}`} rightLabel={`${pixelOneToOne ? '작업본 · 1배' : '작업본'}${scenePreviewWords ? ` · ${scenePreviewWords}` : ''}`}
          leftMarks={[]} rightMarks={checkMarks} backdrop={backdrop} caption={null} oneToOne={pixelOneToOne} />
      ) : (
        <Slider before={finishedCompare ?? comparePreview} after={finishedDraft ?? stage.draft.preview} beforeLabel={compareLabel} afterLabel={`작업본${scenePreviewWords ? ` · ${scenePreviewWords}` : ''}`} marks={checkMarks} backdrop={backdrop} />
      )
    }
    return (
      <Single
        src={finishedShown}
        label={`${stage.draft ? (going ? '작업본 · 실행 중에도 고칠 수 있음' : '작업본') : latest ? `v${latest.version}` : '작업본 없음'}${scenePreviewWords ? ` · ${scenePreviewWords}` : ''}`}
        marks={checkMarks}
        backdrop={backdrop}
        paint={null}
      />
    )
  })()

  const summary = (() => {
    if (upstreamShown && internalUpstream) {
      const c = internalUpstream
      const name = p.labels.get(c.stageId) ?? c.stageId
      const times = frameTimeChange(c)
      return p.graph.method === 'paint' || scene
        ? `${name} v${c.used.version}${josa(c.used.version, '과', '와')} 새 판 v${c.latest.version} 비교`
        : c.note ?? `${name} v${c.used.version}${josa(c.used.version, '과', '와')} v${c.latest.version}${josa(c.latest.version, '이', '가')} 다른 칸 ${c.changedCells.length.toLocaleString()}개${times ? ` · ${times}` : ''}`
    }
    if (stage.def.candidates) {
      const list = stage.design?.candidates ?? []
      const first = list.filter((c) => !c.fromCandidate && !(c.runId && designRedos.has(c.runId))).length
      return list.length ? `시안 ${list.length}장 · 첫 요청 ${first}장${list.length - first ? `, 다시 요청 ${list.length - first}장` : ''}` : ''
    }
    if (painting) return `칠한 곳 ${form.painted.length}칸`
    if (waiting && result?.directionPictures) return directionSummary(result.directionPictures)
    if (waiting && result && scene) return `AI가 바꾼 장면 값 ${sceneDetail(result)?.values.length ?? 0}개`
    if (waiting && result && jointsText) return result.rig?.blocked ? `${jointsText} · 칸만 받을 수 있습니다` : jointsText
    if (waiting && result) return scriptWaiting || paintRefine ? '' : `AI가 받은 작업본과 다른 칸 ${result.aiCells.length + result.overlaps.length}개`
    if (going && run?.task.kind === 'redo' && run.task.redo.kind === 'painted') return `칠한 곳 ${run.task.redo.cells.length}칸을 보냈습니다 · 끝나면 AI 작업본과 비교합니다`
    if (stripShown && stage.directionPictures) return directionSummary(stage.directionPictures)
    if (diff && compare) return `${compareLabel.replace(/^이전 판 /, '')}${wordJosa(compareLabel, '과', '와')} 다른 칸 ${diff.length.toLocaleString()}개`
    return ''
  })()

  // ── 오른쪽 카드 ──
  const pick = worker.type === 'app'
    ? <span className="hint">실행: 앱의 {stage.def.label} 스크립트</span>
    : <RunChoiceFields pick={pickedWorker} />
  const directionPick = directionStage ? (
    <fieldset>
      <legend>그릴 방향</legend>
      <p className="hint">{p.graph.directionSet === 'quarter' ? '쿼터뷰 세트입니다. 기준 그림은 오른쪽 아래입니다.' : '탑다운 세트입니다. 기준 그림이 보는 방향은 빼고 고르세요.'}</p>
      {DIRECTION_CHOICES.map((group) => group.filter((name) => directionAllowed.includes(name) && name !== baseDirection)).filter((group) => group.length).map((group, i) => (
        <div key={i}>
          {group.map((name) => (
            <label key={name}>
              <input type="checkbox" checked={directions.includes(name)} onChange={(event) => setChosenDirections(event.currentTarget.checked
                ? [...directions, name] : directions.filter((item) => item !== name))} />
              {RIG_DIRECTION_WORDS[name]}{' '}
            </label>
          ))}
        </div>
      ))}
    </fieldset>
  ) : null
  const importSet = async (folder: boolean): Promise<void> => {
    const path = await window.aixelStageSetup.choosePictureSet(folder)
    if (!path) return
    p.setBusy(true)
    try {
      const result = await window.aixelStageSetup.importPictureSet({ root, path, name: p.assetName, kind: KIND_CARDS.find(({ id }) => id === graph.kind)?.id ?? 'character', assetId })
      if (!result.ok) return p.setMessage(result.error)
      p.onGraphChanged()
    } finally {
      p.setBusy(false)
    }
  }

  const confirmText = (() => {
    if (stage.def.candidates) {
      const picked = stage.design?.candidates.find((c) => c.id === stage.design?.pickedId)
      return picked
        ? `시안 ${picked.number}${josa(picked.number, '을', '를')} 확정하면 ${stage.def.label} v${next}${josa(next, '이', '가')} 되고 ${graph.method === 'paint' ? '02 다듬기를' : '02 픽셀을'} 시작할 수 있습니다. 다른 시안은 지우지 않습니다.`
        : '시안을 하나 고르면 확정할 수 있습니다.'
    }
    if (scene) {
      const after = stage.def.id === SCENE_STAGES.render ? '다른 에셋을 만들 때 시작할 그림으로 고를 수 있습니다.'
        : stage.def.id === SCENE_STAGES.motion ? '라이브러리에 보관하며, 게임에는 보내지 않습니다.' : '다음 단계가 이 판을 이어서 씁니다.'
      return `확정하면 ${stage.def.label} v${next}${josa(next, '이', '가')} 됩니다. ${after} AI와 스크립트는 판을 스스로 확정하지 않습니다.${confirmOffWords(stage.checksOff)}`
    }
    const nextLabel = stage.def.autoNext ? p.labels.get(stage.def.autoNext) ?? stage.def.autoNext : ''
    if (stage.def.autoNext) return `확정하면 ${stage.def.label} v${next}${josa(next, '이', '가')} 되고 ${nextLabel}${wordJosa(nextLabel, '이', '가')} 대기열에 들어갑니다.${confirmOffWords(stage.checksOff)}`
    return `확정하면 ${stage.def.label} v${next}${josa(next, '이', '가')} 됩니다. AI와 스크립트는 판을 스스로 확정하지 않습니다.${confirmOffWords(stage.checksOff)}`
  })()
  const zoom = (() => {
    if (chosen) {
      const cell = chosen.check.cells[0] ?? chosen.check.areas?.[0] ?? null
      const where = cell ? ` (${cell.x}, ${cell.y})` : ''
      return { title: `${chosen.n} ${chosen.check.label}${where}`, text: chosen.check.text, cell }
    }
    const firstOverlap = result?.overlaps[0]
    if (firstOverlap) {
      return {
        title: `겹친 칸 (${firstOverlap.x}, ${firstOverlap.y})`,
        text: `이 칸은 실행 중에 내가 ${firstOverlap.mine ?? '투명'}으로, AI가 ${firstOverlap.ai ?? '투명'}으로 고쳤습니다. 남길 쪽을 아래 「겹친 칸」에서 고릅니다.`,
        cell: { x: firstOverlap.x, y: firstOverlap.y }
      }
    }
    return { title: null, text: '검사 줄을 누르면 그 칸을 크게 봅니다.', cell: null }
  })()
  // M20 17: 고른 곳 확대 only where something points at a cell; where it does, it keeps its place so picking moves nothing.
  const zoomable = !!chosen || !!result?.overlaps.length ||
    (stage.checks?.checks.some((check) => check.cells.length > 0 || (check.areas?.length ?? 0) > 0) ?? false)

  // ── 할 일의 다음 행동 (U2: 3, 27, 30) ──
  // The one thing to press now goes to the top of 「할 일」. When it is 확정, the confirm card below is hidden so the
  // button is not there twice; otherwise the card's button is a plain one and the orange button is the next action.
  // A 몸 틀 draft or a recheck shows its own line on its card; 「할 일」 keeps what it said, so nothing moves.
  const sideRun = going && !!run && (run.task.kind === 'body' || run.task.kind === 'check')
  const confirmable = !!stage.draft && !isLatest && stage.confirmWhy === null && !stage.confirmReason && !sendable && !stage.heldWhy &&
    (!going || sideRun) && !waiting && stage.state !== 'upstream-changed'
  const workerLine = worker.type === 'cli'
    ? <WorkerLine text={`${workerScope(worker)}로 실행합니다`} fields={<RunChoiceFields pick={pickedWorker} />} />
    : null
  const definitions = '작업본은 지금 고치는 그림이고, 판은 확정해 둔 그림입니다.'
  const sceneLeft = scene ? [SCENE_STAGES.model, SCENE_STAGES.materials, SCENE_STAGES.camera, SCENE_STAGES.render]
    .slice([SCENE_STAGES.model, SCENE_STAGES.materials, SCENE_STAGES.camera, SCENE_STAGES.render].indexOf(stage.def.id as typeof SCENE_STAGES.model))
    .filter((id) => {
      const item = stages.find((s) => s.def.id === id)
      return item && !(item.state === 'confirmed' && (item.def.id !== stage.def.id || isLatest))
    }) : []
  const runWhat = (r: RunView): string => stage.def.candidates ? '시안을 만드는 중' : r.worker.type === 'app' ? `${stage.def.label} 스크립트가 도는 중`
    : aiJoints ? 'AI가 관절을 놓는 중' : `${workerLabel(r.worker)}가 작업본의 사본에서 고치는 중`
  // M20 5: the run taken as an underlay this visit; 「할 일」 then leads to the editor to paint over it.
  const underlaid = underlayRun && !run ? runs.find((item) => item.runId === underlayRun && item.state === 'done' && item.decision === 'accepted') ?? null : null
  const nextAction = ((): {
    node: React.ReactNode; primary: boolean; edit: boolean; confirm?: boolean; accept?: boolean; send?: boolean
    /** 「렌더 실행」 is in 「할 일」 (M20 1). */
    render?: boolean
    /** 「게임에 보내기」 is in 「할 일」, so the send card below is not drawn (M20 3). */
    toGame?: boolean
  } | null => {
    // Only a character's side shows 「할 일」; other assets keep their cards as they were.
    if (graph.kind !== 'character' || stage.heldWhy || pictureSet) return null
    if (run && going && !sideRun) {
      const queued = run.state === 'queued'
      return {
        primary: false, edit: false,
        node: (
          <NextAction chip={{ text: queued ? '실행 기다림' : '작업 중', tone: queued ? 'wait' : 'work' }} title={queued ? '실행 대기 중' : runWhat(run)}
            time={queued ? null : elapsedText(run.startedAt, now)}
            text={`실행 ${run.number} · ${workerScope(run.worker)}.${queued ? ` ${run.ahead ? `앞 실행 ${run.ahead}개가 끝나면 시작합니다.` : '곧 시작합니다.'}` : ''}${run.worker.type === 'cli' && !stage.def.candidates ? ' AI는 작업본의 사본에서 일합니다. 기다리는 동안 직접 고쳐도 됩니다.' : ''}`}>
            <button type="button" className="btn" disabled={run.stopping} onClick={() => void cancel()}>{run.stopping ? '멈추는 중입니다…' : '실행 취소'}</button>
          </NextAction>
        )
      }
    }
    if (run && waiting && !stage.def.candidates) {
      // Blocked rig or finishing values take 「칸만 받기」 with its own words: that stays on the result card.
      const plain = !scene && !paintRefine && !!result && !resultError && !result.rig?.blocked && (result.finish?.takeable ?? true)
      return {
        primary: plain, edit: false, accept: plain,
        node: (
          <NextAction chip={{ text: '확인 필요', tone: 'wait' }} title={scriptWaiting ? '스크립트 결과가 나왔습니다' : joints ? 'AI가 관절을 놓았습니다' : 'AI 결과가 나왔습니다'}
            text={!plain ? '아래 결과 카드에서 받아들이거나 버려 주세요.'
              : result.canTakeUnderlay ? '왼쪽 비교를 보고 정합니다.'
              : joints ? `${jointsText}. 두 그림의 관절 점과 뼈 선을 견주어 보세요. 주황 점이 자리가 바뀐 관절이고, 왼쪽의 속이 빈 주황 점이 옮기기 전 자리입니다. 받아들이면 작업본에 들어가고, 확정은 그 뒤에 따로 합니다.`
              : picksMissing > 0 ? `겹친 칸 ${picksMissing}개를 아래 결과 카드에서 먼저 골라 주세요. 받아들이면 작업본에 들어가고, 버리면 기록만 남습니다.`
                : '왼쪽 비교를 보고 정합니다. 받아들이면 작업본에 들어가고, 버리면 기록만 남습니다.'}>
            {plain && result.canTakeUnderlay ? (
              // M20 5: the three ways a result can go, side by side with what each does.
              <ul className="todo-next-choices">
                <li>
                  <button type="button" className="btn-primary" disabled={p.busy || picksMissing > 0} onClick={() => void accept(false)}>받아들이기</button>
                  <span className="hint">그림에 넣음</span>
                </li>
                <li>
                  <button type="button" className="btn" disabled={p.busy} onClick={() => void takeUnderlay()}>밑바탕으로 받기</button>
                  <span className="hint">따라 칠할 밑바탕으로 둠</span>
                </li>
                <li>
                  <button type="button" className="btn" disabled={p.busy} onClick={() => void discard()}>버리기</button>
                  <span className="hint">기록만 남김</span>
                </li>
              </ul>
            ) : plain ? (
              <div className="todo-next-buttons">
                <button type="button" className="btn" disabled={p.busy} onClick={() => void discard()}>버리기</button>
                <button type="button" className="btn-primary" disabled={p.busy || picksMissing > 0} onClick={() => void accept(false)}>받아들이기</button>
              </div>
            ) : null}
          </NextAction>
        )
      }
    }
    if (stage.state === 'upstream-changed') return {
      primary: false, edit: false,
      node: <NextAction chip={{ text: '앞 단계가 바뀜', tone: 'changed' }} title="어느 판을 쓸지 정할 차례"
        text="앞 단계에 새 판이 생겼습니다. 아래에서 지금 판을 그대로 쓸지, 새 판에서 다시 시작할지 고르세요." />
    }
    if (stage.def.candidates && stage.design?.candidates.length && !stage.design.pickedId) return {
      primary: false, edit: false,
      node: <NextAction title="시안을 고르세요" text="왼쪽 시안 가운데 하나를 누르면 고릅니다. 고른 시안을 확정하면 다음 단계가 그 시안으로 시작합니다." />
    }
    if (aiJoints && stage.draft && !isLatest && !(jointsRun?.state === 'done' && jointsRun.decision === 'accepted')) return {
      primary: true, edit: true,
      node: (
        <NextAction text="AI가 손질 그림을 보고 관절을 놓습니다. 직접 놓아도 됩니다.">
          <div className="todo-next-buttons">
            <button type="button" className="btn-primary" disabled={jointsWhy !== null} onClick={() => void runJoints()}>AI로 관절 놓기</button>
            <button type="button" className="btn" disabled={editWhy !== null} onClick={() => onEditor?.()}>직접 놓기</button>
          </div>
          {jointsWhy ? <p className="hint hint-warn">{jointsWhy}</p> : null}
          <WorkerLine text={`${workerScope({ type: 'cli', choice: pickedWorker.choice })}로 실행합니다`} fields={<RunChoiceFields pick={pickedWorker} />} />
          <p className="hint">{definitions}</p>
        </NextAction>
      )
    }
    if (firstRun && !going && !waiting && !(sceneRenderStage || scene || paintRefine || stage.methodScript)) return {
      primary: true, edit: false, send: true,
      node: (
        <NextAction text={stage.def.candidates ? '요청 글로 시안을 받습니다. 받은 시안 가운데 하나를 골라 확정합니다.' : `${stage.def.label}${wordJosa(stage.def.label, '을', '를')} 실행합니다. 고를 것은 아래 「${stage.def.label} 실행」 칸에 있습니다.`}>
          <div className="todo-next-buttons">
            <button type="button" className="btn-primary" disabled={p.busy || sendWhy !== null} onClick={() => void send()}>{stage.def.candidates ? '시안 받기' : '실행'}</button>
          </div>
          {sendWhy ? <p className="hint hint-warn">{sendWhy}</p> : null}
          {workerLine}
          <p className="hint">{definitions}</p>
        </NextAction>
      )
    }
    if (sceneRenderStage && sceneRender.empty && !going && !waiting) return {
      primary: true, edit: false, render: true,
      node: (
        <NextAction title="렌더할 차례입니다"
          text={`앱이 화면 밖에서 방향마다 렌더합니다. 입력 판과 계획은 아래 「${stage.def.id === SCENE_STAGES.motion ? '동작' : '정지'} 세트 렌더」 칸에서 고릅니다. 결과를 비교한 뒤 작업본에 넣습니다.`}>
          <div className="todo-next-buttons">
            <button type="button" className="btn-primary" disabled={sceneRender.why !== null} onClick={sceneRender.send}>{sceneRender.label}</button>
          </div>
          {sceneRender.why ? <p className="hint hint-warn">{sceneRender.why}</p> : null}
        </NextAction>
      )
    }
    if (underlaid && onEditor) return {
      primary: true, edit: true,
      node: (
        <NextAction title="밑바탕으로 받았습니다"
          text={`실행 ${underlaid.number} 결과를 따라 칠할 밑바탕으로 두었습니다. 작업본 그림은 그대로입니다. 편집기에서 밑바탕을 보며 칠합니다.`}>
          <div className="todo-next-buttons">
            <button type="button" className="btn-primary" disabled={editWhy !== null} onClick={onEditor}>편집기에서 따라 칠하기</button>
          </div>
          {editWhy ? <p className="hint hint-warn">{editWhy}</p> : null}
        </NextAction>
      )
    }
    // U2 (6): right after 받아들이기 the to-do says where the result went.
    const taken = aiJoints ? jointsRun : run
    const justTaken = taken?.state === 'done' && taken.decision === 'accepted' ? taken : null
    if (confirmable) return {
      primary: true, edit: !!onEditor, confirm: true,
      node: (
        <NextAction title={justTaken ? '작업본에 넣었습니다' : scene && !latest ? '기본값 그대로 확정해도 됩니다' : '확정할 차례입니다'}
          text={`${justTaken ? `실행 ${justTaken.number} 결과가 작업본에 들어갔습니다. ` : ''}${scene ? `${latest ? confirmText : '바꿀 것이 있으면 손질 화면에서 고친 뒤 확정합니다.'}${sceneLeft.length ? ` 렌더까지 남은 확정 ${sceneLeft.length}번 · ${sceneLeft.map((id) => (p.labels.get(id) ?? id).replace(/^\d+\s*/, '')).join(', ')}` : ''}` : confirmText}`}>
          <div className="todo-next-buttons">
            {onEditor ? <button type="button" className="btn" disabled={p.busy || editWhy !== null} onClick={onEditor}>
              {stage.def.id === MANNEQUIN_STAGE ? '모형 맞추기' : '직접 고치기'}
            </button> : null}
            <button type="button" className="btn-primary" disabled={p.busy || going} onClick={() => void confirm()}>{confirmLabel(stage, next)}</button>
          </div>
          {scene && stage.def.id === SCENE_STAGES.model && !latest ? (
            <div className="todo-next-buttons">
              <button type="button" className="btn" disabled={p.busy || going} onClick={() => void startDefaultRender()}>기본값으로 렌더까지</button>
            </div>
          ) : null}
          {aiJoints ? (
            <>
              <div className="todo-next-buttons">
                <button type="button" className="btn" disabled={jointsWhy !== null} onClick={() => void runJoints()}>AI로 다시 놓기</button>
              </div>
              {jointsWhy ? <p className="hint hint-warn">{jointsWhy}</p> : null}
              <WorkerLine text={`다시 놓을 때도 ${workerScope({ type: 'cli', choice: pickedWorker.choice })}로 실행합니다`} fields={<RunChoiceFields pick={pickedWorker} />} />
            </>
          ) : null}
        </NextAction>
      )
    }
    if (sendable) {
      // M20 3: 게임에 보내기 is the last orange button of 「할 일」, not a card fixed at the bottom.
      const at = stages.findIndex((s) => s.def.id === stage.def.id)
      const following = stages[at + 1] ?? null
      const sent = sendable.exportVersion
      const why = sent ? null : stage.sendWhy ? stage.sendWhy
        : gameError ? `내보내기 상태를 읽지 못했습니다(${gameError}). 위의 「다시 읽기」를 눌러 주세요.`
        : game ? null : '내보내기 상태를 읽는 중입니다…'
      return {
        primary: !sent || !!following, edit: false, toGame: true,
        node: (
          <NextAction title={sent ? '게임에 보냈습니다' : '게임에 보낼 차례입니다'}
            text={sent ? `v${sendable.version}${josa(sendable.version, '을', '를')} 게임에 보냈습니다 (${sendCount(sent)}). 내보내기 폴더에 썼습니다.`
              : `v${sendable.version}${josa(sendable.version, '을', '를')} 게임에 보냅니다. 에셋 전체를 내보내기 폴더에 씁니다.${game?.exported ? ` 이 에셋을 ${game.exported.exportVersion + 1}번째로 보냅니다.` : ''}`}>
            <div className="todo-next-buttons">
              {following ? <button type="button" className={sent ? 'btn-primary' : 'btn'} onClick={() => p.onStage(following.def.id)}>다음 단계로 · {following.def.label}</button> : null}
              {sent ? <button type="button" className="btn" disabled>보냄</button>
                : <button type="button" className="btn-primary" disabled={why !== null || p.busy} onClick={() => void sendToGame()}>게임에 보내기</button>}
            </div>
            {why ? <p className="hint hint-warn">{why}</p> : null}
            {sendError?.version === sendable.version ? <p className="hint hint-warn" role="alert">{sendError.text}</p> : null}
            {sent ? <SentNext root={root} assetId={assetId} /> : null}
          </NextAction>
        )
      }
    }
    if (sameAsLatest && latest) {
      // U2 (6): after confirming, the next stage is one press away.
      const at = stages.findIndex((s) => s.def.id === stage.def.id)
      const following = stages[at + 1] ?? null
      // 04 렌더: the screen's orange button is 「이 그림으로 픽셀 캐릭터 만들기」 under the picture.
      const renderDone = stage.def.id === SCENE_STAGES.render
      return {
        primary: !!following && !renderDone, edit: false,
        node: (
          <NextAction title={`${stage.def.label} v${latest.version}${josa(latest.version, '을', '를')} 확정했습니다`}
            text={renderDone ? '다음 단계가 이 판으로 시작합니다. 이 렌더로 픽셀 캐릭터를 만들려면 그림 아래에서 방향과 컷을 고르고 「이 그림으로 픽셀 캐릭터 만들기」를 누르세요.'
              : following ? `다음 단계가 이 판으로 시작합니다. 다음은 ${following.def.label} 단계입니다.` : '이 단계에서 할 일은 끝났습니다.'}>
            {following ? (
              <div className="todo-next-buttons">
                <button type="button" className={renderDone ? 'btn' : 'btn-primary'} onClick={() => p.onStage(following.def.id)}>다음 단계로 · {following.def.label}</button>
              </div>
            ) : null}
          </NextAction>
        )
      }
    }
    return null
  })()
  const confirmNote = nextAction?.render || stage.confirmWhy === '이미 확정한 판입니다.' ? null : stage.confirmWhy
  const editInTodo = !!nextAction?.edit || todos.groups.some(({ must, rows: [first] }) =>
    must && first.stageId === stage.def.id && first.focus.kind === 'check' && first.focus.editor)
  // M20 3: with no confirm or send card at the bottom, 직접 고치기 stays in the cards' flow unless 「할 일」 has it.
  const editOnly = onEditor && !editInTodo ? (
    <>
      <button type="button" className="btn" disabled={editWhy !== null} onClick={onEditor}>{stage.def.id === MANNEQUIN_STAGE ? '모형 맞추기' : '직접 고치기'}</button>
      {editWhy ? <p className="hint why-slot">{editWhy}</p> : null}
    </>
  ) : null
  const action = (() => {
    if (pictureSet) return (
      <section className="card">
        <h3>그림 세트 넣기</h3>
        <div className="run-actions">
          <button type="button" className="btn btn-sm" disabled={p.busy} onClick={() => void importSet(false)}>PNG 고르기</button>
          <button type="button" className="btn btn-sm" disabled={p.busy} onClick={() => void importSet(true)}>폴더 고르기</button>
        </div>
        <p className="hint why-slot">{p.busy ? '그림을 읽는 중입니다.' : '그림을 넣은 뒤 새 판으로 확정할 수 있습니다.'}</p>
      </section>
    )
    // A character's 할 일 shows the run's time and 실행 취소 (U2-2); other assets keep the run card.
    if (run && going) return graph.kind === 'character' && !sideRun ? null : <RunCard run={run} scope={runScope(run)} reason={runReason(run)} log={log} now={now} onCancel={() => void cancel()} />
    if (paintRefine && waiting) return <section className="card">
      <h3>다시 그린 그림</h3>
      <button type="button" className="btn btn-sm" disabled={!ownDraft} onClick={() => onEditor?.()}>2D 편집기에서 비교</button>
      <p className="hint">{editWhy ?? '편집기에서 겹친 픽셀을 견주고 받아들일 수 있습니다.'}</p>
    </section>
    if (run && waiting && scene && !sceneRenderStage) return (
      <SceneResultCard run={run} scope={runScope(run)} result={result} error={resultError} target={target} busy={p.busy}
        onReload={() => setReread(reread + 1)} onAccept={(detail) => void accept(false, detail)} onDiscard={() => void discard()} />
    )
    if (run && waiting && !stage.def.candidates) {
      return (
        <ResultCard
          run={run}
          scope={runScope(run)}
          result={result}
          error={resultError}
          onReload={() => setReread(reread + 1)}
          keep={keep}
          onKeep={(cell, choice) => setKeep((current) => new Map(current).set(cellKey(cell), choice))}
          onKeepAll={(choice) => setKeep(new Map(result?.overlaps.map((cell) => [cellKey(cell), choice])))}
          picksMissing={picksMissing}
          busy={p.busy}
          onAccept={(cellsOnly) => void accept(cellsOnly)}
          onUnderlay={() => void takeUnderlay()}
          onDiscard={() => void discard()}
          painted={run.task.kind === 'redo' && run.task.redo.kind === 'painted'}
          directionCount={result?.directionPictures?.filter(({ kind }) => kind !== 'base').length ?? null}
          model={stage.def.id === MANNEQUIN_STAGE}
          buttonsAbove={!!nextAction?.accept}
        />
      )
    }
    if (sceneRenderStage && stage.state !== 'upstream-changed') return (
      <>
        {stopped?.state === 'failed' && <StoppedCard run={stopped} scope={runScope(stopped)} />}
        {sceneRender.card(!!nextAction?.render)}
      </>
    )
    if (scene && stage.def.id === SCENE_STAGES.model) return (
      <section className="card">
        <h3>01 모델은 직접 고칩니다</h3>
        <p className="hint">모델의 축, 배율, 바닥은 손질 화면에서 고칩니다. AI는 모델을 바꾸지 않습니다.</p>
      </section>
    )
    if (scene && stage.state !== 'upstream-changed') return (
      <>
        {stopped?.state === 'failed' && <StoppedCard run={stopped} scope={runScope(stopped)} />}
        <SceneAiRequestCard target={target} readKey={stage.draft?.documentHash ?? latest?.documentHash ?? 'none'} pick={pick}
          why={p.busy ? '보내는 중입니다…' : !stage.draft ? '작업본이 있어야 AI에게 요청할 수 있습니다.' : going || waiting ? '이 단계의 실행이 끝난 뒤 요청할 수 있습니다.' : pickedWorker.why}
          onSend={(payload) => void sendSceneEdit(payload)} />
      </>
    )
    if (stage.methodScript && p.graph.method === 'paint') return (
      <>
        {stopped?.state === 'failed' && <StoppedCard run={stopped} scope={runScope(stopped)} />}
        {internalUpstream && <section className="card">
          <p className="hint">앞 단계에 새 판이 있습니다. 새 판을 선택해 실행하거나 지금 작업본을 유지하세요.</p>
          <button type="button" className="btn btn-sm" disabled={p.busy} onClick={() => void choose(internalUpstream.stageId, 'keep')}>지금 작업본 유지</button>
        </section>}
        <PaintScriptCard inputs={stage.methodScript.inputs} inputLabel={input?.label ?? '앞 단계'} busy={p.busy} onSend={(request, version) => void send(request, version)} />
      </>
    )
    if (stage.state === 'upstream-changed' && internalUpstream) {
      const c = internalUpstream
      return <UpstreamCard stage={stage} change={c} inputLabel={p.labels.get(c.stageId) ?? c.stageId} busy={p.busy} onChoose={(choice) => void choose(c.stageId, choice)} />
    }
    // M10c: an AI request on the model draft, as 「이유만 적고 다시」. The AI changes values by name only.
    if (stage.def.id === MANNEQUIN_STAGE) return (
      <>
        {stopped?.state === 'failed' ? <StoppedCard run={stopped} scope={runScope(stopped)} /> : null}
        <section className="card">
          <h3>AI에게 모형 맞추기 요청</h3>
          <p className="hint">손질 화면에서 직접 맞추거나, 맞출 곳을 적어 AI에게 보냅니다. AI는 각도와 체형을 값 이름으로만 고치고, 범위 밖 값은 도구가 거절합니다. 결과는 받아들일 때 편집 한 번으로 들어가 되돌릴 수 있습니다.</p>
          <textarea className="input textarea textarea-sm" placeholder="무엇을 맞출지 적어 주세요" value={form.reason}
            onChange={(e) => setForm({ ...form, kind: 'reason', reason: e.target.value })} />
          {pick}
          <div className="run-actions">
            <button type="button" className="btn" disabled={p.busy || sendWhy !== null || form.kind !== 'reason'} onClick={() => void send()}>AI에게 보내기</button>
          </div>
          <p className="hint hint-warn why-slot">{p.busy ? '보내는 중입니다…' : sendWhy ?? ''}</p>
        </section>
      </>
    )
    if (paintRefine) return <section className="card">
      <h3>2D 그림 다듬기</h3>
      <button type="button" className="btn btn-sm" disabled={!ownDraft} onClick={() => onEditor?.()}>2D 편집기 열기</button>
      <p className="hint">{editWhy ?? '직접 손질하거나, 마스크로 고칠 곳을 표시하고 AI에게 다시 요청할 수 있습니다.'}</p>
    </section>
    const card = firstRun ? (
      <StartCard stage={stage} form={form} setForm={setForm} input={runInput} pickInput={pickInput} scope={scope} before={directionPick ?? gridPick} pick={pick} why={p.busy ? '보내는 중입니다…' : sendWhy} onSend={() => void send()} sendAbove={!!nextAction?.send} />
    ) : (
      <RedoCard stage={stage} form={form} setForm={setForm} input={runInput} scope={scope} before={directionPick ?? gridPick} pick={pick} why={p.busy ? '보내는 중입니다…' : sendWhy} onSend={() => void send()} />
    )
    return (
      <>
        {stopped?.state === 'failed' ? <StoppedCard run={stopped} scope={runScope(stopped)} /> : null}
        {card}
      </>
    )
  })()

  return (
    <div ref={stagePage} className="app" data-method={graph.method}>
      <TopBar crumbs={[{ label: '라이브러리', onClick: p.onLibrary }, { label: p.assetName }]} root={root} />
      <div className="asset-line">
        <span className="asset-name">{p.assetName}</span>
        <span className="hint">
          {KIND_CARDS.find((card) => card.id === graph.kind)?.label ?? graph.kind} · {graph.method === 'paint' ? '2D 그림' : scene ? '3D' : '픽셀'}{size && !(scene && size.width === 1 && size.height === 1) ? stage.def.candidates ? ` · 시안 ${size.width}×${size.height}px` : ` · ${size.width}×${size.height}${graph.method === 'paint' || scene ? 'px' : '칸'}` : ''}
          {game?.profile && !game.profile.changed ? ` · ${game.profile.text}` : ''}
          {game && !game.profile ? ' · 프로필 없음' : ''}
        </span>
        {game?.profile?.changed ? <span className="hint hint-warn">{game.profile.text}</span> : null}
        {graph.outline !== undefined && <OutlineSetting root={root} assetId={assetId} required={graph.outline}
          byFinish={!!graph.finish?.settings?.outline} onSaved={p.onGraphChanged} setMessage={p.setMessage} />}
        {graph.finish && <FinishSetting root={root} assetId={assetId} view={graph.finish} onSaved={p.onGraphChanged} setMessage={p.setMessage} />}
        {graph.finish?.settings ? <FinishToggle /> : null}
        <CheckSettingsMenu target={{ root, assetId }} settings={checkSettings} open={checksOpen} onOpen={setChecksOpen}
          outline={graph.outline !== undefined} onSaved={() => {
            setCheckUndo(null)
            checksChanged()
          }} setMessage={p.setMessage} />
        <span className="hint asset-export">
          내보내기: {scene ? '다른 에셋을 거쳐 보냄' : gameError ? '읽지 못함' : game ? (game.exported ? sendCount(game.exported.exportVersion) : '아직 안 보냄') : '읽는 중'}
          {graph.finish?.sent ? <span title={graph.finish.sent}> · 보낼 때 외곽선이 지난번과 다름</span> : null}
          {gameError ? (
            <button type="button" className="btn btn-sm" title={gameError} onClick={readGameAgain}>
              다시 읽기
            </button>
          ) : null}
        </span>
      </div>
      <div className="asset-actions">
        {/* 07 comes after the picture motions start from, so a finished character lands there: 동작 stays at hand. */}
        {!pictureSet && !scene && graph.kind === 'character' && (stage.def.id === exportStage || directionStage || partsStageDirection(stage.def.id)) ? <button type="button" className="btn btn-sm" onClick={p.onMotions}>동작</button> : null}
        {!pictureSet && !scene && graph.kind === 'character' && stage.def.id === exportStage && (p.graph.directionSetsToAdd?.length || p.graph.directionSetsBlocked?.length) ? (
          <AddDirections root={root} assetId={assetId} sets={p.graph.directionSetsToAdd ?? []} blocked={p.graph.directionSetsBlocked ?? []}
            setMessage={p.setMessage} onAdded={p.onGraphChanged} />
        ) : null}
        {!pictureSet && !scene && graph.kind === 'character' && (stage.def.id === '04-touch' || stage.def.id === exportStage) && p.graph.mannequinAddable ? (
          <AddMannequin root={root} assetId={assetId} needsBody={!!p.graph.mannequinNeedsBody} setMessage={p.setMessage} onAdded={p.onGraphChanged} />
        ) : null}
        {!pictureSet && !scene && graph.kind === 'character' && (stage.def.id === '04-touch' || stage.def.id === MANNEQUIN_STAGE) && p.graph.partRigAddable ? (
          <AddPartRig root={root} assetId={assetId} custom={!!p.graph.mannequinAddable} setMessage={p.setMessage} onAdded={p.onGraphChanged} />
        ) : null}
      </div>
      <StageStrip stages={stages} runs={runs} current={stage.def.id} onStage={p.onStage} />
      <div className="stage-body">
        <main className="stage-main">
          <div className="stage-title">
            <h1>{stage.def.label}</h1>
            {chip ? <StateChip chip={chip} /> : null}
            <span className="hint">{titleLine}</span>
          </div>
          <p ref={statusLine} className="stage-message" tabIndex={stage.heldWhy || messageLine ? 0 : -1}>{stage.heldWhy ?? messageLine}</p>
          <div className="pic-area">{picture}</div>
          <div className="pic-bar">
            {painting ? (
              <>
                <div className="seg">
                  <button type="button" aria-pressed={!brush.erase} onClick={() => setBrush({ ...brush, erase: false })}>
                    칠하기
                  </button>
                  <button type="button" aria-pressed={brush.erase} onClick={() => setBrush({ ...brush, erase: true })}>
                    지우기
                  </button>
                </div>
                <button type="button" className="btn btn-sm" disabled={form.painted.length === 0} onClick={() => setForm({ ...form, painted: [] })}>
                  다 지우기
                </button>
                <span className="hint">붓 크기</span>
                <div className="seg">
                  {[1, 2, 4].map((n) => (
                    <button key={n} type="button" aria-pressed={brush.size === n} onClick={() => setBrush({ ...brush, size: n })}>
                      {n}칸
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <>
                <div className="seg" style={stripShown || (sceneRenderStage && !(waiting && result?.afterPreview)) ? { visibility: 'hidden' } : undefined}>
                  <button type="button" aria-pressed={!split && !upstreamShown} onClick={() => setSplit(false)} disabled={stage.def.candidates || upstreamShown}>
                    밀어 보기
                  </button>
                  <button type="button" aria-pressed={(split && !pixelOneToOne) || upstreamShown} onClick={() => { setSplit(true); setSplitOneToOne(false) }} disabled={stage.def.candidates || upstreamShown}>
                    나란히
                  </button>
                  {pixel02 ? <button type="button" aria-pressed={pixelOneToOne && !upstreamShown} onClick={() => { setSplit(true); setSplitOneToOne(true) }} disabled={upstreamShown}>
                    1배 나란히
                  </button> : null}
                </div>
                <span className="hint">배경</span>
                <div className="seg">
                  <button type="button" aria-pressed={backdrop === 'dark'} onClick={() => setBackdrop('dark')}>
                    어두운
                  </button>
                  <button type="button" aria-pressed={backdrop === 'light'} onClick={() => setBackdrop('light')}>
                    밝은
                  </button>
                </div>
              </>
            )}
            <span className="pic-summary">{summary}</span>
          </div>
          <VersionStrip
            confirmedAs={isLatest ? latest?.version ?? null : null}
            stage={stage}
            labels={p.labels}
            startedPreview={startedPreview}
            compare={upstreamShown ? null : compare}
            onCompare={setCompareWith}
            locked={upstreamShown ? '앞 판 두 개를 비교하는 동안에는 판을 고를 수 없습니다' : null}
            countCells={!scene}
          />
        </main>
        <aside className="stage-side">
          {graph.kind === 'character' ? <CharacterTodos todos={todos} runs={runs} onOpen={p.onTodo}
            next={nextAction?.node} nextPrimary={!!nextAction?.primary} onLook={(todo) => {
              if (todo.focus.kind !== 'check' || !todo.focus.checkKey) return
              if (todo.stageId !== stage.def.id) return p.onStage(todo.stageId, undefined, todo.focus)
              setSelectedCheck(todo.focus.checkKey)
              setPassReason('')
            }} /> : null}
          <AssetInputsCard root={root} inputs={stage.assetInputs ?? []} changes={stage.upstream} why={stage.heldWhy ?? rigBusyWhy} onChoose={choose} />
          <div ref={checksPanel} tabIndex={-1}>
            <ChecksCard stage={stage} folded={graph.kind === 'character'} selected={selectedCheck}
              inTodo={todos.groups.some(({ rows }) => rows.some((row) => row.stageId === stage.def.id && row.focus.kind === 'check'))} onSelect={(id) => {
              setSelectedCheck(selectedCheck === id ? null : id)
              setPassReason('')
            }} recheck={recheck} off={{
              keyOf: (check) => rowOffKey(stage.def.id, check),
              onOff: (_check, key) => void turnCheckRow(key, false),
              rows: stage.checksOff ?? [],
              undo: checkUndo ? { label: checkUndo.label, onUndo: () => void turnCheckRow(checkUndo.key, true) } : null,
              onSettings: () => setChecksOpen(true),
              busy: checkBusy
            }} />
          </div>
          {stage.kindPanel?.tileSettings ? (
            <TileCard view={stage.kindPanel} checks={stage.checks?.checks ?? []} selected={activeTile?.id} draftHash={stage.draft?.documentHash}
              why={rigBusyWhy ?? finishEditing?.why ?? null} startWhy={sendWhy}
              onSelect={selectTile} onEdge={selectEdge}
              onFound={(variants) => void send({ kind: 'stage', material: { variants } })}
              onSave={(finish) => finishEditing?.onSave(finish)}
              onVariant={(side, cut) => void editTile(async (hash) => cut
                ? window.aixelStages.removeTileVariant(target, side, cut, hash)
                : window.aixelStages.addTileVariant(target, side, hash))}
              onTransform={(transform) => void editTile((hash) => window.aixelStages.transformTile(target, transform, hash))}
              onPreview={(transform) => window.aixelStages.previewTileTransform(target, transform, stage.draft?.documentHash ?? '')} />
          ) : stage.kindPanel ? <KindCard view={stage.kindPanel} edit={finishEditing} /> : null}
          {posesStage && stage.draft ? (
            <div className="rig-actions">
              <button type="button" className="btn btn-sm" disabled={poseLookWhy !== null} onClick={() => void runCheck(true)}>
                자세 검토 요청 · {workerLabel({ type: 'cli', choice: { tool: reviewTool, account: null, model: null, effort: null } })}
              </button>
              <p tabIndex={reviewFailed ? 0 : undefined} className={!poseLookWhy && reviewFailed ? 'hint hint-warn stage-review-status' : 'hint stage-review-status'}>{poseLookWhy ?? reviewFailed ?? '그리지 않은 다른 모델이 네 자세의 그림과 점만 보고 판단합니다'}</p>
              <div className="stage-review-login">{reviewRun && <RunLoginHelp key={reviewRun.runId} run={reviewRun} />}</div>
              {reviewRun?.state === 'done' && reviewRun.message ? (
                <section className="card pose-review">
                  <h3>자세 검토 답 · 실행 {reviewRun.number}</h3>
                  <p className="pose-review-text">{reviewRun.message}</p>
                </section>
              ) : null}
            </div>
          ) : null}
          {directionRecheck && stage.draft ? (
            <div className="rig-actions">
              <button type="button" className="btn btn-sm" disabled={directionRecheckWhy !== null} onClick={() => void runCheck()}>방향 다시 검사 · AI 없이</button>
              <p className={!directionRecheckWhy && directionRecheckFailed ? 'hint hint-warn stage-review-status' : 'hint stage-review-status'}>
                {directionRecheckWhy ?? directionRecheckFailed ?? '방향 그림 AI 검토를 꺼 두어, 모델 없이 앱의 방향 그림 검사만 돌립니다'}
              </p>
              <div className="stage-review-login" />
            </div>
          ) : (partsStage || directionStage) && stage.draft ? (
            <div className="rig-actions">
              <button type="button" className="btn btn-sm" disabled={reviewWhy !== null} onClick={() => void runCheck(true)}>
                {partsStage ? '부위 검토 요청' : '방향 검토 요청'} · {workerLabel({ type: 'cli', choice: { tool: reviewTool, account: null, model: null, effort: null } })}
              </button>
              <p tabIndex={reviewFailed ? 0 : undefined} className={!reviewWhy && reviewFailed ? 'hint hint-warn stage-review-status' : 'hint stage-review-status'}>{reviewWhy ?? reviewFailed ?? '다른 모델이 그림만 보고 판단합니다'}</p>
              <div className="stage-review-login">{reviewRun && <RunLoginHelp key={reviewRun.runId} run={reviewRun} />}</div>
            </div>
          ) : null}
          {(partsStage || directionParts || stage.def.id === RIG_STAGES[0]) && stage.draft ? (
            <RigQualityCard stage={stage} model={stages.some((s) => s.def.id === MANNEQUIN_STAGE)} onModel={() => p.onStage(MANNEQUIN_STAGE)} />
          ) : null}
          {partsStage && stage.draft ? (
            <section className="card rig-actions">
              <div className="field-label" id="hidden-parts">가려진 곳을 그릴 부위</div>
              <div className="pill-row hidden-parts" role="group" aria-labelledby="hidden-parts">
                {(stage.partIds ?? []).map((id) => <button key={id} type="button" className="pill" aria-pressed={hiddenParts.includes(id)}
                  onClick={() => setHiddenParts((list) => list.includes(id) ? list.filter((item) => item !== id) : [...list, id])}>{partLabel(id)}</button>)}
              </div>
              <button type="button" className="btn btn-sm" disabled={drawWhy !== null}
                onClick={() => void runRigJob({ job: 'draw-hidden', parts: partsToDraw })}>가려진 곳 그리기</button>
              <p className="hint">{drawWhy ?? `부위 ${partsToDraw.length}개의 가려진 곳을 AI가 이어 그립니다`}</p>
              {pickedLook ? (
                <>
                  <button type="button" className="btn btn-sm" disabled={fixWhy !== null}
                    onClick={() => void runRigJob({ job: 'fix-look', parts: [lookPart] })}>이 부위만 다시</button>
                  <p className="hint">{fixWhy ?? `「${partLabel(lookPart)}」 부위만 AI가 다시 그립니다`}</p>
                  <label htmlFor="pass-rig-look">지적을 넘어가는 까닭</label>
                  <input id="pass-rig-look" value={passReason} maxLength={400} onChange={(event) => setPassReason(event.target.value)} />
                  <button type="button" className="btn btn-sm" disabled={passWhy !== null} onClick={() => void passLook()}>넘기기</button>
                  <p className="hint">{passWhy ?? '지적과 까닭을 기록하고 넘어갑니다'}</p>
                </>
              ) : null}
            </section>
          ) : null}
          {aiJoints && !nextAction?.edit && !going && !waiting ? (
            <section className="card rig-actions" aria-label="AI로 관절 놓기">
              <RunChoiceFields pick={pickedWorker} />
              <div>
                <button type="button" className="btn btn-sm" disabled={jointsWhy !== null} onClick={() => void runJoints()}>AI로 관절 놓기</button>
              </div>
              <p className="hint" role="status">{jointsWhy ?? '직접 구성 몸은 AI가 04를 보고 뼈 목록(관절, 끝 칸, 좌우)을 씁니다. 결과를 받아들인 뒤 확정합니다'}</p>
            </section>
          ) : null}
          {partsBody ? (
            <section className="card rig-actions" aria-label="부위로 몸 틀">
              {/* 06 runs the app's script, so the stage card shows no AI choice: the body run picks its AI here. */}
              <RunChoiceFields pick={pickedWorker} />
              <div>
                <button type="button" className="btn btn-sm" disabled={bodyWhy !== null} onClick={() => void runBody()}>부위로 몸 틀 초안 만들기</button>
                {' '}
                <button type="button" className="btn btn-sm" disabled={!partsBody.plan || bodyGoing}
                  onClick={() => partsBody.plan && p.onOpenBody(partsBody.plan.id, stage.def.id)}>몸 틀 열기</button>
              </div>
              <p className={!bodyWhy && bodyFailed ? 'hint hint-warn' : 'hint'} role="status">{bodyWhy ?? bodyFailed ?? '이 캐릭터 그림에 맞춘 몸 틀을 새로 만듭니다(꼬리, 무기 같은 부위 포함)'}</p>
              <p className="hint">{partsBody.plan ? `${partsBody.plan.label} · ${partsBody.plan.summary}` : '아직 몸 틀 초안이 없습니다'}</p>
            </section>
          ) : null}
          {zoomable ? <ZoomCard src={waiting && merged && !chosen ? merged : checkPreview ?? shownPreview} title={zoom.title} text={zoom.text} cell={zoom.cell} /> : null}
          {batch.length ? <DesignBatchCard runs={batch} /> : null}
          {action}
          {pictureSet ? (
            <section className="card">
              <button type="button" className="btn" disabled>게임에 보내기</button>
              <p className="hint">그림 세트는 다른 에셋의 입력으로만 씁니다.</p>
            </section>
          ) : null}
          {scene && (stage.def.id === exportStage || stage.def.id === SCENE_STAGES.motion) ? (
            <section className="card">
              <button type="button" className="btn" disabled>게임에 보내기</button>
              <p className="hint">{stage.def.id === SCENE_STAGES.motion ? '05 동작은 라이브러리에 보관하며 게임에 보내지 않습니다. ' : ''}{SCENE_SEND_WHY}</p>
            </section>
          ) : null}
          {stage.confirmReason ? (
            <section className="card">
              <label htmlFor="confirm-reason">검사 결과를 보고 확정하는 까닭</label>
              <p className="hint">{stage.confirmReason.text}</p>
              <textarea id="confirm-reason" className="input textarea textarea-sm" maxLength={CONFIRM_REASON_LIMIT} value={confirmReason}
                onChange={(event) => setConfirmReason(event.target.value)} />
            </section>
          ) : null}
          {stage.def.id === MANNEQUIN_STAGE && sameAsLatest ? (
            <section className="card">
              <ModelNextActions rigged={stages.some(({ def }) => def.id === RIG_STAGES[0])} parts={stages.find(({ def }) => def.id === RIG_STAGES[1])}
                onStage={p.onStage} onMotions={p.onMotions} />
            </section>
          ) : null}
          {sendable ? (nextAction?.toGame ? (editOnly ? <section className="card confirm-note">{editOnly}</section> : null) :
            <ConfirmCard
              stage={stage}
              text={`v${sendable.version}${josa(sendable.version, '을', '를')} 게임에 보냅니다. 에셋 전체를 내보내기 폴더에 씁니다.${game?.exported ? ` 이 에셋을 ${game.exported.exportVersion + 1}번째로 보냅니다.` : ''}`}
              label={sendable.exportVersion ? '보냄' : '게임에 보내기'}
              // 판단 1: no question before sending (it only writes the export folder); after it, where it went and what is next.
              after={sendable.exportVersion ? <SentNext root={root} assetId={assetId} /> : null}
              why={sendable.exportVersion
                ? `v${sendable.version}${josa(sendable.version, '을', '를')} 게임에 보냈습니다 (${sendCount(sendable.exportVersion)}). 내보내기 폴더에 썼습니다.`
                : stage.sendWhy ? stage.sendWhy
                : gameError ? `내보내기 상태를 읽지 못했습니다(${gameError}). 위의 「다시 읽기」를 눌러 주세요.`
                  : game ? null : '내보내기 상태를 읽는 중입니다…'}
              busy={p.busy}
              onConfirm={() => void sendToGame()}
              onEdit={onEditor}
              editWhy={editWhy}
              error={sendError?.version === sendable.version ? sendError.text : null}
            />
          ) : nextAction?.confirm ? null : graph.kind === 'character' && stage.confirmWhy !== null ? (
            // M20 3: nothing to confirm, so no card fixed at the bottom over 다시 요청: why, in the cards' flow,
            // unless 「할 일」 says it already (확정했습니다, 렌더할 차례입니다).
            !confirmNote && !editOnly ? null : <section className="card confirm-note">
              {confirmNote ? <p className="confirm-text">{confirmNote}</p> : null}
              {editOnly}
            </section>
          ) : (
            <ConfirmCard
              stage={stage}
              text={confirmText}
              label={confirmLabel(stage, next)}
              why={stage.confirmWhy ?? (stage.confirmReason && !confirmReason.trim() ? '확정 까닭을 적어 주세요.' : null)}
              busy={p.busy}
              primary={!nextAction?.primary}
              onConfirm={() => void confirm()}
              onEdit={editInTodo && graph.kind === 'character' ? null : onEditor}
              editWhy={editWhy}
            />
          )}
        </aside>
      </div>
    </div>
  )
}

/** 「방향 그림 더하기」: gives a character asked without directions a direction set, which adds 07 after this stage. */
function AddDirections(p: {
  root: string; assetId: string; sets: DirectionSetName[]; blocked: { set: DirectionSetName; why: string }[]
  setMessage: (m: string | null) => void; onAdded: () => void
}): React.JSX.Element {
  const [picked, setSet] = useState<DirectionSetName | null>(p.sets[0] ?? null)
  const [adding, setAdding] = useState(false)
  const set = picked !== null && p.sets.includes(picked) ? picked : p.sets[0] ?? null
  // The sets it cannot add stay in words beside the button (the game's view, parts with a quarter view).
  // One reason for several sets (옆모습 게임) is said once.
  const why = [...new Set(p.blocked.map((b) => b.why))]
    .map((reason) => `${p.blocked.filter((b) => b.why === reason).map((b) => DIRECTION_SET_LABELS[b.set]).join(', ')}: ${reason}`).join(' · ')
  const add = async (): Promise<void> => {
    if (set === null) return
    setAdding(true)
    const r = await window.aixelStages.addDirections({ root: p.root, assetId: p.assetId }, set)
    setAdding(false)
    if (!r.ok) return p.setMessage(`방향 그림을 더하지 못했습니다: ${r.error}`)
    p.setMessage(`${DIRECTION_SET_LABELS[set]} 세트를 더했습니다. 07 방향에서 그립니다.`)
    p.onAdded()
  }
  return (
    <span className="hint">
      {p.sets.length > 1 ? (
        <select className="input input-sm" aria-label="더할 방향 세트" value={set ?? ''} onChange={(e) => setSet(e.target.value as DirectionSetName)}>
          {p.sets.map((name) => <option key={name} value={name}>{DIRECTION_SET_LABELS[name]}</option>)}
        </select>
      ) : null}
      <button type="button" className="btn btn-sm" disabled={adding || set === null} aria-describedby={why ? 'add-directions-why' : undefined} onClick={() => void add()}>
        방향 그림 더하기{p.sets.length > 1 || set === null ? '' : ` · ${DIRECTION_SET_LABELS[set]}`}
      </button>
      {adding ? ' 더하는 중…' : null}
      {why ? <span id="add-directions-why"> {why}</span> : null}
    </span>
  )
}

/** A body the 모형 of a character without a part rig may take: the app's plans and the library's confirmed ones. */
interface ModelBody { value: string; label: string; plan: { id: string; version: number } }

function modelBodies(items: BodyPlanItem[]): ModelBody[] {
  return items.flatMap((item) => item.version !== null && item.confirmed ? [{
    value: `${item.id}@${item.version}`, plan: { id: item.id, version: item.version },
    label: item.builtIn ? item.confirmed.label : `${item.confirmed.label} v${item.version} (라이브러리)`
  }] : [])
}

/**
 * 「모형 단계 더하기」: puts the 모형 stage after 04. A character without a part rig picks the 모형's body here (M12c);
 * only `meta.bodyPlan` changes, so 04, its motions and its export stay as they are.
 */
function AddMannequin(p: { root: string; assetId: string; needsBody: boolean; setMessage: (m: string | null) => void; onAdded: () => void }): React.JSX.Element {
  const [adding, setAdding] = useState(false)
  const [bodies, setBodies] = useState<ModelBody[] | null>(null)
  const [chosen, setChosen] = useState('')
  const [readWhy, setReadWhy] = useState<string | null>(null)
  useEffect(() => {
    if (!p.needsBody) return
    let active = true
    void window.aixelMannequinLibrary.bodies(p.root).then((r) => {
      if (!active) return
      if (!r.ok) return setReadWhy(`몸 틀을 읽지 못했습니다: ${r.error}`)
      const list = modelBodies(r.value.items)
      setBodies(list)
      setChosen((now) => now || (list.find(({ plan }) => plan.id === 'humanoid') ?? list[0])?.value || '')
    })
    return () => { active = false }
  }, [p.root, p.needsBody])
  const body = bodies?.find(({ value }) => value === chosen) ?? null
  const add = async (): Promise<void> => {
    if (p.needsBody && !body) return
    setAdding(true)
    const r = await window.aixelStages.addMannequin({ root: p.root, assetId: p.assetId }, body?.plan)
    setAdding(false)
    if (!r.ok) return p.setMessage(`모형 단계를 더하지 못했습니다: ${r.error}`)
    p.setMessage(`모형 단계를 더했습니다${body ? ` (몸 틀 ${body.label})` : ''}. 손질 단계 다음 「모형」에서 3D 모형을 그림에 맞춥니다.`)
    p.onAdded()
  }
  return (
    <span className="hint">
      {p.needsBody ? (
        <label>
          몸 틀{' '}
          <select value={chosen} disabled={adding || !bodies} aria-label="모형 몸 틀" onChange={(e) => setChosen(e.target.value)}>
            {bodies ? null : <option value="">{readWhy ? '읽지 못함' : '읽는 중'}</option>}
            {(bodies ?? []).map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>{' '}
        </label>
      ) : null}
      <button type="button" className="btn btn-sm" disabled={adding || (p.needsBody && !body)} onClick={() => void add()}>모형 단계 더하기</button>
      {adding ? ' 더하는 중…' : null}
      {readWhy ? ` ${readWhy}` : null}
    </span>
  )
}

/**
 * 「부위 리그 더하기」 (M12c): 05 and 06 on the 모형's body, for a character drawn without a part rig. M12d: without a
 * 모형 (`custom`), a 직접 구성 rig whose 05 the AI joints, for a body no plan fits (게).
 */
function AddPartRig(p: { root: string; assetId: string; custom: boolean; setMessage: (m: string | null) => void; onAdded: () => void }): React.JSX.Element {
  const [adding, setAdding] = useState(false)
  const [asking, setAsking] = useState(false)
  const add = async (): Promise<void> => {
    setAsking(false)
    setAdding(true)
    const r = await window.aixelStages.addPartRig({ root: p.root, assetId: p.assetId })
    setAdding(false)
    if (!r.ok) return p.setMessage(`부위 리그를 더하지 못했습니다: ${r.error}`)
    p.setMessage(p.custom
      ? '몸 틀 없이 부위 리그를 더했습니다. 관절 단계에서 AI로 관절을 놓고, 부위 단계를 확정하면 부위 단계에서 이 그림에 맞춘 몸 틀을 만들 수 있습니다. 지금 동작은 손질 그림을 그대로 씁니다.'
      : '부위 리그를 더했습니다. 모형 다음 05 관절, 06 부위가 생겼습니다. 지금 동작은 04를 그대로 쓰고, 06을 확정할 때까지 04로 내보냅니다.')
    p.onAdded()
  }
  // The 직접 구성 rig takes the 모형 button away for good (its body has no plan until 06 makes one): ask first.
  const ask = (): void => {
    setAsking(true)
    p.setMessage('몸 틀 없이 부위 리그를 더하면 「모형 단계 더하기」가 사라지고 되돌릴 수 없습니다. 모형은 관절 단계와 부위 단계를 확정하고 부위 단계에서 몸 틀을 만든 뒤에야 생깁니다. 사람형이나 네발이면 모형 단계를 먼저 더하세요. 게처럼 내장 몸 틀이 맞지 않는 몸에만 씁니다.')
  }
  const back = (): void => {
    setAsking(false)
    p.setMessage(null)
  }
  if (asking) return (
    <span className="hint">
      <button type="button" className="btn btn-sm" onClick={() => void add()}>몸 틀 없이 더하기</button>
      <button type="button" className="btn btn-sm" onClick={back}>그만두기</button>
    </span>
  )
  return (
    <span className="hint">
      <button type="button" className="btn btn-sm" disabled={adding} onClick={() => (p.custom ? ask() : void add())}>{p.custom ? '몸 틀 없이 부위 리그 더하기' : '부위 리그 더하기'}</button>
      {adding ? ' 더하는 중…' : null}
    </span>
  )
}

/** An input version's picture; an 08 stage sees its own direction of 07, not 07's first cut (M10f). */
function inputPreview(stages: StageView[], stageId: string, inputStage: string, version: number): string | null {
  const found = stages.find((s) => s.def.id === inputStage)?.versions.find((v) => v.version === version)
  const dir = partsStageDirection(stageId)
  if (dir && inputStage === DIRECTIONS_STAGE) return found?.directionPictures?.find((d) => d.direction === dir)?.preview ?? null
  return found?.preview ?? null
}

/** 방향 그림 3장 · 기준 그림과 나란히: the base is counted apart, as on the result card. */
function directionSummary(pictures: DirectionPicture[]): string {
  const drawn = pictures.filter(({ kind }) => kind !== 'base').length
  return `방향 그림 ${drawn}장${pictures.length > drawn ? ' · 기준 그림과 나란히 봅니다' : ''}`
}

function StageStrip({ stages, runs, current, onStage }: { stages: StageView[]; runs: RunView[]; current: string; onStage: (id: string) => void }): React.JSX.Element {
  return (
    <div className="strip">
      <span className="hint strip-label">기준 그림 · 차례로 확정합니다</span>
      <ol className="strip-row">
        {stages.map((s, i) => {
          const chip = stageChip(s, stageRun(s, runs), stages)
          const direction = partsStageDirection(s.def.id)
          return (
            <li key={s.def.id} className={direction ? 'strip-item strip-item-direction' : 'strip-item'}>
              {i > 0 ? <span className="strip-arrow" aria-hidden="true">›</span> : null}
              <button type="button" className="strip-box" title={s.def.label} aria-current={s.def.id === current ? 'step' : undefined} onClick={() => onStage(s.def.id)}>
                <span className="strong">
                  {direction ? <span className="strip-direction-name">08 {RIG_DIRECTION_WORDS[direction]}</span> : s.def.label}
                  {s.def.id === current ? ' · 지금 연 단계' : ''}
                </span>
                <span className="strip-sub">
                  {stageWasSkipped(s, stages) && !chip ? '건너뜀' : stageSub(s)} {chip ? <StateChip chip={chip} /> : null}
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

function VersionStrip({ stage, labels, startedPreview, compare, onCompare, locked, confirmedAs, countCells = true }: {
  stage: StageView
  labels: Map<string, string>
  startedPreview: string | null
  compare: CompareWith | null
  onCompare: (c: CompareWith) => void
  /** Why the version buttons are off now (another comparison is on screen), or null. */
  locked: string | null
  /** The version the draft or picked candidate is (확정 직후), or null while there is something to confirm. */
  confirmedAs: number | null
  /** 3D drafts are scenes, not cells: their card leaves the cell count out. */
  countCells?: boolean
}): React.JSX.Element {
  const state = confirmedAs ? `v${confirmedAs}${ro(confirmedAs)} 확정함` : '확정 전'
  const startedFrom = stage.draft?.startedFrom ?? null
  const fromOther = startedFrom && startedFrom.stageId !== stage.def.id ? startedFrom : null
  if (stage.def.candidates) {
    const picked = stage.design?.candidates.find((c) => c.id === stage.design?.pickedId) ?? null
    return (
      <div className="versions">
        <div className="ver-card ver-static">
          <Mini src={picked?.preview ?? null} width={112} height={60} />
          <span>
            <span className="strong">고른 시안</span>
            <span className="ver-line">{picked ? `시안 ${picked.number}` : '아직 고르지 않음'}</span>
            <span className="ver-line">{picked ? state : ' '}</span>
          </span>
        </div>
        <p className="hint">
          {stage.versions.length === 0
            ? `아직 확정한 판이 없습니다. 고른 시안을 확정하면 ${stage.def.label} v1이 됩니다.`
            : `확정한 판 ${stage.versions.length}개 · 최신 v${stage.versions.at(-1)?.version}`}
        </p>
      </div>
    )
  }
  return (
    <div className="versions">
      {stage.draft ? (
        <div className="ver-card ver-static">
          <Mini src={stage.draft.preview} width={112} height={60} />
          <span>
            <span className="strong">작업본</span>
            <span className="ver-line">{refText(startedFrom, labels) ? `${refText(startedFrom, labels)}에서 시작` : '빈 그림에서 시작'}</span>
            <span className="ver-line">{countCells ? `${stage.draft.changedCells ? `고친 칸 ${stage.draft.changedCells}개` : '고친 칸 없음'} · ` : ''}{state}</span>
          </span>
        </div>
      ) : null}
      {[...stage.versions].reverse().slice(0, 3).map((v) => {
        const on = compare?.kind === 'version' && compare.version === v.version
        return (
          <button key={v.version} type="button" className="ver-card" aria-pressed={on} disabled={locked !== null} title={locked ?? undefined} onClick={() => onCompare({ kind: 'version', version: v.version })}>
            <Mini src={v.preview} width={56} height={60} />
            <span>
              <span className="strong">
                v{v.version}
                {on ? ' · 비교 중' : ''}
              </span>
              <span className="ver-line">{v.inputs[0] ? `${refText(v.inputs[0], labels)}에서 만듦` : '처음 판'}</span>
              {v.confirmNote ? <span className="ver-line">확정 까닭 「{v.confirmNote.reason}」</span> : null}
              <span className="ver-line" title={v.checksOff?.length ? `확정할 때 꺼 둔 검사: ${v.checksOff.map(({ label }) => label).join(', ')}` : undefined}>
                {v.exported ? '게임에 보냄' : `${formatDay(v.committedAt)} 확정`}{v.outputChange === 'same-settings-rerender' ? ' · 설정 같음, 다시 렌더함' : ''}
                {/* M19: the checks turned off when it was confirmed; the card keeps its height, so on the same line. */}
                {v.checksOff?.length ? ` · 꺼 둔 검사 ${v.checksOff.slice(0, 2).map(({ label }) => label).join(', ')}${v.checksOff.length > 2 ? ` 외 ${v.checksOff.length - 2}개` : ''}` : ''}
              </span>
            </span>
          </button>
        )
      })}
      {fromOther ? (
        <button type="button" className="ver-card" aria-pressed={compare?.kind === 'input'} disabled={locked !== null} title={locked ?? undefined} onClick={() => onCompare({ kind: 'input' })}>
          <Mini src={startedPreview} width={56} height={60} />
          <span>
            <span className="strong">
              {refText(fromOther, labels)}
              {compare?.kind === 'input' ? ' · 비교 중' : ''}
            </span>
            <span className="ver-line">앞 단계의 판</span>
            <span className="ver-line">이 작업본이 시작한 판</span>
          </span>
        </button>
      ) : null}
      {stage.versions.length === 0 && !stage.draft ? <p className="hint">아직 확정한 판이 없습니다.</p> : null}
      {locked ? <p className="hint">{locked}</p> : null}
    </div>
  )
}

/** The draft is exactly this confirmed version (확정 직후, or nothing changed since). */
function isLatestDraft(stage: StageView, latest: StageView['versions'][number]): boolean {
  return stage.draft?.matchesLatest ?? (latest.documentHash === stage.draft?.documentHash)
}

function formatDay(iso: string): string {
  const d = new Date(iso)
  return `${d.getMonth() + 1}월 ${d.getDate()}일`
}

function Candidates({ stage, redos, backdrop, onPick, disabled }: {
  stage: StageView
  redos: Map<string, string | null>
  backdrop: Backdrop
  onPick: (id: string) => void
  disabled: boolean
}): React.JSX.Element {
  const list = stage.design?.candidates ?? []
  const byId = new Map(list.map((c) => [c.id, c]))
  const confirmed = new Map((stage.design?.confirmed ?? []).map((c) => [c.candidateId, c.version]))
  if (list.length === 0) {
    return (
      <div className={`pic pic-${backdrop}`}>
        <p className="pic-empty">아직 시안이 없습니다. 오른쪽에서 시안을 요청하면 여기에 붙습니다.</p>
      </div>
    )
  }
  return (
    <div className={`pic pic-${backdrop} cand-grid`}>
      {list.map((c) => {
        const picked = stage.design?.pickedId === c.id
        const checks = (stage.checks?.checks ?? []).filter((k) => k.candidateId === c.id).map((k) => `${k.label} ${k.amount}`)
        const from = c.fromCandidate ? byId.get(c.fromCandidate) : null
        const redo = c.fromCandidate || (c.runId && redos.has(c.runId))
        const reason = c.runId ? redos.get(c.runId) : null
        const version = confirmed.get(c.id)
        return (
          <button key={c.id} type="button" className="cand" aria-pressed={picked} disabled={disabled} onClick={() => onPick(c.id)}>
            <span className="cand-pic">
              <Mini src={c.preview} width={240} height={180} />
            </span>
            <span className="cand-title">
              시안 {c.number}
              {picked ? <span className="tag-picked">고른 시안</span> : null}
              {version ? <span className="tag-done">v{version}{ro(version)} 확정</span> : null}
            </span>
            <span className="ver-line">
              {from ? `시안 ${from.number}${josa(from.number, '을', '를')} 다시 요청` : redo ? '다시 요청' : '첫 요청'} · {c.tool === 'human' ? '사람' : c.tool === 'asset' ? '시작할 그림' : RUN_TOOL_LABELS[c.tool as RunTool] ?? c.tool} · {formatDay(c.createdAt)}
            </span>
            {c.assetInputs?.map(({ slot, label, source, version }) => <span className="ver-line" key={slot}>{label} · {source.name} v{version}</span>)}
            {reason ? <span className="ver-line">요청 이유 「{reason}」</span> : null}
            <span className="ver-line">{c.note ? `「${c.note}」` : checks.join(' · ') || `${c.width}×${c.height}`}</span>
          </button>
        )
      })}
    </div>
  )
}

function OutlineSetting({ root, assetId, required, byFinish, onSaved, setMessage }: {
  root: string
  assetId: string
  required: boolean
  /** M14b: 「마무리」 draws the outline, so the drawn picture's outline checks are off whatever this says. */
  byFinish: boolean
  onSaved: () => void
  setMessage: (text: string) => void
}) {
  const [pending, setPending] = useState<boolean | null>(null)
  useEffect(() => setPending(null), [root, assetId, required])
  const save = async (next: boolean) => {
    setPending(next)
    try {
      const result = await window.aixelStages.setOutline({ root, assetId }, next)
      if (result.ok) return onSaved()
      setMessage(result.error)
    } catch (error) {
      setMessage(String(error))
    }
    setPending(null)
  }
  if (byFinish) return <span className="asset-outline hint" title="게임에 보낼 때 외곽선을 그어, 그린 그림의 외곽선 검사는 하지 않습니다">외곽선은 보낼 때 그림</span>
  return <label className="asset-outline">
    <input type="checkbox" aria-label="외곽선 필수" checked={pending ?? required} disabled={pending !== null}
      onChange={(event) => void save(event.currentTarget.checked)} />
    <span>외곽선 {(pending ?? required) ? '필수' : '선택'}</span>
  </label>
}

/**
 * M14b 「마무리」: outline, shade colour and anti-aliasing drawn over every picture sent to the game. Each change is
 * saved at once; the confirmed pictures stay as drawn, so nothing needs confirming again.
 */
function FinishSetting({ root, assetId, view, onSaved, setMessage }: {
  root: string
  assetId: string
  view: AssetFinishView
  onSaved: () => void
  setMessage: (text: string) => void
}) {
  const [pending, setPending] = useState<FinishSettings | null>(null)
  useEffect(() => setPending(null), [root, assetId, view.settings])
  const now = pending ?? view.settings ?? FINISH_OFF
  const save = async (next: FinishSettings) => {
    setPending(next)
    try {
      const result = await window.aixelStages.setAssetFinish({ root, assetId }, next)
      if (result.ok) return onSaved()
      setMessage(result.error)
    } catch (error) {
      setMessage(String(error))
    }
    setPending(null)
  }
  const busy = pending !== null
  const step = <K extends keyof FinishSettings>(key: K, on: boolean) => void save({ ...now, [key]: on ? FINISH_STEP_ON[key] : false })
  return (
    <details className="asset-finish">
      <summary>보낼 때 외곽선: {finishWords(now)}</summary>
      <div className="asset-finish-pop">
        <p className="hint">게임에 보내는 그림에 마지막으로 그립니다. 확정한 그림은 그대로 두고, 검사와 다시 짓기도 외곽선을 입히기 전 그림으로 합니다.</p>
        <label>
          <input type="checkbox" checked={!!now.outline} disabled={busy} onChange={(e) => step('outline', e.currentTarget.checked)} /> 외곽선
        </label>
        {now.outline ? (
          <span className="asset-finish-opt">
            <select className="input input-sm" aria-label="외곽선 모서리" value={now.outline.neighbors} disabled={busy}
              onChange={(e) => now.outline && void save({ ...now, outline: { ...now.outline, neighbors: Number(e.currentTarget.value) === 8 ? 8 : 4 } })}>
              <option value={4}>4방향</option>
              <option value={8}>8방향</option>
            </select>
            <span className="hint">색: {now.outline.color === 'auto' ? '자동 · 안쪽 색보다 어둡게' : now.outline.color}</span>
          </span>
        ) : null}
        <p className="hint">켜면 그린 그림의 외곽선 검사는 「외곽선 선택」처럼 하지 않습니다.</p>
        <label>
          <input type="checkbox" checked={!!now.shade} disabled={busy} onChange={(e) => step('shade', e.currentTarget.checked)} /> 그늘색
        </label>
        {now.shade ? (
          <span className="asset-finish-opt">
            <select className="input input-sm" aria-label="빛 방향" value={now.shade.light} disabled={busy}
              onChange={(e) => void save({ ...now, shade: { light: e.currentTarget.value === 'top-right' ? 'top-right' : 'top-left' } })}>
              <option value="top-left">빛 왼쪽 위</option>
              <option value="top-right">빛 오른쪽 위</option>
            </select>
          </span>
        ) : null}
        <label>
          <input type="checkbox" checked={!!now.antialias} disabled={busy} onChange={(e) => step('antialias', e.currentTarget.checked)} /> 안티에일리어싱
        </label>
        {now.antialias ? (
          <span className="asset-finish-opt">
            <select className="input input-sm" aria-label="안티에일리어싱 최소 길이" value={now.antialias.minRun} disabled={busy}
              onChange={(e) => void save({ ...now, antialias: { minRun: Number(e.currentTarget.value) } })}>
              {[2, 3, 4].map((n) => <option key={n} value={n}>{n}칸 이상 이어진 꺾임만</option>)}
            </select>
          </span>
        ) : null}
        {view.sent ? <p className="hint hint-warn">{view.sent}</p> : null}
      </div>
    </details>
  )
}
