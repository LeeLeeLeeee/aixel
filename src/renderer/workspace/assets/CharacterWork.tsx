import { MotionImportDialog } from './MotionImportDialog'
import { initialPoseBase } from '../../../shared/initialPose'
import { roomWords } from '../../../shared/motionPlan'
import { isGameMotionName } from '../../../shared/gameMotionNames'
import { useGameInfo } from '../../stage/StageScreen'
import { rigChainInfo, RigChainQuestion, useRigChain, useRigChainBehind } from '../../stage/RigChainCard'
import type { CharacterTodo } from '../../../shared/characterTodos'
import { CharacterStageContext } from './CharacterStage'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type CharacterStep, characterGoal, characterSteps, nextAfterBasis, nextAfterDirections, standingMotion, standsInGame, usesCharacterMap } from '../../../shared/characterSteps'
import { designSourceKey } from '../../stage/tasks/DesignImprove'
import { useDesignRedrawView } from '../../stage/tasks/DesignRedraw'
import { taskStopped } from '../../stage/stageModel'
import { generationMessage, isEnded, mapWords, runFailureWords, stageRun, stepWords, withGenerationNotice } from '../../stage/words'
import { DIRECTIONS_MODEL_WHY, type CharacterTasksView } from '../../../shared/characterTasks'
import { LAYERS_STAGE } from '../../../shared/characterLayers'
import { MANNEQUIN_STAGE } from '../../../shared/mannequin'
import type { MotionList, MotionSummary, MotionView, PickInfo, PickReplan } from '../../../shared/motions'
import { templatesFor, type MotionTemplate } from '../../../shared/motionTemplates'
import { DIRECTION_WORDS, DIRECTIONS_STAGE, directionPartsStage, partsStageDirection, type Direction } from '../../../shared/rig'
import { Editor, type MotionCutEditor } from '../../editor/Editor'
import { saveTool, useRunChoice } from '../../common/RunChoice'
import { CharacterStageFrame } from '../../stage/CharacterStageFrame'
import { RUN_TOOL_LABELS, type RunView, type RunWorker } from '../../../shared/runs'
import { MODEL_FIRST, pickRedoStep, TEMPLATE_BUILD } from '../../../shared/motions'
import { paintedCutIndex } from './motionDrawing'
import type { TodoFocus } from '../../../shared/characterTodos'
import { useAssetRunsRead } from '../../common/TopBar'
import { motionConfirmWhy, splitCells } from '../../stage/motionChecks'
import { readFitWarnings, type FitRead } from './fitRead'
import { clearMotionRedoDraft, getMotionRedoRules, keepMyRedoDraft, loadMotionRedoDrafts, motionRedoConflict, motionRedoDraftKey, motionRedoDraftsState, motionRedoReason, motionRedoSaveProblem, onMotionRedoDrafts, readMotionRedoDraft, saveMotionRedoDraft, showOtherRedoDraft } from '../../stage/motionRedoReason'
import { useRunReview } from '../../stage/useRunReview'
import { checkFailure } from '../../stage/useStageChecks'
import { OpacityControl } from '../../common/OpacityControl'
import { isMotionStage, isPictureRigIssue, motionPictureWords } from '../../../shared/motions'
import { characterTaskGroups, designTabs, type CharacterTabState } from '../characterTabs'
import { WorkspaceFrame } from '../WorkspaceFrame'
import { arrangeChecks, blockCheck } from '../checkList'
import type { CharacterNavigation, WorkspaceCheck, WorkspaceCommand, WorkspaceTask } from '../contract'
import type { TimelineRow } from '../timeline/types'
import { SendStep } from './SendStep'
import { LayersWork } from './LayersWork'
import { CutLayersWork, cutLayersOf, type OffLimb } from './CutLayersWork'
import { TrailStep } from './trail/TrailStep'
import { SendBox } from './SendBox'
import { usePoseWork } from './usePoseWork'
import { reconnectingWords, RUN_END_WORDS, runEndWords } from '../runEndWords'
import { directionsToDraw, liveStop, motionRunEnd, pressEnd, pressResult, pressRun, pressStopStage, runEndWhy, type LeftResult } from './motionRunEnd'
import { messageOf, usePlanWork } from './usePlanWork'
import { SendStride, slipRow, useStrideWork } from '../stride/useStrideWork'
import { MotionPolishWork } from './MotionPolishWork'
import { SequenceWork } from '../sequence/SequenceWork'
import { MotionCompareWork } from './MotionCompareWork'
import { MotionPoseWork } from './MotionPoseWork'
import { noIdleTemplate, type PoseSession } from '../../../shared/motionPose'
import { useMotionSource } from './MotionSource'
import { BlocksWork, type BlocksStage } from './blocks/BlocksWork'
import { useBlockSaveRevision } from './blocks/useBlocks'
import type { CanvasAt, CharacterSlots } from './types'

const PARTS = '06-parts'
const JOINTS = '05-joints'
/** The templates offered first, in the order of the design (걷기 · 대기 · 뛰기 · 공격). */
const FIRST = ['걷기', '대기', '뛰기', '공격']

/** Where the character's work screen is: the pose, a motion's cuts, or making a new motion over the pose. */
export type CharacterPlace = { kind: 'stage'; stageId: string } | { kind: 'layers' } | { kind: 'blocks' } | { kind: 'pose' } | { kind: 'joints' } | { kind: 'trail' } | { kind: 'motion'; stageId: string; frameId?: string }
  /** `resume`: the stopped (or going) press of that name goes on here; without it a source of that name is picked. */
  | { kind: 'new'; name: string; resume?: boolean; stageId?: string; standing?: boolean }

/** What the screen was asked to open (App); a null motion stage opens the first motion with cuts. */
export type CharacterWant = { kind: 'stage'; stageId: string } | { kind: 'layers' } | { kind: 'blocks'; fromModel?: true } | { kind: 'pose'; resume: boolean } | { kind: 'joints' } | { kind: 'motion'; stageId: string | null; frameIds?: string[]; currentCut?: boolean; todoFocus?: TodoFocus; showResult?: boolean }

interface Read {
  tasks: CharacterTasksView
  list: MotionList
}

/** The place a character's work screen was left on (app side, like the editor's place; not the library's records). */
const lastKey = (root: string, assetId: string): string => `aixel.workspace.character:${root}|${assetId}`
const placeKey = (place: CharacterPlace): string => place.kind === 'motion' ? place.stageId : place.kind === 'new' ? `${place.resume ? 'resume' : 'new'}:${place.name}` : place.kind

/** Base motions (a direction's motion follows its base by name) in the order made. */
function baseMotions(list: MotionList): MotionSummary[] {
  return list.motions.filter(({ direction }) => !direction)
}

type Job = PickInfo['jobs'][number]
type Step = NonNullable<Job['steps']>[number]
const waitingToBuild = (step: Step): boolean => step.state === 'waiting' || step.state === 'stopped'

function directionReady(list: MotionList, dir: Direction): boolean {
  return !!list.pick?.ready.find(({ stageId }) => stageId === directionPartsStage(dir))?.version
}

function canResume(list: MotionList, j: Job): boolean {
  return !j.running && !pickRedoStep(j.steps) && (!!j.steps?.some((s) => s.state === 'waiting' || (s.state === 'stopped' && s.retry))
    || j.later.some((dir) => directionReady(list, dir)))
}

function unfinishedJob(list: MotionList, name: string): Job | null {
  const j = list.pick?.jobs.find((x) => x.name === name)
  return j && !j.running && (j.stop || j.later.length || j.steps?.some(waitingToBuild)) ? j : null
}

/** No cuts yet, neither a draft nor a version: the editor has no picture of this motion to open. */
const noCutsYet = (motion: MotionSummary | undefined): boolean => !!motion && motion.version === null && !motion.hasDraft

function motionPlace(list: MotionList, stageId: string): CharacterPlace {
  const motion = list.motions.find((m) => m.stageId === stageId)
  const name = motion?.direction?.of ?? motion?.name
  const job = list.pick?.jobs.find((j) => j.name === name)
  const step = job?.steps?.find((s) => s.stageId === stageId)
  if (step?.redo) return { kind: 'motion', stageId, frameId: step.redo.frameId }
  // A refused 자세 검토 waits on a person, not on 「이어서 만들기」: it is settled on the motion's own place, cuts or not.
  if (step?.refused && !job?.running) return { kind: 'motion', stageId }
  if (name && noCutsYet(motion) && step && (job?.running || waitingToBuild(step))) return { kind: 'new', name, resume: true, stageId }
  return { kind: 'motion', stageId }
}

function stopWords(j: Job, directions: { dir: Direction | null; label: string }[], runs: readonly RunView[]): string {
  const left = directions.filter(({ dir }) => (dir && j.later.includes(dir)) || j.steps?.some((step) => step.dir === dir && waitingToBuild(step)))
    .map(({ label }) => label)
  // W89 a1 리뷰 7: a stop on a result taken or thrown away since is not said any more.
  const stop = liveStop(j, runs)
  const stopped = stop || j.steps?.some((step) => step.state === 'stopped')
  return [stopped ? `「${j.name}」 멈춤` : null, stop?.text, left.length ? `남은 방향 ${left.join(', ')}` : null].filter(Boolean).join(' · ')
}

/**
 * W81 F2b: the motion's checks as the work screen's check list: 계획 검사 and 그림 검사 지적 stop confirming (막힘),
 * 알림 do not; each goes to its cut and cell. The drawn motion's own blocks (아직 안 그린 컷) come first.
 */
function motionChecks(motion: MotionView): WorkspaceCheck[] {
  const cutOf = (frameId: string | undefined): number => frameId ? motion.frames.findIndex(({ id }) => id === frameId) + 1 : 0
  // 리뷰 7: one item per missing cut, going to it.
  const missing: WorkspaceCheck[] = motion.frames.flatMap(({ id, drawn }, i) => drawn?.state === 'missing'
    ? [{ id: `missing-${id}`, level: 'block' as const, label: `컷 ${i + 1} 그림 없음`, where: '', spot: { frameId: id, cells: [] } }] : [])
  const blocks: WorkspaceCheck[] = [...missing, ...(motion.drawnBlocks ?? []).filter((text) => !missing.length || !/안 그린 컷/.test(text))
    .map((text, i) => blockCheck(text, i, motion.aiPlan?.cuts))]
  const issues: WorkspaceCheck[] = (motion.rigFailures ?? []).map((issue, i) => {
    const frameId = issue.cell?.frameId ?? issue.frameId
    const n = cutOf(frameId)
    const picture = !issue.notice && !issue.recheck && isPictureRigIssue(issue)
    return {
      id: `issue-${i}`, level: issue.notice ? 'warn' : 'block', label: `${picture ? '그림 검사 · ' : ''}${splitCells(issue.text).head}`,
      where: [n ? `컷 ${n}` : null, issue.cell ? `픽셀 ${issue.cell.x}, ${issue.cell.y}` : null].filter(Boolean).join(' · '),
      spot: frameId ? { frameId, cells: issue.cell ? [{ x: issue.cell.x, y: issue.cell.y }] : [] } : undefined
    }
  })
  return [...blocks, ...issues.filter((c) => c.level === 'block'), ...issues.filter((c) => c.level === 'warn')]
}

/**
 * A run's candidate over its cut (리뷰 3: a turned motion's new cut too, whose change is in the rig layer, not in
 * changed cells): the result's picture of the AI cut. A one-cut request's picture is that cut at the canvas's size; a
 * request of several cuts has every cut on one sheet (`motionPreview`), cut `index` at its place.
 */
function CandidatePicture({ src, at, index, opacity }: { src: string; at: CanvasAt; index: number; opacity: number }): React.JSX.Element {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const columns = size ? Math.max(1, Math.round(size.w / at.width)) : 1
  const single = !!size && size.w === at.width && size.h === at.height
  const col = single ? 0 : index % columns
  const row = single ? 0 : Math.floor(index / columns)
  return (
    <div className="wa-candidate" aria-label="후보" style={{ width: at.width * at.zoom, height: at.height * at.zoom, opacity: opacity / 100, transform: at.flip ? 'scaleX(-1)' : undefined }}>
      <img src={src} alt="" draggable={false} onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
        style={{ width: (size?.w ?? at.width) * at.zoom, height: (size?.h ?? at.height) * at.zoom, left: -col * at.width * at.zoom, top: -row * at.height * at.zoom,
          visibility: size ? 'visible' : 'hidden' }} />
    </div>
  )
}

/** The motion stage of `name` in `dir` (null: the base direction). */
function motionIn(list: MotionList, name: string, dir: Direction | null): MotionSummary | null {
  return list.motions.find((m) => dir ? m.direction?.dir === dir && m.direction.of === name : !m.direction && m.name === name) ?? null
}

/**
 * W81 F 캐릭터 작업 화면: 자세 확인, 첫 동작, 동작 컷과 게임에 보내기를 한 작업 화면에서. The picture is always the
 * editor's (06 부위 for the pose, the motion's own stage for its cuts); this screen picks which, says the path's choices
 * (「걷기 ▾ · 기준 방향 ▾」), the tasks, the next action, and runs the same commands as the old screens: the task's
 * confirm, 「이 캐릭터에 만들기」 with a 기본 동작, and the old send.
 */
export function CharacterWork(props: Omit<Parameters<typeof CharacterWorkSurface>[0], 'showMotionImport'>): React.JSX.Element {
  const [finishImport, setFinishImport] = useState<((stageId: string) => void) | null>(null)
  return <>
    <CharacterWorkSurface {...props} showMotionImport={done => setFinishImport(() => done)} />
    {finishImport && <MotionImportDialog root={props.root} assetId={props.assetId} close={() => setFinishImport(null)} done={stageId => {
      setFinishImport(null)
      finishImport(stageId)
    }} />}
  </>
}

