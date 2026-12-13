import { useEffect, useMemo, useRef, useState } from 'react'
import type { CharacterTaskId, CharacterTasksView, CharacterTaskView } from '../../../shared/characterTasks'
import { TopBar, useAssetRuns } from '../../common/TopBar'
import type { RunView } from '../../../shared/runs'
import type { StageView } from '../../../shared/stages'
import { CharacterTodos, useCharacterTodos } from '../CharacterTodos'
import { Single } from '../Picture'
import { motionButtonFor, taskActionKind, taskEntryStage, type TaskActionKind } from '../stageModel'
import type { StageScreenProps } from '../StageScreen'
import { lastStoppedRun, stageRun, TASK_NAMES, taskActionWords, taskSub, workerLabel } from '../words'
import { TaskAction } from './TaskAction'
import { TaskRecords } from './TaskRecords'
import { opensAfter, TaskStrip, type LaterCard } from './TaskStrip'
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
export function useCharacterTasks(root: string, assetId: string, wanted: boolean): { read: CharacterTasksRead; reload: () => void } {
  const key = `${root}|${assetId}`
  const [held, setHeld] = useState<{ key: string; read: CharacterTasksRead }>({ key, read: { state: 'reading' } })
  const [tries, setTries] = useState(0)
  const seq = useRef(0)
  useEffect(() => {
    if (!wanted) return
    let live = true
    let watching = true
    const read = (): void => {
      const mine = ++seq.current
      void window.aixelStages.readCharacterTasks({ root, assetId }).then(
        (r) => {
          if (!live || mine !== seq.current) return
          if (!r.ok) return setHeld({ key, read: { state: 'failed', error: r.error } })
          watching = r.view.tasks.length > 0
          setHeld({ key, read: { state: 'read', view: r.view } })
        },
        (e: unknown) => {
          if (live && mine === seq.current) setHeld({ key, read: { state: 'failed', error: e instanceof Error ? e.message : String(e) } })
        })
    }
    read()
    const off = window.aixelStages.onStageChanged((stage) => {
      if (watching && stage.assetId === assetId) read()
    })
    return () => {
      live = false
      off()
    }
  }, [root, assetId, key, wanted, tries])
  return { read: held.key === key ? held.read : { state: 'reading' }, reload: () => setTries((n) => n + 1) }
}

interface TaskScreenProps extends StageScreenProps {
  taskId: CharacterTaskId
  view: CharacterTasksView
  reload: () => void
}

/** The run that belongs on a task now: going, or done with a result that waits, in any of its stages. */
function taskRun(task: CharacterTaskView, stages: readonly StageView[], runs: RunView[]): RunView | null {
  return stages.filter(({ def }) => task.stageIds.includes(def.id)).map((stage) => stageRun(stage, runs)).find((r) => r !== null) ?? null
}

/** The newest run of the task's stages, when it ended without a result. */
function taskStopped(task: CharacterTaskView, stages: readonly StageView[], runs: RunView[]): RunView | null {
  const mine = runs.filter((run) => task.stageIds.includes(run.target.stageId) && run.task.kind !== 'check' && run.task.kind !== 'motionDraft')
    .sort((a, b) => b.number - a.number)[0]
  const stage = mine && stages.find(({ def }) => def.id === mine.target.stageId)
  return stage ? lastStoppedRun(stage, runs) : null
}

/**
 * 캐릭터의 세 가지 일. One screen per asset (kept while the stage inside a task changes, so a comparison or a pick
 * stays put); the address keeps the real stage and the todo focus. This screen owns the watching, the message and
 * the reload; the task bodies below only draw and act.
 */
