import { skipCleanResult } from './skipClean'
import { canvasWords, designNotice, generationMessage, withGenerationNotice } from './words'
import type { CanvasBarProps } from '../workspace/CanvasBar'
import { CharacterStageFrame } from './CharacterStageFrame'
import { DirectionRows } from './DirectionRows'
import type { MotionSummary } from '../../shared/motions'
import { SampleRoom } from '../workspace/tiles/SampleRoom'
import { reconnectingWords, runEndWords } from '../workspace/runEndWords'
import { usualTime } from '../workspace/runWaitWords'
import { UiWorkspace } from '../workspace/ui/UiWorkspace'
import { LayeredEffectsWorkspace } from '../workspace/effects/LayeredEffectsWorkspace'
import { LayeredSendDialog } from '../layers/LayeredSendDialog'
import { KindWorkspace, useItemAnchor } from '../workspace/assets/KindWorkspace'
import { PosesWorkspace } from '../workspace/assets/PosesWorkspace'
import { PropColorDialog, PropStatesStrip, PropStatesWorkspace } from '../workspace/assets/PropStatesWorkspace'
import { PropTouchWorkspace } from '../workspace/assets/PropTouchWorkspace'
import { StageWorkspace, stageWorkspaceTasks, type StageWorkspaceProps } from '../workspace/assets/StageWorkspace'
import { LayersStage } from './LayersStage'
import { useContext, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FinishSetting } from './FinishSetting'
import { DesignMannequinReference } from './tasks/DesignMannequinReference'
import { SendTask } from './tasks/SendTask'
import type { CharacterTodo, TodoFocus } from '../../shared/characterTodos'
import { DIRECTIONS_MODEL_WHY, type PixelConfirmNext } from '../../shared/characterTasks'
import type { EditorStart } from '../editor/editorEntry'
import { CharacterTodos, useCharacterTodos } from './CharacterTodos'
import { TilesetRebuildCard } from './kinds/TilesetRebuildCard'
import { TilePaletteDialog } from './kinds/TilePaletteDialog'
import { PropCanvasCard } from './kinds/PropCanvasCard'
import { lastSentText, sentSuccess, sendCount, type AssetGameInfo } from '../../shared/api'
import { rememberSentGame, useSendGame } from './useSendGameName'
import { OpenFolderButton, SentNext } from '../common/SentNext'
import { EffectSendDialog, EffectSendNext, EffectSendTodo } from '../effects/EffectSendDialog'
import { calculatesItemPoses, cleanCellSpans, type CleanupOverrides, type OverlapCell, type RunResult, type RunLog, type RunRigSnapshot, type RunTask, type RunView, type TilePaletteChoice, type WallTone } from '../../shared/runs'
import { DIRECTION_WORDS as RIG_DIRECTION_WORDS, DIRECTION_SETS, DIRECTIONS_STAGE, directionPictureOrder, partsStageDirection, RIG_STAGES, type Direction, type DirectionPicture } from '../../shared/rig'
import type { CellPoint, InputVersionRef, PartEditCounts, StageGraph, StageResult, StageVersionRow, StageView, TilePalettePreview, TilePaletteReview } from '../../shared/stages'
import { ModelNextActions } from '../mannequin/ModelNextActions'
import { partLabel } from '../../core/methods/pixel/rigNames'
import { bodyPartNames } from '../../shared/bodyWords'
import { RunButton, RunChoiceFields, saveTool, useRunChoice } from '../common/RunChoice'
import { useDiffCells, useImageSize, usePaintedPreview, type PaintCell } from '../common/images'
import { OpacityControl } from '../common/OpacityControl'
import { TopBar, useAssetRuns } from '../common/TopBar'
import {
  checkKey, ChecksCard, RigQualityCard, CleanRulesCard, CleanupReviewCard, ConfirmCard, confirmLabel, DesignBatchCard, RedoCard, redoButtonText, ResultCard, RunCard, StartCard, StoppedCard, UpstreamCard, ZoomCard,
  type InputChoice
} from './Cards'
import { DirectionStrip, partRunMarks, PicturePair, Single, useCleanupColorSpans, type CompareMode, type Mark } from './Picture'
import { KindCard } from './kinds/KindCard'
import { CompareBackground } from './tasks/TaskCompare'
import { useCanvasBackground } from '../editor/canvasDisplay'
import { Candidates, CompareControls, PastRuns, VersionStrip, type CompareWith } from './tasks/TaskPieces'
import { CharacterTaskScreen, useCharacterTasks } from './tasks/CharacterTaskScreen'
import { SCENE_STAGES, type SceneCutKey } from '../../shared/scene'
import { SCENE_EDITOR_STAGES, SCENE_SEND_WHY, type SceneSetView } from '../../shared/sceneEditor'
import { useScenePreview } from '../scene/useScenePreview'
import { ScenePlayer } from '../scene/ScenePlayer'
import { useSceneRender } from '../scene/SceneRenderCard'
import { renderWithDefaults } from '../scene/renderWithDefaults'
import { SceneAiRequestCard, SceneResultCard, sceneDetail } from '../scene/SceneAiCards'
import { AiNote } from './AiNote'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import {
  acceptedCleanRun, changedCellCount, cleanRules, cleanedWords, confirmText, messageLine, missingRequestedWeapon, modelLegProblems, motionButtonFor, nextStep, nothingToCompare, refText, sendCardTitle,
  CLEANUP_SETTINGS, cleanupGaps, cleanupGroups, directionsRowShown, pictureSetWords, type CleanupFocus, showsJointComparison, stagePurpose, stageSituation, taskScreenFor, titleLine
} from './stageModel'
import { AddDirections, AddMannequin, AddPartRig, OutlineSetting } from '../common/CharacterStageOptions'
import { DIRECTION_WORDS, sceneCheckWords } from '../scene/sceneValues'
import type { SceneAiTask, SceneRunAccept } from '../../shared/sceneRuns'
import { BACKGROUND_PAINT_STAGE, type PaintDesignRunTask } from '../../shared/paint'
import type { PictureSetPick } from '../../shared/assetInputs'
import { CONFIRM_REASON_LIMIT, DOOR_FINISH_STAGE, DOOR_ROOM_LABEL, LEGACY_DOOR_ROOM_LABEL, isBoxWall, isTileKind, takenPastCheck, type MaterialEdge } from '../../shared/tileKinds'
import { TileWorkspace } from '../workspace/TileWorkspace'
import { SavedAreaConfirm } from '../workspace/tiles/SavedTileAreas'
import { compareSavedAreas, loadTilePictures, type AreaPictures } from '../workspace/tiles/savedAreaPictures'
import { failureWords, mapSavesOf } from '../workspace/tiles/mapSaves'
import { STALE_TEST_MAP_AREAS } from '../../shared/tileTestMap'
import { REBUILD_WEIGHTS_KEPT, REBUILD_WEIGHTS_LOST } from '../workspace/tiles/TilesetVariants'
import type { EdgeRunControl } from '../workspace/tiles/EdgePiecesScreen'
import { openErrorOccurrence } from '../errors/errorNavigation'
import { editedSinceFailure, openSettingsOnArrival, placeOf, rememberPlace } from '../workspace/place'
import type { RunTileRepairRequest } from '../../shared/runs'
import type { CharacterNavigation, WorkspaceCommand } from '../workspace/contract'
import { TileMotionCard, TileMotionSetting } from './TileMotionCard'
import { TILE_MOTION_PAINT } from '../../shared/layered/paint'
import { LEGACY_TILESET_REMAKE, MATERIAL_FINISH_STAGE, TILESET_FINISH_STAGE, TILESET_MOTION_STAGE } from '../../shared/tileKinds'
import { MaterialPatternNotice } from './MaterialPatternNotice'
import { useProfileStep } from '../library/useProfileStep'
import { coverPlanOf, makeCover } from '../library/coverFirst'
import { TileCard } from './TileCard'
import { defaultPaintRun, PaintScriptCard } from './PaintScriptCard'
import { AssetInputsCard } from './AssetInputsCard'
import { canTargetWithoutProfile, copiedPerGame, EFFECT_FINISH_STAGE, EFFECT_FRAMES_STAGE, itemAnimationStage, ITEM_FINISH_STAGE, KIND_CARDS, KIND_JUDGED_STAGES, PROP_ANIMATION_STAGE, PROP_FINISH_STAGE, PROP_STATES_STAGE, PROP_STATE_LABELS, type PropColorChoice, type PropColorPreview, type PropState } from '../../shared/kinds'
import { propFinishChanges } from '../../shared/propFinish'
import { PropFromItemDialog } from './kinds/PropFromItemDialog'
import { StateChip } from './StateChip'
import { NextAction, WorkerLine } from './NextAction'
import { RIG_CHAIN_SCREENS, RigChainCard, rigChainAsked, useRigChainBehind } from './RigChainCard'
import { JointOverlay, movedJoints } from './JointOverlay'
import { wordJosa } from '../../shared/korean'
import {
  frameTimeChange, mapWords,
  brushCells, canConfirmProp, propNoticeText, cellKey, elapsedText, firstTask, propCheckText, isEnded, paintWaitsFor, queueWaitText, redoBlock, redoTask, runFailureWords, scopeText, stageChip,
  sheetCell, stageRun, stageSub, stageWasSkipped, takesInputVersion, taskReturnLabel, upstreamCellCount, workerFor, workerLabel, workerScope, oldMotionsText, type RedoForm
} from './words'
import './stage.css'
import { DesignWorkspace } from './tasks/DesignWorkspace'
import { ALREADY_CONFIRMED, isKindDesign, useKindDesign } from './tasks/KindDesign'
import { FinishToggle, useFinishedPictures } from '../common/finish'
import { useFocusCount, useProfileRefresh } from '../useFocus'
import { runMergePaints } from './runMerge'
import { useRunReview } from './useRunReview'
import { useSendOnce } from './useSendOnce'
import type { TilesetRemake } from '../library/TileFields'
import { recheckAfterAccept, useStageChecks } from './useStageChecks'
import { useFinishEditing } from './useFinishEditing'
import { useRigActions } from './RigActions'
import { CharacterStageContext } from '../workspace/assets/CharacterStage'
import { CheckSettingsMenu, confirmOffWords, useCheckSettings } from './CheckSettings'
import { settingByKey } from '../../shared/checkSettings'
import { EffectsWorkspace } from '../workspace/effects/EffectsWorkspace'

export interface StageScreenProps {
  root: string
  assetId: string
  assetName: string
  stageId: string
  note: string | null
  materialRedoReason?: string
  /** 06 자세 and 04 프레임: the cuts picked in the editor's timeline, opening 정한 컷만 다시 with them. */
  cuts?: string[]
  todoFocus?: TodoFocus
  todoRunId?: string
  /** classic: open the todo's stage on the stage screen even where a task screen would show it. */
  onTodo: (todo: CharacterTodo, classic?: boolean) => void
  onLibrary: () => void
  /** Starts a character from the cut being viewed in a confirmed 04 render. */
  onCreateFromRender: (source: { version: InputVersionRef; set: SceneSetView; cut: SceneCutKey }) => void
  onRemakeTileset?: (remake: TilesetRemake) => void
  /** W96: 새 에셋 as 문틀 벌 for this (box wall) asset. */
  onCreateDoorSet?: () => void
  onStage: (stageId: string, note?: string, todoFocus?: TodoFocus) => void
  /** Opens the editor on a stage's draft: 04 손질, 04 프레임 and 06 자세 of the M6a kinds, or 05–07 of a rig character (04 until they have one). */
  /** `fromTask`: opened from 자세 확인, so the 모형 editor goes back there instead of confirming the 모형 alone. */
  onEditor: (stageId: string, method: string | undefined, note?: string, start?: EditorStart, fromTask?: boolean) => void
  onMotions: () => void
  /** W245: the expressions made from a confirmed upper body or face. */
  onFaces?: () => void
  onPixelConfirmed?: (next: PixelConfirmNext) => void
  /** M12d: opens the 몸 틀 drafted from this character's 06 (「몸 틀 열기」), coming back to this stage. */
  onOpenBody: (id: string, stageId: string) => void
  /** W74: open the stage screen even where a character task screen would show (「단계 화면으로 열기」, 1차 sending). */
  inspect?: boolean
  classic?: boolean
  onClassic?: (stageId: string) => void
  onWorkspace?: (stageId: string, note?: string) => void
  /** B7: 게임에 보내기 of a character with tasks; `onSend` opens it, the asset's name in the top line comes back. */
  sending?: boolean
  onSend?: (confirmOld?: boolean) => void
  onSendBack?: () => void
  onFixOld?: (stageId: string) => void
  confirmOld?: boolean
  /** B7: a stage screen opened from a task screen goes back to it (2차 화면 리뷰 1). */
  taskBack?: { stageId: string; onClick: () => void }
  /** W84 덮개: opens another asset (the cover made from this material's confirmed 마무리). */
  onOpenAsset?: (target: { assetId: string; stageId: string; note?: string }) => void
}

const EMPTY_FORM: RedoForm = { kind: 'reason', reason: '', painted: [], count: 3, inputVersion: null, cuts: [] }
/** M29: a part run marks its changed cells only up to this many; more squares would cover what was drawn. */
const PART_MARKS = 40

const DIRECTION_CHOICES = [
  ['n', 'e', 's', 'w'],
  ['ne', 'se', 'sw', 'nw']
] as const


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
export function useGameInfo(root: string, assetId: string, key: string, withBundle = false): { info: AssetGameInfo | null; error: string | null; reload: () => void } {
  const [info, setInfo] = useState<AssetGameInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tries, setTries] = useState(0)
  const focus = useProfileRefresh(root)
  useEffect(() => {
    let live = true
    void window.aixelExport.gameInfo({ root, assetId, withBundle }).then((r) => {
      if (!live) return
      if (!r.ok) return setError(r.error)
      setError(null)
      setInfo(r.info)
    })
    return () => {
      live = false
    }
  }, [root, assetId, key, tries, focus, withBundle])
  return { info, error, reload: () => setTries((n) => n + 1) }
}

/**
 * W74: a pixel character's 디자인 고르기, 픽셀 손질 and 자세 확인 open the task screen; everything else (other kinds,
 * 과도기 graphs, directions and motions, a stage asked for as 「단계 화면」) opens the stage screen as before. If the tasks cannot be
 * read the stage screen opens, saying why.
 */
export function StageScreen(props: StageScreenProps): React.JSX.Element {
  const { taskBack, ...stageProps } = props
  const targetKey = JSON.stringify([props.root, props.assetId])
  const navigation = useContext(CharacterStageContext)
  const onSend = navigation?.asset?.onSend ?? stageProps.onSend
  const tasks = useCharacterTasks(props.root, props.assetId, !props.classic || !!taskBack)
  if (props.classic || props.inspect) {
    const task = taskBack && tasks.read.state === 'read' ? taskScreenFor(tasks.read.view, taskBack.stageId) : null
    return <StagesScreen key={targetKey} {...stageProps} onSend={onSend} taskBack={taskBack ? { label: task ? taskReturnLabel(task) : undefined, onClick: taskBack.onClick } : undefined} />
  }
  if (tasks.read.state === 'reading') {
    return (
      <div className="app">
        <TopBar crumbs={[{ label: '라이브러리', onClick: props.onLibrary }, { label: props.assetName }]} root={props.root} />
        <p className="note page">단계를 읽는 중입니다…</p>
      </div>
    )
  }
  const { root, assetId, assetName, onLibrary, onMotions, stageId } = props
  const send = onSend ?? (() => undefined)
  if (props.sending) {
    return <SendTask key={assetId} root={root} assetId={assetId} assetName={assetName} view={tasks.read.state === 'read' ? tasks.read.view : null}
      onLibrary={onLibrary} onMotions={onMotions} onBack={props.onSendBack ?? (() => props.onStage(stageId))}
      onFixOld={props.onFixOld} confirmOld={props.confirmOld} onTask={(id) => props.onStage(id)}
      onSend={send} onSaved={tasks.reload} />
  }
  if (tasks.read.state === 'failed') return <StagesScreen key={targetKey} {...stageProps} onSend={onSend} note={`일 화면을 읽지 못해 단계 화면으로 엽니다 · ${tasks.read.error}`} />
  const taskId = taskScreenFor(tasks.read.view, stageId)
  if (!taskId) return <StagesScreen key={targetKey} {...stageProps} onSend={onSend} />
  return <CharacterTaskScreen {...props} key={props.assetId} taskId={taskId} view={tasks.read.view} reload={tasks.reload}
    refreshing={tasks.refreshing} onSend={send} />
}

type StagesScreenProps = Omit<StageScreenProps, 'taskBack'> & { taskBack?: { label?: string; onClick: () => void } }

function StagesScreen(props: StagesScreenProps): React.JSX.Element {
  const { root, assetId, stageId } = props
  const [graph, setGraph] = useState<StageGraph | null>(null)
  const [stages, setStages] = useState<StageView[]>([])
  const [error, setError] = useState<string | null>(null)
  // A message belongs to the stage it was said on: an answer arriving after a switch does not show on another stage.
  const [said, setSaid] = useState<{ stageId: string; text: string | null }>({ stageId, text: props.note })
  const [busy, setBusy] = useState(false)
  const [relist, setRelist] = useState(0)
  // Only a direct transition from an explicit material confirmation continues the first calculation.
  const [propStep, setPropStep] = useState<{ id: string; preview: string } | null>(null)
  useEffect(() => {
    if (propStep && propStep.id !== stageId) setPropStep(null)
  }, [propStep, stageId])
  const [materialStep, setMaterialStep] = useState<string | null>(null)
  const runs = useAssetRuns(root, assetId)
  const deferOpeningFrames = stageId === EFFECT_FRAMES_STAGE && !props.classic

  const latestRows = useRef(new Map<string, StageView>())
  const onRelisted = useRef<(() => void)[]>([])
  const applied = useRef(0)
  /** The later of `row` and what is on screen: a push sent before a reply can arrive after it (W211). */
  const laterOf = useCallback((row: StageView): StageView => {
    const now = latestRows.current.get(row.def.id)
    const later = now && (now.order ?? 0) > (row.order ?? Infinity) ? now : row
    latestRows.current.set(row.def.id, later)
    return later
  }, [])
  const replaceStage = useCallback((next: StageView) => {
    const row = laterOf(next)
    setStages((list) => list.map((stage) => stage.def.id === row.def.id ? row : stage))
  }, [laterOf])

  useEffect(() => {
    let live = true
    const ownChanges = applied.current
    const off = window.aixelStages.onStageChanged((stage) => {
      if (stage.assetId === assetId) replaceStage(stage)
    })
    void window.aixelStages.listStages({ root, assetId }).then((r) => {
      if (!live) return
      for (const done of onRelisted.current.splice(0)) done()
      if (!r.ok) return setError(r.error)
      setGraph(r.graph)
      setStages(r.stages.map(laterOf))
      // An edit on this screen can also change other stages in the graph.
      if (applied.current !== ownChanges) setRelist((n) => n + 1)
    })
    return () => {
      live = false
      off()
    }
  }, [root, assetId, relist, laterOf, replaceStage])

  // The tile workspace shows its loading message until this stage has opened.
  const [opened, setOpened] = useState<string | null>(null)
  // The effect workspace prepares its own frame draft when it opens.
  useEffect(() => {
    if (deferOpeningFrames) return
    let live = true
    setOpened(null)
    void window.aixelStages.openStage({ root, assetId, stageId }).then((r) => {
      if (!live) return
      setOpened(stageId)
      if (r.stage) replaceStage(r.stage)
      if (!r.ok) setSaid({ stageId, text: r.error })
    })
    return () => { live = false }
  }, [root, assetId, stageId, deferOpeningFrames, replaceStage])

  useEffect(() => setSaid({ stageId, text: props.note }), [props.note, stageId])

  const stage = stages.find((s) => s.def.id === stageId) ?? null
  const labels = useMemo(() => new Map(stages.map((s) => [s.def.id, s.def.label])), [stages])

  const applyStage = useCallback((r: StageResult, on: string) => {
    if (r.stage) {
      applied.current += 1
      replaceStage(r.stage)
    }
    setSaid({ stageId: on, text: r.ok ? r.message : r.error })
  }, [replaceStage])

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
  if (stage.ui) {
    return <UiWorkspace key={assetId} root={root} assetId={assetId} assetName={props.assetName} stage={stage} ui={stage.ui} runs={runs}
      opening={said.text} onLibrary={props.onLibrary} applyStage={applyStage} />
  }
  if (!props.classic && stage.kindPanel?.layered?.kind === 'effect') {
    return <LayeredEffectsWorkspace key={assetId} {...props} stage={stage} view={stage.kindPanel.layered} applyStage={applyStage} />
  }
  const effectFrames = stages.find(({ def }) => def.id === EFFECT_FRAMES_STAGE)
  const effectFinish = stages.find(({ def }) => def.id === EFFECT_FINISH_STAGE)
  if (!props.classic && graph.kind === 'effect' && graph.method === 'pixel' && effectFrames && effectFinish &&
      (stageId === EFFECT_FRAMES_STAGE || stageId === EFFECT_FINISH_STAGE)) {
    return <EffectsWorkspace key={assetId} {...props} framesStage={effectFrames} finishStage={effectFinish} runs={runs}
      applyStage={applyStage} />
  }
  return (
    <StageBody
      {...props}
      key={`${assetId}/${stage.def.id}`}
      graph={graph}
      workspace={!props.classic}
      onStage={(...args) => { setMaterialStep(null); setPropStep(null); props.onStage(...args) }}
      propPreview={propStep?.id === stageId ? propStep.preview : null}
      continueProp={(id, preview) => {
        setPropStep(id ? { id, preview } : null)
        if (id) props.onStage(id)
      }}
      continuingMaterial={materialStep === stageId}
      onMaterialStep={(id) => { setMaterialStep(id); props.onStage(id) }}
      onGraphChanged={() => new Promise((done) => {
        onRelisted.current.push(done)
        setRelist((n) => n + 1)
      })}
      stage={stage}
      stages={stages}
      labels={labels}
      runs={runs}
      message={said.stageId === stage.def.id ? said.text : null}
      setMessage={(text) => setSaid({ stageId: stage.def.id, text })}
      busy={busy}
      setBusy={setBusy}
      applyStage={applyStage}
      opening={!deferOpeningFrames && opened !== stageId}
    />
  )
}

interface BodyProps extends StagesScreenProps {
  continuingMaterial: boolean
  propPreview: string | null
  continueProp(id: string | null, preview: string): void
  onMaterialStep(id: string): void
  workspace?: boolean
  graph: StageGraph
  /** Reads the stage list again (a direction set added 07). Done once it is on screen. */
  onGraphChanged: () => void | Promise<void>
  stage: StageView
  stages: StageView[]
  labels: Map<string, string>
  runs: RunView[]
  message: string | null
  setMessage: (m: string | null) => void
  busy: boolean
  setBusy: (b: boolean) => void
  applyStage: (r: StageResult, stageId: string) => void
  /** W83 W2: this stage's openStage has not come back yet. */
  opening?: boolean
}

