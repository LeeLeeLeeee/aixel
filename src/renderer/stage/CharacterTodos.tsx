import { useEffect, useState } from 'react'
import { PALETTE_MATCH_TODO_GROUP, type CharacterTodo, type CharacterTodosView } from '../../shared/characterTodos'
import { isMotionStage } from '../../shared/motions'
import { todoRows } from './todoRows'
import type { RunView } from '../../shared/runs'
import { RunLoginHelp } from '../common/RunLoginHelp'
import { useFocusCount } from '../useFocus'
import './characterTodos.css'

const EMPTY: CharacterTodosView = { rows: [], stageLabels: {}, changedAt: {}, poseReviewRuns: [] }

/** U2 (12): rows of one kind on one stage, shown as one group with one button. */
interface TodoGroup {
  key: string
  kind: 'must' | 'waivable' | 'notice'
  /** M20 (7): a group of the open stage or motion; the others fold under one line. */
  here: boolean
  label: string
  rows: CharacterTodo[]
}

function groupRows(rows: CharacterTodo[], current: string | readonly string[] | null): TodoGroup[] {
  const here = new Set(typeof current === 'string' ? [current] : current ?? [])
  const groups = new Map<string, TodoGroup>()
  for (const row of rows) {
    const kind = row.status === 'block' || row.status === 'decision' ? 'must' : row.status
    const key = `${row.stageId}|${kind}|${row.group?.key ?? row.id}`
    const group = groups.get(key)
    if (group) group.rows.push(row)
    else groups.set(key, { key, kind, here: here.has(row.stageId), label: row.group?.label ?? row.problem, rows: [row] })
  }
  return [...groups.values()]
}

const cutNumbers = (rows: CharacterTodo[]): number[] =>
  [...new Set(rows.flatMap(({ cut }) => (cut ?? '').split(/,\s*/).map(Number).filter((n) => Number.isInteger(n) && n > 0)))].sort((a, b) => a - b)

/** 「1–6」 for a run of three cuts or more, else 「3, 5」. */
export function cutsText(cuts: number[]): string {
  if (cuts.length > 2 && cuts[cuts.length - 1] - cuts[0] === cuts.length - 1) return `${cuts[0]}–${cuts[cuts.length - 1]}`
  return cuts.join(', ')
}

/** The button that opens a group: the first row's remedy, named from its first cut when the group spans cuts. */
function groupAction({ rows }: TodoGroup): string {
  const cuts = cutNumbers(rows)
  return cuts.length > 1 && rows.every(({ cut }) => cut && !cut.includes(',')) ? `컷 ${cuts[0]}부터 ${rows[0].remedy}` : rows[0].remedy
}

export function useCharacterTodos({ root, assetId, current, runs, revision, enabled = true }: {
  root: string
  assetId: string
  /** The open stage or motion: its rows come first, in status order. */
  current: string | readonly string[] | null
  runs: RunView[]
  revision?: number
  enabled?: boolean
}): { groups: TodoGroup[]; error: boolean; loading: boolean } {
  const [view, setView] = useState<CharacterTodosView>(EMPTY)
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(true)
  const focus = useFocusCount()
  const [changed, setChanged] = useState(0)
  const runChange = runs.filter(({ state }) => state !== 'queued' && state !== 'running')
    .map(({ runId, state, decision }) => `${runId}:${state}:${decision}`).join('/')
  useEffect(() => {
    if (!enabled) return
    return window.aixelStages.onCharacterTodosChanged((target) => {
      if (target.assetId === assetId) setChanged((current) => current + 1)
    })
  }, [assetId, enabled])
  useEffect(() => {
    if (!enabled) return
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
  }, [root, assetId, focus, changed, revision, runChange, enabled])
  return { groups: enabled ? groupRows(todoRows(view, runs, current), current) : [], error, loading }
}

