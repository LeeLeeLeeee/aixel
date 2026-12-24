import type { CanvasBarProps } from '../../workspace/CanvasBar'
import { PastRuns } from './TaskPieces'
import { canvasWords } from '../words'
import { CharacterStageContext } from '../../workspace/assets/CharacterStage'
import { CharacterStageFrame } from '../CharacterStageFrame'
import { DesignMannequinReference } from './DesignMannequinReference'
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { WorkProgress } from '../WorkProgress'
import type { CharacterTaskId, CharacterTasksView, CharacterTaskView } from '../../../shared/characterTasks'
import { TopBar, useAssetRuns } from '../../common/TopBar'
import type { RunView } from '../../../shared/runs'
import type { StageView } from '../../../shared/stages'
import { CharacterTodos, useCharacterTodos } from '../CharacterTodos'
import { taskCompareLine, TaskCompareBar, TaskPicture, useTaskChecks, useTaskCompare, useTaskDiff } from './TaskCompare'
import { taskActionFlags, taskActionKind, taskCheckStage, taskEntryStage, taskStopped, type TaskActionKind } from '../stageModel'
import type { StageScreenProps } from '../StageScreen'
import { canceledAction, designBatch, isEnded, stageRun, TASK_NAMES, taskActionWords, taskLatest, taskRunPhase, taskSub, workerLabel } from '../words'
import { TaskAction } from './TaskAction'
import { wordRo } from '../../../shared/korean'
import { DesignTask, RESTART_DESIGN_KEY } from './DesignTask'
import { RestyleDialog, StyleAssetLine, styleWord, useDesignRedrawView, type RestyleAsk } from './DesignRedraw'
import { PixelTask } from './PixelTask'
import { PoseTask, recutWords } from './PoseTask'
import { TaskRecords } from './TaskRecords'
import { AssetTaskStrip, CharacterTaskAssetLine, finishedMakesMotions, laterWords } from './TaskStrip'
import { todoEditorStart } from '../../editor/editorEntry'
import '../stage.css'
import './tasks.css'

export type CharacterTasksRead =
  | { state: 'reading' }
  | { state: 'read'; view: CharacterTasksView }
  | { state: 'failed'; error: string }

/**
 * The asset's tasks, read without making drafts (readCharacterTasks), and read again when one of its stages changes.
 * Only the newest read is kept. An asset with no tasks (another kind, a 과도기 graph) is not watched: the stage screen
 * watches its own stages.
 */
export function useCharacterTasks(root: string, assetId: string, wanted: boolean): { read: CharacterTasksRead; refreshing: boolean; reload: () => void } {
  const key = `${root}|${assetId}`
  const [held, setHeld] = useState<{ key: string; read: CharacterTasksRead }>({ key, read: { state: 'reading' } })
  const [refreshing, setRefreshing] = useState(false)
  const [tries, setTries] = useState(0)
  const seq = useRef(0)
  useLayoutEffect(() => {
    if (!wanted) return
    // Activity reconnects on editor return. Gate actions on the retained view before it paints.
    setRefreshing(true)
    let live = true
    let watching = true
    const read = (): void => {
      const mine = ++seq.current
      void window.aixelStages.readCharacterTasks({ root, assetId }).then(
        (r) => {
          if (!live || mine !== seq.current) return
          setRefreshing(false)
          if (!r.ok) return setHeld({ key, read: { state: 'failed', error: r.error } })
          watching = r.view.tasks.length > 0
          setHeld({ key, read: { state: 'read', view: r.view } })
        },
        (e: unknown) => {
          if (!live || mine !== seq.current) return
          setRefreshing(false)
          setHeld({ key, read: { state: 'failed', error: e instanceof Error ? e.message : String(e) } })
        })
    }
    read()
    // Once per asset change: a read for each of its stages held the screen for seconds (W211).
    const off = window.aixelStages.onStageListChanged((target) => {
      if (watching && target.root === root && target.assetId === assetId) read()
    })
    return () => {
      live = false
      off()
    }
  }, [root, assetId, key, wanted, tries])
  return { read: held.key === key ? held.read : { state: 'reading' }, refreshing, reload: () => setTries((n) => n + 1) }
}

