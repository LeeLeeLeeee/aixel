import { useEffect, useRef, useState } from 'react'
import { mapWords, stepGroupNames, stepWords } from '../../stage/words'
import type { CharacterNavigation, WorkspaceCommand } from '../contract'
import { TodoBar } from './TodoBar'

export function StepMap({ map, todo, ...bar }: Required<Pick<CharacterNavigation, 'map' | 'todo'>> & {
  state: string
  detail?: string
  next: WorkspaceCommand | null
  showBlock: () => void
}): React.JSX.Element {
  const active = useRef<HTMLButtonElement>(null)
  useEffect(() => { active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [todo.current])
  const [notice, setNotice] = useState<{ text: string } | null>(null)
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 3000)
    return () => window.clearTimeout(timer)
  }, [notice])
  const current = map.find((s) => s.id === todo.current)!
  const explain = (text: string) => setNotice({ text })
  return <>
    <nav className="ws-map" aria-label={mapWords.map}>
      {Object.entries(stepGroupNames).map(([group, title]) => (
        <div className="ws-tabs" key={group} role="group" aria-label={title}>
          <span className="ws-group-label">{title}</span>
          {map.filter((s) => s.group === group).map((step) => {
            const name = step.name ?? stepWords[step.kind][0]
            const word = step.add ? step.status + ' · ' + mapWords.add : step.version ? step.status + ' · ' + step.version + '판' : step.status
            return <button key={step.id} ref={current === step ? active : null} type="button" className="ws-tab" data-tab={step.id}
              data-locked={!!step.lockedWhy} data-status={step.status} aria-current={current === step ? 'step' : undefined}
              onClick={() => {
                if (step.lockedWhy) return explain(name + ' · ' + step.lockedWhy)
                if (current !== step) step.open?.()
              }}>
              <span className="ws-tab-name">{name}</span>
              <span className="ws-tab-word">{step.running && <span className="ws-spin">↻</span>}{word}</span>
              {step.stale && <span className="ws-dot" role="img" aria-label={mapWords.stale} />}
            </button>
          })}
        </div>
      ))}
    </nav>
    <TodoBar {...bar} {...todo} step={current} base={map.find((s) => s.kind === 'touch')?.version} notice={notice?.text} explain={explain} />
  </>
}