function CharacterWorkSurface({ showMotionImport, assetName, checkFocus, onTodo, children, keyboardTarget, root, assetId, want, onLibrary, onPortrait, onStage, onOld, onInspect, onRecut, onWorkPlace, onSendDetails, onModel, onBody, onBodyCopy, onEditBody }: {
  root: string
  assetId: string
  want: CharacterWant
  assetName: string
  checkFocus?: Extract<TodoFocus, { kind: 'check' }>
  onTodo: (todo: CharacterTodo, mapped: boolean, fromStage: string) => void
  children?: React.ReactNode
  keyboardTarget: { current: string | null }
  onWorkPlace: (current: { assetId: string; stageId: string } | null) => void
  onPortrait: (fields: import('../../library/NewAssetScreen').PortraitFields) => void
  onLibrary: () => void
  onSendDetails: (confirmOld: boolean) => void
  onModel: () => void
  onBody: (id: string, stageId?: string) => void
  onBodyCopy: (id: string) => void
  onEditBody: React.ComponentProps<typeof import('../../stage/tasks/PoseParts').PoseParts>['onEditor']
  /** A task the work screen does not draw yet (디자인, 픽셀): its own screen. */
  onInspect: (stageId: string, fromTask: string) => void
  onStage: (stageId: string) => void
  onOld: (stageId: string) => void
  /** The 울타리 changed: the pose task cuts the parts again (its choices and comparison). */
  onRecut: () => void
  showMotionImport: (done: (stageId: string) => void) => void
}): React.JSX.Element {
  const [read, setRead] = useState<Read | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [place, setPlace] = useState<CharacterPlace | null>(want.kind === 'stage' ? want : null)
  const [sendOpen, setSendOpen] = useState(false)
  const [dir, setDir] = useState<Direction | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  /** `taken`: a result was taken; confirming the motion says more than that. */
  const [note, setNoteAt] = useState<{ text: string; at: string; runId?: string; taken?: boolean } | null>(null)
  /** Bumped after a confirm or a build so the editor opens the stage again. */
  const [opened, setOpened] = useState(0)
  const pickedPart = useRef<string>(undefined)
  /** The motion a 「○○ 만들기」 started: opened when its build is done. */
  const [building, setBuilding] = useState<{ name: string; dir: Direction | null } | null>(null)
  /** The AI that draws the new motion's cuts, as on the old 「이 캐릭터에 만들기」. */
  const runChoice = useRunChoice('none', null, { root, assetId })
  const { runs, read: runsRead, failed: runsFailed } = useAssetRunsRead(root, assetId)
  /** The runs as now, for answers that come after the render they were asked in (the build's settling). */
  const runsNow = useRef(runs)
  runsNow.current = runs
  const redoRunIds = runs.filter(({ task, state, decision }) => (task.kind === 'redo' || task.kind === 'stage')
    && (state === 'queued' || state === 'running' || (state === 'done' && decision === 'waiting')))
    .map(({ runId }) => runId).join(',')
  // A successful recheck changes what can be confirmed without changing the pose draft.
  const poseCheckRunIds = runs.filter(({ task, state, worker, target }) => task.kind === 'check' && state === 'done'
    && worker.type === 'app' && [MANNEQUIN_STAGE, JOINTS, PARTS].includes(target.stageId))
    .map(({ runId }) => runId).join(',')
  /** The open motion's review and confirm state, read again for each draft and when its runs end. */
  const [motion, setMotion] = useState<MotionView | null>(null)
  const [poses, setPoses] = useState<{ session: PoseSession; details: boolean; direction?: Direction } | null>(null)
  const poseOpen = poses !== null
  const [draft, setDraft] = useState<string | null>(null)
  /** The motion editor's newest edit step (an AI-planned motion: its words change no picture). */
  const [historyTop, setHistoryTop] = useState<string | null>(null)
  const motionStage = place?.kind === 'motion' ? place.stageId : null
  const [handStage, handEdit] = useState<string | null>(null)
  /** W201 이어 보기 is open from this motion. */
  const [sequenceStage, setSequence] = useState<string | null>(null)
  /** W233 부위 바꾸기 is open from this motion. */
  const [cutLayersStage, setCutLayers] = useState<string | null>(null)
  /** W240: the limb it was opened for. */
  const [offLimb, setOffLimb] = useState<OffLimb | null>(null)
  /** W126: the run whose result is looked at on the canvas instead of beside its model sheet. */
  const [onCanvas, setOnCanvas] = useState<string | null>(null)
  const selectedMotion = read?.list.motions.find(({ stageId }) => stageId === motionStage)
  const polishStage = selectedMotion?.poseId ? selectedMotion : undefined
  useEffect(() => { handEdit(null) }, [motionStage])
  const stageRuns = motionStage ? runs.filter((run) => run.target.stageId === motionStage) : []
  const motionRun = stageRuns.find((run) => run.state === 'queued' || run.state === 'running') ?? null
  /** Answers about a motion the person has left are dropped: each is for its own stage only. */
  const motionStageNow = useRef(motionStage)
  motionStageNow.current = motionStage
  const [motionError, setMotionError] = useState<{ stageId: string; reason: string } | null>(null)
  const [motionReads, setMotionReads] = useState(0)
  const takeView = (view: MotionView): void => {
    if (view.stageId !== motionStageNow.current) return
    setMotionError(null)
    setMotion(view)
  }
  /** The last run on this motion, when it failed: why, in its own words. */
  const lastFailure = stageRuns[0]?.state === 'failed' ? stageRuns[0].failure?.reason ?? null : null
  useEffect(() => {
    setMotion(null)
    setMotionError(null)
    if (!motionStage || motionRun || poseOpen) return
    let live = true
    const timer = setTimeout(() => {
      const before = planSaves.current()
      window.aixelMotions.open({ root, assetId, stageId: motionStage }).then((view) => {
        if (live && before !== null && planSaves.current() === before) takeView(view)
      }, (error: unknown) => {
        if (live && before !== null && planSaves.current() === before) setMotionError({ stageId: motionStage, reason: messageOf(error) })
      })
    }, 300)
    return () => { live = false; clearTimeout(timer) }
  }, [root, assetId, motionStage, draft, !!motionRun, poseOpen, polishStage && stageRuns[0]?.decision, polishStage && handStage, motionReads])
  // An edit step that changes no picture (a planned motion's words, or their undo) or 「○○ 확정」 reads the view again in place: the
  // screen keeps the view it has meanwhile, so a press in between is not lost. A read that a plan save overtook is
  // dropped (the save brings its own view).
  const planSaves = useRef<() => number | null>(() => 0)
  const confirmedVersion = selectedMotion?.version ?? null
  useEffect(() => {
    if (!motionStage || motionRun || (historyTop === null && confirmedVersion === null)) return
    let live = true
    const timer = setTimeout(() => {
      const before = planSaves.current()
      window.aixelMotions.open({ root, assetId, stageId: motionStage }).then((view) => {
        if (live && before !== null && planSaves.current() === before) takeView(view)
      }, (error: unknown) => {
        if (live && before !== null && planSaves.current() === before) setMotionError({ stageId: motionStage, reason: messageOf(error) })
      })
    }, 300)
    return () => { live = false; clearTimeout(timer) }
  }, [historyTop, confirmedVersion])
  const motionCutEditor = useRef<MotionCutEditor>(null)
  const draftForCutRequest = (view: MotionView, frameIds: string[]): Promise<string | null> => {
    if (!view.draftHash || view.plan.kind !== 'rig') return Promise.resolve(view.draftHash)
    const editor = motionCutEditor.current
    if (!editor) return Promise.reject(new Error('동작 편집 화면을 다시 열어 주세요.'))
    return editor.rebuildRequestedCuts(frameIds, view.draftHash)
  }
  const onDraft = useCallback((hash: string) => setDraft(hash), [])
  const onHistory = useCallback((top: string) => setHistoryTop(top), [])
  // ── W81 F2b: the motion's checks, cut requests and their candidates on the work screen ──
  /** 「자동 정리」 (보정) of the cuts the app builds again: on unless the person turns it off. */
  const [cleanup, setCleanup] = useState(true)
  /** 「고른 컷만 다시 요청」 being asked on the second line. `refused`: why the app did not send it. */
  const [ask, setAsk] = useState<{ frameIds: string[]; reason?: string; refused?: string; overwrite: boolean; all?: boolean; current?: boolean; followSelection?: boolean } | null>(null)
  const [, refreshAskReason] = useState(0)
  const askKey = (frameIds: string[]): string => motionRedoDraftKey(root, assetId, motionStage, frameIds)
  // issues-final 35: the words written before the app started again (read again when 다시 요청 opens after a failure).
  useEffect(() => onMotionRedoDrafts(() => refreshAskReason((n) => n + 1)), [])
  useEffect(() => { void loadMotionRedoDrafts(root, assetId, motionStage) }, [root, assetId, motionStage, !!ask])
  const [checksSeq, setChecksSeq] = useState(0)
  const followRedoSelection = useCallback((frameIds: string[], current: boolean) => {
    setAsk((previous) => previous?.followSelection && (previous.current !== current
      || previous.frameIds.length !== frameIds.length || previous.frameIds.some((id, index) => frameIds[index] !== id))
      ? { ...previous, frameIds, current, refused: undefined } : previous)
  }, [])
  /** 「몸 틀」 over a motion cut. */
  const [body, setBody] = useState(false)
  const [candidateOpacity, setCandidateOpacity] = useState(70)
  const [confirmReason, setConfirmReason] = useState('')
  // A press (「이어서 만들기」) takes its own results; one built here (startStage) waits for 「받기」.
  const pressing = !!read?.list.pick?.jobs.some((j) => j.running && j.stages.some(({ stageId }) => stageId === motionStage))
  const waitingRun = stageRuns.find((run) => (run.task.kind === 'redo' || (run.task.kind === 'stage' && !pressing)) && run.state === 'done' && run.decision === 'waiting') ?? null
  const candidate = useRunReview(waitingRun?.runId ?? null, `${draft}`)
  // A background read on reopen must not hide an error before the person retries.
  const receiveKey = `${lastKey(root, assetId)}|collect|${waitingRun?.runId}`
  const readErrorKey = receiveKey + '|read'
  useEffect(() => {
    if (candidate.error) localStorage.setItem(readErrorKey, candidate.error)
  }, [readErrorKey, candidate.error])
  const clearReceiveErrors = () => {
    localStorage.removeItem(readErrorKey)
    localStorage.removeItem(receiveKey)
  }
  // issues-final 35: the newest drawn candidate's fit warnings are read from its run (kept in the stage folder), so a
  // discard before the candidate was read, or the app started again, keeps them. They count only when that candidate was
  // drawn on the draft shown now: one made while a cut was changed does not ask its warnings again.
  const fitKey = motionStage && draft ? JSON.stringify([root, assetId, motionStage, draft, stageRuns.map(({ runId, state, decision }) => [runId, state, decision])]) : null
  const [fitRead, setFitRead] = useState<FitRead | null>(null)
  useEffect(() => {
    if (!motionStage || !draft || !fitKey) return
    return readFitWarnings(fitKey, () => window.aixelRuns.redoFitWarnings({ root, assetId, stageId: motionStage }, draft), setFitRead)
  }, [fitKey, !!ask])
  const redoFitWarnings = fitRead?.key === fitKey ? fitRead.warnings : undefined
  // review-runrace 3, 4: a request waits for the stored words and the candidate's warnings its words are made from.
  const draftsState = motionRedoDraftsState(root, assetId, motionStage)
  const redoReadWhy = draftsState === 'loading' ? '저장한 글 읽는 중' : draftsState === 'failed' ? '저장한 글을 읽지 못함 · 다시 열기'
    : fitKey && fitRead?.key !== fitKey ? '맞춤 경고 읽는 중'
      : fitRead?.error ? `맞춤 경고를 읽지 못함 · 다시 열기 (${fitRead.error})` : null
  const redoSaveProblem = motionRedoSaveProblem()
  /** W99 k4 리뷰 1: an AI-planned motion made again on a new 기준 paints over the person's painted cuts only when asked. */
  const [rebaseHand, setRebaseHand] = useState(false)
  useEffect(() => { setAsk(null); setConfirmReason(''); setRebaseHand(false) }, [motionStage])
  // W87: 「고른 컷만 다시 요청」 from elsewhere (the editor's 편집 menu, a 할 일) opens here with its cuts asked, once.
  const askedCuts = useRef(false)
  useEffect(() => {
    if (askedCuts.current || want.kind !== 'motion' || !want.frameIds?.length || motionStage !== want.stageId) return
    askedCuts.current = true
    setAsk({ frameIds: want.frameIds, current: want.currentCut, overwrite: false, followSelection: true })
  }, [motionStage])
  /** W87: 손질 겹침 고르기 (HandCarry): which conflict is shown, and the ones set to 「새 기준」. */
  const [handAt, setHandAt] = useState(0)
  const [handNew, setHandNew] = useState<Record<string, boolean>>({})
  useEffect(() => { setHandAt(0); setHandNew({}) }, [motionStage, motion?.draftHash])
  const todoFocus = want.kind === 'motion' && want.stageId === motionStage ? want.todoFocus : undefined
  const todoFrame = todoFocus?.kind === 'plan' && todoFocus.cut ? motion?.frames[todoFocus.cut - 1]?.id
    : todoFocus?.kind === 'check' ? todoFocus.cell?.frameId ?? todoFocus.frameId : undefined
  useEffect(() => {
    if (todoFocus?.kind === 'check' || todoFocus?.kind === 'plan' || todoFocus?.kind === 'shape') {
      setChecksSeq((seq) => seq + 1)
    }
  }, [todoFocus])
  /** The check list as last read, kept while the motion is read again (the list does not empty for a moment). */
  const shownChecks = useRef<{ stageId: string; checks: WorkspaceCheck[] } | null>(null)
  // 리뷰 1: the pose read again whenever its draft changes; confirming and making wait until it is read.
  const [poseDraft, setPoseDraft] = useState<string | null>(null)
  const [poseReading, setPoseReading] = useState(false)
  const poseSeen = useRef<string | null>(null)
  const onPoseDraft = useCallback((hash: string) => setPoseDraft(hash), [])
  useEffect(() => {
    if (!poseDraft) return
    if (poseSeen.current === null || poseSeen.current === poseDraft) {
      poseSeen.current = poseDraft
      return
    }
    poseSeen.current = poseDraft
    setPoseReading(true)
    let live = true
    const timer = setTimeout(() => { void load().finally(() => { if (live) setPoseReading(false) }) }, 300)
    return () => { live = false; clearTimeout(timer) }
  }, [poseDraft])
  // 리뷰 3: an edit refused after its editor closed is said on the place shown now.
  const selection = useRef({ place, dir })
  selection.current = { place, dir }
  const placeRef = useRef('')
  placeRef.current = place ? placeKey(place) : ''
  const onLost = useCallback((text: string) => setNoteAt({ text: `떠난 화면의 편집 저장 안 됨 · ${text}`, at: placeRef.current }), [])
  // As on the motion screen: the picture review goes to the other model than the one that drew the cuts.
  const builder = motion?.producer ?? null
  const reviewChoice = useRunChoice('none', null, { root, assetId, exclude: builder })
  const review = async (): Promise<void> => {
    if (!motionStage || !motion?.draftHash) return
    setBusy('그림 검토 요청 중')
    try {
      const worker = { type: 'cli' as const, choice: reviewChoice.choice }
      const answer = await window.aixelRuns.startRun({ target: { root, assetId, stageId: motionStage }, task: { kind: 'check', question: '그림만 보고 동작 검토' }, worker, seenDraftHash: motion.draftHash })
      if (!answer.ok) throw new Error(answer.error)
    } catch (e) {
      setNote(messageOf(e))
    } finally {
      setBusy(null)
    }
  }

  const motionTarget = motionStage ? { root, assetId, stageId: motionStage } : null
  /** As on the motion screen: the motion's draft confirmed with its picture notes left on record (or plainly). */
  const confirmMotion = async (leavePictureIssues: boolean): Promise<void> => {
    if (!motionTarget || !motion?.draftHash || busy) return
    setBusy('확정 중')
    try {
      const next = await plan.order.run(async () => {
        const hash = motion.aiPlan ? await plan.order.hash() : motion.draftHash
        if (!hash) throw new Error('확정할 작업본이 없습니다.')
        return window.aixelMotions.confirm(motionTarget, hash, leavePictureIssues, confirmReason)
      })
      takeView(next)
      setConfirmReason('')
      setNote(`${next.name} ${next.version}판 확정${leavePictureIssues ? ` · 그림 검사 지적 ${motion.pictureIssueCount}건 남김` : ''}`)
      setOpened((n) => n + 1)
      void load()
    } catch (e) {
      setNote(messageOf(e))
    } finally {
      setBusy(null)
    }
  }
  /** 「다시 검사」: the app's 동작 검사 of the draft now (as the motion screen's). */
  const recheckMotion = async (): Promise<void> => {
    if (!motionTarget || !motion?.draftHash || busy) return
    const answer = await window.aixelRuns.startRun({ target: motionTarget, task: { kind: 'check', question: '현재 작업본의 동작 검사' },
      worker: { type: 'app', job: 'script', name: '동작 검사' }, seenDraftHash: motion.draftHash })
    if (!answer.ok) setNote(answer.error)
  }
  /** 「고른 컷만 다시 요청」 sent from the second line; its candidate comes back over its cut. */
  const sendRedo = async (frameIds: string[], hand: boolean, reason: string): Promise<void> => {
    if (!motionTarget || !motion?.draftHash || !ask || busy) return
    setBusy('다시 요청 보내는 중')
    try {
      const answer = await plan.order.run(async () => {
        saveTool(runChoice.choice.tool)
        const turned = motion.plan.kind === 'rig' && motion.picture !== 'drawn'
        const seenDraftHash = motion.aiPlan ? await plan.order.hash() : await draftForCutRequest(motion, frameIds)
        return window.aixelRuns.startRun({
          target: motionTarget, worker: { type: 'cli', choice: runChoice.choice }, seenDraftHash,
          task: { kind: 'redo', redo: { kind: 'cuts', frameIds, reason: turned ? '' : reason.trim(), ...(ask.overwrite && hand && { overwriteHand: true }) },
            ...(motion.model && { skipCutCleanup: !cleanup }) }
        })
      })
      if (!answer.ok) throw new Error(answer.error)
      // review-runrace2 9: the request went; words that could not be removed are said so (and tried again).
      await clearMotionRedoDraft(askKey(frameIds)).catch((e: unknown) => {
        throw new Error(`다시 요청은 보냈지만 저장한 글을 지우지 못했습니다(다시 시도 중): ${messageOf(e)}`)
      })
      setAsk(null)
      setNote(`컷 ${motion.frames.flatMap(({ id }, i) => frameIds.includes(id) ? [i + 1] : []).join(', ')} 다시 요청 보냄`)
    } catch (e) {
      const refused = messageOf(e)
      setAsk((now) => now && { ...now, refused })
      setNote(refused)
    } finally {
      setBusy(null)
    }
  }
  /** The candidate taken into the draft (the person's own changes kept, 겹친 픽셀 as picked). */
  const take = async (): Promise<void> => {
    const result = candidate.result
    if (!waitingRun || !result || candidate.picks === null || busy) return
    setBusy('받는 중')
    try {
      const picks = candidate.picks
      const answer = await plan.order.run(() => window.aixelRuns.acceptRun({ runId: waitingRun.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks, destination: 'cells' }))
      if (!answer.ok) throw new Error(answer.error)
      clearReceiveErrors()
      // W99 k4: after a planned motion's first sheet the state place goes on to its next step (검토, 확정). 리뷰 2: a cut
      // whose plan or picture changed while the result waited is not taken; it is named and waits on 「다시 그리기」.
      const skipped = answer.skippedCuts
      const notes = ['후보를 받음']
      if (skipped?.changed.length) notes.push(`보낸 뒤 바뀐 컷 ${skipped.changed.join(', ')} 받지 않음`)
      if (skipped?.empty.length) notes.push(`새 그림 없는 컷 ${skipped.empty.join(', ')}`)
      if (!plan.firstDrawing || notes.length > 1) setNoteAt({ text: notes.join(' · '), at: placeNow, taken: true })
      void load()
    } catch (e) {
      localStorage.setItem(receiveKey, messageOf(e))
    } finally {
      setBusy(null)
    }
  }
  /**
   * W87: the old motion screen's 수습 on this place: 옛 기준 그대로 쓰기 · 새 기준 고르기 (keep / rebase), 손질 겹침의
   * 「고른 대로 정하기」 (chooseHand), and after a 자세 검토 refusal 「그래도 만들기」 (buildPastReview) or the plan sent to
   * the review again 「고친 계획 검토 요청」.
   */
  const motionAct = async (words: string, act: () => Promise<MotionView | void>, done?: string, runId?: string): Promise<void> => {
    if (!motionTarget || busy) return
    setBusy(words)
    try {
      const next = await plan.order.run(act)
      if (next) takeView(next)
      if (done) setNote(done)
      void load()
    } catch (e) {
      setNoteAt({ text: messageOf(e), at: placeNow, runId })
    } finally {
      setBusy(null)
    }
  }
  /** As the old plan form's press: a 기본 동작 is built by the app; a drawn one's pose review goes to the other model. */
  /** With `cuts`: the old screen's 「이어서 만들기」 (the cuts that came back empty or stopped, drawn again). */
  const startStage = async (view: MotionView): Promise<void> => {
    if (!motionTarget) return
    const picked: RunWorker = { type: 'cli', choice: runChoice.choice }
    const worker: RunWorker = view.plan.kind === 'hold' ? { type: 'app', job: 'script', name: '한 장 움직이기' } : view.model?.template ? TEMPLATE_BUILD : picked
    if (worker === picked) saveTool(runChoice.choice.tool)
    const seenDraftHash = view.aiPlan ? await plan.order.hash() : view.draftHash
    const answer = await window.aixelRuns.startRun({ target: motionTarget, worker, seenDraftHash,
      task: { kind: 'stage', ...(view.model && { skipCutCleanup: !cleanup }), ...(view.aiPlan && rebaseHand && { overwriteHand: true }) } })
    if (!answer.ok) throw new Error(answer.error)
  }
  const cancel = async (runId: string): Promise<void> => {
    const answer = await window.aixelRuns.cancelRun(runId)
    if (!answer.ok) setNote(answer.error)
  }
  const discard = async (): Promise<void> => {
    if (!waitingRun || busy) return
    const answer = await window.aixelRuns.discardRun(waitingRun.runId)
    if (answer.ok) clearReceiveErrors()
    setNote(answer.ok ? '후보를 버림' : answer.error)
  }

  const placeNow = place ? placeKey(place) : ''
  const setNote = (text: string, at = placeNow): void => setNoteAt({ text, at })
  const latestLoad = useRef<Promise<Read | null> | null>(null)
  const readOrder = useRef({ started: 0, applied: 0 })
  const load = useCallback((): Promise<Read | null> => {
    const id = ++readOrder.current.started
    const reading = Promise.all([
      window.aixelStages.readCharacterTasks({ root, assetId }),
      window.aixelMotions.list({ root, assetId })
    ]).then(([tasks, list]) => {
      // Pending reads do not supersede a completed snapshot.
      if (id <= readOrder.current.applied) return null
      if (!tasks.ok) throw new Error(tasks.error)
      readOrder.current.applied = id
      const next = { tasks: tasks.view, list }
      setRead(next)
      setError(null)
      return next
    }).catch((e: unknown) => {
      if (reading === latestLoad.current) setError(messageOf(e))
      return null
    })
    latestLoad.current = reading
    return reading
  }, [root, assetId])
  // What is still being read for the character left behind is not this one's.
  useEffect(() => () => { readOrder.current.applied = readOrder.current.started }, [load])
  // One notification per asset change, including meta.json. onStageChanged fires once per stage.
  useEffect(() => window.aixelStages.onCharacterTodosChanged((target) => {
    if (target.root === root && target.assetId === assetId) void load()
  }), [root, assetId, load])
  const blockSaveRevision = useBlockSaveRevision(root, assetId)
  useEffect(() => { void load() }, [load, redoRunIds, poseCheckRunIds, blockSaveRevision])

  const posePrepared = !!read?.tasks.stages.some(({ def, versions, draft }) => def.id === PARTS && (versions.length > 0 || !!draft))
  // A 05 made before 06 failed opens too.
  const jointsPrepared = !!read?.tasks.stages.some(({ def, versions, draft }) => def.id === JOINTS && (versions.length > 0 || !!draft))
  const hasMannequin = !!read?.tasks.graph.stages.some(({ id }) => id === MANNEQUIN_STAGE)
  const legacyRig = !!read && (jointsPrepared || posePrepared) && !hasMannequin

  // The first place, once read: the asked motion, the first motion, or the pose (no motion yet: making the first).
  useEffect(() => {
    if (!read || place) return
    const motions = baseMotions(read.list)
    // Back on the same character: the motion it was left on (the editor brings back its cut, layer and zoom).
    const left = localStorage.getItem(lastKey(root, assetId))
    // Left while a motion was being made: back on its progress and 「그만두기」.
    const goingOn = read.list.pick?.jobs.find((j) => j.running)
    const open = (stageId: string): void => {
      setDir(read.list.motions.find((m) => m.stageId === stageId)?.direction?.dir ?? null)
      setPlace(motionPlace(read.list, stageId))
    }
    // 리뷰 8: only a plain opening (the library's row) goes back to where the character was left.
    const resume = want.kind === 'pose' && want.resume
    if (want.kind === 'blocks') return setPlace({ kind: 'blocks' })
    if (want.kind === 'layers') return setPlace({ kind: 'layers' })
    if (goingOn && (resume || (want.kind === 'motion' && !want.stageId))) return setPlace({ kind: 'new', name: goingOn.name, resume: true })
    if (resume && left && read.list.motions.some(({ stageId }) => stageId === left)) return open(left)
    // W82 I5 (2차 리뷰 6): 덩어리 is the first work of the body; a character with no 관절 yet opens there (not on the
    // 첫 맞춤 page, which has no tabs), and the automatic calculation waits while it is open.
    const touched = read.tasks.stages.some(({ def, versions }) => def.id === '04-touch' && versions.length > 0)
    if (!legacyRig && !jointsPrepared && touched && (want.kind === 'joints' || (want.kind === 'pose' && !posePrepared))) return setPlace({ kind: 'blocks' })
    if (want.kind === 'joints') return setPlace({ kind: legacyRig && !jointsPrepared ? 'pose' : 'joints' })
    if (want.kind === 'motion') {
      // A cut request is for this very stage, also when its motion is unfinished.
      if (want.stageId && (want.frameIds?.length || want.todoFocus || want.showResult)) {
        setDir(read.list.motions.find((m) => m.stageId === want.stageId)?.direction?.dir ?? null)
        return setPlace({ kind: 'motion', stageId: want.stageId })
      }
      const stageId = want.stageId ?? (motions.find(({ hasDraft, version }) => hasDraft || version !== null) ?? motions[0])?.stageId
      return stageId ? open(stageId) : setPlace({ kind: 'new', name: '걷기' })
    }
    if (legacyRig && !posePrepared) {
      return setPlace({ kind: 'joints' })
    }
    const poseDone = read.tasks.pose?.status === 'confirmed'
    // W89 a1 리뷰 8: with the other directions still to draw, the pose (its 「방향 그림」) opens, not the first motion.
    setPlace(resume && poseDone && motions.length === 0 && !directionsToDraw(read.tasks) ? { kind: 'new', name: '걷기' } : { kind: 'pose' })
  }, [read, place, want, root, assetId, legacyRig, jointsPrepared, posePrepared])
  useEffect(() => {
    if (!place) return
    if (place.kind === 'motion') localStorage.setItem(lastKey(root, assetId), place.stageId)
    else if (place.kind !== 'stage') localStorage.removeItem(lastKey(root, assetId))
  }, [place, root, assetId])

  // While a motion is being made, read again every second; open it when its build is done.
  // A press going on that this screen did not start (it was left meanwhile, or 「그래도 만들기」 went on with it).
  const goingName = read?.list.pick?.jobs.find((j) => j.running)?.name ?? null
  useEffect(() => {
    if (goingName && !building) setBuilding({ name: goingName, dir })
  }, [goingName, !building])
  const buildingNow = useRef(building)
  buildingNow.current = building
  const settleBuilding = (next: Read | null): void => {
    // Another reading settled this press already, or the person went on from it.
    if (buildingNow.current !== building) return
    const done = building && next?.list.pick?.jobs.find((j) => j.name === building.name)
    if (!done || done.running) return
    const made = done.steps?.find((step) => step.dir === building.dir) ?? done.steps?.find((step) => step.dir === null)
    if (made?.state === 'queued' || made?.state === 'running') return
    setBuilding(null)
    const directions = next?.list.pick?.directions ?? []
    // W89 a1: the drawing the press stopped on (its 크기·잘림 check) opens on its direction, the candidate over its cuts:
    // only from the place waiting on the press (리뷰 2). A motion being edited stays; the screen shown says it.
    const result = pressResult(done, runsNow.current)
    const waitingPlace = placeRef.current === `new:${done.name}` || placeRef.current === `resume:${done.name}`
    if (result && !waitingPlace) {
      if (placeRef.current !== result.stageId) {
        const where = directions.find((d) => d.dir === result.dir)?.label ?? '기준 방향'
        setNoteAt({ text: `「${done.name}」 ${where} · ${RUN_END_WORDS[result.checkStopped ? 'checkStopped' : 'waiting']}`, at: placeRef.current })
      }
      return
    }
    // Only the place waiting on the press moves on with it, not another motion opened meanwhile.
    if (!waitingPlace && !done.stages.some(({ stageId }) => stageId === placeRef.current)) return
    setNoteAt(made?.state === 'built' && done.stop
      ? { text: stopWords(done, directions, runsNow.current), at: made.stageId } : null)
    if (result) return openResult(result)
    const boundary = done.steps?.find((step) => step.loop?.length === 2)
    if (boundary) {
      setDir(boundary.dir)
      return setPlace({ kind: 'new', name: building.name, resume: true, stageId: boundary.stageId })
    }
    const stopped = pressStopStage(done, runsNow.current)
    if (stopped) {
      setDir(stopped.dir)
      const refused = done.steps?.some((step) => step.stageId === stopped.stageId && step.refused)
      return setPlace(refused ? { kind: 'motion', stageId: stopped.stageId } : { kind: 'new', name: done.name, resume: true })
    }
    if (made?.refused) setDir(made.dir)
    if (made?.state === 'built' || made?.refused) setPlace({ kind: 'motion', stageId: made.stageId })
    else setPlace({ kind: 'new', name: building.name, resume: true })
  }
  /** A result a press left: its direction's motion, where the candidate is over its cuts and 「받기」 takes it. */
  const openResult = (result: LeftResult): void => {
    setSendOpen(false)
    setDir(result.dir)
    setPlace({ kind: 'motion', stageId: result.stageId })
  }
  useEffect(() => {
    if (!building) return
    let live = true
    const timer = setInterval(() => {
      void load().then((next) => { if (live) settleBuilding(next) })
    }, 1000)
    return () => { live = false; clearInterval(timer) }
  }, [building, load])

  // One target object per stage: the editor opens its session again when the target changes.
  const [pickParts, setPickParts] = useState(false)
  useEffect(() => { if (place?.kind !== 'joints') setPickParts(false) }, [place?.kind])
  // A new plan can open before the refreshed list arrives. Only open the motion editor for a known picture.
  const noCuts = place?.kind === 'motion' && (!selectedMotion || noCutsYet(selectedMotion))
  const editorStage = place?.kind === 'layers' ? LAYERS_STAGE : place?.kind === 'motion' && !noCuts ? place.stageId : place?.kind === 'joints' && !pickParts ? JOINTS
    : !posePrepared && (noCuts || place?.kind === 'new') ? '04-touch' : PARTS
  const workStage = motionStage ?? (place?.kind === 'joints' || place?.kind === 'pose' ? editorStage : null)
    ?? (place?.kind === 'new' ? place.stageId : null)
  useEffect(() => onWorkPlace(workStage ? { assetId, stageId: workStage } : null), [assetId, onWorkPlace, workStage])
  const target = useMemo(() => ({ root, assetId, stageId: editorStage }), [root, assetId, editorStage])
  const fit = read?.list.pick?.fit ?? null
  const [withoutPack, setWithoutPack] = useState<string | null>(null)
  const directionPack = fit?.template === 'crawler' ? {
    omit: withoutPack === assetId,
    toggle: () => setWithoutPack(current => current === assetId ? null : assetId)
  } : undefined
  const templates = useMemo(() => fit ? templatesFor(fit) : [], [fit])
  // W81 joint: the pose's work (마네킹, AI 모형 맞추기, 다시 계산, 확정) on the 관절 and 자세 확인 places. The editor's
  // document ahead of the pose as read (an edit just made): nothing is confirmed or worked out on the old reading.
  const editorStageRead = read?.tasks.stages.find(({ def }) => def.id === editorStage)
  const editorAhead = !!poseDraft && poseDraft !== (editorStageRead?.draft?.documentHash ?? editorStageRead?.versions.at(-1)?.documentHash ?? poseDraft)
  const poseDraftNow = useRef<string | null>(null)
  poseDraftNow.current = poseDraft
  const reloadPose = async (editor: boolean): Promise<void> => {
    let reading = load()
    let next = await reading
    // A watcher read can supersede the explicit reload after a part review changes the confirmation hash.
    while (latestLoad.current && latestLoad.current !== reading) {
      reading = latestLoad.current
      next = await reading
    }
    if (!editor || !next) return
    // The stage under the open editor changed by the work (not by the editor): it opens again on the new draft.
    const hash = next.tasks.stages.find(({ def }) => def.id === editorStage)?.draft?.documentHash ?? null
    if (hash && hash !== poseDraftNow.current) setOpened((n) => n + 1)
  }
  // 첫 맞춤 (no 관절 yet): the 관절 and 부위 are worked out from the 모형 by themselves, and the 관절 place opens on them.
  const firstFit = !!read && !legacyRig && !jointsPrepared
  const wasFirstFit = useRef(false)
  useEffect(() => {
    if (place?.kind !== 'pose' && place?.kind !== 'joints') return
    if (firstFit) wasFirstFit.current = true
    else if (wasFirstFit.current) {
      wasFirstFit.current = false
      if (place.kind === 'pose') setPlace({ kind: 'joints' })
    }
  }, [firstFit, place?.kind])
  const mapped = !!read && usesCharacterMap(read.tasks)
  const bodyPlace = mapped && (place?.kind === 'joints' || place?.kind === 'pose')
  const chainKey = read?.tasks.stages.map(({ versions }) => versions.at(-1)?.version ?? 0).join(':') ?? ''
  const chainBehind = useRigChainBehind(root, assetId, bodyPlace, chainKey)
  const openChainStage = (id: string, note?: string) => {
    const kind = id === JOINTS ? 'joints' : id === PARTS ? 'pose' : 'blocks'
    setPlace({ kind })
    if (note) setNote(note, placeKey({ kind }))
    void reloadPose(false)
  }
  const chain = useRigChain({
    root, assetId, busy: !!busy, setBusy: (running) => setBusy(running ? '뒤 단계 이어서 만드는 중' : null),
    onStage: openChainStage
  })
  const directionModel = mapped && place?.kind === 'stage' && place.stageId === DIRECTIONS_STAGE &&
    read.tasks.stages.some(({ def, redoWhy }) => def.id === DIRECTIONS_STAGE && redoWhy === DIRECTIONS_MODEL_WHY)
  const poseWork = usePoseWork({
    root, assetId, active: !legacyRig && (place?.kind === 'joints' || place?.kind === 'pose' || (mapped && place?.kind === 'blocks')), autoCalc: (place?.kind === 'joints' && !pickParts) || (!mapped && firstFit), tools: (place?.kind === 'joints' && !pickParts) || firstFit,
    tasks: read?.tasks ?? null, list: read?.list ?? null, runs, runChoice, busy, setBusy,
    setNote: (text) => setNoteAt({ text, at: placeRef.current }), reload: reloadPose, reading: poseReading || editorAhead,
    mapped, modelPlace: directionModel || (mapped && place?.kind === 'blocks'), onModel, onBody,
    onJoints: () => setPlace((current) => current?.kind === 'blocks' ? { kind: 'joints' } : current),
    confirm: (note) => confirmPose(note)
  })

  const toBlocks = () => {
    setNote('동작 자세를 만들려면 먼저 모형을 맞춰 주세요.', 'blocks')
    setPlace({ kind: 'blocks' })
  }
  const goingNow = read?.list.pick?.jobs.find((j) => j.running) ?? null
  const source = useMotionSource({
    runs, pickAI: runChoice,
    standing: place?.kind === 'new' && !!place.standing, onBlocks: toBlocks, onPose: (session, details) => setPoses({ session, details }),
    root, assetId, list: read?.list ?? null, seed: place?.kind === 'new' ? place.name : '걷기',
    busy, buildingName: place?.kind === 'new' && place.name === (building?.name ?? goingNow?.name) ? place.name : null, setBusy, setNote: (text) => setNote(text),
    onResume: (name) => {
      setSendOpen(false)
      const job = read?.list.pick?.jobs.find((j) => j.name === name)
      const result = pressResult(job, runs)
      if (result) return openResult(result)
      const refused = job?.steps?.find((step) => step.refused)
      const stopped = refused ?? pressStopStage(job, runs)
      if (stopped) setDir(stopped.dir)
      setPlace(refused ? { kind: 'motion', stageId: refused.stageId } : { kind: 'new', name, resume: true })
    },
    onPick: (name) => {
      setSendOpen(false)
      // A press of this name shown as ended: its last reading must not take the screen back from the source picked now.
      if (!goingNow && building?.name === name) setBuilding(null)
      setPlace({ kind: 'new', name })
    },
    here: place?.kind === 'new' && !place.resume && !sendOpen && !poses,
    reload: load
  })
  const [shorter, setShorter] = useState<{ key: string; keep: string[] } | null>(null)
  /** The poses `made` is drawn from: its own copy, or for an older motion one made from its cuts. */
  const openPose = (made: MotionSummary, direction = made.direction?.dir): void => {
    setBusy('자세 여는 중')
    void window.aixelMotions.pose({ root, assetId }, made.drawnFrom ? { type: 'open', id: made.drawnFrom }
      : { type: 'migrate', name: made.direction?.of ?? made.name, ...(direction && { dir: direction }) })
      .then((session) => setPoses({ session, details: false, direction }), (error: unknown) => setNote(messageOf(error)))
      .finally(() => setBusy(null))
  }
  const poseCommand = (made: MotionSummary): WorkspaceCommand => !source?.context && !read?.list.pick?.fit
    ? { id: 'blocks', label: '모형 맞추기', run: toBlocks, disabledWhy: busy }
    : { id: 'to-pose', label: '자세 정하기', run: () => openPose(made), disabledWhy: busy }
  /** A press of the old way (부위를 돌려 만들기) that stopped before this motion's cuts: it may still go on so. */
  const stoppedBuild = !!selectedMotion?.turned && !selectedMotion.hasDraft && !motion?.upstreamChanged &&
    !!read && !!unfinishedJob(read.list, selectedMotion.direction?.of ?? selectedMotion.name)
  const toPose = selectedMotion?.poseFirst && !stoppedBuild ? poseCommand(selectedMotion) : null
  // W99 k4 ②안: a planned motion's plan in the cut row, its state and 「그림 만들기」.
  const plan = usePlanWork({
    target: motionTarget, view: motion?.stageId === motionStage ? motion : null, run: motionRun, pose: toPose,
    // Whether a drawing waits is known from both: until then nothing is drawn (and paid for) again.
    reading: motion?.stageId !== motionStage ? (motionError?.stageId === motionStage ? motionError.reason : '동작 읽는 중') : runsRead ? null : '실행 기록 읽는 중',
    runsFailed,
    busy, setBusy, setNote: (text) => setNote(text), clearNote: () => setNoteAt(null), workerWhy: runChoice.why,
    worker: () => { saveTool(runChoice.choice.tool); return { type: 'cli', choice: runChoice.choice } },
    onView: takeView, onFrames: () => setOpened((n) => n + 1),
    onRedraw: busy || motionRun || waitingRun || toPose || runChoice.why || motion?.draftHash !== draft ? undefined : (cutId, reason) => {
      setSendOpen(false)
      const key = askKey([cutId])
      const previous = motion ? readMotionRedoDraft(key, motion.frames) : undefined
      if (motion && previous !== undefined && !previous.includes(reason)) {
        saveMotionRedoDraft(key, [previous, reason].filter(Boolean).join('\n'), motion.frames, [cutId])
      }
      setAsk({ frameIds: [cutId], reason, overwrite: false })
    },
    onLimb: busy || motionRun || waitingRun || motion?.draftHash !== draft ? undefined : (cutId, joints) => {
      setSendOpen(false)
      setOffLimb({ cutId, draftHash: motion.draftHash, joints })
      setCutLayers(motionStage)
    }
  })
  planSaves.current = plan.saves
  const stride = useStrideWork({
    target: motionTarget, motion: motion?.stageId === motionStage ? motion : null, lockedWhy: busy ?? (motionRun ? '실행 중' : waitingRun ? '후보를 받거나 버린 뒤에' : null),
    onView: takeView, onError: (error) => setNote(`발 맞추기 저장 안 됨 · ${messageOf(error)}`)
  })

  const game = useGameInfo(root, assetId, read?.tasks.stages.flatMap((s) => s.versions.map(v => v.exportVersion)).join(',') ?? '')
  const picked = mapped && read.tasks.stages.find(s => s.design)?.design?.pickedId
  const redraw = useDesignRedrawView(root, assetId, !!picked)
  const legacyStage = want.kind === 'stage' || (want.kind === 'blocks' && want.fromModel)
  if (legacyStage && (read ? !mapped : error)) return <>{children}</>
  if (!read || !place) return <main className="page"><p className="hint">{error ? `캐릭터 읽기 실패 · ${error}` : '캐릭터 읽는 중'}</p></main>

  const { tasks, list } = read
  const openStage = mapped ? onStage : onOld
  const motions = baseMotions(list)
  const poseConfirmed = tasks.pose?.status === 'confirmed'
  const canPlan = !!source?.context || poseConfirmed || !!list.pick?.planOnly
  const current = selectedMotion ?? null
  const currentBase = current?.direction ? motionIn(list, current.direction.of, null) : current
  const shownDir = current?.direction?.dir ?? (place.kind === 'new' ? dir : null)
  const going = list.pick?.jobs.find((j) => j.running) ?? null

  const job = place.kind === 'new' && going?.name === place.name ? going : null
  const continuing = place.kind === 'new' && place.resume ? job ?? unfinishedJob(list, place.name) : null
  const selectedRun = place.kind === 'new' ? pressRun(continuing ?? job, place.name, shownDir, runs) : undefined
  const pathBase = currentBase ?? (continuing ? motionIn(list, continuing.name, null) : null)
  const pickDirections = list.pick?.directions.length ? list.pick.directions : [{ dir: null, label: '기준 방향' }]
  const importedDirections = pathBase?.imported ? list.motions.flatMap(({ direction }) =>
    direction?.of === pathBase.name && !pickDirections.some((d) => d.dir === direction.dir)
      ? [{ dir: direction.dir, label: DIRECTION_WORDS[direction.dir] }] : []) : []
  const directions = [...pickDirections, ...importedDirections]
  const dirLabel = directions.find((d) => d.dir === shownDir)?.label ?? '기준 방향'
  const pathJob = list.pick?.jobs.find((j) => j.name === pathBase?.name)
  const draftMotion = (current ?? pathBase)?.canDiscard ? current ?? pathBase : null
  const discardDraft = async (): Promise<void> => {
    if (!draftMotion || busy) return
    setBusy('초안 버리는 중')
    try {
      if (!await window.aixelMotions.discardDraft({ root, assetId, stageId: draftMotion.stageId })) return
      const name = draftMotion.direction?.of ?? draftMotion.name
      setSendOpen(false)
      setDir(null)
      setPlace({ kind: 'new', name })
      setNote(`「${name}」 초안을 버렸습니다`, `new:${name}`)
      await load()
    } catch (error) {
      setNote(messageOf(error))
    } finally {
      setBusy(null)
    }
  }
  const discardWhy = busy ?? (pathJob?.running ? '이 동작 만드는 중' : null)

  const openMotion = (stageId: string): void => {
    setSendOpen(false)
    setDir(list.motions.find((m) => m.stageId === stageId)?.direction?.dir ?? null)
    setPlace(motionPlace(list, stageId))
  }
  const standing = standingMotion(motions)
  const standingBody = tasks.stages.some(({ def, versions }) => def.id === MANNEQUIN_STAGE && versions.length)
  const standingFit = source?.context?.fit ?? fit
  const resting = standingFit?.template === 'crawler'
  const standLabel = resting ? '쉬기' : '서 있기'
  const standWhy = busy ?? (standing || !standingBody || resting ? null
    : !standingFit ? '모형 읽는 중' : templatesFor(standingFit).some(t => isGameMotionName(t.name, 'idle')) ? null : noIdleTemplate)
  const openStanding = (): void => {
    if (standWhy) return
    if (standing) return openMotion(standing.stageId)
    setSendOpen(false)
    if (!standingBody) {
      setNote('서 있기는 모형 자세로 그립니다. 모형을 먼저 확정해 주세요.', 'blocks')
      setPlace({ kind: 'blocks' })
      return
    }
    setDir(null)
    source?.prepareStanding?.()
    // Keep a game-recognized idle name even when the crawler's button says 쉬기.
    setPlace({ kind: 'new', name: resting ? '대기' : '서 있기', standing: true })
  }
  const standNeeded = initialPoseBase(tasks.initialPose) === 't' &&
    !standsInGame(motions.map(({ name, version }) => ({ name, confirmed: version !== null })), tasks.baseMotions ?? [])
  const standCommand: WorkspaceCommand = { id: 'stand', label: !standing || standing.version !== null ? `${standLabel} 만들기` : standing.hasDraft ? `${standLabel} 그림 확정하기` : `${standLabel} 그림 만들기`, run: openStanding, disabledWhy: standWhy }
  const template = (name: string): MotionTemplate | null => templates.find((t) => t.name === name) ?? null
  const newNames = FIRST.filter((name) => template(name) && !motions.some((m) => m.name === name))

  async function confirmPose(note?: { reason: string; checks: string[] }): Promise<void> {
    const poseTask = read?.tasks.tasks.find(({ id }) => id === 'pose') ?? null
    if (!poseTask?.confirmHash || busy) return
    setBusy('자세 확정 중')
    try {
      const r = await window.aixelStages.confirmTask({ root, assetId, taskId: 'pose' }, { confirmHash: poseTask.confirmHash, ...(note && { note }) })
      setNote(r.ok ? r.message ?? '자세를 확정함' : r.error)
      const next = await load()
      if (r.ok && next && !mapped && baseMotions(next.list).length === 0 && !directionsToDraw(next.tasks)) {
        setPlace({ kind: 'new', name: '걷기' })
        setNote('자세 확정', 'new:걷기')
      }
      setOpened((n) => n + 1)
    } finally {
      setBusy(null)
    }
  }
  const resumeMaking = async (name: string, replan?: PickReplan, direction = dir): Promise<void> => {
    if (busy) return
    setBusy(`${name} 이어서 만드는 중`)
    try {
      saveTool(runChoice.choice.tool)
      const started = await window.aixelMotions.resumePick({ root, assetId }, name, { type: 'cli', choice: runChoice.choice }, replan)
      if (!started) return
      setBuilding({ name: started.job.name, dir: direction })
      setNote(`「${started.job.name}」 이어서 만드는 중`)
      await load()
    } catch (e) {
      setNote(messageOf(e))
    } finally {
      setBusy(null)
    }
  }
  const stopMaking = async (name: string): Promise<void> => {
    setBusy('그만두는 중')
    try { await window.aixelMotions.stopPick({ root, assetId }, name); settleBuilding(await load()) } catch (e) { setNote(messageOf(e)) } finally { setBusy(null) }
  }
  // ── 하는 일 ──
  const taskStatus = (id: 'design' | 'pixel' | 'pose'): string => {
    const task = tasks.tasks.find((t) => t.id === id)
    if (!task) return '없음'
    return task.versions.length ? `끝 · ${task.versions.length}판` : task.hasDraft ? '작업본' : '남음'
  }
  const firstStage = (id: 'design' | 'pixel'): string | null => tasks.tasks.find((t) => t.id === id)?.representativeStageId ?? null
  const poseStartsFromBlocks = !mapped && place.kind === 'blocks' && hasMannequin && firstFit
  const taskRows: WorkspaceTask[] = [
    ...(['design', 'pixel'] as const).flatMap((id) => {
      const stageId = mapped ? id === 'design' ? '01-design' : '04-touch' : firstStage(id)
      return stageId ? [{ id, label: id === 'design' ? '디자인 고르기' : '픽셀 손질', status: taskStatus(id), open: () => openStage(stageId) }] : []
    }),
    { id: 'joints', label: '관절', status: poseConfirmed ? taskStatus('pose') : place.kind === 'joints' ? '지금' : '', current: place.kind === 'joints' && !sendOpen,
      open: () => { setSendOpen(false); setPlace({ kind: 'joints' }) }, disabledWhy: jointsPrepared ? null : '모형 맞추기 먼저' },
    { id: 'pose', label: mapped ? '부위' : '자세 확인', status: poseConfirmed ? taskStatus('pose') : '지금', current: place.kind === 'pose' && !sendOpen,
      open: () => {
        if (poseStartsFromBlocks) return onOld(PARTS)
        setSendOpen(false)
        setPlace({ kind: 'pose' })
      }, disabledWhy: posePrepared || poseStartsFromBlocks ? null : '모형 맞추기 먼저' }
  ]
  const importCommand: WorkspaceCommand = {
    id: 'import-frames', label: '동작 가져오기',
    disabledWhy: busy ?? (list.sourceVersion !== null ? null : '픽셀 손질 먼저'),
    run: () => showMotionImport(stageId => {
      setDir(null)
      setSendOpen(false)
      setPlace({ kind: 'motion', stageId })
      void load()
    })
  }
  const full = tasks.stages.find(({ def }) => def.id === '04-touch')?.versions.at(-1)
  const portraitCommand: WorkspaceCommand | null = full ? {
    id: 'portrait', label: '＋ 표정', disabledWhy: busy,
    run: () => onPortrait({ name: assetName, preview: full.preview, gameId: game.info?.gameId,
      ref: { assetId, stageId: '04-touch', version: full.version, hash: full.documentHash } })
  } : null
  const motionRows: WorkspaceTask[] = [
    ...motions.map((m) => ({ id: m.stageId, label: m.name, status: m.version ? `끝 · ${m.version}판` : motionPictureWords(m),
      current: pathBase?.stageId === m.stageId && !sendOpen, open: () => openMotion(m.stageId) })),
    { id: 'new', label: motions.length ? '새 동작 만들기' : '첫 동작 만들기', status: motions.length ? '' : '지금',
      current: place.kind === 'new' && !pathBase && !sendOpen, open: () => { setSendOpen(false); setPlace({ kind: 'new', name: newNames[0] ?? '걷기' }) },
      disabledWhy: canPlan ? null : '자세 확정 먼저' },
    { id: importCommand.id, label: importCommand.label, status: '', open: importCommand.run, disabledWhy: importCommand.disabledWhy }
  ]
  // W219: a choice beside the other steps. W223: for a character of any view.
  const openTrail = (): void => { setSendOpen(false); setPlace({ kind: 'trail' }) }
  const trailStep: CharacterStep | null = tasks.trail ? {
    id: 'trail', kind: 'trail', group: 'body', status: tasks.trail.version ? '끝' : tasks.trail.draft ? '지금' : '선택',
    ...(tasks.trail.version && { version: tasks.trail.version })
  } : null
  const trailRows: WorkspaceTask[] = trailStep ? [{ id: 'trail', label: stepWords.trail[0],
    status: trailStep.version ? `끝 · ${trailStep.version}판` : trailStep.status === '지금' ? '작업본' : '', current: place.kind === 'trail' && !sendOpen,
    open: openTrail, disabledWhy: tasks.trail?.ready ? null : mapWords.touchFirst }] : []
  // W82 리뷰: with the send box open only 「보내기」 is the current tab, so a press on the place's own tab closes the box.
  const sendRows: WorkspaceTask[] = [{ id: 'send', label: '게임에 보내기', status: sendOpen ? '지금' : '', current: sendOpen, open: () => !mapped && place.kind === 'stage' ? onSendDetails(false) : setSendOpen(true) }]

  // ── 경로의 고르기 ──
  // W87: 옛 기준으로 확정한 동작은 이름 옆에 「옛 기준」, 그 동작에서 자세를 정해 새 기준으로 다시 그린다.
  const oldBase = list.oldBase
  const oldNames = new Set(oldBase?.names ?? [])
  const motionMenu: WorkspaceCommand[] = [
    importCommand,
    ...motions.map((m) => ({ id: m.stageId, label: oldNames.has(m.name) && oldBase?.toBuild.includes(m.name) ? `${m.name} · 옛 기준` : m.name,
      on: pathBase?.stageId === m.stageId, run: () => openMotion(m.stageId) })),
    // W87: 옛 동작 고르기의 원본 목록(기본 동작 · 내 동작 · 다른 몸 틀 · 만들다 멈춘 동작)과 잡는 팔.
    ...(source?.items ?? []).map((item) => canPlan ? item : { ...item, disabledWhy: '자세 확정 먼저' }),
    ...(source?.heldItems ?? [])
  ]
  /** The way from an old press that stopped to the poses. */
  const leaveBuild = pathBase?.turned && (continuing || stoppedBuild) ? { ...poseCommand(selectedMotion ?? pathBase), label: '자세로 만들기' } : null
  const leaveButton = leaveBuild && <button type="button" className="ws-btn" disabled={!!leaveBuild.disabledWhy} title={leaveBuild.disabledWhy ?? undefined}
    onClick={leaveBuild.run}>{leaveBuild.label}</button>
  if (toPose ?? leaveBuild) motionMenu.push((toPose ?? leaveBuild)!)
  // W117: a walk from before the new look is made again in its own place.
  const oldWalk = pathBase?.rewalk
  const rewalk: WorkspaceCommand | undefined = oldWalk && {
    id: 'rewalk', label: '새 걷기로 다시 만들기', disabledWhy: busy,
    run: async () => {
      if (oldWalk.edited && !window.confirm('손으로 고친 자세는 새 초안에 들어가지 않습니다. 새 걷기로 다시 만들까요?')) return
      try {
        const session = await window.aixelMotions.pose({ root, assetId }, oldWalk.poseId ? { type: 'open', id: oldWalk.poseId } : { type: 'rewalk', name: pathBase.name })
        setPoses({ session, details: false })
      } catch (error) { setNote(messageOf(error)) }
    }
  }
  if (rewalk) motionMenu.splice(motions.length, 0, rewalk)
  if (draftMotion) motionMenu.push({ id: 'discard-draft', label: '초안 버리기', disabledWhy: discardWhy, run: () => void discardDraft() })
  const dirMenu: WorkspaceCommand[] = directions.map((d) => {
    const there = pathBase ? motionIn(list, pathBase.name, d.dir) : null
    // A motion drawn from poses gets a missing direction from them too.
    const posed = d.dir && !there && pathBase && (pathBase.poseFirst || pathBase.drawnFrom) ? d.dir : null
    return {
      id: d.dir ?? 'base', label: posed ? `${d.label} 자세 정하기` : d.label, on: d.dir === shownDir,
      disabledWhy: posed ? busy : pathBase && !there ? '이 방향 동작 없음' : null,
      run: () => {
        if (there) return openMotion(there.stageId)
        if (posed && pathBase) return openPose(pathBase, posed)
        setDir(d.dir)
      }
    }
  })
  // W82 리뷰: the motion being made is chosen in this menu (and its direction in 「방향 ▾」), not in the bar, so its name and
  // cuts are here (「동작 없음 · 걷기 · 6컷 · 반복」); the bar keeps room for the editor's own values at 1280.
  const motionLabel = pathBase?.name ?? (place.kind === 'new' ? `${motions.length ? '새 동작' : '동작 없음'} · ${source?.name || place.name}${source?.words ?? ''}`
    : place.kind === 'pose' || place.kind === 'joints' ? (motions.length ? '자세' : '동작 없음') : '동작')
  const crumbMenus = [
    { id: 'motion', label: motionLabel, menuLabel: '동작', items: motionMenu, disabledWhy: motionMenu.length ? null : '동작 없음' },
    ...(place.kind !== 'pose' && place.kind !== 'joints' ? [{ id: 'dir', label: dirLabel, menuLabel: '방향', items: [...dirMenu,
      // W99 k4: 방향별 동작은 모형의 방향으로 그린다: 모형이 없으면 고를 때 까닭을 말한다.
      ...(list.pick?.planOnly && !list.pick.fit ? [{ id: 'by-dir', label: '방향별 동작', run: () => undefined, disabledWhy: MODEL_FIRST }] : [])] }] : [])
  ]

  // ── 자리마다 다른 것 ──
  const openFromSend = (stageId: string, direction?: Direction): void => {
    setSendOpen(false)
    const motion = direction && motions.find(m => m.stageId === stageId)
    if (motion && (motion.drawnFrom || motion.poseFirst)) return openPose(motion, direction)
    if (isMotionStage(stageId)) openMotion(stageId)
    else openStage(stageId)
  }
  const sendBox = sendOpen && !mapped ? <SendBox root={root} assetId={assetId} onClose={() => setSendOpen(false)} onStage={openFromSend}
    onDetails={onSendDetails}
    onSent={(n) => { setNote(`${n}번째 묶음을 보냄`); void load() }} /> : undefined
  const sendNext: WorkspaceCommand = mapped && sendOpen
    ? { id: 'close-send', label: mapWords.closeSend, run: () => setSendOpen(false) }
    : { id: 'send', label: '게임에 보내기', run: () => setSendOpen(true), disabledWhy: sendOpen ? '확인 칸에서 보내기' : null }
  // W82: 몸과 동작 묶음의 탭(관절·부위 · 자세 · 동작 · 보내기); the motions are in the 묶음 메뉴.
  const tab = (id: string): CharacterTabState | undefined => {
    const found = [...taskRows, ...sendRows].find((t) => t.id === id)
    if (!found) return undefined
    const { id: _id, label: _label, ...rest } = found
    return rest
  }
  const motionCurrent = motionRows.some((m) => m.current)
  const motionOpen = motionRows.find((m) => m.id !== 'new' && m.id !== importCommand.id && !m.disabledWhy) ?? motionRows.find((m) => m.id === 'new')
  // W82 I5: 덩어리 탭; while its request runs and its candidate is shown, 관절·부위 is the current tab.
  const blocksStatus = tasks.blocks === 'accepted' ? '끝' : tasks.blocks === 'draft' ? '작업본'
    : jointsPrepared || posePrepared ? '건너뜀' : '남음'
  const legacyTabs = (blocks?: BlocksStage) => characterTaskGroups({
    ...designTabs(tab('design'), root, assetId),
    touch: tab('pixel'), pose: tab('pose'), send: tab('send'),
    blocks: legacyRig ? undefined : { status: blocksStatus, current: blocks === 'blocks' && !sendOpen, open: () => { setSendOpen(false); setPlace({ kind: 'blocks' }) } },
    joints: { ...tab('joints')!, ...(blocks && { current: blocks === 'joints' && !sendOpen }) },
    motion: { status: motions.some((m) => m.version) ? '끝' : motions.length ? '작업본' : '남음', current: motionCurrent,
      open: motionCurrent ? undefined : motionOpen?.open, disabledWhy: motionCurrent ? null : motionOpen?.disabledWhy ?? null }
  }, [{ title: '동작', tasks: motionRows }, ...(trailRows.length ? [{ title: stepWords.trail[0], tasks: trailRows }] : [])])
  const navigation = (blocks?: BlocksStage): CharacterNavigation => {
    if (!mapped) return {
      tasks: legacyTabs(blocks),
      todo: !sendOpen && selectedRun ? { current: 'new', keyboardTarget, run: selectedRun } : undefined
    }
    const running = new Set(runs.filter((r) => r.state === 'running' || r.state === 'queued')
      .map((r) => r.task.kind === 'blocks' ? r.task.transfer ? MANNEQUIN_STAGE : JOINTS
        : r.target.stageId === MANNEQUIN_STAGE && r.worker.type === 'cli' ? JOINTS : r.target.stageId))
    if (going) running.add(motions.find((m) => m.name === going.name)?.stageId ?? 'new')
    for (const m of list.motions) {
      if (!m.direction || !running.has(m.stageId)) continue
      running.add(m.direction.of === pathBase?.name ? pathBase.stageId : motions.find((base) => base.name === m.direction?.of)?.stageId ?? 'new')
    }
    const goal = characterGoal(tasks, list.motions)
    const directStage = place.kind === 'stage' && want.kind === 'stage' ? want.stageId : null
    const directionMotion = list.motions.find((m) => m.direction && m.stageId === (directStage ?? motionStage))
    const map = characterSteps({ ...tasks, goal }, directionMotion ? [...motions, directionMotion] : motions, running, {
      directionStageId: directStage ?? undefined, resting,
      receiving: new Set(runs.filter(r => (r.task.kind === 'stage' || r.task.kind === 'redo') &&
        r.state === 'done' && r.decision === 'waiting').map(r => r.target.stageId)),
      initialStandRequired: 'initialPose' in tasks && initialPoseBase(tasks.initialPose) === 't',
      ...(picked && { record: redraw.view?.candidates[picked], skipped: sessionStorage.getItem(designSourceKey(root, assetId, picked)) === 'skipped' })
    })
    const directionInput = tasks.graph.stages.find((s) => s.id === DIRECTIONS_STAGE)?.inputs[0]
    const directionReady = tasks.stages.some((s) => s.def.id === directionInput && s.versions.length > 0)
    const stageSteps: Record<string, string> = {
      '01-design': 'design', '02-pixel': 'touch', '03-clean': 'touch', '04-touch': 'touch',
      [LAYERS_STAGE]: 'layers', [MANNEQUIN_STAGE]: 'blocks', [JOINTS]: 'joints', [PARTS]: 'pose', send: 'send'
    }
    const active = sendOpen ? 'send' : directStage ? (isMotionStage(directStage) ? directStage : stageSteps[directStage] ?? 'directions')
      : blocks ?? (place.kind === 'new' ? 'new' : motionStage ?? place.kind)
    const afterBody = map.findLastIndex(({ group }) => group === 'body') + 1
    const steps = trailStep ? map.toSpliced(afterBody, 0, trailStep) : map
    const current = steps.some((s) => s.id === active) ? active : 'new'
    const actions = new Map<string, Pick<CharacterTabState, 'open' | 'disabledWhy'>>([
      ...[...taskRows, ...motionRows, ...trailRows, ...sendRows].map((row) => [row.id, row] as const),
      ...Object.entries(designTabs(tab('design'), root, assetId)),
      ['blocks', { open: () => { setSendOpen(false); setPlace({ kind: 'blocks' }) } }],
      ['layers', { open: () => { setSendOpen(false); setPlace({ kind: 'layers' }) },
        disabledWhy: tasks.stages.some(({ def, versions }) => def.id === '04-touch' && versions.length > 0) ? null : mapWords.touchFirst }],
      ['directions', { open: () => { setSendOpen(false); openStage(DIRECTIONS_STAGE) }, disabledWhy: !tasks.graph.directionSet ? mapWords.absent : !directionReady ? directionInput === PARTS ? mapWords.bodyFirst : mapWords.touchFirst : null }],
      ['stand', resting || initialPoseBase(tasks.initialPose) === 't' ? { open: openStanding, disabledWhy: standWhy } : { disabledWhy: mapWords.stand }],
      ['import', { disabledWhy: mapWords.import }]
    ])
    if (portraitCommand) actions.set(portraitCommand.id, { open: portraitCommand.run, disabledWhy: busy })
    if (standing) actions.set(standing.stageId, { open: openStanding })
    const basisCommands: Record<string, WorkspaceCommand> = {
      stand: standCommand,
      blocks: { id: 'blocks', label: '모형 맞추기', run: () => setPlace({ kind: 'blocks' }) },
      new: { id: 'new', label: '동작 추가', run: () => actions.get('new')?.open?.(), disabledWhy: actions.get('new')?.disabledWhy },
      send: { id: 'send', label: '게임에 보내기', run: () => setSendOpen(true) }
    }
    const onDirections = !!directStage && (directStage === DIRECTIONS_STAGE || !!partsStageDirection(directStage))
    const nextBasis = onDirections ? nextAfterDirections(goal, map, tasks, list.motions) : nextAfterBasis(goal, map)
    const nextParts = partsStageDirection(nextBasis)
    const nextStep = map.find(({ id }) => id === nextBasis)
    const nextAction = actions.get(nextBasis)
    const nextCommand = basisCommands[nextBasis] ?? (nextParts ? {
      id: nextBasis, label: `${DIRECTION_WORDS[nextParts]} 부위 만들기`, run: () => openStage(nextBasis)
    } : {
      id: nextBasis,
      label: `${nextStep?.name ?? (nextBasis === 'joints' ? '관절' : '부위')} 이어 하기`,
      run: () => nextAction?.open?.(),
      disabledWhy: nextAction?.disabledWhy,
      pending: !nextAction?.open
    })
    const basis = onDirections || directStage === '04-touch' || directStage === '03-clean' || directStage === '02-pixel' || place.kind === 'layers' ? {
      next: nextCommand,
      reason: nextBasis === 'stand' ? mapWords.standFirst : nextParts ? mapWords.directionParts : undefined,
      directionPack,
      send: basisCommands.send,
      confirmModel: directionModel && tasks.pose?.status === 'fit' && !tasks.blocks && poseWork.confirmModel && !poseWork.confirmModel.disabledWhy
        ? { ...poseWork.confirmModel, label: '기본 모형 확정' } : undefined,
      refit: () => setPlace({ kind: 'blocks' })
    } : undefined
    if (sendOpen) {
      for (const [id, action] of actions) {
        const open = action.open
        if (id !== 'send' && open) actions.set(id, { ...action, open: () => { setSendOpen(false); open() } })
      }
    }
    const touch = sendOpen ? actions.get('pixel') : tab('pixel')
    if (touch) actions.set('touch', touch)
    const work = place.kind === 'new' && !sendOpen ? source?.work : undefined
    const name = place.kind === 'new' && !sendOpen ? work?.name ?? mapWords.newMotion(source?.name || place.name) : undefined
    const relevant = motionStage ? stageRuns : runs.filter((r) => {
      if (directStage) return r.target.stageId === directStage
      if (place.kind === 'new') return r === selectedRun
      if (blocks) return (r.task.kind === 'blocks' && !!r.task.transfer === (blocks === 'blocks'))
        || (blocks === 'blocks' && r.target.stageId === MANNEQUIN_STAGE && r.task.kind !== 'blocks')
      if (place.kind === 'layers') return r.target.stageId === LAYERS_STAGE
      return (current === 'joints' || current === 'pose') && (r.target.stageId === MANNEQUIN_STAGE && r.task.kind !== 'blocks'
        || mapped && r.target.stageId === editorStage)
    })
    const live = (r: RunView): boolean => r.state === 'running' || r.state === 'queued'
    // The app checks by itself beside an AI review: that check must not hide the AI's time, or its 로그인 도움 once it failed.
    // A check asked after the AI ended (the 부위 changed since) is the newer word, and the old failure goes.
    const asked = relevant.filter((r) => !(r.task.kind === 'check' && r.worker.type === 'app'))
    const beside = !!asked[0]?.endedAt && relevant[0].queuedAt < asked[0].endedAt
    const run = sendOpen ? undefined : asked.find(live) ?? relevant.find(live) ?? (beside ? asked[0] : relevant[0])
    const waiting = directStage ? run?.state === 'running' || run?.state === 'queued'
      : place.kind === 'new' && !sendOpen ? !!job : motionStage && !sendOpen ? !!motionRun : undefined
    return { tasks: [], basis, asset: { root, assetId, view: tasks, name: assetName, runs, game, checkFocus,
      onTodo: todo => onTodo(todo, mapped, directStage ?? (blocks === 'blocks' ? MANNEQUIN_STAGE : editorStage)),
      onBodyCopy, onStage: openStage, onSend: () => setSendOpen(true), inspect: onInspect,
      stageId: directStage ?? (blocks === 'blocks' ? MANNEQUIN_STAGE : editorStage),
      reload: () => { void load(); game.reload() }
    }, goal: { value: goal, set: async (value) => {
      await window.aixelMotions.setGoal({ root, assetId }, value)
      await load()
    } }, todo: { current, name, why: work?.why, done: work?.done, keyboardTarget, run, history: runs, running: waiting }, map: steps.flatMap(s => s.id === 'new'
      ? [s, ...[portraitCommand, importCommand].flatMap(command => command ? [{ ...s, id: command.id, name: command.label, running: false, lockedWhy: null }] : [])]
      : [s]).map((s) => {
      const action = actions.get(s.id)
      const lock = action?.disabledWhy ? s.kind === 'trail' ? action.disabledWhy : s.id === 'new' ? mapWords.bodyFirst : s.group === 'body' ? standingBody ? mapWords.jointsFirst : mapWords.modelFirst : action.disabledWhy : null
      // 손질은 픽셀 원본을 준비하는 화면도 맡는다. 준비 전에도 그곳에서 시작할 수 있다.
      const held = s.kind === 'touch' ? tasks.stages.find(({ def }) => def.id === '04-touch')?.heldWhy : s.lockedWhy
      const lockedWhy = s.id === current ? null : s.add ? mapWords.absent : lock ?? held ?? (action?.open ? null : mapWords.touchFirst)
      return { ...s, lockedWhy, open: action?.open }
    }) }
  }
  if (mapped && sendOpen) {
    return <SendStep key={assetId} root={root} assetId={assetId} navigation={navigation()} onLibrary={onLibrary}
      stand={standCommand} onSaved={() => { void load(); game.reload() }} onStage={openFromSend}
      onFix={(row, rows) => {
        setSendOpen(false)
        if (row.exclusion?.kind === 'missing-direction') return openStage(DIRECTIONS_STAGE)
        if (row.exclusion?.kind === 'missing-original') {
          const original = rows.find(candidate => candidate.kind === 'motion' && candidate.name === row.originalMotion && !candidate.direction)
          if (original && !original.id.startsWith('tag:')) return openMotion(original.stageId)
          if (original) return onOld(original.stageId)
          return setPlace({ kind: 'new', name: row.originalMotion ?? row.name })
        }
        if (row.kind === 'motion') {
          return row.id.startsWith('tag:') ? onOld(row.stageId) : openMotion(row.stageId)
        }
        openStage(row.stageId)
      }} />
  }
  const motionFailed = motionError && motionError.stageId === motionStage && !sendOpen ? motionError : null
  const readMotion: WorkspaceCommand = { id: 'read-motion', label: '동작 다시 읽기', disabledWhy: busy, run: () => setMotionReads((n) => n + 1) }
  if (mapped && motionFailed) {
    return <CharacterStageFrame root={root} navigation={navigation()} onLibrary={onLibrary} legacy={null} state={mapWords.motionError} next={readMotion}>
      <p className="note" role="alert">{current?.name} {mapWords.draftError} · {motionFailed.reason}</p>
    </CharacterStageFrame>
  }
  if (poses) return <MotionPoseWork root={root} assetId={assetId} initial={poses.session} initialDetails={poses.details} initialDirection={poses.direction} hasTrail={!!tasks.trail?.version}
    pickAI={runChoice} runs={runs}
    onPolish={(stageId, error) => { setPoses(null); openMotion(stageId); if (error) setNote(error, stageId); void load() }}
    onDirection={base => { setPoses(null); openStage(base ? PARTS : DIRECTIONS_STAGE) }}
    onBack={() => { setPoses(null); void load() }} />
  const sequence: WorkspaceCommand | undefined = noCuts || !motionTarget ? undefined
    : { id: 'sequence', label: '이어 보기', on: false, run: () => setSequence(motionTarget.stageId) }
  if (sequence && motionTarget && sequenceStage === motionStage && !sendOpen) {
    const leave = (): void => {
      setSequence(null)
      setMotionReads((n) => n + 1)
      setOpened((n) => n + 1)
      void load()
    }
    return <SequenceWork key={motionTarget.stageId} target={motionTarget} standing={standing?.name} navigation={navigation()} crumbMenus={crumbMenus} onLibrary={onLibrary}
      onClose={leave} onEdit={(stageId, frameId) => {
        leave()
        if (list.motions.find((m) => m.stageId === stageId)?.poseId) handEdit(stageId)
        setPlace({ kind: 'motion', stageId, frameId })
      }} />
  }
  if (motionTarget && !sendOpen && (cutLayersStage === motionStage || cutLayersOf(motionRun) || cutLayersOf(waitingRun))) {
    return <CutLayersWork key={motionTarget.stageId} target={motionTarget} name={selectedMotion?.name ?? '동작'} runs={runs} navigation={navigation()}
      offLimb={offLimb} startCut={offLimb?.cutId ?? (place.kind === 'motion' ? place.frameId : undefined)} onLibrary={onLibrary} onChanged={() => { void load() }}
      onClose={(frameId) => {
        setCutLayers(null)
        setOffLimb(null)
        setMotionReads((n) => n + 1)
        setOpened((n) => n + 1)
        setPlace({ kind: 'motion', stageId: motionTarget.stageId, frameId })
        void load()
      }} />
  }
  if (polishStage?.poseId && motionTarget && handStage !== motionStage && !sendOpen) {
    return <MotionPolishWork key={polishStage.stageId} target={motionTarget} poseId={polishStage.poseId} name={polishStage.name}
      view={motion?.stageId === motionStage ? motion : null} runs={runs} busy={busy} pick={runChoice} act={motionAct} rewalk={rewalk}
      note={note?.at === motionStage ? note.text : undefined}
      open={openMotion} pose={session => setPoses({ session, details: false })}
      back={() => setPlace({ kind: 'new', name: polishStage.direction?.of ?? polishStage.name })}
      edit={frameId => { handEdit(polishStage.stageId); setPlace({ kind: 'motion', stageId: polishStage.stageId, frameId }) }}
      candidate={candidate} take={take} discard={discard} cancel={cancel} sequence={sequence}
      reload={() => { clearReceiveErrors(); candidate.reload() }}
      receiveError={candidate.error || localStorage.getItem(readErrorKey) || localStorage.getItem(receiveKey)} />
  }
  const openDrawnPose = selectedMotion?.drawnFrom ? () => openPose(selectedMotion) : null
  const poseSheet = waitingRun && onCanvas !== waitingRun.runId && !candidate.reading && !sendOpen ? candidate.result?.poseSheet : undefined
  if (poseSheet && place.kind === 'motion') {
    return <MotionCompareWork key={waitingRun!.runId} name={selectedMotion?.name ?? '동작'} result={candidate.result!} sheet={poseSheet}
      view={motion?.stageId === motionStage ? motion : null} busy={busy} onPose={openDrawnPose}
      takeWhy={candidate.picks === null ? `겹친 픽셀 ${candidate.picksMissing}개 고르기 먼저 · 그림 위에서 보기` : busy}
      note={localStorage.getItem(receiveKey) ?? (note?.at === motionStage ? note.text : null)}
      onBack={() => setPlace({ kind: 'new', name: selectedMotion?.direction?.of ?? selectedMotion?.name ?? '' })}
      onCanvas={() => setOnCanvas(waitingRun!.runId)} onTake={() => void take()} onDiscard={() => void discard()} />
  }
  if (place.kind === 'stage') return <CharacterStageContext.Provider value={navigation()}>{children}</CharacterStageContext.Provider>
  if (place.kind === 'layers') {
    return <LayersWork key={assetId} root={root} assetId={assetId} tasks={tasks} runs={runs} navigation={navigation()} onLibrary={onLibrary} reload={load} />
  }
  if (place.kind === 'trail') {
    return <TrailStep key={assetId} root={root} assetId={assetId} navigation={navigation()} onLibrary={onLibrary}
      send={sendBox ? { side: sendBox, next: sendNext } : null} onSaved={() => { void load(); game.reload() }} onSend={() => setSendOpen(true)} />
  }
  if (place.kind === 'blocks') {
    if (mapped && !tasks.stages.find(({ def }) => def.id === '04-touch')?.versions.length) {
      const next = { id: 'touch', label: '픽셀 손질로 돌아가기', run: () => openStage('04-touch') }
      return <CharacterStageFrame root={root} navigation={navigation()} onLibrary={onLibrary} legacy={null}
        state={mapWords.touchFirst} next={next}>
        <p className="hint">{mapWords.touchFirst}</p>
      </CharacterStageFrame>
    }
    // W132: the 모형 alone is enough for 방향 그림 and motions; 관절 and 부위 stay a choice beside it.
    const bodyNext = poseWork.refit ?? (poseWork.next && ['take', 'stop', 'fit', 'calc'].includes(poseWork.next.id)
      ? poseWork.next.id === 'calc' && tasks.pose?.status === 'calculate' ? { ...poseWork.next, label: '관절로' } : poseWork.next
      : jointsPrepared ? { id: 'joints', label: '관절로', run: () => setPlace({ kind: 'joints' }) } : null)
    const drawNext: WorkspaceCommand | null = !mapped || !standingBody || posePrepared ? null
      : standNeeded ? standCommand
      : directionsToDraw(tasks) ? { id: 'directions', label: '방향 그림', run: () => openStage(DIRECTIONS_STAGE) }
      : motions.length ? { id: 'motion', label: `${motions[0].name} 열기`, run: () => openMotion(motions[0].stageId) }
      : { id: 'new', label: '동작 추가', run: () => setPlace({ kind: 'new', name: '걷기' }) }
    const alone = poseWork.confirmModel ?? drawNext
    const modelNext = alone && (!bodyNext || ['calc', 'joints'].includes(bodyNext.id)) ? alone : bodyNext
    return <BlocksWork root={root} assetId={assetId} onLibrary={onLibrary} tasks={navigation} send={sendBox ? { side: sendBox, next: sendNext } : null}
      hint={note?.at === 'blocks' ? note.text : undefined}
      model={mapped ? {
        methods: hasMannequin ? poseWork.modelMethods : null,
        menu: directionPack ? [...poseWork.modelMenu, {
          id: 'direction-pack', label: directionPack.omit ? '방향 모형에 등 짐 넣기' : '방향 모형에서 등 짐 빼기', run: directionPack.toggle
        }] : poseWork.modelMenu, next: modelNext, state: modelNext === alone ? poseWork.modelState : poseWork.state,
        secondary: modelNext === alone && bodyNext ? [bodyNext] : undefined,
        bar: poseWork.bar, dialog: poseWork.dialog, overlay: poseWork.overlay, fitted: poseWork.fitted,
        picture: tasks.stages.find(({ def }) => def.id === MANNEQUIN_STAGE)?.model?.guide
      } : undefined}
      onAccepted={(recut) => {
        void load().then(() => {
          if (recut) setNote('부위 새로 자름 · 관절에서 확인', 'joints')
          setPlace({ kind: 'joints' })
        })
      }} />
  }
  const stageId = editorStage
  let slots: CharacterSlots
  /** A request being asked, a run going or a candidate waiting: said on the state line over the last note. */
  let live = false
  if (place.kind === 'new') {
    // 리뷰 6: a press of this name that stopped goes on from where it stopped, not as a new motion.
    const left = continuing
    // W89 a1: how the press ended (a result left, 검사, 실패, 그만둠), said by its word; a result opens on its direction.
    const result = job?.running ? null : pressResult(left, runs)
    const end = job?.running ? null : pressEnd(left, runs)
    const stoppedRun = left?.stop?.runId ? runs.find(({ runId }) => runId === left.stop?.runId) : null
    const blocked = left?.steps?.filter((step) => step.loop?.length === 2) ?? []
    const loop = blocked.find((step) => step.stageId === (place.stageId ?? left?.stop?.stageId)) ?? blocked[0]
    const boundary = loop?.replan?.cuts.length === 1 ? undefined : loop
    const replan = boundary?.replan
    const cuts = replan?.cuts ?? []
    const cutKey = `${boundary?.stageId}:${replan?.hash}`
    const keep = shorter?.key === cutKey ? shorter.keep : cuts.map(({ id }) => id)
    const canShorten = cuts.length > 2
    const resultWords = result ? `${directions.find((d) => d.dir === result.dir)?.label ?? '기준 방향'} · ${result.checkStopped ? '그림 맞춤 확인' : '컷 받기 전'}` : null
    // Issue 50: the press refuses to go on while any of its directions has a cut redo; the buttons say which one.
    const redo = pickRedoStep(left?.steps)
    const redoWhy = redo ? `「${redo.label}」 컷 재요청 중 · 결과를 받거나 버린 뒤 이어서` : null
    const stopRun: WorkspaceCommand | null = job?.running ? { id: 'stop', label: '그만두기', disabledWhy: busy, run: () => void stopMaking(job.name) } : null
    const takeResult: WorkspaceCommand | null = result ? { id: 'take', label: '받기', run: () => openResult(result), disabledWhy: busy } : null
    const next: WorkspaceCommand = stopRun ?? takeResult ?? (left && pathBase?.poseFirst && !pathBase.turned ? poseCommand(pathBase) : boundary
      ? { id: 'replan', label: '다시 계획하고 만들기',
        run: () => { if (replan) void resumeMaking(place.name, { stageId: boundary.stageId, hash: replan.hash, keep }, boundary.dir) },
        disabledWhy: busy ?? (going ? `「${going.name}」 만드는 중` : redoWhy ?? (!canShorten ? '이 방향에서 줄일 수 있는 컷이 없습니다' :
          keep.length >= cuts.length ? mapWords.removeCut : keep.length < 2 ? mapWords.keepTwoCuts : runChoice.why)) }
      : left
      ? { id: 'resume', label: end === 'failed' || end === 'canceled' ? '다시 요청' : `${place.name} 이어서 만들기`, run: () => void resumeMaking(place.name),
        disabledWhy: poseReading ? '자세 읽는 중' : going ? `「${going.name}」 만드는 중` : redoWhy ?? (!canResume(list, left) ? '이어서 만들 방향 없음 · 동작 화면에서 확인' : busy ?? runChoice.why) }
      : source?.next ?? { id: 'make', label: '동작 만들기', run: () => undefined, disabledWhy: list.pick?.why ?? '이 몸에 맞는 동작 없음' })
    slots = {
      crumbMenus, ...navigation(),
      task: pathBase ? '동작 이어서 만들기' : motions.length ? '새 동작 만들기' : '첫 동작 만들기',
      state: job?.running ? reconnectingWords(selectedRun ?? null) ?? `${job.name} 만드는 중` : boundary ? RUN_END_WORDS.checkStopped : end ? runEndWords(end, stoppedRun) : left ? stopWords(left, directions, runs) : !canPlan ? '자세 확정 전' : source?.state ?? `자세 확정 · 동작 ${motions.length}`,
      note: resultWords ?? (boundary ? `${boundary.label} · ${boundary.text}` : end && left ? stopWords(left, directions, runs) : null),
      noteKey: end && left ? `press:${left.name}:${end}:${left.stop?.at ?? ''}` : null,
      next: sendOpen ? sendNext : next,
      onDraft: onPoseDraft,
      // 새 동작의 부위 기준에서 붙는 점과 도는 점을 맞춘다.
      tools: left || job?.running ? [] : ['anchor', 'pivot'],
      // W89 a1: one group, so a narrow window puts the editor's own buttons on a second line, not under the state.
      bar: <div className="wa-bar-group">
        {canShorten && <div className="wa-replan" role="group" aria-label="남길 컷">
          <span>남길 컷</span>
          {cuts.map(({ id, label, pose, hit }, i) => <label key={id} title={label}>
            <input type="checkbox" checked={keep.includes(id)} disabled={!!busy || !!going}
              onChange={(e) => setShorter({ key: cutKey, keep: e.target.checked ? [...keep, id] : keep.filter((other) => other !== id) })} />
            {i + 1}번 컷{pose ? ' · 자세' : ''}{hit ? ' · 타격' : ''}
          </label>)}
        </div>}
        {/* 리뷰 6: 「이어서 만들기」 goes on with the setting the press started with: shown, not changed here. */}
        {left ? <>
          <button type="button" className="ws-btn" aria-pressed={!left.skipCutCleanup} disabled title="처음 만들 때의 설정 그대로">
            {left.skipCutCleanup ? '' : '✓'}자동 정리</button>
          {!job?.running && leaveButton}
        </> : <>
          {mapped && <button type="button" className="ws-btn" aria-pressed={!!place.standing}
            disabled={!!standWhy} title={standWhy ?? undefined} onClick={openStanding}>{standLabel}</button>}
          {source?.values}
        </>}
        {draftMotion && <button type="button" className="ws-btn" disabled={!!discardWhy} title={discardWhy ?? undefined} onClick={() => void discardDraft()}>초안 버리기</button>}
      </div>,
      timeline: null,
      ...(boundary ? { overlay: () => <div className="wa-loop-pictures">
        {boundary.loop?.map((image, i) => <figure key={i}><img src={image} alt={i === 0 ? '첫 컷' : '끝 컷'} /><figcaption>{i === 0 ? '첫 컷' : '끝 컷'}</figcaption></figure>)}
      </div> } : {})
    }
  } else if (place.kind === 'pose' || place.kind === 'joints') {
    // W81 joint: 관절 (05, dragged on the canvas or picked in the rows) and 자세 확인 (06) do the pose's whole work here:
    // the 관절 and 부위 are worked out again as they change, and 「자세 확정」 confirms 모형, 관절 and 부위 together.
    const joints = place.kind === 'joints'
    const done: WorkspaceCommand = joints ? { id: 'pose', label: mapped ? '부위로' : '자세 확인으로', run: () => setPlace({ kind: 'pose' }),
      disabledWhy: legacyRig && !posePrepared ? '저장된 부위 없음' : busy ?? (poseReading || editorAhead ? '자세 읽는 중' : null) }
      // W89 a1: the pose confirmed and the other directions not drawn yet: 방향 그림 (07) is the next work.
      : mapped && poseConfirmed && initialPoseBase(tasks.initialPose) === 't' && !standing?.version ? standCommand
      : poseConfirmed && directionsToDraw(tasks) ? { id: 'directions', label: '방향 그림', run: () => openStage(DIRECTIONS_STAGE) }
      : motions.length === 0 ? { id: 'first', label: '첫 동작 만들기', run: () => setPlace({ kind: 'new', name: '걷기' }) }
        : { id: 'motion', label: `${motions[0].name} 열기`, run: () => openMotion(motions[0].stageId) }
    const nav = navigation()
    const partStage = tasks.stages.find(({ def }) => def.id === PARTS)
    const jointStage = tasks.stages.find(({ def }) => def.id === JOINTS)
    const [firstRecut, secondRecut] = poseWork.recutActions
    const poseNext = mapped && poseWork.next?.id === 'confirm' && !joints
      ? { ...poseWork.next, label: '몸 확인하고 확정', key: '⌘Enter' } : poseWork.next
    // The confirmed stages stay behind while the newly calculated body is being reviewed.
    const bodyStage = joints ? jointStage : partStage
    const bodyRun = mapped && bodyStage ? stageRun(bodyStage, runs) : null
    const stoppedBody = mapped && bodyStage && !bodyRun && !tasks.pose?.upstream?.asking
      ? taskStopped({ stageIds: [bodyStage.def.id] }, tasks.stages, runs) : null
    const retryBody = stoppedBody?.state === 'failed' && !firstRecut ? stoppedBody : null
    const bodyAction = ((): WorkspaceCommand | null => {
      if (!mapped || !bodyStage) return null
      if (bodyRun && !isEnded(bodyRun)) return { id: 'stop', label: mapWords.stop, run: () => void cancel(bodyRun.runId),
        disabledWhy: bodyRun.stopping ? mapWords.stopping : null }
      const open = () => onInspect(bodyStage.def.id, editorStage)
      if (bodyRun?.decision === 'waiting') return { id: 'review', label: '결과 보기', run: open, disabledWhy: busy }
      if (bodyStage.state === 'upstream-changed' && bodyStage.upstream.some(item => !item.asset) && !tasks.pose?.upstream?.asking && tasks.pose?.status !== 'review')
        return { id: 'upstream', label: '앞 판 바뀜', run: open, disabledWhy: busy }
      return null
    })()
    const chainInfo = rigChainInfo(chainBehind, tasks.stages, assetId)
    const chainNext: WorkspaceCommand | null = mapped && tasks.pose?.status !== 'review' && chainBehind.length > 0 && !chain.asked ? {
      id: 'rig-chain', label: '뒤 단계 이어서 만들기', disabledWhy: busy, run: () => void chain.run({})
    } : null
    const chainQuestion = mapped && chain.asked
      ? <RigChainQuestion chain={chain} stageId={joints ? JOINTS : PARTS} busy={!!busy} onStage={openChainStage} /> : null
    slots = {
      crumbMenus, ...nav, task: joints ? '관절' : mapped ? '부위' : '자세 확인',
      todo: mapped && nav.todo ? { ...nav.todo, secondary: retryBody && !bodyAction
        ? [{ id: 'retry', label: '다시 요청', disabledWhy: busy, run: () => onInspect(retryBody.target.stageId, editorStage) }]
        : firstRecut ? secondRecut ? [firstRecut, secondRecut] : [firstRecut] : undefined } : nav.todo,
      poseView: joints ? pickParts ? 'parts' : 'joints' : 'pose',
      legacyRig,
      legacyJointsOnly: mapped && legacyRig && joints && !posePrepared,
      tools: joints ? pickParts ? ['part', 'move'] : ['joint'] : ['part', 'anchor', 'pivot', 'pencil', 'eraser', 'picker', 'select', ...(mapped ? ['move', 'guide'] : [])],
      state: busy ?? (legacyRig ? null : poseWork.state) ?? (poseConfirmed ? directionsToDraw(tasks) ? '자세 확정 · 방향 그림 전' : `자세 확정 · 동작 ${motions.length}` : joints ? '관절 고치는 중' : mapped ? '부위 확인 중' : '자세 확인 중'),
      onDraft: onPoseDraft,
      bar: <>
        {joints ? <div className="wa-seg wa-pick-switch" role="group" aria-label="관절과 부위">
          <button type="button" aria-pressed={!pickParts} onClick={() => setPickParts(false)}>관절</button>
          <button type="button" aria-pressed={pickParts} disabled={!posePrepared || !!busy || !!poseWork.overlay}
            onClick={() => setPickParts(true)}>부위</button>
        </div> : null}
        {legacyRig ? null : poseWork.bar}
        {mapped && !joints ? poseWork.reasonField : null}
      </>,
      checks: legacyRig ? undefined : poseWork.checks,
      overlay: legacyRig ? undefined : poseWork.overlay,
      bodyDialog: mapped ? poseWork.dialog ?? chainQuestion : undefined,
      note: mapped ? chain.error ?? (retryBody && !bodyAction ? runFailureWords(retryBody).reason : chainNext ? [chainInfo.effects, ...chainInfo.inputs].join(' / ') : undefined) : undefined,
      bodyWork: mapped ? {
        pose: tasks.pose ?? null,
        recut: poseWork.recutGuides,
        onReason: !joints ? poseWork.onReason : undefined,
        guideDetails: poseWork.guideDetails,
        onPart: (id) => { pickedPart.current = id },
        stopCut: poseWork.stopCut,
        newCut: { id: 'new-cut', label: '새 규칙으로 다시 자르기', run: poseWork.newCut,
          disabledWhy: busy ?? (!tasks.pose?.cutRule ? '이미 새 규칙으로 자름' : null) },
        aiJoints: tasks.graph.aiJoints ? () => onInspect(JOINTS, JOINTS) : undefined,
        redoJoints: joints && !bodyAction && jointStage?.versions.at(-1)?.inputs.some(({ stageId }) => stageId === MANNEQUIN_STAGE)
          ? { id: 'redo-joints', label: '관절 다시 계산', run: () => onInspect(JOINTS, JOINTS), disabledWhy: busy }
          : undefined,
        model: () => setPlace({ kind: 'blocks' }), motion: openMotion,
        parts: !joints && partStage ? {
          root, assetId, method: tasks.graph.method, graph: tasks.graph, stages: tasks.stages, parts: partStage, joints: jointStage,
          hiddenParts: tasks.pose?.hiddenParts,
          guideLocked: !!tasks.pose?.guidesChanged,
          busy: !!busy, setBusy: (working) => setBusy(working ? '부위 확인 중' : null),
          reload: () => reloadPose(true), onEditor: onEditBody, onOpenBody: onBody,
          onClassic: (id) => onInspect(id, PARTS)
        } : undefined
      } : undefined,
      next: sendOpen ? sendNext : bodyAction ?? (legacyRig ? chainNext ?? (joints ? done : undefined)
        : poseWork.refit ?? chainNext ?? (joints && posePrepared && (mapped || (poseNext?.id === 'confirm' && !poseNext.disabledWhy))
          && (!poseNext || poseNext.id === 'confirm') ? done : poseNext ?? done)),
      side: sendBox
    }
    live = !legacyRig && !sendOpen && poseWork.live && !!poseWork.state
  } else {
    const name = currentBase?.name ?? '동작'
    const fresh = motion && motion.stageId === motionStage && motion.draftHash === draft ? motion : null
    if (fresh) shownChecks.current = { stageId: fresh.stageId, checks: motionChecks(fresh) }
    const checks = shownChecks.current?.stageId === motionStage ? shownChecks.current.checks : []
    // The motion's own checks before 「○○ 확정」 (as on the motion screen): a picture review of this draft first.
    const why = fresh ? motionConfirmWhy(fresh, null) : null
    const cutWords = (ids: readonly string[]): string => (fresh ?? motion)?.frames.flatMap(({ id }, i) => ids.includes(id) ? [i + 1] : []).join(', ') ?? ''
    const leaveWhy = !fresh ? '동작 읽는 중' : fresh.confirmedSame ? '이미 확정한 판' : !fresh.review ? '그림 검토 먼저'
      : !fresh.canConfirmWithIssues ? '계획 검사에서 막힌 곳 있음' : fresh.reviewNo && !confirmReason.trim() ? '확정 까닭 먼저' : busy
    const leave: WorkspaceCommand | null = fresh && fresh.pictureIssueCount > 0
      ? { id: 'leave', label: '지적 남긴 채 확정', pending: leaveWhy === '확정 까닭 먼저',
          reasonField: fresh.reviewNo ? <input className="ws-input" aria-label="확정 까닭" placeholder="지적 남기는 까닭" maxLength={200}
            value={confirmReason} onChange={(e) => setConfirmReason(e.target.value)} /> : null,
          run: () => void confirmMotion(true), disabledWhy: leaveWhy } : null
    const recheck: WorkspaceCommand = { id: 'recheck', label: '다시 검사', run: () => void recheckMotion(),
      disabledWhy: motionRun ? '실행 중' : !fresh?.draftHash ? '동작 읽는 중' : busy }
    // 「고른 컷만 다시 요청」: hand-edited drawn cuts go only when the person says so (as on the motion screen).
    const drawnMotion = fresh?.picture === 'drawn'
    const askedCuts = ask?.all ? (fresh ?? motion)?.frames.map(({ id }) => id) ?? [] : ask?.frameIds ?? []
    const askLabel = ask?.all ? '모든 컷' : ask?.current ? '현재 컷' : '고른 컷'
    const handCuts = ask && fresh && drawnMotion ? fresh.frames.filter((f) => askedCuts.includes(f.id) && f.drawn?.handEdited && f.drawn.state !== 'missing').map(({ id }) => id)
      : ask && fresh?.aiPlan ? askedCuts.filter((id) => fresh.aiPlan!.handCuts.includes(id)) : []
    const sentCuts = ask && fresh ? fresh.frames.flatMap(({ id }) =>
      askedCuts.includes(id) && (ask.overwrite || !handCuts.includes(id)) ? [id] : []) : []
    const redoRules = ask && fresh ? getMotionRedoRules() : null
    const askReason = ask && fresh
      ? readMotionRedoDraft(askKey(sentCuts), fresh.frames) ?? (!ask.all && sentCuts.length === ask.frameIds.length ? ask.reason : undefined)
        ?? (redoRules && 'rules' in redoRules ? motionRedoReason(fresh, sentCuts, redoRules.rules, redoFitWarnings) : '') : ''
    // review-runrace2 5: another window changed these words first; the person's stay until they pick.
    const redoConflict = ask && fresh ? motionRedoConflict(askKey(sentCuts)) : null
    const askWhy = !fresh?.draftHash ? '동작 읽는 중' : motionRun ? '실행 중' : waitingRun ? '받기 또는 버리기 먼저' : redoReadWhy ? redoReadWhy
      : redoConflict ? '다른 창에서 바꾼 글 고르기 먼저'
      : !sentCuts.length ? (handCuts.length ? '손질한 컷만 · 「손질한 컷도」 켜기' : '다시 그릴 컷 없음')
        : fresh.plan.kind !== 'rig' && !fresh.aiPlan && !askReason.trim() ? '고칠 곳과 이유 먼저' : busy ?? runChoice.why
    const result = waitingRun && !candidate.reading ? candidate.result : null
    const takeWhy = !result ? (candidate.error ?? '후보 읽는 중') : candidate.picks === null ? `겹친 픽셀 ${candidate.picksMissing}개 고르기 먼저` : busy
    // The cuts a result holds: the asked ones, or every cut when the motion was built again.
    const resultCuts = waitingRun?.task.kind === 'redo' ? (waitingRun.task.redo.kind === 'cuts' ? waitingRun.task.redo.frameIds : [])
      : waitingRun?.task.kind === 'stage' ? waitingRun.task.drawCuts?.cuts ?? motion?.frames.map(({ id }) => id) ?? [] : []
    const resultWords = cutWords(resultCuts)
    // W87 수습 (the old motion screen's banners, in the old screen's words).
    const shownView = fresh ?? motion
    const needsFrames = !!shownView && (!shownView.draftHash || !shownView.sourceIsSelected)
    const upstream = shownView?.upstreamChanged ? shownView : null
    const baseLabel = shownView?.latestSourceLabel ?? ''
    const chooseBase = !!upstream && !upstream.selectedIsLatest
    const canKeep = !!upstream?.draftHash && (upstream.needsSourceChoice || needsFrames)
    // A planned motion made again on the new 기준 keeps its painted cuts unless 「손질한 컷도」 is on.
    const keptHand = needsFrames && upstream?.draftHash ? upstream.aiPlan?.handCuts ?? [] : []
    const handToggle = keptHand.length ? <button type="button" className="ws-btn" aria-pressed={rebaseHand} onClick={() => setRebaseHand(!rebaseHand)}>
      {rebaseHand ? '✓' : ''}손질한 컷도</button> : null
    // Kept on the old 기준: the new one stays offered beside the motion's own work, and stops nothing.
    const mustChoose = chooseBase && (upstream.needsSourceChoice || needsFrames)
    const rebase = (): void => void motionAct('새 기준 고르는 중', () => window.aixelMotions.rebase(motionTarget!))
    const conflicts = shownView?.handConflicts ?? []
    const conflict = conflicts.length ? conflicts[Math.min(handAt, conflicts.length - 1)] : null
    const carried = shownView?.handCarried
    const carriedWords = carried ? [carried.cells ? `손질 ${carried.cells}칸 옮김` : '', carried.lost ? `이전 손질본 ${carried.lost}칸` : ''].filter(Boolean).join(' · ') : ''
    const rejection = shownView && !toPose && needsFrames && !mustChoose && !motionRun ? shownView.poseRejected ?? null : null
    const pressed = list.pick?.jobs.find((j) => j.running && j.stages.some(({ stageId }) => stageId === motionStage))
    const rescueWhy = motionRun ? '실행 중' : waitingRun ? '받기 또는 버리기 먼저' : pressed ? `「${pressed.name}」 만드는 중`
      : busy ?? null
    const buildWhy = rescueWhy ?? (shownView?.model?.blocks.length ? `계획 검사에서 막힘 · ${shownView.model.blocks.join(' / ')}` : null)
    // W89 a1: the result the press stopped on, in another direction of this motion (this one's own is `waitingRun`).
    const pressLeft = pressResult(pathJob, runs)
    const otherResult = waitingRun || pressLeft?.stageId === motionStage ? null : pressLeft
    // W89 a1: the last drawing on what is shown failed or was stopped: said by its word, 「다시 요청」 asks it again.
    const ended = motionRun || waitingRun || !shownView ? null : motionRunEnd(stageRuns, shownView.draftHash, needsFrames)
    const endedTask = ended?.run.task
    const onCut = (id: string): boolean => !!shownView?.frames.some((f) => f.id === id)
    const redrawCuts = !toPose && shownView?.aiPlan?.widen?.blocked ? plan.redraw : []
    // 리뷰 4–6: a failed AI run is sent again as it was (its cuts, 고른 칸 and layer, 「손질한 컷도」); a stopped one asks
    // the same of its kind: the build, the cuts it drew, or the cut request with its words and 「손질한 컷도」.
    // Once the motion is to be built again (a new 기준), only its build is asked again; cut requests on the old draft are moot.
    const moot = needsFrames && !(endedTask?.kind === 'stage' && !endedTask.drawCuts)
    const again: WorkspaceCommand | null = !ended || !shownView || !endedTask || moot ? null
      : toPose && (endedTask.kind === 'stage' || endedTask.kind === 'motionPlan' || (endedTask.kind === 'redo' && endedTask.redo.kind === 'cuts')) ? toPose
      : ended.end === 'failed' && ended.run.worker.type === 'cli' ? { id: 'again', label: '다시 요청', disabledWhy: rescueWhy,
        run: () => void motionAct('다시 요청 보내는 중', async () => {
          const answer = await window.aixelRuns.retryRun(ended.run.runId)
          if (!answer.ok) throw new Error(answer.error)
        }, undefined, ended.run.runId) }
      : endedTask.kind === 'redo' ? endedTask.redo.kind === 'cuts' ? { id: 'again', label: '다시 요청', disabledWhy: rescueWhy,
          run: () => setAsk({ frameIds: endedTask.redo.kind === 'cuts' ? endedTask.redo.frameIds.filter(onCut) : [], reason: endedTask.redo.reason ?? '',
            overwrite: endedTask.redo.kind === 'cuts' && !!endedTask.redo.overwriteHand }) }
        // 고른 칸 is the editor's selection, kept only in the run's own request: picked again in the editor.
        : endedTask.redo.kind === 'painted' ? { id: 'again', label: '다시 요청', run: () => undefined, disabledWhy: '편집에서 칸을 다시 골라 요청' }
        : null
      : endedTask.kind !== 'stage' ? null
      : needsFrames ? { id: 'again', label: '다시 요청', disabledWhy: buildWhy ?? (shownView.plan.kind === 'hold' ? null : runChoice.why),
        run: () => void motionAct('만들기 보내는 중', () => startStage(shownView)) }
      : null
    const keepButton = canKeep ? <button type="button" className="ws-btn" disabled={!!rescueWhy} title={rescueWhy ?? undefined}
      onClick={() => void motionAct('옛 기준으로 정하는 중', () => window.aixelMotions.keep(motionTarget!), '옛 기준 그대로 씀')}>옛 기준 그대로 쓰기</button> : null
    const cleanupButton = shownView?.model ? <button type="button" className="ws-btn" aria-pressed={cleanup} title="다시 짓는 컷의 이어진 테두리와 튀어나온 픽셀 정리"
      onClick={() => setCleanup(!cleanup)}>{cleanup ? '✓' : ''}자동 정리</button> : null
    const timelineRows = (rows: TimelineRow[], frames: { id: string; tags: string[] }[]): TimelineRow[] => {
      const shownMotion = fresh ?? motion
      const pictures = shownMotion ? Object.fromEntries(shownMotion.frames.map(({ id, preview }) => [id, <img src={preview} alt="" />])) : {}
      const [top, ...rest] = rows
      const spans: TimelineRow = { id: 'spans', name: '구간', cells: Object.fromEntries(frames.map(({ id, tags }, i) => {
        const tag = tags[0] ?? `${name}${shownMotion?.request.loop ? ' · 반복' : ''}`
        const starts = i === 0 || (frames[i - 1].tags[0] ?? null) !== (tags[0] ?? null)
        return [id, <span className="wa-span">{starts ? tag : ''}</span>]
      })) }
      const cleaned = shownMotion?.frames.some(({ cleanedCells }) => cleanedCells !== undefined)
        ? [{ id: 'cleanup', name: '자동 정리', cells: Object.fromEntries(shownMotion.frames.map(({ id, cleanedCells }) => [id, <span className="wa-bar-text">{cleanedCells ?? 0}칸</span>])) }] : []
      // W82: 구간이 하나뿐이면 컷마다 같은 이름이라 구간 행을 뺀다(구간이 여럿인 동작만).
      const several = new Set(frames.map(({ tags }) => tags[0] ?? null)).size > 1
      return [...(several ? [spans] : []), ...(top ? [{ ...top, cells: Object.keys(top.cells ?? {}).length ? top.cells : pictures }] : []), ...rest, ...(stride?.on ? [slipRow(stride)] : []), ...cleaned, ...plan.rows, { id: 'body-frame', name: '몸 틀', visible: body, note: '참고' }]
    }
    const nav = navigation()
    slots = {
      crumbMenus, ...nav, task: `동작 · ${name}`, sequence,
      todo: nav.todo && stride && !sendOpen ? { ...nav.todo, along: <SendStride work={stride} /> } : nav.todo,
      commitLabel: `${name} 확정`,
      // The draft just changed: it may need a review first, so 확정 is not offered until the motion is read again.
      // A failed plan save drops that reading; 확정 is then refused with the save's own reason.
      commitWait: fresh || motionError || plan.saveError ? null : '동작 읽는 중',
      confirmReasonFor: fresh?.canConfirm ? fresh.reviewNo : null,
      afterCommit: mapped && standNeeded && !sendOpen ? standCommand : sendNext,
      side: sendBox,
      onDraft: noCuts ? onPoseDraft : onDraft,
      ...(!noCuts && (plan.planned || stride) && { onHistory }),
      stride: noCuts ? null : stride,
      ...(noCuts ? { timeline: plan.timeline } : {}),
      // The refusal's whole reason is in the check list too; the second line cuts a long one.
      checks: rejection ? [{ id: 'refused', level: 'block', label: `자세 검토 거절 · ${rejection.note}`, where: '' }, ...checks] : arrangeChecks([...checks, ...plan.checks]),
      checkActions: [recheck, ...(leave ? [leave] : [])],
      checkNote: motionRun ? null : checkFailure(stageRuns.find((r) => r.task.kind === 'check' && r.worker.type === 'app')),
      openChecks: checksSeq,
      body,
      timelineRows,
      onRowVisible: (rowId, visible) => { if (rowId === 'body-frame') setBody(visible) },
      onRedoCuts: (frameIds, current) => { setSendOpen(false); setAsk({ frameIds, current, overwrite: false, followSelection: true }) },
      onRedoSelection: ask?.followSelection ? followRedoSelection : undefined,
      measureTools: !!ask,
      redoFitWarnings,
      redoReadWhy,
      overlay: result?.afterPreview ? (at) => {
        // No cuts yet: the first built cut over the 부위 picture.
        const index = noCuts ? 0 : paintedCutIndex((fresh ?? motion)?.frames ?? [], at.frameId)
        // Only over a cut the request asked for (a one-cut picture is that cut alone).
        if (index < 0 || (!noCuts && !resultCuts.includes(at.frameId))) return null
        return <CandidatePicture key={result.afterPreview} src={result.afterPreview!} at={at} index={index} opacity={candidateOpacity} />
      } : noCuts ? plan.overlay : undefined,
      // W87: 고르기 전(새 기준, 손질 겹침)에는 그리기 도구를 끈다.
      ...(conflict || mustChoose || rejection || noCuts ? { tools: [] } : {}),
      bar: ask ? <>
        <select className="ws-input" aria-label="범위" value={ask.all ? 'all' : 'cuts'}
          onChange={(e) => setAsk({ ...ask, all: e.currentTarget.value === 'all' })}>
          <option value="cuts">{ask.current ? '현재 컷' : '고른 컷'} {cutWords(ask.frameIds)}</option>
          <option value="all">모든 컷</option>
        </select>
        {toPose ? null : <div className="wa-redo-reason">
            <textarea className="ws-input" aria-label="고칠 곳과 이유" placeholder={(fresh ?? motion)?.plan.kind === 'rig' ? '고칠 곳과 이유 (선택)' : '고칠 곳과 이유'} autoFocus
              disabled={!fresh || !sentCuts.length} value={askReason} onChange={(e) => {
                if (!fresh) return
                saveMotionRedoDraft(askKey(sentCuts), e.target.value, fresh.frames, sentCuts)
                refreshAskReason((n) => n + 1)
              }} />
          </div>}
        {handCuts.length ? <button type="button" className="ws-btn" aria-pressed={ask.overwrite} onClick={() => setAsk({ ...ask, overwrite: !ask.overwrite })}>
          {ask.overwrite ? '✓' : ''}손질한 컷도</button> : null}
        {redoConflict ? <>
          <span className="wa-bar-text" role="alert">{redoConflict.text === null ? '다른 창에서 이 글을 보냈습니다' : '다른 창에서 이 글을 바꿨습니다'}</span>
          <button type="button" className="ws-btn" onClick={() => showOtherRedoDraft(askKey(sentCuts))}>{redoConflict.text === null ? '내 글 지우기' : '그 글 보기'}</button>
          <button type="button" className="ws-btn" onClick={() => { keepMyRedoDraft(askKey(sentCuts)).catch(() => undefined) }}>내 글로 저장</button>
        </> : null}
        {redoSaveProblem ? <span className="wa-bar-text" role="alert">글 저장 안 됨 · 다시 저장하는 중 ({redoSaveProblem})</span> : null}
        <button type="button" className="ws-btn" onClick={() => setAsk(null)}>그만두기</button>
      </> : motionRun ? <>
        {cleanupButton}
        {mapped ? null : <button type="button" className="ws-btn" disabled={!!busy || motionRun.stopping} onClick={() => void (pressed ? stopMaking(pressed.name) : cancel(motionRun.runId))}>취소</button>}
      </> : waitingRun ? <>
        {result?.poseSheet && <button type="button" className="ws-btn" onClick={() => setOnCanvas(null)}>모형과 견주기</button>}
        <span className="wa-bar-text">후보{resultWords ? ` · 컷 ${resultWords}` : ''}</span>
        <OpacityControl label="후보" value={candidateOpacity} onChange={setCandidateOpacity} />
        {result?.overlaps.length ? <>
          <button type="button" className="ws-btn" onClick={() => candidate.onKeepAll('ai')}>겹친 픽셀 후보로</button>
          <button type="button" className="ws-btn" onClick={() => candidate.onKeepAll('mine')}>겹친 픽셀 내 것</button>
        </> : null}
        <button type="button" className="ws-btn" disabled={!!busy} onClick={() => void discard()}>버리기</button>
      </> : conflict ? <>
        <span className="wa-bar-text">겹침 {conflicts.indexOf(conflict) + 1}/{conflicts.length} · {conflict.part} · 컷 {conflict.cuts.join(', ')} · {conflict.cells}칸</span>
        {conflicts.length > 1 ? <button type="button" className="ws-btn" aria-label="다음 겹침" onClick={() => setHandAt((handAt + 1) % conflicts.length)}>다음 겹침</button> : null}
        <button type="button" className="ws-btn" aria-pressed={!handNew[conflict.shapeId]} onClick={() => setHandNew({ ...handNew, [conflict.shapeId]: false })}>{handNew[conflict.shapeId] ? '' : '✓'}손질 유지</button>
        <button type="button" className="ws-btn" aria-pressed={!!handNew[conflict.shapeId]} onClick={() => setHandNew({ ...handNew, [conflict.shapeId]: true })}>{handNew[conflict.shapeId] ? '✓' : ''}새 기준</button>
      </> : rejection ? <>
        <button type="button" className="ws-btn" disabled={!!buildWhy} title={buildWhy ?? '검토를 넘긴 기록이 이 동작에 남음'}
          onClick={() => void motionAct('그래도 만드는 중', () => window.aixelMotions.buildPastReview(motionTarget!, rejection.runId, shownView!.draftHash, !cleanup, (phase) => setBusy(phase.replace('짓는 중', '만드는 중'))),
            '검토를 넘긴 기록이 이 동작에 남습니다.')}>그래도 만들기</button>
        {keepButton}
        {leaveButton}
      </> : mustChoose || canKeep ? <>
        <span className="wa-bar-text">{baseLabel} · 새 기준 {upstream!.latestSourceVersion}판</span>
        {handToggle}
        {keepButton}
      </> : <>
        {openDrawnPose && <button type="button" className="ws-btn" disabled={!!rescueWhy} title={rescueWhy ?? undefined} onClick={openDrawnPose}>자세</button>}
        {plan.bar}
        {mapped && plan.planned && shownView?.draftHash && <button type="button" className="ws-btn" disabled={!!rescueWhy} title={rescueWhy ?? undefined}
          onClick={() => { setOffLimb(null); setCutLayers(motionStage) }}>부위 바꾸기</button>}
        {redrawCuts.length > 0 && <button type="button" className="ws-btn" disabled={!!(rescueWhy ?? runChoice.why)}
          title={rescueWhy ?? runChoice.why ?? undefined} onClick={() => setAsk({ frameIds: redrawCuts, overwrite: false })}>
          다시 그리기 · {redrawCuts.length}컷</button>}
        {cleanupButton}
        {leaveButton}
        {chooseBase ? toPose ? <button type="button" className="ws-btn" disabled={!!rescueWhy} title={`${baseLabel} · 새 기준 ${upstream.latestSourceVersion}판`} onClick={toPose.run}>{toPose.label}</button> : <button type="button" className="ws-btn" disabled={!!rescueWhy} title={rescueWhy ?? `${baseLabel} · 새 기준 ${upstream.latestSourceVersion}판`} onClick={rebase}>새 기준 고르기</button> : null}
      </>
    }
    live = !sendOpen && (!!ask || !!motionRun || !!waitingRun)
    if (sendOpen) slots.next = sendNext
    else if (ask && toPose) {
      slots.next = toPose
      slots.state = '자세를 정해야 다시 그림'
    } else if (ask) {
      slots.next = { id: 'ask', label: `다시 요청 · ${sentCuts.length}컷`, run: () => void sendRedo(sentCuts, handCuts.length > 0, askReason), disabledWhy: askWhy }
      slots.state = `${askLabel} ${cutWords(askedCuts)}`
      if (redoRules && 'error' in redoRules) slots.note = redoRules.error
      if (ask.refused) {
        slots.note = ask.refused
        slots.noteKey = `ask:${ask.refused}`
      }
    } else if (motionRun) {
      const words = reconnectingWords(motionRun) ?? (motionRun.state === 'queued' ? 'AI 대기 중' : motionRun.task.kind === 'check' ? (motionRun.worker.type === 'app' ? '동작 검사 중' : '그림 검토 중')
        : motionRun.task.kind === 'redo' ? '컷 그리는 중' : 'AI 실행 중')
      slots.next = mapped ? {
        id: 'stop', label: mapWords.stop, disabledWhy: motionRun.stopping ? mapWords.stopping : busy,
        run: () => void (pressed ? stopMaking(pressed.name) : cancel(motionRun.runId))
      } : plan.next ?? (motionRun.task.kind === 'redo' ? { id: 'take', label: '받기', run: () => undefined, disabledWhy: words }
        : { id: 'review', label: '검토 요청', ai: reviewChoice, aiTask: 'check', run: () => undefined, disabledWhy: words })
      slots.state = reconnectingWords(motionRun) ?? plan.state ?? words
    } else if (waitingRun) {
      slots.next = { id: 'take', label: '받기', run: () => void take(), disabledWhy: takeWhy }
      const fitWarnings = result?.drawnFitWarnings ?? []
      slots.state = RUN_END_WORDS[fitWarnings.length ? 'checkStopped' : 'waiting']
      slots.note = result?.warnings?.length ? result.warnings.join(' / ') : fitWarnings.length ? fitWarnings.join(' / ') : result?.overlaps.length ? `겹친 픽셀 ${result.overlaps.length}` : resultWords ? `후보 · 컷 ${resultWords} 겹쳐 봄` : null
      const readError = candidate.error || localStorage.getItem(readErrorKey)
      const receiveError = readError || localStorage.getItem(receiveKey)
      if (receiveError) {
        slots.state = readError ? '후보 읽기 실패' : '받기 실패'
        slots.note = receiveError
        if (readError) slots.next = { id: 'reload', label: '후보 다시 읽기', disabledWhy: busy, run: () => {
          localStorage.removeItem(readErrorKey)
          candidate.reload()
        } }
      }
      if (waitingRun.progress.generationNotice) slots.note = withGenerationNotice(slots.note, waitingRun.progress.generationNotice)
      slots.noteKey = waitingRun.runId
    } else if (otherResult) {
      // A run's end is said over the last note, as a candidate waiting is.
      live = true
      slots.next = { id: 'take', label: '받기', run: () => openResult(otherResult), disabledWhy: busy }
      slots.state = RUN_END_WORDS[otherResult.checkStopped ? 'checkStopped' : 'waiting']
      slots.note = `${directions.find((d) => d.dir === otherResult.dir)?.label ?? '기준 방향'} · ${otherResult.checkStopped ? '그림 맞춤 확인' : '컷 받기 전'}`
      slots.noteKey = otherResult.runId
    } else if (conflict) {
      slots.next = { id: 'hand', label: '고른 대로 정하기', disabledWhy: rescueWhy,
        run: () => void motionAct('손질 정하는 중', () => window.aixelMotions.chooseHand(motionTarget!, conflicts.filter(({ shapeId }) => !handNew[shapeId]).map(({ shapeId }) => shapeId))) }
      slots.state = carriedWords || `손질 겹침 ${conflicts.length}`
    } else if (toPose && (needsFrames || mustChoose || noCuts || plan.redraw.length || shownView?.frames.some(({ drawn }) => drawn?.state === 'missing'))) {
      slots.next = toPose
      slots.state = noCuts ? '자세 정하기 전' : needsFrames || mustChoose ? '새 기준으로 다시 그리기 전' : plan.state ?? '빈 컷 있음'
      slots.note = noCuts ? null : '자세를 정한 뒤 다시 그립니다. 그때까지 지금 컷은 그대로 있습니다.'
    } else if (mustChoose) {
      slots.next = { id: 'rebase', label: '새 기준 고르기', disabledWhy: rescueWhy, run: rebase }
      slots.state = upstream.needsSourceChoice ? '기준 그림 선택 필요' : `현재 기준 ${upstream.sourceVersion}판`
    } else if (rejection && shownView) {
      slots.next = { id: 'rereview', label: '고친 계획 검토 요청', disabledWhy: buildWhy ?? runChoice.why,
        run: () => void motionAct('검토 요청 중', () => startStage(shownView)) }
      slots.state = RUN_END_WORDS.checkStopped
      slots.note = `${RUN_TOOL_LABELS[rejection.tool]} 자세 검토 거절 · ${rejection.note}`
      slots.noteKey = `refused:${rejection.runId}`
    } else if (plan.planned && ended?.end === 'failed' && again) {
      live = true
      slots.next = plan.next ?? again
      slots.state = '그림 만들기 실패'
      slots.note = note?.runId === ended.run.runId ? note.text : ended.run.failure?.detail || runEndWhy(ended.run)
      slots.noteKey = ended.run.runId
    } else if (plan.next && !fresh?.draftHash) {
      slots.next = plan.next
      slots.state = plan.state
    } else if (ended && again) {
      live = true
      slots.next = again
      slots.state = runEndWords(ended.end, ended.run)
      slots.note = generationMessage(ended.run) ?? runEndWhy(ended.run)
      slots.noteKey = `${ended.run.runId}:${ended.end}`
    } else if (needsFrames && shownView) {
      slots.next = { id: 'build', ...(shownView.plan.kind !== 'hold' && !shownView.model?.template && { ai: runChoice, aiTask: 'stage' as const }), label: upstream ? '새 기준으로 만들기' : '동작 만들기', disabledWhy: buildWhy ?? (shownView.plan.kind === 'hold' ? null : runChoice.why),
        run: () => void motionAct('만들기 보내는 중', () => startStage(shownView)) }
      slots.state = !upstream ? '컷 만들기 필요' : !keptHand.length ? '새 기준 컷 만들기 전'
        : `새 기준 컷 만들기 전 · 손질한 컷 ${cutWords(keptHand)} ${rebaseHand ? '덮어 그림' : '그대로 둠'}`
    } else if (noCuts) {
      slots.next = { id: 'build', label: '동작 만들기', run: () => undefined, disabledWhy: '동작 읽는 중' }
    } else if (shownView?.aiPlan?.widen?.blocked) {
      // W137: before 「다시 그리기」, which would meet the same narrow canvas.
      const { room, by } = shownView.aiPlan.widen
      slots.next = { id: 'widen', label: `캔버스 넓히기 · ${roomWords(by)}`, disabledWhy: rescueWhy,
        run: () => void motionAct('캔버스 넓히는 중', () => window.aixelMotions.widenPlan(motionTarget!, room)) }
      slots.state = '캔버스보다 넓은 컷'
      slots.note = '이 동작의 캔버스만 넓힙니다. 몸과 발의 위치는 그대로입니다. 넓힌 뒤 빈 컷을 다시 그립니다.'
    } else if (plan.redraw.length && shownView) {
      slots.next = { id: 'redraw', label: `다시 그리기 · ${plan.redraw.length}컷`, disabledWhy: rescueWhy ?? runChoice.why,
        run: () => setAsk({ frameIds: plan.redraw, overwrite: false }) }
      slots.state = plan.state
    } else if (why && /검토/.test(why)) {
      slots.next = { id: 'review', label: '검토 요청', ai: reviewChoice, aiTask: 'check', run: () => void review(), disabledWhy: busy ?? reviewChoice.why }
      slots.state = lastFailure ? `그림 검토 실패 · ${lastFailure}` : why
    } else if (why && fresh?.draftHash && !fresh.confirmedSame) {
      // Something stops 「○○ 확정」: picture notes can be left on record; anything else is found in the check list.
      slots.next = leave && (!leaveWhy || leaveWhy === '확정 까닭 먼저') ? leave : { id: 'blocks', label: '막힌 곳 보기', run: () => setChecksSeq((n) => n + 1) }
      slots.state = why
    } else if (fresh?.confirmedSame && fresh.version !== null) {
      slots.state = `${fresh.name} ${fresh.version}판 확정`
    }
  }
  if (polishStage && handStage === motionStage && !sendOpen) {
    slots = {
      crumbMenus, ...navigation(), task: polishStage.name + ' · 직접 손질', onDraft, sequence,
      next: { id: 'polish', label: '다듬기 결과로', run: () => handEdit(null) },
      state: '손질한 컷은 선택해야 다시 다듬습니다.'
    }
  }
  if (slots.next && ['make', 'replan', 'resume', 'ask', 'draw', 'rereview'].includes(slots.next.id)) {
    const aiTask = slots.next.aiTask ?? (slots.next.id === 'ask' ? 'redo' : 'stage')
    const generations = aiTask === 'redo' || aiTask === 'stage' ? plan.generationLimit : undefined
    slots.next = { ...slots.next, ai: runChoice, aiTask, generations }
  }
  if (mapped) {
    const source = tasks.stages.find(({ def }) => def.id === editorStage)
    const checkId = slots.poseView === 'joints' ? 'modelOverlap' : 'flex'
    slots.canvasSources = {
      baseVersions: tasks.stages.find(({ def }) => def.id === '04-touch')?.versions ?? [],
      stages: tasks.stages,
      versions: source?.versions ?? [],
      runs: runs.filter((entry) => entry.target.stageId === editorStage && isEnded(entry)),
      rigPreview: source?.checks?.checks.find(({ id }) => id === checkId)?.pictureUrl,
      motion: place.kind === 'motion'
    }
  }
  if (place.kind === 'new') slots.side = sendBox
  if (note && note.at === placeKey(place) && !live && !(note.taken && motion?.confirmedSame)) slots.state = note.text
  if (slots.next?.id === 'read-runs') slots.state = plan.state
  if (plan.saveError) slots.state = plan.saveError
  if (motionFailed) {
    slots.next = readMotion
    slots.state = mapWords.motionError
    slots.note = motionFailed.reason
    slots.noteKey = `motion:${motionReads}`
  }
  if (place.kind === 'joints' ? !jointsPrepared : !posePrepared && place.kind !== 'motion' && !(place.kind === 'new' && canPlan)) {
    // W81 joint 첫 맞춤: no 관절 yet. The 모형 over the picture, fitted by the AI (its candidate laid over it) or used as
    // it is; the 관절 and 부위 are worked out from it, and the 관절 place opens on them.
    const model = tasks.stages.find(({ def }) => def.id === 'mannequin')
    const touch = tasks.stages.find(({ def }) => def.id === '04-touch')
    const picture = model?.model?.picture ?? touch?.versions.at(-1)?.preview ?? null
    const hasBody = tasks.graph.stages.some(({ id }) => id === PARTS)
    const active = slots.next && ['stop', 'review', 'upstream'].includes(slots.next.id) ? slots.next : poseWork.next
    const next = sendOpen ? sendNext : hasBody ? active : { id: 'touch', label: '손질로 돌아가기', run: () => openStage(firstStage('pixel') ?? '04-touch') }
    const box = { frameId: '', width: 320, height: 320, zoom: 1, flip: false }
    return (
      <WorkspaceFrame showCanvasBackground root={root} crumbs={[{ label: '라이브러리', onClick: onLibrary }]} task="첫 맞춤" {...navigation()}
        bar={<>{poseWork.bar}{place.kind === 'joints' && slots.bodyWork?.aiJoints &&
          <button type="button" className="ws-btn" onClick={slots.bodyWork.aiJoints}>AI로 관절 놓기</button>}</>}
        state={busy ?? (poseWork.live ? poseWork.state : null) ?? (note && note.at === placeKey(place) ? note.text : null) ?? poseWork.state ?? '모형 맞추기 전'}
        next={next} side={sendBox} tools={null} palette={null} checks={null} info=""
        undo={{ id: 'undo', label: '되돌리기', disabledWhy: '편집 전', run: () => undefined }}
        redo={{ id: 'redo', label: '다시 하기', disabledWhy: '편집 전', run: () => undefined }}
        canvas={<div className="wa-pose-first-picture" aria-label="첫 맞춤">
          {picture ? <img src={picture} alt="모형과 그림" /> : <p className="hint">그림 읽는 중</p>}
          {model?.model?.guide ? <img src={model.model.guide} alt="" /> : null}
          {poseWork.overlay?.(box)}
          {poseWork.dialog}
        </div>} />
    )
  }
  if (place.kind === 'new' && source?.picker && !place.standing && !continuing && !job?.running) return (
    <WorkspaceFrame root={root} crumbs={[{ label: '라이브러리', onClick: onLibrary }]} crumbMenus={slots.crumbMenus} task={slots.task} {...navigation()}
      bar={slots.bar} state={busy ?? (note && note.at === placeKey(place) ? note.text : null) ?? slots.state ?? ''} next={slots.next ?? null} side={sendBox}
      tools={null} palette={null} checks={null} info=""
      undo={{ id: 'undo', label: '되돌리기', disabledWhy: '편집 전', run: () => undefined }}
      redo={{ id: 'redo', label: '다시 하기', disabledWhy: '편집 전', run: () => undefined }}
      canvas={source.picker} />
  )
  const redoEntry = want.kind === 'motion' && want.stageId === stageId ? want : null
  const startFrame = todoFrame ?? (redoEntry?.currentCut ? redoEntry.frameIds?.[0] : undefined) ?? (place.kind === 'motion' ? place.frameId : undefined)
  const checkedCuts = redoEntry?.currentCut ? undefined : redoEntry?.frameIds
  return (
    <Editor
      key={`${stageId}/${opened}`}
      target={target}
      onBack={onLibrary}
      onStage={null}
      workspace
      start={startFrame || checkedCuts || mapped && slots.poseView === 'pose' ? {
        frameId: startFrame, checkedCuts, partId: mapped && slots.poseView === 'pose' ? pickedPart.current : undefined, issueCell: todoFocus?.kind === 'check' ? todoFocus.cell : undefined
      } : undefined}
      character={{ ...slots, onRecutGuides: mapped ? undefined : onRecut, onLost, planOrder: plan.planned ? plan.order : undefined }}
      onOpenStage={legacyRig ? onOld : openStage}
      motionCutEditor={motionCutEditor}
    />
  )
}
