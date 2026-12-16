import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { EditorStart } from '../editor/editorEntry'
import type { CharacterTodo, TodoFocus } from '../../shared/characterTodos'
import { CharacterTodos, cutsText, useCharacterTodos } from './CharacterTodos'
import { useCharacterTasks } from './tasks/CharacterTaskScreen'
import { AssetTaskStrip, CharacterTaskAssetLine, TaskStripSpace } from './tasks/TaskStrip'
import { taskEntryStage } from './stageModel'
import { failureWords, rigPlanFailureWords } from './todoRows'
import { useMotionNext } from './MotionNext'
import type { PictureSetPick } from '../../shared/assetInputs'
import { drawnCutsToSend, drawnCutWords, DRAWN_CUTS_TEXT, handEditedWords, isPictureRigIssue, motionFileNameBad, RIG_CUTS_TEXT, TEMPLATE_BUILD, type MotionDraftRecord, type MotionSummary, type ModelMotionConflict, type ModelMotionRequest, type MotionList, type MotionPlan, type MotionPose, type MotionRequest, type MotionView, type PickInfo, type RigMotionIssue, type RigPlanBone } from '../../shared/motions'
import { runNeedsLogin, RUN_TOOL_LABELS, type RunTask, type RunTool, type RunView, type RunWorker } from '../../shared/runs'
import { DIRECTION_WORDS, directionPartsLabel, RIG_STAGES, type Direction, type RigMotionPlan, type RigPose } from '../../shared/rig'
import { oldMotionsWords } from './OldMotionsAsk'
import { PIXEL_CHARACTER_BASE, type StageTarget } from '../../shared/stages'
import { RunLoginHelp } from '../common/RunLoginHelp'
import { RunChoiceFields, saveTool, useRunChoice } from '../common/RunChoice'
import { TopBar, useAssetRuns } from '../common/TopBar'
import { useFocusCount, useProfileRefresh } from '../useFocus'
import { MotionPicker } from './MotionPicker'
import { RigRefreshNotice, usePoseTask } from './RigRefreshNotice'
import { StepChips } from '../common/StepChips'
import { bandOf, excess, figureFloor, misfitText, walkRows } from './holdPlan'
import '../scene/sceneEditor.css'
import { ResultCard, ZoomCard } from './Cards'
import { CompareView, Single, Slider, type CompareMode } from './Picture'
import { cellKey, isEnded, motionConfirmedText, taskReturnLabel } from './words'
import { onCut, runMergePaints } from './runMerge'
import { usePaintedPreview } from '../common/images'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { draftAgainFor } from '../../shared/motionDraft'
import { CLEANUP_HELP, groupIssues, motionConfirmWhy, PICK_TODO_WORDS, splitCells } from './motionChecks'
import { useRunReview } from './useRunReview'
import { WorkProgress } from './WorkProgress'
import './stage.css'
import './motion.css'
import { FinishToggle, useFinishedPictures } from '../common/finish'

const NEW_REQUEST: MotionRequest = { name: '', description: '', frameCount: 4, loop: true }
/** The rig pose fields start as empty objects, so their shape is written beside the box (RigPose in shared/rig.ts). */
const RIG_POSE_HINT = 'poses에 컷마다 하나씩 적습니다. rot은 뼈 이름별 부모 기준 각도(°), world는 화면 기준 각도(°), ' +
  'move는 뼈 이름별 칸 이동 {"x": 0, "y": -2}(부모 없는 뼈를 옮기면 몸 전체), ik는 사슬 이름별 끝이 닿을 칸 {"x": 3, "y": 10}, ' +
  'attach는 부위별 보일 모양 이름(null이면 숨김), order는 부위별 그리는 순서(클수록 앞)입니다. ' +
  '예: "move": {"torso": {"x": 0, "y": -2}}'

/** Electron wraps a main-process throw as 「Error invoking remote method 'motions:plan': Error: …」; show only the sentence. */
const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
/** The other model's own CLI defaults: the account and model picked here belong to the tool that made the cuts. */
const cli = (tool: RunTool): RunWorker => ({ type: 'cli', choice: { tool, model: null, account: null, effort: null } })

/**
 * B7 review 1: a request that ends after the person moved on (the 일 줄, another motion, another character) still finishes,
 * but only moves the screen if the place it was started from is still open. `start()` returns that check.
 */
function useStillOpen(place: string): () => () => boolean {
  const open = useRef<string | null>(place)
  useEffect(() => {
    open.current = place
    return () => { open.current = null }
  }, [place])
  return () => {
    const started = open.current
    return () => started !== null && open.current === started
  }
}

function motionName({ name, direction }: MotionSummary): string {
  if (!direction) return name
  const suffix = `-${direction.dir}`
  const base = name.endsWith(suffix) ? name.slice(0, -suffix.length) : name
  return `${base} · ${DIRECTION_WORDS[direction.dir]}`
}

function directionWord(id: string): string {
  return Object.hasOwn(DIRECTION_WORDS, id) ? DIRECTION_WORDS[id as Direction] : id
}

interface Props {
  root: string
  assetId: string
  assetName: string
  isCharacter: boolean
  stageId: string | null
  frameIds?: string[]
  todoFocus?: TodoFocus
  onTodo: (todo: CharacterTodo) => void
  onLibrary: () => void
  onBase: () => void
  onOpen: (stageId: string | null) => void
  /** `frameId`: the cut picked on the motion screen, so the editor opens on it. */
  onEditor: (stageId: string, start?: EditorStart) => void
  /** M11d-2: a stage of the character (the 준비 상태 of 「동작 고르기」). */
  onStage: (stageId: string) => void
  /** M11d-2 「동작 편집기에서 열기」: a library motion in the key editor, shown on this character's 모형. */
  onOpenDoc: (id: string) => void
  /** B7: a character with tasks shows the 일 줄 here; a task opens on its stage (the task screen), 게임에 보내기 on its own screen. */
  onTask?: (stageId: string) => void
  onSend?: (stageId: string) => void
}

type OverrideWork = { stageId: string; startedAt: string; phase: string; endedAt?: number }

/** B7: where a confirmed motion is sent from, said under the motion. */
interface SendWay { button: string; onClick: () => void }

export function MotionScreen(props: Props): React.JSX.Element {
  const { root, assetId, stageId, assetName, onLibrary, onOpen, onStage, onOpenDoc, onTask, onSend } = props
  // B7: a character with tasks goes back to its task screen and sends from 게임에 보내기 on the 일 줄; one on the stage
  // screens (과도기) goes back to the stage its library row opens and sends from the stage the game gets.
  const tasks = useCharacterTasks(root, assetId, true)
  const taskView = tasks.read.state === 'read' ? tasks.read.view : null
  const lastTask = taskView?.tasks.at(-1)
  const taskEntry = taskView && lastTask && onTask && onSend ? taskEntryStage(lastTask, taskView.stages) : null
  const onBase = taskEntry && onTask ? () => onTask(taskEntry) : props.onBase
  // B7 review 2: a 과도기 character reads no stages (its task list is empty), so the stage the game gets comes from the graph.
  const exportStage = taskView?.graph.stages.find(({ id }) => id === (taskView.graph.exportStage ?? '04-touch'))
  const sendWay: SendWay = taskEntry && onSend ? { button: '게임에 보내기', onClick: () => onSend(taskEntry) }
    : exportStage ? { button: `${exportStage.label} 단계 화면으로`, onClick: () => onStage(exportStage.id) }
    : { button: '단계 화면으로 가기', onClick: props.onBase }
  // W74: 「모형 단계 더하기」 and 「부위 리그 더하기」 sit on the 손질 stage screen, not on the character's task screen.
  const toTouch = (): void => onStage(PIXEL_CHARACTER_BASE[3])
  const stillOpen = useStillOpen(`${assetId}/${stageId ?? ''}`)
  const runs = useAssetRuns(root, assetId)
  const [list, setList] = useState<MotionList | null>(null)
  const designForm = useRef<HTMLDetailsElement>(null)
  const [activeBuildName, setActiveBuildName] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // The motion list can tell whether a legacy character has tasks before their full view arrives.
  const canShowTaskStrip = !!onTask && !!onSend
  const readingTaskLayout = canShowTaskStrip && props.isCharacter && !list && !error && tasks.read.state === 'reading'
  const reserveTaskStrip = canShowTaskStrip && !taskView && (list?.hasCharacterTasks ?? readingTaskLayout)
  const [revision, setRevision] = useState(0)
  const [overrideWork, setOverrideWork] = useState<OverrideWork | null>(null)
  const [starting, setStarting] = useState(false)
  const focus = useFocusCount()
  const refresh = (): void => setRevision((value) => value + 1)
  const [focusMotion, setFocusMotion] = useState<{ stageId: string; section: 'result' | 'review' } | null>(null)
  const focusMotionSection = (id: string, section: 'result' | 'review'): void => {
    setFocusMotion({ stageId: id, section })
    if (stageId !== id) onOpen(id)
  }
  const next = useMotionNext({ root, assetId, runs, list, stageId, onOpen, onChanged: refresh, onFocusMotion: focusMotionSection })
  const jobs = list?.pick?.jobs
  const activePress = jobs?.find(({ running }) => running)
  const hasPress = !!activePress
  const redoStates = runs.filter(({ task }) => task.kind === 'redo')
    .map(({ runId, state, decision }) => `${runId}/${state}/${decision}`).join(',')
  const rebuilding = list?.oldBase?.rebuild?.going === true
  const overriding = !!overrideWork && overrideWork.endedAt === undefined
  useEffect(() => {
    if (!hasPress && !overriding && !rebuilding) return
    const timer = setInterval(() => setRevision((value) => value + 1), 1500)
    return () => clearInterval(timer)
  }, [hasPress, overriding, rebuilding])
  const activeBuild = stageId === null ? activeMotionBuild(jobs ?? [], activeBuildName) : null
  const openPicker = (): void => onOpen(null)
  const motions = list?.motions ?? []
  const openMotion = motions.find((motion) => motion.stageId === stageId)
  const groupOf = (motion: MotionSummary): string => motion.direction?.of ?? motion.name
  const currentGroup = openMotion ? groupOf(openMotion) : null
  const groups = new Map<string, MotionSummary[]>()
  for (const motion of motions) {
    const name = groupOf(motion)
    const group = groups.get(name)
    if (group) group.push(motion)
    else groups.set(name, [motion])
  }
  const directions = currentGroup ? groups.get(currentGroup) ?? [] : []
  const hasDirections = motions.some(({ direction }) => !!direction)
  const [lastMotionId, setLastMotionId] = useState<string | null>(null)
  const backToMotion = motions.find((motion) => motion.stageId === lastMotionId) ?? motions[0]
  useEffect(() => { if (stageId) setLastMotionId(stageId) }, [stageId])
  const hereName = openMotion ? motionName(openMotion) : activeBuild ? activeBuild.name : null
  const todos = useCharacterTodos({ root, assetId, current: stageId ?? (activeBuild ? activeBuild.stages.map(({ stageId }) => stageId) : null), runs, revision })
  // p2b 4: the cut plan's main button is the screen's orange one while it shows; the to-do buttons stay plain.
  const [planShown, setPlanShown] = useState(false)
  const [editorAvailable, setEditorAvailable] = useState(false)
  const readList = useRef<(() => void) | null>(null)
  useEffect(() => {
    let live = true
    let reading = false
    let refreshPending = false
    const drain = async (): Promise<void> => {
      reading = true
      do {
        refreshPending = false
        try {
          const value = await window.aixelMotions.list({ root, assetId })
          if (!live) return
          setList(value)
          setError(null)
        } catch (reason) {
          if (!live) return
          setError(messageOf(reason))
        }
      } while (refreshPending)
      reading = false
    }
    readList.current = () => {
      // Apply the current reply, then read again once for any refreshes it took to come back.
      if (reading) refreshPending = true
      else void drain()
    }
    return () => { live = false }
  }, [root, assetId])
  // A list read can span the end of a press and pair old results with a stopped timer.
  useEffect(() => { readList.current?.() }, [root, assetId, stageId, focus, revision, hasPress, redoStates])

  return (
    <div className="app">
      <TopBar crumbs={[{ label: '라이브러리', onClick: onLibrary }, { label: assetName, onClick: onBase }, { label: '동작' }]} root={root}
        localWork={activePress?.progress?.phase ?? (overrideWork && overrideWork.endedAt === undefined ? overrideWork.phase : starting ? '동작 만들기 준비 중' : undefined)} />
      {taskEntry || reserveTaskStrip ? <CharacterTaskAssetLine name={assetName} /> : null}
      {taskEntry && taskView && onTask && onSend ? <AssetTaskStrip view={taskView} runs={runs} place="motion" onTask={onTask}
        onSend={() => onSend(taskEntry)} onMotions={openPicker} /> : reserveTaskStrip ? <TaskStripSpace className="motion-task-space" /> : null}
      <div className="motion-workspace" inert={readingTaskLayout}>
        <div className="motion-page">
          <nav className="motion-tabs" aria-label="동작 목록">
            <div className="motion-tab-row">
              <button type="button" className="btn motion-back" onClick={onBase}>
                {taskEntry && lastTask ? taskReturnLabel(lastTask.id) : '단계 화면으로'}
              </button>
              {[...groups].map(([name, members]) => {
                const base = members.find((motion) => !motion.direction) ?? members[0]
                const selected = currentGroup === name
                return <button type="button" className="btn" key={name} aria-pressed={selected}
                  onClick={() => { if (!selected) onOpen(base.stageId) }}>
                  {name}{base.version ? ` · ${base.version}판` : ''}{members.some((motion) => motion.upstreamChanged) ? ' · 앞이 바뀜' : ''}
                  <span className={selected ? 'motion-picked' : 'motion-picked motion-unpicked'} aria-hidden="true">고름</span>
                </button>
              })}
              <button type="button" className="btn" aria-expanded={stageId === null} disabled={stageId === null && !backToMotion} onClick={() => {
                if (stageId !== null) openPicker()
                else if (backToMotion) onOpen(backToMotion.stageId)
              }}>{PICK_TAB}</button>
            </div>
            {hasDirections ? (
              <div className="motion-tab-row motion-directions" role="group" aria-label="방향">
                {directions.some(({ direction }) => !!direction) ? directions.map((motion) => (
                  <button type="button" className="btn" key={motion.stageId} aria-current={stageId === motion.stageId ? 'page' : undefined} onClick={() => onOpen(motion.stageId)}>
                    {motion.direction ? DIRECTION_WORDS[motion.direction.dir] : '기준 방향'}{motion.version ? ` · ${motion.version}판` : ''}
                    {motion.upstreamChanged ? ' · 앞이 바뀜' : ''}
                    {motion.direction ? <span className="hint">{directionPartsLabel(motion.direction.dir)} {motion.sourceVersion}판 기준</span> : null}
                    <span className={stageId === motion.stageId ? 'motion-picked' : 'motion-picked motion-unpicked'} aria-hidden="true">고름</span>
                  </button>
                )) : null}
              </div>
            ) : null}
          </nav>
          <div className="motion-form-status" role="alert" tabIndex={error ? 0 : undefined}><ErrorWords text={error} /></div>
          {list?.oldBase ? <OldBaseRebuild root={root} assetId={assetId} oldBase={list.oldBase} motions={motions}
            onOpenReview={(id) => focusMotionSection(id, 'review')} onChanged={refresh} /> : null}
          {stageId ? (
            <MotionDetail key={stageId} {...props} onBase={onBase} sendWay={sendWay} stageId={stageId} runs={runs}
              focusSection={focusMotion?.stageId === stageId ? focusMotion.section : undefined} onSectionFocused={() => setFocusMotion(null)}
              pickJob={jobs?.find(({ stages }) => stages.some((stage) => stage.stageId === stageId))}
              overrideWork={overrideWork?.stageId === stageId ? overrideWork : null} onOverrideWork={setOverrideWork}
              onSummaryChange={refresh} onPlanShown={setPlanShown} onEditorAvailable={setEditorAvailable} />
          ) : list ? (
            <section aria-label={PICK_TAB}>
              {list.pick ? <MotionPicker root={root} assetId={assetId} pick={list.pick} motions={list.motions} runs={runs}
                onStage={onStage} onOpen={onOpen} onOpenDoc={onOpenDoc} onChanged={refresh} onActiveBuild={setActiveBuildName} onStarting={setStarting} onDesign={() => {
                  if (!designForm.current) return
                  designForm.current.open = true
                  designForm.current.querySelector('summary')?.focus()
                }} />
                : list.models ? <ModelMotion models={list.models} motions={list.motions} onAddModel={toTouch} onAddBody={() => onStage(RIG_STAGES[1])} onCreate={async (request) => {
                  const here = stillOpen()
                  const created = await window.aixelMotions.fromModel({ root, assetId }, request)
                  if (here()) onOpen(created.stageId)
                }} /> : list.addRig ? <NoRig addRig={list.addRig} onTouch={toTouch} /> : null}
              <NewMotion detailsRef={designForm} sourceVersion={list.sourceVersion} design={list.designInput} folded={!!list.pick} title={list.addRig && !list.pick ? DESIGN_OR : DESIGN_OWN}
                ai={list.pick ? { root, assetId, fitReady: !!list.pick.fit, runs, drafts: list.pick.drafts ?? [] } : undefined} onCreate={async (request) => {
                const here = stillOpen()
                const created = await window.aixelMotions.create({ root, assetId }, request)
                if (here()) onOpen(created.stageId)
              }} />
            </section>
          ) : error ? null : <p className="hint">동작을 읽는 중입니다…</p>}
        </div>
        <CharacterTodos todos={todos} runs={runs} onOpen={props.onTodo} onOpenMotion={stageId === null && !activeBuild ? onOpen : undefined}
          canOpen={({ focus }) => !stageId || editorAvailable || focus.kind !== 'check' || !focus.editor}
          hereTitle={hereName ? `${hereName}에서 고칠 것` : undefined}
          next={next?.node} nextPrimary={!!next?.primary || (stageId !== null && planShown)} doneWords={stageId === null ? PICK_TODO_WORDS : undefined} />
      </div>
    </div>
  )
}

