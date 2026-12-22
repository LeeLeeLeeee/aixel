import { useEffect, useMemo, useRef, useState } from 'react'
import type { KindFinish } from '../../../shared/kinds'

/** What a workspace needs to write finish values one after another. Each write answers whether it went in. */
export interface FinishWrites {
  /** Nothing can be changed here (no draft, a run owns the values): input is not taken. */
  locked: boolean
  /** Something short is being written: input is taken, and waits. */
  busy: boolean
  undoable: boolean
  save: (finish: KindFinish) => Promise<boolean>
  undo: () => Promise<boolean>
  /** Everything taken so far is written (the values can be checked). */
  settled: () => void
}

export type FinishStep = { from: unknown; to: unknown; relative: boolean } | 'undo'

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** What changed between `from` and `to`, put on `onto`. `relative` (arrow keys): numbers move by as much, not to the same place. */
export function rebase(from: unknown, to: unknown, onto: unknown, relative: boolean): unknown {
  if (same(from, to)) return onto
  if (relative && typeof from === 'number' && typeof to === 'number' && typeof onto === 'number') return onto + to - from
  if (!isRecord(from) || !isRecord(to) || !isRecord(onto)) return to
  const next = { ...onto }
  for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
    if (same(from[key], to[key])) continue
    if (to[key] === undefined) delete next[key]
    else next[key] = rebase(from[key], to[key], onto[key], relative)
  }
  return next
}

/** Adds a change behind the first `sent` steps. Arrow keys not sent yet go in as one step, so a held key is one save. */
export function withChange(steps: FinishStep[], sent: number, change: Exclude<FinishStep, 'undo'>): FinishStep[] {
  const last = steps.length > sent ? steps[steps.length - 1] : undefined
  if (!last || last === 'undo' || !last.relative || !change.relative) return [...steps, change]
  return [...steps.slice(0, -1), { ...change, from: last.from }]
}

/** Undo takes back a change that is still waiting; otherwise it waits its turn. */
export function withUndo(steps: FinishStep[], sent: number): FinishStep[] {
  const last = steps.length > sent ? steps[steps.length - 1] : undefined
  return last && last !== 'undo' ? steps.slice(0, -1) : [...steps, 'undo']
}

/**
 * Finish values changed on the picture, faster than they are written: every change shows at once and is saved after the
 * one before it, on the draft that one left. A refused save drops the ones behind it.
 */
export function useFinishQueue<T extends KindFinish>(saved: T, writes: FinishWrites | null): {
  value: T
  locked: boolean
  undoWhy: string | null
  /** `from`: what the change is measured from, when it must hold even if the shown value (an undo still waiting) has it. */
  change: (next: T, relative?: boolean, from?: T) => void
  undo: () => void
} {
  const [steps, setSteps] = useState<FinishStep[]>([])
  const sending = useRef(false)
  const written = useRef(false)
  const locked = !writes || writes.locked
  const onto = (step: FinishStep, value: T): T => step === 'undo' ? value : rebase(step.from, step.to, value, step.relative) as T
  const now = steps.reduce((value, step) => onto(step, value), saved)
  // The same object while the values are the same, so a drag goes on over a save that answers under it.
  const value = useMemo(() => now, [JSON.stringify(now)])

  useEffect(() => {
    if (!writes || writes.locked || writes.busy || sending.current) return
    if (!steps.length) {
      if (!written.current) return
      written.current = false
      return writes.settled()
    }
    const step = steps[0]
    const next = onto(step, saved)
    if (step === 'undo' ? !writes.undoable : same(next, saved)) return setSteps((list) => list.slice(1))
    sending.current = true
    if (step !== 'undo') setSteps((list) => [{ from: saved, to: next, relative: false }, ...list.slice(1)])
    void (step === 'undo' ? writes.undo() : writes.save(next)).catch(() => false).then((ok) => {
      sending.current = false
      if (ok) written.current = true
      setSteps((list) => ok ? list.slice(1) : [])
    })
  })

  const sent = (): number => sending.current ? 1 : 0
  return {
    value, locked,
    undoWhy: locked ? '작업본 없음' : steps.length || writes.undoable ? null : '되돌릴 저장 없음',
    change: (next, relative = false, from = value) => {
      if (!locked && !same(next, from)) setSteps((list) => withChange(list, sent(), { from, to: next, relative }))
    },
    undo: () => { if (!locked) setSteps((list) => withUndo(list, sent())) }
  }
}
