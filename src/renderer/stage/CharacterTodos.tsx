import { useEffect, useState } from 'react'
import type { CharacterTodo, CharacterTodosView } from '../../shared/characterTodos'
import type { RunView } from '../../shared/runs'
import { RunLoginHelp, runAccountText, runLoginText } from '../common/RunLoginHelp'
import { useFocusCount } from '../useFocus'
import './characterTodos.css'

const STATUS = { block: '막힘', decision: '판단 대기', notice: '알림' } as const
const ORDER = { block: 0, decision: 1, notice: 2 } as const
const EMPTY: CharacterTodosView = { rows: [], stageLabels: {}, poseReviewRuns: [] }

function stoppedRuns(runs: RunView[], view: CharacterTodosView): CharacterTodo[] {
  const seen = new Set<string>()
  return runs.flatMap((run): CharacterTodo[] => {
    const { stageId } = run.target
    const stage = view.stageLabels[stageId]
    if (!stage) return []
    const task = run.task
    const job = task.kind === 'stage' ? task.rig?.job : undefined
    const key = `${stageId}:${job ?? (task.kind === 'redo' ? 'stage' : task.kind)}`
    if (seen.has(key)) return []
    seen.add(key)
    if (run.state !== 'failed' || run.worker.type !== 'cli' || view.poseReviewRuns.includes(run.runId)) return []
    const login = runLoginText(run)
    const action = task.kind === 'check' ? '그림 검토' : job === 'draw-short' ? '새 모양 그리기' : task.kind === 'redo' ? '다시 요청' : 'AI 실행'
    return [{
      id: run.runId, stageId, stage, status: 'block', focus: { kind: 'status' }, runId: run.runId,
      problem: [`${action} 중 멈췄습니다.`, run.failure?.reason, run.failure?.detail].filter(Boolean).join(' '),
      remedy: login || `${runAccountText(run)} 원인을 확인한 뒤 다시 하기`
    }]
  })
}

export function CharacterTodos({ root, assetId, runs, onOpen, revision }: {
  root: string
  assetId: string
  runs: RunView[]
  onOpen: (todo: CharacterTodo) => void
  revision?: number
}): React.JSX.Element {
  const [view, setView] = useState<CharacterTodosView>(EMPTY)
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(true)
  const focus = useFocusCount()
  const [changed, setChanged] = useState(0)
  const runChange = runs.filter(({ state }) => state !== 'queued' && state !== 'running')
    .map(({ runId, state, decision }) => `${runId}:${state}:${decision}`).join('/')
  useEffect(() => window.aixelStages.onCharacterTodosChanged((target) => {
    if (target.assetId === assetId) setChanged((current) => current + 1)
  }), [assetId])
  useEffect(() => {
    let live = true
    void window.aixelStages.characterTodos({ root, assetId }).then((answer) => {
      if (!live) return
      setView(answer)
      setError(false)
      setLoading(false)
    }, () => {
      if (!live) return
      setError(true)
      setLoading(false)
    })
    return () => { live = false }
  }, [root, assetId, focus, changed, revision, runChange])
  const byRun = new Map(runs.map((run) => [run.runId, run]))
  const rows = [
    ...view.rows.filter((row) => !row.runId ||
      runs.find(({ target, task }) => target.stageId === row.stageId && task.kind === 'stage' && !task.rig)?.runId === row.runId),
    ...stoppedRuns(runs, view)
  ].sort((a, b) => ORDER[a.status] - ORDER[b.status])

  return (
    <section className="character-todos" aria-label="할 일">
      <h2>할 일</h2>
      <div className="character-todos-scroll">
        {error ? <p role="status">할 일을 읽지 못했습니다.</p> : null}
        {rows.length ? (
          <ul className="character-todos-list">
            {rows.map((row) => {
              const run = row.status === 'block' && row.runId ? byRun.get(row.runId) : undefined
              return (
                <li key={row.id}>
                  <button className="character-todo" type="button" onClick={() => onOpen(row)}>
                    <span className="character-todo-context">{STATUS[row.status]} · {row.stage}{row.cut ? ` · 컷 ${row.cut}` : ''}</span>
                    <span>{row.problem}</span>
                    <span className="character-todo-remedy">{row.remedy}</span>
                  </button>
                  {run ? <RunLoginHelp run={run} actionsOnly /> : null}
                </li>
              )
            })}
          </ul>
        ) : !error ? <p role="status">{loading ? '할 일을 읽는 중입니다…' : '남은 할 일이 없습니다.'}</p> : null}
      </div>
    </section>
  )
}
