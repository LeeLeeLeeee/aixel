import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { goalWords, mapWords, stepGroupNames, stepWords } from '../../stage/words'
import type { CharacterNavigation, WorkspaceCommand } from '../contract'
import { TodoBar } from './TodoBar'

export function StepMap({ asset, onAdd, map, todo, goal, goalOpen, toggleGoal, ...bar }: Required<Pick<CharacterNavigation, 'map' | 'todo'>> & {
  asset?: CharacterNavigation['asset']
  onAdd: (step: string) => void
  goal?: CharacterNavigation['goal']
  goalOpen: boolean
  toggleGoal: () => void
  state: string
  detail?: string
  next: WorkspaceCommand | null
  showBlock: () => void
}): React.JSX.Element {
  const goalButton = useRef<HTMLButtonElement>(null)
  const active = useRef<HTMLButtonElement>(null)
  const [notice, setNotice] = useState<{ text: string } | null>(null)
  useLayoutEffect(() => {
    if (todo.keyboardTarget.current === todo.current) active.current?.focus({ preventScroll: true })
    todo.keyboardTarget.current = null
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    setNotice(null)
  }, [todo.current, todo.keyboardTarget])
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 3000)
    return () => window.clearTimeout(timer)
  }, [notice])
  const current = map.find((s) => s.id === todo.current)!
  const [expanded, setExpanded] = useState(false)
  const main = map.filter(s => s === current || s.running || s.needsChoice || s.stale || s.blocked
    || (s.status === '추천' && !s.lockedWhy)
    || s.status === '지금' || s.status === '끝' || s.status === '필요' || s.version || s.need
    || (goal?.value === 'move' && (s.id === 'new' || s.kind === 'directions')))
  const steps = expanded ? map : main
  const explain = (text: string) => setNotice({ text })
  return <>
    <nav className="ws-map" aria-label={mapWords.map}>
      <div className="ws-map-steps">
        {Object.entries(stepGroupNames).filter(([group]) => steps.some(s => s.group === group)).map(([group, title]) => (
          <div className="ws-tabs" key={group} role="group" aria-label={title}>
            <span className="ws-group-label">{title}</span>
            {steps.filter((s) => s.group === group).map((step) => {
              const name = step.name ?? stepWords[step.kind][0]
              const graph = asset?.view.graph
              const canAdd = step.add && graph && (step.kind === 'directions' || (step.kind === 'blocks' ? graph.mannequinAddable : graph.partRigAddable))
              const info = asset?.game.info
              const warning = step.kind === 'design' && (info?.profile?.changed || info?.palette)
              const bundle = step.kind === 'send' ? info?.exported?.exportVersion ?? step.version : undefined
              const newerBundle = step.kind === 'send' && !!info?.exported?.newer?.length
              const word = bundle ? `끝 · ${bundle}번째 묶음` : canAdd ? step.status + ' · ' + mapWords.add : step.need ? step.need : step.version && step.kind !== 'blocks' && step.kind !== 'joints' ? step.status + ' · ' + step.version + '판' : step.status
              return <button key={step.id} ref={current === step ? active : null} type="button" className="ws-tab" data-tab={step.id}
                disabled={step.status === '해당 없음'} data-locked={!canAdd && !!step.lockedWhy} data-status={step.status} aria-current={current === step ? 'step' : undefined}
                onClick={(event) => {
                  if (canAdd) return onAdd(step.id)
                  if (step.lockedWhy) return explain(name + ' · ' + step.lockedWhy)
                  if (current === step) return
                  todo.keyboardTarget.current = event.detail === 0 ? step.id : null
                  step.open?.()
                }}>
                <span className="ws-tab-name">{name}</span>
                <span className="ws-tab-word">{step.running && <span className="ws-spin">↻</span>}{word}</span>
                {(step.stale || warning || newerBundle) && <span className="ws-dot" role="img" aria-label={warning ? mapWords.sourceChanged : step.needsChoice ? mapWords.choose : mapWords.stale} />}
              </button>
            })}
          </div>
        ))}
      </div>
      {main.length < map.length && <button type="button" className="ws-menu-btn" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? '단계 접기' : '모든 단계 보기'}</button>}
      {goal && <div className="ws-goal ws-menu-wrap" data-ws-menu onKeyDown={(e) => {
        if (e.key === 'Escape') goalButton.current?.focus()
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        e.preventDefault()
        if (!goalOpen) return toggleGoal()
        e.currentTarget.querySelector<HTMLButtonElement>('[role=menuitemradio]:not(:focus)')?.focus()
      }}>
        <span>{goalWords.title}</span>
        <button type="button" ref={goalButton} className="ws-menu-btn" aria-haspopup="menu" aria-expanded={goalOpen}
          aria-label={goalWords.title + ' ' + goalWords[goal.value].label} onClick={toggleGoal}>
          {goalWords[goal.value].label} <span aria-hidden="true">▾</span>
        </button>
        {goalOpen && <div className="ws-menu" role="menu" aria-label={goalWords.title}>
          <div className="ws-menu-head">{goalWords.title}</div>
          {(['stand', 'move'] as const).map((value) => (
            <button key={value} className="ws-menu-item" type="button" role="menuitemradio" aria-checked={value === goal.value}
              autoFocus={value === goal.value} onClick={() => {
                toggleGoal()
                goalButton.current?.focus()
                void goal.set(value).catch((error) => explain(error instanceof Error ? error.message : String(error)))
              }}>
              <span className="ws-menu-check" aria-hidden="true">{value === goal.value ? '✓' : ''}</span>
              <span>{goalWords[value].label}</span><span className="ws-key">{goalWords[value].hint}</span>
            </button>
          ))}
          <div className="ws-menu-note">{goalWords.note}</div>
        </div>}
      </div>}
    </nav>
    <TodoBar {...bar} {...todo} step={current} base={map.find((s) => s.kind === 'touch')?.version} notice={notice?.text} explain={explain} />
  </>
}
