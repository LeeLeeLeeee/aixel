import type { PointerEvent as ReactPointerEvent } from 'react'

/** Follows a press over the whole window, so what was pressed may be drawn again meanwhile. Escape gives it up. */
export function followDrag(event: ReactPointerEvent, move: (dx: number, dy: number, event: PointerEvent) => void, done: (kept: boolean, event?: PointerEvent) => void): void {
  const { clientX, clientY, pointerId } = event
  const stop = new AbortController()
  const end = (kept: boolean, last?: PointerEvent): void => {
    stop.abort()
    done(kept, last)
  }
  const on = { signal: stop.signal }
  window.addEventListener('pointermove', (e) => { if (e.pointerId === pointerId) move(e.clientX - clientX, e.clientY - clientY, e) }, on)
  window.addEventListener('pointerup', (e) => { if (e.pointerId === pointerId) end(true, e) }, on)
  window.addEventListener('pointercancel', (e) => { if (e.pointerId === pointerId) end(false) }, on)
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    end(false)
  }, { ...on, capture: true })
}
