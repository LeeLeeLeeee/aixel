import { useEffect, useRef, useState } from 'react'

const TEXT = 'input:not([type="checkbox"]):not([type="file"]), textarea'

/**
 * 새 에셋 화면의 되돌리기. 값을 바꾸기 직전에 `remember`를 부릅니다. 끌기 한 번과 누르기 한 번이 한 단계이고, 한 칸에 이어서 적은
 * 글자는 한 단계로 묶습니다. 글 칸 안의 ⌘Z는 그 칸의 되돌리기를 씁니다.
 */
export function useHistory<S extends object>({ now, restore, enabled }: { now: S; restore: (state: S) => void; enabled: boolean }) {
  const past = useRef<S[]>([])
  const next = useRef<S[]>([])
  const typing = useRef<Element | null>(null)
  const latest = useRef({ now, restore, enabled })
  latest.current = { now, restore, enabled }
  const [, redraw] = useState(0)

  const remember = (): void => {
    const field = document.activeElement?.matches(TEXT) ? document.activeElement : null
    if (field && field === typing.current) return
    typing.current = field
    past.current = [...past.current.slice(-99), latest.current.now]
    next.current = []
    redraw((n) => n + 1)
  }
  const step = (from: { current: S[] }, to: { current: S[] }): void => {
    const { now: current, restore: put, enabled: on } = latest.current
    if (!on) return
    typing.current = null
    let state = from.current.pop()
    // 같은 단추를 다시 누른 것처럼 달라진 것이 없는 단계는 건너뜁니다.
    while (state && JSON.stringify(state) === JSON.stringify(current)) state = from.current.pop()
    if (state) {
      to.current.push(current)
      put(state)
    }
    redraw((n) => n + 1)
  }
  const undo = (): void => step(past, next)
  const redo = (): void => step(next, past)
  const keys = useRef({ undo, redo })
  keys.current = { undo, redo }
  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (!latest.current.enabled || event.key.toLowerCase() !== 'z' || !(event.metaKey || event.ctrlKey) || event.defaultPrevented) return
      if (event.target instanceof Element && event.target.matches(TEXT)) return
      if (document.querySelector('dialog[open]')) return
      event.preventDefault()
      if (event.shiftKey) keys.current.redo()
      else keys.current.undo()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  return {
    remember, undo, redo, canUndo: past.current.length > 0, canRedo: next.current.length > 0,
    forget: (): void => {
      past.current = []
      next.current = []
      typing.current = null
    }
  }
}
