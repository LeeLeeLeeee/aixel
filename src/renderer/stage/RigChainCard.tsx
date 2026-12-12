// W60l (audit-w60k 상 1): 「뒤 단계 이어서 다시 만들기」 in 「할 일」 of 손질, 모형, 관절 and 부위.
import { useEffect, useState } from 'react'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import type { RigChainChoice, RigChainResult, RigChainStage } from '../../shared/rigChain'
import { NextAction } from './NextAction'
import { useFocusCount } from '../useFocus'

/** The stages the chain may make again, and the screens that offer it. */
export const RIG_CHAIN_SCREENS = new Set<string>(['04-touch', MANNEQUIN_STAGE, '05-joints', '06-parts'])

const NAMES: Record<RigChainStage, string> = { [MANNEQUIN_STAGE]: '모형', '05-joints': '관절', '06-parts': '부위' }

/** Which of 모형, 관절, 부위 are behind the newest 손질; read again whenever `key` (the stage's state) moves. */
export function useRigChainBehind(root: string, assetId: string, wanted: boolean, key: string): RigChainStage[] {
  const [behind, setBehind] = useState<RigChainStage[]>([])
  const focus = useFocusCount()
  useEffect(() => {
    if (!wanted) { setBehind([]); return }
    let live = true
    void window.aixelStages.rigChainBehind({ root, assetId }).then((ids) => { if (live) setBehind(ids) }, () => { if (live) setBehind([]) })
    return () => { live = false }
  }, [root, assetId, wanted, key, focus])
  return behind
}

export function RigChainCard({ root, assetId, behind, busy, setBusy, onStage }: {
  root: string
  assetId: string
  behind: RigChainStage[]
  busy: boolean
  setBusy: (busy: boolean) => void
  /** Opens the stage the chain ended on, with its message. */
  onStage: (stageId: string, note?: string) => void
}): React.JSX.Element {
  const [asked, setAsked] = useState<Extract<RigChainResult, { kind: 'ask' }> | null>(null)
  const [choices, setChoices] = useState<Partial<Record<'05-joints' | '06-parts', RigChainChoice>>>({})
  const [error, setError] = useState<string | null>(null)
  const names = behind.map((id) => NAMES[id])
  const run = async (more: typeof choices): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const r = await window.aixelStages.runRigChain({ root, assetId, choices: more })
      if (!r.ok) return setError(r.error)
      const { result } = r
      if (result.kind === 'ask') {
        setChoices(more)
        return setAsked(result)
      }
      setAsked(null)
      onStage(result.stageId, result.message)
    } finally {
      setBusy(false)
    }
  }
  if (asked) {
    const answer = (choice: RigChainChoice) => void run({ ...choices, [asked.stageId]: choice })
    return (
      <NextAction title={`${NAMES[asked.stageId]} 단계에서 멈췄습니다`} text={asked.text}>
        <div className="todo-next-buttons">
          <button type="button" className="btn-primary" disabled={busy} onClick={() => answer('keep')}>{asked.keep}</button>
          <button type="button" className="btn" disabled={busy} onClick={() => answer('fresh')}>{asked.fresh}</button>
        </div>
        {error ? <p className="hint hint-warn" role="alert">{error}</p> : null}
      </NextAction>
    )
  }
  return (
    <NextAction title="뒤 단계를 새 손질 판으로 이어서 만들 차례입니다"
      text={`${names.join(', ')} 단계가 옛 손질 판으로 만들어져 있습니다. 누르면 앱이 ${behind.includes(MANNEQUIN_STAGE) ? '맞춰 둔 모형을 새 그림에 옮겨 확정하고, ' : ''}관절과 부위를 스크립트로 다시 만듭니다. 관절까지 확정하고, 부위는 보고 확정하면 됩니다. 손으로 고친 단계가 있으면 그 단계에서 멈춰 묻습니다.`}>
      <div className="todo-next-buttons">
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void run({})}>{busy ? '이어서 만드는 중…' : '뒤 단계 이어서 다시 만들기'}</button>
      </div>
      {error ? <p className="hint hint-warn" role="alert">{error}</p> : null}
    </NextAction>
  )
}