/** 2판 2-3: whether the character has a confirmed motion, read only where 「할 일」 asks (its last stage); null meanwhile. */
/** Whether the character has a confirmed motion, and (W60m) the confirmed motions built on an older 기준 그림. */
const NO_MOTIONS = { has: null, old: [], motions: [] }
function useHasMotion(root: string, assetId: string, wanted: boolean, revision: unknown): {
  has: boolean | null; old: readonly string[]; motions: MotionSummary[]
} {
  const [state, setState] = useState<{ has: boolean | null; old: readonly string[]; motions: MotionSummary[] }>(NO_MOTIONS)
  const focus = useFocusCount()
  useEffect(() => {
    if (!wanted) { setState(NO_MOTIONS); return }
    let live = true
    void window.aixelMotions.list({ root, assetId }).then(
      (list) => { if (live) setState({ has: list.motions.some(({ version }) => version !== null), old: list.oldBase?.names ?? [], motions: list.motions }) },
      () => { if (live) setState(NO_MOTIONS) })
    return () => { live = false }
  }, [root, assetId, wanted, focus, revision])
  return state
}

const NO_MOVES = new Set<string>()

export function StageBody(p: BodyProps): React.JSX.Element {
  const { stage, graph, stages, labels, runs, root, assetId } = p
  const kind = graph.kind
  const nativeTileset = kind === 'tileset' && stages.some(({ def }) => def.id === MATERIAL_FINISH_STAGE)
  const legacyTileset = kind === 'tileset' && !graph.nativeTiles
  const legacyTilesetRun = legacyTileset && (stage.def.id === '01-design' || stage.def.id === '02-pixel')
  const tileWorkspaceOn = kind === 'material' || kind === 'tileset' || kind === 'wall'
  const boxWall = stages.some(({ kindPanel }) => kindPanel?.tileSettings?.kind === 'wall' && isBoxWall(kindPanel.tileSettings.wall))
  const boxPixel = boxWall && stage.def.id === '02-pixel'
  const [wallToneChoice, setWallToneChoice] = useState<WallTone>()
  const [showDoorRoom, setShowDoorRoom] = useState(false)
  const tileSettings = stage.kindPanel?.tileSettings
  const door = tileSettings?.kind === 'door' && stage.def.id === DOOR_FINISH_STAGE ? tileSettings.door : null
  const doorRoom = door && stage.kindPanel?.review.find(({ label }) => label === DOOR_ROOM_LABEL || label === LEGACY_DOOR_ROOM_LABEL)
  const roomShown = !!doorRoom && showDoorRoom
  const lastWallTask = boxPixel ? runs.filter(({ target, task }) => target.assetId === assetId && target.stageId === stage.def.id
    && (task.kind === 'stage' || (task.kind === 'redo' && task.redo.kind === 'restart'))).sort((a, b) => b.number - a.number)[0]?.task : undefined
  const wallTone = wallToneChoice ?? (lastWallTask?.kind === 'stage' || lastWallTask?.kind === 'redo' ? lastWallTask.wallTone : undefined) ?? 'auto'
  const situation = stageSituation(stage, graph, stages, runs, labels, p.todoRunId)
  const { traits, batch, run, going, waiting, reviewEdit, scriptWaiting, stopped, sideRun, firstRun, latest, next, isLatest, sameAsLatest, upstreamShown, sendable } = situation
  const internalUpstream = situation.upstream
  const cleanupStage = stage.def.id === '03-clean' && graph.kind === 'character' && graph.method === 'pixel'
  // 정리 draws the missing outline cells too, so an item or a prop has the choice beside the picture it changes.
  const cleansOutline = stage.def.id === '03-clean' && graph.kind !== 'character' && graph.outline !== undefined
  const { paintRefine, paintDesign, scene, pixel02, sceneRenderStage, aiJoints, pictureSet, directions: directionStage, parts: partsStage } = traits
  // The buttons beside the stage strip (동작, 방향 세트, 모형, 부위 틀) are a drawn character's.
  const characterExtras = !graph.pngOnly && !pictureSet && !scene && traits.character
  const motion = motionButtonFor(stages, labels)
  const navigation = useContext(CharacterStageContext)
  const mapped = !!navigation?.map
  const inspect = mapped && p.inspect
  const directionsWorkspace = mapped && (directionStage || traits.directionParts)
  const lastCharacterStage = characterExtras && traits.exportStage && !situation.following
  const motionState = useHasMotion(root, assetId, directionsWorkspace || lastCharacterStage, latest?.version)
  const [importingSet, setImportingSet] = useState(false)
  const rigChain = useRigChainBehind(root, assetId, characterExtras && RIG_CHAIN_SCREENS.has(stage.def.id),
    `${stage.def.id}:${stage.state}:${stage.versions.length}:${stage.draft?.documentHash ?? ''}`)
  const target = useMemo(() => ({ root, assetId, stageId: stage.def.id }), [root, assetId, stage.def.id])
  const stagePage = useRef<HTMLDivElement>(null)
  const paintSubmit = useRef<(() => void) | null>(null)
  // Read 할 일 again after the asset's check settings change.
  const [checksOpen, setChecksOpen] = useState(false)
  const [openCheckSettings, setOpenCheckSettings] = useState(0)
  const showCheckSettings = (): void => {
    if (mapped) setOpenCheckSettings((n) => n + 1)
    else setChecksOpen(true)
  }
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
  const initialCount = stage.def.candidates && !stage.design?.candidates.length && !stage.versions.length
    ? stage.coverPlan?.designCount ?? EMPTY_FORM.count : EMPTY_FORM.count
  const [typedForm, setForm] = useState<RedoForm>(p.cuts?.length ? { ...EMPTY_FORM, kind: 'cuts', cuts: p.cuts } : { ...EMPTY_FORM, kind: baseKind, count: initialCount })
  // W160: 06 상태 always works on one state: the one picked here, else the one shown last, else the first.
  const [colorPick, setColorPick] = useState<{ state: PropState; png: string; preview: PropColorPreview; seen: string | null } | null>(null)
  const propStates = stage.kindPanel?.propStates
  const stateCells = stage.def.id === PROP_STATES_STAGE ? propStates?.cells.filter(({ frameId }) => frameId) ?? [] : []
  const stateCell = stateCells.find(({ frameId }) => typedForm.cuts.includes(frameId!)) ??
    stateCells.find(({ state }) => state === placeOf(root, assetId, PROP_STATES_STAGE)?.propState) ?? stateCells[0]
  const form: RedoForm = stateCell ? { ...typedForm, kind: 'cuts', cuts: [stateCell.frameId!] } : typedForm
  const failedRedo = (inspect || directionsWorkspace) && stopped?.state === 'failed' && stopped.task.kind === 'redo'
    ? stopped.task.redo : null
  useEffect(() => {
    if (!failedRedo || failedRedo.kind === 'cuts' || going || waiting) return
    // Picked cells of one direction are asked for in the editor; this form redraws whole directions.
    if (directionStage && failedRedo.kind === 'painted') return
    setForm(current => ({ ...current, kind: failedRedo.kind, reason: failedRedo.reason ?? '',
      painted: failedRedo.kind === 'painted' ? failedRedo.cells : [] }))
  }, [stopped?.runId])
  const [cleanupAi, setCleanupAi] = useState(false)
  const [cleanupModel, setCleanupModel] = useState('')
  const [confirmReason, setConfirmReason] = useState('')
  const [tileCut, setTileCut] = useState<string | null>(null)
  const [paletteReview, setPaletteReview] = useState<{
    preview: TilePaletteReview
    refresh: (colors: string[]) => Promise<TilePalettePreview>
    start: (choice: TilePaletteChoice) => Promise<void>
  } | null>(null)
  const edgeRequest = useRef(0)
  const directionRequest = useRef<HTMLDivElement>(null)
  const [chosenDirections, setChosenDirections] = useState<Direction[] | null>(null)
  // 다시 요청 starts from the AI, account and model of this stage's last run, else of the asset's last run.
  const lastChoice = [...runs].sort((a, b) => b.number - a.number)
    .filter((item) => item.worker.type === 'cli' && item.task.kind !== 'check' && item.target.assetId === assetId && !item.companionOf)
    .sort((a, b) => Number(b.target.stageId === stage.def.id) - Number(a.target.stageId === stage.def.id))
    .map((item) => item.worker.type === 'cli' ? item.worker.choice : null)[0] ?? null
  // M12e: agy draws new pictures only: 01 시안 (with 둘 다). 07 방향, 06 상태, 06 자세 and 04 프레임 are painted on the grid (W166, W174, W175).
  const pickedWorker = useRunChoice(stage.def.candidates && !paintDesign && !isTileKind(kind) ? 'pair'
    : 'none', lastChoice)
  const backdrop = useCanvasBackground()
  const [compareMode, setCompareMode] = useState<CompareMode>('wipe')
  const [showDiff, setShowDiff] = useState(false)
  const [hoveredPart, setHoveredPart] = useState<string | null>(null)
  // M47: the picture opens alone; a comparison shows once the user picks a way to compare (or a version to compare with).
  const [compareOn, setCompareOn] = useState(false)
  const [compareOff, setCompareOff] = useState(false)
  const [canvasVersion, setCanvasVersion] = useState<number | null>(null)
  const [reviewMarks, setReviewMarks] = useState(true)
  const [modelGuide, setModelGuide] = useState(true)
  const [folderError, setFolderError] = useState<string | null>(null)
  const [opacity, setOpacity] = useState(50)
  const [modelOpacity, setModelOpacity] = useState(50)
  // M29 리뷰 1: the chosen part a part run's comparison shows, when the run had more than one.
  const [partShown, setPartShown] = useState<string | null>(null)
  const [compareWith, setCompareWith] = useState<CompareWith | null>(null)
  const [reviewDesignRun, setReviewDesignRun] = useState<string | null>(null)
  const checksPanel = useRef<HTMLDivElement>(null)
  const cleanupRedoCard = useRef<HTMLElement>(null)
  const materialRedoCard = useRef<HTMLElement>(null)
  const statusLine = useRef<HTMLDivElement>(null)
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
  const reserveCleanCards = stage.state !== 'confirmed' && stage.def.id === '03-clean' && !upstreamShown && (waiting || !!stage.draft)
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
  const compareInput = mapped && pixel02 && startedFrom?.stageId === stage.def.id
    ? latest?.inputs.find(({ stageId }) => stageId === '01-design') ?? startedFrom
    : startedFrom
  const startedPreview = (() => {
    if (!compareInput) return null
    return inputPreview(stages, stage.def.id, compareInput.stageId, compareInput.version)
  })()
  const compare: CompareWith | null = compareWith ?? (latest ? { kind: 'version', version: latest.version } : startedFrom ? { kind: 'input' } : null)
  const compareVersionRow = compare?.kind === 'version' ? stage.versions.find((v) => v.version === compare.version) : undefined
  const comparePreview = compare?.kind === 'version' ? compareVersionRow?.preview ?? null : startedPreview
  const compareLabel = compare?.kind === 'version' ? `${latest && compare.version === latest.version ? '이전 판 · ' : ''}${compare.version}판` : refText(compareInput, labels) ?? ''
  const compareTargetLabel = `비교: ${stage.draft ? '작업본' : `${latest?.version ?? ''}판`}과 ${compareLabel.replace(/^이전 판 · /, '')}`
  const activeTile = stage.kindPanel?.tileCuts?.find(({ id }) => id === tileCut)
    ?? (stage.kindPanel?.panel === 'material' ? stage.kindPanel.tileCuts?.[0] : undefined)
  const selectTile = (cut: string): void => {
    edgeRequest.current++
    setTileCut(cut)
    setForm((current) => ({ ...current, painted: [] }))
  }
  const selectEdge = (cut: string, edge: MaterialEdge, side: number): void => {
    const request = ++edgeRequest.current
    setTileCut(cut)
    setForm((current) => ({ ...current, kind: 'painted', painted: [] }))
    void window.aixelStages.readTileWorkspace(target).then((view) => {
      const tile = view?.cuts.find(({ id }) => id === cut)
      if (!tile || edgeRequest.current !== request) return
      const editable = atob(tile.editable)
      const painted = Array.from({ length: Math.max(0, side - 2) }, (_, i) => {
        if (edge === 'left' || edge === 'right') return { x: edge === 'left' ? 1 : side - 2, y: i + 1 }
        return { x: i + 1, y: edge === 'top' ? 1 : side - 2 }
      }).filter(({ x, y }) => editable.charCodeAt(y * tile.width + x) === 1)
      setForm((current) => ({ ...current, painted }))
    }, () => p.setMessage('손질할 가장자리를 읽지 못했습니다.'))
  }
  const shownPreview = activeTile?.preview ?? stage.draft?.preview ?? latest?.preview ?? null
  // 07 판 비교: the compared version's row; the input it started from is the base picture alone.
  const baseDirection = (latest?.directionPictures ?? stage.directionPictures)?.find((d) => d.kind === 'base')?.direction ?? null
  const compareRowLabel = compare?.kind === 'version' ? `${compareLabel} · 방향마다` : `${compareLabel} · 기준 그림`
  const comparedPictures = compare?.kind === 'version' ? stage.versions.find((v) => v.version === compare.version)?.directionPictures ?? null
    : startedPreview && baseDirection ? [{ direction: baseDirection, kind: 'base' as const, preview: startedPreview }] : null
  const size = useImageSize(shownPreview)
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
  // W74 fix9 리뷰 2: not while 처음부터 다시 runs or waits (paintWaitsFor).
  const editWhy = ownDraft ? paintWaitsFor(run) : stage.def.runner === 'human' ? '앞 판 확정 필요' : '작업본 없음'
  const directionSet = p.graph.directionSet ?? 'top-down'
  const directionAllowed: readonly Direction[] = DIRECTION_SETS[directionSet].allowed
  const ordinaryTask = firstRun ? firstTask(stage, form.count, form.designRequest) : redoTask(stage, form)
  const pickInput = takesInputVersion(stage, ordinaryTask)
  const inputVersion = pickInput ? form.inputVersion : null
  const pickedVersion = inputVersion ?? input?.versions.at(-1)
  const restartBase = ordinaryTask.kind === 'redo' && ordinaryTask.redo.kind === 'restart' && pickedVersion !== undefined
    ? stage.directionInputBases?.[pickedVersion] : undefined
  const requestBase = restartBase ?? stage.directionBase ?? baseDirection
  const failedTask = directionStage && stopped?.state === 'failed' ? stopped.task : null
  const failedDirections = failedTask?.kind === 'stage' || failedTask?.kind === 'redo' ? failedTask.directions : undefined
  const directions = (chosenDirections ?? failedDirections ?? (latest?.directionPictures ?? stage.directionPictures ?? [])
    .filter(({ kind }) => kind === 'drawn').map(({ direction }) => direction))
    .filter((direction) => direction !== requestBase && directionAllowed.includes(direction))
  const directionPack = navigation?.basis?.directionPack
  const task: RunTask = directionStage && (ordinaryTask.kind === 'stage' || ordinaryTask.kind === 'redo')
    ? { ...ordinaryTask, directions, ...(directionPack?.omit && { omitDirectionPack: true }) }
    : ordinaryTask.kind === 'redo' && activeTile && stage.kindPanel?.panel === 'tileset' ? { ...ordinaryTask, tileCut: activeTile.id } : ordinaryTask
  const requestTask: RunTask = paintDesign ? {
    kind: 'method', payload: {
      kind: 'paint-design', count: form.count,
      ...(!firstRun && form.kind !== 'restart' && stage.design?.pickedId ? { fromCandidate: stage.design.pickedId } : {}),
      ...(!firstRun && form.reason.trim() ? { reason: form.reason.trim() } : {})
    } satisfies PaintDesignRunTask['payload']
  } : task
  const tileRedo = stage.def.redoRunner === 'ai' && task.kind === 'redo' && (task.redo.kind === 'reason' || task.redo.kind === 'painted')
  const poseStage = stage.def.kindPanel === 'poses'
  const aiWorker = { type: 'cli' as const, choice: pickedWorker.choice }
  // W185: a 시안 larger than the wall or door grid is not scaled down; it goes to the AI as the picture to draw again.
  const redrawOnGrid = (): void => void once(async () => {
    const fromCandidate = stage.design?.pickedId
    if (!stage.gridRedraw || !fromCandidate) return
    saveTool(aiWorker.choice.tool)
    const started = await window.aixelRuns.startRun({ target, worker: aiWorker, seenDraftHash: stage.draft?.documentHash ?? null,
      task: { kind: 'redo', redo: { kind: 'reason', reason: stage.gridRedraw.label }, design: { count: 1, fromCandidate } } })
    p.setMessage(started.ok ? started.message : started.error)
  })
  const workerForTask = (requested: RunTask) => poseStage && calculatesItemPoses(requested)
    ? { type: 'app' as const, job: 'script' as const, name: '아이템 자세 계산' }
    : tileRedo ? aiWorker : sceneRenderStage ? { type: 'app' as const, job: 'render' as const, name: stage.def.label }
      : workerFor(stage.def, pickedWorker.choice)
  const worker = workerForTask(task)
  // A run on the draft names the input version the draft started from, not the newest one.
  const draftStart = stage.draft?.startedFrom
  const draftInput = draftStart && input && stage.def.inputs.includes(draftStart.stageId) ? draftStart.version : null
  const motionInput = stage.def.id === TILESET_MOTION_STAGE && draftStart
    ? draftInput ?? stage.versions.find((v) => v.version === draftStart.version && draftStart.stageId === stage.def.id)
      ?.inputs.find(({ stageId }) => stageId === TILESET_FINISH_STAGE)?.version
    : undefined
  // A newer confirmation or an edit supersedes a failure, but picking an already older input does not.
  const onOld = (failed: RunView) => (failed.inputs ?? []).some(({ stageId, version }) => {
    const latest = stages.find(({ def }) => def.id === stageId)?.versions.at(-1)
    return !!latest && latest.version !== version && latest.committedAt > failed.queuedAt
  })
  const failedRun = tileWorkspaceOn && !p.classic && !going && !waiting && stopped?.state === 'failed' && !onOld(stopped)
    && !editedSinceFailure(stopped.runId, stage.draft?.documentHash ?? null) ? stopped : null
  const inputText = input ? `${input.label} ${inputVersion ?? motionInput ?? (pickInput ? null : draftInput) ?? input.versions.at(-1) ?? '?'}판` : null
  // Before a run the AI, 계정 and 모델 fields sit right under 범위, so the line names the AI only and keeps its height.
  const withAgy = !!stage.def.candidates && pickedWorker.both && form.kind !== 'painted' && !(task.kind === 'redo' && task.design?.band)
  const scope = scopeText(stage, task, inputText, workerLabel(worker), withAgy)
  const stageWhy = firstRun
    ? going || waiting ? '실행 중' : stage.redoWhy
    : redoBlock(stage, form, run)
  const tileWhy = tileRedo && stage.kindPanel?.panel === 'tileset' && !activeTile ? '타일 선택 필요' : null
  const directionWhy = !directionStage ? null : directions.length ? null : '방향 선택 필요'
  // M10c: 05 from the model starts from the newest confirmed 모형 fitted to the 04 version picked (core runs.ts).
  const modelStage = traits.jointsFromModel ? stages.find((s) => s.def.id === MANNEQUIN_STAGE) : undefined
  const touchVersion = inputVersion ?? input?.versions.at(-1) ?? null
  const fittedModel = modelStage && pickInput && touchVersion !== null
    ? [...modelStage.versions].reverse().find((v) => v.inputs.every((ref) => ref.stageId !== '04-touch' || ref.version === touchVersion)) ?? null
    : undefined
  const modelWhy = fittedModel === null ? `손질 ${touchVersion}판에 맞춘 모형 없음` : null
  const runInput = input && motionInput !== undefined ? { ...input, draftVersion: motionInput }
    : input && fittedModel ? { ...input, model: fittedModel.version } : input
  // W80: an item's, a prop's and a drawn effect's 디자인 goes through 남길 특징 → 이미지 개선 → 픽셀화 → 받기 as a character's does.
  const kindDesignOn = isKindDesign(graph.kind, graph.method, stage.def.id) || (!!graph.pngOnly && stage.def.id === '01-design')
  const kindDesign = useKindDesign({ enabled: kindDesignOn, root, assetId, stage, runs, busy: p.busy, going, setBusy: p.setBusy,
    apply: (r) => {
      p.applyStage(r, stage.def.id)
      // W174: a picture painted on the grid turns 「검은 외곽선 두르기」 off.
      if (r.ok) p.onGraphChanged()
    }, onStage: p.onStage, nextLabel: labels.get('02-pixel') ?? '픽셀' })
  const restartWhy = firstRun || form.kind === 'restart' ? stage.restartWhy?.[touchVersion ?? 0] ?? null : null
  const requestWhy = kindDesign.why ?? stageWhy ?? restartWhy ?? directionWhy ?? tileWhy ?? modelWhy
  const workerWhy = worker.type === 'cli' ? pickedWorker.why : null
  const sendWhy = (legacyTilesetRun ? LEGACY_TILESET_REMAKE : null) ?? requestWhy ?? workerWhy
  const quickPosesWhy = firstRun ? stageWhy : redoBlock(stage, { ...form, kind: 'restart' }, run)
  const drawsPoses = (entry: RunTask): boolean => entry.kind === 'redo' && entry.redo.kind === 'restart' && entry.drawPoses === true
  // Four poses took 6분 24초 when measured; the item's own finished runs replace that.
  const poseTime = poseStage && drawsPoses(task)
    ? `AI가 네 자세를 그립니다 · ${usualTime(runs.filter((entry) => drawsPoses(entry.task)), 'redo', stage.def.id) ?? '6분쯤'} · 그리는 동안 다른 일을 할 수 있습니다.` : null
  // M54 경계 다듬기: a tileset joined from two materials redraws the band where they meet, from the joined 시안.
  const designList = stage.design?.candidates ?? []
  const pickedDesign = designList.find((c) => c.id === stage.design?.pickedId)
  const bandFrom = pickedDesign?.tool === 'compose' ? pickedDesign
    : designList.find((c) => c.id === pickedDesign?.fromCandidate && c.tool === 'compose') ?? null
  const bandTask: RunTask | null = stage.def.candidates && bandFrom ? {
    kind: 'redo', redo: { kind: 'reason', reason: '두 재질이 만나는 경계 띠만 자연스럽게 다시 그립니다' },
    design: { count: 2, fromCandidate: bandFrom.id, band: true }
  } : null
  const bandWhy = going || waiting ? '실행 중' : worker.type === 'cli' ? pickedWorker.why : null
  const cleanupWhy = p.busy ? '처리하는 중입니다…' : going ? '실행 중'
    : form.kind === 'painted' && !stage.draft ? '작업본 없음'
      : redoBlock(stage, form, null)
  const cleanupTask = redoTask(stage, form)
  const cleanupScope = scopeText(stage, cleanupTask,
    input && form.kind === 'restart' ? `${input.label} ${form.inputVersion ?? input.versions.at(-1) ?? '?'}판` : null, workerLabel(worker))
  /** The run whose 06 result is set aside to look at the poses it would replace. */
  const [oldPoses, setOldPoses] = useState<string | null>(null)
  const [designStart, setDesignStart] = useState<string | null>(null)
  const send = async (requested: RunTask = requestTask, scriptInput?: number, mode?: 'cleanup'): Promise<boolean> => {
    const painted = requested.kind === 'redo' && requested.redo.kind === 'painted' && !!requested.design
    const band = requested.kind === 'redo' && requested.design?.band === true
    const recalculateCleanup = mode === 'cleanup'
    if (legacyTilesetRun && requested.kind !== 'check') return false
    const quick = poseStage && calculatesItemPoses(requested)
    if (quick ? p.busy || quickPosesWhy : painted ? p.busy || going || waiting || worker.type !== 'cli' || pickedWorker.why : recalculateCleanup ? cleanupWhy : band ? p.busy || bandWhy
      : scriptInput === undefined ? sendWhy : p.busy || going || waiting) return false
    let startedRun = false
    const version = recalculateCleanup ? (form.kind === 'restart' ? form.inputVersion : null) : scriptInput ?? inputVersion
    const start = async (task: RunTask, pinned: number | null) => {
      const worker = workerForTask(task)
      if (worker.type === 'cli') saveTool(worker.choice.tool, pickedWorker.offerBoth ? pickedWorker.both : undefined)
      const started = await window.aixelRuns.startRun({
        target, task,
        worker, seenDraftHash: stage.draft?.documentHash ?? null,
        ...(pickedWorker.both && stage.def.candidates && requested.kind !== 'check' && !band && !painted ? { withAgy: true } : {}),
        ...(pinned !== null ? { inputVersion: pinned } : {})
      })
      if (!started.ok) return p.setMessage(started.error)
      startedRun = true
      if (stage.def.candidates) setDesignStart(started.message)
      p.setMessage(directionStage ? null : started.message)
      setChosenDirections(null)
      setForm({ ...EMPTY_FORM, kind: form.kind === 'painted' ? baseKind : form.kind, count: form.count })
    }
    await once(async () => {
      const task = requested
      const fromDesign = task.kind === 'stage' || (task.kind === 'redo' && task.redo.kind === 'restart')
      const designVersion = version ?? input?.versions.at(-1)
      if (stage.def.id === '02-pixel' && kind === 'wall' && fromDesign && designVersion !== undefined) {
        const refresh = (colors: string[]) => window.aixelStages.previewTilePalette(target, designVersion, undefined, colors)
        const preview = await refresh([])
        if (!preview.ok) return p.setMessage(preview.error)
        if ('skipped' in preview) return start(boxPixel ? { ...task, wallTone } : task, designVersion)
        if (preview.changes.length || preview.projection) {
          setPaletteReview({ preview, refresh, start: (choice) => start({ ...task, tilePalette: choice }, designVersion) })
          return
        }
        await start({ ...task, tilePalette: { base: preview.palette, additions: [] } }, designVersion)
        return
      }
      await start(task, version)
    })
    return startedRun
  }
  const paletteDialog = paletteReview && <TilePaletteDialog preview={paletteReview.preview} refresh={paletteReview.refresh}
    onClose={() => setPaletteReview(null)} onRun={(additions) => {
      setPaletteReview(null)
      void once(() => paletteReview.start({ base: paletteReview.preview.palette, additions }))
    }} onDesign={() => {
      setPaletteReview(null)
      openSettingsOnArrival(root, assetId, '01-design')
      p.onStage('01-design')
    }} />

  const recalculateCleanup = (): void => {
    if (cleanupTask.kind !== 'redo') return
    const task = cleanupAi ? { ...cleanupTask, cleanupAi: { account: null, model: cleanupModel.trim() || null, effort: null } } : cleanupTask
    void send(task, undefined, 'cleanup')
  }

  // M50 「AI로 모형 맞추기」: a model with a hidden leg (an old 차렷 model) goes back to its 그리기 자세 first; when the legs
  // then lie on the picture there is nothing to send. Otherwise one 「이유를 적어 다시」 run, the checks' words as the reason.
  const fitWhy = going || waiting ? '실행 중' : stage.redoWhy ?? (worker.type === 'cli' ? pickedWorker.why : null)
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
        if (!left.length) return p.setMessage('다리 맞음')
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

  const useOriginal = async (): Promise<void> => {
    const draft = stage.draft
    if (!draft?.originalSize || p.busy || going || waiting) return
    await once(async () => {
      if (!draft.matchesLatest) {
        const chosen = await window.aixelStages.confirmStage(target, draft.documentHash)
        p.applyStage(chosen, stage.def.id)
        if (!chosen.ok) return
      }
      const paint = { ...target, stageId: BACKGROUND_PAINT_STAGE }
      const opened = await window.aixelStages.openStage(paint)
      if (!opened.ok) return p.setMessage(opened.error)
      const current = opened.stage.draft
      // Leave the existing keep/restart choice to the user if there are unsaved brush edits.
      if (current && !current.matchesLatest && current.documentHash !== current.startedFrom?.hash && opened.stage.upstream.length) {
        return p.onStage(paint.stageId, '이전 그림에 수정한 곳이 있습니다. 새 시안으로 시작할지 골라 주세요.')
      }
      if (current?.startedFrom?.hash !== draft.documentHash || opened.stage.upstream.length) {
        const changed = await window.aixelStages.chooseUpstream(paint, stage.def.id, 'restart')
        if (!changed.ok) return p.setMessage(changed.error)
      }
      if (stagePage.current) p.onEditor(paint.stageId, graph.method)
    })
  }

  // W175: a pixel background is painted on the game's grid from the picked 시안.
  const dotsWhy = p.busy ? '보내는 중입니다…' : going || waiting ? '실행 중' : workerWhy
  const drawDots = async (fromCandidate: string, action?: 'draw' | 'split'): Promise<void> => {
    if (dotsWhy) return
    await once(async () => {
      const task = action ? { kind: 'method' as const, payload: { kind: 'paint-depth', action } }
        : { kind: 'method', payload: { kind: 'paint-design', count: 1, fromCandidate } } satisfies PaintDesignRunTask
      const started = await window.aixelRuns.startRun({ target, task, worker, seenDraftHash: stage.draft?.documentHash ?? null })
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
  // fix11 리뷰 3: AI places the draft's palette cannot take stay as the draft has them, so the draft is the picture then.
  const mergedOnDraft = !!result && !!stage.draft && (result.mineCount > 0 || result.overlaps.length > 0 || result.aiCells.some(({ outside }) => outside))
  // On an effect's sheet of cuts (흠 12) each cell goes to its cut's place on the draft's sheet.
  const mergePaints: PaintCell[] = mergedOnDraft && result
    ? runMergePaints(result, (c) => keep.get(cellKey(c)), (c) => sheetCell(stage.frameSheet, c.frameId, c))
    : []
  const merged = usePaintedPreview(mergedOnDraft ? stage.draft?.preview ?? null : result?.afterPreview ?? null, mergePaints)
  const accept = async (cellsOnly: boolean, detail?: SceneRunAccept, destination: 'cells' | 'underlay' = 'cells', after?: (row: StageView) => Promise<void>): Promise<boolean> => {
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
        const message = r.message ?? `작업본에 받음`
        if (r.stage) p.applyStage({ ok: true, stage: r.stage, message }, stage.def.id)
        else p.setMessage(message)
        accepted = true
      })
      return accepted
    }
    p.setBusy(true)
    try {
      const r = await window.aixelRuns.acceptRun({
        runId: run.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: picks ?? [], destination, ...(tileWorkspaceOn && { requireTileChecks: true }), ...(cellsOnly ? { cellsOnly } : {}), ...(detail ? { detail } : {})
      })
      if (!r.ok) {
        p.setMessage(r.error)
        return false
      }
      const message = r.message ?? `작업본에 받음`
      if (r.stage) p.applyStage({ ok: true, stage: r.stage, message }, stage.def.id)
      else p.setMessage(message)
      const recheck = r.stage ? recheckAfterAccept(r.stage, traits.parts || traits.directionParts || traits.joints) : null
      if (recheck) checks.checkSaved(recheck)
      if (r.stage && after && onScreen.current) await after(r.stage)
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
      p.setMessage(r.ok ? r.message ?? `결과 버림 · 기록은 남김` : r.error)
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
    ? `픽셀 ${pixelConfirmed}판 그대로` : null
  const skipClean = async (): Promise<void> => {
    if (p.busy || going) return
    await once(async () => {
      const r = await skipCleanResult(target, waiting ? run?.runId : undefined)
      p.applyStage(r, stage.def.id)
      if (!r.ok) return
      const made = r.stage.versions.at(-1)?.version
      p.onStage('04-touch', `정리 ${made ?? ''}판 확정`)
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
  const skipCleanRow = (kind?: string): React.ReactNode => skippable && kind !== 'review' && kind !== 'confirm' ? (
    <>
      <div className="todo-next-buttons">{skipCleanButton}</div>
      {going ? <p className="hint">정리 실행 중</p> : inspect && <p className="hint">
        최신 픽셀 {pixelConfirmed}판을 정리 판으로 확정합니다.{waiting && ' 기다리는 정리 결과는 버립니다.'}
      </p>}
    </>
  ) : null
  const inlineQuality = mapped && traits.directionParts
  const rig = useRigActions({
    inlineQuality,
    stage, graph, traits, stages, runs, target, pickedWorker, once, busy: p.busy, going, waiting, checks, checkSettings, onPartHover: setHoveredPart,
    todoRunId: mapped ? navigation?.todo?.run?.runId : undefined, mappedDirections: mapped && directionStage,
    setMessage: p.setMessage, applyStage: p.applyStage, onGraphChanged: p.onGraphChanged, onStage: p.onStage, onOpenBody: p.onOpenBody,
    onEditor: stage.def.editable ? (hiddenPartId: string | null) => p.onEditor(stage.def.id, graph.method, undefined, { partId: hiddenPartId ?? undefined, showHidden: true }) : null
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
    if (legs.length) return p.onStage(MANNEQUIN_STAGE, `모형 놓음 · ${legs.join(' ')}`)
    if (overlap && !overlap.ok) return p.onEditor(MANNEQUIN_STAGE, graph.method, `체형 조정 필요 · ${overlap.text}`)
    p.onStage(MANNEQUIN_STAGE, `모형 맞춤${overlap ? ` · ${overlap.text}` : ''}`)
  }
  const [areaReview, setAreaReview] = useState<{ revision: number; draftHash: string; total: number; noticed: AreaPictures[] } | null>(null)
  const profileStep = useProfileStep(root)
  const materialPlan = !p.classic && kind === 'material' && stage.coverPlan?.journey && !stage.versions.length ? stage.coverPlan : null
  const openCover = async (plan: NonNullable<StageView['coverPlan']>) => {
    const update = await profileStep.review(plan, stage.materialProfile, plan.tileSize)
    if (!update) return
    const made = await makeCover(root, assetId, plan, !stage.coverPlan, update)
    if (made.ok) p.onOpenAsset?.({ assetId: made.assetId, stageId: made.stageId, note: made.note })
    else p.setMessage(made.error)
  }
  // Moving on after a confirmation is only for a person still on this stage.
  const onScreen = useRef(true)
  useEffect(() => {
    onScreen.current = true
    return () => { onScreen.current = false }
  }, [])
  const toTiles = materialPlan && p.continuingMaterial && stage.def.id === MATERIAL_FINISH_STAGE && p.onOpenAsset
    ? materialPlan.journey === 'ai-tile' ? 'AI 타일로' : typeof materialPlan.join?.other === 'string' ? '다음 재질로' : '두 재질 합치기'
    : null
  const confirmWithAreas = async (accepted: typeof areaReview): Promise<void> => {
    if (!stage.draft || p.busy) return
    p.setBusy(true)
    try {
      const note = stage.confirmReason ? { reason: confirmReason, checks: stage.confirmReason.checks } : undefined
      let mapRevision: number | undefined
      if (stage.def.id === TILESET_FINISH_STAGE) {
        const captures = mapSavesOf<never>('test-area', root, assetId)
        const maps = mapSavesOf('test', root, assetId)
        await captures.queue
        await maps.queue
        const read = await window.aixelStages.readTestMapAreaReview(target)
        mapRevision = read?.revision
        if (read?.areas.length) {
          if (read.draftHash && read.draftHash !== stage.draft.documentHash) {
            setAreaReview(null)
            p.applyStage(await window.aixelStages.readStage(target), stage.def.id)
            p.setMessage('마무리 작업본이 바뀌었습니다. 바뀐 작업본을 보고 다시 확정해 주세요.')
            return
          }
          const draftHash = read.draftHash ?? stage.draft.documentHash
          if (accepted?.revision !== read.revision || accepted.draftHash !== draftHash) {
            const pieces = read.pieces ? await loadTilePictures(read.pieces).catch(() => null) : null
            const noticed = (await compareSavedAreas(target, read.areas, pieces)).filter(({ changed }) => changed !== 0)
            if (noticed.length) {
              setAreaReview({ revision: read.revision, draftHash, total: read.areas.length, noticed })
              return
            }
          }
        }
      }
      const result = await window.aixelStages.confirmStage(target, stage.draft.documentHash, note, kindDesign.confirmTake, mapRevision)
      setAreaReview(null)
      if (!result.ok && result.error === STALE_TEST_MAP_AREAS) {
        p.setMessage(`${result.error} 다시 확정하면 바뀐 자리를 확인할 수 있습니다.`)
        return
      }
      p.applyStage(result, stage.def.id)
      if (result.ok) setConfirmReason('')
      if (result.ok && materialPlan) {
        if (!onScreen.current) return
        if (toTiles) return await openCover(materialPlan)
        const after = stages.find(({ def }) => def.inputs.includes(stage.def.id))
        if (after && !after.versions.length && !after.draft && !runs.some(({ target }) => target.stageId === after.def.id)) p.onMaterialStep(after.def.id)
        return
      }
      // Confirming 07 lists one 08 stage per drawn direction; 06 opens 「부위로 몸 틀 초안 만들기」 and the 모형 may name
      // the character's plan (M12d 이어서: the 06 card stayed at 「06 부위를 확정하면」 until the asset was opened again).
      // M41: the first 06 움직임 version makes 06 the stage the bundle is sent from.
      if (result.ok && (directionStage || partsStage || traits.mannequin || stage.def.id === TILESET_MOTION_STAGE || stage.def.id === PROP_STATES_STAGE)) p.onGraphChanged()
      if (result.ok && traits.touch && stages.some((s) => s.def.id === MANNEQUIN_STAGE)) await fitModel()
    } catch (cause) {
      p.setMessage(failureWords(cause))
      setAreaReview(null)
    } finally {
      p.setBusy(false)
    }
  }
  const confirm = (): Promise<void> => confirmWithAreas(null)
  const areaDialog = areaReview && stage.def.id === TILESET_FINISH_STAGE ? <SavedAreaConfirm total={areaReview.total}
    noticed={areaReview.noticed} busy={p.busy} cancel={() => setAreaReview(null)} confirm={() => void confirmWithAreas(areaReview)} /> : null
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
  const withBundle = lastCharacterStage && graph.method === 'pixel'
  const { info: game, error: gameError, reload: readGameAgain } = useGameInfo(root, assetId, sentKey, withBundle)
  const bundle = withBundle ? game?.bundle : undefined
  // The bundle starts with 기준그림. A blocked or pending selection says nothing about standing still.
  const cuts = bundle && 'cuts' in bundle ? bundle.cuts : null
  const hasMotion = !withBundle ? motionState.has : cuts ? cuts.length > 1 : null
  const roomWarning = game?.roomWarning ? <p className="hint hint-warn">{game.roomWarning}</p> : null
  // M38: a layered effect's pixel picture is a blank stand-in that is never drawn or sent; its pictures are made in the
  // layer editor this screen shows (직접 그리기 per layer), so it offers no pixel editor.
  const layeredEffect = stage.kindPanel?.layered?.kind === 'effect'
  const onEditor = stage.def.editable && !layeredEffect ? () => p.onEditor(stage.def.id, graph.method) : null
  const itemAnimation = graph.kind === 'item' && graph.method === 'pixel' && stage.def.id === ITEM_FINISH_STAGE && latest
    ? <button type="button" className="ws-btn" disabled={p.busy || !!stage.heldWhy}
      title={`확정한 마무리 ${latest.version}판의 배치 애니메이션`}
      onClick={() => p.onEditor(itemAnimationStage(latest.version, graph.finish?.settings), graph.method, undefined, undefined, true)}>배치 애니메이션</button> : null
  const [copying, setCopying] = useState(false)
  // A one-picture prop is the one that takes states (propStates): no layers, no door frame.
  const propAnimation = graph.method === 'pixel' && stage.def.id === PROP_FINISH_STAGE && propStates && latest
    ? <button type="button" className="ws-btn" disabled={p.busy || !!stage.heldWhy} title="방 목표를 이뤘을 때 한 번 재생할 컷"
      onClick={() => p.onEditor(PROP_ANIMATION_STAGE, graph.method, undefined, undefined, true)}>성공 연출</button> : null
  const copyItem = itemAnimation && p.onOpenAsset ? <>
    <button type="button" className="ws-btn" disabled={p.busy || !!stage.heldWhy} onClick={() => setCopying(true)}>이 판으로 소품 만들기</button>
    {copying && <PropFromItemDialog root={root} assetId={assetId} onClose={() => setCopying(false)} onMade={(made) => {
      setCopying(false)
      p.onOpenAsset?.(made)
    }} />}
  </> : null
  const editLabel = traits.mannequin ? '모형 맞추기' : scene && traits.sceneModel ? '3D 모델 편집' : '직접 고치기'
  // Another game has its own copy, so the picked game decides whether this version went out.
  const sendGame = useSendGame(root, assetId, canTargetWithoutProfile(graph.kind))
  const otherGame = copiedPerGame(graph.kind) && sendGame.others && sendGame.gameId !== sendGame.own ? sendGame.gameId : null
  const sentHere = (version: number | null | undefined): boolean => otherGame ? !!game?.sentTo?.includes(otherGame) : !!version
  const tileFinish = kind === 'tileset' && (stage.def.id === TILESET_FINISH_STAGE || stage.def.id === MATERIAL_FINISH_STAGE)
  const savedTileset = tileFinish && traits.exportStage &&
    stage.draft && !isLatest && !graph.pngOnly && !legacyTileset && stage.state !== 'upstream-changed' ? latest : null
  const gamePicker = copiedPerGame(graph.kind) && graph.kind !== 'effect' && (sendable || savedTileset) && !graph.pngOnly && sendGame.others ? <>
    {sendGame.picker(p.busy, () => setSendError(null))}
    {graph.kind === 'door' && otherGame && <p className="hint">받는 게임에 벽 세트가 없으면 함께 보냅니다.</p>}
  </> : null
  // 흠 14: a refused send is said as an error on the send card, not in the line under the title.
  const [sendError, setSendError] = useState<{ version: number; text: string } | null>(null)
  const sendToGame = async (selected = sendable): Promise<void> => {
    if (graph.pngOnly && selected) {
      await once(async () => {
        const r = await window.aixelExport.savePng({ root, assetId }, selected.version)
        setSendError(r.ok ? null : { version: selected.version, text: `PNG를 내보내지 못했습니다. ${r.error}` })
        if (r.ok && r.saved) p.setMessage('PNG를 저장했습니다.')
      })
      return
    }
    if (navigation?.asset) return navigation.asset.onSend()
    if (!selected) return
    if (graph.kind === 'effect') {
      setEffectSend(selected.version)
      return
    }
    if (stage.def.id === '05-prop' && stage.def.inputs.includes('04-layers')) {
      setLayeredSend(selected.version)
      return
    }
    await once(async () => {
      const r = await window.aixelExport.sendToGame({ root, assetId }, selected.version, copiedPerGame(graph.kind) ? sendGame.gameId : undefined)
      setSendError(r.ok ? null : { version: selected.version, text: `게임에 보내지 못했습니다. ${r.error}` })
      if (r.ok) {
        if (copiedPerGame(graph.kind)) {
          rememberSentGame(root, assetId, sendGame.gameId)
          readGameAgain()
        }
        p.setMessage(r.message)
        p.onGraphChanged()
      }
    })
  }
  const savedSendWhy = stage.heldWhy ?? stage.sendWhy ?? gameError ?? (game ? null : '내보내기 상태를 읽는 중입니다…')
  const sendSaved = savedTileset && !sentHere(savedTileset.exportVersion) && <button type="button" className={p.classic ? 'btn' : 'ws-btn'}
    disabled={p.busy || going || waiting || !!savedSendWhy} title={savedSendWhy ?? '지금 작업본은 그대로 두고 확정한 판만 보냅니다.'}
    onClick={() => void sendToGame(savedTileset)}>확정한 {savedTileset.version}판 보내기</button>
  const choose = async (inputStageId: string, choice: 'keep' | 'restart', selection?: PictureSetPick): Promise<void> => {
    p.setBusy(true)
    try {
      p.applyStage(await window.aixelStages.chooseUpstream(target, inputStageId, choice, selection), stage.def.id)
    } finally {
      p.setBusy(false)
    }
  }
  // M6a: values typed in the kind panel, or picked on the picture, go in as one edit on the draft the person sees.
  const finish = useFinishEditing({ stage, target, size, busy: p.busy, setBusy: p.setBusy, onSaved: (r) => p.applyStage(r, stage.def.id), onSettled: (saved) => {
    if (!saved.draft || saved.kindPanel?.firstRun || !KIND_JUDGED_STAGES.includes(saved.def.id)) return
    checks.checkSaved(saved.draft.documentHash)
  } })
  const { edit: finishEditing, picking, pickedCells, pickOnPicture } = finish
  const itemAnchor = useItemAnchor(target, !p.classic && stage.kindPanel?.panel === 'item',
    stage.kindPanel?.lastFinishEditId ?? null)
  const editTile = async (job: (hash: string) => Promise<StageResult>): Promise<void> => {
    if (!stage.draft || rigBusyWhy) return
    p.setBusy(true)
    try {
      p.applyStage(await job(stage.draft.documentHash), stage.def.id)
    } finally {
      p.setBusy(false)
    }
  }
  const pickCandidate = async (id: string, automatic?: boolean): Promise<void> => {
    p.applyStage(await window.aixelStages.pickCandidate(target, id, automatic), stage.def.id)
  }

  // ── 글 ──
  const codexStopped = !going && !waiting && stopped?.state === 'failed' && stopped.failure?.codexIssue ? stopped : null
  const reconnecting = reconnectingWords(run)
  const chip = reconnecting ? { text: reconnecting, tone: 'work' as const }
    : codexStopped ? { text: runEndWords('failed', codexStopped), tone: 'blocked' as const }
    : stageChip(stage, run, stages, runs)
  const shownTitle = titleLine(situation)
  const notice = designNotice(stage, runs)
  const generationNotice = stage.def.candidates ? undefined : generationMessage(run ?? stopped)
  // A second AI that couldn't start has no card. Keep that message alongside the first AI's result.
  const stageMessage = notice && p.message && p.message === designStart
    ? batch.length ? notice : `${notice} / ${p.message}`
    : p.message ?? notice
  const stageNote = generationNotice ? withGenerationNotice(p.message ?? stage.heldWhy, generationNotice) : stage.heldWhy
  const shownMessage = stageNote ?? messageLine(situation, stageMessage ?? null, runs)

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
  const bodyNames = bodyPartNames(stage.body)
  const partName = partRun ? partLabel(partRun.part, bodyNames) : ''
  const manyParts = !!partResult && partResult.pictures.length > 1
  const partCells = partResult ? partResult.pictures.reduce((sum, { cells }) => sum + cells.length, 0) : 0
  // Include app-generated joints in the comparison.
  const joints = showsJointComparison(waiting, result, !!partResult) && result?.jointComparison
    ? { ...result.jointComparison, moved: movedJoints(result.jointComparison.before, result.jointComparison.after) } : null
  const jointsText = joints ? `관절 ${joints.after.bones.length}개${joints.before?.bones.length ? ` · 바뀐 관절 ${joints.moved.size}개` : ''}` : null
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
  const draftChanges = jointEditWords(draftMoves) || partDraftWords || stage.draft?.cutChanges
  const cutChanges = compare?.kind === 'version' ? compareVersionRow?.cutChanges : stage.draft?.cutChanges
  const noDifference = cutChanges !== undefined ? !cutChanges : !comparedEdits && nothingToCompare(traits.character && !traits.paint && !scene, diff?.length, shownRig, comparedRig)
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
  const splitOnly = stripShown && !(mapped && directionStage) || scenePlayer || upstreamShown
  const hasPair = (!stage.def.candidates || reviewEdit) && !picking && (stripShown
    ? !!comparedPictures && (waiting || !sameVersion)
    : scenePlayer ? !!comparedScene : inReview || upstreamShown || ordinaryPair)
  const mode = compareMode === '1x' && (!pixel02 || splitOnly) || compareMode === 'wipe' && splitOnly ? 'split' : compareMode
  // A run waiting to be judged and a changed earlier stage are comparisons by nature; the rest wait to be asked for.
  const pairOptional = !inReview && !upstreamShown && !(waiting && stripShown)
  const pairWanted = (!mapped || !compareOff) && (!pairOptional || compareOn || compareWith !== null)
  const sameDraft = sameAsLatest && compare?.kind === 'version' && compare.version === latest?.version
  const versionComparison = hasPair && pairWanted && !painting && !upstreamShown && !cleanupReview
    && (stripShown || scenePlayer || pairOptional && !sameDraft) ? compare : null
  const singleModel = !upstreamShown && !inReview && !picking && !painting
    && (!ordinaryPair || !pairWanted || sameDraft && pairOptional) ? stage.model : undefined
  const singleOverlay = singleModel && modelGuide ? () => (
    <img className="px pic-model-guide" src={singleModel.guide} alt="" draggable={false} style={{ opacity: modelOpacity / 100 }} />
  ) : shownOverlay
  const singleSource = singleModel?.picture ?? finishedShown
  // 마무리 미리보기만 바꾸면 같은 두 판의 다른 칸을 다시 표시한다.
  useEffect(() => setShowDiff(false), [comparePreview, shownPreview, pairWanted, compareLabel, stage.def.id])
  const canMarkDiff = ordinaryPair && !sameDraft && !inReview && !upstreamShown && !splitOnly &&
    !stage.partGuide && !!diff && (cutChanges === undefined || diff.length > 0) && !(pixel02 && compare?.kind === 'input' && startedFrom?.stageId === '01-design')
  const diffMark: Mark | null = canMarkDiff && diff.length && pairWanted && showDiff ? {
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
    mapped && !pairWanted
      ? <Single src={props.after} label={props.afterLabel} marks={reviewMarks ? props.marks : []}
          backdrop={backdrop} paint={null} overlay={props.afterOverlay} />
      : <PicturePair {...props} marks={!mapped || reviewMarks ? props.marks : []}
          mode={mode} opacity={opacity} backdrop={backdrop} />
  )
  const align01 = (sourceStageId: string | undefined, pixel: string | null): string | null => (
    pixel02 && sourceStageId === '01-design' && stage.kindPanel?.panel !== 'tileset' ? pixel : null
  )
  const reviewInput = scriptWaiting ? run?.inputs?.find((i) => i.stageId === inputStage?.def.id) : undefined
  const reviewInputPreview = inputStage?.versions.find((v) => v.version === reviewInput?.version)?.preview
  const reviewDesign = !!reviewInputPreview && !!align01(reviewInput?.stageId, result?.afterPreview ?? null)
    && (run?.task.kind === 'stage' || (run?.task.kind === 'redo' && run.task.redo.kind === 'restart'))
  const reviewDesignLabel = refText(reviewInput, labels) ?? '입력 그림'
  const showReviewDesign = mapped ? reviewDesignRun === run?.runId : compareWith?.kind === 'input'
  const reviewDraftLabel = '지금 작업본'
  const reviewTarget = reviewDesign && stage.draft
    ? (showReviewDesign ? reviewDesignLabel : reviewDraftLabel)
    : canvasWords.beforeReview
  const renderScene = (workspace?: StageWorkspaceProps): React.JSX.Element => {
    const makeFrom = (version: StageVersionRow | null, why: string | null, secondary = false) => (traits.sceneRender || (workspace && sceneRenderStage)) ? {
      why,
      secondary,
      onMake: (set: SceneSetView, cut: SceneCutKey) => {
        if (version) p.onCreateFromRender({ version: { assetId, stageId: stage.def.id, version: version.version, hash: version.documentHash }, set, cut })
      }
    } : undefined
    const makeWhy = latest && (sameAsLatest || !stage.draft) ? null : `${next}판 확정 필요`
    return (
      <ScenePlayer key={workspace ? stage.def.id : undefined} workspace={workspace} target={target} version={stage.draft && !(workspace && sameAsLatest) ? null : latest?.version ?? null}
        readKey={stage.draft?.documentHash ?? latest?.documentHash ?? 'none'}
        label={stage.draft && !sameAsLatest ? '작업본 · 확정 전' : latest ? `${latest.version}판 확정` : '작업본 없음'}
        open={chosen ? { checkId: chosen.check.id, marks: checkMarks } : null} backdrop={backdrop}
        make={makeFrom(latest, makeWhy)} comparison={!workspace && comparedScene && pairWanted ? {
          version: comparedScene.version, readKey: comparedScene.documentHash, label: `${comparedScene.version}판 · 비교 중`,
          make: makeFrom(comparedScene, null, true), opacity: overlayOpacity
        } : undefined} />
    )
  }
  const archive = mapped ? stage.versions.find(({ version }) => version === canvasVersion) : undefined
  const currentCompare = (next: CompareMode | null): void => {
    setCompareOff(next === null)
    setCompareOn(next !== null)
    if (next !== null) {
      setCompareMode(next)
      setCanvasVersion(null)
    }
  }
  const pastRuns = runs.filter((entry) => entry.target.stageId === stage.def.id && isEnded(entry)
    && entry.task?.kind !== 'motionDraft' && entry.task?.kind !== 'motionSketch' && entry.task?.kind !== 'check'
    && entry.runId !== run?.runId && entry.runId !== stopped?.runId && !batch.some(({ runId }) => runId === entry.runId))
  const canvasBar: CanvasBarProps = {
    controls: (directionsWorkspace || inspect && going) && onEditor ? <button className="ws-btn" type="button"
      disabled={!!archive || p.busy || editWhy !== null} title={archive ? '작업본으로 돌아가기 먼저' : editWhy ?? undefined}
      onClick={onEditor}>{editLabel}</button> : undefined,
    comparison: {
      mode: pairWanted && hasPair && !archive ? mode : null, available: hasPair && !archive,
      diff: canMarkDiff ? { count: diff.length, on: showDiff, toggle: () => setShowDiff(!showDiff) } : undefined,
      setMode: currentCompare, splitOnly, shortcut: stage.def.id === '01-design' || stage.def.id === '04-touch',
      target: inReview ? reviewTarget : compare ? compareLabel : canvasWords.noTarget,
      targets: inReview ? reviewDesign && stage.draft && run ? [
        { id: 'draft', label: reviewDraftLabel, on: !showReviewDesign, run: () => { setCompareOff(false); setReviewDesignRun(null) } },
        { id: 'input', label: reviewDesignLabel, on: showReviewDesign, run: () => { setCompareOff(false); setReviewDesignRun(run.runId) } }
      ] : undefined : [
        ...(compareInput ? [{ id: 'input', label: refText(compareInput, labels) ?? '입력 그림',
          on: compare?.kind === 'input', run: () => { setCompareOff(false); setCompareWith({ kind: 'input' }) } }] : []),
        ...[...stage.versions].reverse().map(({ version }) => ({
          id: String(version), label: `${version}판`, on: compare?.kind === 'version' && compare.version === version,
          run: () => { setCompareOff(false); setCompareWith({ kind: 'version', version }) }
        }))
      ],
      options: <><button className="ws-btn" type="button" disabled={!hasPair || !!archive} aria-pressed={pairWanted && mode === 'split'} onClick={() => currentCompare('split')}>나란히</button>
        {pixel02 && <button className="ws-btn" type="button" disabled={!hasPair || !!archive} aria-pressed={pairWanted && mode === '1x'} onClick={() => currentCompare('1x')}>1배로 보기</button>}
        <OpacityControl value={opacity} onChange={setOpacity} visible={pairWanted && mode === 'overlay'} /></>
    },
    versions: {
      label: archive ? `${archive.version}판` : stage.draft ? canvasWords.draft : latest ? `${latest.version}판` : canvasWords.draft,
      items: [
        { id: 'draft', label: canvasWords.draft, on: !archive, run: () => setCanvasVersion(null) },
        ...[...stage.versions].reverse().map(({ version, preview }) => ({
          id: String(version), label: `${version}판`, on: version === canvasVersion,
          disabledWhy: preview ? null : '이 판의 그림 없음', run: () => setCanvasVersion(version)
        }))
      ],
      pastRuns: <PastRuns runs={pastRuns} inCanvasBar />
    },
    displays: [
      ...(inReview || chosen ? [{ id: 'marks', label: canvasWords.review, on: reviewMarks, run: () => setReviewMarks(!reviewMarks) }] : []),
      ...(singleModel ? [{ id: 'guide', label: canvasWords.model, on: modelGuide, run: () => setModelGuide(!modelGuide) }] : [])
    ]
  }
  const openDirectionRequest = (direction?: Direction): void => {
    if (direction) setChosenDirections([direction])
    directionRequest.current?.querySelector('details')?.setAttribute('open', '')
    directionRequest.current?.scrollIntoView({ block: 'nearest' })
    directionRequest.current?.focus({ preventScroll: true })
  }
  const directionDrawWhy = p.busy ? '작업 중' : going || waiting ? '실행 중' : stage.heldWhy ?? stage.redoWhy
  const pendingDirections = waiting && result?.directionPictures ? result.directionPictures : null
  const baseInput = requestBase && inputStage && pickedVersion !== undefined
    ? inputPreview(stages, stage.def.id, inputStage.def.id, pickedVersion) : null
  const initialDirections: DirectionPicture[] = requestBase && baseInput ? [{ direction: requestBase, kind: 'base', preview: baseInput, inputVersion: pickedVersion }] : []
  const displayedDirections = archive?.directionPictures ?? pendingDirections ?? shownDirections ?? initialDirections
  const directionBase = displayedDirections.find(({ kind }) => kind === 'base')?.direction ?? requestBase
  const directionCompare = !archive && pairWanted ? pendingDirections ? shownDirections ?? comparedPictures ?? initialDirections
    : !sameVersion ? shownCompared : null : null
  const directionSlots = mapped && directionStage && directionBase
    ? directionPictureOrder(directionSet, directionBase, [...displayedDirections, ...(directionCompare ?? [])]) : undefined
  const directionVersion = directionStage
    ? archive?.version ?? (!pendingDirections && (!stage.draft || sameAsLatest) ? latest?.version : undefined)
    : undefined
  const picture = (() => {
    if (directionSlots && !painting && !picking && (archive || pendingDirections || !upstreamShown)) {
      return <DirectionStrip pictures={displayedDirections} slots={directionSlots} backdrop={backdrop}
        label={archive ? `${archive.version}판 · 방향마다` : pendingDirections ? '받으면' : stage.draft ? '작업본 · 방향마다' : latest ? `${latest.version}판 · 방향마다` : '방향마다'}
        version={directionVersion ? `${directionVersion}판` : undefined}
        compare={directionCompare?.length ? { pictures: directionCompare, label: pendingDirections && shownDirections ? '지금 그림' : compareRowLabel } : null}
        wipe={mode === 'wipe'} opacity={overlayOpacity} draw={!archive && !pendingDirections ? { run: openDirectionRequest, why: directionDrawWhy, base: directionBase } : undefined}
        marks={!archive && chosen?.check.frameId ? { frameId: chosen.check.frameId, marks: checkMarks } : null} />
    }
    if (archive) return <Single src={archive.preview} label={`${archive.version}판`} marks={[]} backdrop={backdrop} paint={null} />

    if (stage.def.candidates && !reviewEdit) {
      return <Candidates stage={stage} redos={designRedos} backdrop={backdrop} onPick={(id) => void pickCandidate(id)} disabled={p.busy || kindDesign.why !== null} />
    }
    if ((paintRefine || paintDesign) && reviewEdit && result?.afterPreview) {
      return pair({ before: result.beforePreview, after: result.afterPreview, beforeLabel: 'AI가 받은 그림',
        afterLabel: 'AI가 다시 그린 그림', marks: [] })
    }
    if (waiting && result?.directionPictures) {
      return <DirectionStrip pictures={result.directionPictures} label="받으면" backdrop={backdrop}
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
      const marks = partRunMarks(partRun.cells, PART_MARKS)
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
      // M26 C 리뷰 1: an existing draft is what accepting replaces, so it is the left picture unless 01 is picked.
      const draftPreview = stateCell ? result.beforePreview : reviewDesign && showReviewDesign ? null : stage.draft?.preview
      const before = draftPreview ?? reviewInputPreview ?? result.beforePreview ?? null
      const beforeLabel = draftPreview ? reviewDraftLabel : scriptWaiting ? reviewDesignLabel : 'AI가 받은 그림'
      const afterLabel = scriptWaiting ? '스크립트 결과' :
        picksMissing > 0 ? `받으면 · 고르기 전인 픽셀 ${picksMissing}개는 내 것` : '받으면'
      return pair({ before, after: merged, beforeLabel, afterLabel, marks: chosenCleanup ? checkMarks : resultMarks, marksAboveCompare: !!chosenCleanup,
        pixelPlacement: !draftPreview && reviewInputPreview ? align01(reviewInput?.stageId, result.afterPreview) : null })
    }
    if (upstreamShown && internalUpstream) {
      const c = internalUpstream
      const used = c.pictures?.used ?? inputPreview(stages, stage.def.id, c.stageId, c.used.version)
      const fresh = c.pictures?.latest ?? inputPreview(stages, stage.def.id, c.stageId, c.latest.version)
      const name = p.labels.get(c.stageId) ?? c.stageId
      const frames = c.frameDiff
      const marks = frames ? frames.cuts.flatMap((cut) => {
        const { frameIds, width, height } = frames.sheet
        if (cut > frameIds.length) return []
        const cell = sheetCell(frames.sheet, frameIds[cut - 1], { x: 0, y: 0 })!
        return [{ key: `cut${cut}`, cell, width, height, label: null, strong: false }]
      }) : c.changedCells.slice(0, 40).map((cell, i) => ({ key: `u${i}`, cell, label: null, strong: false }))
      return pair({
        before: used, after: fresh, beforeLabel: `쓴 판 · ${name} ${c.used.version}판`,
        afterLabel: `새 판 · ${name} ${c.latest.version}판`, marks,
        caption: c.resized && !traits.paint && !scene ? '그림 크기가 달라 나란히 비교' : null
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
    if (sceneRenderStage) return renderScene()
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
        pixelPlacement: compare?.kind === 'input' ? align01(compareInput?.stageId,
          stage.draft?.startPreview ?? (compareInput !== startedFrom ? latest?.preview ?? shownPreview : shownPreview)) : null,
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
      const cuts = c.frameDiff?.cuts ?? []
      const changed = cuts.length ? ` · ${cuts.slice(0, 6).join('·')}컷${cuts.length > 6 ? ` 외 ${cuts.length - 6}컷` : ''}` : ''
      return traits.paint || scene
        ? `${name} ${c.used.version}판과 새 ${c.latest.version}판 비교`
        : c.note ?? (c.resized ? `${name} ${c.used.version}판과 ${c.latest.version}판은 크기가 다름(${c.resized.from.width}×${c.resized.from.height} → ${c.resized.to.width}×${c.resized.to.height})`
          : `${name} ${c.used.version}판과 ${c.latest.version}판이 다른 칸 ${upstreamCellCount(c)}개${changed}`) + (times ? ` · ${times}` : '')
    }
    if (stage.def.candidates && !reviewEdit) {
      const list = stage.design?.candidates ?? []
      const first = list.filter((c) => !c.fromCandidate && !(c.runId && designRedos.has(c.runId))).length
      return list.length ? `시안 ${list.length}장 · 첫 요청 ${first}장${list.length - first ? `, 다시 요청 ${list.length - first}장` : ''}` : ''
    }
    if (painting) return `칠한 곳 ${form.painted.length}칸`
    if (waiting && result?.directionPictures) return directionSummary(result.directionPictures)
    if (waiting && result && scene) return `AI가 바꾼 장면 값 ${sceneDetail(result)?.values.length ?? 0}개`
    if (partRun) return manyParts
      ? `바뀐 픽셀 ${partCells.toLocaleString()} · ${partName} ${partRun.cells.length.toLocaleString()}`
      : `AI가 바꾼 픽셀 ${partRun.cells.length.toLocaleString()}개 · ${partName}만 따로 그림`
    if (waiting && result && jointsText) return result.rig?.blocked ? `${jointsText} · 픽셀만 받을 수 있음` : jointsText
    if (cleanupResult?.cleaned && cleanup.length === 0) {
      return cleanedWords(cleanupResult.cleaned, cleanupResult.cleanupReview?.plan.source.from === 'draft') ?? ''
    }
    if (waiting && result) return paintDesign && reviewEdit ? '배경 겹 비교' : scriptWaiting || paintRefine ? '' : `AI가 받은 작업본과 다른 칸 ${result.aiCells.length + result.overlaps.length}개`
    if (going && run?.task.kind === 'redo' && run.task.redo.kind === 'painted') return `칠한 픽셀 ${run.task.redo.cells.length}개 요청`
    if (stripShown && stage.directionPictures) return directionSummary(stage.directionPictures)
    if (compare && cutChanges) return `${compareLabel.replace(/^이전 판 · /, '')} 대비 · ${cutChanges}`
    const count = cellCount
    if (comparedEdits && !count) return comparedEdits
    if (partDraftWords && !count && noDifference) return `작업본 부위 편집 · ${partDraftWords}`
    if (diff && compare && count !== undefined) {
      if (tileFinish && compare.kind === 'version') {
        return `${compare.version}판과 미리보기만 비교 · 다른 칸 ${count.toLocaleString()}개`
      }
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
  const poseHint = poseTime && <p className="hint">{poseTime}</p>
  const quickPoses = poseStage && (
    <section className="card">
      <h3>빨리 보기</h3>
      <p className="hint">앱이 아이콘을 돌려 바로 만듭니다. 날과 외곽선이 끊길 수 있습니다.</p>
      <button type="button" className="btn btn-sm" disabled={p.busy || quickPosesWhy !== null}
        onClick={() => void send(firstRun ? { kind: 'stage' } : { kind: 'redo', redo: { kind: 'restart', reason: null } })}>빨리 보기</button>
      {quickPosesWhy && <p className="hint hint-warn">{quickPosesWhy}</p>}
    </section>
  )
  const directionPick = directionStage ? (
    <fieldset>
      <legend>그릴 방향</legend>
      {directionPack && <label><input type="checkbox" checked={directionPack.omit} onChange={directionPack.toggle} />
        방향 모형에서 등 짐 빼기 (등딱지가 있으면 그대로 두세요)</label>}
      {p.graph.directionSet === 'quarter' && requestBase === 'se' && (firstRun || restartBase) &&
        <p className="hint">좌우가 같다면 오른쪽 위만 그려도 됩니다. 왼쪽은 오른쪽 그림을 뒤집어 씁니다.</p>}
      <p className="hint">{p.graph.directionSet === 'quarter' ? '쿼터뷰' : '탑다운'}</p>
      {(mapped && requestBase ? [[requestBase, ...directionAllowed.filter((name) => name !== requestBase)]]
        : DIRECTION_CHOICES.map((group) => group.filter((name) => directionAllowed.includes(name))).filter((group) => group.length)).map((group, i) => (
        <div key={i}>
          {group.map((name) => (
            <label key={name}>
              <input type="checkbox" disabled={name === requestBase} checked={directions.includes(name)} onChange={(event) => setChosenDirections(event.currentTarget.checked
                ? [...directions, name] : directions.filter((item) => item !== name))} />
              {RIG_DIRECTION_WORDS[name]}{name === requestBase ? ' · 기준' : ''}{' '}
            </label>
          ))}
        </div>
      ))}
    </fieldset>
  ) : null
  const importSet = async (folder: boolean): Promise<void> => {
    if (stage.draft && !window.confirm('작업본의 그림을 바꿀까요?')) return
    const path = await window.aixelStageSetup.choosePictureSet(folder)
    if (!path) return
    setImportingSet(true)
    p.setBusy(true)
    try {
      const result = await window.aixelStageSetup.importPictureSet({ root, path, name: p.assetName, kind: KIND_CARDS.find(({ id }) => id === graph.kind)?.id ?? 'character', assetId })
      if (!result.ok) return p.setMessage(result.error)
      p.onGraphChanged()
    } finally {
      setImportingSet(false)
      p.setBusy(false)
    }
  }

  const confirmWords = confirmText(situation, confirmOffWords(stage.checksOff))

  // ── 할 일의 다음 행동 (U2: 3, 27, 30) ──
  // The one thing to press now goes to the top of 「할 일」. When it is 확정, the confirm card below is hidden so the
  // button is not there twice; otherwise the card's button is a plain one and the orange button is the next action.
  // A 몸 틀 draft or a recheck shows its own line on its card; 「할 일」 keeps what it said, so nothing moves.
  const selectedWorkerScope = workerScope(worker)
  const jointScope = workerScope({ type: 'cli', choice: pickedWorker.choice })
  const workerLine = worker.type === 'cli'
    ? <WorkerLine text={`${selectedWorkerScope}`} fields={<RunChoiceFields pick={pickedWorker} />} />
    : null
  const sceneLeft = scene ? [SCENE_STAGES.model, SCENE_STAGES.materials, SCENE_STAGES.camera, SCENE_STAGES.render]
    .slice([SCENE_STAGES.model, SCENE_STAGES.materials, SCENE_STAGES.camera, SCENE_STAGES.render].indexOf(stage.def.id as typeof SCENE_STAGES.model))
    .filter((id) => {
      const item = stages.find((s) => s.def.id === id)
      return item && !(item.state === 'confirmed' && (item.def.id !== stage.def.id || isLatest))
    }) : []
  const runWhat = (r: RunView): string => stage.def.candidates ? '시안 만드는 중' : r.worker.type === 'app' ? `${stage.def.label} 실행 중`
    : aiJoints ? 'AI가 관절을 놓는 중' : `${workerLabel(r.worker)} 작업 중`
  // M20 5: the run taken as an underlay this visit; 「할 일」 then leads to the editor to paint over it.
  const underlaid = underlayRun && !run ? runs.find((item) => item.runId === underlayRun && item.state === 'done' && item.decision === 'accepted') ?? null : null
  const step = nextStep(situation, { result, resultError, jointsRun, renderEmpty: sceneRender.empty, underlaid, canEdit: !!onEditor, hasMotion, rigChain, rigChainAsked: rigChainAsked(root, assetId), oldMotions: motionState.old })
  const { following } = situation
  const activeDirectionRun = navigation?.todo?.run
  const runningDirection = activeDirectionRun?.state === 'running' || activeDirectionRun?.state === 'queued'
  const directionRequestCommand: WorkspaceCommand = {
    id: 'directions-request', label: firstRun ? '방향 그리기' : '방향 다시 그리기',
    disabledWhy: directionDrawWhy, run: () => openDirectionRequest()
  }
  const reasonBox = stage.confirmReason ? (
    <section className="card">
      <label htmlFor="confirm-reason">검사 결과를 보고 확정하는 까닭</label>
      <p className="hint">{stage.confirmReason.text}</p>
      <textarea id="confirm-reason" className="input textarea textarea-sm" maxLength={CONFIRM_REASON_LIMIT} value={confirmReason}
        onChange={(event) => setConfirmReason(event.target.value)} />
    </section>
  ) : null
  const directionConfirmWhy = stage.confirmWhy ?? (stage.confirmReason && !confirmReason.trim() ? '확정 까닭 필요' : null)
  const directionReview = rig.directionReviewCommand
  const exportBase = stages.find(({ def }) => def.id === graph.exportStage)
  const directionRow = stages.find(({ def }) => def.id === DIRECTIONS_STAGE)
  const takeBlocked = result?.rig?.blocked ?? (result?.finish && !result.finish.takeable ? result.finish.why : null)
  const directionCommands = (): {
    next: WorkspaceCommand | null
    secondary: NonNullable<CharacterNavigation['todo']>['secondary']
  } => {
    const secondary: [WorkspaceCommand] | [] = directionReview ? [directionReview] : []
    if (inspect && going && run) return { next: { id: 'stop', label: mapWords.stop,
      disabledWhy: run.stopping ? '멈추는 중…' : null, run: () => void cancel() }, secondary: [] }
    if (!inspect && runningDirection) return { next: { id: 'stop', label: mapWords.stop,
      disabledWhy: activeDirectionRun.stopping ? '멈추는 중…' : null,
      run: () => void window.aixelRuns.cancelRun(activeDirectionRun.runId).then((r) => { if (!r.ok) p.setMessage(r.error) }) }, secondary: [] }
    if (archive) return { next: { id: 'back', label: '작업본으로 돌아가기', run: () => setCanvasVersion(null) }, secondary: [] }
    const reject: WorkspaceCommand = { id: 'discard-direction', label: '버리기',
      disabledWhy: p.busy ? '처리 중' : null, run: () => void discard() }
    if (waiting && run) return { next: {
      id: 'take-direction', label: takeBlocked ? '픽셀만 받기' : '받기', pending: !result && !resultError || p.busy || picksMissing > 0,
      disabledWhy: resultError ? '결과 읽기 실패' : !result ? '결과 읽는 중' : takeBlocked && !result.aiCells.length && !result.overlaps.length
        ? '받을 픽셀 없음 · 버리기 → 다시 실행' : picksMissing ? `겹친 픽셀 ${picksMissing}개 선택 필요` : null,
      run: () => void accept(!!takeBlocked)
    }, secondary: step?.kind === 'review' && step.plain && result?.canTakeUnderlay ? [{
      id: 'underlay', label: '밑바탕으로 받기', disabledWhy: p.busy ? '처리 중' : null, run: () => void takeUnderlay()
    }, reject] : [reject] }
    if (upstreamShown) return { next: null, secondary: [] }
    if (stage.draft && !sameAsLatest && (step?.kind === 'confirm' || stage.blocked > 0 || stage.confirmReason)) return {
      next: { id: 'confirm-direction', label: confirmLabel(stage, next), pending: p.busy,
        disabledWhy: directionConfirmWhy, run: () => void confirm() },
      secondary: directionStage ? [...secondary, directionRequestCommand] : secondary
    }
    if (stage.state === 'confirmed' && p.onSend && exportBase?.versions.length) {
      const onSend = p.onSend
      const left = navigation?.basis?.next
      return {
        next: left && left.id !== 'send' ? left : { id: 'send', label: '게임에 보내기', disabledWhy: mapped ? null : exportBase.sendWhy ?? null, run: () => onSend() },
        secondary: directionStage ? [...secondary, directionRequestCommand] : secondary
      }
    }
    if (directionStage && stage.redoWhy === DIRECTIONS_MODEL_WHY && navigation?.basis) {
      const fit = { id: 'blocks', label: '모형 맞추기', run: navigation.basis.refit }
      return navigation.basis.confirmModel ? { next: navigation.basis.confirmModel, secondary: [fit, ...secondary] } : { next: fit, secondary }
    }
    if (directionStage) return { next: directionRequestCommand, secondary }
    if (step?.kind === 'first-run') return { next: { id: 'direction-parts-run', label: '부위 만들기',
      disabledWhy: p.busy ? '처리 중' : sendWhy, run: () => void send() }, secondary }
    return { next: null, secondary }
  }
  const inPlace = inspect || directionsWorkspace && (waiting || going || upstreamShown || stopped?.state === 'failed')
  const directionTodo = directionsWorkspace || inspect && (going || waiting || archive) ? directionCommands() : null
  const left = navigation?.basis
  const modelAction = directionTodo?.next
  const recommendation = stage.redoWhy === DIRECTIONS_MODEL_WHY && (modelAction?.id === 'confirm-model' || modelAction?.id === 'blocks')
    ? { label: modelAction.label, reason: '방향마다 몸의 비율을 맞추려면 모형이 필요합니다.' }
    : left?.reason && directionTodo && directionTodo.next === left.next ? { label: left.next.label, reason: left.reason } : undefined
  const purpose = stagePurpose(traits, stage.def.id, step?.kind === 'underlay')
  // The words and buttons of the step; which step it is (and whether its button is orange) comes from nextStep.
  const nextNode = ((): React.ReactNode => {
    if (directionTodo && (directionTodo.next || step?.kind === 'confirmed')) return null
    switch (step?.kind) {
      case 'running': {
        const { run } = step
        const queued = run.state === 'queued'
        return (
          <NextAction chip={{ text: queued ? '실행 기다림' : '작업 중', tone: queued ? 'wait' : 'work' }} title={queued ? '실행 대기 중' : reconnectingWords(run) ?? runWhat(run)}
            time={queued ? null : elapsedText(run.startedAt, now)}
            text={`실행 ${run.number} · ${workerScope(run.worker)}${queued ? ` · ${queueWaitText(run.ahead)}` : ''}`}>
            <button type="button" className="btn" disabled={run.stopping} onClick={() => void cancel()}>{run.stopping ? '멈추는 중…' : '실행 취소'}</button>
          </NextAction>
        )
      }
      case 'review': {
        const { plain } = step
        return (
          <NextAction chip={{ text: '확인 필요', tone: 'wait' }} title={cleanupReview ? '정리 미리보기가 나왔습니다' : scriptWaiting ? '스크립트 결과가 나왔습니다' : partRun ? 'AI가 부위를 다시 그렸습니다' : joints ? 'AI가 관절을 놓았습니다' : 'AI 결과가 나왔습니다'}
            text={cleanupReview && painting ? '미리보기로 돌아가기 · 처음부터 다시'
              : picksMissing > 0 ? `겹친 픽셀 ${picksMissing}개 선택 필요`
              : partRun ? '부위별로 가려진 칸 표시'
              : joints ? '주황 관절 · 빈 점은 옮기기 전 위치' : undefined}>
            {plain && result?.canTakeUnderlay ? (
              // M20 5: the three ways a result can go, side by side with what each does.
              <ul className="todo-next-choices">
                <li>
                  <button type="button" className="btn-primary" disabled={p.busy || picksMissing > 0} onClick={() => void accept(false)}>받기</button>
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
                <button type="button" className="btn-primary" disabled={p.busy || picksMissing > 0 || painting} onClick={() => void accept(false)}>받기</button>
              </div>
            ) : null}
          </NextAction>
        )
      }
      case 'upstream': return <NextAction title="앞 판 바뀜" />
      case 'pick-candidate': return <NextAction title="시안 선택 필요" />
      case 'place-joints': return (
        <NextAction>
          <div className="todo-next-buttons">
            <button type="button" className="btn-primary" disabled={jointsWhy !== null} onClick={() => void runJoints()}>AI로 관절 놓기</button>
            <button type="button" className="btn" disabled={editWhy !== null} onClick={() => onEditor?.()}>직접 놓기</button>
          </div>
          {jointsWhy ? <p className="hint hint-warn">{jointsWhy}</p> : null}
          <WorkerLine text={`${jointScope}`} fields={<RunChoiceFields pick={pickedWorker} />} />
        </NextAction>
      )
      case 'first-run': return mapped && directionStage ? null : (
        <NextAction>
          <div className="todo-next-buttons">
            <button type="button" className="btn-primary" disabled={p.busy || sendWhy !== null} onClick={() => void send()}>
              {directionStage && codexStopped ? '다시 요청' : stage.def.candidates ? '시안 받기' : '실행'}
            </button>
          </div>
          {sendWhy ? <p className="hint hint-warn">{sendWhy}</p> : null}
          {workerLine}
        </NextAction>
      )
      case 'render': return (
        <NextAction title="렌더 준비">
          <div className="todo-next-buttons">
            <button type="button" className="btn-primary" disabled={sceneRender.why !== null} onClick={sceneRender.send}>{sceneRender.label}</button>
          </div>
          {sceneRender.why ? <p className="hint hint-warn">{sceneRender.why}</p> : null}
        </NextAction>
      )
      case 'fit-model': return (
        <NextAction title="모형을 그림에 맞출 차례"
          text={step.problems.join(' ')}>
          <div className="todo-next-buttons">
            <button type="button" className={fitWhy ? 'btn' : 'btn-primary'} disabled={fitWhy !== null || p.busy} onClick={() => void aiFitModel(step.problems)}>AI로 모형 맞추기</button>
            {onEditor ? <button type="button" className={fitWhy ? 'btn-primary' : 'btn'} disabled={p.busy || editWhy !== null} onClick={onEditor}>{editLabel}</button> : null}
          </div>
          {fitWhy ? <p className="hint hint-warn">{fitWhy}</p> : null}
          {workerLine}
        </NextAction>
      )
      case 'underlay': {
        return (
          <NextAction title="밑바탕으로 받음">
          <div className="todo-next-buttons">
            <button type="button" className="btn-primary" disabled={editWhy !== null} onClick={onEditor ?? undefined}>편집기에서 따라 칠하기</button>
          </div>
          {editWhy ? <p className="hint hint-warn">{editWhy}</p> : null}
        </NextAction>
        )
      }
      case 'confirm': {
        const { justTaken } = step
        const confirmBusy = p.busy || going || stage.confirmWhyWithoutBodyRun !== undefined
        const weapon = missingRequestedWeapon(stage)
        if (weapon && stage.draft) {
          const seen = stage.draft.documentHash
          const addWeapon = () => void once(async () => p.applyStage(await window.aixelStages.setRigWeapon(target, { documentHash: seen, add: true }), stage.def.id))
          return (
            <NextAction title={`${weapon}${wordJosa(weapon, '을', '를')} 찾지 못했습니다`}
              text="무기 없이 확정하면 동작에 무기 끝이 없습니다.">
              <div className="todo-next-buttons">
                <button type="button" className="btn-primary" disabled={confirmBusy} onClick={addWeapon}>무기 관절 만들기</button>
                <button type="button" className="btn" disabled={confirmBusy} onClick={() => void confirm()}>무기 없이 확정</button>
              </div>
            </NextAction>
          )
        }
        return (
          <NextAction title={justTaken ? '작업본에 받음' : scene && !latest ? '기본값 그대로 확정해도 됩니다' : '확정할 차례입니다'}
          text={`${justTaken ? `실행 ${justTaken.number} 결과가 작업본에 들어갔습니다. ` : ''}${scene ? `${latest ? confirmWords : '바꿀 것이 있으면 편집기에서 고친 뒤 확정합니다.'}${sceneLeft.length ? ` 렌더까지 남은 확정 ${sceneLeft.length}번 · ${sceneLeft.map((id) => (p.labels.get(id) ?? id).replace(/^\d+\s*/, '')).join(', ')}` : ''}` : confirmWords}`}>
          <div className="todo-next-buttons">
            {onEditor ? <button type="button" className="btn" disabled={p.busy || editWhy !== null} onClick={onEditor}>
              {editLabel}
            </button> : null}
            {skipCleanButton}
            <button type="button" className="btn-primary" disabled={confirmBusy} onClick={() => void confirm()}>{confirmLabel(stage, next)}</button>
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
              <WorkerLine text={`${jointScope}`} fields={<RunChoiceFields pick={pickedWorker} />} />
            </>
          ) : null}
        </NextAction>
        )
      }
      case 'restart-run': return (
        <NextAction title="새 앞 판으로 다시 만들기"
          text="지금 작업본은 기록에 남습니다.">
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
        const { version: sendable, motionFirst, oldMotions } = step
        const sent = otherGame ? (sentHere(sendable.exportVersion) ? 1 : null) : step.sent
        const faces = graph.faces && p.onFaces
        if (graph.pngOnly) return (
          <NextAction title={faces ? '표정 만들기' : 'PNG 내보내기'} text={faces ? `${sendable.version}판을 평온으로 두고 움직이는 표정을 만듭니다.` : `${sendable.version}판을 PNG로 저장합니다.`}>
            {faces && <button type="button" className="btn-primary" disabled={p.busy} onClick={faces}>표정 만들기</button>}
            <button type="button" className={faces ? 'btn' : 'btn-primary'} disabled={p.busy} onClick={() => void sendToGame()}>PNG 내보내기</button>
            {sendError?.version === sendable.version && <p className="hint hint-warn" role="alert">{sendError.text}</p>}
          </NextAction>
        )
        const old = oldMotions.length > 0
        // 2판 2-3: with no confirmed motion, sending gives the game a character that only stands; motions come first.
        // W60m: motions on an older 기준 그림 come first too (the game would show them in the old colours).
        const motionButton = motionFirst ? <button type="button" className="btn-primary" onClick={p.onMotions}>동작 만들기</button>
          : old ? <button type="button" className="btn-primary" onClick={p.onMotions}>동작 화면 열기</button> : null
        const motionLine = motionFirst ? <p className="hint">확정한 동작이 아직 없습니다. 지금 보내면 서 있는 그림만 게임에 갑니다. 동작을 확정한 뒤 보내도 됩니다.</p>
          : old ? <p className="hint">{oldMotions.join(', ')}{wordJosa(oldMotions.at(-1)!, '은', '는')} {stage.def.label} 앞 판으로 만든 동작입니다. 동작 화면에서 새 기준으로 만들 수 있습니다.</p> : null
        const why = sent ? null : stage.sendWhy ? stage.sendWhy
          : gameError ? `내보내기 상태를 읽지 못했습니다(${gameError}). 위의 「다시 읽기」를 눌러 주세요.`
          : game ? null : '내보내기 상태를 읽는 중입니다…'
        return (
          <NextAction title={old ? oldMotionsText(oldMotions) : sendCardTitle(!!sent, motionFirst)}
            text={sent ? sentSuccess(graph.kind === 'background' ? 1 : 0, 0)
              : `${sendable.version}판을 게임에 보냅니다. 에셋 전체를 내보내기 폴더에 씁니다.${game?.exported ? ` 이 에셋을 ${game.exported.exportVersion + 1}번째로 보냅니다.` : ''}`}>
            {graph.kind === 'door' ? gamePicker : null}
            {!sent ? roomWarning : null}
            {sent && graph.kind !== 'effect' ? (
              // M47: 「보냄」 and 「폴더 열기」 share one row; one orange button (the next stage, when there is one).
              <SentNext root={root} assetId={assetId} gameId={graph.kind === 'door' ? otherGame : undefined} hint={false} lead={<>
                {following ? <button type="button" className="btn-primary" onClick={() => p.onStage(following.def.id)}>다음 단계로 · {following.def.label}</button> : motionButton}
                <button type="button" className="btn" disabled>보냄</button>
              </>} />
            ) : (
              <div className="todo-next-buttons">
                {following ? <button type="button" className={sent ? 'btn-primary' : 'btn'} onClick={() => p.onStage(following.def.id)}>다음 단계로 · {following.def.label}</button> : motionButton}
                {sent ? <button type="button" className="btn" disabled>보냄</button>
                  : <button type="button" className={motionFirst || old ? 'btn' : 'btn-primary'} disabled={why !== null || p.busy} onClick={() => old ? p.onSend?.(true) : void sendToGame()}>
                    {/* W65: after a send, a newer confirmed motion 판 is why this button is on again. */}
                    {game?.exported?.newer?.length ? '게임에 보내기 · 새 동작 판 포함' : '게임에 보내기'}
                  </button>}
              </div>
            )}
            {(() => {
              const line = `${lastSentText(game?.exported ?? null)}${!sent && game?.exported?.newer?.length ? ` · 새로 확정한 동작: ${game.exported.newer.join(', ')}` : ''}`
              return line ? <p className="hint last-sent" title={line}>{line}</p> : null
            })()}
            {bundle && 'blocker' in bundle && <p className="hint hint-warn">{bundle.blocker}</p>}
            {cuts && cuts.length > 1 && <p className="hint">{cuts.map(({ name, count }, i) => i ? `${name} ${count}컷` : name).join(' · ')}</p>}
            {motionLine}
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
                <p className="hint">요청 글의 {weapon}{wordJosa(weapon, '을', '를')} 그림의 손에서 찾지 못해 이 판에는 무기 관절이 없습니다.</p>
                <div className="todo-next-buttons">
                  <button type="button" className="btn" disabled={p.busy || going} onClick={() => void once(async () => p.applyStage(await window.aixelStages.setRigWeapon(target, { documentHash: seen, add: true }), stage.def.id))}>무기 관절 만들기</button>
                </div>
              </>
            ) : null}
          </NextAction>
        )
      }
      default: return null
    }
  })()
  // Keep the request form below the body-plan controls in place during a body run.
  const bodySideRun = sideRun && run?.task.kind === 'body'
  const confirmNote = step?.kind === 'render' || stage.confirmWhy === '이미 확정한 판입니다.' ? null : stage.confirmWhy
  const editInTodo = !!step?.edit || todos.groups.some(({ kind, rows: [first] }) =>
    kind === 'must' && first.stageId === stage.def.id && first.focus.kind === 'check' && first.focus.editor)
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
        <p className="hint why-slot" role="status">{importingSet ? '그림 읽는 중' : ownDraft ? pictureSetWords(stage) : '그림 없음'}</p>
      </section>
    )
    // A character's 할 일 shows the run's time and 실행 취소 (U2-2); other assets keep the run card.
    if (run && going && !bodySideRun) return directionsWorkspace || traits.character && !sideRun ? null : <RunCard run={run} scope={runScope(run)} reason={runReason(run)} log={log} now={now} onCancel={() => void cancel()} />
    if (paintRefine && waiting) return <section className="card">
      <h3>다시 그린 그림</h3>
      <div className="run-actions">
        <span className="hint">{result?.overlaps.length ? `겹친 픽셀 ${result.overlaps.length}` : editWhy}</span>
        <button type="button" className="btn btn-sm" disabled={!ownDraft} onClick={() => onEditor?.()}>2D 편집기에서 비교</button>
      </div>
    </section>
    if (run && waiting && scene && !sceneRenderStage) return (
      <SceneResultCard run={run} scope={runScope(run)} result={result} error={resultError} target={target} busy={p.busy}
        onReload={review.reload} onAccept={(detail) => void accept(false, detail)} onDiscard={() => void discard()} />
    )
    if (run && reviewEdit) {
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
          buttonsAbove={!!directionTodo || (step?.kind === 'review' && step.plain)}
        />
      )
    }
    if (sceneRenderStage && stage.state !== 'upstream-changed') return (
      <>
        {stopped?.state === 'failed' && <StoppedCard run={stopped} scope={runScope(stopped)} />}
        {sceneRender.card(step?.kind === 'render')}
      </>
    )
    if (scene && traits.sceneModel) return null
    if (scene && stage.state !== 'upstream-changed') return (
      <>
        {stopped?.state === 'failed' && <StoppedCard run={stopped} scope={runScope(stopped)} />}
        <SceneAiRequestCard target={target} readKey={stage.draft?.documentHash ?? latest?.documentHash ?? 'none'} pick={pick}
          why={p.busy ? '보내는 중입니다…' : !stage.draft ? '작업본 없음' : going || waiting ? '실행 중' : pickedWorker.why}
          onSend={(payload) => void sendSceneEdit(payload)} />
      </>
    )
    if (stage.methodScript && traits.paint) return (
      <>
        {stopped?.state === 'failed' && <StoppedCard run={stopped} scope={runScope(stopped)} />}
        {internalUpstream && <section className="card">
          <p className="hint">앞 판 바뀜</p>
          <button type="button" className="btn btn-sm" disabled={p.busy} onClick={() => void choose(internalUpstream.stageId, 'keep')}>지금 작업본 유지</button>
        </section>}
        <PaintScriptCard inputs={stage.methodScript.inputs} inputLabel={input?.label ?? '앞 단계'} busy={p.busy} submit={paintSubmit} onSend={(request, version) => void send(request, version)} />
      </>
    )
    if (stage.state === 'upstream-changed' && internalUpstream) {
      const c = internalUpstream
      const wall = stages.map(({ kindPanel }) => kindPanel?.tileSettings).find((s) => s?.kind === 'wall')
      return <UpstreamCard stage={stage} change={c} inputLabel={p.labels.get(c.stageId) ?? c.stageId} busy={p.busy}
        restartWords={stage.def.id === '04-touch' && wall?.kind === 'wall' && isBoxWall(wall.wall) ? '손질은 새 판에 옮겨지지 않습니다 · 옛 판에 남음' : undefined}
        modelBehind={traits.jointsFromModel && rigChain.includes(MANNEQUIN_STAGE)} onChoose={(choice) => void choose(c.stageId, choice)} />
    }
    // M10c: an AI request on the model draft, as 「이유만 적고 다시」. The AI changes values by name only.
    if (traits.mannequin) return (
      <>
        {stopped?.state === 'failed' ? <StoppedCard run={stopped} scope={runScope(stopped)} retry={{ card: 'AI로 모형 맞추기 요청', button: 'AI에게 보내기' }} /> : null}
        <section className="card">
          <h3>AI로 모형 맞추기 요청</h3>
          <label htmlFor="model-fit-target">맞출 곳</label>
          <textarea id="model-fit-target" className="input textarea textarea-sm" value={form.reason}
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
      <p className="hint">{editWhy}</p>
    </section>
    // M37 레이어 편집: 픽셀 AI 시작·다시 요청은 쓰지 않습니다. 앞 판 고르기, 실행, 멈춘 실행 카드는 위에서 그대로 보입니다.
    if (stage.kindPanel?.layered) return stopped?.state === 'failed' ? <StoppedCard run={stopped} scope={runScope(stopped)} /> : null
    if (cleanupStage) return stopped?.state === 'failed' ? <StoppedCard run={stopped} scope={runScope(stopped)} /> : null
    const card = firstRun ? (
      <StartCard withAgy={withAgy} stage={stage} form={form} setForm={setForm} input={runInput} pickInput={pickInput} scope={scope} before={directionPick ?? poseHint} pick={pick} why={p.busy ? '보내는 중입니다…' : sendWhy} onSend={() => void send()} sendAbove={step?.kind === 'first-run' && !(mapped && directionStage)} />
    ) : (
      <RedoCard stage={stage} worker={worker} withAgy={withAgy} form={form} setForm={setForm} input={runInput} scope={scope} before={directionPick ?? poseHint} pick={pick} why={p.busy ? '보내는 중입니다…' : sendWhy} onSend={() => void send()}
        folded={stage.state === 'confirmed' && !inspect && (!tileWorkspaceOn || p.classic)} cardRef={p.classic && stage.def.id === MATERIAL_FINISH_STAGE ? materialRedoCard : undefined} />
    )
    // M54: a tileset joined from two materials offers 경계 다듬기 above the redo card; the AI picked there runs it.
    const band = bandTask ? <section className="card">
      <h3>경계 다듬기</h3>
      <p className="hint">경계 띠만 다시 그립니다.</p>
      <p className="hint">범위: 경계 띠 · 후보 2장 · {workerLabel(worker)}</p>
      <button type="button" className="btn btn-sm" disabled={p.busy || bandWhy !== null} onClick={() => void send(bandTask)}>경계 다듬기</button>
      {bandWhy ? <p className="hint hint-warn">{bandWhy}</p> : null}
    </section> : null
    // 리뷰 7: the line names 「다시 요청」's button only when that card is the one below.
    const retry = firstRun
      ? directionStage ? { card: step?.kind === 'first-run' ? '할 일' : `${stage.def.label} 실행`, button: codexStopped && step?.kind === 'first-run' ? '다시 요청' : '실행' } : null
      : { card: '다시 요청', button: redoButtonText(worker, !!(pickedWorker.offerBoth && pickedWorker.both && stage.def.candidates), stage.def.label) }
    return (
      <>
        {stopped?.state === 'failed' ? <StoppedCard run={stopped} scope={runScope(stopped)} retry={retry} /> : null}
        {band}
        {card}
        {(p.classic || !firstRun) && quickPoses}
      </>
    )
  })()

  // The design screen's 손질 tab opens 픽셀 → 정리 → 손질 where the work is: the last of them with a draft or a version, or
  // 픽셀 (where 받기 also goes). It waits for a confirmed design; confirming applies the stage, so the tab opens at once.
  const touchStages = stages.filter(({ def }) => def.id === '02-pixel' || def.id === '03-clean' || def.id === '04-touch')
  const touchLink = kindDesignOn && touchStages.length ? {
    id: 'pixel', label: '손질', status: '', open: () => p.onStage((touchStages.findLast(({ state }) => state !== 'empty') ?? touchStages[0]).def.id),
    disabledWhy: stage.versions.length ? null : '디자인을 먼저 확정해 주세요'
  } : null

  const blocks = [...(result?.tileProtection ?? []), ...(result?.tileChecks ?? [])]
    .filter(({ ok, level, id }) => !ok && level === 'block' && id !== 'motion-pattern' && !takenPastCheck(stage.def.id, id))
  // An explicit click approves the displayed pixel result. Stop before taking any different picture.
  const propPath = ['02-pixel', '03-clean', '04-touch', PROP_FINISH_STAGE]
  const propIndex = propPath.indexOf(stage.def.id)
  const freshProp = kind === 'prop' && graph.method === 'pixel' && propIndex >= 0 &&
    !stage.heldWhy && !upstreamShown && !stage.versions.length && !stage.draft?.changedCells &&
    propPath.slice(propIndex + 1).every((id, i) => stages.some(row =>
      row.def.id === id && row.def.inputs.includes(propPath[propIndex + i]) &&
      !row.versions.length && !row.draft && !row.activeRunId))
  const takeProp = freshProp && waiting && !review.reading && !resultError && !cleanupReview &&
    run?.worker.type === 'app' && run.task.kind === 'stage' && result && !result.mineCount &&
    !result.overlaps.length && !result.pixelClashBlockedWhy && result.finish?.takeable !== false && result.afterPreview
  const confirmProp = async (row: StageView, preview: string): Promise<void> => {
    if (!row.draft || !canConfirmProp(row, preview)) {
      p.setMessage('그림과 검사 결과를 확인한 뒤 직접 확정해 주세요.')
      return
    }
    const reply = await window.aixelStages.confirmStage(target, row.draft.documentHash)
    p.applyStage(reply, row.def.id)
    if (reply.ok && onScreen.current) p.continueProp(propPath[propIndex + 1] ?? null, preview)
    const notices = reply.ok && row.def.id === PROP_FINISH_STAGE ? propNoticeText(row) : null
    if (notices) p.setMessage(notices)
  }
  const propSent = useRef(false)
  const propTaken = useRef(false)
  useEffect(() => {
    const preview = p.propPreview
    if (!preview || p.opening || p.busy || going || propTaken.current) return
    if (waiting && !resultError && (review.reading || !result)) return
    if (freshProp && !waiting && !stopped && stage.def.id === PROP_FINISH_STAGE &&
        firstRun && !sendWhy && worker.type === 'app' && !propSent.current) {
      propSent.current = true
      void send().then(ok => { if (!ok && onScreen.current) p.continueProp(null, '') })
      return
    }
    if (!waiting && !stopped && (propSent.current || stage.def.id === '03-clean')) return
    propTaken.current = true
    p.continueProp(null, '')
    if (takeProp === preview) {
      void accept(false, undefined, 'cells', row => confirmProp(row, preview))
      return
    }
    if (freshProp && stage.def.id === '04-touch' && !waiting) {
      void once(() => confirmProp(stage, preview))
      return
    }
    p.setMessage('여기서 멈췄습니다. 그림과 검사 결과를 확인해 주세요.')
  })
  const propControls = kind === 'prop' && <>
    {propIndex === 0 && takeProp && <button className="btn btn-sm" type="button" disabled={p.busy}
      onClick={() => void accept(false, undefined, 'cells', row => confirmProp(row, takeProp))}>
      그림이 그대로면 마무리까지 확정</button>}
    <span className="hint">{propCheckText(stage, waiting)}</span>
  </>

  const sentMaterial = useRef(false)
  const receivedMaterial = useRef(false)
  const [materialPhase, setMaterialPhase] = useState<'start' | 'receiving' | 'retry'>('start')
  const autoMaterial = materialPlan && p.continuingMaterial && !stopped && !stage.heldWhy && !upstreamShown
  // Confirming 픽셀 already queues 정리 in the main process.
  const startMaterial = firstRun && !sendWhy && ['02-pixel', MATERIAL_FINISH_STAGE].includes(stage.def.id)
  const receiveMaterial = reviewEdit && result && !review.reading && run?.worker.type === 'app' && run.task.kind === 'stage' &&
    !stage.draft?.changedCells && !blocks.length && !result.tileRepair && !result.pixelClashBlockedWhy && !result.mineCount && !result.overlaps.length
  useEffect(() => {
    if (!autoMaterial || p.opening || p.busy || going) return
    if (!waiting) {
      if (sentMaterial.current || !startMaterial) return
      sentMaterial.current = true
      void send().then(ok => { if (!ok) setMaterialPhase('retry') })
      return
    }
    if ((!sentMaterial.current && stage.def.id !== '03-clean') || receivedMaterial.current || !receiveMaterial) return
    receivedMaterial.current = true
    setMaterialPhase('receiving')
    void accept(false).then(ok => { if (!ok) setMaterialPhase('retry') })
  })

  if ((p.workspace || (graph.pngOnly && !p.classic)) && kindDesignOn) return (
    <div ref={stagePage} className="app" data-method={graph.method}>
      <DesignWorkspace root={root} assetId={assetId} assetName={p.assetName} stage={stage} runs={runs}
        flow={kindDesign.improve} busy={p.busy} onLibrary={p.onLibrary} onClassic={() => p.onClassic?.(stage.def.id)}
        onPick={pickCandidate} handoff={() => p.onStage('02-pixel')}
        request={{ first: firstRun, both: pickedWorker.both, count: form.count, setCount: (count) => setForm({ ...form, count }),
          text: firstRun ? form.designRequest ?? stage.designRequest ?? '' : form.reason,
          setText: (text) => setForm({ ...form, [firstRun ? 'designRequest' : 'reason']: text }),
          restart: form.kind === 'restart',
          setRestart: (restart) => setForm({ ...form, kind: restart ? 'restart' : 'reason' }),
          worker: pick, send: () => void send(), why: sendWhy }} sendPainted={send}
        confirm={{ id: 'confirm', label: '현재 그림으로 디자인 확정', run: () => void confirm(),
          disabledWhy: p.busy ? '작업 중' : kindDesign.why ?? (kindDesign.again && stage.confirmWhy === ALREADY_CONFIRMED ? null : stage.confirmWhy) ?? kindDesign.asIsWhy }}
        taskLinks={stages.filter(({ def }) => def.id !== stage.def.id).map(({ def, blocked }) => ({
          id: def.id, label: def.label, status: blocked ? '앞 단계 대기' : '', open: () => p.onStage(def.id)
        })).concat(touchLink ?? [])}
        settings={kindDesign.useCard} note={p.message} />
    </div>
  )

  const cleanupStatus = going ? run?.progress.lastLine === 'AI 판단을 받는 중' ? 'AI 판단을 받는 중' : '후보를 찾는 중'
    : cleanupReview ? (cleanupReview.plan.candidates.length ? '후보 있음' : '후보 없음') : null
  const cleanupAiStatus = cleanupReview?.ai.warnings?.length ? cleanupReview.ai.warnings.join(' ')
    : cleanupReview?.ai.status === 'unavailable' ? 'AI 판단 실패'
    : cleanupReview && !cleanupReview.ai.requested ? 'AI 판단 안 함' : null

  if (tileWorkspaceOn && !p.classic) {
    const tileMotion = stage.kindPanel?.tileMotion
    // W84 덮개 (가): a material made first for a cover described in words (`coverFirst.ts`).
    const coverPlan = stage.coverPlan === null ? coverPlanOf(root, assetId) : stage.coverPlan
    const first = (firstRun || stage.restartPending) && stage.state !== 'upstream-changed' && !stage.heldWhy
    // W82: the stage's newest run failed: its reason in place, and the ways on. A 시안 the pixel step cannot read is
    // the design's: another 시안, a new request, or (a tileset asked in words) its two materials confirmed first.
    const failure = failedRun ? runFailureWords(failedRun) : null
    const designStage = stages.find(({ def }) => def.candidates && def.id !== stage.def.id)
    const designFailed = failure?.cause === 'design' && !!designStage
    const tileWords = stages.map(({ kindPanel }) => kindPanel?.tileSettings).find((s) => s?.kind === 'tileset')
    const wordsSides = tileWords?.kind === 'tileset' && (tileWords.tileset.upper.source === 'words' || tileWords.tileset.lower.source === 'words')
    const failed = failedRun && failure ? {
      title: `실행 ${failedRun.number} 실패`, reason: failure.reason,
      openError: () => openErrorOccurrence(root, failedRun.runId),
      actions: designFailed && designStage ? [
        { id: 'other-design', label: '다른 시안 고르기', run: () => p.onStage(designStage.def.id) },
        { id: 'ask-design', label: '시안 다시 요청', run: () => { openSettingsOnArrival(root, assetId, designStage.def.id); p.onStage(designStage.def.id) } }
      ] : [{ id: 'rerun', label: '다시 실행', run: () => void send(), disabledWhy: sendWhy }],
      ...(designFailed && wordsSides ? { also: tileWords.tileset.lower.source === 'empty'
        ? '빈 곳 덮개 · 위 재질을 「재질」로 먼저 확정해 새 덮개 타일셋'
        : '재질 조합 · 위·아래 재질을 확정해 두 재질로 새 타일셋' } : {})
    } : null
    let command: WorkspaceCommand | null = null
    const repairTile = async (action: RunTileRepairRequest['action']): Promise<void> => {
      if (!result || p.busy) return
      await once(async () => {
        const reply = await window.aixelRuns.repairTile({ runId: result.runId, hash: result.aiHash, action })
        if (reply.ok) review.reload()
        else p.setMessage(reply.error)
      })
    }
    if (going) command = { id: 'cancel', label: '실행 취소', run: () => void cancel(), disabledWhy: run?.stopping ? '멈추는 중' : null }
    else if (waiting && result?.tileRepair && !result.tileRepair.checked) command = {
      id: 'repair-check', label: '다시 검사', run: () => void repairTile({ kind: 'check' }),
      disabledWhy: p.busy || review.reading ? '처리하는 중' : null
    }
    // W95 리뷰 2: a box wall is touched in 손질 only (what 마무리 sends is what 손질 confirmed): the blocked result is put
    // away and 손질 opens, where 다시 검사 marks the place.
    else if (waiting && result?.pixelClashBlockedWhy && !result.tileRepair && boxWall) command = {
      id: 'to-touch', label: '손질에서 고치기', disabledWhy: p.busy || review.reading ? '처리하는 중' : null,
      run: () => void discard().then(() => p.onStage('04-touch', `${blocks[0] ? `${blocks[0].label} ${blocks[0].amount} · ` : ''}검사 목록의 「다시 검사」로 표시`))
    }
    else if (waiting && result?.pixelClashBlockedWhy && !result.tileRepair) command = {
      id: 'repair', label: '문제 칸 손질', run: () => void repairTile({ kind: 'open' }),
      disabledWhy: p.busy || review.reading ? '처리하는 중' : null
    }
    else if (reviewEdit) command = { id: 'accept', label: '받기', run: () => void accept(false),
      disabledWhy: p.busy || review.reading || !result ? '결과 읽는 중' : blocks.length ? '막힌 칸을 먼저 고쳐 주세요.' : picksMissing ? '겹친 칸을 골라 주세요.' : null }
    else if (designFailed && designStage && !stage.draft && stage.state !== 'confirmed') command = { id: 'other-design', label: '다른 시안 고르기', run: () => p.onStage(designStage.def.id) }
    else if (first && (!nativeTileset || stage.def.id !== MATERIAL_FINISH_STAGE)) command = { id: 'run', label: stage.def.candidates ? '시안 받기' : '실행', disabledWhy: sendWhy,
      run: () => void (stage.restartPending ? send({ kind: 'redo', redo: { kind: 'restart', reason: null } }) : send()) }
    else if (stage.gridRedraw && stage.design?.pickedId) command = { id: 'grid-redraw', label: stage.gridRedraw.label,
      disabledWhy: p.busy ? '처리하는 중' : pickedWorker.why, run: redrawOnGrid }
    else if (!isLatest && stage.draft && stage.state !== 'upstream-changed') command = { id: 'confirm', label: toTiles ? `1판 확정 · ${toTiles}` : confirmLabel(stage, next), run: () => void confirm(),
      disabledWhy: p.busy ? '처리하는 중' : stage.confirmWhy ?? (stage.confirmReason && !confirmReason.trim() ? '확정 까닭 필요' : null) }
    else if (coverPlan && stage.def.id === MATERIAL_FINISH_STAGE && stage.state === 'confirmed' && p.onOpenAsset) command = {
      id: 'make-cover', label: coverPlan.journey === 'ai-tile' ? 'AI 타일 만들기' : coverPlan.journey === 'join-materials' ? (typeof coverPlan.join?.other === 'string' ? '다음 재질 만들기' : '두 재질 합치기') : '덮개 타일셋 만들기', disabledWhy: p.busy ? '처리하는 중' : null,
      run: () => void once(() => openCover(coverPlan))
    }
    else if (sendable && !sentHere(sendable.exportVersion) && !following) command = { id: 'send', label: '게임에 보내기', run: () => void sendToGame(),
      disabledWhy: stage.sendWhy ?? gameError ?? (game ? null : '내보내기 상태를 읽는 중입니다…') }
    else if (stage.state === 'confirmed' && following) command = { id: 'next', label: '다음 단계로', run: () => p.onStage(following.def.id) }
    // Keep the confirmation target inert across the run and draft notifications, which arrive separately.
    const autoCancel = autoMaterial && going && materialPhase === 'start' ? command : null
    const preparing = command?.id === 'run' && (p.opening || startMaterial || stage.activeRunId || materialPhase === 'receiving')
    if (autoMaterial && materialPhase !== 'retry' && (preparing || autoCancel || (reviewEdit && (receiveMaterial || review.reading || !result)))) {
      const label = going ? '계산 중…' : waiting || materialPhase === 'receiving' ? '결과 받는 중…' : '준비 중…'
      command = { id: 'progress', label, disabledWhy: label, run: () => {} }
    }
    const tileSendError = sendError?.version === (sendable ?? savedTileset)?.version ? sendError?.text : null
    const coverWords = coverPlan && !p.message ? (coverPlan.journey === 'ai-tile' ? '재질 마무리를 확정하면 AI 타일을 만듭니다.' : coverPlan.journey === 'join-materials' ? '두 재질을 모두 확정하면 타일셋을 만듭니다.' : stage.def.id === MATERIAL_FINISH_STAGE && stage.state === 'confirmed'
      ? '빈 곳 덮개 대기 · 덮개 타일셋 만들기' : '빈 곳 덮개 대기 · 마무리 확정 뒤 덮개 타일셋') : null
    // W83 E2: 16조각 요청 (경계 모양으로 맡기는 경계 다듬기) runs here, in the 디자인 단계.
    const edgeWorker = { type: 'cli' as const, choice: pickedWorker.choice }
    const edgeRun: EdgeRunControl | undefined = kind === 'tileset' && stage.def.candidates ? {
      going, stopping: !!run?.stopping, startedAt: run?.startedAt ?? run?.queuedAt ?? null,
      failed: failedRun && failure ? { runId: failedRun.runId, reason: failure.reason, openError: () => openErrorOccurrence(root, failedRun.runId) } : null,
      why: legacyTileset ? LEGACY_TILESET_REMAKE : p.busy ? '처리하는 중' : going || waiting ? '실행 중' : pickedWorker.why,
      worker: workerLabel(edgeWorker),
      start: async (task, seen) => {
        saveTool(pickedWorker.choice.tool)
        const started = await window.aixelRuns.startRun({ target, task, worker: edgeWorker, seenDraftHash: seen ?? stage.draft?.documentHash ?? null })
        if (!started.ok) return started.error
        p.setMessage(started.message)
        return null
      },
      cancel: () => void cancel()
    } : undefined
    const remakeTileset = legacyTileset && tileWords?.kind === 'tileset' && p.onRemakeTileset
      ? () => p.onRemakeTileset?.({
        name: p.assetName, gameId: game?.gameId ?? null, settings: tileWords.tileset,
        inputs: [...(stage.assetInputs ?? []), ...stages.flatMap(({ assetInputs }) => assetInputs ?? [])]
      }) : undefined
    const tilePack = kind === 'material' || nativeTileset ? {
      worker: <RunChoiceFields pick={pickedWorker} />,
      start: async (part: string | string[] | null) => {
        if (p.busy || going || waiting) return '다른 실행이 끝난 뒤 타일을 그려 주세요.'
        const choice = pickedWorker.choice
        if (choice.tool !== 'codex' && choice.tool !== 'claude') return '타일 한 벌은 Codex 또는 Claude로 그려 주세요.'
        if (pickedWorker.why) return pickedWorker.why
        const finish = stages.find(({ def }) => def.id === MATERIAL_FINISH_STAGE)
        const started = await window.aixelRuns.startRun({
          target: { ...target, stageId: MATERIAL_FINISH_STAGE }, task: { kind: 'stage', tilePack: { part } },
          worker: { type: 'cli', choice }, seenDraftHash: finish?.draft?.documentHash ?? null
        })
        return started.ok ? null : started.error
      }
    } : undefined
    return <>{profileStep.dialog}<TileWorkspace screenHeight={sendGame.screenHeight} nativeTileset={nativeTileset} tilePack={tilePack} materialRedoReason={stage.def.id === MATERIAL_FINISH_STAGE ? p.materialRedoReason : undefined}
      edgeRun={edgeRun} onRemakeTileset={remakeTileset} opening={p.opening} key={stage.def.id} target={target} name={p.assetName} kind={kind} stage={stage} stages={stages}
      bar={<>{gamePicker}{sendSaved}
      {remakeTileset ? <button type="button" className="ws-btn" onClick={remakeTileset}>
        같은 설정으로 새 타일셋 만들기</button> : null}{(coverPlan?.journey === 'ai-tile' || coverPlan?.journey === 'join-materials') ? <button type="button" className="ws-btn" disabled={p.busy} onClick={() => void once(async () => {
        const reply = await window.aixelStageSetup.cancelTileJourney(root, assetId)
        if (reply.ok) p.onGraphChanged()
        else p.setMessage(reply.error)
      })}>타일셋 만들기 그만두기</button> : null}
      {autoCancel && <button type="button" className="ws-btn" disabled={!!autoCancel.disabledWhy} onClick={autoCancel.run}>{autoCancel.label}</button>}</>} busy={p.busy || (!!result?.tileRepair && review.reading)} going={going} waiting={waiting} result={result} next={command} failed={failed}
      message={withGenerationNotice(tileSendError ?? stageMessage, generationNotice ?? (going ? run?.progress.referenceNotice : undefined)) ?? coverWords ?? (legacyTilesetRun ? LEGACY_TILESET_REMAKE : null) ?? (going || waiting ? null : stage.gridRedraw?.text ?? null)} onLibrary={p.onLibrary} onStage={p.onStage}
      onClassic={p.onClassic ? () => p.onClassic?.(stage.def.id) : undefined} onMakeDoorSet={p.onCreateDoorSet}
      onPick={pickCandidate} onEdit={(changed) => p.applyStage({ ok: true, stage: changed, message: null }, stage.def.id)}
      candidate={result?.tileRepair ? { view: result.tileRepair.work, onPaint: repairTile,
        ...(kind === 'wall' && run?.worker.type === 'app' && result.tileChecks?.some(({ id, ok }) => id === 'alpha' && !ok) && {
          onFillHoles: (cut: string) => void repairTile({ kind: 'fill-holes', cut })
        }) } : undefined}
      onRecheck={!waiting && checks.recheck?.why === null ? () => void checks.runCheck() : undefined}
      onRegion={!stage.def.candidates && stage.def.redoRunner === 'ai' ? (cut, layerId, cells, reason) => {
        if (p.busy || going || waiting || pickedWorker.why || !draftHash) return
        void once(async () => {
          const task: RunTask = { kind: 'redo', redo: { kind: 'painted', cells, reason },
            ...(stage.kindPanel?.panel === 'tileset' ? { tileCut: cut } : {}) }
          const choice = pickedWorker.choice
          saveTool(choice.tool)
          const started = await window.aixelRuns.startRun({ target, task, worker: { type: 'cli', choice },
            seenDraftHash: draftHash, editorSelection: { frameId: cut, layerId } })
          p.setMessage(started.ok ? started.message : started.error)
        })
      } : undefined}
      worker={<RunChoiceFields pick={pickedWorker} />}
      onSaveTileset={finishEditing?.onSave}
      settings={(close) => <>
        {boxPixel ? <label className="field">재질 밝기
          <select className="input" value={wallTone} onChange={(event) => setWallToneChoice(event.target.value === 'preserve' ? 'preserve' : 'auto')}>
            <option value="auto">자동</option>
            <option value="preserve">그대로</option>
          </select>
        </label> : null}
        {p.graph.tileMotion && (stage.def.id === TILESET_FINISH_STAGE || stage.def.id === TILESET_MOTION_STAGE) ? <TileMotionSetting
          root={root} assetId={assetId} state={p.graph.tileMotion} setMessage={p.setMessage}
          onChanged={(on, message) => {
            if (!on && stage.def.id === TILESET_MOTION_STAGE) p.onStage(TILESET_FINISH_STAGE, message)
            else p.setMessage(message)
            p.onGraphChanged()
          }} onOpen={() => p.onStage(TILESET_MOTION_STAGE)} /> : null}
        <AssetInputsCard root={root} inputs={stage.assetInputs ?? []} changes={stage.upstream} why={stage.heldWhy ?? rigBusyWhy} onChoose={choose} />
        <TilesetRebuildCard key={assetId} target={target} updates={legacyTileset ? undefined : stages.find(({ tilesetUpdates }) => tilesetUpdates !== undefined)?.tilesetUpdates}
          why={stage.heldWhy ?? rigBusyWhy} onOpen={p.onStage}
          onReady={kind === 'tileset' ? ({ weights }) => {
            close()
            p.onStage(TILESET_FINISH_STAGE, weights === 'kept' ? REBUILD_WEIGHTS_KEPT
              : weights === 'lost' ? REBUILD_WEIGHTS_LOST : '새 재질로 만든 마무리 작업본 준비됨')
          } : undefined} />
        {nextNode}
        {action}
        {stage.confirmReason ? <section className="card">
          <label htmlFor="tile-confirm-reason">검사 결과를 보고 확정하는 까닭</label>
          <p className="hint">{stage.confirmReason.text}</p>
          <textarea id="tile-confirm-reason" className="input textarea textarea-sm" maxLength={CONFIRM_REASON_LIMIT}
            value={confirmReason} onChange={(event) => setConfirmReason(event.target.value)} />
        </section> : null}
        {tileMotion ? <TileMotionCard target={target} view={tileMotion} draftHash={draftHash} why={rigBusyWhy}
          lastEdit={stage.kindPanel?.lastFinishEdit ?? null} edit={(job) => void editTile(job)} setMessage={p.setMessage}
          onPaint={(part) => {
            if (!draftHash) return
            void window.aixelEditor.openLayerPaint(target, draftHash, TILE_MOTION_PAINT, part)
              .then((reply) => reply.ok ? p.onEditor(reply.stageId, graph.method) : p.setMessage(reply.error))
          }} /> : kind !== 'tileset' && stage.kindPanel?.tileSettings ? <TileCard view={stage.kindPanel} checks={stage.checks?.checks ?? []}
          selected={activeTile?.id} startWhy={sendWhy} onSelect={selectTile} onEdge={selectEdge}
          onFound={(variants) => void send({ kind: 'stage', material: { variants } })} /> : null}
      </>} />{paletteDialog}{areaDialog}</>
  }

  const kindPanel = stage.kindPanel
  const finishValue = kindPanel?.finish
  const kindFinish = kindPanel?.panel === 'item' || kindPanel?.panel === 'prop' || kindPanel?.panel === 'states' || poseStage
  const propLayers = kindPanel?.layered?.kind === 'prop' ? kindPanel.layered : null
  const paintWork = paintRefine || (traits.paint && !!stage.methodScript)
  if (!p.classic && (kindFinish || propLayers || stage.propCanvas || paintWork || sceneRenderStage)) {
    const openEditor = (id = stage.def.id) => p.onEditor(id, graph.method, undefined, undefined, true)
    const busyWhy = p.busy ? '처리하는 중' : null
    const canReview = !stage.heldWhy && !upstreamShown
    const needsConfirm = step?.kind === 'confirm' || (canReview && !!stage.draft && !isLatest && !sendable)
    // 배경 지우기 and 크기 맞춤: a first run, or one on the changed input, starts here with the values on their card.
    const paintRun = stage.methodScript && traits.paint && !stage.heldWhy && (firstRun || upstreamShown) ? defaultPaintRun(stage.methodScript.inputs) : null
    let command: WorkspaceCommand | null = null
    if (going) command = { id: 'cancel', label: '실행 취소', run: () => void cancel(), disabledWhy: run?.stopping ? '멈추는 중' : null }
    else if (paintRefine && waiting) command = { id: 'compare', label: '보정 결과 비교', run: () => openEditor(), disabledWhy: busyWhy ?? (!ownDraft ? editWhy : null) }
    else if (waiting) {
      const cellsOnly = result?.finish?.takeable === false
      const hasPixels = cellsOnly && (result.aiCells.some((cell) => !cell.outside)
        || result.overlaps.some((cell) => !cell.outside && keep.get(cellKey(cell)) === 'ai'))
      command = { id: 'accept', label: cellsOnly ? '픽셀만 받기' : '받기', run: () => void accept(cellsOnly),
        disabledWhy: busyWhy ?? (resultError ? '결과 읽기 실패' : !result || review.reading ? '결과 읽는 중'
          : picksMissing ? '겹친 칸을 골라 주세요' : cellsOnly && !hasPixels ? '받을 픽셀 없음' : null) }
    } else if (step?.kind === 'render' || (sceneRenderStage && sceneRender.empty && canReview)) command = { id: 'render', label: sceneRender.label, run: sceneRender.send, disabledWhy: sceneRender.why }
    else if (step?.kind === 'first-run' || step?.kind === 'restart-run' || (firstRun && canReview && !paintWork && !sceneRenderStage)) command = { id: 'run', label: '실행',
      disabledWhy: busyWhy ?? sendWhy,
      run: () => void (step?.kind === 'restart-run' ? send({ kind: 'redo', redo: { kind: 'restart', reason: null } }) : send()) }
    else if (paintRun) command = { id: 'run', label: '실행', disabledWhy: busyWhy,
      run: () => paintSubmit.current ? paintSubmit.current() : void send(paintRun.task, paintRun.version) }
    else if (kindFinish && needsConfirm && recheck?.why === null && stage.confirmWhy) command = {
      id: 'check', label: '다시 검사', run: recheck.onRun
    }
    else if (needsConfirm) command = { id: 'confirm', label: confirmLabel(stage, next), run: () => void confirm(),
      disabledWhy: busyWhy ?? stage.confirmWhyWithoutBodyRun ?? stage.confirmWhy ?? (stage.confirmReason && !confirmReason.trim() ? '확정 까닭 필요' : null) }
    else if (sendable && graph.pngOnly) command = { id: 'send', label: 'PNG 내보내기', run: () => void sendToGame(), disabledWhy: busyWhy }
    else if (sendable && !sentHere(sendable.exportVersion)) command = { id: 'send', label: '게임에 보내기', run: () => void sendToGame(),
      disabledWhy: busyWhy ?? stage.sendWhy ?? gameError ?? (game ? null : '내보내기 상태를 읽는 중입니다…') }
    else if (sendable) command = { id: 'sent', label: '보냄', run: () => {}, disabledWhy: sentSuccess(graph.kind === 'background' ? 1 : 0, 0) }
    else if (stage.state === 'confirmed' && following && !scenePlayer) command = { id: 'next', label: '다음 단계로', run: () => p.onStage(following.def.id) }

    const undoOldAnchor = finishValue?.kind === 'item' && finishValue.anchor === undefined ? itemAnchor.undo : undefined
    const workspaceFinishEditing = finishEditing && undoOldAnchor
      ? { ...finishEditing, undoWhy: busyWhy, onUndo: undoOldAnchor,
        writes: { ...finishEditing.writes, undoable: true, undo: async () => { undoOldAnchor(); return true } } } : finishEditing
    const settings = <>
      {kindFinish && kindPanel && <KindCard view={kindPanel} edit={workspaceFinishEditing} form={false} />}
      <AssetInputsCard root={root} inputs={stage.assetInputs ?? []} changes={stage.upstream} why={stage.heldWhy ?? rigBusyWhy} onChoose={choose} />
      {step?.kind === 'send' || step?.kind === 'first-run' ? nextNode : null}
      {stage.confirmReason && <section className="card">
        <label htmlFor="f3-confirm-reason">검사 결과를 보고 확정하는 까닭</label>
        <p className="hint">{stage.confirmReason.text}</p>
        <textarea id="f3-confirm-reason" className="input textarea textarea-sm" maxLength={CONFIRM_REASON_LIMIT}
          value={confirmReason} onChange={(event) => setConfirmReason(event.target.value)} />
      </section>}
      {!paintRefine && action}
    </>
    const frame: StageWorkspaceProps = {
      root, task: stage.def.label, state: chip?.text ?? shownTitle, next: command,
      crumbs: [{ label: '라이브러리', onClick: p.onLibrary }, { label: p.assetName }],
      tasks: stageWorkspaceTasks(stages, stage.def.id, p.onStage),
      checks: (stage.checks?.checks ?? []).flatMap(({ ok, id, label, level, text }) => ok || level === 'notice' ? [] : [{ id, label, level, where: text }]),
      checked: !!stage.checks,
      onCheck: ({ id }) => checks.select(checks.selected === id ? null : id),
      note: sendError?.version === sendable?.version && sendError ? withGenerationNotice(sendError.text, generationNotice) : shownMessage,
      settings, settingsLabel: sceneRenderStage ? '렌더 설정' : poseStage ? '자세 설정' : stateCell ? '상태 설정' : kindFinish ? '마무리 설정' : '설정',
      viewMenu: p.onClassic ? [{ id: 'classic', label: '단계 화면', run: () => p.onClassic?.(stage.def.id) }] : undefined
    }
    const propSize = kindPanel?.panel === 'prop' ? stages.find(({ propCanvas }) => !!propCanvas)?.propCanvas?.size : undefined
    const canChooseInput = paintRefine ? kind === 'background' : kindFinish || propLayers || stage.propCanvas || stage.methodScript
    const plainBar = <>{propControls}{onEditor && !propLayers && <button type="button" className="ws-btn" disabled={p.busy || !!editWhy}
            onClick={() => openEditor()}>{paintRefine ? '2D 편집기 열기' : editLabel}</button>}
            {canChooseInput && upstreamShown && internalUpstream && <>
              <button type="button" className="ws-btn" disabled={p.busy || !!stage.heldWhy}
                onClick={() => void choose(internalUpstream.stageId, 'keep')}>그대로 쓰기</button>
              {!stage.methodScript && <button type="button" className="ws-btn" disabled={p.busy || !!stage.heldWhy}
                onClick={() => void choose(internalUpstream.stageId, 'restart')}>새 판에서 다시</button>}
            </>}
            {waiting && !paintRefine && <button type="button" className="ws-btn" disabled={p.busy} onClick={() => void discard()}>버리기</button>}
            {gamePicker}</>
    const plainCanvas = <div className="f3-stage-canvas">{propLayers ? <LayersStage direct target={target} stage={stage} view={propLayers}
            seenHash={draftHash ?? null} busy={p.busy} onApply={(reply) => p.applyStage(reply, stage.def.id)}
            onEditPaint={openEditor} onEditBase={() => openEditor()} />
            : poseStage && firstRun && !going && !waiting ? <div className="pose-start">{poseHint}{quickPoses}</div> : picture}</div>
    const showState = (state: PropState): void => {
      rememberPlace(root, { ...placeOf(root, assetId, PROP_STATES_STAGE), assetId, stageId: PROP_STATES_STAGE, propState: state })
      const frameId = propStates?.cells.find((cell) => cell.state === state)?.frameId
      if (stage.def.id !== PROP_STATES_STAGE) p.onStage(PROP_STATES_STAGE)
      else setForm((current) => ({ ...current, cuts: frameId ? [frameId] : [] }))
    }
    const changeState = async (state: PropState, picture: 'present' | 'undoPng' | PropColorChoice | null,
      seen = stages.find(({ def }) => def.id === PROP_STATES_STAGE)?.draft?.documentHash ?? null): Promise<void> => {
      p.setBusy(true)
      try {
        const reply = await window.aixelStages.setPropState({ root, assetId }, state, picture, seen)
        if (!reply.ok) return p.setMessage(reply.error)
        if (reply.preview && picture && typeof picture === 'object') {
          return setColorPick({ state, png: picture.png, preview: reply.preview, seen })
        }
        p.setMessage(null)
        const read = p.onGraphChanged()
        if (reply.removedLast) p.onStage(PROP_FINISH_STAGE)
        else if (picture && picture !== 'undoPng') showState(state)
        else if (!picture && stateCells.length === 1) p.onStage(PROP_FINISH_STAGE)
        // Until then the next change would go out with the draft hash from before this one, and be refused (W211).
        await read
      } finally {
        p.setBusy(false)
      }
    }
    const stateWhy = propStates?.why ?? stage.heldWhy ?? rigBusyWhy ?? busyWhy
    const strip = propStates && <PropStatesStrip view={propStates} selected={stateCell?.state ?? null} why={stateWhy}
      onPresent={stateCell ? () => p.onStage(PROP_FINISH_STAGE) : null} onShow={showState} onPicture={(state, picture) => void changeState(state, picture)} setMessage={p.setMessage} />
    const draftPoses = stage.draft && kindPanel?.poseCuts && finishValue?.kind === 'poses' && size ? { finish: finishValue, view: kindPanel, size } : null
    const posesSetAside = result && oldPoses === result.runId ? draftPoses : null
    const stopHolding = finishValue?.kind === 'item' && kindPanel?.held && !finishValue.grip && !stage.versions.length && draftHash &&
      <button type="button" className="ws-btn" disabled={p.busy || going || !!stage.heldWhy}
        onClick={() => void once(async () => {
          const result = await window.aixelStages.stopHoldingItem(target, draftHash)
          p.applyStage(result, stage.def.id)
          if (result.ok) await p.onGraphChanged()
        })}>손에 듦 끄기{kindPanel.holder ? ' · 들 캐릭터 해제' : ''}</button>
    const content = kindPanel && (finishValue?.kind === 'item' || finishValue?.kind === 'prop') && size && shownPreview && !waiting && !upstreamShown
      ? <KindWorkspace key={stage.def.id + String(kindPanel.held)} {...frame} bar={<>{propControls}{stopHolding}{itemAnimation}{copyItem}{propAnimation}{gamePicker}</>}
        target={target} finish={finishValue} view={kindPanel} size={size} src={shownPreview} edit={workspaceFinishEditing}
        legacyAnchor={itemAnchor.point} timeline={strip}
        propSize={propSize} onSize={propSize ? () => {
          openSettingsOnArrival(root, assetId, '04-touch')
          p.onStage('04-touch')
        } : undefined} />
      : kindPanel && waiting && result?.poses && !result.overlaps.length && !painting
      ? <PosesWorkspace key={`${result.runId}:${!!posesSetAside}`} {...frame} edit={null} {...(posesSetAside ?? { finish: result.poses.finish, view: { ...kindPanel, ...result.poses }, size: result.poses.size })}
        bar={<>{draftPoses && <button type="button" className="ws-btn" aria-pressed={!!posesSetAside}
          onClick={() => setOldPoses(posesSetAside ? null : result.runId)}>{posesSetAside ? '새 자세 보기' : '지금 자세 보기'}</button>}{plainBar}</>} />
      : kindPanel?.poseCuts && finishValue?.kind === 'poses' && size && !waiting && !upstreamShown && !painting
      ? <PosesWorkspace key={stage.def.id} {...frame} finish={finishValue} view={kindPanel} size={size} edit={stage.draft ? finishEditing : null}
        bar={<>{onEditor && <button type="button" className="ws-btn" disabled={p.busy || !!editWhy} onClick={() => openEditor()}>{editLabel}</button>}{gamePicker}</>} />
      : propStates && stateCell && size && !waiting && !upstreamShown
      ? <PropStatesWorkspace key={stage.def.id} {...frame} timeline={strip} view={propStates} cell={stateCell} size={size} why={stateWhy}
        undo={propStates.undoPng ? { id: 'undo', label: `${PROP_STATE_LABELS[propStates.undoPng]} PNG 넣기 되돌리기`, disabledWhy: stateWhy,
          run: () => void changeState(propStates.undoPng!, 'undoPng') } : undefined}
        problems={(stage.checks?.checks ?? []).filter(({ ok, frameId }) => !ok && frameId === stateCell.frameId)}
        draw={<RunButton pick={pickedWorker} className="ws-btn" label="그리기" generations={1} disabled={p.busy || sendWhy !== null}
          title={sendWhy ?? undefined} onClick={() => void send()} />}
        editWhy={busyWhy ?? editWhy} onEdit={() => p.onEditor(stage.def.id, graph.method, undefined, { frameId: stateCell.frameId! }, true)}
        onPicture={(picture) => void changeState(stateCell.state, picture)} setMessage={p.setMessage} />
      : scenePlayer ? renderScene(frame)
        : stage.propCanvas
          ? <PropTouchWorkspace key={stage.def.id} {...frame} bar={plainBar} canvas={plainCanvas} target={target} view={stage.propCanvas}
            draftHash={draftHash ?? null} why={stage.heldWhy ?? rigBusyWhy ?? busyWhy} onOpen={p.onStage} src={shownPreview} />
          : <StageWorkspace key={stage.def.id} {...frame} bar={plainBar} canvas={plainCanvas} />
    return <>
      {content}
      {colorPick && <PropColorDialog state={colorPick.state} preview={colorPick.preview} onClose={(choice) => {
        setColorPick(null)
        if (choice) void changeState(colorPick.state, { png: colorPick.png, choice, stamp: colorPick.preview.stamp }, colorPick.seen)
      }} />}
      {layeredSend !== null && <LayeredSendDialog root={root} assetId={assetId} title={p.assetName} version={layeredSend}
        defaultGameId={sendGame.gameId ?? game?.gameId} onClose={() => setLayeredSend(null)} onSent={(message, gameId) => {
          rememberSentGame(root, assetId, gameId === sendGame.own ? null : gameId)
          readGameAgain()
          p.setMessage(message)
          p.onGraphChanged()
        }} />}
    </>
  }

  const cleanupChoices = cleanupReview && result ? (
    <CleanupReviewCard key={result.runId} review={cleanupReview} groups={candidateGroups} gaps={manualGaps} focus={cleanupFocus}
      busy={p.busy || painting} error={previewError?.runId === result.runId ? previewError.reason : null}
      onFocus={(focus) => { checks.select(null); setFocusedCleanup({ runId: result.runId, focus }) }}
      onOpenRedo={() => cleanupRedoCard.current?.focus()}
      onPreview={(overrides) => void previewCleanup(overrides)} />
  ) : null
  const cleanupRequest = cleanupStage ? (
    <RedoCard stage={stage} worker={worker} form={form} setForm={setForm} input={runInput} scope={cleanupScope} pick={null}
      why={cleanupWhy} onSend={recalculateCleanup} cardRef={cleanupRedoCard} cleanup={{
        status: cleanupStatus, aiStatus: cleanupAiStatus, waiting,
        off: (checkSettings.view?.off ?? []).filter((key) => CLEANUP_SETTINGS.includes(key)).map((key) => settingByKey(key)?.label ?? key),
        ai: cleanupAi, model: cleanupModel, setAi: setCleanupAi, setModel: setCleanupModel
      }} />
  ) : null
  const jointRequest = aiJoints && !going && !waiting && (!inspect || !upstreamShown) ? (
    <section className="card rig-actions" aria-label="AI로 관절 놓기">
      <RunChoiceFields pick={pickedWorker} />
      <div>
        <button type="button" className="btn btn-sm" disabled={jointsWhy !== null} onClick={() => void runJoints()}>
          {inspect && stage.draft ? 'AI로 다시 놓기' : 'AI로 관절 놓기'}
        </button>
      </div>
      <p className="hint" role="status">{jointsWhy}</p>
    </section>
  ) : null
  const selectCheck = (id: string): void => {
    setFocusedCleanup(null)
    checks.select(checks.selected === id ? null : id)
    rig.clearPass()
  }

  return (
    <div ref={stagePage} className="app" data-method={graph.method}>
      {paletteDialog}
      {areaDialog}
      {layeredSend !== null ? <LayeredSendDialog root={root} assetId={assetId} title={p.assetName} version={layeredSend}
        defaultGameId={sendGame.gameId ?? game?.gameId} onClose={() => setLayeredSend(null)} onSent={(message, gameId) => {
          rememberSentGame(root, assetId, gameId === sendGame.own ? null : gameId)
          readGameAgain()
          p.setMessage(message)
          p.onGraphChanged()
        }} /> : null}
      {effectSend !== null ? <EffectSendDialog root={root} title={p.assetName} entries={[{ assetId, version: effectSend }]}
        defaultGameId={game?.gameId}
        onClose={() => setEffectSend(null)} onEdit={() => {
          // M38: a layered effect is fixed in the layer editor this stage screen already shows; closing the dialog is the way back.
          if (!stage.kindPanel?.layered) p.onEditor(stage.def.id, graph.method)
        }} onSent={p.onGraphChanged} /> : null}
      <CharacterStageFrame root={root} onLibrary={p.onLibrary} state={chip?.text ?? shownTitle} note={stageNote}
        navigation={navigation && (directionsWorkspace || inspect) && navigation.todo ? { ...navigation, todo: { ...navigation.todo, name: stage.def.label, recommendation, ...(p.todoRunId && { run: run ?? stopped ?? undefined }) } } : undefined}
        secondary={directionTodo?.secondary}
        canvasBar={mapped ? canvasBar : undefined}
        bar={<>
          {!inspect && !directionsWorkspace && <details className="ws-internal-stages">
            <summary className="ws-btn">{mapWords.internal}</summary>
            <StageStrip stages={stages} runs={runs} current={stage.def.id} onStage={p.onStage} />
          </details>}
          {stage.def.id === '01-design' && <DesignMannequinReference root={root} assetId={assetId} disabled={p.busy} setBusy={p.setBusy} />}
          {p.taskBack && <button type="button" className="ws-btn task-back" onClick={p.taskBack.onClick}>{p.taskBack.label ?? '작업 화면으로 돌아가기'}</button>}
        </>}
        openCheckSettings={openCheckSettings} characterCheckSettings={{ settings: checkSettings, onSaved: checksChanged }}
        report={stage.checks} recheck={recheck}
        checkZoom={checks.chosen && <ZoomCard src={checks.preview ?? stage.draft?.preview ?? stage.versions.at(-1)?.preview ?? null}
          title={checks.zoom.title} text={checks.zoom.text} cell={checks.zoom.cell} emptyWithoutCell />}
        checks={(stage.checks?.checks ?? []).flatMap((check) => check.ok ? [] : [{
          id: checkKey(check), label: check.label, level: check.level === 'block' ? 'block' : 'warn',
          where: poseStage && check.id.endsWith('.outlineGaps') ? `${check.text} · ${check.amount}` : check.text,
          spot: { frameId: check.frameId ?? undefined, cells: check.cells }
        }])}
        selectedCheck={checks.selected} onCheck={({ id }) => selectCheck(id)}
        next={directionTodo ? directionTodo.next
          : inspect ? null : onEditor ? { id: 'editor', label: editLabel, disabledWhy: archive ? '작업본으로 돌아가기 먼저' : p.busy ? '작업 중' : editWhy, run: onEditor } : null} legacy={<>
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
        {graph.outline !== undefined && !cleansOutline && <OutlineSetting root={root} assetId={assetId} required={graph.outline}
          byFinish={!!graph.finish?.settings?.outline} onSaved={p.onGraphChanged} setMessage={p.setMessage} />}
        {graph.finish?.settings ? <FinishToggle /> : null}
        <CheckSettingsMenu target={{ root, assetId }} settings={checkSettings} open={checksOpen} onOpen={setChecksOpen}
          outline={graph.outline !== undefined} onSaved={checksChanged} setMessage={p.setMessage} />
        {!graph.pngOnly && <span className="hint asset-export">
          내보내기: {scene ? '다른 에셋을 거쳐 보냄' : gameError ? '읽지 못함' : game ? (game.exported ? sendCount(game.exported.exportVersion)
            : game.includedIn?.length ? `${game.includedIn.join(' · ')} · 따로 안 보냄` : '아직 안 보냄') : '읽는 중'}
          {graph.finish?.sent ? <span title={graph.finish.sent}> · 보낼 때 외곽선이 지난번과 다름</span> : null}
          {gameError ? (
            <button type="button" className="btn btn-sm" title={gameError} onClick={readGameAgain}>
              다시 읽기
            </button>
          ) : null}
        </span>}
      </div>
      <div className="asset-actions">
        {characterExtras && graph.method === 'pixel' && stage.def.id === '01-design'
          ? <DesignMannequinReference key={root} root={root} assetId={assetId} disabled={p.busy} setBusy={p.setBusy} /> : null}
        {p.taskBack ? <button type="button" className="btn btn-sm task-back" onClick={p.taskBack.onClick}>{p.taskBack.label ?? (tileWorkspaceOn ? '타일 작업으로 돌아가기' : '작업 화면으로 돌아가기')}</button> : null}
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
      </>}>
      <div className={inspect ? "stage-body stage-inspect stage-asked" : inPlace ? "stage-body stage-inspect" : "stage-body"}>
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
            {propControls}
            {cleansOutline && <OutlineSetting root={root} assetId={assetId} required={graph.outline !== false} drawing
              byFinish={!!graph.finish?.settings?.outline} onSaved={p.onGraphChanged} setMessage={p.setMessage} />}
          </div>
          <div ref={statusLine} className="stage-message" tabIndex={shownMessage ? 0 : -1}><AiNote text={shownMessage} /></div>
          {doorRoom && <div className="tw-room-bar door-room-tabs">
            <button className="ws-btn" aria-pressed={!roomShown} onClick={() => setShowDoorRoom(false)}>조각 시트</button>
            <button className="ws-btn" aria-pressed={roomShown} onClick={() => setShowDoorRoom(true)}>견본 방</button>
          </div>}
          <div className={roomShown ? 'pic-area door-room' : 'pic-area'}>
            {roomShown && door && doorRoom
              ? doorRoom.label === DOOR_ROOM_LABEL
                ? <SampleRoom sheet={doorRoom.image} states={door.states} quarter={door.view === 'quarter'} />
                : <div className="tw-preview"><img src={doorRoom.image} alt={doorRoom.label} /></div>
              : picture}
          </div>
          {inlineQuality && stage.draft && <details className="stage-direction-quality" open={!!stage.confirmReason}>
            <summary>부위 품질</summary>
            <RigQualityCard stage={stage} model={stages.some(({ def }) => def.id === MANNEQUIN_STAGE)} onModel={() => p.onStage(MANNEQUIN_STAGE)} />
            {reasonBox}
          </details>}
          {directionsWorkspace && directionRow && <DirectionRows current={stage.def.id} directions={directionRow}
            slots={directionSlots ?? (directionRow.directionBase ? directionPictureOrder(directionSet, directionRow.directionBase, directionRow.directionPictures ?? []) : [])}
            set={directionSet} pictures={directionStage ? displayedDirections : directionRow.directionPictures ?? []}
            version={directionStage ? directionVersion : directionRow.state === 'confirmed' ? directionRow.versions.at(-1)?.version : undefined}
            parts={stages.filter(({ def }) => def.id === RIG_STAGES[1] || partsStageDirection(def.id))}
            staleConfirmedStages={navigation?.asset?.view.staleConfirmedStages}
            motions={motionState.motions} onStage={p.onStage} onMotion={p.onFixOld} onMotions={p.onMotions} motionWhy={motion.why} />}
          <div className="pic-bar" inert={roomShown} style={roomShown ? { opacity: 0 } : undefined}>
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
                {!mapped && <CompareControls available={hasPair} active={pairWanted ? mode : null} splitOnly={splitOnly}
                  hideWipe={stripShown || scenePlayer} pixel={pixel02} onPick={pickMode} />}
                {!mapped && <button type="button" className="btn btn-sm" disabled={!canMarkDiff || !diff.length || !pairWanted} aria-pressed={canMarkDiff && pairWanted && showDiff}
                  onClick={() => setShowDiff((on) => !on)}>바뀐 칸만</button>}
                <span className="hint">배경</span>
                <CompareBackground value={backdrop} />
                <OpacityControl label={singleModel ? '모형' : undefined} value={singleModel ? modelOpacity : opacity}
                  onChange={singleModel ? setModelOpacity : setOpacity}
                  visible={!!singleModel || hasPair && pairWanted && mode === 'overlay'} />
                {manyParts && partResult && partRun ? (
                  <label className="hint">
                    견줄 부위{' '}
                    <select value={partRun.part} onChange={(e) => setPartShown(e.target.value)}>
                      {partResult.pictures.map(({ part, cells }) => <option key={part} value={part}>{partLabel(part, bodyNames)} · 바뀐 칸 {cells.length}개</option>)}
                    </select>
                  </label>
                ) : null}
              </>
            )}
            <span className="pic-summary">{summary}</span>
          </div>
          {inPlace ? <div className="stage-inspect-actions" inert={!!archive}>
            {inspect && going && editWhy && <p className="hint">{editWhy}</p>}
            {joints && <p className="hint">주황 관절 · 빈 점은 옮기기 전 위치</p>}
            {inspect && (step?.kind === 'underlay' || step?.kind === 'first-run' && !aiJoints ||
              step?.kind === 'confirm' && missingRequestedWeapon(stage)) && nextNode}
            {inspect && !inlineQuality && reasonBox}
            {skipCleanRow()}
            {!upstreamShown && cleanupRequest}
            {cleanupChoices}
            {jointRequest}
            {aiJoints && !upstreamShown && !waiting && stopped?.state === 'failed' && <StoppedCard run={stopped} scope={runScope(stopped)} />}
            {(!aiJoints || waiting || upstreamShown) && !going && action}
          </div> : <VersionStrip
            confirmedAs={isLatest ? latest?.version ?? null : null}
            stage={stage}
            labels={p.labels}
            startedPreview={startedPreview}
            activeCompare={versionComparison}
            onCompare={setCompareWith}
            locked={cleanupReview ? '정리 결과 확인 필요'
              : upstreamShown ? '비교 중' : null}
            countCells={!scene && !traits.mannequin}
            draftWords={pictureSet ? pictureSetWords(stage) : null}
            draftChanges={draftChanges}
          />}
          {/* 리뷰 4: under the 확정 판 list, so picking a 시안 moves nothing above. */}
          </>}
        </main>
        {/* M37 레이어 편집: 편집기가 자기 값 칸을 가지므로 오른쪽은 검사와 확정만 좁게 둡니다. */}
        {!inPlace && <aside className={stage.kindPanel?.layered ? 'stage-side stage-side-narrow' : 'stage-side'}>
          {/* M52 (4-9): the cards scroll in their own box, so the 확정 card below sits beside them, never over their buttons. */}
          <div className="stage-side-cards" inert={directionsWorkspace && !!archive}>
          {cleanupRequest}
          {traits.character ? <CharacterTodos todos={todos} runs={runs} onOpen={(todo) => {
              // W66 L1: 「다시 검사」 on this stage's row runs the check here, as the button under the checks does.
              if (todo.focus.kind === 'check' && todo.focus.recheck && todo.stageId === stage.def.id && checks.recheck?.why === null) return void checks.runCheck()
              if (mapped && navigation?.asset) return navigation.asset.onTodo(todo)
              p.onTodo(todo)
            }}
            about={purpose} next={nextNode || skipCleanRow(step?.kind) ? <>{nextNode}{skipCleanRow(step?.kind)}</> : null} nextPrimary={!!step?.primary} onLook={(todo) => {
              if (todo.focus.kind !== 'check' || !todo.focus.checkKey) return
              if (todo.stageId !== stage.def.id) {
                if (mapped && navigation?.asset) return navigation.asset.onTodo({ ...todo, focus: { ...todo.focus, editor: false } })
                return p.onStage(todo.stageId, undefined, todo.focus)
              }
              setFocusedCleanup(null)
              checks.select(todo.focus.checkKey)
              rig.clearPass()
            }} /> : <TilesetRebuildCard key={assetId} target={target}
              updates={legacyTileset ? undefined : stages.find(({ tilesetUpdates }) => tilesetUpdates !== undefined)?.tilesetUpdates}
              why={stage.heldWhy ?? rigBusyWhy} onOpen={p.onWorkspace ?? p.onStage} />}
          {stage.def.id === EFFECT_FRAMES_STAGE && p.onWorkspace ? <button type="button" className="btn"
            onClick={() => p.onWorkspace?.(EFFECT_FRAMES_STAGE)}>프레임 작업 화면 열기</button> : null}
          <AssetInputsCard root={root} inputs={stage.assetInputs ?? []} changes={stage.upstream} why={stage.heldWhy ?? rigBusyWhy} onChoose={choose} />
          {stage.propCanvas ? (
            <PropCanvasCard key={assetId} target={target} view={stage.propCanvas} draftHash={stage.draft?.documentHash ?? null}
              why={stage.heldWhy ?? rigBusyWhy ?? (p.busy ? '처리하는 중입니다…' : null)} onOpen={p.onStage} />
          ) : null}
          <div ref={checksPanel} tabIndex={-1}>
            {stage.def.id === MATERIAL_FINISH_STAGE ? <MaterialPatternNotice
              checks={waiting ? result?.tileChecks : stage.checks?.checks}
              disabled={p.busy || going || waiting || !stage.draft || !!stage.heldWhy}
              onRedo={(reason) => {
                setForm((current) => ({ ...current, kind: 'painted', reason }))
                materialRedoCard.current?.focus()
              }} /> : null}
            <ChecksCard stage={stage} folded={traits.character} selected={checks.selected}
              inTodo={todos.groups.some(({ rows }) => rows.some((row) => row.stageId === stage.def.id && row.focus.kind === 'check'))} onSelect={selectCheck} recheck={recheck} onSettings={showCheckSettings} />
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
          ) : kind !== 'tileset' && stage.kindPanel?.tileSettings ? (
            <TileCard view={stage.kindPanel} checks={stage.checks?.checks ?? []}
              selected={activeTile?.id} startWhy={sendWhy} onSelect={selectTile} onEdge={selectEdge}
              onFound={(variants) => void send({ kind: 'stage', material: { variants } })} />
          ) : stage.kindPanel && stage.kindPanel.panel !== 'layers' ? <KindCard view={stage.kindPanel} edit={finishEditing} /> : null}
          {itemAnimation}
          {copyItem}
          {propAnimation}
          {rig.cards}
          {!step?.edit && jointRequest}
          {cleanupChoices}
          {reserveCleanCards || cleanup.length ? (
            <CleanRulesCard rules={cleanup} selected={chosenCleanup} onSelect={(key) => { setFocusedCleanup(null); checks.select(key) }}
              waiting={waiting} firstRun={firstRun} skippable={skippable} candidateReview={!!cleanupReview} onSettings={showCheckSettings} />
          ) : null}
          {reserveCleanCards || checks.zoomable ? <ZoomCard src={waiting && merged && !chosen ? merged : checks.preview ?? shownPreview} title={checks.zoom.title} text={scene ? sceneCheckWords(checks.zoom.text) : checks.zoom.text} cell={checks.zoom.cell} placeholder={!checks.zoomable} /> : null}
          {batch.length ? <DesignBatchCard runs={batch} /> : null}
          {modelWhy && modelStage ? (
            <div className="run-actions">
              <span className="hint">{modelWhy}</span>
              <button type="button" className="btn btn-sm" onClick={() => p.onStage(modelStage.def.id)}>모형 맞추기</button>
            </div>
          ) : null}
          {mapped && directionStage ? <div ref={directionRequest} tabIndex={-1} inert={!!archive}>{action}</div> : action}
          {run && going && bodySideRun ? <RunCard run={run} scope={runScope(run)} reason={runReason(run)} log={log} now={now} onCancel={() => void cancel()} /> : null}
          {graph.finish && <FinishSetting root={root} assetId={assetId} view={graph.finish} onSaved={p.onGraphChanged} setMessage={p.setMessage} />}
          {!mapped && <PastRuns runs={pastRuns} />}
          {pictureSet ? (
            <section className="card">
              <p className="hint">입력용 그림 세트</p>
            </section>
          ) : null}
          {scene && (traits.exportStage || traits.sceneMotion) ? (
            <section className="card">
              <p className="hint">{traits.sceneMotion ? '보관용 동작 · ' : ''}{SCENE_SEND_WHY}</p>
            </section>
          ) : null}
          {!inlineQuality && reasonBox}
          {savedTileset && (gamePicker || sendSaved) && <section className="card">{gamePicker}{sendSaved}
            {sendError?.version === savedTileset.version && <p role="alert" className="hint hint-warn">{sendError.text}</p>}
          </section>}
          {traits.mannequin && sameAsLatest ? (
            <section className="card">
              <ModelNextActions rigged={stages.some(({ def }) => def.id === RIG_STAGES[0])} parts={stages.find(({ def }) => def.id === RIG_STAGES[1])}
                onStage={p.onStage} onMotions={p.onMotions} />
            </section>
          ) : null}
          </div>
          {directionTodo || paintDesign && reviewEdit ? null : sendable ? (step?.kind === 'send' ? (editOnly ? <section className="card confirm-note">{editOnly}</section> : null) :
            <ConfirmCard
              text={`${sendable.version}판을 게임에 보냅니다. 에셋 전체를 내보내기 폴더에 씁니다.${game?.exported ? ` 이 에셋을 ${game.exported.exportVersion + 1}번째로 보냅니다.` : ''}`}
              label={sentHere(sendable.exportVersion) ? '보냄' : '게임에 보내기'}
              // W60n (리뷰 4): while a material has a new 판, 「타일셋까지 다시 만들기」 is the one orange button.
              primary={!stages.some(({ tilesetUpdates }) => tilesetUpdates?.length)}
              // 판단 1: no question before sending (it only writes the export folder); after it, where it went and what is next.
              // M47: once sent, 「폴더 열기」 sits on the button row beside 「보냄」.
              extra={sentHere(sendable.exportVersion) && graph.kind !== 'effect' ? <OpenFolderButton root={root} assetId={assetId}
                gameId={graph.kind === 'door' ? otherGame : undefined} onError={setFolderError} /> : null}
              after={<>{graph.kind === 'door' ? gamePicker : null}
                {sentHere(sendable.exportVersion) ? graph.kind === 'effect' ? <EffectSendNext showInstall={false} again={(sendable.exportVersion ?? 0) > 1} /> : null
                  : graph.kind === 'effect' && game ? <EffectSendTodo root={root} assetId={assetId} version={sendable.version} defaultGameId={game.gameId} /> : roomWarning}</>}
              why={sentHere(sendable.exportVersion)
                ? sentSuccess(graph.kind === 'background' ? 1 : 0, 0)
                : stage.sendWhy ? stage.sendWhy
                : gameError ? `내보내기 상태를 읽지 못했습니다(${gameError}). 위의 「다시 읽기」를 눌러 주세요.`
                  : game ? null : '내보내기 상태를 읽는 중입니다…'}
              busy={p.busy}
              onConfirm={() => void sendToGame()}
              onEdit={onEditor}
              editLabel={editLabel}
              editWhy={editWhy}
              error={sendError?.version === sendable.version ? sendError.text : folderError}
            />
          ) : step?.kind === 'confirm' ? null : traits.character && stage.confirmWhy !== null && !bodySideRun ? (
            // M20 3: nothing to confirm, so no card fixed at the bottom over 다시 요청: why, in the cards' flow,
            // unless 「할 일」 says it already (확정했습니다, 렌더할 차례입니다).
            !confirmNote && !editOnly ? null : <section className="card confirm-note">
              {confirmNote ? <p className="confirm-text">{confirmNote}</p> : null}
              {editOnly}
            </section>
          ) : stage.gridRedraw && !going && !waiting ? (
            <ConfirmCard text={stage.gridRedraw.text} label={stage.gridRedraw.label} why={pickedWorker.why} busy={p.busy}
              onConfirm={redrawOnGrid} onEdit={null} editLabel="" />
          ) : pickedDesign?.pixel === 'design' && !stage.draft?.layered ? (
            <section className="card confirm-card">
              <div className={stage.draft?.originalSize ? 'two-btn' : 'one-btn'}>
                <button className="btn btn-primary" disabled={!!dotsWhy} onClick={() => void drawDots(pickedDesign.id)}>도트로 그리기</button>
                {stage.draft?.originalSize && <button className="btn" disabled={p.busy || going || waiting || !!stage.blocked}
                  onClick={() => void useOriginal()}>시안 그대로 쓰기 · {pickedDesign.width}×{pickedDesign.height}</button>}
              </div>
              <p className="hint">{stage.draft?.originalSize
                ? '시안을 그대로 쓰면 도트 크기가 게임 화면과 다를 수 있습니다.'
                : '게임 화면 크기에 도트로 새로 그립니다. 몇 분 걸립니다.'}</p>
              <div className="two-btn">
                <button className="btn" disabled={!!dotsWhy} onClick={() => void drawDots(pickedDesign.id, 'split')}>겹으로 나누기</button>
                <button className="btn" disabled={!!dotsWhy} onClick={() => void drawDots(pickedDesign.id, 'draw')}>겹마다 그리기</button>
              </div>
              {dotsWhy && <p className="hint">{dotsWhy}</p>}
            </section>
          ) : (
            <ConfirmCard
              text={confirmWords}
              label={`${confirmLabel(stage, next)}${kindDesign.confirmTake ? ' · 픽셀화 결과' : kindDesign.again ? ' · 시안 그대로' : ''}`}
              why={kindDesign.why ?? (kindDesign.again && stage.confirmWhy === ALREADY_CONFIRMED ? null : stage.confirmWhy) ?? kindDesign.asIsWhy ?? (stage.confirmReason && !confirmReason.trim() ? '확정 까닭 필요' : null)}
              busy={p.busy}
              primary={!step?.primary}
              onConfirm={() => void confirm()}
              onEdit={editInTodo && traits.character ? null : onEditor}
              editLabel={editLabel}
              editWhy={editWhy}
            />
          )}
        </aside>}
      </div>
      </CharacterStageFrame>
    </div>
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
      <ol className="strip-row">
        {stages.map((s, i) => {
          const chip = stageChip(s, stageRun(s, runs), stages, runs)
          const direction = partsStageDirection(s.def.id)
          return (
            <li key={s.def.id} className={direction ? 'strip-item strip-item-direction' : 'strip-item'}>
              {i > 0 ? <span className="strip-arrow" aria-hidden="true">›</span> : null}
              <button type="button" className="strip-box" title={s.def.label} aria-current={s.def.id === current ? 'step' : undefined} onClick={() => onStage(s.def.id)}>
                <span className="strong">
                  {direction ? <span className="strip-direction-name">{RIG_DIRECTION_WORDS[direction]} 부위</span> : s.def.label}
                  {s.def.id === current ? ' · 보는 중' : ''}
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
  return `옮긴 픽셀 ${counts.moved.toLocaleString()}개 · 가려진 칸 ${counts.hidden.toLocaleString()}개 · 옮긴 점 ${counts.points.toLocaleString()}개`
}
