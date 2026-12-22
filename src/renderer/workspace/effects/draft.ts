import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

/** What a drag or a held arrow key shows before it is saved. Only the parts that read it draw again. */
export interface Draft<T> {
  read(): T | null
  subscribe(listener: () => void): () => void
  /** Where a drag starts: what is on screen, or null while another save is running. */
  from(saved: T): T | null
  show(next: T): void
  /** Let go: one save, so one 되돌리기. */
  drop(reason: string): void
  cancel(): void
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

export function useDraft<T>(busy: boolean, save: (next: T, reason: string) => void): Draft<T> {
  const env = useRef({ busy, save })
  env.current = { busy, save }
  const [draft] = useState(() => {
    let value: T | null = null
    let base: T | null = null
    let start: T | null = null
    let holding = false
    let waiting: string | null = null
    const listeners = new Set<() => void>()
    const set = (next: T | null): void => {
      if (value === next) return
      value = next
      for (const listener of listeners) listener()
    }
    const write = (next: T, reason: string): void => {
      base = next
      // The save marks the screen busy on its next render; until then a second drop has to wait too.
      env.current.busy = true
      env.current.save(next, reason)
    }
    return {
      read: () => value,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      from(saved: T): T | null {
        if (value === null && env.current.busy) return null
        if (value === null) base = saved
        start = value ?? saved
        return start
      },
      show(next: T): void { holding = true; set(next) },
      drop(reason: string): void {
        holding = false
        if (value === null) return
        if (same(value, base)) { if (!env.current.busy) set(null); return }
        if (env.current.busy) waiting = reason
        else write(value, reason)
      },
      cancel(): void {
        holding = false
        set(env.current.busy ? start : null)
      },
      /** The running save ended: write what waited for it, or go back to the saved picture. */
      settle(): void {
        const reason = waiting
        waiting = null
        if (reason !== null && value !== null) write(value, reason)
        else if (!holding) set(null)
      }
    }
  })
  useEffect(() => { if (!busy) draft.settle() }, [busy, draft])
  return draft
}

export const useShown = <T,>(draft: Draft<T>, saved: T): T => useSyncExternalStore(draft.subscribe, draft.read) ?? saved

/** 문서 초안의 한 부분만 보고 고치는 초안. 레이어 이펙트 안의 값 레이어에 값 이펙트의 손잡이를 그대로 씁니다. */
export function partOf<T, P>(draft: Draft<T>, saved: T, get: (whole: T) => P | null, put: (whole: T, part: P) => T, name: string): Draft<P> {
  return {
    read: () => { const whole = draft.read(); return whole === null ? null : get(whole) },
    subscribe: draft.subscribe,
    from: () => { const whole = draft.from(saved); return whole === null ? null : get(whole) },
    show: (part) => draft.show(put(draft.read() ?? saved, part)),
    drop: (reason) => draft.drop(`${name} ${reason}`),
    cancel: draft.cancel
  }
}
