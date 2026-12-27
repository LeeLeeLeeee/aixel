/** W125 「+ 동작」: the motions this character can start from, drawn on its own model. A press picks one and opens its sheet. */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { AssetViewpoint } from '../../../shared/mannequin'
import { VIEW_LABELS } from '../../library/direct/viewpoint'
import type { MotionDoc } from '../../../shared/mannequinMotion'
import type { PoseSession } from '../../../shared/motionPose'
import type { Direction } from '../../../shared/rig'
import { MotionCard, MotionSheets, type SheetModel } from '../../mannequin/MotionSheet'

export interface PickCard {
  key: string
  group: string
  name: string
  words: string
  /** Blank and sketch actions have no viewpoints and do not count as motions. */
  viewpoints?: AssetViewpoint[]
  motion: MotionDoc | null
  problem?: string
  tools?: React.ReactNode
}

const LOOK = { joints: false, floor: false }

export function MotionPick({ root, session, cards, open, note, action, onPick }: {
  root: string
  session: PoseSession
  cards: readonly PickCard[]
  open: string
  note: string
  /** What can be done with the open motion. */
  action: React.ReactNode
  onPick: (key: string) => void
}): React.JSX.Element {
  const [plans, setPlans] = useState<readonly unknown[] | null>(null)
  const [error, setError] = useState('')
  const [other, setOther] = useState(false)
  const others = cards.filter(card => card.viewpoints?.length && !card.viewpoints.includes(session.camera))
  const othersOnly = other && others.length > 0
  const current = cards.filter(card => !card.viewpoints?.length || card.viewpoints.includes(session.camera))
  const visible = othersOnly ? others : current
  const [direction, setDirection] = useState<Direction>(session.directions[0].dir)
  useEffect(() => {
    let active = true
    void window.aixelMannequinLibrary.bodies(root).then((result) => {
      if (!active) return
      if (result.ok) setPlans(result.value.documents)
      else setError(`몸 틀 읽기 실패 · ${result.error}`)
    })
    return () => { active = false }
  }, [root])
  // What the pictures are drawn with: another held arm alone does not draw them all again.
  const model = useMemo((): SheetModel => ({ session }), [session.fit, session.directions, session.copies])
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { list.current?.querySelector('.mb-pick[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' }) }, [open])
  const chosen = cards.find(({ key }) => key === open)
  const groups = [...new Set(visible.map(({ group }) => group))]
  return <div ref={list} className="mb-main mb-picker" aria-label="동작 고르기">
    <div className="mb-choices">
    <div className="mb-views" role="group" aria-label="시점으로 보기">
      <button type="button" className="filter-chip" aria-pressed={!othersOnly} onClick={() => setOther(false)}>{VIEW_LABELS[session.camera]} <b>{current.filter(c => c.viewpoints).length}</b></button>
      <button type="button" className="filter-chip" aria-pressed={othersOnly} disabled={!others.length} onClick={() => setOther(true)}>다른 시점 <b>{others.length}</b></button>
    </div>
    <p className="mb-note" role="status">{error || note}</p>
    {groups.map((group) => <section key={group} aria-label={group}>
      <h2>{group}</h2>
      {visible.filter((card) => card.group === group).map((card) => <MotionCard key={card.key} id={card.key} name={card.name} words={card.problem ?? card.words}
        viewpoints={othersOnly || !card.viewpoints?.length ? card.viewpoints : undefined}
        motion={card.problem ? null : card.motion} open={false} picked={card.key === open} disabled={!!card.problem} onPick={() => onPick(card.key)} tools={card.tools}
        root={root} model={plans && model} plans={plans ?? []} look={LOOK} zoom={1} direction={direction} onDirection={setDirection} actions={null} />)}
    </section>)}
    </div>
    {chosen ? <section className="mb-chosen" aria-label={chosen.name}>
      <div className="mb-tools"><strong>{chosen.name}</strong><span role="group" aria-label={`${chosen.name} 바꾸기`}>{action}</span></div>
      {chosen.motion && !chosen.problem && plans ? <MotionSheets key={chosen.key} root={root} model={model} plans={plans} motion={chosen.motion} look={LOOK} zoom={1}
        direction={direction} onDirection={setDirection} /> : null}
    </section> : null}
  </div>
}
