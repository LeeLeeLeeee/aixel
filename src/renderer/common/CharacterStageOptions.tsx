import { useEffect, useState } from 'react'
import { BodyPlanThumb } from '../library/BodyPlanThumb'
import type { BodyPlanItem } from '../../shared/mannequinLibrary'
import { DIRECTION_SET_LABELS, type DirectionSetName } from '../../shared/rig'

/** 「방향 그림 더하기」: gives a character asked without directions a direction set, which adds 07 after this stage. */
export function AddDirections(p: {
  root: string; assetId: string; sets: DirectionSetName[]; blocked: { set: DirectionSetName; why: string }[]
  setMessage: (m: string | null) => void; onAdded: () => void
}): React.JSX.Element {
  const [picked, setSet] = useState<DirectionSetName | null>(p.sets[0] ?? null)
  const [adding, setAdding] = useState(false)
  const set = picked !== null && p.sets.includes(picked) ? picked : p.sets[0] ?? null
  // The sets it cannot add stay in words beside the button (the game's view, parts with a quarter view).
  // One reason for several sets (옆모습 캐릭터) is said once.
  const why = [...new Set(p.blocked.map((b) => b.why))]
    .map((reason) => `${p.blocked.filter((b) => b.why === reason).map((b) => DIRECTION_SET_LABELS[b.set]).join(', ')}: ${reason}`).join(' · ')
  const add = async (): Promise<void> => {
    if (set === null) return
    setAdding(true)
    const r = await window.aixelStages.addDirections({ root: p.root, assetId: p.assetId }, set)
    setAdding(false)
    if (!r.ok) return p.setMessage(`방향 그림을 더하지 못했습니다: ${r.error}`)
    p.setMessage(`${DIRECTION_SET_LABELS[set]} 세트를 더했습니다. 방향 그림 단계에서 그립니다.`)
    p.onAdded()
  }
  return (
    <span className="hint">
      {p.sets.length > 1 ? (
        <select className="input input-sm" aria-label="더할 방향 세트" value={set ?? ''} onChange={(e) => setSet(e.target.value as DirectionSetName)}>
          {p.sets.map((name) => <option key={name} value={name}>{DIRECTION_SET_LABELS[name]}</option>)}
        </select>
      ) : null}
      <button type="button" className="btn btn-sm" disabled={adding || set === null} aria-describedby={why ? 'add-directions-why' : undefined} onClick={() => void add()}>
        방향 그림 더하기{p.sets.length > 1 || set === null ? '' : ` · ${DIRECTION_SET_LABELS[set]}`}
      </button>
      {adding ? ' 더하는 중…' : null}
      {why ? <span id="add-directions-why"> {why}</span> : null}
    </span>
  )
}

/** A body the 모형 of a character without a part rig may take: the app's plans and the library's confirmed ones. */
interface ModelBody { value: string; label: string; plan: { id: string; version: number } }

function modelBodies(items: BodyPlanItem[]): ModelBody[] {
  return items.flatMap((item) => item.version !== null && item.confirmed ? [{
    value: `${item.id}@${item.version}`, plan: { id: item.id, version: item.version },
    label: item.builtIn ? item.confirmed.label : `${item.confirmed.label} ${item.version}판 (라이브러리)`
  }] : [])
}

/**
 * 「모형 단계 더하기」: puts the 모형 stage after 04. A character without a part rig picks the 모형's body here;
 * only `meta.bodyPlan` changes, so 04, its motions and its export stay as they are.
 */
