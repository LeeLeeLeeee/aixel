import { useLayoutEffect, useRef, useState } from 'react'

/** Follows a pressed pointer: `move` in screen px from the press; `end` gets null when the press was cancelled. */
export function followPointer(event: React.PointerEvent<HTMLElement>, move: (dx: number, dy: number) => void, end: (moved: [number, number] | null) => void): void {
  if (event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  const target: HTMLElement = event.currentTarget
  const { pointerId, clientX, clientY } = event
  target.focus({ preventScroll: true })
  target.setPointerCapture(pointerId)
  const stop = new AbortController()
  const { signal } = stop
  const by = (e: PointerEvent): [number, number] => [e.clientX - clientX, e.clientY - clientY]
  target.addEventListener('pointermove', (e) => move(...by(e)), { signal })
  target.addEventListener('pointerup', (e) => { stop.abort(); end(by(e)) }, { signal })
  target.addEventListener('pointercancel', () => { stop.abort(); end(null) }, { signal })
}

const ARROWS: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

/** One source px per arrow press. */
export function arrowMove(event: React.KeyboardEvent): readonly [number, number] | null {
  const by = event.metaKey || event.ctrlKey || event.altKey ? undefined : ARROWS[event.key]
  if (!by) return null
  event.preventDefault()
  event.stopPropagation()
  return by
}

export function useSize(): [React.RefObject<HTMLDivElement | null>, { width: number; height: number }] {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = ref.current!
    const read = (): void => setSize({ width: element.clientWidth, height: element.clientHeight })
    read()
    const watch = new ResizeObserver(read)
    watch.observe(element)
    return () => watch.disconnect()
  }, [])
  return [ref, size]
}