interface TaskScreenProps extends StageScreenProps {
  taskId: CharacterTaskId
  view: CharacterTasksView
  refreshing: boolean
  reload: () => void
  onSend: () => void
}

/** The run that belongs on a task now: going, or done with a result that waits, in any of its stages. */
function taskRun(task: CharacterTaskView, stages: readonly StageView[], runs: RunView[]): RunView | null {
  return stages.filter(({ def }) => task.stageIds.includes(def.id)).map((stage) => stageRun(stage, runs)).find((r) => r !== null) ?? null
}

/**
 * 캐릭터의 세 가지 일. One screen per asset (kept while the stage inside a task changes, so a comparison or a pick
 * stays put); the address keeps the real stage and the todo focus. This screen owns the watching, the message and
 * the reload; the task bodies below only draw and act.
 */
export function useCharacterStyle(root: string, assetId: string, assetName: string, pixel: boolean, enabled: boolean, restart: () => void) {
  // W79: the asset's 화풍 판 in the asset line; 「새 판으로 다시」 and 「다른 화풍 고르기」 ask first, then 디자인 고르기 sends
  // the 시안 request (RESTART_DESIGN_KEY).
  const styles = useDesignRedrawView(root, assetId, enabled)
  const [restyle, setRestyle] = useState<{ ask: RestyleAsk; busy: boolean; error: string | null } | null>(null)
  const doRestyle = async (ask: RestyleAsk): Promise<void> => {
    setRestyle({ ask, busy: true, error: null })
    const error = await styles.act({ kind: 'restyle', styleRef: ask.styleRef })
    if (error) return setRestyle({ ask, busy: false, error })
    setRestyle(null)
    sessionStorage.setItem(RESTART_DESIGN_KEY(assetId), '1')
    restart()
  }
  const styleLine = pixel
    ? <StyleAssetLine root={root} name={assetName} view={styles.view} onReload={styles.reload} onAsk={(ask) => setRestyle({ ask, busy: false, error: null })} />
    : <CharacterTaskAssetLine name={assetName} />
  const dialog = restyle ? (
    <RestyleDialog ask={restyle.ask} oldVersion={styleWord(styles.view?.style ?? null)} busy={restyle.busy} error={restyle.error}
      onCancel={() => setRestyle(null)} onConfirm={() => void doRestyle(restyle.ask)} />
  ) : null
  return { styleLine: enabled ? styleLine : null, dialog }
}

export function CharacterTaskScreen(p: TaskScreenProps): React.JSX.Element {
  const { root, assetId, view, taskId } = p
  const runs = useAssetRuns(root, assetId)
  const labels = useMemo(() => new Map(view.stages.map((s) => [s.def.id, s.def.label])), [view.stages])
  const task = view.tasks.find(({ id }) => id === taskId) ?? null
  const mapped = !!useContext(CharacterStageContext)?.map
  const [restartTick, setRestartTick] = useState(0)
  const { styleLine, dialog } = useCharacterStyle(root, assetId, p.assetName, view.graph.method === 'pixel', !mapped, () => {
    if (taskId === 'design') setRestartTick((n) => n + 1)
    else p.onStage('01-design')
  })
  const frame = (
    <>
      <TopBar crumbs={[{ label: '라이브러리', onClick: p.onLibrary }, { label: p.assetName }]} root={root} />
      {styleLine}
      {dialog}
      {/* StageScreen routes a task's stage to its task screen. */}
      <AssetTaskStrip view={view} runs={runs} place={taskId} onTask={(stageId) => p.onStage(stageId)} onSend={p.onSend} onMotions={p.onMotions} />
    </>
  )
  if (!task) return <div className="app task-screen">{frame}<p className="note page">이 일을 읽지 못했습니다.</p></div>
  // Keyed by task: 옛 판 열람, a failed 확정 and the message belong to the task they happened on.
  return <TaskView key={`${taskId}|${restartTick}`} {...p} task={task} frame={frame} runs={runs} labels={labels}
    styleLine={styleLine} dialogs={dialog} />
}

