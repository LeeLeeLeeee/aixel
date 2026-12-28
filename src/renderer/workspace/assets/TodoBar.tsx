import { MANNEQUIN_STAGE } from '../../../shared/mannequin'
import { useEffect, useId, useState } from 'react'
import type { RunView } from '../../../shared/runs'
import { RunButton, RunPopover } from '../../common/RunChoice'
import { RunLoginButton } from '../../common/RunLoginHelp'
import { aiRun, runGenerationWarning, usualTime, waitText, waitWords } from '../runWaitWords'
import type { CharacterStep } from '../../../shared/characterSteps'
import { mapWords, stepWords, wholeMotionDone } from '../../stage/words'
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
  const aiOptionsId = useId()
  const [name, stepWhy, stepDone] = next?.id === 'open-pose'
    ? [stepWords[step.kind][0], 'AI 호출 없이 캐릭터의 자세를 직접 편집합니다.', next.label]
    : step.whole ? [stepWords.motion[0], stepWords.motion[1], wholeMotionDone] : stepWords[step.kind]
  const [why, done] = [p.why ?? stepWhy, p.done ?? stepDone]
  const finish = done + (step.kind === 'blocks' && p.base ? ' · ' + mapWords.base(p.base) : '')
  const waiting = (p.running ?? step.running) || next?.id === 'stop'
  const live = run && aiRun(run) && (run.state === 'running' || run.state === 'queued')
  const generation = runGenerationWarning(run)
  const violation = generation?.violation
  const warning = generation?.text ?? p.notice ?? (step.needsChoice ? mapWords.choose : step.stale ? mapWords.stale : null)
  const blocked = !next?.pending && next?.disabledWhy
  const secondary = waiting && next?.id === 'stop' ? [next] : p.secondary
  const click = (): void => {
    if (!blocked) return next?.run()
    p.explain(blocked)
    p.showBlock()
  }
  const task = next?.aiTask
  const usual = task && usualTime(history, task, run?.target.stageId ?? (next.id === 'fit' || task === 'blocks' ? MANNEQUIN_STAGE : 'motion'))
  const options = (cmd: WorkspaceCommand, primary: boolean, run: () => void, reason?: string | null): React.JSX.Element => {
    const className = primary ? reason ? 'ws-next ws-blocked' : 'ws-next' : 'ws-btn'
    const id = aiOptionsId + encodeURIComponent(cmd.id)
    return <span key={cmd.id} className="run-split">
      <button type="button" className={className} disabled={primary ? cmd.pending : !!cmd.disabledWhy}
        title={cmd.disabledWhy ?? undefined} popoverTarget={cmd.openAiOptions && !reason ? id : undefined}
        onClick={cmd.openAiOptions && !reason ? undefined : run}>
        {primary && reason ? mapWords.blocked : waitWords.button(cmd.label)}
      </button>
      <RunPopover popoverId={id} label={`${cmd.label} · ${waitWords.choose}`} className="ws-btn" arrow>{cmd.aiOptions}</RunPopover>
    </span>
  }
  return <section className="ws-todo" aria-label={mapWords.todo}>
    <div className="ws-todo-text">
      <strong>{p.name ?? step.name ?? name}</strong>
      <span title={`${why} · ${mapWords.done} ${finish}`} className={warning ? 'ws-todo-warn' : undefined} aria-live="polite">
        {violation && <span aria-hidden="true">● </span>}{warning ?? (waiting ? mapWords.wait : p.recommendation
          ? <><b>{mapWords.recommend(p.recommendation.label)}</b> — {p.recommendation.reason}</> : step.status === '끝' && next && !blocked
          ? <b>{mapWords.recommend(next.label)}</b> : next?.id === 'open-pose' ? why : `${mapWords.done} ${finish}`)}
      </span>
    </div>
    <span className="ws-state" data-tone={warning ? 'warn' : blocked && !waiting ? 'block' : undefined} role="status" title={p.detail ?? p.state}>
      {live ? <RunClock key={run.runId} run={run} history={history} /> : p.state}
    </span>
    <RunLoginButton run={run} />
    {waiting ? null : p.along}
    {secondary?.map((cmd) => cmd.aiOptions ? options(cmd, false, cmd.run) : <button key={cmd.id} type="button" className="ws-btn" disabled={!!cmd.disabledWhy}
      title={cmd.disabledWhy ?? cmd.title} onClick={cmd.run}>{cmd.id === 'stop' ? mapWords.stop : cmd.label}</button>)}
    {!waiting && next?.reasonField}
    {(!waiting || next?.id === 'back') && next && (next.aiOptions ? options(next, true, click, blocked || null) : next.ai
      ? <RunButton pick={next.ai} blocked={!!blocked} disabled={next.pending} title={next.pending ? next.disabledWhy ?? undefined : undefined}
          className={blocked ? 'ws-next ws-blocked' : 'ws-next'} onClick={click}
          usual={usual} generations={task === 'check' || task === 'motionPlan' || task === 'blocks' || next.id === 'fit' ? 0 : next.generations}
          label={blocked ? mapWords.blocked : next.label} />
      : <button key={next.pressKey} type="button" disabled={next.pending} title={next.pending ? next.disabledWhy ?? undefined : undefined}
          className={blocked ? 'ws-next ws-blocked' : 'ws-next'} onClick={click}>{blocked ? mapWords.blocked : next.label}</button>)}
  </section>
}