/**
 * W60m (audit-w60k 상 4): the confirmed motions on an older 기준 그림 and one press that builds them all on the new one
 * (새 기준 고르기 → 동작 만들기 → 받아들이기, motion by motion). Review and confirm stay per motion.
 * A 기본 동작 is built by the app; another rig motion's pose review runs on the model last picked on this screen.
 */
function OldBaseRebuild({ root, assetId, oldBase, motions, onOpenReview, onChanged }: {
  root: string; assetId: string; oldBase: NonNullable<MotionList['oldBase']>; motions: MotionSummary[]
  onOpenReview: (stageId: string) => void; onChanged: () => void
}) {
  const pick = useRunChoice('none')
  const [error, setError] = useState<string | null>(null)
  const going = oldBase.rebuild?.going === true
  const { names, toBuild } = oldBase
  const built = motions.filter(({ name }) => names.includes(name) && !toBuild.includes(name))
  const stop = oldBase.rebuild?.stop
  if (!names.length && !going && !stop) return null
  return (
    <div className="motion-banner" role="group" aria-label="옛 기준 동작" data-todo="old-base" tabIndex={-1}>
      <span>
        {going ? '새 기준으로 만드는 중' : toBuild.length ? oldMotionsWords(toBuild) : '새 기준 적용'}
        {stop ? <><br />멈춤 · {stop}</> : null}
      </span>
      {toBuild.length > 0 && !going ? (
        <button type="button" className="btn" disabled={pick.why !== null} onClick={() => {
          setError(null)
          saveTool(pick.choice.tool)
          void window.aixelMotions.rebuildOld({ root, assetId }, { type: 'cli', choice: pick.choice })
            .then(onChanged, (reason: unknown) => setError(messageOf(reason)))
        }}>동작 {toBuild.length}개를 새 기준으로 만들기</button>
      ) : null}
      {toBuild.length && !going ? <span className="hint">새로 그리기 동작의 이전 그림은 참고용으로 남습니다.</span> : null}
      {!going ? built.map(({ stageId, name }) => <button key={stageId} type="button" className="btn"
        onClick={() => onOpenReview(stageId)}>{name} 그림 검토 열기</button>) : null}
      {pick.why && toBuild.length && !going ? <span className="hint hint-warn">{pick.why}</span> : null}
      {error ? <span className="hint hint-warn" role="alert">{error}</span> : null}
    </div>
  )
}

/** 2판 2-5: after a refused pose review, the plan's button sends the changed plan to be reviewed again. */
const RE_REVIEW = '고친 계획 검토 요청'

const PICK_TAB = '동작 더 만들기'

export function activeMotionBuild(jobs: PickInfo['jobs'], name: string | null): PickInfo['jobs'][number] | null {
  const chosen = jobs.find((job) => job.name === name)
  if (chosen) return chosen
  const latest = jobs.reduce<PickInfo['jobs'][number] | null>((last, job) => {
    if (!last) return job
    if (!!job.running !== !!last.running) return job.running ? job : last
    return job.startedAt > last.startedAt ? job : last
  }, null)
  if (!latest || (!latest.running && !latest.stop && !latest.later.length && latest.steps?.every(({ state }) => state === 'built'))) return null
  return latest
}

export function paintedCutIndex(frames: MotionView['frames'], frameId: string | undefined): number {
  return frames.findIndex(({ id }) => id === frameId)
}

function drawRequestCuts(task: RunTask): string[] | undefined {
  if (task.kind === 'stage') return task.drawCuts?.cuts
  if (task.kind === 'redo' && task.redo.kind === 'cuts') return task.redo.frameIds
}

type DrawingReceipt = { received: string[]; empty: string[] }

export function drawingReceipt({ drawnHistory }: Pick<MotionView, 'drawnHistory'>, run: RunView): DrawingReceipt | null {
  const requested = drawRequestCuts(run.task)
  const taken = drawnHistory?.received[run.runId]
  if (!requested || !taken) return null
  return {
    received: requested.filter((id) => taken.includes(id)),
    empty: requested.filter((id) => !taken.includes(id))
  }
}

export function drawingRetries(view: Pick<MotionView, 'stageId' | 'frames' | 'drawnHistory'>, runs: RunView[]) {
  const history = view.drawnHistory
  const cuts: string[] = []
  const empty: string[] = []
  const failed: string[] = []
  let latestReceipt: DrawingReceipt | null = null
  if (!history) return { cuts, empty, failed, latestReceipt }
  const latest = new Map<string, { queuedAt: string; result: 'received' | 'empty' | 'failed' }>()
  // An unrelated redraw leaves each older miss in place.
  for (const run of runs) {
    if (run.target.stageId !== view.stageId || run.queuedAt < history.since) continue
    const receipt = run.decision === 'accepted' ? drawingReceipt(view, run) : null
    latestReceipt ??= receipt
    if (!receipt && run.state !== 'failed') continue
    for (const id of drawRequestCuts(run.task) ?? []) {
      if (latest.has(id)) continue
      const result = !receipt ? 'failed' : receipt.received.includes(id) ? 'received' : 'empty'
      latest.set(id, { queuedAt: run.queuedAt, result })
    }
  }
  for (const { id, drawn } of view.frames) {
    const run = latest.get(id)
    if (!run || !drawn || drawn.handEdited || run.result === 'received' || (drawn.restoredAt && drawn.restoredAt >= run.queuedAt)) continue
    cuts.push(id)
    if (run.result === 'empty') empty.push(id)
    else failed.push(id)
  }
  return { cuts, empty, failed, latestReceipt }
}

function receiptCutsText(frames: MotionView['frames'], ids: string[]): string {
  const numbers = frames.flatMap(({ id }, i) => ids.includes(id) ? [i + 1] : [])
  return numbers.length ? `${cutsText(numbers)}번` : ''
}

function DrawingReceiptLine({ frames, receipt, accepted = false }: {
  frames: MotionView['frames']; receipt: DrawingReceipt; accepted?: boolean
}) {
  const received = receiptCutsText(frames, receipt.received)
  const empty = receiptCutsText(frames, receipt.empty)
  if (!empty) return null
  return <p className="hint">{accepted ? '지난 결과 · ' : ''}{received ? `새로 받은 컷 ${received} · ` : ''}
    비어 온 컷 {empty} ({accepted ? '받기 전 상태 유지' : '지금 상태 유지'})</p>
}

/** M20 (8): the two ways of a planned motion. 「틀」 read as 몸 틀, so the first is named by what it does. */
const DRAW_WORDS = '컷마다 새로 그리기'
const HOLD_WORDS = '기준 그림 한 장 움직이기'

/** M20 (17): a run's own error words (a Python error, a path) fold under 「자세히」 below the app's plain sentence. */
function FailureWords({ reason, detail }: { reason: string; detail?: string | null }): React.JSX.Element {
  return <>{reason}{detail ? <details className="motion-error-detail"><summary>자세히</summary><span>{detail}</span></details> : null}</>
}

/** A thrown message in a program's own words (「FileNotFoundError: …」, a file path) gets a plain line above it. */
function ErrorWords({ text }: { text: string | null }): React.JSX.Element | null {
  if (!text) return null
  const words = failureWords(text, null, '하던 일을 마치지 못했습니다.')
  return <FailureWords reason={words.reason} detail={words.detail} />
}

/** U1 (13): the second way in, a motion planned from words; folded under 「기본 동작으로 만들기」 when that is there. */
const DESIGN_OWN = '동작 직접 설계하기'
const DRAFT_NO_MODEL = '확정한 모형 필요'
/** M20 (6): under the 기본 동작 note of a character without a part rig. */
const DESIGN_OR = '또는 직접 설계하기'

/** M20 (6): a character without a part rig has no 기본 걷기; say why and send the person to 04, where the buttons are. */
function NoRig({ addRig, onTouch }: { addRig: NonNullable<MotionList['addRig']>; onTouch: () => void }) {
  return (
    <section className="motion-card motion-request" aria-label="기본 동작">
      <h1>기본 동작</h1>
      <p className="hint">{addRig === 'model' ? '모형 단계 없음' : '부위 리그 없음'}</p>
      <div className="motion-actions"><button type="button" className="btn btn-sm" onClick={onTouch}>{addRig === 'model' ? '모형 단계 더하기로 가기' : '부위 리그 더하기로 가기'}</button></div>
    </section>
  )
}

interface DraftAi {
  root: string
  assetId: string
  /** The character's 모형 is confirmed: the draft is written on it. */
  fitReady: boolean
  runs: RunView[]
  drafts: MotionDraftRecord[]
}

/** W55b: the newest AI 초안 run of the character (it lives on the 모형, so leaving this tab loses nothing). */
const latestDraftRun = (runs: RunView[]): RunView | null =>
  runs.filter((run) => run.task.kind === 'motionDraft').sort((a, b) => b.number - a.number)[0] ?? null

function NewMotion({ detailsRef, sourceVersion, design, folded, title, ai, onCreate }: { detailsRef: React.Ref<HTMLDetailsElement>; sourceVersion: number | null; design?: PictureSetPick; folded: boolean; title: string; ai?: DraftAi; onCreate: (request: MotionRequest) => Promise<void> }) {
  const draftRun = ai ? latestDraftRun(ai.runs) : null
  const asked = draftRun?.task.kind === 'motionDraft' ? draftRun.task : null
  // Back on this tab, the form shows what the last AI 초안 asked.
  const [request, setRequest] = useState<MotionRequest>(() => asked ? { name: asked.name, description: asked.request, frameCount: asked.cuts, loop: asked.loop } : NEW_REQUEST)
  const [direction, setDirection] = useState(design?.design.direction ?? '')
  const choices = design?.directions.filter(({ frames }) => frames.length <= 24) ?? []
  const selected = choices.find(({ id }) => id === direction) ?? choices[0]
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const runChoice = useRunChoice()
  const create = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try { await onCreate(request) }
    catch (reason) { setError(messageOf(reason)) }
    finally { setBusy(false) }
  }
  const going = !!draftRun && !isEnded(draftRun)
  const sameAsk = !!asked && asked.name.trim() === request.name.trim()
  const draftWhy = !ai ? null : !ai.fitReady ? DRAFT_NO_MODEL : going ? 'AI가 자세 초안을 쓰는 중입니다…'
    : !request.name.trim() || !request.description.trim() ? '동작 이름과 움직임 필요'
      : motionFileNameBad(request.name) ? '파일 이름에 쓸 수 없는 글자 있음' : busy ? '처리 중' : runChoice.why
  const askDraft = async (): Promise<void> => {
    if (!ai || draftWhy) return
    setBusy(true)
    setError(null)
    try {
      // Asking again: what failed goes with it, and the draft last saved for the same name gets its next 판.
      const failed = sameAsk && draftRun?.state === 'failed' && draftRun.failure
        ? `앞 요청이 실패한 까닭: ${draftRun.failure.reason}${draftRun.failure.detail ? ` (${draftRun.failure.detail})` : ''}` : ''
      const again = draftAgainFor(ai.drafts, request.name)
      const why = [reason.trim(), failed].filter(Boolean).join('\n')
      saveTool(runChoice.choice.tool)
      const started = await window.aixelRuns.startRun({
        target: { root: ai.root, assetId: ai.assetId, stageId: MANNEQUIN_STAGE },
        task: { kind: 'motionDraft', name: request.name.trim(), request: request.description.trim(), cuts: request.frameCount, loop: request.loop, ...(why ? { reason: why } : {}), ...(again ? { libraryId: again } : {}) },
        worker: { type: 'cli', choice: runChoice.choice }, seenDraftHash: null
      })
      if (!started.ok) setError(started.error)
      else setReason('')
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(false)
    }
  }
  const record = draftRun?.state === 'done' ? ai?.drafts.find((d) => d.runId === draftRun.runId) ?? null : null
  const loginFailed = runNeedsLogin(draftRun)
  const draftStatus = !draftRun ? null : going ? `실행 ${draftRun.number} · AI가 자세 초안을 쓰는 중입니다…`
    : draftRun.state === 'failed' ? `실행 ${draftRun.number} 실패${loginFailed ? '' : ` · ${draftRun.failure?.reason ?? '까닭을 남기지 않았습니다.'}`}`
      : draftRun.state === 'canceled' ? `실행 ${draftRun.number} 취소`
        : record ? `「${record.name}」 초안 · 동작 목록에 추가됨 · 미리 보기 → 이 캐릭터에 만들기` : null
  const form = (
    // W55b: with the AI 초안 the Enter key makes nothing; the empty plan is its own small button.
    <form className="motion-request-form" aria-label={DESIGN_OWN} onSubmit={(event) => { event.preventDefault(); if (!ai) void create() }}>
      {folded ? null : <h1>{title}</h1>}
      <p className="hint">{sourceVersion ? `기준 그림 ${sourceVersion}판` : '기준 그림 없음'}</p>
      <fieldset disabled={busy || sourceVersion === null}>
        <label>새 동작 이름<input className="input" required maxLength={80} value={request.name} onChange={(e) => setRequest({ ...request, name: e.target.value })} /></label>
        <label>어떻게 움직이나요?<textarea className="input" required rows={3} maxLength={4000} value={request.description} onChange={(e) => setRequest({ ...request, description: e.target.value })} /></label>
        <div className="motion-actions">
          <StepChips pickCurrent label="컷 수" value={request.frameCount} steps={[4, 6, 8, 12].map((n) => ({ value: n, text: `${n}컷` }))}
            onPick={(frameCount) => setRequest({ ...request, frameCount, pictureSetDirection: undefined })} now={`${request.frameCount}컷`}
            typed={{ min: 1, max: 24, unit: '컷', onTyped: (frameCount) => setRequest({ ...request, frameCount, pictureSetDirection: undefined }) }} />
          <label className="check-line"><input type="checkbox" checked={request.loop} onChange={(e) => setRequest({ ...request, loop: e.target.checked, pictureSetDirection: undefined })} /> 반복 재생</label>
        </div>
        {design ? <>
          <div className="motion-actions">
            <label>그림 세트 방향<select className="input" value={selected?.id ?? ''} disabled={!selected}
              onChange={(e) => setDirection(e.target.value)}>
              {choices.map(({ id, frames }) => <option key={id} value={id}>{directionWord(id)} · {frames.length}컷</option>)}
            </select></label>
            <button className="btn" type="button" disabled={!selected} onClick={() => {
              if (selected) setRequest({ ...request, frameCount: selected.frames.length, loop: design.loop, pictureSetDirection: selected.id })
            }}>그림 세트의 컷 시간 쓰기</button>
          </div>
          <p className="hint why-slot">{!selected ? '최대 24컷' : request.pictureSetDirection
            ? `컷 시간 · ${directionWord(request.pictureSetDirection)}` : ''}</p>
        </> : null}
        {ai ? <>
          {draftRun && isEnded(draftRun) ? <label>고칠 점 (다시 요청할 때)<textarea className="input" rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} /></label> : null}
          <RunChoiceFields pick={runChoice} />
          <div className="motion-actions">
            <button className="btn" type="button" disabled={draftWhy !== null} aria-describedby="motion-draft-why" onClick={() => void askDraft()}>AI 초안 받기</button>
            <button className="btn btn-sm" type="button" onClick={() => void create()}>빈 계획으로 직접 쓰기</button>
          </div>
          <p className="hint why-slot" id="motion-draft-why">{draftWhy ?? ''}</p>
          {draftStatus ? <p className="hint" role="status">{draftStatus}</p> : null}
          {draftRun?.state === 'failed' ? <>
            {loginFailed ? <>
              <RunLoginHelp key={draftRun.runId} run={draftRun} />
              <details key={`${draftRun.runId}:log`} className="motion-error-detail">
                <summary>실행 기록</summary>
                <span>{[draftRun.failure?.reason, draftRun.failure?.detail].filter(Boolean).join('\n')}</span>
              </details>
            </> : draftRun.failure?.detail ? <p className="hint">{draftRun.failure.detail}</p> : null}
            <p className="hint">고칠 점을 적고 「AI 초안 받기」를 다시 누르면 실패한 까닭도 함께 보냅니다.</p>
          </> : null}
        </> : <button className="btn" type="submit">계획 작성</button>}
      </fieldset>
      <div className="motion-form-status" role="alert" tabIndex={error ? 0 : undefined}><ErrorWords text={error} /></div>
    </form>
  )
  if (!folded) return <section className="motion-card motion-request">{form}</section>
  return (
    // A failed draft keeps the form open: its reason and 로그인 안내 are inside.
    <details ref={detailsRef} className="motion-card motion-request motion-fold" open={going || draftRun?.state === 'failed' || undefined}>
      <summary><strong>{DESIGN_OWN}</strong></summary>
      {form}
    </details>
  )
}

