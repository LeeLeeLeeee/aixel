/** W125 「+ 동작」: the motions this character can start from, drawn on its own model. A press picks one and opens its sheet. */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { MotionDoc } from '../../../shared/mannequinMotion'
import type { PoseSession } from '../../../shared/motionPose'
import type { Direction } from '../../../shared/rig'
import { MotionCard, type SheetModel } from '../../mannequin/MotionSheet'

export interface PickCard {
  key: string
  group: string
  name: string
  words: string
  /** Null: the blank motion. */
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
  useEffect(() => { list.current?.querySelector('[data-open="true"]')?.scrollIntoView({ block: 'start' }) }, [open])
  const groups = [...new Set(cards.map(({ group }) => group))]
  return <div ref={list} className="mb-main mb-picker" aria-label="동작 고르기">
    <p className="mb-note" role="status">{error || note}</p>
    {groups.map((group) => <section key={group} aria-label={group}>
      <h2>{group}</h2>
      {cards.filter((card) => card.group === group).map((card) => <MotionCard key={card.key} id={card.key} name={card.name} words={card.problem ?? card.words}
        motion={card.problem ? null : card.motion} open={card.key === open} disabled={!!card.problem} onPick={() => onPick(card.key)} tools={card.tools}
        root={root} model={plans && model} plans={plans ?? []} look={LOOK} zoom={1} direction={direction} onDirection={setDirection} actions={action} />)}
    </section>)}
  </div>
}
