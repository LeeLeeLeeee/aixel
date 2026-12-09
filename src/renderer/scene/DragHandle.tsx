import { useRef, type ComponentPropsWithoutRef, type PointerEvent } from 'react'

type DragUpdate = (dx: number, dy: number, commit: boolean, keyboard: boolean) => void
type Props = Omit<ComponentPropsWithoutRef<'button'>, 'onClick'> & {
  start: (element: HTMLButtonElement) => DragUpdate | null
  cancel?: () => void
  keyboardStep?: number
}

export function DragHandle({ start, cancel, keyboardStep = 1, children, ...props }: Props): React.JSX.Element {
  const drag = useRef<{ id: number; x: number; y: number; update: DragUpdate; cancel?: () => void } | null>(null)
  function finish(event: PointerEvent<HTMLButtonElement>, cancelled: boolean) {
    const active = drag.current
    if (!active || active.id !== event.pointerId) return
    drag.current = null
    if (cancelled) active.cancel?.()
    else active.update(event.clientX - active.x, event.clientY - active.y, true, false)
  }
  return <button type="button" {...props}
    onPointerDown={(event) => {
      if (event.button !== 0 || !event.isPrimary || drag.current) return
      const update = start(event.currentTarget)
      if (!update) return
      event.stopPropagation()
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, update, cancel }
      event.currentTarget.setPointerCapture(event.pointerId)
    }}
    onPointerMove={(event) => {
      const active = drag.current
      if (active?.id === event.pointerId) active.update(event.clientX - active.x, event.clientY - active.y, false, false)
    }}
    onPointerUp={(event) => finish(event, false)}
    onPointerCancel={(event) => finish(event, true)}
    onLostPointerCapture={(event) => finish(event, true)}
    onKeyDown={(event) => {
      if (event.key === 'Escape' && drag.current) {
        const { id, cancel: restore } = drag.current
        drag.current = null
        if (event.currentTarget.hasPointerCapture(id)) event.currentTarget.releasePointerCapture(id)
        restore?.()
        return
      }
      if (drag.current) return
      const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
      const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
      if (!dx && !dy) return
      event.preventDefault()
      start(event.currentTarget)?.(dx * keyboardStep, dy * keyboardStep, true, true)
    }}>{children}</button>
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}