export function CharacterTaskScreen(p: TaskScreenProps): React.JSX.Element {
  const { root, assetId, view, taskId } = p
  const runs = useAssetRuns(root, assetId)
  // A message belongs to the task it was said on.
  const [said, setSaid] = useState<{ taskId: CharacterTaskId; text: string | null }>({ taskId, text: p.note })
  useEffect(() => setSaid({ taskId, text: p.note }), [p.note, taskId])
  const setMessage = (text: string | null): void => setSaid({ taskId, text })
  // 옛 판 열람 and a failed 확정 belong to the task they happened on.
  const [viewing, setViewing] = useState<{ taskId: CharacterTaskId; version: number } | null>(null)
  // Set by the task bodies' 확정 (B6).
  const [saveError] = useState<{ taskId: CharacterTaskId; text: string } | null>(null)
  const [restoreAsked, setRestoreAsked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [picture, setPicture] = useState<{ taskId: CharacterTaskId; label: string; src: string | null } | null>(null)
  const labels = useMemo(() => new Map(view.stages.map((s) => [s.def.id, s.def.label])), [view.stages])
  const task = view.tasks.find(({ id }) => id === taskId) ?? null
  const todos = useCharacterTodos({ root, assetId, current: task?.stageIds ?? null, runs })
  const last = view.tasks.at(-1) ?? null
  const exportStage = view.graph.exportStage ?? '04-touch'
  const exported = view.stages.find(({ def }) => def.id === exportStage)
  const motion = motionButtonFor(view.stages, labels)
  // A task the task screen does not show yet (자세 확인 in 1차) lands on the stage screen: StageScreen routes it.
  const openTask = (next: CharacterTaskView): void => p.onStage(taskEntryStage(next, view.stages))
  const later: LaterCard[] = [
    {
      name: '게임에 보내기',
      sub: exported?.versions.length ? `${exported.versions.at(-1)?.version}판을 보냄` : '아직 안 보냄',
      lockedWhy: exported?.versions.length ? null : last ? opensAfter(last.id) : '확정한 판이 없음',
      // 1차: sending stays on the stage screen of the stage the game gets.
      onOpen: () => p.onClassic?.(exportStage)
    },
    { name: '동작 만들기 · 선택', sub: '지은 동작과 새 동작', lockedWhy: motion.why, onOpen: p.onMotions }
  ]
  const frame = (
    <>
      <TopBar crumbs={[{ label: '라이브러리', onClick: p.onLibrary }, { label: p.assetName }]} root={root} />
      <div className="asset-line">
        <span className="asset-name">{p.assetName}</span>
        <span className="hint">캐릭터 · 픽셀</span>
      </div>
      <TaskStrip tasks={view.tasks} stages={view.stages} runs={runs} current={taskId} onTask={openTask} later={later} />
    </>
  )
  if (!task) return <div className="app task-screen">{frame}<p className="note page">이 일을 읽지 못했습니다.</p></div>

  const viewed = viewing?.taskId === taskId ? viewing.version : null
  const latest = task.versions.at(-1) ?? null
  const shown = (viewed !== null ? task.versions.find(({ representative }) => representative.version === viewed) : null) ?? latest
  const run = taskRun(task, view.stages, runs)
  const stopped = run ? null : taskStopped(task, view.stages, runs)
  const inTask = view.stages.filter(({ def }) => task.stageIds.includes(def.id))
  const failed = saveError?.taskId === taskId ? saveError.text : null
  const kind: TaskActionKind = taskActionKind({
    task, viewing: viewed, run, stopped: stopped !== null, saveError: failed,
    clash: taskId === 'pixel' && !!view.pixel?.clash,
    upstream: inTask.some(({ state }) => state === 'upstream-changed'),
    checksBlock: inTask.some(({ draft, blocked, state }) => draft !== null && blocked > 0 && state !== 'confirmed')
  })
  const words = taskActionWords(kind, {
    task: taskId, latest: latest?.representative.version ?? null, viewing: viewed, confirmWhy: task.confirmWhy, lockedWhy: task.lockedWhy,
    saveError: failed, runWhat: (run ?? stopped) ? `${workerLabel((run ?? stopped)!.worker)} · 실행 ${(run ?? stopped)!.number}${stopped?.failure ? ` · ${stopped.failure.reason}` : ''}` : null
  })
  const restore = async (version: number): Promise<void> => {
    setBusy(true)
    try {
      const r = await window.aixelStages.restoreVersionAsDraft({ root, assetId, taskId }, { version, draftHash: task.draftHash })
      if (!r.ok) return setMessage(r.error)
      setViewing(null)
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
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void restore(viewed)}>보관하고 {viewed}판에서 다시 시작</button>
      <button type="button" className="btn" disabled={busy} onClick={() => setRestoreAsked(false)}>그만두기</button>
    </>
  ) : (
    <>
      <button type="button" className="btn" onClick={() => setViewing(null)}>작업본으로 돌아가기</button>
      <button type="button" className="btn" onClick={() => setRestoreAsked(true)}>이 판에서 다시 시작…</button>
    </>
  )) : null
  const shownPicture = picture?.taskId === taskId ? picture
    : { label: shown ? `${TASK_NAMES[taskId]} ${shown.representative.version}판` : '작업본', src: shown?.representative.preview ?? view.stages.find(({ def }) => def.id === task.representativeStageId)?.draft?.preview ?? null }
  return (
    <div className="app task-screen" data-method={view.graph.method}>
      {frame}
      <div className="task-body">
        <main className="task-main">
          <div className="task-head">
            <h1>{TASK_NAMES[taskId]}</h1>
            <span className="hint">{taskSub(task)}</span>
          </div>
          <p className="task-message" role="status">{said.taskId === taskId ? said.text : null}</p>
          <div className="task-picture"><Single src={shownPicture.src} label={shownPicture.label} marks={[]} backdrop="dark" paint={null} /></div>
          <TaskRecords task={task} stages={view.stages} labels={labels} shown={shown} viewing={viewed}
            onView={(stageId, version, src) => setPicture({ taskId, src, label: `${labels.get(stageId) ?? stageId} ${version === null ? '작업본' : `${version}판`}` })}
            onViewVersion={(version) => {
              setPicture(null)
              setRestoreAsked(false)
              setViewing(version === null ? null : { taskId, version })
            }} />
        </main>
        <aside className="task-side">
          <TaskAction chip={words.chip} title={words.title} text={words.text}>{buttons}</TaskAction>
          <CharacterTodos todos={todos} runs={runs} hereTitle="이 일에서 할 일" doneWords="이 일에서 할 일은 끝났습니다." onOpen={p.onTodo} />
          <InnerStages task={task} labels={labels} onClassic={p.onClassic} />
        </aside>
      </div>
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
          <button key={id} type="button" className="btn" onClick={() => onClassic(id)}>{labels.get(id) ?? id} 단계 화면</button>
        ))}
      </div>
    </details>
  )
}