export function CharacterTodos({ todos, runs, onOpen, onOpenMotion, onLook, canOpen, about, next, nextPrimary = false, hereTitle, doneWords = '이 단계에서 할 일은 끝났습니다.' }: {
  todos: ReturnType<typeof useCharacterTodos>
  runs: RunView[]
  onOpen: (todo: CharacterTodo) => void
  onOpenMotion?: (stageId: string) => void
  canOpen?: (todo: CharacterTodo) => boolean
  /** The stage screen: 「칸 (x, y) 보기」 points at a check's cell on the picture there, without opening the editor. */
  onLook?: (todo: CharacterTodo) => void
  /** W66 U17: what the open stage is for and what to look at before going on, said first. */
  about?: string | null
  /** U2 (3, 27, 30): what to press now on the open stage or motion, above the groups. */
  next?: React.ReactNode
  /** The next action holds the screen's orange button: the groups' buttons stay plain. */
  nextPrimary?: boolean
  /** What the list says when nothing is left; 동작 고르기 has no step of its own to be finished. */
  doneWords?: string
  hereTitle?: string
}): React.JSX.Element {
  const { groups, error, loading } = todos
  const [otherOpen, setOtherOpen] = useState(false)
  const byRun = new Map(runs.map((run) => [run.runId, run]))
  const here = groups.filter((group) => group.here)
  const listedMotion = (group: TodoGroup): boolean => !!onOpenMotion && !group.here && isMotionStage(group.rows[0].stageId)
  const built = groups.filter(listedMotion)
  const other = groups.filter((group) => !group.here && !listedMotion(group))

  const show = (item: TodoGroup, index: number, lead: boolean, onLook?: (todo: CharacterTodo) => void): React.JSX.Element => {
    const { key, kind, label, rows } = item
    const openMotion = listedMotion(item) ? onOpenMotion : undefined
    const first = rows[0]
    const palette = first.group?.key === PALETTE_MATCH_TODO_GROUP
    const cuts = cutNumbers(rows)
    // W65: under 「다른 동작과 단계에 밀린 일」 the title starts with the motion or stage, so a folded row says whose it is.
    const title = lead ? label : `${first.stage} · ${label}`
    const sub = [rows.some(({ status }) => status === 'decision') ? '확인 필요' : null, lead ? first.stage : null, cuts.length ? `컷 ${cutsText(cuts)}` : null]
      .filter(Boolean).join(' · ')
    const detail = rows.length === 1 && first.problem !== label ? first.problem : null
    const picks = rows.flatMap((row) => {
      const { focus } = row
      if (onLook && focus.kind === 'check' && focus.checkKey && focus.cell) return [{ row, text: `칸 (${focus.cell.x}, ${focus.cell.y}) 보기`, look: true }]
      // A row whose words go on from the group's name (꺾여서 다시 그릴 부위 · 왼 위팔) is named by the rest; others by their cut.
      if (rows.length > 1 && row.problem.startsWith(`${label} · `)) return [{ row, text: row.problem.slice(label.length + 3), look: false }]
      return rows.length > 1 && row.cut ? [{ row, text: `컷 ${row.cut}`, look: false }] : []
    })
    const run = first.status === 'block' && first.runId ? byRun.get(first.runId) : undefined
    const body = palette ? (
      <ul className="todo-palette-pairs">
        {rows.map((row) => {
          const { focus } = row
          const cell = focus.kind === 'check' ? focus.cell : undefined
          return <li key={row.id}>
            <p>{row.problem}</p>
            <div className="todo-picks">
              {focus.kind === 'check' && cell ? <button type="button" className="btn btn-sm"
                onClick={() => onLook ? onLook(row) : onOpen({ ...row, focus: { ...focus, editor: false } })}>
                칸 ({cell.x}, {cell.y}) 보기
              </button> : null}
              <button type="button" className="btn btn-sm" disabled={canOpen?.(row) === false}
                onClick={() => onOpen(row)}>{row.remedy}</button>
            </div>
          </li>
        })}
      </ul>
    ) : (
      <>
        {detail ? <p className="todo-group-detail">{detail}</p> : null}
        {rows.length === 1 && first.detail ? <details className="todo-raw"><summary>자세히</summary><p>{first.detail}</p></details> : null}
        {picks.length ? (
          <div className="todo-picks">
            {picks.map(({ row, text, look: point }) => (
              <button key={row.id} type="button" className="btn btn-sm" disabled={!point && canOpen?.(row) === false}
                onClick={() => (point && onLook ? onLook(row) : onOpen(row))}>{text}</button>
            ))}
          </div>
        ) : null}
        <div>
          <button type="button" className={lead && kind === 'must' && index === 0 && !nextPrimary ? 'btn btn-sm todo-go' : 'btn btn-sm'}
            disabled={canOpen?.(first) === false} onClick={() => onOpen(first)}>{groupAction(item)}</button>
        </div>
        {run ? <RunLoginHelp run={run} actionsOnly /> : null}
      </>
    )
    const motionButton = openMotion ? <button type="button" className="btn"
      onClick={() => openMotion(first.stageId)}>동작 열기</button> : null
    if (kind !== 'notice') return (
      <li key={key} className="todo-group">
        <p className="todo-group-title">{title}</p>
        <p className="hint">{sub}</p>
        {motionButton}
        {body}
      </li>
    )
    return (
      <li key={key} className="todo-group">
        <details>
          <summary>
            <span className="todo-group-title">{title}{palette ? ` · 많이 바뀐 색 ${rows.length}쌍` : rows.length > 1 ? ` · ${rows.length}곳` : ''}</span>
            <span className="btn btn-sm todo-fold" aria-hidden="true" />
          </summary>
          <p className="hint">{sub}</p>
          {motionButton}
          {body}
        </details>
      </li>
    )
  }

  /** The must and look lists of some groups; only the open stage's or motion's first must group takes the orange button. */
  const lists = (items: TodoGroup[], lead: boolean): React.JSX.Element => {
    const must = items.filter(({ kind }) => kind === 'must')
    const waivable = items.filter(({ kind }) => kind === 'waivable')
    const look = items.filter(({ kind }) => kind === 'notice')
    const mustCuts = new Set(must.flatMap(({ rows }) => rows.flatMap((row) => cutNumbers([row]).map((cut) => `${row.stageId}:${cut}`))))
    const lookCount = look.reduce((sum, { rows }) => sum + rows.length, 0)
    // 「칸 보기」 points at the picture on this screen, so only the open stage's rows have it.
    const pointer = lead ? onLook : undefined
    return (
      <>
        {must.length ? (
          <>
            <p className="todo-heading"><span className="chip chip-mine">확정 전에 꼭 고칠 것 {must.length}묶음{mustCuts.size ? ` · ${mustCuts.size}컷에 걸침` : ''}</span></p>
            <ul className="character-todos-list">{must.map((group, index) => show(group, index, lead, pointer))}</ul>
            {must.some(({ rows }) => rows.length > 1) ? <p className="hint">작은 컷 버튼은 그 컷 하나를 엽니다. 묶음 아래 버튼은 묶음의 첫 컷부터 엽니다.</p> : null}
            {must.some(({ rows }) => rows.some(({ focus }) => focus.kind === 'check' && focus.checkKey && focus.cell)) && pointer
              ? <p className="hint">칸 버튼을 누르면 왼쪽 그림과 아래 「고른 곳 확대」에서 그 칸을 가리킵니다. 편집기는 열리지 않습니다.</p> : null}
          </>
        ) : null}
        {waivable.length ? (
          <>
            <p className="todo-heading"><span className="chip chip-wait">고치거나 지적을 남기고 확정할 것 {waivable.length}묶음</span></p>
            <ul className="character-todos-list">{waivable.map((group, index) => show(group, index, lead, pointer))}</ul>
          </>
        ) : null}
        {look.length ? (
          <>
            <p className="todo-heading"><span className="chip chip-wait">확정해도 되지만 보면 좋은 것 {lookCount}개</span></p>
            <ul className="character-todos-list">{look.map((group, index) => show(group, index, lead, pointer))}</ul>
          </>
        ) : null}
      </>
    )
  }

  return (
    <section className="character-todos" aria-label="할 일">
      <h2>할 일</h2>
      <div className="character-todos-scroll">
        {about ? <p className="hint todo-about">{about}</p> : null}
        {next ? <div className="todo-next">{next}</div> : null}
        {error ? <p role="status">할 일을 읽지 못했습니다.</p> : null}
        {hereTitle && here.length ? <h3 className="todo-heading">{hereTitle}</h3> : null}
        {lists(here, true)}
        {built.length ? <><h3 className="todo-heading">지어 둔 동작에서 고칠 것</h3>{lists(built, false)}</> : null}
        {other.length ? (
          <details className="todo-other" open={otherOpen} onToggle={(event) => setOtherOpen(event.currentTarget.open)}>
            <summary>다른 동작과 단계에 밀린 일 {other.length}묶음 · {otherOpen ? '접기' : '보기'}</summary>
            {lists(other, false)}
          </details>
        ) : null}
        {!groups.length && !next && !error ? <p role="status">{loading ? '할 일을 읽는 중입니다…' : doneWords}</p> : null}
      </div>
    </section>
  )
}