function TaskView(p: TaskScreenProps & { task: CharacterTaskView; frame: React.ReactNode; runs: RunView[]; labels: Map<string, string>; styleLine: React.ReactNode; dialogs: React.ReactNode }): React.JSX.Element {
  const { root, assetId, view, taskId, task, frame, runs, labels } = p
  const navigation = useContext(CharacterStageContext)
  const mapped = !!navigation?.map
  const [message, setMessage] = useState<string | null>(p.note)
  useEffect(() => setMessage(p.note), [p.note])
  const [viewed, setViewed] = useState<number | null>(null)
  // A 확정 that failed: the draft stays, and 「지금 할 일」 says so until the next try.
  const [failed, setFailed] = useState<string | null>(null)
  const [restoreAsked, setRestoreAsked] = useState(false)
  const [busy, setBusy] = useState<boolean | 'sending'>(false)
  const [pixelStartedAt, setPixelStartedAt] = useState<string | null>(null)
  const taskBusy = !!busy || p.refreshing
  const [recordPicture, setRecordPicture] = useState<{ label: string; src: string | null } | null>(null)
  const todos = useCharacterTodos({ root, assetId, current: task.stageIds, runs })
  // 픽셀 손질 and 자세 확인 open on their one picture (M47: 비교는 고를 때만); the comparison is turned on by hand.
  const compare = useTaskCompare(taskId === 'pose' || taskId === 'pixel' ? null : 'wipe')

  const latest = task.versions.at(-1) ?? null
  const shown = (viewed !== null ? task.versions.find(({ representative }) => representative.version === viewed) : null) ?? latest
  const run = taskRun(task, view.stages, runs)
  const ended = run ? null : taskStopped(task, view.stages, runs)
  // W74 t-dp 흠 5: a failed run stops the task (막힘); one the person canceled goes on to the next thing (canceledAction).
  const stopped = ended?.state === 'failed' ? ended : null
  const canceled = ended?.state === 'canceled' ? `${workerLabel(ended.worker)} · 실행 ${ended.number}` : null
  const inTask = view.stages.filter(({ def }) => task.stageIds.includes(def.id))
  const kind: TaskActionKind = mapped && viewed !== null ? 'old-version' : taskActionKind({
    task, viewing: viewed, run, stopped: stopped !== null, saveError: failed, ...taskActionFlags(taskId, view, inTask)
  })
  const words = taskActionWords(kind, {
    task: taskId, latest: latest?.representative.version ?? null, viewing: viewed, confirmWhy: task.confirmWhy, lockedWhy: task.lockedWhy,
    saveError: failed, asking: taskId === 'pose' && view.pose?.recut ? recutWords(view.pose.recut).title : null,
    runWhat: (run ?? stopped) ? `${workerLabel((run ?? stopped)!.worker)} · 실행 ${(run ?? stopped)!.number}${stopped?.failure ? ` · ${stopped.failure.reason}` : ''}` : null,
    runPhase: run ? taskRunPhase(view.stages.find(({ def }) => def.id === run.target.stageId)?.def ?? { id: run.target.stageId, label: TASK_NAMES[taskId], candidates: false }, run) : null
  })
  // W75real2-06: the run's time beside what it does, counted from its start (or from the queue while it waits).
  const runSince = run && (kind === 'running' || kind === 'queued') ? (run.state === 'queued' ? run.queuedAt : run.startedAt ?? run.queuedAt) : null
  const restore = async (version: number): Promise<void> => {
    setBusy(true)
    try {
      const r = await window.aixelStages.restoreVersionAsDraft({ root, assetId, taskId }, { version, draftHash: task.draftHash })
      if (!r.ok) return setMessage(r.error)
      setViewed(null)
      setMessage(`${TASK_NAMES[taskId]} ${version}판에서 다시 시작합니다. 전 작업본은 기록에 보관했습니다.`)
      p.reload()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
      setRestoreAsked(false)
    }
  }
  const buttons = kind === 'old-version' && viewed !== null ? (restoreAsked ? (
    <>
      <button type="button" className="btn btn-primary" disabled={!!busy} onClick={() => void restore(viewed)}>보관하고 {viewed}판에서 다시 시작</button>
      <button type="button" className="btn" disabled={!!busy} onClick={() => setRestoreAsked(false)}>그만두기</button>
    </>
  ) : (
    <>
      <button type="button" className="btn" onClick={() => { setRecordPicture(null); setViewed(null) }}>작업본으로 돌아가기</button>
      <button type="button" className="btn" onClick={() => setRestoreAsked(true)}>이 판에서 다시 시작…</button>
    </>
  )) : null
  const representative = view.stages.find(({ def }) => def.id === task.representativeStageId) ?? null
  // Before the task bodies (B5, B6) draw their own pictures: the draft against the newest version, or a picked record.
  const viewingOld = viewed !== null && (mapped || shown !== latest)
  const after = recordPicture ? { name: recordPicture.label, src: recordPicture.src }
    : viewingOld || !representative?.draft ? { name: shown ? `${TASK_NAMES[taskId]} ${shown.representative.version}판` : '작업본', src: shown?.representative.preview ?? null }
      : { name: '작업본', src: representative.draft.preview }
  const before = !recordPicture && !viewingOld && representative?.draft && latest ? { name: `${TASK_NAMES[taskId]} ${latest.representative.version}판`, src: latest.representative.preview } : null
  const diff = useTaskDiff(before?.src ?? null, after.src)
  // 리뷰 3: a 할 일 opened on a stage's checks shows that stage's checks.
  const checkStage = taskCheckStage(task, view.stages, p.todoFocus?.kind === 'check' ? p.stageId : undefined) ?? view.stages[0]
  const checks = useTaskChecks({
    root, stage: checkStage, graph: view.graph, runs, setMessage, onSettingsSaved: p.reload,
    // W74 wfix 12: a task of several stages says whose checks these are.
    title: task.stageIds.length > 1 ? `${checkStage.def.label} 검사` : undefined,
    todoFocus: p.todoFocus && p.stageId === checkStage.def.id ? p.todoFocus : undefined
  })
  const head = (
    <>
      <div className="task-head">
        <h1>{TASK_NAMES[taskId]}</h1>
        <span className="hint">{taskSub(task)}</span>
      </div>
      {/* W75real2-06: a run's phase and time are in 「지금 할 일」 (runSince), not here. */}
      <p className="task-message" role="status">{pixelStartedAt
        ? <WorkProgress phase="픽셀 원본을 만드는 중" startedAt={pixelStartedAt} />
        : message}</p>
    </>
  )
  const viewVersion = (version: number | null): void => {
    setRecordPicture(null)
    setRestoreAsked(false)
    setViewed(version)
  }
  const records = (
    <TaskRecords task={task} stages={view.stages} runs={runs} labels={labels} shown={shown} viewing={viewed}
      onView={(stageId, version, src) => setRecordPicture({ src, label: `${labels.get(stageId) ?? stageId} ${version === null ? '작업본' : `${version}판`}` })}
      onViewVersion={viewVersion} />
  )
  const versions: CanvasBarProps['versions'] = {
    label: recordPicture?.label ?? (viewed !== null ? `${viewed}판` : representative?.draft ? canvasWords.draft
      : latest ? `${latest.representative.version}판` : canvasWords.draft),
    items: [
      { id: 'draft', label: canvasWords.draft, on: viewed === null && !recordPicture, run: () => viewVersion(null) },
      ...[...task.versions].reverse().map(({ representative: { version, preview } }) => ({
        id: `version-${version}`, label: `${version}판`, on: version === viewed && !recordPicture,
        disabledWhy: preview ? null : '이 판의 그림 없음', run: () => viewVersion(version)
      })),
      { id: 'restore', label: canvasWords.restore, disabledWhy: kind !== 'old-version' ? '판을 먼저 골라 주세요' : taskBusy || run ? '작업 중' : null,
        run: () => setRestoreAsked(true) }
    ],
    records,
    pastRuns: <PastRuns inCanvasBar runs={runs.filter((entry) => isEnded(entry) && task.stageIds.includes(entry.target.stageId)
      && entry.runId !== ended?.runId)} />
  }
  const nextTask = view.tasks[view.tasks.findIndex(({ id }) => id === taskId) + 1] ?? null
  // 리뷰 5: 실행 취소 here too; a 「둘 다」 request stops both AIs.
  const runStage = run ? view.stages.find(({ def }) => def.id === run.target.stageId) ?? null : null
  const cancel = async (): Promise<void> => {
    if (!run) return
    const batch = runStage?.def.candidates ? designBatch(runStage, runs).filter((b) => !isEnded(b)) : []
    for (const item of batch.length ? batch : [run]) {
      const r = await window.aixelRuns.cancelRun(item.runId)
      if (!r.ok) setMessage(r.error)
    }
  }
  const cancelButton = run && (kind === 'running' || kind === 'queued')
    ? <button type="button" className="btn" disabled={run.stopping} onClick={() => void cancel()}>{run.stopping ? '멈추는 중입니다…' : '실행 취소'}</button>
    : null
  // B7 (States 「자세 확인을 확정한 뒤」): after the last task, 게임에 보내기 first and 동작 만들기 beside it.
  const finished = kind === 'done' && !nextTask ? laterWords(view, labels) : null
  const nextStage = !mapped && finished && taskId === 'pixel' && p.onClassic
    ? view.stages.find(({ def, state }) => def.branch !== 'base' && state !== 'confirmed') : null
  const makeMotions = !!finished && finishedMakesMotions(view, finished)
  const actionShown = (bodyText: string | null, doneText: string | null) => canceledAction(kind, {
    chip: words.chip,
    text: finished ? doneText ?? '기준 그림 준비됨' : kind === 'confirm' || kind === 'todo' || kind === 'upstream' || kind === 'asking' ? bodyText ?? words.text : words.text
  }, canceled)
  const action = (bodyButtons: React.ReactNode, bodyText: string | null = null, doneText: string | null = null,
    top?: { row: React.ReactNode; stopped: boolean }): React.JSX.Element => (
    <TaskAction {...actionShown(bodyText, doneText)} title={kind !== 'old-version' && top?.stopped ? null : words.title} since={runSince}
      reading={taskId === 'design' ? undefined : p.refreshing} top={kind === 'old-version' ? null : top?.row}>
      {/* 리뷰 2: a record's picture replaces the task body until this button (or another version) ends it. */}
      {recordPicture ? <button type="button" className="btn" onClick={() => setRecordPicture(null)}>그림 보기 끝내기</button> : null}
      {kind === 'old-version' ? buttons : (
        <>
          {cancelButton}
          {kind === 'done' && nextTask ? <button type="button" className="btn btn-primary" onClick={() => p.onStage(taskEntryStage(nextTask, view))}>{TASK_NAMES[nextTask.id]}{wordRo(TASK_NAMES[nextTask.id])}</button> : null}
          {nextStage ? <button type="button" className="btn btn-primary" onClick={() => p.onClassic?.(nextStage.def.id)}>다음 단계로 · {nextStage.def.label}</button> : null}
          {finished && (mapped || !nextStage || !finished.send.lockedWhy) ? <button type="button" className={nextStage ? 'btn' : 'btn btn-primary'} disabled={!mapped && finished.send.lockedWhy !== null} title={mapped ? undefined : finished.send.lockedWhy ?? undefined} onClick={p.onSend}>게임에 보내기</button> : null}
          {makeMotions ? <button type="button" className="btn" onClick={p.onMotions}>동작 만들기</button> : null}
          {bodyButtons}
        </>
      )}
    </TaskAction>
  )
  const side = (
    <>
      <CharacterTodos todos={todos} runs={runs} hereTitle="이 일에서 할 일" doneWords={taskId === 'pixel' && task.fromDesign ? '픽셀 원본 대기' : '할 일 없음'} onOpen={(todo) => {
        // W74 wfix-d review 3: 「편집기에서 손질」 opens the editor from this task screen, which it goes back to and names.
        const start = todoEditorStart(todo.focus)
        if (start) return p.onEditor(todo.stageId, undefined, undefined, start, true)
        // 「다시 검사」: the task screen runs its own stage's check; another stage's check runs on its stage screen.
        if (mapped && navigation?.asset && (todo.stageId !== checkStage.def.id || todo.focus.kind !== 'check' || !todo.focus.recheck)) return navigation.asset.onTodo(todo)
        if (todo.focus.kind !== 'check' || !todo.focus.recheck) return p.onTodo(todo)
        const here = todo.stageId === checkStage.def.id
        if (here && checks.recheckReady) return checks.runCheck()
        p.onTodo(todo, !here)
      }} />
      {taskId === 'design' && view.graph.method === 'pixel' ? <DesignMannequinReference key={root} root={root} assetId={assetId} disabled={taskBusy} setBusy={setBusy} /> : null}
      {!mapped && <InnerStages task={task} labels={labels} onClassic={p.onClassic} />}
    </>
  )
  if (taskId === 'design' && representative && !viewingOld && !recordPicture) {
    return (
      <div className="app task-screen" data-method={view.graph.method} data-stage={p.stageId}>
        <DesignTask workspace={{
          assetName: p.assetName, onLibrary: p.onLibrary, onClassic: () => p.onClassic?.(p.stageId),
          settings: p.styleLine, dialogs: p.dialogs, note: failed ?? message, versions,
          basePicture: view.stages.find(({ def }) => def.id === '04-touch')?.versions.at(-1)?.preview,
          taskLinks: view.tasks.filter(({ id }) => id !== taskId).map((other) => ({
            id: other.id, label: TASK_NAMES[other.id], status: taskLatest(other) ? '끝' : '남음', open: () => p.onStage(taskEntryStage(other, view))
          }))
        }} root={root} assetId={assetId} stage={representative} task={task} runs={runs} setMessage={setMessage}
          setFailed={setFailed} reload={p.reload} busy={busy} refreshing={p.refreshing} setBusy={setBusy} side={side}
          onPixel={() => {
            const pixel = view.tasks.find(({ id }) => id === 'pixel')
            if (pixel) p.onStage(taskEntryStage(pixel, view))
          }} />
      </div>
    )
  }
  if (taskId === 'pixel' && !viewingOld && !recordPicture) {
    const shown = canceledAction(kind, { chip: words.chip, text: failed ?? message }, canceled)
    return (
      <div className="app task-screen" data-method={view.graph.method} data-stage={p.stageId}>
        <PixelTask stopped={stopped} workspace={{
          assetName: p.assetName, onLibrary: p.onLibrary, state: shown.chip.text, note: shown.text, sendWhy: laterWords(view, labels).send.lockedWhy,
          tasks: [
            ...view.tasks.map((other) => ({
              id: other.id, label: TASK_NAMES[other.id], status: other.id === taskId ? '지금' : taskLatest(other) ? '끝' : '남음',
              current: other.id === taskId, open: () => p.onStage(taskEntryStage(other, view))
            })),
            ...(view.stages.some(({ def, versions }) => def.id === '04-touch' && versions.length > 0)
              ? [{ id: 'motion', label: '동작', status: '', open: p.onMotions }] : []),
            { id: 'send', label: '게임에 보내기', status: '', open: p.onSend }
          ],
          cancel: cancelButton ? { id: 'cancel', label: '그만두기', disabledWhy: run?.stopping ? '멈추는 중' : null, run: () => void cancel() } : null,
          next: kind !== 'done' ? null : nextTask ? { id: nextTask.id, label: `${TASK_NAMES[nextTask.id]}${wordRo(TASK_NAMES[nextTask.id])}`,
            run: () => p.onStage(taskEntryStage(nextTask, view)) }
            : nextStage ? { id: nextStage.def.id, label: nextStage.def.label, run: () => p.onClassic?.(nextStage.def.id) }
              : finished ? { id: 'send', label: '게임에 보내기', run: p.onSend, disabledWhy: finished.send.lockedWhy } : null
        }} root={root} assetId={assetId} method={view.graph.method} task={task} view={view} run={run} runs={runs} compare={compare}
          taskChecks={checks} busy={taskBusy} setBusy={setBusy} setMessage={setMessage} setPixelStartedAt={setPixelStartedAt} setFailed={setFailed} reload={p.reload}
          // W74 wfix-d (W4-05): like 자세 확인, the editor goes back to this task screen and names it.
          onEditor={(stageId, method) => p.onEditor(stageId, method, undefined, undefined, true)} onClassic={p.onClassic}
          onConfirmed={p.onPixelConfirmed} checks={checks.node} records={mapped ? undefined : records} versions={versions} />
      </div>
    )
  }
  if (taskId === 'pose' && !viewingOld && !recordPicture) {
    return (
      <div className="app task-screen" data-method={view.graph.method} data-stage={p.stageId}>
        <CharacterStageFrame root={root} onLibrary={p.onLibrary} state={words.chip.text} legacy={frame} canvasBar={{ versions }}>
        <PoseTask root={root} assetId={assetId} method={view.graph.method} task={task} view={view} run={run} compare={compare}
          checkMarks={checks.marks} busy={taskBusy} setBusy={setBusy} setMessage={setMessage} setFailed={setFailed} reload={p.reload}
          onEditor={(stageId, method, note, start) => p.onEditor(stageId, method, note, start, true)} onClassic={p.onClassic}
          onOpenBody={p.onOpenBody} recheck={{ stageId: checkStage.def.id, ready: checks.recheckReady, run: checks.runCheck }}
          head={head} checks={checks.node} records={mapped ? null : records} side={side} action={action} />
        </CharacterStageFrame>
      </div>
    )
  }
  return (
    <div className="app task-screen" data-method={view.graph.method} data-stage={p.stageId}>
      <CharacterStageFrame root={root} onLibrary={p.onLibrary} state={words.chip.text} legacy={frame}
        canvasBar={{ versions, comparison: { mode: compare.mode, setMode: (mode) => compare.setMode?.(mode), shortcut: taskId === 'design' || taskId === 'pixel',
          available: !!before?.src && !!after.src, target: before?.name ?? canvasWords.noTarget } }}
        next={restoreAsked && viewed !== null ? { id: 'restore', label: `보관하고 ${viewed}판에서 다시 시작`,
          disabledWhy: taskBusy || run ? '작업 중' : null, run: () => void restore(viewed) } : null}>
      <div className="task-body">
        <main className="task-main">
          {head}
          <div className="task-picture">
            <TaskPicture compare={compare} before={before?.src ?? null} after={after.src} beforeName={before?.name ?? ''} afterName={after.name} diff={diff} marks={checks.marks} />
          </div>
          <TaskCompareBar compare={compare} showModes={!mapped} missing={before ? null : '비교할 그림 없음'}
            line={before ? taskCompareLine(compare.mode, before.name, after.name, diff?.length ?? null) : '비교할 그림 없음'} />
          {checks.node}
          {!mapped && records}
        </main>
        <aside className="task-side">
          {action(null)}
          {side}
        </aside>
      </div>
      </CharacterStageFrame>
    </div>
  )
}

/**
 * 1차 keeps the stage screens: 「더 보기」 opens each stage inside the task where it always was (B7 decides later
 * which of them go).
 */
function InnerStages({ task, labels, onClassic }: {
  task: CharacterTaskView
  labels: Map<string, string>
  onClassic: StageScreenProps['onClassic']
}): React.JSX.Element | null {
  if (!onClassic) return null
  return (
    <details className="card">
      <summary>더 보기 <span className="hint">· 단계 화면으로 열기</span></summary>
      <div className="task-stages">
        {task.stageIds.map((id) => (
          <button key={id} type="button" className="btn" data-stage={id} onClick={() => onClassic(id)}>{labels.get(id) ?? id} 단계 화면</button>
        ))}
      </div>
    </details>
  )
}
