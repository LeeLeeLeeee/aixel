import { LayeredSendDialog } from '../layers/LayeredSendDialog'
import { LayersStage } from './LayersStage'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePopClose } from './usePopClose'
import type { CharacterTodo, TodoFocus } from '../../shared/characterTodos'
import { CharacterTodos, useCharacterTodos } from './CharacterTodos'
import { TilesetRebuildCard } from './kinds/TilesetRebuildCard'
import { PropCanvasCard } from './kinds/PropCanvasCard'
import { lastSentText, SENT_SUCCESS, sendCount, type AssetGameInfo } from '../../shared/api'
import { OpenFolderButton, SentNext } from '../common/SentNext'
import { EffectSendDialog, EffectSendNext, EffectSendTodo } from '../effects/EffectSendDialog'
import { AGY_ONE_DIRECTION, RUN_TOOL_LABELS, cleanCellSpans, type CleanupOverrides, type OverlapCell, type RunResult, type RunCell, type RunLog, type RunRigSnapshot, type RunTask, type RunTool, type RunView } from '../../shared/runs'
import { DIRECTION_WORDS as RIG_DIRECTION_WORDS, DIRECTION_SET_LABELS, DIRECTION_SETS, DIRECTIONS_STAGE, partsStageDirection, RIG_STAGES, type Direction, type DirectionPicture, type DirectionSetName } from '../../shared/rig'
import type { AssetFinishView, CellPoint, InputVersionRef, PartEditCounts, StageGraph, StageResult, StageVersionRow, StageView } from '../../shared/stages'
import { ModelNextActions } from '../mannequin/ModelNextActions'
import { partLabel } from '../../core/methods/pixel/rigNames'
import { RunChoiceFields, saveTool, useRunChoice } from '../common/RunChoice'
import { useDiffCells, useImageSize, usePaintedPreview, type PaintCell } from '../common/images'
import { OpacityControl } from '../common/OpacityControl'
import { TopBar, useAssetRuns } from '../common/TopBar'
import {
  ChecksCard, CleanRulesCard, CleanupReviewCard, ConfirmCard, confirmLabel, DesignBatchCard, RedoCard, ResultCard, RunCard, StartCard, StoppedCard, UpstreamCard, ZoomCard,
  type InputChoice
} from './Cards'
import { DirectionStrip, Mini, PicturePair, Single, useCleanupColorSpans, type Backdrop, type CompareMode, type Mark } from './Picture'
import { KindCard } from './kinds/KindCard'
import { EffectFramesCard } from './kinds/EffectFramesCard'
import { SCENE_STAGES, type SceneCutKey } from '../../shared/scene'
import { SCENE_EDITOR_STAGES, SCENE_SEND_WHY, type SceneSetView } from '../../shared/sceneEditor'
import { useScenePreview } from '../scene/useScenePreview'
import { ScenePlayer } from '../scene/ScenePlayer'
import { useSceneRender } from '../scene/SceneRenderCard'
import { renderWithDefaults } from '../scene/renderWithDefaults'
import { SceneAiRequestCard, SceneResultCard, sceneDetail } from '../scene/SceneAiCards'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import {
  acceptedCleanRun, changedCellCount, cleanRules, cleanedWords, confirmText, messageLine, missingRequestedWeapon, modelLegProblems, motionButtonFor, nextStep, nothingToCompare, refText, sendCardTitle,
  CLEANUP_SETTINGS, cleanupGaps, cleanupGroups, directionsRowShown, pictureSetWords, type CleanupFocus, showsJointComparison, stagePurpose, stageSituation, titleLine
} from './stageModel'
import type { BodyPlanItem } from '../../shared/mannequinLibrary'
import { DIRECTION_WORDS } from '../scene/sceneValues'
import type { SceneAiTask, SceneRunAccept } from '../../shared/sceneRuns'
import type { PaintDesignRunTask } from '../../shared/paint'
import type { PictureSetPick } from '../../shared/assetInputs'
import { CONFIRM_REASON_LIMIT, type MaterialEdge } from '../../shared/tileKinds'
import { TileMotionCard, TileMotionSetting } from './TileMotionCard'
import { TILE_MOTION_PAINT } from '../../shared/layered/paint'
import { TILESET_FINISH_STAGE, TILESET_MOTION_STAGE } from '../../shared/tileKinds'
import { TileCard } from './TileCard'
import { PaintScriptCard } from './PaintScriptCard'
import { AssetInputsCard } from './AssetInputsCard'
import { KIND_CARDS, KIND_JUDGED_STAGES } from '../../shared/kinds'
import { propFinishChanges } from '../../shared/propFinish'
import { StateChip } from './StateChip'
import { NextAction, WorkerLine } from './NextAction'
import { OldMotionsAsk } from './OldMotionsAsk'
import { RIG_CHAIN_SCREENS, RigChainCard, rigChainAsked, useRigChainBehind } from './RigChainCard'
import { JointOverlay, movedJoints } from './JointOverlay'
import { wordJosa } from '../../shared/korean'
import {
  frameTimeChange,
  brushCells, cellKey, elapsedText, firstTask, isEnded, josa, queueWaitText, redoBlock, redoTask, scopeText, stageChip,
  sheetCell, stageRun, stageSub, stageWasSkipped, takesInputVersion, workerFor, workerLabel, workerScope, oldMotionsText, type RedoForm
} from './words'
import './stage.css'
import { FinishToggle, useFinishedPictures } from '../common/finish'
import { FINISH_OFF, FINISH_STEP_ON, finishWords, type FinishSettings } from '../../shared/finish'
import { useFocusCount, useProfileRefresh } from '../useFocus'
import { useRunReview } from './useRunReview'
import { useSendOnce } from './useSendOnce'
import { usePixelGridPick } from './PixelGridPick'
import { useStageChecks } from './useStageChecks'
import { useFinishEditing } from './useFinishEditing'
import { useRigActions } from './RigActions'
import { CheckSettingsMenu, confirmOffWords, useCheckSettings } from './CheckSettings'
import { settingByKey } from '../../shared/checkSettings'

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
  onEditor: (stageId: string, method: string, note?: string, hiddenPartId?: string | null) => void
  onMotions: () => void
  /** M12d: opens the 몸 틀 drafted from this character's 06 (「몸 틀 열기」), coming back to this stage. */
  onOpenBody: (id: string, stageId: string) => void
}

const EMPTY_FORM: RedoForm = { kind: 'reason', reason: '', painted: [], count: 3, inputVersion: null, cuts: [] }
/** M29: a part run marks its changed cells only up to this many; more squares would cover what was drawn. */
const PART_MARKS = 40

const DIRECTION_CHOICES = [
  ['n', 'e', 's', 'w'],
  ['ne', 'sw', 'nw']
] as const

type CompareWith = { kind: 'version'; version: number } | { kind: 'input' }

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
  const focus = useProfileRefresh(root)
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

/** 2판 2-3: whether the character has a confirmed motion, read only where 「할 일」 asks (its last stage); null meanwhile. */
/** Whether the character has a confirmed motion, and (W60m) the confirmed motions built on an older 기준 그림. */
function useHasMotion(root: string, assetId: string, wanted: boolean, revision: unknown): { has: boolean | null; old: readonly string[] } {
  const [state, setState] = useState<{ has: boolean | null; old: readonly string[] }>({ has: null, old: [] })
  const focus = useFocusCount()
  useEffect(() => {
    if (!wanted) { setState({ has: null, old: [] }); return }
    let live = true
    void window.aixelMotions.list({ root, assetId }).then(
      (list) => { if (live) setState({ has: list.motions.some(({ version }) => version !== null), old: list.oldBase?.names ?? [] }) },
      () => { if (live) setState({ has: null, old: [] }) })
    return () => { live = false }
  }, [root, assetId, wanted, focus, revision])
  return state
}

const NO_MOVES = new Set<string>()

