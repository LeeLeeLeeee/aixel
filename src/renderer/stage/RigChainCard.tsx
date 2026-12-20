// W60l (audit-w60k 상 1): 「뒤 단계 이어서 만들기」 in 「할 일」 of 손질, 모형, 관절 and 부위.
import { useEffect, useState } from 'react'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import type { RigChainChoice, RigChainResult, RigChainStage } from '../../shared/rigChain'
import type { StageView } from '../../shared/stages'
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

/**
 * The chain's run and the question it waits on, kept per asset (pendingAsks). The 자세 확인 task uses it for
 * 「유지하며 다시 만들기」; the stage screens through RigChainCard.
 */
export function useRigChain({ root, assetId, busy, setBusy, onStage }: {
  root: string
  assetId: string
  busy: boolean
  setBusy: (busy: boolean) => void
  /** Called with the stage the chain asks about (no note) or ended on (with its message). */
  onStage: (stageId: string, note?: string) => void
}) {
  const key = askKey(root, assetId)
  const [pending, setPending] = useState<Asked | null>(() => pendingAsks.get(key) ?? null)
  const asked = pending?.asked ?? null
  const choices = pending?.choices ?? {}
  const [error, setError] = useState<string | null>(null)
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
        onStage(result.stageId)
        return
      }
      pendingAsks.delete(key)
      setPending(null)
      onStage(result.stageId, result.message)
    } finally {
      setBusy(false)
    }
  }
  // 끝 확인 1: the weapon bone goes on the 관절 draft the chain made, and the person places it on that stage.
  const addWeapon = async (): Promise<void> => {
    const weapon = asked?.weapon
    if (busy || !asked || !weapon) return
    setBusy(true)
    setError(null)
    try {
      const r = await window.aixelStages.setRigWeapon({ root, assetId, stageId: asked.stageId }, { documentHash: weapon.draftHash, add: true })
      if (!r.ok) return setError(r.error)
      pendingAsks.delete(key)
      setPending(null)
      onStage(asked.stageId, '무기 관절 추가됨 · 점 맞추기 → 관절 확정 → 뒤 단계 이어서 만들기')
    } finally {
      setBusy(false)
    }
  }
  return { asked, choices, withoutWeapon: pending?.withoutWeapon, error, run, addWeapon }
}

/** The question the chain waits on (무기, or keep/fresh on a hand-edited stage), or null when none waits. */
export function RigChainQuestion({ chain, stageId, busy, onStage }: {
  chain: ReturnType<typeof useRigChain>
  /** The screen's stage: a question about another stage offers to open it when it has no 「새로」 answer. */
  stageId: string
  busy: boolean
  onStage: (stageId: string) => void
}): React.JSX.Element | null {
  const { asked, choices, error, run, addWeapon } = chain
  const weapon = asked?.weapon
  if (asked && weapon) {
    return (
      <NextAction title={`그림에서 ${weapon.name} 찾지 못함`} text={asked.text}>
        <div className="todo-next-buttons">
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void addWeapon()}>무기 관절 만들기</button>
          <button type="button" className="btn" disabled={busy} onClick={() => void run(choices, true)}>{asked.keep}</button>
        </div>
        {error ? <p className="hint hint-warn" role="alert">{error}</p> : null}
      </NextAction>
    )
  }
  if (!asked) return null
  const answer = (choice: RigChainChoice) => void run({ ...choices, [asked.stageId]: choice })
  return (
    <NextAction title={`${NAMES[asked.stageId]} · 만들기 멈춤`} text={asked.text}>
      <div className="todo-next-buttons">
        <button type="button" className="btn-primary" disabled={busy} onClick={() => answer('keep')}>{asked.keep}</button>
        {asked.fresh ? <button type="button" className="btn" disabled={busy} onClick={() => answer('fresh')}>{asked.fresh}</button>
          : asked.stageId !== stageId ? <button type="button" className="btn" disabled={busy} onClick={() => onStage(asked.stageId)}>{NAMES[asked.stageId]} 단계 열기</button> : null}
      </div>
      {error ? <p className="hint hint-warn" role="alert">{error}</p> : null}
    </NextAction>
  )
}

export function RigChainCard({ root, assetId, stageId, behind, stages, busy, setBusy, onStage }: {
  root: string
  assetId: string
  /** The screen's stage: a question about another stage opens that stage's screen. */
  stageId: string
  behind: RigChainStage[]
  stages: StageView[]
  busy: boolean
  setBusy: (busy: boolean) => void
  /** Opens the stage the chain ended on, with its message. */
  onStage: (stageId: string, note?: string) => void
}): React.JSX.Element {
  const chain = useRigChain({
    root, assetId, busy, setBusy,
    onStage: (id, note) => { if (note !== undefined || id !== stageId) onStage(id, note) }
  })
  const { run, error } = chain
  const question = RigChainQuestion({ chain, stageId, busy, onStage })
  if (question) return question
  const { effects, inputs } = rigChainInfo(behind, stages, assetId)
  return (
    <NextAction title="뒤 단계 다시 만들기" text={effects}>
      {inputs.map((input, index) => <p className="hint" key={behind[index]}>{input}</p>)}
      <div className="todo-next-buttons">
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void run({})}>{busy ? '이어서 만드는 중' : '뒤 단계 이어서 만들기'}</button>
      </div>
      {error ? <p className="hint hint-warn" role="alert">{error}</p> : null}
    </NextAction>
  )
}

export function rigChainInfo(behind: RigChainStage[], stages: StageView[], assetId: string) {
  const inputs = behind.map((id) => {
    const current = stages.find(({ def }) => def.id === id)?.versions.at(-1)
    if (!current) return `${NAMES[id]} 확정 판 없음`
    const used = current.inputs.filter((ref) => ref.assetId === assetId).map((ref) => {
      const stage = stages.find(({ def }) => def.id === ref.stageId)
      if (!stage) return null
      const newest = stage.versions.at(-1)?.version
      const newer = newest && newest > ref.version ? ` → ${newest}판` : ''
      return `${stage.def.label} ${ref.version}판${newer}`
    }).filter(Boolean)
    return used.length ? `${NAMES[id]} ${current.version}판 · 기준 ${used.join(', ')}` : `${NAMES[id]} ${current.version}판 · 다시 만들기`
  })
  const auto = behind.filter((id) => id !== '06-parts').map((id) => NAMES[id])
  const effects = [
    auto.length ? `${auto.join('·')} 자동 확정` : null,
    '부위 확인 후 확정',
    '손수정이 있으면 선택'
  ].filter(Boolean).join(' · ')
  return { effects, inputs }
}
