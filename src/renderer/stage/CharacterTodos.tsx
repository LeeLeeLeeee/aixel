import { useEffect, useState } from 'react'
import type { CharacterTodo, CharacterTodosView } from '../../shared/characterTodos'
import { todoRows } from './todoRows'
import type { RunView } from '../../shared/runs'
import { RunLoginHelp } from '../common/RunLoginHelp'
import { useFocusCount } from '../useFocus'
import './characterTodos.css'

const STATUS = { block: '막힘', decision: '판단 대기', notice: '알림' } as const
const EMPTY: CharacterTodosView = { rows: [], stageLabels: {}, changedAt: {}, poseReviewRuns: [] }

export function CharacterTodos({ root, assetId, current, runs, onOpen, revision }: {
  root: string
  assetId: string
  /** The open stage or motion: its rows come first, in status order. */
  current: string | null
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
  const rows = todoRows(view, runs, current)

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
