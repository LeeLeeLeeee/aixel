import { useEffect, useRef, useState } from 'react'
import type { StepGroup, StepKind, StepStatus } from '../../shared/characterSteps'
import type { CharacterGoal } from '../../shared/characterTasks'
import { RunChoiceFields, RunPopover, type useRunChoice } from '../common/RunChoice'
import { goalWords, stepGroupNames, stepWords } from '../stage/words'
import './newCharacter.css'

export function NewCharacterHeader({ goal, portrait, onGoal, standing, busy, blocked, pick, requests, batchSize, onCancel, onMake }: {
  portrait: boolean
  goal: CharacterGoal
  onGoal: (goal: CharacterGoal) => void
  standing: boolean
  busy: boolean
  blocked: boolean
  pick: ReturnType<typeof useRunChoice>
  batchSize: number | null
  requests: number | null
  onCancel: () => void
  onMake: () => void
}): React.JSX.Element {
  const model = goal === 'move' ? '추천' : '선택'
  const groups: [StepGroup, [StepKind, StepStatus | null][]][] = [
    ['drawing', [['design', '필요'], ['features', '추천'], ['improve', '추천'], ['pixelize', '필요'], ['touch', '필요']]],
    ['body', [['blocks', model], ['joints', model], ['pose', '선택']]],
    ['motions', [['stand', standing ? '필요' : '해당 없음'], ['new', null]]],
    ['other', [['directions', '선택']]],
    ['game', [['send', '필요'], ['import', '필요']]]
  ]
  const [notice, setNotice] = useState('')
  const primary = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3000)
    return () => window.clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    const enter = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.repeat || event.isComposing || event.defaultPrevented) return
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input, textarea, select'))) return
      if (document.querySelector('dialog[open], [role="dialog"]:not([hidden]), :popover-open, [role="menu"], [aria-modal="true"]')) return
      event.preventDefault()
      primary.current?.click()
    }
    window.addEventListener('keydown', enter)
    return () => window.removeEventListener('keydown', enter)
  }, [])

  const action = requests === null ? '에셋 만들기' : '시안 요청'
  return <>
    <nav className="ws-map s01-map" aria-label="단계 지도">
      <div className="ws-map-steps">
        {groups.filter(([group]) => !portrait || group === 'drawing').map(([group, steps]) => <div className="ws-tabs" role="group" aria-label={stepGroupNames[group]} key={group}>
          <span className="ws-group-label">{stepGroupNames[group]}</span>
          {steps.map(([kind, status]) => {
            const reason = status === '해당 없음' ? '팔 벌리기로 시작할 때만 서 있기 한 컷이 필요합니다.' : '캐릭터를 만든 뒤 단계를 열 수 있습니다.'
            return <button type="button" key={kind} className="ws-tab" data-tab={kind} data-status={status} data-locked="true"
              title={reason} onClick={() => setNotice(`${stepWords[kind][0]} · ${reason}`)}>
              <span className="ws-tab-name">{stepWords[kind][0]}</span>
              <span className="ws-tab-word">{status}</span>
            </button>
          })}
        </div>)}
      </div>
      {!portrait && <label className="ws-goal"><span>목표</span>
        <select className="input" aria-label={goalWords.title} disabled={busy} value={goal} onChange={(e) => onGoal(e.target.value === 'move' ? 'move' : 'stand')}>
          <option value="move">{goalWords.move.label}</option>
          <option value="stand">{goalWords.stand.label}</option>
        </select>
      </label>}
    </nav>
    <section className="ws-todo" aria-label="지금 할 일">
      <div className="ws-todo-text">
        <div><strong>새 캐릭터</strong><span role="status">{notice || (portrait ? '미리 보기에서 그릴 범위와 얼굴을 정하세요.' : requests === null ? '시작할 그림의 자세를 그대로 씁니다.' : '움직일 부분이 잘 보이도록 초기 자세를 정하세요.')}</span></div>
        <div className="ws-todo-done">끝 · <b>{action}</b>{requests !== null && ` · AI 요청 ${requests}회`}</div>
      </div>
      <button type="button" className="btn" disabled={busy} onClick={onCancel}>그만두기</button>
      <span className="run-split" id="new-ai">
        <button type="button" ref={primary} className="ws-next" aria-describedby="new-asset-why" disabled={blocked || busy} onClick={onMake}>
          {busy ? '만드는 중…' : requests === null ? action : batchSize === null ? '시안 요청 · AI' : `${batchSize}개 만들기 · AI`}
        </button>
        {requests !== null && <RunPopover label="AI와 모델 고르기" className="ws-next" arrow>
          <RunChoiceFields pick={pick} toolLabel="시안을 그릴 AI" toolId="new-tool" />
          {pick.why && <p className="hint hint-warn">{pick.why}</p>}
        </RunPopover>}
      </span>
    </section>
  </>
}
