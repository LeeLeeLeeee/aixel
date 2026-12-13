import { useEffect, useMemo, useRef, useState } from 'react'
import type { CharacterTaskId, CharacterTasksView, CharacterTaskView } from '../../../shared/characterTasks'
import { TopBar, useAssetRuns } from '../../common/TopBar'
import { motionButtonFor, taskEntryStage } from '../stageModel'
import type { StageScreenProps } from '../StageScreen'
import { TASK_NAMES, taskSub } from '../words'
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
  const labels = useMemo(() => new Map(view.stages.map((s) => [s.def.id, s.def.label])), [view.stages])
  const task = view.tasks.find(({ id }) => id === taskId) ?? null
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
  return (
    <div className="app task-screen" data-method={view.graph.method}>
      <TopBar crumbs={[{ label: '라이브러리', onClick: p.onLibrary }, { label: p.assetName }]} root={root} />
      <div className="asset-line">
        <span className="asset-name">{p.assetName}</span>
        <span className="hint">캐릭터 · 픽셀</span>
      </div>
      <TaskStrip tasks={view.tasks} stages={view.stages} runs={runs} current={taskId} onTask={openTask} later={later} />
      <div className="task-body">
        <main className="task-main">
          <div className="task-head">
            <h1>{TASK_NAMES[taskId]}</h1>
            <span className="hint">{task ? taskSub(task) : ''}</span>
          </div>
          <p className="task-message" role="status">{said.taskId === taskId ? said.text : null}</p>
        </main>
        <aside className="task-side">
          {task ? <InnerStages task={task} labels={labels} onClassic={p.onClassic} /> : null}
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
