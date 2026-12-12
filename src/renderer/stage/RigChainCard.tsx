// W60l (audit-w60k 상 1): 「뒤 단계 이어서 다시 만들기」 in 「할 일」 of 손질, 모형, 관절 and 부위.
import { useEffect, useState } from 'react'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import type { RigChainChoice, RigChainResult, RigChainStage } from '../../shared/rigChain'
import { NextAction } from './NextAction'
import { useFocusCount } from '../useFocus'
import { wordJosa } from '../../shared/korean'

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

type Asked = { asked: Extract<RigChainResult, { kind: 'ask' }>; choices: Partial<Record<'05-joints' | '06-parts', RigChainChoice>>; withoutWeapon?: boolean }

/**
 * 리뷰 5: the question the chain is waiting on, by asset. It outlives the card: answering 모형 moves the 모형 screen on
 * (its card goes), so the question is kept here and shown on the screen of the stage it is about.
 */
const pendingAsks = new Map<string, Asked>()
const askKey = (root: string, assetId: string): string => `${root}\n${assetId}`

/** The stage the chain asked about and is still waiting on, for `nextStep` (`rigChainAsked`). */
export function rigChainAsked(root: string, assetId: string): string | null {
  return pendingAsks.get(askKey(root, assetId))?.asked.stageId ?? null
}

export function RigChainCard({ root, assetId, stageId, behind, busy, setBusy, onStage }: {
  root: string
  assetId: string
  /** The screen's stage: a question about another stage opens that stage's screen. */
  stageId: string
  behind: RigChainStage[]
  busy: boolean
  setBusy: (busy: boolean) => void
  /** Opens the stage the chain ended on, with its message. */
  onStage: (stageId: string, note?: string) => void
}): React.JSX.Element {
  const key = askKey(root, assetId)
  const [pending, setPending] = useState<Asked | null>(() => pendingAsks.get(key) ?? null)
  const asked = pending?.asked ?? null
  const choices = pending?.choices ?? {}
  const [error, setError] = useState<string | null>(null)
  const names = behind.map((id) => NAMES[id])
  const run = async (more: typeof choices, withoutWeapon = pending?.withoutWeapon): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const r = await window.aixelStages.runRigChain({ root, assetId, choices: more, ...(withoutWeapon && { withoutWeapon }) })
      // A failed run keeps the question and the answers so far: trying again keeps what was chosen (리뷰 3).
      if (!r.ok) return setError(r.error)
      const { result } = r
      if (result.kind === 'ask') {
        const next = { asked: result, choices: more, ...(withoutWeapon && { withoutWeapon }) }
        pendingAsks.set(key, next)
        setPending(next)
        if (result.stageId !== stageId) onStage(result.stageId)
        return
      }
      pendingAsks.delete(key)
      setPending(null)
      onStage(result.stageId, result.message)
    } finally {
      setBusy(false)
    }
  }
  const { weapon } = asked ?? {}
  if (asked && weapon) {
    // 끝 확인 1: the weapon bone goes on the 관절 draft the chain made, and the person places it on that stage.
    const addWeapon = async (): Promise<void> => {
      if (busy) return
      setBusy(true)
      setError(null)
      try {
        const r = await window.aixelStages.setRigWeapon({ root, assetId, stageId: asked.stageId }, { documentHash: weapon.draftHash, add: true })
        if (!r.ok) return setError(r.error)
        pendingAsks.delete(key)
        setPending(null)
        onStage(asked.stageId, '무기 뼈를 더했습니다. 아래 「무기」 칸에서 두 점을 끌어 맞춘 뒤 확정하고, 부위는 다시 「뒤 단계 이어서 다시 만들기」로 만듭니다.')
      } finally {
        setBusy(false)
      }
    }
    return (
      <NextAction title={`${weapon.name}${wordJosa(weapon.name, '을', '를')} 찾지 못했습니다`} text={asked.text}>
        <div className="todo-next-buttons">
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void addWeapon()}>무기 더하기</button>
          <button type="button" className="btn" disabled={busy} onClick={() => void run(choices, true)}>{asked.keep}</button>
        </div>
        {error ? <p className="hint hint-warn" role="alert">{error}</p> : null}
      </NextAction>
    )
  }
  if (asked) {
    const answer = (choice: RigChainChoice) => void run({ ...choices, [asked.stageId]: choice })
    return (
      <NextAction title={`${NAMES[asked.stageId]} 단계에서 멈췄습니다`} text={asked.text}>
        <div className="todo-next-buttons">
          <button type="button" className="btn-primary" disabled={busy} onClick={() => answer('keep')}>{asked.keep}</button>
          {asked.fresh ? <button type="button" className="btn" disabled={busy} onClick={() => answer('fresh')}>{asked.fresh}</button>
            : asked.stageId !== stageId ? <button type="button" className="btn" disabled={busy} onClick={() => onStage(asked.stageId)}>{NAMES[asked.stageId]} 단계 열기</button> : null}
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
