import { useEffect, useMemo } from 'react'

/** Coalesce pointer events and let the last target settle before saving the drag. */
export function useDragFrames() {
  const frames = useMemo(() => {
    let frame = 0
    let remaining = 0
    let move: (() => boolean) | null = null
    let finish: (() => void) | null = null
    const run = (): void => {
      frame = 0
      if (move?.() && --remaining > 0) {
        frame = requestAnimationFrame(run)
        return
      }
      move = null
      const done = finish
      finish = null
      done?.()
    }
    return {
      move(next: () => boolean): void {
        move = next
        remaining = 40
        if (!frame) frame = requestAnimationFrame(run)
      },
      finish(done: () => void): void {
        if (frame) finish = done
        else done()
      },
      cancel(): void {
        if (frame) cancelAnimationFrame(frame)
        frame = 0
        move = finish = null
      }
    }
  }, [])
  useEffect(() => frames.cancel, [frames])
  return frames
}
