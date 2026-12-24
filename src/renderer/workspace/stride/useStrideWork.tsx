import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { MotionStrides, MotionView } from '../../../shared/motions'
import type { StageTarget } from '../../../shared/stages'
import { slips, SLIP_LIMIT, strideCycle } from '../../../shared/stride'
import type { TimelineRow } from '../timeline/types'

/** The distances under the hand: only the ground, the 발 밀림 row and the sum follow a drag, not the whole screen. */
export interface StrideHand {
  get: () => number[] | null
  set: (strides: number[] | null) => void
  listen: (heard: () => void) => () => void
}

export interface StrideWork {
  view: MotionStrides
  hand: StrideHand
  /** Each cut's picture and time, in order. */
  cuts: { src: string; ms: number }[]
  on: boolean
  toggle: () => void
  /** Why the handles do not move now. */
  lockedWhy: string | null
  /** null: back to what the app read. */
  save: (strides: number[] | null) => void
}

function newHand(): StrideHand {
  let held: number[] | null = null
  const heard = new Set<() => void>()
  return {
    get: () => held,
    set: (strides) => { held = strides; for (const tell of heard) tell() },
    listen: (tell) => { heard.add(tell); return () => { heard.delete(tell) } }
  }
}

/** The distances shown now: those under the hand, else the saved or measured ones. */
export const useStrides = ({ view, hand }: Pick<StrideWork, 'view' | 'hand'>): number[] | null => useSyncExternalStore(hand.listen, hand.get) ?? view.strides

/** 발 맞추기 of the open motion. The last reading stays while the motion is read again, so the ground does not blink. */
export function useStrideWork({ target, motion, lockedWhy, onView, onError }: {
  target: StageTarget | null
  motion: MotionView | null
  lockedWhy: string | null
  onView: (view: MotionView) => void
  onError: (error: unknown) => void
}): StrideWork | null {
  const [on, setOn] = useState(false)
  const [last, setLast] = useState<MotionView | null>(null)
  if (motion && motion !== last) setLast(motion)
  const shown = motion ?? (last?.stageId === target?.stageId ? last : null)
  const stageId = target?.stageId
  const hand = useMemo(newHand, [stageId])
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const now = useRef(stageId)
  useEffect(() => { now.current = stageId }, [stageId])
  if (!target || !shown?.strides) return null
  const { strides: view, frames } = shown
  const save = (strides: number[] | null): void => {
    if (strides && view.strides && strides.every((value, i) => value === view.strides![i])) return hand.set(null)
    const held = hand.get()
    const cuts = strides && Object.fromEntries(view.frameIds.map((id, i) => [id, strides[i]]))
    queue.current = queue.current.then(async () => {
      try {
        const saved = await window.aixelMotions.saveStrides(target, view.documentHash, cuts)
        if (now.current === target.stageId) onView(saved)
      } catch (error) {
        if (now.current === target.stageId) onError(error)
      }
      // A later drag keeps its own values.
      if (hand.get() === held) hand.set(null)
    })
  }
  return {
    view, hand, on, toggle: () => setOn(!on), save, cuts: frames.map(({ preview, durationMs }) => ({ src: preview, ms: durationMs })),
    lockedWhy: lockedWhy ?? (motion ? null : '그림 읽는 중')
  }
}

function Slip({ work, at }: { work: StrideWork; at: number }): React.JSX.Element {
  const strides = useStrides(work)
  const { steps, feet } = work.view
  const slip = strides ? slips(strides, steps).at(at - 1) ?? null : null
  if (slip === null) return <span className="st-none">{feet.every((cut) => !Object.keys(cut).length) ? '못 잼' : Object.keys(feet[at]).length ? '디딤' : '공중'}</span>
  return <span className={Math.abs(slip) > SLIP_LIMIT ? 'st-bad' : 'st-good'}>{slip ? `${Math.abs(slip)}px ${slip < 0 ? '뒤로' : '앞으로'}` : '0px'}</span>
}

export const slipRow = (work: StrideWork): TimelineRow =>
  ({ id: 'slip', name: '발 밀림', cells: Object.fromEntries(work.view.frameIds.map((id, i) => [id, <Slip work={work} at={i} />])) })

/** Beside 「게임에 보내기」: what goes along with the picture. */
export function SendStride({ work }: { work: StrideWork }): React.JSX.Element | null {
  const strides = useStrides(work)
  return strides && <span className="st-send">함께 보낼 거리 <b>한 바퀴 {Math.round(strideCycle(strides))}px</b></span>
}
