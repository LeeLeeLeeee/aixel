import type { CharacterStep } from '../../../shared/characterSteps'
import { mapWords, stepWords } from '../../stage/words'
import type { CharacterNavigation, WorkspaceCommand } from '../contract'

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
  const { step, next } = p
  const [name, why, done] = stepWords[step.kind]
  const waiting = (p.running ?? step.running) || next?.id === 'stop'
  const warning = p.notice ?? (step.needsChoice ? mapWords.choose : step.stale ? mapWords.stale : null)
  const blocked = next?.disabledWhy
  const secondary = waiting && next?.id === 'stop' ? [next] : p.secondary
  return <section className="ws-todo" aria-label={mapWords.todo}>
    <div className="ws-todo-text">
      <div><strong>{p.name ?? step.name ?? name}</strong>
        <span className={warning ? 'ws-todo-warn' : undefined} aria-live="polite">
          {warning ?? (waiting ? mapWords.wait : step.status === '끝' && next && !blocked
            ? <><b>{mapWords.recommend(next.label)}</b> — {why}</> : why)}
        </span>
      </div>
      <div className="ws-todo-done"><b>{mapWords.done}</b> {done}{step.kind === 'blocks' && p.base && ' · ' + mapWords.base(p.base)}</div>
    </div>
    <span className="ws-state" data-tone={warning ? 'warn' : blocked && !waiting ? 'block' : undefined} role="status" title={p.detail ?? p.state}>{p.state}</span>
    {secondary?.map((cmd) => <button key={cmd.id} type="button" className="ws-btn" disabled={!!cmd.disabledWhy}
      title={cmd.disabledWhy ?? undefined} onClick={cmd.run}>{cmd.id === 'stop' ? mapWords.stop : cmd.label}</button>)}
    {!waiting && next && <button type="button" className={blocked ? 'ws-next ws-blocked' : 'ws-next'}
      onClick={() => {
        if (!blocked) return next.run()
        p.explain(blocked)
        p.showBlock()
      }}>{blocked ? mapWords.blocked : next.label}</button>}
  </section>
}
