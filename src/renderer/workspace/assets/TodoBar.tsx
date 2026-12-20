import { MANNEQUIN_STAGE } from '../../../shared/mannequin'
import { useEffect, useState } from 'react'
import type { RunView } from '../../../shared/runs'
import { RunButton } from '../../common/RunChoice'
import { RunLoginButton } from '../../common/RunLoginHelp'
import { aiRun, generationWarning, usualTime, waitText } from '../runWaitWords'
import type { CharacterStep } from '../../../shared/characterSteps'
import { mapWords, stepWords } from '../../stage/words'
import type { CharacterNavigation, WorkspaceCommand } from '../contract'

function RunClock({ run, history }: { run: RunView; history: RunView[] }): React.JSX.Element {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const usual = usualTime(history, run.task.kind, run.target.stageId)
  return <>{waitText(run, now)}{usual && ` / ${usual}`}</>
}

export function TodoBar(p: NonNullable<CharacterNavigation['todo']> & {
  step: CharacterStep
  base?: number
  state: string
  detail?: string
  next: WorkspaceCommand | null
  notice?: string
  explain: (text: string) => void
  showBlock: () => void
}): React.JSX.Element {
  const { step, next, run, history = [] } = p
  const [name, why, done] = stepWords[step.kind]
  const waiting = (p.running ?? step.running) || next?.id === 'stop'
  const live = run && aiRun(run) && (run.state === 'running' || run.state === 'queued')
  const violation = generationWarning(run)
  const warning = violation ?? p.notice ?? (step.needsChoice ? mapWords.choose : step.stale ? mapWords.stale : null)
  const blocked = !next?.pending && next?.disabledWhy
  const secondary = waiting && next?.id === 'stop' ? [next] : p.secondary
  const click = (): void => {
    if (!blocked) return next?.run()
    p.explain(blocked)
    p.showBlock()
  }
  const task = next?.aiTask
  const usual = task && usualTime(history, task, run?.target.stageId ?? (next.id === 'fit' || task === 'blocks' ? MANNEQUIN_STAGE : 'motion'))
  return <section className="ws-todo" aria-label={mapWords.todo}>
    <div className="ws-todo-text">
      <div><strong>{p.name ?? step.name ?? name}</strong>
        <span className={warning ? 'ws-todo-warn' : undefined} aria-live="polite">
          {violation && <span aria-hidden="true">● </span>}{warning ?? (waiting ? mapWords.wait : step.status === '끝' && next && !blocked
            ? <><b>{mapWords.recommend(next.label)}</b> — {why}</> : why)}
        </span>
      </div>
      <div className="ws-todo-done"><b>{mapWords.done}</b> {done}{step.kind === 'blocks' && p.base && ' · ' + mapWords.base(p.base)}</div>
    </div>
    <span className="ws-state" data-tone={warning ? 'warn' : blocked && !waiting ? 'block' : undefined} role="status" title={p.detail ?? p.state}>
      {live ? <RunClock key={run.runId} run={run} history={history} /> : p.state}
    </span>
    <RunLoginButton run={run} />
    {secondary?.map((cmd) => <button key={cmd.id} type="button" className="ws-btn" disabled={!!cmd.disabledWhy}
      title={cmd.disabledWhy ?? undefined} onClick={cmd.run}>{cmd.id === 'stop' ? mapWords.stop : cmd.label}</button>)}
    {(!waiting || next?.id === 'back') && next && (next.ai
      ? <RunButton pick={next.ai} blocked={!!blocked} disabled={next.pending} title={next.pending ? next.disabledWhy ?? undefined : undefined}
          className={blocked ? 'ws-next ws-blocked' : 'ws-next'} onClick={click}
          usual={usual} generations={task === 'check' || task === 'motionPlan' || task === 'blocks' || next.id === 'fit' ? 0 : next.generations}
          label={blocked ? mapWords.blocked : next.label} />
      : <button type="button" disabled={next.pending} title={next.pending ? next.disabledWhy ?? undefined : undefined}
          className={blocked ? 'ws-next ws-blocked' : 'ws-next'} onClick={click}>{blocked ? mapWords.blocked : next.label}</button>)}
  </section>
}