export function AddMannequin(p: { root: string; assetId: string; needsBody: boolean; name?: string; onCopy?: (id: string) => void; setMessage: (m: string | null) => void; onAdded: () => void }): React.JSX.Element {
  const [adding, setAdding] = useState(false)
  const [bodies, setBodies] = useState<ModelBody[] | null>(null)
  const [items, setItems] = useState<BodyPlanItem[]>([])
  const [chosen, setChosen] = useState('')
  const [readWhy, setReadWhy] = useState<string | null>(null)
  useEffect(() => {
    if (!p.needsBody) return
    let active = true
    void window.aixelMannequinLibrary.bodies(p.root).then((r) => {
      if (!active) return
      if (!r.ok) return setReadWhy(`몸 틀을 읽지 못했습니다: ${r.error}`)
      const list = modelBodies(r.value.items)
      setBodies(list)
      setItems(r.value.items)
      setChosen((now) => now || (list.find(({ plan }) => plan.id === 'humanoid') ?? list[0])?.value || '')
    })
    return () => { active = false }
  }, [p.root, p.needsBody])
  const copy = async ({ plan }: ModelBody): Promise<void> => {
    const label = `${p.name} 몸`
    // A copy left without 확정 is opened again: the library has no way to remove one.
    const left = items.find((item) => !item.builtIn && item.version === null && !item.problem && item.label === label &&
      item.from?.id === plan.id && item.from.version === plan.version)
    if (left) return p.onCopy?.(left.id)
    setAdding(true)
    const r = await window.aixelMannequinLibrary.startBody(p.root, { plan }, label)
    setAdding(false)
    if (!r.ok) return p.setMessage(r.error)
    p.onCopy?.(r.value)
  }
  const body = bodies?.find(({ value }) => value === chosen) ?? null
  const add = async (): Promise<void> => {
    if (p.needsBody && !body) return
    setAdding(true)
    const r = await window.aixelStages.addMannequin({ root: p.root, assetId: p.assetId }, body?.plan)
    setAdding(false)
    if (!r.ok) return p.setMessage(`모형 단계를 더하지 못했습니다: ${r.error}`)
    p.setMessage(`모형 단계를 더했습니다${body ? ` (몸 틀 ${body.label})` : ''}. 손질 단계 다음 「모형」에서 3D 모형을 그림에 맞춥니다.`)
    p.onAdded()
  }
  return (
    <span className="hint">
      {p.needsBody ? (
        <label>
          몸 틀{' '}
          <select value={chosen} disabled={adding || !bodies} aria-label="모형 몸 틀" onChange={(e) => setChosen(e.target.value)}>
            {bodies ? null : <option value="">{readWhy ? '읽지 못함' : '읽는 중'}</option>}
            {(bodies ?? []).map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>{' '}
        </label>
      ) : null}
      <button type="button" className="btn btn-sm" disabled={adding || (p.needsBody && !body)} onClick={() => void add()}>모형 단계 더하기</button>
      {body && p.onCopy && <span className="ws-body-copy">
        <BodyPlanThumb id={body.plan.id} version={body.plan.version} label={body.label} />
        <button type="button" className="btn btn-sm" disabled={adding} onClick={() => void copy(body)}>이 캐릭터용으로 복사해 고치기</button>
      </span>}
      {adding ? ' 더하는 중…' : null}
      {readWhy ? ` ${readWhy}` : null}
    </span>
  )
}

/**
 * 「부위 리그 더하기」 adds 05 and 06 on the 모형's body for a character drawn without a part rig. Without a
 * 모형 (`custom`), a 직접 구성 rig whose 05 the AI joints, for a body no plan fits (게).
 */
export function AddPartRig(p: { root: string; assetId: string; custom: boolean; setMessage: (m: string | null) => void; onAdded: () => void }): React.JSX.Element {
  const [adding, setAdding] = useState(false)
  const [asking, setAsking] = useState(false)
  const add = async (): Promise<void> => {
    setAsking(false)
    setAdding(true)
    const r = await window.aixelStages.addPartRig({ root: p.root, assetId: p.assetId })
    setAdding(false)
    if (!r.ok) return p.setMessage(`부위 리그를 더하지 못했습니다: ${r.error}`)
    p.setMessage(p.custom
      ? '몸 틀 없이 부위 리그를 더했습니다. 관절 단계에서 AI로 관절을 놓고, 부위 단계를 확정하면 부위 단계에서 이 그림에 맞춘 몸 틀을 만들 수 있습니다. 지금 동작은 손질 그림을 그대로 씁니다.'
      : '부위 리그를 더했습니다. 모형 다음에 관절 단계와 부위 단계가 생겼습니다. 지금 동작은 손질한 그림을 그대로 쓰고, 부위를 확정할 때까지 손질한 그림으로 내보냅니다.')
    p.onAdded()
  }
  // The 직접 구성 rig takes the 모형 button away for good (its body has no plan until 06 makes one): ask first.
  const ask = (): void => {
    setAsking(true)
    p.setMessage('몸 틀 없이 부위 리그를 더하면 「모형 단계 더하기」가 사라지고 되돌릴 수 없습니다. 모형은 관절 단계와 부위 단계를 확정하고 부위 단계에서 몸 틀을 만든 뒤에야 생깁니다. 사람형이나 네발이면 모형 단계를 먼저 더하세요. 게처럼 내장 몸 틀이 맞지 않는 몸에만 씁니다.')
  }
  const back = (): void => {
    setAsking(false)
    p.setMessage(null)
  }
  if (asking) return (
    <span className="hint">
      <button type="button" className="btn btn-sm" onClick={() => void add()}>몸 틀 없이 더하기</button>
      <button type="button" className="btn btn-sm" onClick={back}>그만두기</button>
    </span>
  )
  return (
    <span className="hint">
      <button type="button" className="btn btn-sm" disabled={adding} onClick={() => (p.custom ? ask() : void add())}>{p.custom ? '몸 틀 없이 부위 리그 더하기' : '부위 리그 더하기'}</button>
      {adding ? ' 더하는 중…' : null}
    </span>
  )
}

export function OutlineSetting({ root, assetId, required, byFinish, drawing = false, onSaved, setMessage }: {
  root: string
  assetId: string
  required: boolean
  /** 「마무리」 draws the outline, so the drawn picture's outline checks are off whatever this says. */
  byFinish: boolean
  /** Beside the 정리 picture: says what the value does there. */
  drawing?: boolean
  onSaved: () => void
  setMessage: (text: string) => void
}) {
  const [pending, setPending] = useState<boolean | null>(null)
  useEffect(() => setPending(null), [root, assetId, required])
  const save = async (next: boolean) => {
    setPending(next)
    try {
      const result = await window.aixelStages.setOutline({ root, assetId }, next)
      if (result.ok) return onSaved()
      setMessage(result.error)
    } catch (error) {
      setMessage(String(error))
    }
    setPending(null)
  }
  if (byFinish) return <span className="asset-outline hint">외곽선은 보낼 때 그림</span>
  return <label className="asset-outline">
    <input type="checkbox" aria-label={drawing ? '검은 외곽선 두르기' : '외곽선 필수'} checked={pending ?? required} disabled={pending !== null}
      onChange={(event) => void save(event.currentTarget.checked)} />
    {/* The check box is about the outline check, the menu beside it about drawing one when sending. */}
    <span>{drawing ? '검은 외곽선 두르기 · 다음 정리부터 적용' : `외곽선 검사: ${(pending ?? required) ? '필수' : '선택'}`}</span>
  </label>
}
