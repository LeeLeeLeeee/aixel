import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'

const ARROWS: Partial<Record<string, [number, number]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

export interface HandleDrag {
  /** Screen px from where the drag began. */
  move(dx: number, dy: number, at: { alt: boolean; x: number; y: number }): void
  end(): void
  cancel(): void
}

/** One thing to drag: 놓으면 저장, Esc는 취소, 화살표는 한 칸(Shift 여덟 칸). */
export function DragHandle({ label, value, className = 'd4-handle', name, style, disabled, start, nudge, settle, onKey, children }: {
  label: string
  /** The value in words, for the tip and screen readers. */
  value?: string
  className?: string
  name?: string
  style?: CSSProperties
  disabled?: boolean
  start: (event: PointerEvent<HTMLButtonElement>) => HandleDrag | null
  nudge?: (dx: number, dy: number, big: boolean) => void
  /** The held arrow key was let go. */
  settle?: () => void
  onKey?: (key: string) => boolean
  children?: ReactNode
}): React.JSX.Element {
  const active = useRef<{ id: number; x: number; y: number; drag: HandleDrag; element: HTMLButtonElement; stop: () => void } | null>(null)
  const pressed = useRef(false)
  const finish = (cancel: boolean): void => {
    const current = active.current
    if (!current) return
    active.current = null
    current.stop()
    if (current.element.hasPointerCapture(current.id)) current.element.releasePointerCapture(current.id)
    if (cancel) current.drag.cancel()
    else current.drag.end()
  }
  useEffect(() => () => finish(true), [])
  const letGo = (): void => {
    if (!pressed.current) return
    pressed.current = false
    settle?.()
  }
  return <button type="button" className={className} data-handle={name} style={style} aria-disabled={disabled || undefined}
    aria-label={label} title={value ? `${label} · ${value}` : label}
    onPointerDown={(event) => {
      if (event.button !== 0 || disabled || active.current) return
      event.stopPropagation()
      const drag = start(event)
      if (!drag) return
      const escape = (key: globalThis.KeyboardEvent): void => {
        if (key.key !== 'Escape') return
        key.preventDefault()
        key.stopPropagation()
        finish(true)
      }
      window.addEventListener('keydown', escape, true)
      event.currentTarget.setPointerCapture(event.pointerId)
      event.currentTarget.focus({ preventScroll: true })
      active.current = { id: event.pointerId, x: event.clientX, y: event.clientY, drag, element: event.currentTarget,
        stop: () => window.removeEventListener('keydown', escape, true) }
    }}
    onPointerMove={(event) => {
      const current = active.current
      if (current?.id !== event.pointerId) return
      current.drag.move(event.clientX - current.x, event.clientY - current.y, { alt: event.altKey, x: event.clientX, y: event.clientY })
    }}
    onPointerUp={(event) => { if (active.current?.id === event.pointerId) finish(false) }}
    onPointerCancel={(event) => { if (active.current?.id === event.pointerId) finish(true) }}
    onLostPointerCapture={(event) => { if (active.current?.id === event.pointerId) finish(true) }}
    onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
      if (disabled || active.current) return
      if (onKey?.(event.key)) { event.preventDefault(); return }
      const arrow = ARROWS[event.key]
      if (!arrow || !nudge) return
      event.preventDefault()
      event.stopPropagation()
      pressed.current = true
      nudge(arrow[0], arrow[1], event.shiftKey)
    }}
    onKeyUp={(event) => { if (ARROWS[event.key]) letGo() }}
    onBlur={letGo}>{children}</button>
}