/** 「모형 동작에서」 (M10d): a confirmed library motion becomes this character's rig motion plan. */
function ModelMotion({ models, motions, onAddModel, onAddBody, onCreate }: { models: NonNullable<MotionList['models']>; motions: MotionSummary[]; onAddModel: () => void; onAddBody: () => void; onCreate: (request: ModelMotionRequest) => Promise<void> }) {
  const [motionId, setMotionId] = useState(models.options[0]?.id ?? '')
  const [nameOverride, setNameOverride] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const chosen = models.options.find((option) => option.id === motionId) ?? models.options[0]
  const baseName = chosen?.name.slice(0, 80) ?? ''
  const used = new Set(motions.map(({ name }) => name.toLowerCase()))
  let suggestedName = baseName
  for (let number = 2; used.has(suggestedName.toLowerCase()); number++) {
    const suffix = ` ${number}`
    suggestedName = `${baseName.slice(0, 80 - suffix.length)}${suffix}`
  }
  const name = nameOverride ?? suggestedName
  const why = models.why ?? chosen?.problem ?? (busy ? '동작 옮기는 중' : !name.trim() ? '동작 이름 필요' : null)
  return (
    <form className="motion-card motion-request" aria-label="내 동작에서" onSubmit={(event) => {
      event.preventDefault()
      if (!chosen || why !== null) return
      setBusy(true)
      setError(null)
      void onCreate({ motionId: chosen.id, name, picture: 'drawn' }).catch((reason: unknown) => setError(messageOf(reason))).finally(() => setBusy(false))
    }}>
      <h1>내 동작에서</h1>
      <fieldset disabled={busy || models.options.length === 0}>
        <label>내 동작<select className="input" value={chosen?.id ?? ''} onChange={(e) => { setMotionId(e.target.value); setNameOverride(null) }}>
          {models.options.map((option) => <option key={option.id} value={option.id}>{option.name} · {option.version}판 · {option.cuts}컷{option.problem ? ' · 적용할 수 없음' : option.match ? ` · ${option.match}` : ''}</option>)}
        </select></label>
        <label>가져온 동작 이름<input className="input" maxLength={80} value={name} onChange={(e) => setNameOverride(e.target.value)} /></label>
        <button className="btn btn-primary motion-main-btn" type="submit" disabled={why !== null} aria-describedby="model-motion-why">이 캐릭터에 만들기</button>
      </fieldset>
      {models.addBody ? (
        <div className="motion-actions">
          <p id="model-motion-why" className="hint hint-warn">모형에 쓸 몸 틀 없음 · 「부위로 몸 틀 초안 만들기」 → 「확정하고 캐릭터에 쓰기」 → 모형 확정</p>
          <button type="button" className="btn btn-sm" onClick={onAddBody}>부위 단계 열기</button>
        </div>
      ) : models.addModel ? (
        <div className="motion-actions">
          <p id="model-motion-why" className="hint hint-warn">모형 단계 없음</p>
          <button type="button" className="btn btn-sm" onClick={onAddModel}>모형 단계 더하기로 가기</button>
        </div>
      ) : <p id="model-motion-why" className="hint hint-warn why-slot">{why ?? ''}</p>}
      <div className="motion-form-status" role="alert" tabIndex={error ? 0 : undefined}><ErrorWords text={error} /></div>
    </form>
  )
}

/** The model's newer 판 (「앞이 바뀜」) and, when hand-placed cuts change, the person's choice per cut. */
function ModelUpdate({ target, view, disabled, showConflicts, onTake }: {
  target: StageTarget; view: MotionView; disabled: boolean; showConflicts: boolean
  onTake: (choices: { cutId: string; keep: boolean }[]) => Promise<ModelMotionConflict[]>
}) {
  const { root, assetId, stageId } = target
  const version = view.model?.version
  const latest = view.model?.latest
  const latestVersion = latest?.version
  const [removed, setRemoved] = useState<number | 'error' | null>(null)
  const [readAttempt, setReadAttempt] = useState(0)
  const warningId = useId()
  useEffect(() => {
    if (version === undefined || latestVersion === undefined) return
    let active = true
    void window.aixelMotions.removedModelCuts({ root, assetId, stageId }, version, latestVersion)
      .then((count) => { if (active) setRemoved(count) }, () => { if (active) setRemoved('error') })
    return () => { active = false }
  }, [root, assetId, stageId, version, latestVersion, readAttempt])
  const [conflicts, setConflicts] = useState<ModelMotionConflict[] | null>(null)
  const choices = conflicts ?? (showConflicts ? view.model?.conflicts ?? [] : [])
  const [keep, setKeep] = useState<Record<string, boolean>>({})
  const handPainted = new Set(view.frames.filter(({ drawn }) => drawn?.handEdited).map(({ id }) => id))
  if (!view.model || !latest) return null
  const take = async (): Promise<void> => {
    const left = await onTake(choices.map(({ cutId }) => ({ cutId, keep: keep[cutId] ?? true })))
    setConflicts(left)
  }
  return (
    <div className="motion-banner" role="group" aria-label="내 동작의 새 판">
      <strong>앞이 바뀜</strong>
      <span>내 동작 「{latest.name}」 · {view.model.version}판 → {latest.version}판</span>
      {typeof removed === 'number' && removed > 0 ? <span id={warningId} className="hint hint-warn">
        새 판에서 컷 {removed}개 빠짐{view.draftHash ? ' · 작업본에서 해당 컷과 그림 삭제' : ''}
      </span> : null}
      {removed === 'error' ? <div className="motion-actions">
        <span className="hint hint-warn">새 판에서 빠지는 컷을 읽지 못했습니다</span>
        <button type="button" className="btn" onClick={() => {
          setRemoved(null)
          setReadAttempt((attempt) => attempt + 1)
        }}>다시 읽기</button>
      </div> : null}
      {choices.length ? (
        <fieldset className="motion-choices" disabled={disabled}>
          <legend>{choices.some(({ removed, cutId }) => removed || handPainted.has(cutId))
            ? '손질한 그림이 있는 컷'
            : '손으로 놓은 자세가 바뀐 컷'}</legend>
          {choices.map(({ cutId, number, removed }) => {
            const painted = handPainted.has(cutId)
            const hint = removed ? '「그림 남기기」 · 숨긴 참고 레이어에 보관'
              : painted ? '새 자세를 받아도 손질한 그림 보존' : null
            return (
              <div key={cutId} className="motion-actions" data-todo={`conflict:${cutId}`} tabIndex={-1}>
                <span>컷 {number}{removed ? ' · 새 판에서 빠짐' : painted ? ' · 손질한 그림 있음' : ''}</span>
                <label className="check-line"><input type="radio" name={`keep-${cutId}`} checked={keep[cutId] ?? true} onChange={() => setKeep({ ...keep, [cutId]: true })} /> {removed ? '그림 남기기' : painted ? '지금 자세 유지' : '손으로 놓은 컷 유지'}</label>
                <label className="check-line"><input type="radio" name={`keep-${cutId}`} checked={keep[cutId] === false} onChange={() => setKeep({ ...keep, [cutId]: false })} /> {removed ? '그림도 함께 지우기' : painted ? '새 판의 자세 받기' : '모형으로 다시 만들기'}</label>
                {hint ? <span className="hint">{hint}</span> : null}
              </div>
            )
          })}
        </fieldset>
      ) : null}
      <button type="button" className="btn" disabled={disabled || typeof removed !== 'number'} aria-describedby={typeof removed === 'number' && removed > 0 ? warningId : undefined} onClick={() => void take()}>{choices.length ? '고른 대로 새 판 받기' : '새 판 받기'}</button>
    </div>
  )
}

/**
 * W60m (audit-w60k 상 3): after a rebuild on a new 기준 그림, what of the person's painted cells went back on the cuts,
 * and per part where the new 기준 changed the same cells, 「손질 유지 / 새 기준」.
 */
function HandCarry({ view, disabled, onChoose }: { view: MotionView; disabled: boolean; onChoose: (keep: string[]) => Promise<void> }) {
  const [keep, setKeep] = useState<Record<string, boolean>>({})
  const conflicts = view.handConflicts ?? []
  const carried = view.handCarried
  return (
    <div className="motion-banner" role="group" aria-label="손질 다시 얹기" data-todo="hand" tabIndex={-1}>
      <strong>손질</strong>
      <span>
        {carried?.cells ? `손질 ${carried.cells}칸 옮김 · 편집 기록에서 되돌리기` : ''}
        {carried?.lost ? ` · ${carried.lost}칸은 숨긴 참고 레이어 「이전 손질본」에 보관` : ''}
      </span>
      {conflicts.length ? (
        <>
          <fieldset className="motion-choices" disabled={disabled}>
            <legend>손질과 새 기준이 겹치는 칸</legend>
            {conflicts.map(({ shapeId, part, cuts, cells }) => (
              <div key={shapeId} className="motion-actions">
                <span>{part} · 컷 {cuts.join(', ')} · {cells}칸</span>
                <label className="check-line"><input type="radio" name={`hand-${shapeId}`} checked={keep[shapeId] ?? true} onChange={() => setKeep({ ...keep, [shapeId]: true })} /> 손질 유지</label>
                <label className="check-line"><input type="radio" name={`hand-${shapeId}`} checked={keep[shapeId] === false} onChange={() => setKeep({ ...keep, [shapeId]: false })} /> 새 기준</label>
              </div>
            ))}
          </fieldset>
          <button type="button" className="btn" disabled={disabled} onClick={() => void onChoose(conflicts.filter(({ shapeId }) => keep[shapeId] ?? true).map(({ shapeId }) => shapeId))}>고른 대로 정하기</button>
        </>
      ) : null}
    </div>
  )
}