export function StageBody(p: BodyProps): React.JSX.Element {
  const { stage, graph, stages, labels, runs, root, assetId } = p
  const situation = stageSituation(stage, graph, stages, runs, labels)
  const { traits, batch, run, going, waiting, scriptWaiting, stopped, sideRun, firstRun, latest, next, isLatest, sameAsLatest, upstreamShown, sendable } = situation
  const internalUpstream = situation.upstream
  const cleanupStage = stage.def.id === '03-clean' && graph.kind === 'character' && graph.method === 'pixel'
  const { paintRefine, paintDesign, scene, pixel02, sceneRenderStage, aiJoints, pictureSet, directions: directionStage, parts: partsStage } = traits
  // The buttons beside the stage strip (동작, 방향 세트, 모형, 부위 틀) are a drawn character's.
  const characterExtras = !pictureSet && !scene && traits.character
  const motion = motionButtonFor(stages, labels)
  const motionState = useHasMotion(root, assetId, characterExtras && traits.exportStage && !situation.following, latest?.version)
  const hasMotion = motionState.has
  // W60m: 「게임에 보내기」 with motions on an older 기준 그림 asks first (그대로 보내기 / 동작 먼저 고치기).
  const [askOld, setAskOld] = useState(false)
  const rigChain = useRigChainBehind(root, assetId, characterExtras && RIG_CHAIN_SCREENS.has(stage.def.id),
    `${stage.def.id}:${stage.state}:${stage.versions.length}:${stage.draft?.documentHash ?? ''}`)
  const target = useMemo(() => ({ root, assetId, stageId: stage.def.id }), [root, assetId, stage.def.id])
  const stagePage = useRef<HTMLDivElement>(null)
  // Read 할 일 again after the asset's check settings change.
  const [checksOpen, setChecksOpen] = useState(false)
  const [checksRevision, setChecksRevision] = useState(0)
  const checkSettings = useCheckSettings({ root, assetId }, 0)
  const todos = useCharacterTodos({ root, assetId, current: stage.def.id, runs, revision: checksRevision, enabled: traits.character })
  const checksChanged = (): void => {
    setChecksRevision((n) => n + 1)
    p.onGraphChanged()
  }
  // 3D (M9): 01–03 show the off-screen preview stored per settings; 04 and 05 show the rendered set.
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
  const now = useNow(going)

  // M20 16: a stage the app's script runs (픽셀, 정리) changes nothing on a reason alone, so 다시 요청 starts at 처음부터 다시.
  const baseKind: RedoForm['kind'] = stage.def.runner === 'script' ? 'restart' : 'reason'
  const [form, setForm] = useState<RedoForm>(p.cuts?.length ? { ...EMPTY_FORM, kind: 'cuts', cuts: p.cuts } : { ...EMPTY_FORM, kind: baseKind })
  const [cleanupAi, setCleanupAi] = useState(false)
  const [cleanupModel, setCleanupModel] = useState('')
  const [confirmReason, setConfirmReason] = useState('')
  const [tileCut, setTileCut] = useState<string | null>(null)
  const [chosenDirections, setChosenDirections] = useState<Direction[] | null>(null)
  // 다시 요청 starts from the AI, account and model of this stage's last run, else of the asset's last run.
  const lastChoice = [...runs].sort((a, b) => b.number - a.number)
    .filter((item) => item.worker.type === 'cli' && item.task.kind !== 'check' && item.target.assetId === assetId && !item.companionOf)
    .sort((a, b) => Number(b.target.stageId === stage.def.id) - Number(a.target.stageId === stage.def.id))
    .map((item) => item.worker.type === 'cli' ? item.worker.choice : null)[0] ?? null
  // M12e: agy draws new pictures only: 01 시안 (with 둘 다), 07 방향, and a kind's frame or pose sheet.
  const pickedWorker = useRunChoice(stage.def.candidates && !paintDesign ? 'pair'
    : [DIRECTIONS_STAGE, '04-frames', '06-poses'].includes(stage.def.id) ? 'pick' : 'none', lastChoice)
  const [backdrop, setBackdrop] = useState<Backdrop>('dark')
  const [compareMode, setCompareMode] = useState<CompareMode>('wipe')
  const [showDiff, setShowDiff] = useState(false)
  const [hoveredPart, setHoveredPart] = useState<string | null>(null)
  // M47: the picture opens alone; a comparison shows once the user picks a way to compare (or a version to compare with).
  const [compareOn, setCompareOn] = useState(false)
  const [folderError, setFolderError] = useState<string | null>(null)
  const [opacity, setOpacity] = useState(50)
  const [modelOpacity, setModelOpacity] = useState(50)
  // M29 리뷰 1: the chosen part a part run's comparison shows, when the run had more than one.
  const [partShown, setPartShown] = useState<string | null>(null)
  const [compareWith, setCompareWith] = useState<CompareWith | null>(null)
  const checksPanel = useRef<HTMLDivElement>(null)
  const cleanupRedoCard = useRef<HTMLElement>(null)
  const statusLine = useRef<HTMLParagraphElement>(null)
  // W66 리뷰 6: 「다시 검사」 pressed on another stage's 할 일 row runs here once the check can run.
  const recheckWanted = useRef(false)
  useEffect(() => {
    const target = p.todoFocus
    if (target?.kind === 'check' && target.recheck) recheckWanted.current = true
    if (target?.kind === 'check' && target.checkKey) {
      checks.select(target.checkKey)
      checksPanel.current?.focus()
    } else if (target?.kind === 'status') {
      statusLine.current?.focus()
    }
  }, [p.todoFocus])
  const [brush, setBrush] = useState<{ erase: boolean; size: number }>({ erase: false, size: 2 })
  const once = useSendOnce(p.setBusy)
  const [log, setLog] = useState<RunLog | null>(null)

  const reviewedRun = waiting ? run : acceptedCleanRun(stage, runs)
  const draftHash = stage.draft?.documentHash
  const review = useRunReview(reviewedRun?.runId ?? null, reviewedRun ? `${reviewedRun.state}/${reviewedRun.decision}/${draftHash ?? ''}` : '')
  const { error: resultError, keep, picks, picksMissing } = review
  const [previewUpdate, setPreviewUpdate] = useState<RunResult | null>(null)
  const [previewError, setPreviewError] = useState<{ runId: string; reason: string } | null>(null)
  const [focusedCleanup, setFocusedCleanup] = useState<{ runId: string; focus: CleanupFocus } | null>(null)
  const readResult = waiting && review.result?.runId === run?.runId ? review.result : null
  const result = waiting && previewUpdate?.runId === run?.runId &&
    (previewUpdate?.cleanupReview?.previewRevision ?? 0) > (readResult?.cleanupReview?.previewRevision ?? 0) ? previewUpdate : readResult
  const cleanupReview = result?.cleanupReview
  const plan = cleanupReview?.plan
  const candidateGroups = useMemo(() => plan ? cleanupGroups(plan) : [], [plan])
  const manualGaps = useMemo(() => plan ? cleanupGaps(plan) : [], [plan])
  const cleanupFocus = focusedCleanup?.runId === result?.runId ? focusedCleanup?.focus ?? null : null
  const colorSpans = useCleanupColorSpans(result?.beforePreview ?? null, cleanupFocus?.kind === 'color' ? cleanupFocus.color : null)
  const locationSpans = useMemo(() => {
    if (!plan || !cleanupFocus) return []
    switch (cleanupFocus.kind) {
      case 'color': return colorSpans
      case 'gap': return manualGaps[cleanupFocus.index] ?? []
      case 'candidate': return cleanCellSpans(plan.candidates.find(({ id }) => id === cleanupFocus.id)?.cells ?? '')
      case 'rule': return plan.candidates.flatMap(({ options }) => options.filter(({ rule }) => rule === cleanupFocus.rule).flatMap(({ cells }) => cleanCellSpans(cells)))
    }
  }, [plan, cleanupFocus, colorSpans, manualGaps])
  const cleanupLocation: Mark | undefined = locationSpans.length ? {
    key: 'cleanup-location', cell: locationSpans[0], spans: locationSpans, label: cleanupFocus?.kind === 'gap' ? '빈 틈' : null,
    strong: true, outline: true, location: true
  } : undefined
  const previewCleanup = async (overrides: CleanupOverrides): Promise<void> => {
    if (!result || !cleanupReview || p.busy) return
    await once(async () => {
      setPreviewError(null)
      try {
        const preview = await window.aixelRuns.previewCleanup({ runId: result.runId, previewRevision: cleanupReview.previewRevision, overrides })
        if (preview.ok) setPreviewUpdate(preview.result)
        else setPreviewError({ runId: result.runId, reason: preview.error })
      } catch (error) {
        setPreviewError({ runId: result.runId, reason: error instanceof Error ? error.message : String(error) })
      }
    })
  }
  const draftCleanup = !waiting && draftHash && review.result?.runId === reviewedRun?.runId &&
    review.result?.draftHash === draftHash && review.result.aiHash === draftHash ? review.result : null
  const cleanupResult = upstreamShown ? null : result ?? draftCleanup
  const cleanup = useMemo(() => cleanRules(cleanupResult?.cleaned, cleanupResult?.cleanedCells, !!cleanupResult?.cleanupReview || cleanupStage && !cleanupResult?.cleaned?.closed), [cleanupResult, cleanupStage])
  const reserveCleanCards = stage.def.id === '03-clean' && !upstreamShown && (waiting || !!stage.draft)
  const checks = useStageChecks({ stage, traits, firstRun, sameAsLatest, runs, target, busy: p.busy, once, setMessage: p.setMessage, overlaps: result?.overlaps ?? [], cleanup })
  const { chosen, chosenCleanup, marks: checkMarks, recheck } = checks
  const recheckReady = recheck?.why === null
  useEffect(() => {
    if (!recheckWanted.current || !recheckReady) return
    recheckWanted.current = false
    void checks.runCheck()
  }, [recheckReady, p.todoFocus])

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
  const compare: CompareWith | null = compareWith ?? (latest ? { kind: 'version', version: latest.version } : startedFrom ? { kind: 'input' } : null)
  const compareVersionRow = compare?.kind === 'version' ? stage.versions.find((v) => v.version === compare.version) : undefined
  const comparePreview = compare?.kind === 'version' ? compareVersionRow?.preview ?? null : startedPreview
  const compareLabel = compare?.kind === 'version' ? `${latest && compare.version === latest.version ? '이전 판 · ' : ''}${compare.version}판` : refText(startedFrom, labels) ?? ''
  const compareTargetLabel = `비교: ${stage.draft ? '작업본' : `${latest?.version ?? ''}판`}과 ${compareLabel.replace(/^이전 판 · /, '')}`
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
  // W65: the size of the confirmed version, offered first among the 그림 칸 크기 chips of a 처음부터 다시.
  const latestSize = useImageSize(latest?.preview ?? null)
  // M14b: previews of pictures that go to the game show 「마무리 후」 unless 「마무리 전」 is chosen; checks stay on the drawn picture.
  const finishFrame = stage.frameSheet ? { width: stage.frameSheet.width, height: stage.frameSheet.height } : undefined
  const [finishedShown, finishedCompare] = useFinishedPictures([shownPreview, comparePreview], stage.finish, finishFrame)
  const beforeDiff = finishedCompare ?? comparePreview
  const afterDiff = activeTile ? stage.draft?.preview ?? latest?.preview ?? null : finishedShown ?? shownPreview
  const diff = useDiffCells(traits.paint || scene ? null : beforeDiff, afterDiff)
  const diffSpans = useMemo(() => diff && showDiff ? cleanCellSpans(diff) : [], [diff, showDiff])
  const finishedDirections = useFinishedPictures(stage.directionPictures?.map(({ preview }) => preview) ?? [], stage.finish)
  const finishedCompared = useFinishedPictures(comparedPictures?.map(({ preview }) => preview) ?? [], stage.finish)
  const shownDirections = stage.directionPictures?.map((d, i) => ({ ...d, preview: finishedDirections[i] ?? d.preview })) ?? null
  const shownCompared = comparedPictures?.map((d, i) => ({ ...d, preview: finishedCompared[i] ?? d.preview })) ?? null

  // ── 칠하기 ──
  const painting = form.kind === 'painted' && !stage.def.candidates && !going && (!waiting || cleanupStage && !upstreamShown) && stage.draft !== null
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
  // 직접 고치기 always opens this stage's own draft (05, 06, 07 too: the part rig screen); with none yet it says why.
  const ownDraft = stage.draft !== null || stage.versions.length > 0
  const editWhy = ownDraft ? null : stage.def.runner === 'human' ? '앞 단계를 확정하면 고칠 작업본이 생깁니다.' : '이 단계를 한 번 실행하면 고칠 작업본이 생깁니다.'
  const directionAllowed: readonly Direction[] = DIRECTION_SETS[p.graph.directionSet ?? 'top-down'].allowed
  const directions = (chosenDirections ?? (latest?.directionPictures ?? stage.directionPictures ?? [])
    .filter(({ kind }) => kind === 'drawn').map(({ direction }) => direction))
    .filter((direction) => direction !== baseDirection && directionAllowed.includes(direction))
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
  const worker = tileRedo ? { type: 'cli' as const, choice: pickedWorker.choice }
    : sceneRenderStage ? { type: 'app' as const, job: 'render' as const, name: stage.def.label } : workerFor(stage.def, pickedWorker.choice)
  const pickInput = takesInputVersion(stage, task)
  const inputVersion = pickInput ? form.inputVersion : null
  // A run on the draft names the input version the draft started from, not the newest one.
  const draftStart = stage.draft?.startedFrom
  const draftInput = draftStart && input && stage.def.inputs.includes(draftStart.stageId) ? draftStart.version : null
  const motionInput = stage.def.id === TILESET_MOTION_STAGE && draftStart
    ? draftInput ?? stage.versions.find((v) => v.version === draftStart.version && draftStart.stageId === stage.def.id)
      ?.inputs.find(({ stageId }) => stageId === TILESET_FINISH_STAGE)?.version
    : undefined
  const pixelGrid = traits.pixelGridStage &&
    (task.kind === 'stage' || (task.kind === 'redo' && task.redo.kind === 'restart'))
  const gridVersion = inputVersion ?? input?.versions.at(-1)
  const { logicalSize, why: logicalWhy, node: gridPick } = usePixelGridPick(target, pixelGrid, gridVersion, graph.materialSwatch, latestSize)
  const inputText = input ? `${input.label} ${inputVersion ?? motionInput ?? (pickInput ? null : draftInput) ?? input.versions.at(-1) ?? '?'}판` : null
  // Before a run the AI, 계정 and 모델 fields sit right under 범위, so the line names the AI only and keeps its height.
  const scope = scopeText(stage, task, inputText, workerLabel(worker))
  const stageWhy = firstRun
    ? going || waiting ? '이 단계의 실행이 끝난 뒤 요청할 수 있습니다.' : stage.redoWhy
    : redoBlock(stage, form, run)
  const tileWhy = tileRedo && stage.kindPanel?.panel === 'tileset' && !activeTile ? '고칠 타일을 골라 주세요.' : null
  const directionWhy = !directionStage ? null : !directions.length ? '그릴 방향을 하나 이상 골라 주세요.'
    : worker.type === 'cli' && worker.choice.tool === 'agy' && directions.length > 1 ? AGY_ONE_DIRECTION : null
  // M10c: 05 from the model starts from the newest confirmed 모형 fitted to the 04 version picked (core runs.ts).
  const modelStage = traits.jointsFromModel ? stages.find((s) => s.def.id === MANNEQUIN_STAGE) : undefined
  const touchVersion = inputVersion ?? input?.versions.at(-1) ?? null
  const fittedModel = modelStage && pickInput && touchVersion !== null
    ? [...modelStage.versions].reverse().find((v) => v.inputs.every((ref) => ref.stageId !== '04-touch' || ref.version === touchVersion)) ?? null
    : undefined
  const modelWhy = fittedModel === null ? `손질 ${touchVersion}판에 맞춘 확정 모형이 없습니다. 모형 단계에서 손질 ${touchVersion}판에 맞춰 확정해 주세요.` : null
  const runInput = input && motionInput !== undefined ? { ...input, draftVersion: motionInput }
    : input && fittedModel ? { ...input, model: fittedModel.version } : input
  const sendWhy = stageWhy ?? directionWhy ?? tileWhy ?? modelWhy ?? logicalWhy ?? (worker.type === 'cli' ? pickedWorker.why : null)
  // M54 경계 다듬기: a tileset joined from two materials redraws the band where they meet, from the joined 시안.
  const designList = stage.design?.candidates ?? []
  const pickedDesign = designList.find((c) => c.id === stage.design?.pickedId)
  const bandFrom = pickedDesign?.tool === 'compose' ? pickedDesign
    : designList.find((c) => c.id === pickedDesign?.fromCandidate && c.tool === 'compose') ?? null
  const bandTask: RunTask | null = stage.def.candidates && bandFrom ? {
    kind: 'redo', redo: { kind: 'reason', reason: '두 재질이 만나는 경계 띠만 자연스럽게 다시 그립니다' },
    design: { count: 2, fromCandidate: bandFrom.id, band: true }
  } : null
  const bandWhy = going || waiting ? '이 단계의 실행이 끝난 뒤 다듬을 수 있습니다.' : worker.type === 'cli' ? pickedWorker.why : null
  const cleanupWhy = p.busy ? '처리하는 중입니다…' : going ? '이 단계의 실행이 끝난 뒤 다시 요청할 수 있습니다.'
    : form.kind === 'painted' && !stage.draft ? '작업본이 생기면 고칠 곳을 칠할 수 있습니다.'
      : redoBlock(stage, form, null)
  const cleanupTask = redoTask(stage, form)
  const cleanupScope = scopeText(stage, cleanupTask,
    input && form.kind === 'restart' ? `${input.label} ${form.inputVersion ?? input.versions.at(-1) ?? '?'}판` : null, workerLabel(worker))
  const send = async (requested: RunTask = requestTask, scriptInput?: number, recalculateCleanup = false): Promise<void> => {
    const band = requested.kind === 'redo' && requested.design?.band === true
    if (recalculateCleanup ? cleanupWhy : band ? p.busy || bandWhy : scriptInput === undefined ? sendWhy : p.busy || going || waiting) return
    const version = recalculateCleanup ? (form.kind === 'restart' ? form.inputVersion : null) : scriptInput ?? inputVersion
    await once(async () => {
      if (worker.type === 'cli') saveTool(worker.choice.tool, pickedWorker.offerBoth ? pickedWorker.both : undefined)
      const started = await window.aixelRuns.startRun({
        target, task: logicalSize && (requested.kind === 'stage' || requested.kind === 'redo') ? { ...requested, logicalSize } : requested,
        worker, seenDraftHash: stage.draft?.documentHash ?? null,
        ...(pickedWorker.both && stage.def.candidates && requested.kind !== 'check' && !band ? { withAgy: true } : {}),
        ...(version !== null ? { inputVersion: version } : {})
      })
      if (!started.ok) return p.setMessage(started.error)
      p.setMessage(started.message)
      setChosenDirections(null)
      setForm({ ...EMPTY_FORM, kind: form.kind === 'painted' ? baseKind : form.kind, count: form.count })
    })
  }

  const recalculateCleanup = (): void => {
    if (cleanupTask.kind !== 'redo') return
    const task = cleanupAi ? { ...cleanupTask, cleanupAi: { account: null, model: cleanupModel.trim() || null, effort: null } } : cleanupTask
    void send(task, undefined, true)
  }

  // M50 「AI로 모형 맞추기」: a model with a hidden leg (an old 차렷 model) goes back to its 그리기 자세 first; when the legs
  // then lie on the picture there is nothing to send. Otherwise one 「이유를 적어 다시」 run, the checks' words as the reason.
  const fitWhy = going || waiting ? '이 단계의 실행이 끝난 뒤 요청할 수 있습니다.' : stage.redoWhy ?? (worker.type === 'cli' ? pickedWorker.why : null)
  const aiFitModel = async (problems: string[]): Promise<void> => {
    const draft = stage.draft
    if (!draft || fitWhy || p.busy) return
    await once(async () => {
      let hash = draft.documentHash
      let left = problems
      if (stage.checks?.checks.some((c) => c.id === 'mannequin-legs-hidden' && !c.ok)) {
        const restarted = await window.aixelMannequin.act(target, { type: 'drawPose', hash })
        if (!restarted.ok) return p.setMessage(restarted.error)
        hash = restarted.value.hash
        left = restarted.value.checks.filter((c) => !c.ok && c.level === 'block' && (c.id === 'legs-hidden' || c.id === 'legs-off')).map((c) => c.text)
        if (!left.length) return p.setMessage('모형을 그리기 자세로 다시 놓았더니 다리가 그림에 맞습니다. 확인하고 확정해 주세요.')
      }
      if (worker.type === 'cli') saveTool(worker.choice.tool)
      const started = await window.aixelRuns.startRun({ target, task: { kind: 'redo', redo: { kind: 'reason', reason: `모형 맞추기 검사에 걸렸습니다. ${left.join(' ')}` } }, worker, seenDraftHash: hash })
      p.setMessage(started.ok ? started.message : started.error)
    })
  }

  // 02/03 3D: one AI run on chosen scene values (the method's own request, no input version).
  const sendSceneEdit = async (payload: SceneAiTask): Promise<void> => {
    if (p.busy || going || waiting || worker.type !== 'cli') return
    await once(async () => {
      saveTool(worker.choice.tool)
      const started = await window.aixelRuns.startRun({ target, task: { kind: 'method', payload }, worker, seenDraftHash: stage.draft?.documentHash ?? null })
      p.setMessage(started.ok ? started.message : started.error)
    })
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
    const inText = r.task.kind === 'method' || (r.task.kind === 'stage' && stage.def.id === TILESET_MOTION_STAGE) ? refText(pinned, labels)
      : r.task.kind === 'redo' && r.task.redo.kind === 'restart' ? (pinned ? refText(pinned, labels) : inputText) : null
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
  const accept = async (cellsOnly: boolean, detail?: SceneRunAccept, destination: 'cells' | 'underlay' = 'cells'): Promise<boolean> => {
    if (!run || !result || (destination === 'cells' && !picks && !cleanupReview)) return false
    if (cleanupReview) {
      if (p.busy || painting) return false
      let accepted = false
      await once(async () => {
        const r = await window.aixelRuns.acceptRun({
          runId: run.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [],
          previewRevision: cleanupReview.previewRevision
        })
        if (!r.ok) return p.setMessage(r.error)
        const message = r.message ?? `실행 ${run.number} 결과를 작업본에 넣었습니다.`
        if (r.stage) p.applyStage({ ok: true, stage: r.stage, message }, stage.def.id)
        else p.setMessage(message)
        accepted = true
      })
      return accepted
    }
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
  // W66 U14 「정리 없이 넘기기」: a 정리 result waiting is thrown away first, then the 픽셀 판 becomes the 정리 판 as it is.
  const pixelConfirmed = inputStage?.def.id === '02-pixel' ? inputStage.versions.at(-1)?.version : undefined
  const skippable = stage.def.id === '03-clean' && traits.character && pixelConfirmed !== undefined
  const cleanupInput = cleanupReview?.plan.source.inputs.find(({ stageId }) => stageId === '02-pixel')
    ?? run?.inputs?.find(({ stageId }) => stageId === '02-pixel')
  const skipWarning = cleanupStage && waiting && cleanupInput && pixelConfirmed !== undefined && cleanupInput.version < pixelConfirmed
    ? `정리 없이 넘기면 최신 픽셀 ${pixelConfirmed}판을 씁니다.` : null
  const skipClean = async (): Promise<void> => {
    if (p.busy || going) return
    await once(async () => {
      if (run && waiting) {
        const dropped = await window.aixelRuns.discardRun(run.runId)
        if (!dropped.ok) return p.setMessage(dropped.error)
      }
      p.applyStage(await window.aixelStages.skipClean(target), stage.def.id)
    })
  }
  const skipCleanButton = skippable ? (
    <>
      <button type="button" className="btn" disabled={p.busy || going} title={skipWarning ?? '최신 픽셀 판을 그대로 정리 판으로 확정합니다. 손질 단계가 그 판에서 시작합니다.'} onClick={() => void skipClean()}>
        정리 없이 넘기기
      </button>
      {skipWarning ? <span className="hint cleanup-skip-note">{skipWarning}</span> : null}
    </>
  ) : null
  // W66 리뷰 1: on the other 할 일 steps (실행 중, 취소나 실패 뒤, 앞 단계가 바뀜, 확정함) the button sits under them.
  const skipCleanRow = (kind: string | undefined): React.ReactNode => skippable && kind !== 'review' && kind !== 'confirm' ? (
    <>
      <div className="todo-next-buttons">{skipCleanButton}</div>
      {going ? <p className="hint">정리 실행을 취소하면 넘길 수 있습니다.</p> : null}
    </>
  ) : null
  const rig = useRigActions({
    stage, graph, traits, stages, runs, target, pickedWorker, once, busy: p.busy, going, waiting, checks, checkSettings, onPartHover: setHoveredPart,
    setMessage: p.setMessage, applyStage: p.applyStage, onGraphChanged: p.onGraphChanged, onStage: p.onStage, onOpenBody: p.onOpenBody,
    onEditor: stage.def.editable ? (hiddenPartId: string | null) => p.onEditor(stage.def.id, graph.method, undefined, hiddenPartId) : null
  })
  const { busyWhy: rigBusyWhy, jointsRun, jointsWhy, runJoints } = rig
  const cancel = async (): Promise<void> => {
    if (!run) return
    // 둘 다: one 실행 취소 stops both AIs of the request.
    for (const item of batch.length ? batch.filter((b) => !isEnded(b)) : [run]) {
      const r = await window.aixelRuns.cancelRun(item.runId)
      if (!r.ok) p.setMessage(r.error)
    }
  }
  /**
   * M11d-2 (design v4 6-4): after 04 the model is placed on the picture at the game's height angle (the model's first
   * draft; M50: in its 그리기 자세). A first fit that passes the fitting check opens the model stage to look and confirm; one
   * that does not opens the editor to fit the body values by hand.
   */
  const fitModel = async (): Promise<void> => {
    const model = await window.aixelStages.openStage({ ...target, stageId: MANNEQUIN_STAGE })
    if (!model.ok || model.stage.versions.length || model.stage.state === 'upstream-changed') return
    const overlap = model.stage.checks?.checks.find(({ id }) => id === 'mannequin-overlap')
    // M50: legs hidden or off the picture stop confirming; the model stage then offers 「AI로 모형 맞추기」.
    const legs = modelLegProblems(model.stage)
    if (legs.length) return p.onStage(MANNEQUIN_STAGE, `손질을 확정하고 모형을 그리기 자세로 손질 그림에 놓았습니다. ${legs.join(' ')}`)
    if (overlap && !overlap.ok) return p.onEditor(MANNEQUIN_STAGE, graph.method, `체형 값을 손으로 맞춰 주세요. ${overlap.text}.`)
    p.onStage(MANNEQUIN_STAGE, `손질을 확정하고 모형을 손질 그림에 맞췄습니다${overlap ? ` · ${overlap.text}` : ''}. 겹쳐 보고 확정해 주세요.`)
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
      // M41: the first 06 움직임 version makes 06 the stage the bundle is sent from.
      if (result.ok && (directionStage || partsStage || traits.mannequin || stage.def.id === TILESET_MOTION_STAGE)) p.onGraphChanged()
      if (result.ok && traits.touch && stages.some((s) => s.def.id === MANNEQUIN_STAGE)) await fitModel()
    } finally {
      p.setBusy(false)
    }
  }
  const startDefaultRender = async (): Promise<void> => {
    if (!stage.draft || p.busy || going) return
    const draftHash = stage.draft.documentHash
    await once(async () => {
      const result = await renderWithDefaults(target, draftHash)
      if (stagePage.current) p.onStage(result.stageId, result.message)
    })
  }
  // ── 게임에 보내기 (04, the stage the bundle is made from): the confirmed version the draft is, or the latest ──
  const [effectSend, setEffectSend] = useState<number | null>(null)
  const [layeredSend, setLayeredSend] = useState<number | null>(null)
  const sentKey = stage.versions.map((v) => `${v.version}:${v.exportVersion ?? ''}`).join(',')
  const { info: game, error: gameError, reload: readGameAgain } = useGameInfo(root, assetId, sentKey)
  const roomWarning = game?.roomWarning ? <p className="hint hint-warn">{game.roomWarning}</p> : null
  // M38: a layered effect's pixel picture is a blank stand-in that is never drawn or sent; its pictures are made in the
  // layer editor this screen shows (직접 그리기 per layer), so it offers no pixel editor.
  const layeredEffect = stage.kindPanel?.layered?.kind === 'effect'
  const onEditor = stage.def.editable && !layeredEffect ? () => p.onEditor(stage.def.id, graph.method) : null
  const editLabel = traits.mannequin ? '모형 맞추기' : '직접 고치기'
  // 흠 14: a refused send is said as an error on the send card, not in the line under the title.
  const [sendError, setSendError] = useState<{ version: number; text: string } | null>(null)
  const sendToGame = async (): Promise<void> => {
    if (!sendable) return
    if (graph.kind === 'effect') {
      setEffectSend(sendable.version)
      return
    }
    if (stage.def.id === '05-prop' && stage.def.inputs.includes('04-layers')) {
      setLayeredSend(sendable.version)
      return
    }
    await once(async () => {
      const r = await window.aixelExport.sendToGame({ root, assetId }, sendable.version)
      setSendError(r.ok ? null : { version: sendable.version, text: `게임에 보내지 못했습니다. ${r.error}` })
      if (r.ok) {
        p.setMessage(r.message)
        p.onGraphChanged()
      }
    })
  }
  const choose = async (inputStageId: string, choice: 'keep' | 'restart', selection?: PictureSetPick): Promise<void> => {
    p.setBusy(true)
    try {
      p.applyStage(await window.aixelStages.chooseUpstream(target, inputStageId, choice, selection), stage.def.id)
    } finally {
      p.setBusy(false)
    }
  }
  // M6a: values typed in the kind panel, or picked on the picture, go in as one edit on the draft the person sees.
  const finish = useFinishEditing({ stage, target, size, busy: p.busy, setBusy: p.setBusy, onSaved: (r) => {
    p.applyStage(r, stage.def.id)
    if (!r.ok || !r.stage.draft || r.stage.kindPanel?.firstRun || !KIND_JUDGED_STAGES.includes(r.stage.def.id)) return
    checks.checkSaved(r.stage.draft.documentHash)
  } })
  const { edit: finishEditing, picking, pickedCells, pickOnPicture } = finish
  const editTile = async (job: (hash: string) => Promise<StageResult>): Promise<void> => {
    if (!stage.draft || rigBusyWhy) return
    p.setBusy(true)
    try {
      p.applyStage(await job(stage.draft.documentHash), stage.def.id)
    } finally {
      p.setBusy(false)
    }
  }
  const pickCandidate = async (id: string): Promise<void> => {
    p.applyStage(await window.aixelStages.pickCandidate(target, id), stage.def.id)
  }

  // ── 글 ──
  const chip = stageChip(stage, run, stages)
  const shownTitle = titleLine(situation)
  const shownMessage = messageLine(situation, p.message, runs)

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
  // M29: a 06 part run changes parts the whole picture may hide; it shows those parts alone instead of the joints.
  // Each chosen part is drawn alone (리뷰 1): one covering another hides nothing; the part with most changes shows first.
  const partResult = waiting && result?.partPictures && !scriptWaiting ? result.partPictures : null
  const partRun = partResult ? partResult.pictures.find(({ part }) => part === partShown)
    ?? [...partResult.pictures].sort((a, b) => b.cells.length - a.cells.length)[0] ?? null : null
  const partNames = partResult ? partResult.parts.map(partLabel).join(', ') : ''
  const partName = partRun ? partLabel(partRun.part) : ''
  const manyParts = !!partResult && partResult.pictures.length > 1
  const partCells = partResult ? partResult.pictures.reduce((sum, { cells }) => sum + cells.length, 0) : 0
  // W66 U20: the app's 관절 run shows its joints too (it was the AI run alone).
  const joints = showsJointComparison(waiting, result, !!partResult) && result?.jointComparison
    ? { ...result.jointComparison, moved: movedJoints(result.jointComparison.before, result.jointComparison.after) } : null
  const jointsText = joints ? `관절 ${joints.after.bones.length}개를 놓음 · ${joints.before?.bones.length ? `실행 전과 다른 관절 ${joints.moved.size}개` : '실행 전에는 관절이 없었습니다'}` : null
  const comparedVersion = compare?.kind === 'version' ? stage.versions.find((v) => v.version === compare.version) : undefined
  const sameVersion = !stage.draft && comparedVersion?.version === latest?.version
  const comparedScene = comparedVersion && comparedVersion.documentHash !== (stage.draft?.documentHash ?? latest?.documentHash) ? comparedVersion : null
  const cellCount = changedCellCount(stage.def.id, compare?.kind ?? null, stage.draft?.changedCells, diff?.length)
  const shownRig = (stage.draft ? stage.draft.rig : latest?.rig) ?? null
  const comparedRig = compare?.kind === 'input' ? stage.draft?.startRig ?? null : compareVersionRow?.rig ?? null
  const comparedMoves = comparedRig ? movedJoints(comparedRig, shownRig) : NO_MOVES
  const draftBaseRig = startedFrom?.stageId === stage.def.id
    ? stage.versions.find(({ version, documentHash }) => version === startedFrom.version && documentHash === startedFrom.hash)?.rig
    : latest?.rig ?? stage.draft?.startRig
  const draftMoves = draftBaseRig && stage.draft?.rig ? movedJoints(draftBaseRig, stage.draft.rig).size : 0
  const partDraftWords = partEditWords(stage.partEdits?.draft)
  const partCompareWords = compare?.kind === 'version' ? partEditWords(stage.partEdits?.versions[compare.version]) : partDraftWords
  const comparedEdits = [jointEditWords(comparedMoves.size), partCompareWords].filter(Boolean).join(' · ')
  const draftChanges = jointEditWords(draftMoves) || partDraftWords
  const noDifference = !comparedEdits && nothingToCompare(traits.character && !traits.paint && !scene, diff?.length, shownRig, comparedRig)
  const jointsOver = (rig: RunRigSnapshot | null, moved = NO_MOVES, side: 'before' | 'after' = 'after') => rig
    ? (scale: number) => <JointOverlay rig={rig} moved={moved} side={side} scale={scale} /> : undefined
  const highlightedPart = stage.partGuide?.find(({ id }) => id === hoveredPart)
  const partPath = useMemo(() => highlightedPart?.spans.map(({ x, y, width }) => `M${x} ${y}h${width}v1h-${width}z`).join(''), [highlightedPart])
  const partOverlay = highlightedPart && partPath && size ? (scale: number) => (
    <svg className="part-guide-overlay" viewBox={`0 0 ${size.width} ${size.height}`}
      width={size.width * scale} height={size.height * scale} aria-hidden="true">
      <path d={partPath} fill={highlightedPart.color} />
    </svg>
  ) : undefined
  const shownOverlay = partOverlay ?? jointsOver(shownRig)
  const ordinaryPair = !sameVersion && !!comparePreview && !!shownPreview && !going && !activeTile && !noDifference
  const inReview = waiting && !!result?.afterPreview
  const scenePlayer = sceneRenderStage && !inReview && !upstreamShown
  const splitOnly = stripShown || scenePlayer || upstreamShown
  const hasPair = !stage.def.candidates && !picking && (stripShown
    ? !!comparedPictures && (waiting || !sameVersion)
    : scenePlayer ? !!comparedScene : inReview || upstreamShown || ordinaryPair)
  const mode = compareMode === '1x' && (!pixel02 || splitOnly) || compareMode === 'wipe' && splitOnly ? 'split' : compareMode
  // A run waiting to be judged and a changed earlier stage are comparisons by nature; the rest wait to be asked for.
  const pairOptional = !inReview && !upstreamShown && !(waiting && stripShown)
  const pairWanted = !pairOptional || compareOn || compareWith !== null
  const sameDraft = sameAsLatest && compare?.kind === 'version' && compare.version === latest?.version
  const versionComparison = hasPair && pairWanted && !painting && !upstreamShown && !cleanupReview
    && (stripShown || scenePlayer || pairOptional && !sameDraft) ? compare : null
  const singleModel = !upstreamShown && !inReview && !picking && !painting
    && (!ordinaryPair || !pairWanted || sameDraft && pairOptional) ? stage.model : undefined
  const singleOverlay = singleModel ? () => (
    <img className="px pic-model-guide" src={singleModel.guide} alt="" draggable={false} style={{ opacity: modelOpacity / 100 }} />
  ) : shownOverlay
  const singleSource = singleModel?.picture ?? finishedShown
  const canMarkDiff = ordinaryPair && !sameDraft && !inReview && !upstreamShown && !splitOnly &&
    !stage.partGuide && !!diff?.length && !(pixel02 && compare?.kind === 'input' && startedFrom?.stageId === '01-design')
  const diffMark: Mark | null = canMarkDiff && pairWanted && showDiff ? {
    key: 'changed-cells', cell: { x: 0, y: 0 }, label: null, strong: true, spans: diffSpans, outline: true
  } : null
  const pickMode = (next: CompareMode): void => {
    if (pairOptional && pairWanted && mode === next) {
      setCompareOn(false)
      setCompareWith(null)
      return
    }
    setCompareMode(next)
    setCompareOn(true)
  }
  const overlayOpacity = mode === 'overlay' && pairWanted ? opacity : undefined
  const pair = (props: Omit<React.ComponentProps<typeof PicturePair>, 'backdrop' | 'mode' | 'opacity'>): React.JSX.Element => (
    <PicturePair {...props} mode={mode} opacity={opacity} backdrop={backdrop} />
  )
  const align01 = (sourceStageId: string | undefined, pixel: string | null): string | null => (
    pixel02 && sourceStageId === '01-design' && stage.kindPanel?.panel !== 'tileset' ? pixel : null
  )
  const picture = (() => {
    if (stage.def.candidates) {
      return <Candidates stage={stage} redos={designRedos} backdrop={backdrop} onPick={(id) => void pickCandidate(id)} disabled={p.busy} />
    }
    if (paintRefine && waiting && result?.afterPreview) {
      return pair({ before: result.beforePreview, after: result.afterPreview, beforeLabel: 'AI가 받은 그림',
        afterLabel: 'AI가 다시 그린 그림', marks: [] })
    }
    if (waiting && result?.directionPictures) {
      return <DirectionStrip pictures={result.directionPictures} label="받아들이면 이렇게 됩니다 · 방향마다" backdrop={backdrop}
        compare={comparedPictures ? { pictures: comparedPictures, label: compareRowLabel } : null} opacity={overlayOpacity} />
    }
    const sceneResult = scene && waiting ? sceneDetail(result) : null
    if (sceneResult && result) {
      const where = `${DIRECTION_WORDS[sceneResult.cut.direction]} ${sceneResult.cut.direction} · 컷 ${sceneResult.cut.frame + 1}`
      return pair({ before: result.beforePreview, after: result.afterPreview, beforeLabel: `AI가 받은 장면 · ${where}`,
        afterLabel: `AI 장면 · ${where}`, marks: [] })
    }
    if (partRun) {
      // Squares would cover the colours drawn: marked only when a few cells changed, the slider shows the rest.
      const marks = partRun.cells.length > PART_MARKS ? [] : partRun.cells.map((cell, i) => ({ key: `r${i}`, cell, label: i === 0 ? 'AI가 바꾼 칸' : null, strong: true }))
      const leftLabel = `실행 전 · ${partName}만`
      const rightLabel = `AI 결과 · ${partName}만`
      return pair({ before: partRun.before, after: partRun.after, beforeLabel: leftLabel, afterLabel: rightLabel, marks })
    }
    if (waiting && result && result.afterPreview && joints) {
      // U2 (4): a 관절 run compares the run's own before and after, joints drawn on both.
      const left = result.beforePreview
      const leftLabel = `실행 전 원본 · ${joints.before?.bones.length ? `관절 ${joints.before.bones.length}개` : '관절 없음'}`
      const rightLabel = `${scriptWaiting ? '앱 결과' : 'AI 결과'} · 관절 ${joints.after.bones.length}개`
      const before = joints.before
      const beforeOverlay = before ? (scale: number) => <JointOverlay rig={before} moved={joints.moved} side="before" scale={scale} /> : undefined
      const afterOverlay = (scale: number) => <JointOverlay rig={joints.after} moved={joints.moved} side="after" scale={scale} />
      return pair({ before: left, after: result.afterPreview, beforeLabel: leftLabel, afterLabel: rightLabel, marks: [],
        beforeOverlay, afterOverlay })
    }
    if (cleanupReview && result?.afterPreview && !painting) {
      const beforeLabel = cleanupReview.plan.source.from === 'draft' ? '지금 작업본' : refText(cleanupInput, labels) ?? '입력 그림'
      return pair({ before: result.beforePreview, after: result.afterPreview, beforeLabel, afterLabel: '정리 미리보기',
        marks: checkMarks, marksAboveCompare: !!chosenCleanup || !!chosen, locations: cleanupLocation })
    }
    if (waiting && result && result.afterPreview && !painting) {
      const pinned = scriptWaiting ? run?.inputs?.find((i) => i.stageId === inputStage?.def.id) : null
      const inputPreview = inputStage?.versions.find((v) => v.version === pinned?.version)?.preview
      const designInput = scriptWaiting && !!inputPreview && !!align01(pinned?.stageId, result.afterPreview)
        && (run?.task.kind === 'stage' || (run?.task.kind === 'redo' && run.task.redo.kind === 'restart'))
      // M26 C 리뷰 1: an existing draft is what accepting replaces, so it is the left picture unless 01 is picked.
      const draftPreview = designInput && (!stage.draft || compareWith?.kind === 'input') ? null : stage.draft?.preview
      const before = draftPreview ?? inputPreview ?? result.beforePreview ?? null
      const beforeLabel = draftPreview ? '지금 작업본' : scriptWaiting ? refText(pinned, labels) ?? '입력 그림' : 'AI가 받은 그림'
      const afterLabel = scriptWaiting ? '스크립트 결과' :
        picksMissing > 0 ? `받아들이면 · 고르기 전인 겹친 칸 ${picksMissing}개는 내 것으로 보임` : '받아들이면 이렇게 됩니다'
      return pair({ before, after: merged, beforeLabel, afterLabel, marks: chosenCleanup ? checkMarks : resultMarks, marksAboveCompare: !!chosenCleanup,
        pixelPlacement: !draftPreview && inputPreview ? align01(pinned?.stageId, result.afterPreview) : null })
    }
    if (upstreamShown && internalUpstream) {
      const c = internalUpstream
      const used = c.pictures?.used ?? inputPreview(stages, stage.def.id, c.stageId, c.used.version)
      const fresh = c.pictures?.latest ?? inputPreview(stages, stage.def.id, c.stageId, c.latest.version)
      const name = p.labels.get(c.stageId) ?? c.stageId
      const marks = c.changedCells.slice(0, 40).map((cell, i) => ({ key: `u${i}`, cell, label: null, strong: false }))
      return pair({
        before: used, after: fresh, beforeLabel: `이 판이 쓴 앞 판 · ${name} ${c.used.version}판`,
        afterLabel: `새 앞 판 · ${name} ${c.latest.version}판`, marks,
        caption: traits.paint || scene ? '왼쪽은 이 단계가 쓴 판이고 오른쪽은 새로 확정한 판입니다.' : `왼쪽은 이 단계가 쓴 ${name} ${c.used.version}판, 오른쪽은 새로 확정한 ${c.latest.version}판입니다. ${
          c.resized ? '크기가 달라 칸은 비교하지 않고 나란히 보입니다.' : '바뀐 칸을 네모로 표시했습니다.'}`
      })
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
          marks={chosenCleanup ? checkMarks : []}
          backdrop={backdrop}
          paint={{ cells: form.painted, onCell: (cell) => paintCell(cell) }}
        />
      )
    }
    if (sceneRenderStage) {
      const makeFrom = (version: StageVersionRow | null, why: string | null, secondary = false) => traits.sceneRender ? {
        why,
        secondary,
        onMake: (set: SceneSetView, cut: SceneCutKey) => {
          if (version) p.onCreateFromRender({ version: { assetId, stageId: stage.def.id, version: version.version, hash: version.documentHash }, set, cut })
        }
      } : undefined
      const makeWhy = latest && (sameAsLatest || !stage.draft) ? null : `확정한 판의 그림만 쓸 수 있습니다. 먼저 ${next}판으로 확정하세요.`
      return (
        <ScenePlayer target={target} version={stage.draft ? null : latest?.version ?? null}
          readKey={stage.draft?.documentHash ?? latest?.documentHash ?? 'none'}
          label={stage.draft && !sameAsLatest ? '작업본 · 확정 전' : latest ? `${latest.version}판 확정` : '작업본 없음'}
          open={chosen ? { checkId: chosen.check.id, marks: checkMarks } : null} backdrop={backdrop}
          make={makeFrom(latest, makeWhy)} comparison={comparedScene && pairWanted ? {
            version: comparedScene.version, readKey: comparedScene.documentHash, label: `${comparedScene.version}판 · 비교 중`,
            make: makeFrom(comparedScene, null, true), opacity: overlayOpacity
          } : undefined} />
      )
    }
    if (stage.directionPictures?.length) {
      // 판 비교: the compared version's row above, unless it is the picture already shown (no draft, latest compared).
      return (
        <DirectionStrip pictures={shownDirections ?? stage.directionPictures} label={stage.draft ? '작업본 · 방향마다' : latest ? `${latest.version}판 · 방향마다` : '방향마다'} backdrop={backdrop}
          compare={shownCompared && !sameVersion && pairWanted ? { pictures: shownCompared, label: compareRowLabel } : null} opacity={overlayOpacity}
          marks={chosen?.check.frameId ? { frameId: chosen.check.frameId, marks: checkMarks } : null} />
      )
    }
    if (ordinaryPair && pairWanted && sameDraft && pairOptional) {
      // Comparing a draft that is the confirmed version itself: no line to slide, the words say so.
      return (
        <Single src={singleSource} label={`작업본 · ${latest?.version}판과 같음`} marks={checkMarks} backdrop={backdrop} paint={null} overlay={singleOverlay} />
      )
    }
    if (ordinaryPair && pairWanted) {
      return pair({ before: beforeDiff, after: afterDiff, beforeLabel: compareLabel,
        afterLabel: `${stage.draft ? '작업본' : `${latest?.version}판`}${scenePreviewWords ? ` · ${scenePreviewWords}` : ''}`, marks: checkMarks, changes: diffMark ?? undefined, marksAboveCompare: !!chosenCleanup || !!diffMark,
        pixelPlacement: compare?.kind === 'input' ? align01(startedFrom?.stageId, stage.draft?.startPreview ?? shownPreview) : null,
        beforeOverlay: jointsOver(comparedRig, comparedMoves, 'before'), afterOverlay: partOverlay ?? jointsOver(shownRig, comparedMoves) })
    }
    return (
      <Single
        src={singleSource}
        label={`${stage.draft ? (going ? '작업본 · 실행 중에도 고칠 수 있음' : '작업본') : latest ? `${latest.version}판` : '작업본 없음'}${scenePreviewWords ? ` · ${scenePreviewWords}` : ''}`}
        marks={checkMarks}
        backdrop={backdrop}
        paint={null}
        overlay={singleOverlay}
      />
    )
  })()

  const summary = (() => {
    if (upstreamShown && internalUpstream) {
      const c = internalUpstream
      const name = p.labels.get(c.stageId) ?? c.stageId
      const times = frameTimeChange(c)
      return traits.paint || scene
        ? `${name} ${c.used.version}판과 새 ${c.latest.version}판 비교`
        : c.note ?? (c.resized ? `${name} ${c.used.version}판과 ${c.latest.version}판은 크기가 다름(${c.resized.from.width}×${c.resized.from.height} → ${c.resized.to.width}×${c.resized.to.height})`
          : `${name} ${c.used.version}판과 ${c.latest.version}판이 다른 칸 ${c.changedCells.length.toLocaleString()}개`) + (times ? ` · ${times}` : '')
    }
    if (stage.def.candidates) {
      const list = stage.design?.candidates ?? []
      const first = list.filter((c) => !c.fromCandidate && !(c.runId && designRedos.has(c.runId))).length
      return list.length ? `시안 ${list.length}장 · 첫 요청 ${first}장${list.length - first ? `, 다시 요청 ${list.length - first}장` : ''}` : ''
    }
    if (painting) return `칠한 곳 ${form.painted.length}칸`
    if (waiting && result?.directionPictures) return directionSummary(result.directionPictures)
    if (waiting && result && scene) return `AI가 바꾼 장면 값 ${sceneDetail(result)?.values.length ?? 0}개`
    if (partRun) return manyParts
      ? `AI가 바꾼 칸 ${partCells.toLocaleString()}개 · 부위마다 따로 그림 · 지금 ${partName} ${partRun.cells.length.toLocaleString()}개`
      : `AI가 바꾼 칸 ${partRun.cells.length.toLocaleString()}개 · ${partName}만 따로 그림`
    if (waiting && result && jointsText) return result.rig?.blocked ? `${jointsText} · 칸만 받을 수 있습니다` : jointsText
    if (cleanupResult?.cleaned && cleanup.length === 0) {
      return cleanedWords(cleanupResult.cleaned, cleanupResult.cleanupReview?.plan.source.from === 'draft') ?? ''
    }
    if (waiting && result) return scriptWaiting || paintRefine ? '' : `AI가 받은 작업본과 다른 칸 ${result.aiCells.length + result.overlaps.length}개`
    if (going && run?.task.kind === 'redo' && run.task.redo.kind === 'painted') return `칠한 곳 ${run.task.redo.cells.length}칸을 보냈습니다 · 끝나면 AI 작업본과 비교합니다`
    if (stripShown && stage.directionPictures) return directionSummary(stage.directionPictures)
    const count = cellCount
    if (comparedEdits && !count) return comparedEdits
    if (partDraftWords && !count && noDifference) return `작업본 부위 편집 · ${partDraftWords}`
    if (diff && compare && count !== undefined) {
      if (noDifference) return `${compareLabel.replace(/^이전 판 · /, '')}${wordJosa(compareLabel, '과', '와')} 같음 · 비교할 차이 없음`
      const before = compareVersionRow?.propFinish
      const after = stage.kindPanel?.finish
      const changes = before && after?.kind === 'prop' ? propFinishChanges(before, after) : []
      const pixels = `${compareLabel.replace(/^이전 판 · /, '')}${wordJosa(compareLabel, '과', '와')} 다른 ${traits.mannequin ? '모형 그림 칸' : '칸'} ${count.toLocaleString()}개`
      return count === 0 && changes.length ? changes.join(' · ') : [pixels, ...changes, comparedEdits].filter(Boolean).join(' · ')
    }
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

  const confirmWords = confirmText(situation, confirmOffWords(stage.checksOff))

  // ── 할 일의 다음 행동 (U2: 3, 27, 30) ──
  // The one thing to press now goes to the top of 「할 일」. When it is 확정, the confirm card below is hidden so the
  // button is not there twice; otherwise the card's button is a plain one and the orange button is the next action.
  // A 몸 틀 draft or a recheck shows its own line on its card; 「할 일」 keeps what it said, so nothing moves.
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
  const step = nextStep(situation, { result, resultError, jointsRun, renderEmpty: sceneRender.empty, underlaid, canEdit: !!onEditor, hasMotion, rigChain, rigChainAsked: rigChainAsked(root, assetId), oldMotions: motionState.old })
  const { following } = situation
  // The words and buttons of the step; which step it is (and whether its button is orange) comes from nextStep.
  const nextNode = ((): React.ReactNode => {
    switch (step?.kind) {
      case 'running': {
        const { run } = step
        const queued = run.state === 'queued'
        return (
          <NextAction chip={{ text: queued ? '실행 기다림' : '작업 중', tone: queued ? 'wait' : 'work' }} title={queued ? '실행 대기 중' : runWhat(run)}
            time={queued ? null : elapsedText(run.startedAt, now)}
            text={`실행 ${run.number} · ${workerScope(run.worker)}.${queued ? ` ${queueWaitText(run.ahead)}.` : ''}${run.worker.type === 'cli' && !stage.def.candidates ? ' AI는 작업본의 사본에서 일합니다. 기다리는 동안 직접 고쳐도 됩니다.' : ''}`}>
            <button type="button" className="btn" disabled={run.stopping} onClick={() => void cancel()}>{run.stopping ? '멈추는 중입니다…' : '실행 취소'}</button>
          </NextAction>
        )
      }
      case 'review': {
        const { plain } = step
        return (
          <NextAction chip={{ text: '확인 필요', tone: 'wait' }} title={cleanupReview ? '정리 미리보기가 나왔습니다' : scriptWaiting ? '스크립트 결과가 나왔습니다' : partRun ? 'AI가 부위를 다시 그렸습니다' : joints ? 'AI가 관절을 놓았습니다' : 'AI 결과가 나왔습니다'}
            text={cleanupReview ? (painting ? '처음부터 다시 탭을 고르면 미리보기로 돌아갑니다.' : '후보 선택을 바꾸면서 그림을 비교합니다. 작업본에 받아들인 뒤 따로 확정합니다.')
              : reserveCleanCards && plain ? '왼쪽에서 전후를 비교합니다. 고친 칸이 있으면 「정리가 고친 칸」에서 규칙별로 봅니다.'
              : !plain ? '아래 결과 카드에서 받아들이거나 버려 주세요.'
              : result?.canTakeUnderlay ? '왼쪽 비교를 보고 정합니다.'
              : partRun && picksMissing === 0 ? `왼쪽 비교는 ${manyParts ? `고른 부위(${partNames})를 하나씩 따로 그려, 합친 그림이나 서로에게 가려진 칸도 보입니다. 그림 아래 「견줄 부위」에서 부위를 바꿉니다` : `${partNames}만 따로 그려, 합친 그림에서 가려진 칸도 보입니다`}. ${partRun.cells.length > PART_MARKS ? '가운데 선을 밀어 전후를 견줘 보세요' : '네모로 표시한 칸이 AI가 바꾼 칸입니다'}. 받아들이면 작업본에 들어가고, 버리면 기록만 남습니다.`
              : joints ? `${jointsText}. 두 그림의 관절 점과 뼈 선을 견주어 보세요. 주황 점이 자리가 바뀐 관절이고, 왼쪽의 속이 빈 주황 점이 옮기기 전 자리입니다. 받아들이면 작업본에 들어가고, 확정은 그 뒤에 따로 합니다.`
              : picksMissing > 0 ? `겹친 칸 ${picksMissing}개를 아래 결과 카드에서 먼저 골라 주세요. 받아들이면 작업본에 들어가고, 버리면 기록만 남습니다.`
                : '왼쪽 비교를 보고 정합니다. 받아들이면 작업본에 들어가고, 버리면 기록만 남습니다.'}>
            {plain && result?.canTakeUnderlay ? (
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
                {skipCleanButton}
                <button type="button" className="btn-primary" disabled={p.busy || picksMissing > 0 || painting} onClick={() => void accept(false)}>받아들이기</button>
              </div>
            ) : null}
          </NextAction>
        )
      }
      case 'upstream': return <NextAction chip={{ text: '앞 단계가 바뀜', tone: 'changed' }} title="어느 판을 쓸지 정할 차례"
        text="앞 단계에 새 판이 생겼습니다. 아래에서 지금 판을 그대로 쓸지, 새 판에서 다시 시작할지 고르세요." />
      case 'pick-candidate': return <NextAction title="시안을 고르세요" text="왼쪽 시안 가운데 하나를 누르면 고릅니다. 고른 시안을 확정하면 다음 단계가 그 시안으로 시작합니다." />
      case 'place-joints': return (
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
      case 'first-run': return (
        <NextAction text={cleanupStage ? '앱이 정리 후보를 찾아 보여 줍니다. 「다시 요청」에서 픽셀 판을 고르거나 AI 판단을 요청할 수 있습니다.'
          : stage.def.candidates ? '요청 글로 시안을 받습니다. 받은 시안 가운데 하나를 골라 확정합니다.' : `${stage.def.label}${wordJosa(stage.def.label, '을', '를')} 실행합니다. 고를 것은 아래 「${stage.def.label} 실행」 칸에 있습니다.`}>
          <div className="todo-next-buttons">
            <button type="button" className="btn-primary" disabled={p.busy || sendWhy !== null} onClick={() => void send()}>{stage.def.candidates ? '시안 받기' : '실행'}</button>
          </div>
          {sendWhy ? <p className="hint hint-warn">{sendWhy}</p> : null}
          {workerLine}
          <p className="hint">{definitions}</p>
        </NextAction>
      )
      case 'render': return (
        <NextAction title="렌더할 차례입니다"
          text={`앱이 화면 밖에서 방향마다 렌더합니다. 입력 판과 계획은 아래 「${traits.sceneMotion ? '동작' : '정지'} 세트 렌더」 칸에서 고릅니다. 결과를 비교한 뒤 작업본에 넣습니다.`}>
          <div className="todo-next-buttons">
            <button type="button" className="btn-primary" disabled={sceneRender.why !== null} onClick={sceneRender.send}>{sceneRender.label}</button>
          </div>
          {sceneRender.why ? <p className="hint hint-warn">{sceneRender.why}</p> : null}
        </NextAction>
      )
      case 'fit-model': return (
        <NextAction title="모형을 그림에 맞출 차례"
          text={`${step.problems.join(' ')} AI가 손질 그림을 보고 모형의 팔다리 각도, 몸 비율, 크기와 자리를 맞춥니다. 직접 맞춰도 됩니다.`}>
          <div className="todo-next-buttons">
            <button type="button" className={fitWhy ? 'btn' : 'btn-primary'} disabled={fitWhy !== null || p.busy} onClick={() => void aiFitModel(step.problems)}>AI로 모형 맞추기</button>
            {onEditor ? <button type="button" className={fitWhy ? 'btn-primary' : 'btn'} disabled={p.busy || editWhy !== null} onClick={onEditor}>{editLabel}</button> : null}
          </div>
          {fitWhy ? <p className="hint hint-warn">{fitWhy}</p> : null}
          {workerLine}
        </NextAction>
      )
      case 'underlay': {
        const underlaid = step.run
        return (
          <NextAction title="밑바탕으로 받았습니다"
          text={`실행 ${underlaid.number} 결과를 따라 칠할 밑바탕으로 두었습니다. 작업본 그림은 그대로입니다. 편집기에서 밑바탕을 보며 칠합니다.`}>
          <div className="todo-next-buttons">
            <button type="button" className="btn-primary" disabled={editWhy !== null} onClick={onEditor ?? undefined}>편집기에서 따라 칠하기</button>
          </div>
          {editWhy ? <p className="hint hint-warn">{editWhy}</p> : null}
        </NextAction>
        )
      }
      case 'confirm': {
        const { justTaken } = step
        const weapon = missingRequestedWeapon(stage)
        if (weapon && stage.draft) {
          const seen = stage.draft.documentHash
          const addWeapon = () => void once(async () => p.applyStage(await window.aixelStages.setRigWeapon(target, { documentHash: seen, add: true }), stage.def.id))
          return (
            <NextAction title={`${weapon}${wordJosa(weapon, '을', '를')} 찾지 못했습니다`}
              text={`요청 글에는 ${weapon}${wordJosa(weapon, '이', '가')} 있지만 그림의 손에서 찾지 못했습니다. 「무기 더하기」로 손 끝에 무기 뼈를 만든 뒤 아래 「무기」 칸에서 두 점을 끌어 맞추세요. 무기 없이 확정하면 동작에 무기 끝이 없습니다.`}>
              <div className="todo-next-buttons">
                <button type="button" className="btn-primary" disabled={p.busy || going} onClick={addWeapon}>무기 더하기</button>
                <button type="button" className="btn" disabled={p.busy || going} onClick={() => void confirm()}>무기 없이 확정</button>
              </div>
            </NextAction>
          )
        }
        return (
          <NextAction title={justTaken ? '작업본에 넣었습니다' : scene && !latest ? '기본값 그대로 확정해도 됩니다' : '확정할 차례입니다'}
          text={`${justTaken ? `실행 ${justTaken.number} 결과가 작업본에 들어갔습니다. ` : ''}${scene ? `${latest ? confirmWords : '바꿀 것이 있으면 편집기에서 고친 뒤 확정합니다.'}${sceneLeft.length ? ` 렌더까지 남은 확정 ${sceneLeft.length}번 · ${sceneLeft.map((id) => (p.labels.get(id) ?? id).replace(/^\d+\s*/, '')).join(', ')}` : ''}` : confirmWords}`}>
          <div className="todo-next-buttons">
            {onEditor ? <button type="button" className="btn" disabled={p.busy || editWhy !== null} onClick={onEditor}>
              {editLabel}
            </button> : null}
            {skipCleanButton}
            <button type="button" className="btn-primary" disabled={p.busy || going} onClick={() => void confirm()}>{confirmLabel(stage, next)}</button>
          </div>
          {scene && traits.sceneModel && !latest ? (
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
      case 'restart-run': return (
        <NextAction title="새 앞 판으로 다시 만들 차례입니다"
          text={`고른 새 앞 판에서 ${stage.def.label}${wordJosa(stage.def.label, '을', '를')} 처음부터 다시 만듭니다. 지금 작업본은 기록에 남습니다.`}>
          <div className="todo-next-buttons">
            <button type="button" className="btn-primary" disabled={p.busy || sendWhy !== null} onClick={() => void send({ kind: 'redo', redo: { kind: 'restart', reason: null } })}>실행</button>
          </div>
          {sendWhy ? <p className="hint hint-warn">{sendWhy}</p> : null}
          {workerLine}
        </NextAction>
      )
      case 'rig-chain': return (
        <RigChainCard root={root} assetId={assetId} stageId={stage.def.id} behind={step.behind} stages={stages} busy={p.busy} setBusy={p.setBusy} onStage={(id, note) => p.onStage(id, note)} />
      )
      case 'send': {
        // M20 3: 게임에 보내기 is the last orange button of 「할 일」, not a card fixed at the bottom.
        const { version: sendable, sent, motionFirst, oldMotions } = step
        const old = oldMotions.length > 0
        // 2판 2-3: with no confirmed motion, sending gives the game a character that only stands; motions come first.
        // W60m: motions on an older 기준 그림 come first too (the game would show them in the old colours).
        const motionButton = motionFirst ? <button type="button" className="btn-primary" onClick={p.onMotions}>동작 만들기</button>
          : old ? <button type="button" className="btn-primary" onClick={p.onMotions}>동작 화면 열기</button> : null
        const motionLine = motionFirst ? <p className="hint">확정한 동작이 아직 없습니다. 지금 보내면 서 있는 그림만 게임에 갑니다. 동작을 확정한 뒤 보내도 됩니다.</p>
          : old ? <p className="hint">{oldMotions.join(', ')}{wordJosa(oldMotions.at(-1)!, '은', '는')} {stage.def.label} 앞 판으로 만든 동작입니다. 동작 화면의 「새 기준으로 다시 짓기」로 새 판에서 다시 지을 수 있습니다.</p> : null
        const askLine = askOld && old && !sent ? (
          <OldMotionsAsk names={oldMotions} className="todo-next-buttons" sendDisabled={p.busy}
            onSend={() => { setAskOld(false); void sendToGame() }} onFix={() => { setAskOld(false); p.onMotions() }} />
        ) : null
        const why = sent ? null : stage.sendWhy ? stage.sendWhy
          : gameError ? `내보내기 상태를 읽지 못했습니다(${gameError}). 위의 「다시 읽기」를 눌러 주세요.`
          : game ? null : '내보내기 상태를 읽는 중입니다…'
        return (
          <NextAction title={old ? oldMotionsText(oldMotions) : sendCardTitle(!!sent, motionFirst)}
            text={sent ? SENT_SUCCESS
              : `${sendable.version}판을 게임에 보냅니다. 에셋 전체를 내보내기 폴더에 씁니다.${game?.exported ? ` 이 에셋을 ${game.exported.exportVersion + 1}번째로 보냅니다.` : ''}`}>
            {!sent ? roomWarning : null}
            {sent && graph.kind !== 'effect' ? (
              // M47: 「보냄」 and 「폴더 열기」 share one row; one orange button (the next stage, when there is one).
              <SentNext root={root} assetId={assetId} hint={false} lead={<>
                {following ? <button type="button" className="btn-primary" onClick={() => p.onStage(following.def.id)}>다음 단계로 · {following.def.label}</button> : motionButton}
                <button type="button" className="btn" disabled>보냄</button>
              </>} />
            ) : (
              <div className="todo-next-buttons">
                {following ? <button type="button" className={sent ? 'btn-primary' : 'btn'} onClick={() => p.onStage(following.def.id)}>다음 단계로 · {following.def.label}</button> : motionButton}
                {sent ? <button type="button" className="btn" disabled>보냄</button>
                  : <button type="button" className={motionFirst || old ? 'btn' : 'btn-primary'} disabled={why !== null || p.busy || askLine !== null} onClick={() => old ? setAskOld(true) : void sendToGame()}>
                    {/* W65: after a send, a newer confirmed motion 판 is why this button is on again. */}
                    {game?.exported?.newer?.length ? '게임에 보내기 · 새 동작 판 포함' : '게임에 보내기'}
                  </button>}
              </div>
            )}
            {(() => {
              const line = `${lastSentText(game?.exported ?? null)}${!sent && game?.exported?.newer?.length ? ` · 새로 확정한 동작: ${game.exported.newer.join(', ')}` : ''}`
              return line ? <p className="hint last-sent" title={line}>{line}</p> : null
            })()}
            {motionLine}
            {askLine}
            {why ? <p className="hint hint-warn">{why}</p> : null}
            {sendError?.version === sendable.version ? <p className="hint hint-warn" role="alert">{sendError.text}</p> : null}
            {sent && graph.kind === 'effect' ? <EffectSendNext showInstall={false} again={sent > 1} /> : null}
            {!sent && graph.kind === 'effect' && game ? <EffectSendTodo root={root} assetId={assetId} version={sendable.version} defaultGameId={game.gameId} /> : null}
          </NextAction>
        )
      }
      case 'confirmed': {
        const { latest, renderDone } = step
        // 끝 확인 1: 관절 kept without the request's weapon still says so here (a plain button: it was chosen before).
        const weapon = traits.joints ? missingRequestedWeapon(stage) : null
        const seen = stage.draft?.documentHash
        return (
          <NextAction title={`${stage.def.label} ${latest.version}판을 확정했습니다`}
            text={renderDone ? '다음 단계가 이 판으로 시작합니다. 이 렌더로 픽셀 캐릭터를 만들려면 그림 아래에서 방향과 컷을 고르고 「이 그림으로 픽셀 캐릭터 만들기」를 누르세요.'
              // W60l (하 1): with every later stage confirmed, 「다음 단계로」 opens the last one (where it is sent), so the words say so.
              : following?.state === 'confirmed' ? `뒤 단계도 모두 확정돼 있습니다. 게임에 보내는 곳은 ${following.def.label} 단계입니다.`
              : following ? `다음 단계가 이 판으로 시작합니다. 다음은 ${following.def.label} 단계입니다.` : '이 단계에서 할 일은 끝났습니다.'}>
            {following ? (
              <div className="todo-next-buttons">
                <button type="button" className={renderDone ? 'btn' : 'btn-primary'} onClick={() => p.onStage(following.def.id)}>{following.state === 'confirmed' ? `${following.def.label} 단계로` : `다음 단계로 · ${following.def.label}`}</button>
              </div>
            ) : null}
            {weapon && seen ? (
              <>
                <p className="hint">요청 글의 {weapon}{wordJosa(weapon, '을', '를')} 그림의 손에서 찾지 못해 이 판에는 무기 뼈가 없습니다.</p>
                <div className="todo-next-buttons">
                  <button type="button" className="btn" disabled={p.busy || going} onClick={() => void once(async () => p.applyStage(await window.aixelStages.setRigWeapon(target, { documentHash: seen, add: true }), stage.def.id))}>무기 더하기</button>
                </div>
              </>
            ) : null}
          </NextAction>
        )
      }
      default: return null
    }
  })()
  const confirmNote = step?.kind === 'render' || stage.confirmWhy === '이미 확정한 판입니다.' ? null : stage.confirmWhy
  const editInTodo = !!step?.edit || todos.groups.some(({ must, rows: [first] }) =>
    must && first.stageId === stage.def.id && first.focus.kind === 'check' && first.focus.editor)
  // M20 3: with no confirm or send card at the bottom, 직접 고치기 stays in the cards' flow unless 「할 일」 has it.
  const editOnly = onEditor && !editInTodo ? (
    <>
      <button type="button" className="btn" disabled={editWhy !== null} onClick={onEditor}>{editLabel}</button>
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
    if (run && going) return traits.character && !sideRun ? null : <RunCard run={run} scope={runScope(run)} reason={runReason(run)} log={log} now={now} onCancel={() => void cancel()} />
    if (paintRefine && waiting) return <section className="card">
      <h3>다시 그린 그림</h3>
      <button type="button" className="btn btn-sm" disabled={!ownDraft} onClick={() => onEditor?.()}>2D 편집기에서 비교</button>
      <p className="hint">{editWhy ?? '편집기에서 겹친 픽셀을 견주고 받아들일 수 있습니다.'}</p>
    </section>
    if (run && waiting && scene && !sceneRenderStage) return (
      <SceneResultCard run={run} scope={runScope(run)} result={result} error={resultError} target={target} busy={p.busy}
        onReload={review.reload} onAccept={(detail) => void accept(false, detail)} onDiscard={() => void discard()} />
    )
    if (run && waiting && !stage.def.candidates) {
      if (cleanupReview) return null
      return (
        <ResultCard
          run={run}
          scope={runScope(run)}
          result={result}
          error={resultError}
          onReload={review.reload}
          keep={keep}
          onKeep={review.onKeep}
          onKeepAll={review.onKeepAll}
          picksMissing={picksMissing}
          busy={p.busy}
          onAccept={(cellsOnly) => void accept(cellsOnly)}
          onUnderlay={() => void takeUnderlay()}
          onDiscard={() => void discard()}
          painted={run.task.kind === 'redo' && run.task.redo.kind === 'painted'}
          directionCount={result?.directionPictures?.filter(({ kind }) => kind !== 'base').length ?? null}
          model={traits.mannequin}
          buttonsAbove={step?.kind === 'review' && step.plain}
        />
      )
    }
    if (sceneRenderStage && stage.state !== 'upstream-changed') return (
      <>
        {stopped?.state === 'failed' && <StoppedCard run={stopped} scope={runScope(stopped)} />}
        {sceneRender.card(step?.kind === 'render')}
      </>
    )
    if (scene && traits.sceneModel) return (
      <section className="card">
        <h3>디자인의 3D 모델은 직접 고칩니다</h3>
        <p className="hint">모델의 축, 배율, 바닥은 편집기에서 고칩니다. AI는 모델을 바꾸지 않습니다.</p>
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
    if (stage.methodScript && traits.paint) return (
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
      return <UpstreamCard stage={stage} change={c} inputLabel={p.labels.get(c.stageId) ?? c.stageId} busy={p.busy}
        modelBehind={traits.jointsFromModel && rigChain.includes(MANNEQUIN_STAGE)} onChoose={(choice) => void choose(c.stageId, choice)} />
    }
    // M10c: an AI request on the model draft, as 「이유만 적고 다시」. The AI changes values by name only.
    if (traits.mannequin) return (
      <>
        {stopped?.state === 'failed' ? <StoppedCard run={stopped} scope={runScope(stopped)} /> : null}
        <section className="card">
          <h3>AI에게 모형 맞추기 요청</h3>
          <p className="hint">「모형 맞추기」에서 직접 맞추거나, 맞출 곳을 적어 AI에게 보냅니다. AI는 각도와 체형을 값 이름으로만 고치고, 범위 밖 값은 도구가 거절합니다. 결과는 받아들일 때 편집 한 번으로 들어가 되돌릴 수 있습니다.</p>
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
    // M37 레이어 편집: 픽셀 AI 시작·다시 요청은 쓰지 않습니다. 앞 판 고르기, 실행, 멈춘 실행 카드는 위에서 그대로 보입니다.
    if (stage.kindPanel?.layered) return stopped?.state === 'failed' ? <StoppedCard run={stopped} scope={runScope(stopped)} /> : null
    if (cleanupStage) return stopped?.state === 'failed' ? <StoppedCard run={stopped} scope={runScope(stopped)} /> : null
    const card = firstRun ? (
      <StartCard stage={stage} form={form} setForm={setForm} input={runInput} pickInput={pickInput} scope={scope} before={directionPick ?? gridPick} pick={pick} why={p.busy ? '보내는 중입니다…' : sendWhy} onSend={() => void send()} sendAbove={step?.kind === 'first-run'} />
    ) : (
      <RedoCard stage={stage} worker={worker} withAgy={!!(pickedWorker.offerBoth && pickedWorker.both && stage.def.candidates)} form={form} setForm={setForm} input={runInput} scope={scope} before={directionPick ?? gridPick} pick={pick} why={p.busy ? '보내는 중입니다…' : sendWhy} onSend={() => void send()} />
    )
    // M54: a tileset joined from two materials offers 경계 다듬기 above the redo card; the AI picked there runs it.
    const band = bandTask ? <section className="card">
      <h3>경계 다듬기</h3>
      <p className="hint">두 재질이 만나는 띠만 AI가 다시 그립니다. 띠 밖은 재질 그대로 남습니다. 칠하거나 이유를 적지 않아도 됩니다.</p>
      <p className="hint">범위: 경계 띠 · 후보 2장 · {workerLabel(worker)}</p>
      <button type="button" className="btn btn-sm" disabled={p.busy || bandWhy !== null} onClick={() => void send(bandTask)}>경계 다듬기</button>
      {bandWhy ? <p className="hint hint-warn">{bandWhy}</p> : null}
    </section> : null
    return (
      <>
        {stopped?.state === 'failed' ? <StoppedCard run={stopped} scope={runScope(stopped)} /> : null}
        {band}
        {card}
      </>
    )
  })()

  const cleanupStatus = going ? run?.progress.lastLine === 'AI 판단을 받는 중' ? 'AI 판단을 받는 중' : '후보를 찾는 중'
    : cleanupReview ? (cleanupReview.plan.candidates.length ? '확인할 후보가 있습니다' : '확인할 후보가 없습니다') : null
  const cleanupAiStatus = cleanupReview?.ai.status === 'unavailable' ? 'AI 판단을 받지 못했습니다'
    : cleanupReview && !cleanupReview.ai.requested ? 'AI 판단 안 함' : null

  return (
    <div ref={stagePage} className="app" data-method={graph.method}>
      {layeredSend !== null ? <LayeredSendDialog root={root} assetId={assetId} title={p.assetName} version={layeredSend}
        defaultGameId={game?.gameId} onClose={() => setLayeredSend(null)} onSent={(message) => {
          p.setMessage(message)
          p.onGraphChanged()
        }} /> : null}
      {effectSend !== null ? <EffectSendDialog root={root} title={p.assetName} entries={[{ assetId, version: effectSend }]}
        defaultGameId={game?.gameId}
        onClose={() => setEffectSend(null)} onEdit={() => {
          // M38: a layered effect is fixed in the layer editor this stage screen already shows; closing the dialog is the way back.
          if (!stage.kindPanel?.layered) p.onEditor(stage.def.id, graph.method)
        }} onSent={p.onGraphChanged} /> : null}
      <TopBar crumbs={[{ label: '라이브러리', onClick: p.onLibrary }, { label: p.assetName }]} root={root} />
      <div className="asset-line">
        <span className="asset-name">{p.assetName}</span>
        <span className="hint">
          {KIND_CARDS.find((card) => card.id === graph.kind)?.label ?? graph.kind} · {traits.paint ? '2D 그림' : scene ? '3D' : '픽셀'}{size && !(scene && size.width === 1 && size.height === 1) ? stage.def.candidates ? ` · 시안 ${size.width}×${size.height}px` : ` · ${size.width}×${size.height}px` : ''}
          {game?.profile && !game.profile.changed ? ` · ${game.profile.text}` : ''}
          {game && !game.profile ? ' · 프로필 없음' : ''}
        </span>
        {game?.profile?.changed ? <span className="hint hint-warn">{game.profile.text}</span> : null}
        {game?.palette ? <span className="hint hint-warn">{game.palette}</span> : null}
        {graph.outline !== undefined && <OutlineSetting root={root} assetId={assetId} required={graph.outline}
          byFinish={!!graph.finish?.settings?.outline} onSaved={p.onGraphChanged} setMessage={p.setMessage} />}
        {graph.finish && <FinishSetting root={root} assetId={assetId} view={graph.finish} onSaved={p.onGraphChanged} setMessage={p.setMessage} />}
        {graph.finish?.settings ? <FinishToggle /> : null}
        <CheckSettingsMenu target={{ root, assetId }} settings={checkSettings} open={checksOpen} onOpen={setChecksOpen}
          outline={graph.outline !== undefined} onSaved={checksChanged} setMessage={p.setMessage} />
        <span className="hint asset-export">
          내보내기: {scene ? '다른 에셋을 거쳐 보냄' : gameError ? '읽지 못함' : game ? (game.exported ? sendCount(game.exported.exportVersion)
            : game.includedIn?.length ? `${game.includedIn.join(' · ')} · 따로 안 보냄` : '아직 안 보냄') : '읽는 중'}
          {graph.finish?.sent ? <span title={graph.finish.sent}> · 보낼 때 외곽선이 지난번과 다름</span> : null}
          {gameError ? (
            <button type="button" className="btn btn-sm" title={gameError} onClick={readGameAgain}>
              다시 읽기
            </button>
          ) : null}
        </span>
      </div>
      <div className="asset-actions">
        {/* 07 comes after the picture motions start from, so a finished character lands there: 동작 stays at hand. M42: once
            06 부위 has a confirmed 판 motions can be made, so 동작 shows on every stage. */}
        {/* W66 U22: always in the same place on a drawn character's stages, off with its reason until the stage the game gets is confirmed. */}
        {characterExtras ? (
          <button type="button" className="btn btn-sm" onClick={p.onMotions} disabled={!!motion.why} title={motion.why ?? undefined}>{motion.label}</button>
        ) : null}
        {characterExtras && traits.exportStage && directionsRowShown(p.graph.directionSetsToAdd ?? [], p.graph.directionSetsBlocked ?? []) ? (
          <AddDirections root={root} assetId={assetId} sets={p.graph.directionSetsToAdd ?? []} blocked={p.graph.directionSetsBlocked ?? []}
            setMessage={p.setMessage} onAdded={p.onGraphChanged} />
        ) : null}
        {characterExtras && (traits.touch || traits.exportStage) && p.graph.mannequinAddable ? (
          <AddMannequin root={root} assetId={assetId} needsBody={!!p.graph.mannequinNeedsBody} setMessage={p.setMessage} onAdded={p.onGraphChanged} />
        ) : null}
        {p.graph.tileMotion ? (
          <TileMotionSetting root={root} assetId={assetId} state={p.graph.tileMotion} setMessage={p.setMessage}
            onChanged={(on, message) => {
              if (!on && stage.def.id === TILESET_MOTION_STAGE) p.onStage(TILESET_FINISH_STAGE, message)
              else p.setMessage(message)
              p.onGraphChanged()
            }}
            onOpen={() => p.onStage(TILESET_MOTION_STAGE)} />
        ) : null}
        {characterExtras && (traits.touch || traits.mannequin) && p.graph.partRigAddable ? (
          <AddPartRig root={root} assetId={assetId} custom={!!p.graph.mannequinAddable} setMessage={p.setMessage} onAdded={p.onGraphChanged} />
        ) : null}
      </div>
      <StageStrip stages={stages} runs={runs} current={stage.def.id} onStage={p.onStage} />
      <div className="stage-body">
        <main className="stage-main">
          {stage.kindPanel?.layered ? <>
          <div className="stage-title">
            <h1>{stage.def.label}</h1>
            {chip ? <StateChip chip={chip} /> : null}
          </div>
          <LayersStage target={target} stage={stage} view={stage.kindPanel.layered} seenHash={stage.draft?.documentHash ?? null} busy={p.busy}
            onApply={(result) => p.applyStage(result, stage.def.id)} onEditBase={() => p.onEditor(stage.def.id, graph.method)}
            onEditPaint={(paintStageId) => p.onEditor(paintStageId, graph.method)} />
          </> : <>
          <div className="stage-title">
            <h1>{stage.def.label}</h1>
            {chip ? <StateChip chip={chip} /> : null}
            <span className="hint">{shownTitle}</span>
          </div>
          <p ref={statusLine} className="stage-message" tabIndex={stage.heldWhy || shownMessage ? 0 : -1}>{stage.heldWhy ?? shownMessage}</p>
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
                {/* W66 리뷰 13: what is compared with what, before the buttons; kept in place when there is no pair. */}
                <span className="hint pic-compare-target" title={compareTargetLabel} style={ordinaryPair && compare ? undefined : { visibility: 'hidden' }}>
                  {compareTargetLabel}
                </span>
                <CompareControls available={hasPair} active={pairWanted ? mode : null} splitOnly={splitOnly}
                  hideWipe={stripShown || scenePlayer} pixel={pixel02} onPick={pickMode} />
                <button type="button" className="btn btn-sm" disabled={!canMarkDiff || !pairWanted} aria-pressed={canMarkDiff && pairWanted && showDiff}
                  onClick={() => setShowDiff((on) => !on)}>다른 칸 보기</button>
                <span className="hint">배경</span>
                <div className="seg">
                  <button type="button" aria-pressed={backdrop === 'dark'} onClick={() => setBackdrop('dark')}>
                    어두운
                  </button>
                  <button type="button" aria-pressed={backdrop === 'light'} onClick={() => setBackdrop('light')}>
                    밝은
                  </button>
                </div>
                <OpacityControl label={singleModel ? '모형' : undefined} value={singleModel ? modelOpacity : opacity}
                  onChange={singleModel ? setModelOpacity : setOpacity}
                  visible={!!singleModel || hasPair && pairWanted && mode === 'overlay'} />
                {manyParts && partResult && partRun ? (
                  <label className="hint">
                    견줄 부위{' '}
                    <select value={partRun.part} onChange={(e) => setPartShown(e.target.value)}>
                      {partResult.pictures.map(({ part, cells }) => <option key={part} value={part}>{partLabel(part)} · 바뀐 칸 {cells.length}개</option>)}
                    </select>
                  </label>
                ) : null}
              </>
            )}
            <span className="pic-summary">{summary}</span>
          </div>
          <VersionStrip
            confirmedAs={isLatest ? latest?.version ?? null : null}
            stage={stage}
            labels={p.labels}
            startedPreview={startedPreview}
            activeCompare={versionComparison}
            onCompare={setCompareWith}
            locked={cleanupReview ? '정리 미리보기를 받아들이거나 버린 뒤에 판을 고를 수 있습니다.'
              : upstreamShown ? '앞 판 두 개를 비교하는 동안에는 판을 고를 수 없습니다' : null}
            countCells={!scene && !traits.mannequin}
            draftWords={pictureSet ? pictureSetWords(stage) : null}
            draftChanges={draftChanges}
          />
          </>}
        </main>
        {/* M37 레이어 편집: 편집기가 자기 값 칸을 가지므로 오른쪽은 검사와 확정만 좁게 둡니다. */}
        <aside className={stage.kindPanel?.layered ? 'stage-side stage-side-narrow' : 'stage-side'}>
          {/* M52 (4-9): the cards scroll in their own box, so the 확정 card below sits beside them, never over their buttons. */}
          <div className="stage-side-cards">
          {cleanupStage ? (
            <RedoCard stage={stage} worker={worker} form={form} setForm={setForm} input={runInput} scope={cleanupScope} pick={null}
              why={cleanupWhy} onSend={recalculateCleanup} cardRef={cleanupRedoCard} cleanup={{
                status: cleanupStatus, aiStatus: cleanupAiStatus, waiting,
                off: (checkSettings.view?.off ?? []).filter((key) => CLEANUP_SETTINGS.includes(key)).map((key) => settingByKey(key)?.label ?? key),
                ai: cleanupAi, model: cleanupModel, setAi: setCleanupAi, setModel: setCleanupModel
              }} />
          ) : null}
          {traits.character ? <CharacterTodos todos={todos} runs={runs} about={stagePurpose(traits, stage.def.id, step?.kind === 'underlay')} onOpen={(todo) => {
              // W66 L1: 「다시 검사」 on this stage's row runs the check here, as the button under the checks does.
              if (todo.focus.kind === 'check' && todo.focus.recheck && todo.stageId === stage.def.id && checks.recheck?.why === null) return void checks.runCheck()
              p.onTodo(todo)
            }}
            next={nextNode || skipCleanRow(step?.kind) ? <>{nextNode}{skipCleanRow(step?.kind)}</> : null} nextPrimary={!!step?.primary} onLook={(todo) => {
              if (todo.focus.kind !== 'check' || !todo.focus.checkKey) return
              if (todo.stageId !== stage.def.id) return p.onStage(todo.stageId, undefined, todo.focus)
              setFocusedCleanup(null)
              checks.select(todo.focus.checkKey)
              rig.clearPass()
            }} /> : <TilesetRebuildCard key={assetId} target={target}
              updates={stages.find(({ tilesetUpdates }) => tilesetUpdates !== undefined)?.tilesetUpdates}
              why={stage.heldWhy ?? rigBusyWhy} onOpen={p.onStage} />}
          {/* 프레임 이펙트: 시간 막대와 이음새를 검사보다 위에 두어 1440×900 첫 화면에 들어오게 합니다. */}
          {stage.kindPanel?.effectFrames ? (
            <EffectFramesCard target={target} view={stage.kindPanel.effectFrames}
              why={!stage.draft ? '작업본이 생긴 뒤 시간을 고칠 수 있습니다.' : rigBusyWhy ?? (p.busy ? '처리하는 중입니다…' : null)}
              onDurations={(durations) => void editTile((hash) => window.aixelStages.setCutDurations(target, durations, hash))} />
          ) : null}
          <AssetInputsCard root={root} inputs={stage.assetInputs ?? []} changes={stage.upstream} why={stage.heldWhy ?? rigBusyWhy} onChoose={choose} />
          {stage.propCanvas ? (
            <PropCanvasCard key={assetId} target={target} view={stage.propCanvas} draftHash={stage.draft?.documentHash ?? null}
              why={stage.heldWhy ?? rigBusyWhy ?? (p.busy ? '처리하는 중입니다…' : null)} onOpen={p.onStage} />
          ) : null}
          <div ref={checksPanel} tabIndex={-1}>
            <ChecksCard stage={stage} folded={traits.character} selected={checks.selected}
              inTodo={todos.groups.some(({ rows }) => rows.some((row) => row.stageId === stage.def.id && row.focus.kind === 'check'))} onSelect={(id) => {
              setFocusedCleanup(null)
              checks.select(checks.selected === id ? null : id)
              rig.clearPass()
            }} recheck={recheck} onSettings={() => setChecksOpen(true)} />
          </div>
          {stage.kindPanel?.tileMotion ? (
            <TileMotionCard target={target} view={stage.kindPanel.tileMotion} draftHash={stage.draft?.documentHash} why={rigBusyWhy}
              lastEdit={stage.kindPanel.lastFinishEdit ?? null} edit={(job) => void editTile(job)} setMessage={p.setMessage}
              onPaint={(part) => {
                const hash = stage.draft?.documentHash
                if (!hash) return
                void window.aixelEditor.openLayerPaint(target, hash, TILE_MOTION_PAINT, part)
                  .then((reply) => reply.ok ? p.onEditor(reply.stageId, graph.method) : p.setMessage(reply.error))
              }} />
          ) : stage.kindPanel?.tileSettings ? (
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
          ) : stage.kindPanel && stage.kindPanel.panel !== 'layers' ? <KindCard view={stage.kindPanel} edit={finishEditing} /> : null}
          {rig.cards}
          {aiJoints && !step?.edit && !going && !waiting ? (
            <section className="card rig-actions" aria-label="AI로 관절 놓기">
              <RunChoiceFields pick={pickedWorker} />
              <div>
                <button type="button" className="btn btn-sm" disabled={jointsWhy !== null} onClick={() => void runJoints()}>AI로 관절 놓기</button>
              </div>
              <p className="hint" role="status">{jointsWhy ?? '직접 구성 몸은 AI가 손질 그림을 보고 뼈 목록(관절, 끝 칸, 좌우)을 씁니다. 결과를 받아들인 뒤 확정합니다'}</p>
            </section>
          ) : null}
          {cleanupReview && result ? (
            <CleanupReviewCard key={result.runId} review={cleanupReview} groups={candidateGroups} gaps={manualGaps} focus={cleanupFocus}
              busy={p.busy || painting} error={previewError?.runId === result.runId ? previewError.reason : null}
              onFocus={(focus) => { checks.select(null); setFocusedCleanup({ runId: result.runId, focus }) }}
              onOpenRedo={() => cleanupRedoCard.current?.focus()}
              onPreview={(overrides) => void previewCleanup(overrides)} />
          ) : null}
          {reserveCleanCards || cleanup.length ? (
            <CleanRulesCard rules={cleanup} selected={chosenCleanup} onSelect={(key) => { setFocusedCleanup(null); checks.select(key) }}
              waiting={waiting} firstRun={firstRun} skippable={skippable} candidateReview={!!cleanupReview} />
          ) : null}
          {reserveCleanCards || checks.zoomable ? <ZoomCard src={waiting && merged && !chosen ? merged : checks.preview ?? shownPreview} title={checks.zoom.title} text={checks.zoom.text} cell={checks.zoom.cell} placeholder={!checks.zoomable} /> : null}
          {batch.length ? <DesignBatchCard runs={batch} /> : null}
          {action}
          <PastRuns runs={runs.filter((entry) => entry.target.stageId === stage.def.id && isEnded(entry)
            && entry.task?.kind !== 'motionDraft' && entry.task?.kind !== 'check'
            && entry.runId !== run?.runId && entry.runId !== stopped?.runId && !batch.some(({ runId }) => runId === entry.runId))} />
          {pictureSet ? (
            <section className="card">
              <p className="hint">그림 세트는 다른 에셋의 입력으로만 씁니다.</p>
            </section>
          ) : null}
          {scene && (traits.exportStage || traits.sceneMotion) ? (
            <section className="card">
              <p className="hint">{traits.sceneMotion ? '동작 단계의 동작은 라이브러리에 보관하며 게임에 보내지 않습니다. ' : ''}{SCENE_SEND_WHY}</p>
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
          {traits.mannequin && sameAsLatest ? (
            <section className="card">
              <ModelNextActions rigged={stages.some(({ def }) => def.id === RIG_STAGES[0])} parts={stages.find(({ def }) => def.id === RIG_STAGES[1])}
                onStage={p.onStage} onMotions={p.onMotions} />
            </section>
          ) : null}
          </div>
          {sendable ? (step?.kind === 'send' ? (editOnly ? <section className="card confirm-note">{editOnly}</section> : null) :
            <ConfirmCard
              stage={stage}
              text={`${sendable.version}판을 게임에 보냅니다. 에셋 전체를 내보내기 폴더에 씁니다.${game?.exported ? ` 이 에셋을 ${game.exported.exportVersion + 1}번째로 보냅니다.` : ''}`}
              label={sendable.exportVersion ? '보냄' : '게임에 보내기'}
              // W60n (리뷰 4): while a material has a new 판, 「타일셋까지 다시 만들기」 is the one orange button.
              primary={!stages.some(({ tilesetUpdates }) => tilesetUpdates?.length)}
              // 판단 1: no question before sending (it only writes the export folder); after it, where it went and what is next.
              // M47: once sent, 「폴더 열기」 sits on the button row beside 「보냄」.
              extra={sendable.exportVersion && graph.kind !== 'effect' ? <OpenFolderButton root={root} assetId={assetId} onError={setFolderError} /> : null}
              after={sendable.exportVersion ? graph.kind === 'effect' ? <EffectSendNext showInstall={false} again={sendable.exportVersion > 1} /> : null
                : graph.kind === 'effect' && game ? <EffectSendTodo root={root} assetId={assetId} version={sendable.version} defaultGameId={game.gameId} /> : roomWarning}
              why={sendable.exportVersion
                ? SENT_SUCCESS
                : stage.sendWhy ? stage.sendWhy
                : gameError ? `내보내기 상태를 읽지 못했습니다(${gameError}). 위의 「다시 읽기」를 눌러 주세요.`
                  : game ? null : '내보내기 상태를 읽는 중입니다…'}
              busy={p.busy}
              onConfirm={() => void sendToGame()}
              onEdit={onEditor}
              editWhy={editWhy}
              error={sendError?.version === sendable.version ? sendError.text : folderError}
            />
          ) : step?.kind === 'confirm' ? null : traits.character && stage.confirmWhy !== null ? (
            // M20 3: nothing to confirm, so no card fixed at the bottom over 다시 요청: why, in the cards' flow,
            // unless 「할 일」 says it already (확정했습니다, 렌더할 차례입니다).
            !confirmNote && !editOnly ? null : <section className="card confirm-note">
              {confirmNote ? <p className="confirm-text">{confirmNote}</p> : null}
              {editOnly}
            </section>
          ) : (
            <ConfirmCard
              stage={stage}
              text={confirmWords}
              label={confirmLabel(stage, next)}
              why={stage.confirmWhy ?? (stage.confirmReason && !confirmReason.trim() ? '확정 까닭을 적어 주세요.' : null)}
              busy={p.busy}
              primary={!step?.primary}
              onConfirm={() => void confirm()}
              onEdit={editInTodo && traits.character ? null : onEditor}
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
    p.setMessage(`${DIRECTION_SET_LABELS[set]} 세트를 더했습니다. 방향 그림 단계에서 그립니다.`)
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
    label: item.builtIn ? item.confirmed.label : `${item.confirmed.label} ${item.version}판 (라이브러리)`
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
      : '부위 리그를 더했습니다. 모형 다음에 관절 단계와 부위 단계가 생겼습니다. 지금 동작은 손질한 그림을 그대로 쓰고, 부위를 확정할 때까지 손질한 그림으로 내보냅니다.')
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

function jointEditWords(count: number): string {
  return count ? `옮긴 관절 ${count.toLocaleString()}개` : ''
}

function partEditWords(counts: PartEditCounts | null | undefined): string {
  if (!counts || !(counts.moved || counts.hidden || counts.points)) return ''
  return `옮긴 칸 ${counts.moved.toLocaleString()}개 · 가려진 칸 ${counts.hidden.toLocaleString()}개 · 옮긴 점 ${counts.points.toLocaleString()}개`
}

function PastRuns({ runs }: { runs: RunView[] }): React.JSX.Element | null {
  if (!runs.length) return null
  return (
    <details className="card stage-history">
      <summary>더 보기 <span className="hint">지난 실행 {runs.length}개</span></summary>
      <ul>
        {runs.map((entry) => (
          <li key={entry.runId}>
            실행 {entry.number} · {workerLabel(entry.worker)} · {entry.state === 'failed' ? '실패' : entry.state === 'canceled' ? '취소함' : '끝남'}
            {entry.failure ? <p className="hint">{entry.failure.reason}{entry.failure.detail ? ` · ${entry.failure.detail}` : ''}</p> : null}
          </li>
        ))}
      </ul>
    </details>
  )
}

function CompareControls({ available, active, splitOnly, hideWipe, pixel, onPick }: {
  available: boolean
  active: CompareMode | null
  splitOnly: boolean
  hideWipe: boolean
  pixel: boolean
  onPick: (mode: CompareMode) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDetailsElement>(null)
  const close = useCallback(() => setOpen(false), [])
  usePopClose(available && open, menu, close)
  const moreMode = active === 'split' ? '나란히' : active === '1x' ? '1배 나란히' : null
  return (
    <div className="seg" role="group" aria-label="비교 방식" style={{ visibility: available ? 'visible' : 'hidden' }}>
      <button type="button" hidden={hideWipe} aria-pressed={active === 'wipe'} disabled={!available || splitOnly} onClick={() => onPick('wipe')}>
        밀어 보기
      </button>
      <button type="button" aria-pressed={active === 'overlay'} disabled={!available} onClick={() => onPick('overlay')}>
        겹쳐 보기
      </button>
      <details className="compare-more" ref={menu} open={available && open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="btn btn-sm" data-active={moreMode !== null}>더 보기{moreMode ? ` · ${moreMode}` : ''}</summary>
        <div className="stage-list-pop" role="group" aria-label="나란히 보기 방식">
          <button type="button" aria-pressed={active === 'split'} disabled={!available} onClick={() => onPick('split')}>나란히</button>
          {pixel ? <button type="button" aria-pressed={active === '1x'} disabled={!available || splitOnly} onClick={() => onPick('1x')}>1배 나란히</button> : null}
        </div>
      </details>
    </div>
  )
}

function VersionStrip({ stage, labels, startedPreview, activeCompare, onCompare, locked, confirmedAs, countCells = true, draftWords = null, draftChanges = '' }: {
  stage: StageView
  labels: Map<string, string>
  startedPreview: string | null
  activeCompare: CompareWith | null
  onCompare: (c: CompareWith) => void
  /** Why the version buttons are off now (another comparison is on screen), or null. */
  locked: string | null
  /** The version the draft or picked candidate is (확정 직후), or null while there is something to confirm. */
  confirmedAs: number | null
  /** 3D drafts are scenes, not cells: their card leaves the cell count out. */
  countCells?: boolean
  /** W66 At1-8: what the draft is in place of 「…에서 시작 · 고친 칸」 (가져온 그림 · 방향 1 · 컷 2장); the state stays. */
  draftWords?: string | null
  draftChanges?: string
}): React.JSX.Element {
  const state = confirmedAs ? `${confirmedAs}판으로 확정함` : '확정 전'
  const startedFrom = stage.draft?.startedFrom ?? null
  const fromOther = startedFrom && startedFrom.stageId !== stage.def.id ? startedFrom : null
  const versions = [...stage.versions].reverse()
  const [moreOpen, setMoreOpen] = useState(false)
  const menu = useRef<HTMLDetailsElement>(null)
  const close = useCallback(() => setMoreOpen(false), [])
  usePopClose(moreOpen, menu, close)
  const moreVersions = (cards: React.ReactNode, count: number): React.JSX.Element => (
    <details className="versions-more" ref={menu} open={moreOpen} onToggle={(e) => setMoreOpen(e.currentTarget.open)}>
      <summary className="btn btn-sm" aria-label={`더 보기: 확정한 판 ${count}개`}>더 보기</summary>
      <div className="stage-list-pop" role="group" aria-label="지난 판">{cards}</div>
    </details>
  )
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
            ? `아직 확정한 판이 없습니다. 고른 시안을 확정하면 ${stage.def.label} 1판이 됩니다.`
            : `확정한 판 ${stage.versions.length}개 · 최신 ${stage.versions.at(-1)?.version}판`}
        </p>
        {versions.length ? moreVersions(versions.map((v) => (
          <div className="ver-card ver-static" key={v.version}>
            <Mini src={v.preview} width={56} height={60} />
            <span><strong>{v.version}판</strong><span className="ver-line">{formatDay(v.committedAt)} 확정</span></span>
          </div>
        )), versions.length) : null}
      </div>
    )
  }
  const versionButton = (v: StageView['versions'][number]): React.JSX.Element => {
    const on = activeCompare?.kind === 'version' && activeCompare.version === v.version
    return (
      <button key={v.version} type="button" className="ver-card" aria-pressed={on} disabled={locked !== null} title={locked ?? undefined} onClick={() => onCompare({ kind: 'version', version: v.version })}>
        <Mini src={v.preview} width={56} height={60} />
        <span>
          <span className="strong">
            {v.version}판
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
  }
  return (
    <div className="versions">
      {stage.draft ? (
        <div className="ver-card ver-static">
          <Mini src={stage.draft.preview} width={112} height={60} />
          <span>
            <span className="strong">작업본</span>
            <span className="ver-line">{draftWords ?? (refText(startedFrom, labels) ? `${refText(startedFrom, labels)}에서 시작` : '빈 그림에서 시작')}</span>
            {stage.model ? <span className="ver-line">마지막 편집 · {stage.model.lastEdit ?? '없음'}</span> : null}
            <span className="ver-line">{countCells && !draftWords ? `${draftChanges || (stage.draft.changedCells ? `고친 칸 ${stage.draft.changedCells}개` : '고친 칸 없음')} · ` : ''}{state}</span>
          </span>
        </div>
      ) : null}
      {versions.slice(0, 3).map(versionButton)}
      {fromOther ? (
        <button type="button" className="ver-card" aria-pressed={activeCompare?.kind === 'input'} disabled={locked !== null} title={locked ?? undefined} onClick={() => onCompare({ kind: 'input' })}>
          <Mini src={startedPreview} width={56} height={60} />
          <span>
            <span className="strong">
              {refText(fromOther, labels)}
              {activeCompare?.kind === 'input' ? ' · 비교 중' : ''}
            </span>
            <span className="ver-line">앞 단계의 판</span>
            <span className="ver-line">이 작업본이 시작한 판</span>
          </span>
        </button>
      ) : null}
      {versions.length > 3 ? moreVersions(versions.slice(3).map(versionButton), versions.length - 3) : null}
      {stage.versions.length === 0 && !stage.draft ? <p className="hint">아직 확정한 판이 없습니다.</p> : null}
      {locked ? <p className="hint">{locked}</p> : null}
    </div>
  )
}

/** The draft is exactly this confirmed version (확정 직후, or nothing changed since). */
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
              {version ? <span className="tag-done">{version}판으로 확정</span> : null}
            </span>
            <span className="ver-line">
              {from ? `시안 ${from.number}${josa(from.number, '을', '를')} 다시 요청` : redo ? '다시 요청' : '첫 요청'} · {c.tool === 'human' ? '사람' : c.tool === 'asset' ? '시작할 그림' : c.tool === 'compose' ? '재질 합침' : RUN_TOOL_LABELS[c.tool as RunTool] ?? c.tool} · {formatDay(c.createdAt)}
            </span>
            {c.assetInputs?.map(({ slot, label, source, version }) => <span className="ver-line" key={slot}>{label} · {source.name} {version}판</span>)}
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
    {/* 2판 (4-8에서 넘어옴): the check box is about the outline check, the menu beside it about drawing one when sending. */}
    <span>외곽선 검사: {(pending ?? required) ? '필수' : '선택'}</span>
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
  // W66 U15: Esc, a press outside or 「닫기」 closes it, as 검사 설정 does.
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDetailsElement>(null)
  const close = useCallback(() => setOpen(false), [])
  usePopClose(open, box, close)
  return (
    <details className="asset-finish" ref={box} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="btn btn-sm" aria-label="더 보기: 보낼 때 덧그리기" title="보낼 때 덧그리기">더 보기</summary>
      <div className="asset-finish-pop">
        <div className="pop-head">
          <p className="strong">보낼 때 덧그리기 · {finishWords(now)}</p>
          <button type="button" className="btn btn-sm" onClick={close}>닫기</button>
        </div>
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
