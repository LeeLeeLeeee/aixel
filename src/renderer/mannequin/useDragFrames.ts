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
    const cancel = (): void => {
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      move = finish = null
    }
    const flush = (): boolean => {
      const done = finish
      if (!done) return false
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      while (move?.() && --remaining > 0) { /* Finish without drawing intermediate frames. */ }
      cancel()
      done()
      return true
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
      cancel,
      flush
    }
  }, [])
  useEffect(() => () => {
    // A released drag belongs to the draft even if its last frame is pending.
    if (!frames.flush()) frames.cancel()
  }, [frames])
  return frames
}
