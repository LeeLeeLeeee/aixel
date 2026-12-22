import { cutStarts, motionLength, type MotionDoc } from '../../shared/mannequinMotion'

/** Cut timing is anchored to the start of playback even if a timer fires late. */
export function playMotion(motion: MotionDoc, from: number, onCut: (i: number) => void, onStop: () => void): () => void {
  const starts = cutStarts(motion.cuts)
  const total = motionLength(motion.cuts)
  const begin = performance.now() - starts[Math.min(from, motion.cuts.length - 1)]
  let timer = 0
  const tick = (): void => {
    const passed = performance.now() - begin
    if (!motion.loop && passed >= total) {
      onStop()
      return
    }
    const t = passed % total
    let at = motion.cuts.length - 1
    while (at > 0 && starts[at] > t) at--
    onCut(at)
    timer = window.setTimeout(tick, Math.max(1, starts[at] + motion.cuts[at].ms - t))
  }
  tick()
  return () => window.clearTimeout(timer)
}