function MotionDetail({
  root, assetId, stageId, frameIds, todoFocus, onOpen, onEditor, onStage, onBase, runs, pickJob, overrideWork, onOverrideWork, onSummaryChange, onPlanShown, onEditorAvailable, sendWay, focusSection, onSectionFocused
}: Props & {
  stageId: string; runs: RunView[]; pickJob?: PickInfo['jobs'][number]; overrideWork: OverrideWork | null; onOverrideWork: Dispatch<SetStateAction<OverrideWork | null>>; onSummaryChange: () => void; onPlanShown: (shown: boolean) => void; sendWay: SendWay
  onEditorAvailable: (available: boolean) => void
  focusSection?: 'result' | 'review'
  onSectionFocused: () => void
}) {
  const target: StageTarget = { root, assetId, stageId }
  const stillOpen = useStillOpen(`${assetId}/${stageId}`)
  // A character with 자세 확인 fixes its 관절 and 부위 there (W74 B6p).
  const posing = usePoseTask(root, assetId)
  const [view, setView] = useState<MotionView | null>(null)
  const [read, setRead] = useState<{ phase: 'loading' } | { phase: 'ready'; conflictFocus?: TodoFocus } | { phase: 'failed'; error: string }>({ phase: 'loading' })
  const [readRevision, setReadRevision] = useState(0)
  const reload = (): void => setReadRevision((value) => value + 1)
  const [plan, setPlan] = useState<MotionPlan | null>(null)
  const [rigText, setRigText] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [localCuts, setLocalCuts] = useState<string[] | null>(null)
  const [moreCuts, setMoreCuts] = useState(false)
  const [issue, setIssue] = useState<RigMotionIssue | null>(null)
  const [cutStatus, setCutStatus] = useState('')
  const [handAllowedFor, setHandAllowedFor] = useState<string | null>(null)
  const [confirmReason, setConfirmReason] = useState('')
  /** W60m (중 5): until the person types, the reason field shows the newest 판's reason. */
  const [reasonTyped, setReasonTyped] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [skipCutCleanup, setSkipCutCleanup] = useState(false)
  const [resultMode, setResultMode] = useState<CompareMode>('wipe')
  const [resultOpacity, setResultOpacity] = useState(50)
  const [cutId, setCutId] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)
  const frames = view?.frames
  const cutIndex = Math.max(0, frames?.findIndex(({ id }) => id === cutId) ?? -1)
  const selectCut = useCallback((index: number) => setCutId(frames?.[index]?.id ?? null), [frames])
  const pick = useRunChoice(view?.picture === 'drawn' || (view?.plan.kind === 'draw' && !view.model) ? 'pick' : 'none')
  const picked: RunWorker = { type: 'cli', choice: pick.choice }
  const focus = useProfileRefresh(root)
  // W56a: a 기본 동작's after-review (poseNote) only notes: it is not the motion's run (nothing waits on it).
  const isRecheck = ({ task, worker }: RunView): boolean => task.kind === 'check' && worker.type === 'app'
  const recheck = runs.find((item) => item.target.stageId === stageId && isRecheck(item))
  const checking = recheck?.state === 'queued' || recheck?.state === 'running'
  const run = runs.find((item) => item.target.stageId === stageId && item.task.kind !== 'poseNote' && !isRecheck(item))
  const noteRun = runs.find((item) => item.target.stageId === stageId && item.task.kind === 'poseNote')
  const noteGoing = noteRun?.state === 'queued' || noteRun?.state === 'running'
  const pending = run?.state === 'queued' || run?.state === 'running'
  const waiting = run?.state === 'done' && run.decision === 'waiting'
  const resultId = waiting ? run.runId : null
  const painted = run?.task.kind === 'redo' && run.task.redo.kind === 'painted' ? run.task.redo.cells : null
  // Read again when the motion's draft changes (and once the motion is read). Unlike the stage screen, a result read
  // again is not shown until it answers.
  const review = useRunReview(resultId, `${view?.draftHash}`)
  const result = review.reading ? null : review.result
  // fix11 리뷰 2: with what the person painted meanwhile, the result picture is the cut as accepting would leave it, the
  // 겹친 칸 as picked.
  const merge = result?.merge
  const mergedPicture = usePaintedPreview(merge?.picture ?? null,
    result && merge ? runMergePaints(result, (cell) => review.keep.get(cellKey(cell)), onCut(merge.frameId)) : [])
  const resultPicture = merge ? mergedPicture : result?.afterPreview ?? null
  const detail = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!focusSection || read.phase !== 'ready') return
    const section = detail.current?.querySelector<HTMLElement>(`[data-motion-section="${focusSection}"]`)
    if (!section) return
    section.focus({ preventScroll: true })
    section.scrollIntoView({ block: 'nearest' })
    onSectionFocused()
  }, [focusSection, read.phase, onSectionFocused])
  const handledTodo = useRef<TodoFocus | undefined>(undefined)
  useEffect(() => {
    if (read.phase !== 'ready' || !todoFocus || !detail.current || handledTodo.current === todoFocus) return
    const { kind } = todoFocus
    // A conflict request rereads the motion and hides the old detail while it loads.
    if (kind === 'conflict' && read.conflictFocus !== todoFocus) return
    const key = kind === 'conflict' ? `conflict:${todoFocus.cutId}` : kind === 'shape' ? `shape:${todoFocus.key}`
      : kind === 'plan' && todoFocus.cut ? `plan:${todoFocus.cut}` : kind
    const anchors = Array.from(detail.current.querySelectorAll<HTMLElement>('[data-todo]'))
    const node = anchors.find((anchor) => anchor.dataset.todo === key) ??
      anchors.find((anchor) => anchor.dataset.todo === kind) ??
      (kind === 'shape' ? anchors.find((anchor) => anchor.dataset.todo === 'plan') : undefined)
    if (!node) return
    handledTodo.current = todoFocus
    const shortShapes = node.closest('.motion-short-pop')
    if (shortShapes && !shortShapes.matches(':popover-open')) {
      const more = shortShapes.parentElement?.querySelector<HTMLButtonElement>('button[popovertarget]')
      more?.scrollIntoView({ block: 'nearest' })
      more?.click()
    }
    node.focus({ preventScroll: true })
    node.scrollIntoView({ block: 'nearest' })
  }, [todoFocus, view, read])
  const conflictFocus = todoFocus?.kind === 'conflict' ? todoFocus : undefined
  const stageRunState = `${run ? `${run.runId}:${run.state}:${run.decision}` : ''}|${noteRun ? `${noteRun.runId}:${noteRun.state}` : ''}|${recheck ? `${recheck.runId}:${recheck.state}` : ''}`
  // Activity tears down layout effects when it hides the detail. On return, lock the previous view before paint.
  useLayoutEffect(() => {
    let live = true
    setRead({ phase: 'loading' })
    void window.aixelMotions.open({ root, assetId, stageId }).then((value) => {
      if (!live) return
      setView(value)
      setRead({ phase: 'ready', conflictFocus })
    }, (error: unknown) => { if (live) setRead({ phase: 'failed', error: messageOf(error) }) })
    return () => { live = false }
  }, [root, assetId, stageId, focus, stageRunState, conflictFocus, readRevision])
  useLayoutEffect(() => {
    onEditorAvailable(read.phase === 'ready' && !busy)
  }, [read.phase, busy, onEditorAvailable])

  const act = async (job: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setStatus(null)
    try { await job() }
    catch (error) { setStatus(messageOf(error)) }
    finally { setBusy(false) }
  }
  const planShown = !!view && (!view.draftHash || view.sourceVersion !== view.selectedSourceVersion)
  useEffect(() => { onPlanShown(planShown) }, [planShown, onPlanShown])
  useEffect(() => () => onPlanShown(false), [onPlanShown])
  const readNotice = read.phase === 'failed' ? (
    <div className="motion-status" role="status">
      <ErrorWords text={read.error} />
      <button type="button" className="btn btn-sm" onClick={reload}>다시 읽기</button>
    </div>
  ) : read.phase === 'loading' ? <p className="hint" role="status">동작을 읽는 중입니다…</p> : null
  if (!view) return <>{readNotice}</>
  const reasonText = reasonTyped ? confirmReason : view.lastReason?.reason ?? ''
  const currentPlan = plan ?? view.plan
  const planForSave = (): MotionPlan => {
    if (currentPlan.kind !== 'rig' || rigText === null) return currentPlan
    try {
      return { ...currentPlan, rig: JSON.parse(rigText) as MotionPlan['rig'] }
    } catch {
      throw new Error('리그 자세 JSON 오류')
    }
  }
  const editRig = (edit: (rig: RigMotionPlan) => RigMotionPlan): void => {
    try {
      const current = planForSave()
      if (!current.rig) throw new Error('동작 계획에 리그 자세 없음')
      setPlan({ ...current, rig: edit(current.rig) })
      setRigText(null)
      setStatus(null)
    } catch (error) { setStatus(messageOf(error)) }
  }
  const { direction, poseRejected } = view
  const sourceLabel = direction ? directionPartsLabel(direction.dir) : view.plan.kind === 'rig' ? '부위' : '손질'
  const description = direction ? view.request.description.replace(
    ` ${direction.dir} 방향(${direction.of}을 돌린 동작).`, ` 「${direction.of}」의 ${DIRECTION_WORDS[direction.dir]} 방향 동작입니다.`
  ) : view.request.description
  const needsFrames = !view.draftHash || view.sourceVersion !== view.selectedSourceVersion
  const drawn = view.picture === 'drawn'
  const drawing = pending && drawn && !!drawRequestCuts(run.task)
  const retry = drawingRetries(view, runs)
  const receipt = waiting && drawn ? drawingReceipt(view, run) : null
  const paintedIndex = paintedCutIndex(view.frames, result?.frameId)
  const paintedCutWords = paintedIndex >= 0 ? `${paintedIndex + 1}번 컷`
    : result?.frameId ? '대상 컷이 작업본에서 빠짐' : null
  const pendingText = run?.state === 'queued' ? '실행 대기 중' : drawing ? '컷 그리는 중' : '실행 중'
  const runWhy = busy ? '처리 중'
    : checking ? '동작 검사 중'
      : pending ? run.state === 'queued' || drawing ? pendingText : '실행 중'
      : waiting ? '받기 또는 버리기 필요' : null
  const canRun = runWhy === null
  const chooseWhy = runWhy ?? (view.needsSourceChoice ? '기준 그림 선택 필요'
    : needsFrames ? '컷 만들기 필요' : null)
  const chosen = localCuts ?? (frameIds?.length ? frameIds : null)
  const cutNumbers = (ids: readonly string[]): string =>
    view.frames.flatMap(({ id }, i) => ids.includes(id) ? [i + 1] : []).join(', ')
  const chosenKey = JSON.stringify(chosen)
  const overwriteHand = handAllowedFor === chosenKey
  const handCuts = drawn && chosen ? view.frames.flatMap((frame, i) =>
    chosen.includes(frame.id) && frame.drawn?.handEdited && frame.drawn.state !== 'missing' ? [i + 1] : []) : []
  const sentCuts = drawn && chosen ? view.frames.flatMap((frame, i) =>
    chosen.includes(frame.id) && (overwriteHand || !handCuts.includes(i + 1)) ? [frame.id] : []) : chosen
  const cutsWhy = chooseWhy ?? (drawn && !sentCuts?.length ? (handCuts.length ? '「손질한 컷도 다시 그리기」 선택 필요' : '다시 그릴 컷 선택 필요')
    : view.plan.kind !== 'rig' && !reason.trim() ? '고칠 곳과 이유 필요' : pick.why)
  const checkWhy = view.drawnBlocks?.join(' ') || null
  const restartWhy = runWhy ?? (!reason.trim() ? '다시 요청할 이유 필요' : pick.why)
  const planWhy = runWhy ?? (view.selectedSourceVersion !== view.latestSourceVersion ? '새 기준 선택 필요' : null)
  // M20 (8): an empty 자세 is named here in the app's words, not by the browser's 「이 입력란을 작성하세요」.
  const emptyPose = view.model ? -1 : currentPlan.rows.findIndex(({ pose }) => !pose.trim())
  const drawWhy = planWhy ?? (view.model?.blocks.length ? '계획 검사에서 막힌 곳 있음' : null) ??
    (emptyPose >= 0 ? `컷 ${emptyPose + 1} · 자세 필요` : null) ?? (currentPlan.kind !== 'hold' ? pick.why : null)
  const continuePick = !!pickJob && drawn
  const pressProgress = pickJob?.progress
  const localStart = overrideWork && (overrideWork.endedAt === undefined ||
    (pressProgress && Date.parse(pressProgress.startedAt) <= overrideWork.endedAt)) ? overrideWork.startedAt : null
  const progress = pressProgress ? { ...pressProgress, startedAt: localStart ?? pressProgress.startedAt }
    : localStart && overrideWork ? { phase: overrideWork.phase, startedAt: localStart } : null
  const overrideWhy = planWhy ?? (view.model?.blocks.length ? '계획 검사에서 막힌 곳 있음' : null)
  // W56a: the app built a 기본 동작 with no model; the picture review still goes to the other model than the one picked
  // (as when the picked model's pose review built it).
  const builder = view.producer ?? (!drawn && view.model?.template && pick.choice.tool !== 'agy' ? pick.choice.tool : null)
  const checkTool = builder === 'claude' ? 'codex' : builder === 'codex' ? 'claude' : pick.choice.tool === 'agy' ? 'codex' : pick.choice.tool
  const start = async (task: RunTask, worker: RunWorker, motion: MotionView): Promise<void> => {
    if (worker === picked) saveTool(pick.choice.tool)
    const buildTask = motion.model && (task.kind === 'stage' || task.kind === 'redo') ? { ...task, skipCutCleanup } : task
    const here = stillOpen()
    const answer = await window.aixelRuns.startRun({ target, task: buildTask, worker, seenDraftHash: motion.draftHash })
    if (!answer.ok) throw new Error(answer.error)
    if (task.kind === 'redo' && here()) closeCuts()
  }
  const closeCuts = (): void => {
    setLocalCuts(null)
    setMoreCuts(false)
    setHandAllowedFor(null)
    if (frameIds?.length) onOpen(stageId)
  }
  const poseWorker = pick.choice.tool === 'agy' ? cli('codex') : picked
  const decide = async (action: 'cells' | 'underlay' | 'discard', cellsOnly = false): Promise<void> => {
    if (!resultId) return
    const picks = painted && result ? review.picks : []
    const here = stillOpen()
    const answer = action === 'discard' ? await window.aixelRuns.discardRun(resultId)
      : result && (action === 'underlay' || picks) ? await window.aixelRuns.acceptRun({
        runId: resultId, aiHash: result.aiHash, draftHash: result.draftHash, picks: picks ?? [], destination: action, cellsOnly
      }) : null
    if (!answer) return
    if (!answer.ok) throw new Error(answer.error)
    if (action === 'cells' && !drawn && run?.worker.type === 'app' && view.model?.template) {
      // W56a: the app built a 기본 동작 without a review before it; the 자세 검토 runs now and only notes.
      const built = await window.aixelMotions.open(target)
      const noted = await window.aixelRuns.startRun({ target, task: { kind: 'poseNote' }, worker: picked, seenDraftHash: built.draftHash })
      if (!noted.ok) setStatus(`컷을 받아들였습니다. 자세 검토는 시작하지 못했습니다: ${noted.error}`)
    }
    if (action !== 'underlay') reload()
    onSummaryChange()
    if (action === 'underlay' && here()) onEditor(stageId)
  }
  const editCuts = (restoreId?: string): void => void act(async () => {
    setCutStatus('')
    const editor = restoreId
      ? await window.aixelEditor.editorAct(target, { type: 'selectFrame', frameId: restoreId })
      : await window.aixelEditor.openEditor(target)
    if (!editor.ok) { setCutStatus(editor.error); return }
    if (editor.view.docHash !== view.draftHash) {
      setCutStatus('작업본 변경 · 다시 그릴 컷 확인 필요')
      reload()
      return
    }
    const why = restoreId ? editor.view.restoreWhy : editor.view.rig?.rebuildCuts.length ? null : '다시 만들 컷 없음'
    if (why) { setCutStatus(why); return }
    const applied = await window.aixelEditor.editorAct(target, restoreId
      ? { type: 'restoreFrame', frameId: restoreId }
      : { type: 'rigRebuildAll' })
    if (!applied.ok) { setCutStatus(applied.error); return }
    setIssue(null)
    reload()
    setCutStatus(applied.message ?? (restoreId ? '이 컷을 되돌렸습니다.' : '고친 점을 모든 컷에 적용했습니다.'))
    onSummaryChange()
  })
  const loginRun = run && runNeedsLogin(run) ? run : null
  const failedReview = loginRun && (loginRun.task.kind === 'check' || (needsFrames && view.plan.kind === 'rig'))
  const planFailure = run && rigPlanFailureWords(run)
  const rejection = needsFrames && !pending && !loginRun && !planFailure ? poseRejected : null
  // W55a: a refusal passed with 「그래도 만들기」 is kept under 「자세 검토를 넘긴 기록」, not as this run's failure.
  const passed = !!run && !!view.poseOverrides?.some(({ runId }) => runId === run.runId)
  const loginLog = loginRun?.failure && [loginRun.failure.reason, loginRun.failure.detail].filter(Boolean).join('\n')
  const failure = run?.failure && !passed && !loginRun ? failureWords(run.failure.reason, run.failure.detail, '동작 실행이 멈췄습니다.') : null
  const runStatus = failure ? <FailureWords reason={failure.reason} detail={failure.detail} /> : run?.cancelReason
  const statusText = status ? <ErrorWords text={status} /> : planFailure ? <span>{planFailure}</span> : runStatus
  const confirmWhy = view.reviewNo && view.canConfirm && canRun && !reasonText.trim()
    ? '확정 까닭 필요' : motionConfirmWhy(view, runWhy)
  // W65: 「동작 확정」 beside it already says the draft is confirmed; this line stays empty (its place is kept).
  const issueConfirmWhy = view.confirmedSame && view.version !== null ? '' : checkWhy ?? runWhy ??
    (!view.review ? '그림 검토 필요' : !view.canConfirmWithIssues ? '계획 검사에서 막힌 곳 있음'
      : view.reviewNo && !reasonText.trim() ? '확정 까닭 필요' : null)
  const blocking = view.rigFailures?.filter(({ notice }) => !notice) ?? []
  const planIssues = blocking.filter((issue) => issue.recheck || !isPictureRigIssue(issue))
  const pictureIssues = blocking.filter((issue) => !issue.recheck && isPictureRigIssue(issue))
  const noticeIssues = view.rigFailures?.filter(({ notice }) => notice) ?? []
  const selectedIssue = issue && view.rigFailures?.find((item) => item.text === issue.text &&
    item.cell?.frameId === issue.cell?.frameId && item.cell?.x === issue.cell?.x && item.cell?.y === issue.cell?.y)
  const issueCell = selectedIssue?.cell ?? null
  const issueIndex = issueCell ? view.frames.findIndex(({ id }) => id === issueCell.frameId) : -1
  const confirmHelp = (
    <div className="motion-confirm-help">
      {failedReview ? <RunLoginHelp key={loginRun.runId} run={loginRun} compact /> : !view.review ? (
        <p className="hint">{checkWhy ?? (needsFrames ? '컷 만들기 필요' : '그림 검토 필요')}</p>
      ) : null}
    </div>
  )
  const body = (
    <div ref={detail} hidden={read.phase !== 'ready'}>
      <div className="motion-heading">
        <div>
          <h1>{motionName(view)} {view.version !== null ? <span className="hint">{view.version}판</span> : null}</h1>
          <p className="hint">{sourceLabel} {view.sourceVersion}판 기준 · {view.request.loop ? '반복' : '한 번 재생'}</p>
        </div>
        {/* M20 (8): the status sits beside the title, so the plan's button fits on the first screen. */}
        <section className="motion-status-slot" aria-label="동작 상태">
          {view.rigRefresh ? <RigRefreshNotice id="motion-rig-refresh" step={view.rigRefresh} onStage={onStage} onPose={posing ? () => onStage(view.rigRefresh!) : undefined} /> : null}
          {!view.rigRefresh || progress || statusText || rejection || loginRun ? (
            <div className="motion-run-status">
              <div className={`motion-status motion-status-copy${planFailure && !status ? ' motion-plan-failure' : ''}`} role="status" data-todo="status" tabIndex={progress || statusText || rejection ? 0 : -1}>
                {progress ? <><WorkProgress {...progress} />{statusText ? <><br />{statusText}</> : null}</> : rejection ? <><strong>{RUN_TOOL_LABELS[rejection.tool]} 자세 검토 거절</strong> {rejection.note}{status ? <><br /><ErrorWords text={status} /></> : null}</> : statusText}
              </div>
              {loginRun ? <>
                <RunLoginHelp key={loginRun.runId} run={loginRun} />
                {loginLog ? <details className="motion-error-detail"><summary>실행 기록</summary>{loginLog}</details> : null}
              </> : rejection ? (
                <div className="motion-rejection" role="group" aria-label="자세 검토 거절">
                  {!view.model && <button type="button" className="btn btn-sm" onClick={() => {
                    const planForm = detail.current?.querySelector<HTMLElement>('[data-todo="plan"]')
                    planForm?.focus({ preventScroll: true })
                    planForm?.scrollIntoView({ block: 'nearest' })
                  }}>컷 계획 고치기</button>}
                  <button type="button" className="btn btn-sm" disabled={overrideWhy !== null} aria-describedby={view.rigRefresh ? 'motion-rig-refresh' : undefined} onClick={() => void act(async () => {
                    const work = { stageId, startedAt: new Date().toISOString(), phase: drawn ? '자세 그림 만드는 중' : '컷 만드는 중' }
                    onOverrideWork(work)
                    const updateWork = (change: Pick<OverrideWork, 'phase'> | Pick<OverrideWork, 'endedAt'>): void => {
                      onOverrideWork((current) => current?.stageId === stageId && current.startedAt === work.startedAt
                        ? { ...current, ...change } : current)
                    }
                    try {
                      setView(await window.aixelMotions.buildPastReview(target, rejection.runId, view.draftHash, skipCutCleanup, (phase) => updateWork({ phase: phase.replace('짓는 중', '만드는 중') })))
                      setStatus(continuePick
                        ? `자세 검토 건너뜀 · 빈 컷과 남은 방향 만드는 중 · 「${PICK_TAB}」에서 진행 확인`
                        : drawn ? '자세 그림 완료 · 빈 컷 그리기 → 그림 검토'
                          : '컷 완료 · 그림 검토 → 확정')
                      onSummaryChange()
                    } finally {
                      updateWork({ endedAt: Date.now() })
                    }
                  })}>그래도 만들기</button>
                  <p className="hint" tabIndex={0}>{overrideWhy ?? '검토를 넘긴 기록이 이 동작에 남습니다.'}</p>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
        {view.draftHash ? <button type="button" className="btn" disabled={busy} onClick={() => {
          selectCut(cutIndex)
          onEditor(stageId, { frameId: view.frames[cutIndex]?.id })
        }}>편집기에서 손질</button> : null}
      </div>
      {view.upstreamChanged ? (
        <div className="motion-banner">
          <strong>{sourceLabel} · 새 기준 {view.latestSourceVersion}판</strong>
          <span>
            {view.selectedSourceVersion === view.latestSourceVersion
              ? '결과를 받으면 손질한 픽셀을 옮깁니다. 겹친 픽셀은 따로 고릅니다.'
              : view.needsSourceChoice ? '기준 그림 선택 필요' : `현재 기준 ${view.sourceVersion}판`}
          </span>
          {view.draftHash && (view.needsSourceChoice || needsFrames) ? (
            <button type="button" className="btn" disabled={!canRun} onClick={() => void act(async () => {
              setView(await window.aixelMotions.keep(target))
              setPlan(null)
              setRigText(null)
              // W60m 리뷰 6: the list's 옛 기준 count and the question before 「게임에 보내기」 read it again at once.
              onSummaryChange()
            })}>옛 기준 그대로 쓰기</button>
          ) : null}
          {view.selectedSourceVersion !== view.latestSourceVersion ? (
            <button type="button" className="btn" disabled={!canRun} onClick={() => void act(async () => setView(await window.aixelMotions.rebase(target)))}>새 기준 고르기</button>
          ) : null}
        </div>
      ) : null}
      {view.handConflicts?.length || view.handCarried ? (
        <HandCarry key={`${view.draftHash}`} view={view} disabled={!canRun} onChoose={(keep) => act(async () => {
          setView(await window.aixelMotions.chooseHand(target, keep))
          onSummaryChange()
        })} />
      ) : null}
      <ModelUpdate key={`${target.assetId}/${target.stageId}/${view.model?.version}:${view.model?.latest?.version}`} target={target} view={view} showConflicts={todoFocus?.kind === 'conflict'} disabled={!canRun} onTake={async (choices) => {
        let left: ModelMotionConflict[] = []
        await act(async () => {
          const answer = await window.aixelMotions.takeModel(target, choices, skipCutCleanup)
          setView(answer.view)
          setPlan(null)
          setRigText(null)
          left = answer.conflicts
          setStatus(answer.conflicts.length ? null : `새 판 받음${answer.changes.length ? ` · ${answer.changes.join(', ')}` : ''} · 그림 검토 필요`)
          onSummaryChange()
        })
        return left
      }} />
      {view.model?.notes.length ? <ul className="motion-model-notes" aria-label="동작 알림" data-todo={needsFrames ? undefined : 'plan'} tabIndex={0}>{view.model.notes.map((note) => (
        <li key={note}>{note}</li>
      ))}</ul> : null}
      <div className="motion-layout">
        <div className="motion-column">
          <MotionPreview view={view} index={cutIndex} onIndex={selectCut} playing={playing} setPlaying={setPlaying} todoFocus={todoFocus} skipCutCleanup={skipCutCleanup} onSkipCutCleanup={setSkipCutCleanup}
            rejectedSheet={rejection?.sheet}
            onRedraw={drawn ? (id) => { setLocalCuts([id]); setMoreCuts(false); setHandAllowedFor(null); setReason('') } : undefined}
            onRestore={view.draftHash ? (id) => editCuts(id) : undefined} editWhy={chooseWhy} cutStatus={cutStatus}
            onRebuild={view.draftHash && view.plan.kind === 'rig' ? () => editCuts() : undefined} />
          {pending ? (
            <section className="motion-card motion-run" aria-label={run.state === 'queued' ? pendingText : '실행 중'}>
              <div className="motion-actions">
                <strong>{pendingText}</strong>
                <button type="button" className="btn btn-sm" disabled={busy || run.stopping} onClick={() => void act(async () => {
                  const answer = await window.aixelRuns.cancelRun(run.runId)
                  if (!answer.ok) throw new Error(answer.error)
                })}>취소</button>
              </div>
              <p className="hint">{run.progress.lastLine}</p>
            </section>
          ) : null}
          {waiting && painted ? <div data-motion-section="result" tabIndex={-1}>
            {paintedIndex >= 0 ? <div className="motion-actions">
              <button type="button" className="btn" aria-pressed={paintedIndex === cutIndex}
                onClick={() => {
                  setPlaying(false)
                  selectCut(paintedIndex)
                  const preview = detail.current?.querySelector<HTMLElement>('[aria-label="동작 미리보기"]')
                  preview?.focus({ preventScroll: true })
                  preview?.scrollIntoView({ block: 'nearest' })
                }}>
                {paintedIndex + 1}번 컷 보기
              </button>
            </div> : null}
            <ResultCard run={run} scope={[paintedCutWords, `고른 곳 ${painted.length}칸`].filter(Boolean).join(' · ')}
              result={result} error={review.error} onReload={review.reload}
              keep={review.keep} onKeep={review.onKeep} onKeepAll={review.onKeepAll} picksMissing={review.picksMissing}
              busy={busy} painted
              onAccept={(cellsOnly) => void act(() => decide('cells', cellsOnly))}
              onUnderlay={() => void act(() => decide('underlay'))}
              onDiscard={() => void act(() => decide('discard'))}
            />
          </div> : null}
          {waiting && (!painted || result?.afterPreview) ? (
            <section className="motion-card motion-result" data-motion-section={painted ? undefined : 'result'} tabIndex={painted ? undefined : -1}>
              <h2>{painted ? '고른 컷 비교' : run.task.kind === 'check' ? '그림 검토 결과' : '동작 결과'}</h2>
              {result?.drawnFitWarnings?.length ? (
                <ul className="motion-model-notes hint-warn" aria-label="받기 전에 확인할 곳">
                  {result.drawnFitWarnings.map((note) => <li key={note}>{note}</li>)}
                </ul>
              ) : null}
              {result?.afterPreview && resultPicture ? (
                <div className="motion-pictures">
                  {result.beforePreview && view.draftHash
                    ? <Slider before={result.beforePreview} after={resultPicture} beforeLabel={painted ? '실행 전' : '지금 동작'} afterLabel="새 결과"
                      backdrop="dark" marks={[]} opacity={resultMode === 'overlay' ? resultOpacity : undefined} />
                    : <Single src={resultPicture} label="새 결과" backdrop="dark" marks={[]} paint={null} />}
                </div>
              ) : <p className="hint">{review.error ?? '결과를 읽는 중입니다…'}</p>}
              <CompareView pair={!!result?.beforePreview && !!result?.afterPreview && !!view.draftHash} mode={resultMode} setMode={setResultMode}
                opacity={resultOpacity} setOpacity={setResultOpacity} />
              {!painted ? <div className="motion-actions">
                <button type="button" className="btn" disabled={busy || !result} onClick={() => void act(() => decide('cells'))}>받기</button>
                <button type="button" className="btn" disabled={busy} onClick={() => void act(() => decide('discard'))}>버리기</button>
              </div> : null}
              {receipt ? <DrawingReceiptLine frames={view.frames} receipt={receipt} /> : null}
            </section>
          ) : null}
        </div>
        <div className="motion-column">
          {chosen ? (
            <section className="motion-card" aria-label={drawn ? '다시 그리기 확인' : undefined}>
              <h2>정한 컷만 다시</h2>
              <p className="hint">고른 컷 {cutNumbers(chosen) || '없음'}</p>
              {drawn ? <>
                <p className="hint">{DRAWN_CUTS_TEXT}</p>
                <label>고칠 곳과 이유 (선택)<textarea className="input" value={reason} rows={3} onChange={(e) => setReason(e.target.value)} /></label>
                <p className="hint">{RUN_TOOL_LABELS[pick.choice.tool]} · {pick.choice.model ?? '기본 모델'} · 보낼 컷 {cutNumbers(sentCuts ?? []) || '없음'}</p>
                {handCuts.length ? <p className="hint hint-warn">{overwriteHand ? handEditedWords(handCuts)
                  : `손질한 컷 ${handCuts.join(', ')}번은 새 그림으로 바뀌지 않도록 뺐습니다.`}</p> : null}
                {moreCuts ? <fieldset className="motion-redraw-cuts">
                  <legend>다시 그릴 컷</legend>
                  {view.frames.map((frame, i) => <label className="check-line" key={frame.id}>
                    <input type="checkbox" checked={chosen.includes(frame.id)} onChange={(e) => {
                      const next = e.target.checked ? [...chosen, frame.id] : chosen.filter((id) => id !== frame.id)
                      setLocalCuts(next)
                      setHandAllowedFor(null)
                    }} /> {i + 1}번 컷{frame.drawn?.handEdited ? ' · 손질함' : ''}
                  </label>)}
                  {handCuts.length ? <label className="check-line"><input type="checkbox" checked={overwriteHand}
                    onChange={(e) => setHandAllowedFor(e.target.checked ? chosenKey : null)} /> 손질한 컷도 다시 그리기</label> : null}
                </fieldset> : null}
              </> : view.plan.kind === 'rig' ? <p className="hint">{RIG_CUTS_TEXT}</p>
                : <label>고칠 곳과 이유<textarea className="input" value={reason} rows={3} onChange={(e) => setReason(e.target.value)} /></label>}
              {drawn ? null : <RunChoiceFields pick={pick} />}
              <div className="motion-actions">
                <button type="button" className="btn" disabled={cutsWhy !== null} aria-describedby="motion-cuts-why" onClick={() => void act(() =>
                  start({ kind: 'redo', redo: { kind: 'cuts', frameIds: sentCuts ?? [], reason: drawn || view.plan.kind !== 'rig' ? reason : '',
                    ...(drawn && handCuts.length > 0 && overwriteHand ? { overwriteHand: true } : {}) } }, picked, view)
                )}>{drawn ? `보내기 · ${sentCuts?.length ?? 0}컷` : '고른 컷 다시 요청'}</button>
                {drawn ? <button type="button" className="btn" aria-expanded={moreCuts} onClick={() => setMoreCuts(!moreCuts)}>다른 컷도 넣기</button> : null}
                <button type="button" className="btn" onClick={closeCuts}>{drawn ? '그만두기' : '닫기'}</button>
              </div>
              <p id="motion-cuts-why" className="hint hint-warn why-slot">{cutsWhy ?? ''}</p>
            </section>
          ) : null}
          {needsFrames ? (
            <form className="motion-card" data-todo="plan" tabIndex={-1} onSubmit={(event) => {
              event.preventDefault()
              void act(async () => {
                const saved = await window.aixelMotions.plan(target, planForSave())
                setView(saved)
                setPlan(null)
                setRigText(null)
                // W56a: a 기본 동작 is built by the app at once; its 자세 검토 runs after the cuts are taken.
                await start({ kind: 'stage' }, saved.plan.kind === 'hold' ? { type: 'app', job: 'script', name: '한 장 움직이기' } : saved.model?.template ? TEMPLATE_BUILD : drawn ? poseWorker : picked, saved)
              })
            }}>
              <h2>컷 계획</h2>
              <p className="motion-description">{description}</p>
              <fieldset disabled={planWhy !== null}>
                {view.model ? <p className="hint">내 동작 {view.model.version}판 · {sourceLabel} {view.selectedSourceVersion}판</p>
                  : currentPlan.kind === 'rig' ? null : <label>만드는 방법
                  <select className="input" value={currentPlan.kind} onChange={(e) => setPlan({ ...currentPlan, kind: e.target.value === 'hold' ? 'hold' : 'draw' })}>
                    <option value="draw">{DRAW_WORDS}</option>
                    <option value="hold">{HOLD_WORDS}</option>
                  </select>
                </label>}
                {view.model?.blocks.length ? (
                  <div>
                    <p className="hint hint-warn">부위 또는 내 동작에 맞지 않는 계획</p>
                    <p className="hint">부위를 고친 뒤 「새 기준 고르기」 · 라이브러리에서 내 동작을 고쳐 확정한 뒤 「새 판 받기」</p>
                    <ul className="motion-rig-issues" aria-label="계획 검사에서 막힌 곳">{view.model.blocks.map((text) => <li key={text}>{text}</li>)}</ul>
                  </div>
                ) : null}
                {view.model ? <ModelPlanTable plan={currentPlan} notes={view.model.cutNotes} /> : <PlanTable plan={currentPlan} reference={view.planReference} onChange={setPlan} />}
                {!view.model && currentPlan.kind === 'rig' && currentPlan.rig ? <>
                    <RigPlanEditor key={`${target.assetId}/${target.stageId}/${view.selectedSourceVersion}`}
                      target={target} sourceVersion={view.selectedSourceVersion} rig={currentPlan.rig} onChange={editRig} />
                    <details><summary>고급 · 자세 JSON</summary>
                      <label>자세 JSON<textarea className="input" rows={8} spellCheck={false} value={rigText ?? JSON.stringify(currentPlan.rig, null, 2)} onChange={(e) => setRigText(e.target.value)} /></label>
                      <details><summary>형식 예시</summary><p className="hint">{RIG_POSE_HINT}</p></details>
                    </details>
                  </> : null}
                {currentPlan.kind !== 'hold' && !drawn ? <RunChoiceFields pick={pick} /> : null}
                <div className="motion-actions">
                  <button type="button" className="btn" aria-describedby={planWhy ? 'motion-plan-why' : undefined} onClick={() => void act(async () => {
                    setView(await window.aixelMotions.plan(target, planForSave()))
                    setPlan(null)
                    setRigText(null)
                    setStatus('컷 계획을 저장했습니다.')
                  })}>계획 저장</button>
                  <button type="submit" className="btn btn-primary motion-main-btn" disabled={drawWhy !== null} aria-describedby={view.rigRefresh ? 'motion-plan-why motion-rig-refresh' : 'motion-plan-why'}>{rejection ? RE_REVIEW : '동작 만들기'}</button>
                  <p id="motion-plan-why" className="hint hint-warn why-slot motion-plan-why">{drawWhy ?? ''}</p>
                </div>
              </fieldset>
              {confirmHelp}
            </form>
          ) : null}
          {view.canRetryDraw && !chosen ? (
            <section className="motion-card">
              <h2>동작 전체 다시 받기</h2>
              <label>동작이 틀린 이유<textarea className="input" value={reason} rows={3} onChange={(e) => setReason(e.target.value)} /></label>
              <RunChoiceFields pick={pick} />
              <div className="motion-actions">
                <button type="button" className="btn" disabled={restartWhy !== null} aria-describedby="motion-restart-why" onClick={() => void act(() =>
                  start({ kind: 'redo', redo: { kind: 'restart', reason } }, picked, view)
                )}>전체 컷 다시 요청</button>
              </div>
              <p id="motion-restart-why" className="hint hint-warn why-slot">{restartWhy ?? ''}</p>
            </section>
          ) : null}
          {view.picture ? (
            <PictureMethod view={view} pick={pick} why={chooseWhy ?? pick.why} retry={retry}
              switchWhy={runWhy ?? view.switchBlocked ?? null}
              onSwitch={() => act(async () => {
                setView(await window.aixelMotions.switchPicture(target, view.draftHash))
                setStatus('새로 그리기로 바꿈 · 남은 컷 다시 그리기')
                onSummaryChange()
              })}
              onDraw={(cuts) => act(() => start({ kind: 'stage', drawCuts: { cuts } }, picked, view))} />
          ) : null}
          {view.model?.shapes.length ? (
            <ShortShapesCard view={view} pick={pick} why={runWhy ?? (needsFrames ? '컷 만들기 필요' : null)}
              onAttach={() => act(async () => {
                setView(await window.aixelMotions.attachShort(target, skipCutCleanup))
                setStatus(drawn ? '새 모양 붙임 · 바뀐 컷 다시 그리기'
                  : '새 모양 붙임 · 그림 검토 필요')
                onSummaryChange()
              })}
              onDraw={(parts) => act(() => start({ kind: 'stage', rig: { job: 'draw-short', parts } }, picked, view))} />
          ) : null}
          {view.draftHash && !needsFrames ? (
            <section className="motion-card" aria-label={view.plan.kind === 'rig' ? '동작 검사' : '그림 검토'} data-motion-section="review" tabIndex={-1}>
              {view.plan.kind === 'rig' ? <>
                <h2>동작 검사</h2>
                <ZoomCard src={view.frames[issueIndex]?.preview ?? null} title={issueIndex < 0 ? null : `컷 ${issueIndex + 1}`}
                  cell={issueCell} text={selectedIssue ? splitCells(selectedIssue.text).head : '검사할 칸 선택 필요'} />
                <div className="motion-actions">
                  <button type="button" className="btn" disabled={busy || !issueCell} onClick={() => {
                    if (issueCell) onEditor(stageId, { issueCell })
                  }}>이 칸을 편집기에서 열기</button>
                  <button type="button" className="btn" disabled={!!chooseWhy} onClick={() => void act(() =>
                    start({ kind: 'check', question: '현재 작업본의 동작 검사' }, { type: 'app', job: 'script', name: '동작 검사' }, view)
                  )}>다시 검사</button>
                </div>
                <p className="hint why-slot" role="status">{checking ? '동작 검사 중' : recheck?.state === 'done' ? '다시 검사함'
                  : recheck?.failure ? recheck.failure.detail ?? recheck.failure.reason : recheck?.cancelReason ?? ''}</p>
                <IssueList title="계획 검사 · 확정 전 수정" issues={planIssues} frames={view.frames} selected={selectedIssue} onCell={setIssue} />
                <IssueList title="그림 검사 지적" issues={pictureIssues} frames={view.frames} selected={selectedIssue} onCell={setIssue} />
                <IssueList title="검사 알림" issues={noticeIssues} frames={view.frames} selected={selectedIssue} onCell={setIssue} />
                <h3>그림 검토</h3>
              </> : <h2>그림 검토</h2>}
              {view.outlineRequired !== undefined && <p className="hint">{view.finish?.settings.outline ? '외곽선은 보낼 때 그림' : `외곽선 ${view.outlineRequired ? '필수' : '선택'}`}</p>}
              {/* 2판 2-4: an off confirm button says why beside it; 「지적 남긴 채 확정」 shows only when there is something to leave. */}
              {view.reviewNo && !view.confirmedSame ? (
                <label className="motion-confirm-reason">확정 까닭 · {view.reviewNo}
                  <textarea className="input" rows={2} maxLength={200} value={reasonText}
                    onChange={(e) => { setReasonTyped(true); setConfirmReason(e.target.value) }} />
                  {/* One line that stays while the person types, so the buttons below do not move. */}
                  {view.lastReason ? <span className="hint">{view.lastReason.version}판의 확정 까닭{view.lastReason.same ? ' · 같은 지적' : ''}</span> : null}
                </label>
              ) : null}
              <div className="motion-actions">
                <button type="button" className="btn" disabled={!canRun || view.needsSourceChoice || !!checkWhy} aria-describedby={checkWhy ? 'motion-confirm-why' : undefined} onClick={() => void act(() =>
                  start({ kind: 'check', question: '그림만 보고 동작 검토' }, cli(checkTool), view)
                )}>{RUN_TOOL_LABELS[checkTool]}에게 검토 요청</button>
                <button type="button" className="btn" disabled={confirmWhy !== null} aria-describedby="motion-confirm-why" onClick={() => void act(async () => {
                  const next = await window.aixelMotions.confirm(target, view.draftHash!, false, reasonText)
                  setView(next)
                  setConfirmReason('')
                  setReasonTyped(false)
                  setStatus(motionConfirmedText(next.name, next.version))
                  onSummaryChange()
                })}>{view.upstreamChanged ? '옛 기준으로 확정' : '동작 확정'}</button>
              </div>
              <p id="motion-confirm-why" className="hint why-slot" role="status">{confirmWhy ?? ''}</p>
              {view.pictureIssueCount > 0 ? (
                <div className="motion-issue-confirm">
                  <button type="button" className="btn" disabled={issueConfirmWhy !== null} onClick={() => void act(async () => {
                    const next = await window.aixelMotions.confirm(target, view.draftHash!, true, reasonText)
                    setView(next)
                    setConfirmReason('')
                    setReasonTyped(false)
                    setStatus(motionConfirmedText(next.name, next.version))
                    onSummaryChange()
                  })}>지적 남긴 채 확정</button>
                  <span className="hint">{issueConfirmWhy ?? `확정 기록에 그림 검사 지적 ${view.pictureIssueCount}건을 남깁니다.`}</span>
                </div>
              ) : null}
              {failedReview ? <div className="motion-confirm-help"><RunLoginHelp key={loginRun.runId} run={loginRun} compact /></div> : null}
              {view.review ? (
                <>
                  <p className="hint">{RUN_TOOL_LABELS[view.review.tool]} 검토</p>
                  <p className="motion-review">{view.review.report}</p>
                  {view.review.measurements.some(({ top }) => top === null) ? <p className="hint">빈 컷 · 검토 다시 필요</p> : null}
                  <details>
                    <summary>컷별 높이와 그림 크기</summary>
                    <ol>
                      {view.review.measurements.map(({ top, bottom, areaPercent }, i) => (
                        <li key={view.frames[i].id}>{top === null ? '빈 컷' : `위 ${top}행 · 아래 ${bottom}행 · 기준 그림 면적의 ${areaPercent}%`}</li>
                      ))}
                    </ol>
                  </details>
                </>
              ) : null}
            </section>
          ) : null}
          {view.model?.template && view.frames.length && (noteGoing || view.poseNote) ? (
            <section className="motion-card" aria-label="자세 검토 알림">
              <h2>자세 검토 · 알림</h2>
              {/* W56a: a 기본 동작 is built first; the review after it only notes, it stops nothing. */}
              {noteGoing && noteRun?.worker.type === 'cli' ? <p className="hint" role="status">{RUN_TOOL_LABELS[noteRun.worker.choice.tool]} 자세 검토 중</p>
                : view.poseNote ? <details><summary>{RUN_TOOL_LABELS[view.poseNote.tool]} · {view.poseNote.ok === false ? '자세 지적 있음' : '자세 검토 완료'}</summary>{view.poseNote.note}</details> : null}
            </section>
          ) : view.poseNote && view.frames.length ? (
            <section className="motion-card">
              <h2>자세 검토</h2>
              <details><summary>{RUN_TOOL_LABELS[view.poseNote.tool]} 검토 내용</summary>{view.poseNote.note}</details>
            </section>
          ) : null}
          {view.poseOverrides?.length ? (
            <section className="motion-card">
              <h2>자세 검토를 넘긴 기록</h2>
              <ul className="motion-rig-issues" aria-label="자세 검토를 넘긴 기록">
                {view.poseOverrides.map(({ runId, builtAt, tool, note }) => (
                  <li key={`${runId}-${builtAt}`}>{new Date(builtAt).toLocaleString('ko-KR')} · 사람이 {RUN_TOOL_LABELS[tool]} 자세 검토의 거절을 넘기고 만듦. 검토 까닭: {note}</li>
                ))}
              </ul>
            </section>
          ) : null}
          {view.version !== null ? <p className="hint motion-send-guide">
            <button type="button" className="btn" onClick={sendWay.onClick}>{sendWay.button}</button>
          </p> : null}
        </div>
      </div>
    </div>
  )
  return <>{readNotice}{body}</>
}

/** 2판 2-11: a rule per row (its cuts beside it); opening it lists every item, with its cells and the editor link. */
function IssueList({ title, issues, frames, selected, onCell }: {
  title: string; issues: RigMotionIssue[]; frames: { id: string }[]
  selected: RigMotionIssue | null | undefined; onCell: (issue: RigMotionIssue) => void
}) {
  if (!issues.length) return null
  return (
    <div className="motion-issue-list" aria-label={title}>
      <p className="hint">{title}</p>
      <ul className="motion-rig-issues">
        {groupIssues(issues, frames).map((group) => (
          <li key={group.key}>
            <details>
              <summary>{group.label}{group.cuts.length ? ` · 컷 ${group.cuts.join(', ')}` : ''}{group.items.length > 1 ? ` · ${group.items.length}건` : ''}</summary>
              <ul>
                {group.items.map((issue, i) => {
                  const { head, cells } = splitCells(issue.text)
                  return (
                    <li key={i}>
                      {issue.cell ? <button type="button" className="btn btn-sm" aria-pressed={selected === issue} onClick={() => onCell(issue)}>{head}</button> : head}
                      {cells ? <span className="hint"> {cells}</span> : null}
                    </li>
                  )
                })}
              </ul>
            </details>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** A model motion's plan: names and times come from the motion, so they are shown, not edited, with each cut's notes. */
function ModelPlanTable({ plan, notes }: { plan: MotionPlan; notes: string[][] }) {
  return (
    <table className="motion-plan">
      <thead><tr><th>컷</th><th>이름</th><th>시간</th><th>알림</th></tr></thead>
      <tbody>{plan.rows.map((row, i) => (
        <tr key={i} data-todo={`plan:${i + 1}`} tabIndex={-1}>
          <th scope="row">{i + 1}</th>
          <td>{row.pose}{plan.rig?.cuts[i]?.air ? ' · 공중' : ''}</td>
          <td>{row.durationMs}ms</td>
          <td>{notes[i]?.length ? notes[i].join(' / ') : '없음'}</td>
        </tr>
      ))}</tbody>
    </table>
  )
}

/** Keep incomplete typed numbers in the field until the person finishes entering them. */
function RigNumber({ label, value, disabled, onChange }: { label: string; value: number; disabled?: boolean; onChange: (value: number) => void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => { setText(String(value)) }, [value])
  return <input className="input" type="text" inputMode="decimal" aria-label={label} value={text} disabled={disabled}
    onChange={(e) => {
      const next = e.target.value
      setText(next)
      if (next.trim() && Number.isFinite(Number(next))) onChange(Number(next))
    }} onBlur={() => { if (!text.trim() || !Number.isFinite(Number(text))) setText(String(value)) }} />
}

function RigPlanEditor({ target, sourceVersion, rig, onChange }: {
  target: StageTarget; sourceVersion: number; rig: RigMotionPlan
  onChange: (edit: (rig: RigMotionPlan) => RigMotionPlan) => void
}) {
  const { root: libraryRoot, assetId, stageId } = target
  const [bones, setBones] = useState<RigPlanBone[] | 'error' | null>(null)
  const [readAttempt, setReadAttempt] = useState(0)
  const [selected, setSelected] = useState<Record<number, string>>({})
  useEffect(() => {
    let active = true
    void window.aixelMotions.rigPlanBones({ root: libraryRoot, assetId, stageId }, sourceVersion)
      .then((rows) => { if (active) setBones(rows) }, () => { if (active) setBones('error') })
    return () => { active = false }
  }, [libraryRoot, assetId, stageId, sourceVersion, readAttempt])
  if (bones === null) return <p className="hint" role="status">뼈와 부위 읽는 중</p>
  if (bones === 'error') return <div className="motion-actions">
    <p className="hint hint-warn">뼈와 부위를 읽지 못했습니다</p>
    <button type="button" className="btn" onClick={() => {
      setBones(null)
      setReadAttempt((attempt) => attempt + 1)
    }}>다시 읽기</button>
  </div>
  const root = bones.find((bone) => bone.parent === null)
  if (!root) return <p className="hint hint-warn">기준 부위의 뼈대 없음</p>
  const partIds = new Set(bones.flatMap(({ part }) => part ? [part.id] : []))
  const updatePose = (index: number, edit: (pose: RigPose) => RigPose): void => onChange((plan) => ({
    ...plan, poses: plan.poses.map((pose, i) => i === index ? edit(pose) : pose)
  }))
  return <section aria-label="컷별 리그 자세">
    <h3>컷마다 자세 정하기</h3>
    {rig.poses.map((pose, i) => {
      const angleOf = (id: string): number => pose.world[id] ?? pose.rot[id] ?? 0
      const changed = bones.filter(({ id }) => Object.hasOwn(pose.world, id) || angleOf(id) !== 0)
      const { id: bone, part } = bones.find(({ id }) => id === selected[i])
        ?? changed[0] ?? bones.find((item) => item.id !== root.id) ?? root
      const move = pose.move[bone] ?? { x: 0, y: 0 }
      // Older plans stored attachments by bone ID. A part ID takes precedence over those keys.
      const legacyKeys = part ? bones.filter((item) => item.part?.id === part.id && !partIds.has(item.id)).map(({ id }) => id) : []
      const attachmentKey = part ? [part.id, ...legacyKeys].find((id) => Object.hasOwn(pose.attach, id)) : undefined
      const attachment = attachmentKey === undefined ? undefined : pose.attach[attachmentKey]
      return <div className="motion-rig-cut" key={i}>
        <strong>컷 {i + 1}</strong>
        <p className="hint" style={{ minBlockSize: '1lh' }}>{changed.map(({ id, label }) => `${label} ${angleOf(id)}°`).join(' · ')}</p>
        <label>몸 높이 · 픽셀<RigNumber label={`컷 ${i + 1} 몸 높이`} value={-(pose.move[root.id]?.y ?? 0)} onChange={(height) => onChange((plan) => ({
          ...plan,
          poses: plan.poses.map((item, index) => index === i ? { ...item, move: { ...item.move, [root.id]: { x: item.move[root.id]?.x ?? 0, y: -height } } } : item),
          cuts: plan.cuts.map((cut, index) => index === i ? { ...cut, air: height > 0 } : cut)
        }))} /></label>
        <label>움직일 부위<select className="input" aria-label={`컷 ${i + 1} 움직일 부위`} value={bone} onChange={(e) => setSelected({ ...selected, [i]: e.target.value })}>
          {bones.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
        <label>부위 각도 · {Object.hasOwn(pose.world, bone) ? '화면' : '부모 부위'} 기준(°)<RigNumber key={bone} label={`컷 ${i + 1} 부위 각도`} value={angleOf(bone)} onChange={(angle) =>
          updatePose(i, (item) => Object.hasOwn(item.world, bone) ? { ...item, world: { ...item.world, [bone]: angle } } : { ...item, rot: { ...item.rot, [bone]: angle } })} /></label>
        <label>이동 · 좌우(픽셀)<RigNumber key={bone} label={`컷 ${i + 1} 좌우 이동`} value={move.x}
          onChange={(x) => updatePose(i, (item) => ({ ...item, move: { ...item.move, [bone]: { x, y: item.move[bone]?.y ?? 0 } } }))} /></label>
        <label>이동 · 위아래(픽셀)<RigNumber key={bone} label={`컷 ${i + 1} 위아래 이동`} value={move.y} disabled={bone === root.id}
          onChange={(y) => updatePose(i, (item) => ({ ...item, move: { ...item.move, [bone]: { x: item.move[bone]?.x ?? 0, y } } }))} /></label>
        <label>붙이기<select className="input" aria-label={`컷 ${i + 1} 붙이기`} disabled={!part}
          value={attachment === null ? 'hide' : attachment === undefined ? 'default' : `shape-${attachment}`}
          onChange={(event) => {
            if (!part) return
            const choice = event.target.value
            updatePose(i, (item) => {
              const attach = { ...item.attach }
              for (const key of legacyKeys) delete attach[key]
              if (choice === 'default') delete attach[part.id]
              else attach[part.id] = choice === 'hide' ? null : choice.slice('shape-'.length)
              return { ...item, attach }
            })
          }}>
          <option value="default">{part ? '기준 모양' : '붙일 부위 없음'}</option>
          <option value="hide">숨기기</option>
          {part?.shapes.map(({ id, name }) => <option key={id} value={`shape-${id}`}>{name}</option>)}
          {typeof attachment === 'string' && !part?.shapes.some(({ id }) => id === attachment)
            ? <option value={`shape-${attachment}`} disabled>저장한 모양 없음</option> : null}
        </select></label>
        <label className="check-line"><input type="checkbox" aria-label={`컷 ${i + 1} 공중`} checked={rig.cuts[i]?.air ?? false} onChange={(e) => {
          const air = e.target.checked
          onChange((plan) => ({ ...plan, cuts: plan.cuts.map((cut, index) => index === i ? { ...cut, air } : cut) }))
        }} /> 공중에 뜬 컷</label>
      </div>
    })}
  </section>
}

/** M20 (8): the 자세 boxes start empty; a four-cut walk shows what to write, in faint words. */
const WALK_POSES = ['오른발을 앞으로 내딛고 왼팔을 앞으로 흔든다', '두 발이 모이며 몸이 한 칸 올라간다', '왼발을 앞으로 내딛고 오른팔을 앞으로 흔든다', '두 발이 모이며 몸이 한 칸 올라간다']

function PlanTable({ plan, reference, onChange }: { plan: MotionPlan; reference: string; onChange: (plan: MotionPlan) => void }) {
  const hold = plan.kind === 'hold'
  const update = (index: number, values: Partial<MotionPose>): void => {
    onChange({ ...plan, rows: plan.rows.map((row, i) => i === index ? { ...row, ...values } : row) })
  }
  return (
    <>
      <table className="motion-plan">
        <thead><tr><th>컷</th><th>자세와 다음 변화 · 시간</th>{hold ? <th>옮김</th> : null}</tr></thead>
        <tbody>{plan.rows.map((row, i) => (
          <tr key={i}>
            <th scope="row">{i + 1}</th>
            <td className="motion-plan-cut">
              <input className="input" aria-label={`컷 ${i + 1} 자세`} maxLength={400} placeholder={`예: ${WALK_POSES[i % WALK_POSES.length]}`} value={row.pose} onChange={(e) => update(i, { pose: e.target.value })} />
              <StepChips label={`컷 ${i + 1} 시간`} value={row.durationMs} steps={[80, 100, 150, 200].map((ms) => ({ value: ms, text: `${ms}ms` }))}
                onPick={(durationMs) => update(i, { durationMs })} now={Number.isNaN(row.durationMs) ? '시간 선택 필요' : `${row.durationMs}ms`}
                typed={{ min: 1, max: 60000, unit: 'ms', onTyped: (durationMs) => update(i, { durationMs }) }} />
            </td>
            {hold ? <td className="motion-hold-text">{holdText(row)}</td> : null}
          </tr>
        ))}</tbody>
      </table>
      {hold ? <HoldPad reference={reference} rows={plan.rows} onChange={update} /> : null}
    </>
  )
}

function holdText(row: MotionPose): string {
  const way = (n: number, plus: string, minus: string): string => (n === 0 ? '' : `${n > 0 ? plus : minus} ${Math.abs(n)}칸`)
  const move = [way(row.x, '오른쪽', '왼쪽'), way(row.y, '아래', '위')].filter(Boolean).join(' · ') || '그대로'
  const rows = `${row.topRow ?? 0}행부터 ${row.bottomRow === undefined ? '허리까지(기본)' : `${row.bottomRow}행까지`}`
  return `${move} · ${rows}`
}

interface Picture { width: number; height: number; alpha: Uint8ClampedArray; image: HTMLImageElement }

/**
 * M15c (원칙 1): a 「한 장 움직이기」 cut is set on the base picture. The rows that move are drawn moved; drag them to
 * move the cut, or drag the 위 행 and 아래 행 lines. Moves stop at the picture's edge and above the floor row, as the
 * build (python/motion.py move) requires, and say so; the arrow keys move by one cell.
 */
function HoldPad({ reference, rows, onChange }: { reference: string; rows: MotionPose[]; onChange: (index: number, values: Partial<MotionPose>) => void }): React.JSX.Element {
  const [cut, setCut] = useState(0)
  const [picture, setPicture] = useState<Picture | null>(null)
  const [why, setWhy] = useState('')
  const canvas = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ kind: 'move' | 'top' | 'bottom'; cellX: number; cellY: number; x: number; y: number; before: Partial<MotionPose> } | null>(null)
  /** The cut's values before the last drag, for 「방금 끌기 되돌리기」 (one press takes the whole drag back). */
  const [lastDrag, setLastDrag] = useState<{ index: number; before: Partial<MotionPose>; after: Partial<MotionPose> } | null>(null)
  useEffect(() => {
    let live = true
    const image = new Image()
    image.onload = () => {
      if (!live) return
      const c = document.createElement('canvas')
      c.width = image.width
      c.height = image.height
      const ctx = c.getContext('2d')
      if (!ctx) return
      ctx.drawImage(image, 0, 0)
      const data = ctx.getImageData(0, 0, image.width, image.height).data
      const alpha = new Uint8ClampedArray(image.width * image.height)
      for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3]
      setPicture({ width: image.width, height: image.height, alpha, image })
    }
    image.src = reference
    return () => { live = false }
  }, [reference])
  const index = Math.min(cut, rows.length - 1)
  const row = rows[index]
  const zoom = picture ? Math.max(1, Math.floor(256 / Math.max(picture.width, picture.height))) : 1
  // The figure's box, the floor row and the default band, as motion.py move() reads them.
  const shape = picture ? figureFloor(picture) : null
  const first = row?.topRow ?? 0
  const last = row?.bottomRow ?? shape?.defaultLast ?? 0
  const band = picture ? bandOf(picture, first, last) : null
  useEffect(() => {
    const c = canvas.current
    const ctx = c?.getContext('2d')
    if (!c || !ctx || !picture || !row) return
    ctx.clearRect(0, 0, c.width, c.height)
    ctx.imageSmoothingEnabled = false
    const w = picture.width * zoom
    // Still rows (outside the band), then the band moved by the cut's x and y.
    ctx.drawImage(picture.image, 0, 0, picture.width, first, 0, 0, w, first * zoom)
    ctx.drawImage(picture.image, 0, last + 1, picture.width, picture.height - last - 1, 0, (last + 1) * zoom, w, (picture.height - last - 1) * zoom)
    ctx.drawImage(picture.image, 0, first, picture.width, last - first + 1, row.x * zoom, (first + row.y) * zoom, w, (last - first + 1) * zoom)
    ctx.fillStyle = '#737373'
    if (shape) ctx.fillRect(0, (shape.floor + 1) * zoom - 1, w, 1)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, first * zoom, w, 1)
    ctx.fillRect(0, (last + 1) * zoom - 1, w, 1)
  }, [picture, row, first, last, zoom, shape])
  if (!row) return <></>
  const clampMove = (x: number, y: number): { x: number; y: number } => {
    if (!picture || !band || !shape) return { x, y }
    const cx = Math.max(-band.left, Math.min(picture.width - 1 - band.right, x))
    const cy = Math.max(-band.up, Math.min(shape.floor - 1 - band.down, y))
    setWhy(cx !== x ? '그림 칸 끝에서 멈춥니다' : cy !== y ? (y > cy ? '바닥 줄 위 · 멈춤' : '그림 칸 위 끝에서 멈춥니다') : '')
    return { x: cx, y: cy }
  }
  // Rows taken in or out keep the cut's move; a drag goes on while the break does not grow (holdPlan.ts).
  const score = (from: number, to: number): number => (picture && shape ? excess(picture, shape.floor, from, to, row.x, row.y) : 0)
  const misfit = (from: number, to: number): string => (picture && shape ? misfitText(picture, shape.floor, from, to, row.x, row.y) : '')
  // 「방금 끌기 되돌리기」 only while the cut is as the drag left it: a later arrow move or reset is not taken back with it.
  const dragUndoable = !!lastDrag && lastDrag.index === index && (Object.keys(lastDrag.after) as (keyof MotionPose)[]).every((k) => lastDrag.after[k] === row[k])
  const cellAt = (e: React.PointerEvent): { x: number; y: number } => {
    const r = e.currentTarget.getBoundingClientRect()
    return { x: Math.floor((e.clientX - r.left) / zoom), y: Math.floor((e.clientY - r.top) / zoom) }
  }
  const down = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    if (!picture || !shape) return
    const at = cellAt(e)
    const near = (line: number): boolean => Math.abs((e.clientY - e.currentTarget.getBoundingClientRect().top) - line * zoom) <= Math.max(4, zoom / 2)
    const kind = near(first) ? 'top' : near(last + 1) ? 'bottom' : 'move'
    drag.current = { kind, cellX: at.x, cellY: at.y, x: row.x, y: row.y, before: { x: row.x, y: row.y, topRow: row.topRow, bottomRow: row.bottomRow } }
    e.currentTarget.setPointerCapture(e.pointerId)
    e.currentTarget.focus()
  }
  const move = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const d = drag.current
    if (!d || !shape) return
    const at = cellAt(e)
    if (d.kind === 'move') {
      const to = clampMove(d.x + at.x - d.cellX, d.y + at.y - d.cellY)
      if (to.x !== row.x || to.y !== row.y) onChange(index, to)
      return
    }
    // Line positions are cell edges: 위 행 is the first row moved, 아래 행 the last.
    const edge = Math.round((e.clientY - e.currentTarget.getBoundingClientRect().top) / zoom)
    if (d.kind === 'top') {
      const want = Math.max(0, Math.min(last, edge))
      const topRow = walkRows(first, want, (n) => score(n, last))
      setWhy(topRow !== want ? misfit(want, last) : want !== edge ? (edge < 0 ? '그림 맨 위 · 멈춤' : '아래 행 · 멈춤') : misfit(topRow, last))
      if (topRow !== first) onChange(index, { topRow })
      return
    }
    const want = Math.max(first, Math.min(shape.floor - 1, edge - 1))
    const bottomRow = walkRows(last, want, (n) => score(first, n))
    setWhy(bottomRow !== want ? misfit(first, want) : want !== edge - 1 ? (edge - 1 < first ? '위 행 · 멈춤' : '바닥 줄 위 · 멈춤') : misfit(first, bottomRow))
    if (bottomRow !== last || row.bottomRow === undefined) onChange(index, { bottomRow })
  }
  const key = (e: React.KeyboardEvent): void => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    if (!step) return
    e.preventDefault()
    const to = clampMove(row.x + step[0], row.y + step[1])
    if (to.x !== row.x || to.y !== row.y) onChange(index, to)
  }
  return (
    <div className="motion-hold" role="group" aria-label="컷 옮기기">
      <StepChips pickCurrent label="맞출 컷" value={index} steps={rows.map((_, i) => ({ value: i, text: `컷 ${i + 1}` }))} onPick={(i) => { setCut(i); setWhy('') }}
        now={`컷 ${index + 1} · ${holdText(row)}`} />
      <canvas ref={canvas} className="motion-hold-pad" tabIndex={0} width={(picture?.width ?? 1) * zoom} height={(picture?.height ?? 1) * zoom}
        data-zoom={zoom} data-first={first} data-last={last} data-floor={shape?.floor ?? ''} aria-label={`컷 ${index + 1} 옮기기 그림`}
        title="옮길 줄을 끌어 옮기기 · 흰 선을 끌어 옮길 행 바꾸기 · 화살표 키로 한 칸"
        onPointerDown={down} onPointerMove={move} onPointerUp={() => {
          const d = drag.current
          drag.current = null
          const after = { x: row.x, y: row.y, topRow: row.topRow, bottomRow: row.bottomRow }
          if (d && (Object.keys(d.before) as (keyof MotionPose)[]).some((k) => d.before[k] !== row[k])) setLastDrag({ index, before: d.before, after })
        }} onPointerCancel={() => { drag.current = null }} onKeyDown={key} />
      <div className="motion-actions">
        <button type="button" className="ed-btn-sm" disabled={row.x === 0 && row.y === 0} onClick={() => { setWhy(''); onChange(index, { x: 0, y: 0 }) }}>제자리로</button>
        <button type="button" className="ed-btn-sm" disabled={row.topRow === undefined} onClick={() => {
          const no = score(0, last) > score(first, last) ? misfit(0, last) : ''
          setWhy(no)
          if (!no) onChange(index, { topRow: undefined })
        }}>위 행 기본(0)</button>
        <button type="button" className="ed-btn-sm" disabled={row.bottomRow === undefined} onClick={() => {
          const no = !shape ? '' : first > shape.defaultLast ? '위 행이 허리보다 아래라 기본으로 돌릴 수 없습니다'
            : score(first, shape.defaultLast) > score(first, last) ? misfit(first, shape.defaultLast) : ''
          setWhy(no)
          if (!no) onChange(index, { bottomRow: undefined })
        }}>아래 행 기본(허리)</button>
        <button type="button" className="ed-btn-sm" disabled={!dragUndoable} title={lastDrag && !dragUndoable ? '끌기 뒤에 다른 조작이 있어 그 끌기만 따로 되돌릴 수 없습니다' : undefined} onClick={() => {
          if (!lastDrag) return
          setWhy('')
          onChange(index, lastDrag.before)
          setLastDrag(null)
        }}>방금 끌기 되돌리기</button>
      </div>
      <p className={why ? 'hint hint-warn why-slot' : 'hint why-slot'} aria-live="polite">{why || (picture ? '흰 선 사이가 옮길 줄, 회색 선이 바닥 줄입니다.' : '기준 그림을 읽는 중입니다…')}</p>
    </div>
  )
}

function PictureMethod({ view, pick, why, retry, switchWhy, onSwitch, onDraw }: {
  view: MotionView
  pick: ReturnType<typeof useRunChoice>
  why: string | null
  retry: ReturnType<typeof drawingRetries>
  switchWhy: string | null
  onSwitch: () => Promise<void>
  onDraw: (cuts: string[]) => Promise<void>
}) {
  const [scope, setScope] = useState<'left' | 'all' | 'retry' | null>(null)
  const drawn = view.picture === 'drawn'
  const tally = { drawn: drawn ? 0 : view.frames.length, base: 0, missing: 0, hand: 0 }
  for (const frame of view.frames) {
    if (!frame.drawn) continue
    tally[frame.drawn.state]++
    if (frame.drawn.handEdited) tally.hand++
  }
  const retryCuts = retry.cuts
  const remaining = drawnCutsToSend(view.frames, 'left')
  const leftIds = new Set([...remaining.cuts, ...retryCuts])
  const left = { ...remaining, cuts: view.frames.flatMap(({ id }) => leftIds.has(id) ? [id] : []) }
  const all = drawnCutsToSend(view.frames, 'all')
  const skipped = [...new Set([...left.skippedHand, ...all.skippedHand])].sort((a, b) => a - b)
  const handNote = skipped.length
    ? `손질한 컷 ${skipped.map((n) => `${n}번`).join(', ')}은 한꺼번에 다시 그릴 때 뺍니다.` : null
  const leftWhy = why ?? (!left.cuts.length ? '빈 컷과 자세가 바뀐 컷 없음' : null)
  const allWhy = why ?? (!all.cuts.length ? '보낼 컷 없음' : null)
  const selected = scope === 'retry' ? { cuts: retryCuts, skippedHand: [] } : scope === 'left' ? left : all
  const sendWhy = scope === 'retry' ? why ?? (!retryCuts.length ? '이어서 그릴 컷 없음' : null) : scope === 'left' ? leftWhy : allWhy
  const numbers = view.frames.flatMap(({ id }, i) => selected.cuts.includes(id) ? [i + 1] : [])
  return (
    <section className="motion-card" aria-label="만드는 방법">
      <h2>만드는 방법</h2>
      <p>{drawn ? '새로 그리기' : '부위 돌려 붙이기'}</p>
      <p className="hint">그림 {tally.drawn}컷 · 기준 그대로 {tally.base}컷 · 아직 안 그림 {tally.missing}컷 · 손질함 {tally.hand}컷</p>
      {drawn ? <>
        <RunChoiceFields pick={pick} />
        <div className="motion-redraw-status hint" role="status" tabIndex={retry.latestReceipt?.empty.length || retryCuts.length ? 0 : undefined}>
          {retry.latestReceipt ? <DrawingReceiptLine frames={view.frames} receipt={retry.latestReceipt} accepted /> : null}
          {retry.empty.length ? <p className="hint hint-warn">{receiptCutsText(view.frames, retry.empty)} 컷이 비어 왔습니다.</p> : null}
          {retry.failed.length ? <p className="hint hint-warn">{receiptCutsText(view.frames, retry.failed)} 컷은 그리기가 멈췄습니다.</p> : null}
          {retryCuts.length ? <p className="hint">다시 그릴 컷 · {receiptCutsText(view.frames, retryCuts)}</p> : null}
        </div>
        <div className="motion-actions">
          <button type="button" className="btn" disabled={!!leftWhy} title={leftWhy ?? undefined} aria-describedby="motion-method-why"
            aria-pressed={scope === 'left'} onClick={() => setScope('left')}>남은 컷 모두 다시 그리기 · <span className="motion-redraw-count">{left.cuts.length}</span>컷</button>
          <button type="button" className="btn" disabled={!!allWhy} title={allWhy ?? undefined} aria-describedby="motion-method-why"
            aria-pressed={scope === 'all'} onClick={() => setScope('all')}>모든 컷 다시 그리기</button>
          <button type="button" className="btn motion-redraw-retry" disabled={!retryCuts.length || !!why}
            data-empty={!retryCuts.length || undefined} aria-pressed={scope === 'retry'} onClick={() => setScope('retry')}>이어서 만들기</button>
        </div>
        {scope ? <section className="motion-redraw-confirm" aria-label="여러 컷 다시 그리기 확인">
          <p className="hint">{RUN_TOOL_LABELS[pick.choice.tool]} · {pick.choice.model ?? '기본 모델'} · 보낼 컷 {numbers.join(', ') || '없음'}</p>
          {selected.skippedHand.length ? <p className="hint">{handEditedWords(selected.skippedHand)}</p> : null}
          <div className="motion-actions">
            <button type="button" className="btn btn-primary" disabled={!!sendWhy} aria-describedby="motion-method-why"
              onClick={() => { setScope(null); void onDraw(selected.cuts) }}>보내기 · {selected.cuts.length}컷</button>
            <button type="button" className="btn" onClick={() => setScope(null)}>그만두기</button>
          </div>
        </section> : null}
        <div id="motion-method-why" className="hint why-slot">
          {handNote ? <p>{handNote}</p> : null}
          {why ?? (!left.cuts.length && !all.cuts.length ? allWhy : !left.cuts.length ? leftWhy : '')}
        </div>
      </> : <>
        <div className="motion-actions">
          <button type="button" className="btn" disabled={!!switchWhy} aria-describedby="motion-method-why"
            onClick={() => void onSwitch()}>새로 그리기로 바꾸기</button>
        </div>
        <p id="motion-method-why" className="hint why-slot">{switchWhy ?? ''}</p>
      </>}
    </section>
  )
}

function MotionPreview({ view, index, onIndex: setIndex, playing, setPlaying, todoFocus, skipCutCleanup, onSkipCutCleanup, rejectedSheet, onRedraw, onRestore, onRebuild, editWhy, cutStatus }: {
  playing: boolean; setPlaying: (playing: boolean) => void
  view: MotionView; index: number; onIndex: (index: number) => void; todoFocus?: TodoFocus; skipCutCleanup: boolean; onSkipCutCleanup: (skip: boolean) => void
  rejectedSheet?: string
  onRedraw?: (cutId: string) => void
  onRestore?: (cutId: string) => void
  onRebuild?: () => void
  editWhy: string | null
  cutStatus: string
}) {
  const [mode, setMode] = useState<CompareMode>('split')
  const [opacity, setOpacity] = useState(50)
  const selected = Math.min(index, Math.max(0, view.frames.length - 1))
  const frame = view.frames[selected]
  const duration = frame?.durationMs
  const count = view.frames.length
  const loop = view.request.loop
  // M14b: cuts show 「마무리 후」 unless 「마무리 전」 is chosen; the checks and the cut cleanup count stay on the drawn cuts.
  const finishedCuts = useFinishedPictures(view.frames.map(({ preview }) => preview), view.finish)
  const drawn = view.picture === 'drawn'
  const frameLabel = frame ? `${drawn ? '그린 컷' : '컷'} ${selected + 1} · ${frame.durationMs}ms` : ''
  const framePreview = finishedCuts[selected] ?? frame?.preview ?? null
  const reference = drawn ? frame?.drawn?.pose ?? null : view.reference
  const referenceLabel = drawn ? '자세 그림' : `기준 그림 ${view.sourceVersion}판`
  const handledTodo = useRef<TodoFocus | undefined>(undefined)
  useEffect(() => {
    if (todoFocus?.kind !== 'plan' || !todoFocus.cut || handledTodo.current === todoFocus) return
    handledTodo.current = todoFocus
    setPlaying(false)
    setIndex(todoFocus.cut - 1)
  }, [todoFocus, setIndex, setPlaying])
  useEffect(() => {
    if (!playing || !duration) return
    const timer = setTimeout(() => {
      if (!loop && selected === count - 1) setPlaying(false)
      else setIndex((selected + 1) % count)
    }, duration)
    return () => clearTimeout(timer)
  }, [playing, duration, selected, count, loop, setIndex, setPlaying])
  return (
    <section className="motion-card" aria-label="동작 미리보기" tabIndex={-1}>
      {view.model ? <label className="motion-cleanup-option">
        <input type="checkbox" checked={skipCutCleanup} onChange={(e) => onSkipCutCleanup(e.currentTarget.checked)} />
        새 컷 자동 정리 안 함
      </label> : null}
      {/* 2판 2-10: what the 「자동 정리 N칸」 under each cut means. */}
      {rejectedSheet ? <>
        <h2>검토에 보낸 자세 그림</h2>
        <img className="motion-rejected-sheet" src={rejectedSheet} alt="검토에 보낸 자세 그림" />
      </> : null}
      <div className="motion-pictures">
        {(mode === 'overlay' || mode === 'wipe') && reference && framePreview
          ? <Slider before={reference} after={framePreview} beforeLabel={referenceLabel} afterLabel={frameLabel}
            backdrop="dark" marks={[]} opacity={mode === 'overlay' ? opacity : undefined} />
          : <>
            <Single src={reference} label={referenceLabel} backdrop="dark" marks={[]} paint={null} />
            {frame ? <Single src={framePreview} label={frameLabel} backdrop="dark" marks={[]} paint={null} /> : null}
          </>}
      </div>
      {frame ? (
        <>
          <CompareView pair={!!reference && !!framePreview} mode={mode} setMode={setMode} opacity={opacity} setOpacity={setOpacity} separate="나란히" wipe />
          <div className="motion-actions">
            <button type="button" className="btn btn-sm motion-preview-play" onClick={() => {
              if (!playing && !loop && selected === count - 1) setIndex(0)
              setPlaying(!playing)
            }}>{playing ? '정지' : '재생'}</button>
            <span className="hint motion-preview-count">{selected + 1} / {count}컷</span>
            {view.finish ? <FinishToggle /> : null}
            {onRestore ? <button type="button" className="btn btn-sm" disabled={!!editWhy} title={editWhy ?? undefined}
              onClick={() => { setPlaying(false); onRestore(frame.id) }}>이 컷 되돌리기</button> : null}
            {onRedraw ? <button type="button" className="btn btn-sm" disabled={!!editWhy} title={editWhy ?? undefined}
              onClick={() => { setPlaying(false); onRedraw(frame.id) }}>이 컷 다시 그리기</button> : null}
          </div>
          {onRestore ? <p className="hint motion-cut-status" role="status">{cutStatus}</p> : null}
          {onRebuild ? <details className="motion-rebuild">
            <summary>더 보기</summary>
            <button type="button" className="btn" disabled={!!editWhy} title={editWhy ?? undefined}
              onClick={() => { setPlaying(false); onRebuild() }}>고친 점을 모든 컷에 적용</button>
          </details> : null}
          {view.model?.cutNotes.some((notes) => notes.length) ? (
            <ul className="motion-model-notes motion-cut-notes" aria-label={`컷 ${selected + 1} 알림`} tabIndex={0}>
              {view.model.cutNotes[selected]?.map((note) => <li key={note}>{note}</li>)}
            </ul>
          ) : null}
          <div className="motion-cuts">
            {view.frames.map((item, i) => (
              <button type="button" className="btn" key={item.id} aria-pressed={i === selected} aria-label={`컷 ${i + 1} 보기`} data-todo={`plan:${i + 1}`} onClick={() => { setPlaying(false); setIndex(i) }}>
                <img src={finishedCuts[i] ?? item.preview} alt="" draggable={false} />
                <span>{i + 1} · {item.durationMs}ms</span>
                {item.drawn ? <span className="motion-cut-state">{drawnCutWords(item.drawn)}</span> : null}
                {view.model ? <span className="motion-cleanup-count" title={item.cleanedCells === undefined ? undefined : CLEANUP_HELP}>
                  {item.cleanedCells === undefined ? '정리 기록 없음' : `자동 정리 ${item.cleanedCells}칸`}
                </span> : null}
                <span className={i === selected ? 'motion-picked' : 'motion-picked motion-unpicked'} aria-hidden="true">고름</span>
              </button>
            ))}
          </div>
        </>
      ) : null}
    </section>
  )
}

/**
 * M10e 「새로 그릴 모양」: the parts the model shows shortened or from another side, a shape per group shared by its
 * cuts. Attaching makes the missing shapes (the rest shape pulled to the group's length) and builds the cuts again;
 * the AI then draws them over the guide and a person touches them up in the editor.
 */
function ShortShapesCard({ view, pick, why, onAttach, onDraw }: {
  view: MotionView
  pick: ReturnType<typeof useRunChoice>
  why: string | null
  onAttach: () => Promise<void>
  onDraw: (parts: string[]) => Promise<void>
}) {
  const moreId = useId()
  const shapes = view.model?.shapes ?? []
  const parts = [...new Set(shapes.map((shape) => shape.shapeId.split('.')[0]))]
  const attachWhy = why
  const drawWhy = why ?? (shapes.some((shape) => !shape.made) ? '새 모양 만들기 필요'
    : pick.choice.tool === 'agy' ? '픽셀 그리기에는 Codex 또는 Claude 필요' : pick.why)
  const state = (shape: (typeof shapes)[number]): string =>
    !shape.made ? '만들기 전 · 처음 그림' : `${shape.touched ? '그림 손질함' : '처음 그림'} · ${shape.attached ? '모든 컷에 붙임' : '붙이기 전인 컷 있음'}`
  return (
    <section className="motion-card" aria-label="꺾여서 다시 그릴 부위">
      <div className="motion-actions">
        <h2>꺾여서 다시 그릴 부위 {shapes.length}개</h2>
        <button type="button" className="btn btn-sm" popoverTarget={moreId}>더 보기</button>
      </div>
      <div id={moreId} className="motion-short-pop" popover="auto" role="group" aria-label="짧은 모양 보정">
        <ol className="motion-short-list">
          {shapes.map((shape) => (
            <li key={shape.key} data-todo={`shape:${shape.key}`} tabIndex={-1}>
              <p><strong>{shape.label}</strong> · 컷 {shape.cuts.join(', ')} · {state(shape)}</p>
              <div className="motion-short-pictures">
                <figure><img src={shape.guide} alt={`${shape.label} 가이드 1배`} className="pixel" /><figcaption>가이드 1배</figcaption></figure>
                <figure><img src={shape.guide4x} alt={`${shape.label} 가이드 4배`} className="pixel" /><figcaption>가이드 4배</figcaption></figure>
                <figure><img src={shape.shape4x} alt={`${shape.label} 모양 4배`} className="pixel" /><figcaption>{shape.made ? '지금 모양 4배' : '처음 그림 4배'}</figcaption></figure>
              </div>
            </li>
          ))}
        </ol>
        <div className="motion-actions">
          <button type="button" className="btn" disabled={attachWhy !== null} aria-describedby="motion-short-why" onClick={() => void onAttach()}>모양 붙여 다시 만들기</button>
        </div>
        <RunChoiceFields pick={pick} />
        <div className="motion-actions">
          <button type="button" className="btn" disabled={drawWhy !== null} aria-describedby="motion-short-why" onClick={() => void onDraw(parts)}>AI가 먼저 그리기</button>
        </div>
        <p id="motion-short-why" className="hint hint-warn why-slot">{drawWhy ?? ''}</p>
      </div>
    </section>
  )
}
