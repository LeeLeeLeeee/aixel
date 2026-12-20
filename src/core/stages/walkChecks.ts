import rules from '../../../resources/rules/motionWalk.json'
import type { Rgba } from '../png'
import type { PlanCheck } from './plannedMotion'

export const walkName = new RegExp(rules.names, 'i')

export function walkMask(cutId: string, image: Rgba) {
  const { width, data } = image
  const mask = new Uint8Array(width * image.height)
  for (let i = 0; i < mask.length; i++) mask[i] = Number(data[i * 4 + 3] >= rules.alpha)
  const first = mask.indexOf(1)
  if (first < 0) return null
  const top = Math.floor(first / width)
  const bottom = Math.floor(mask.lastIndexOf(1) / width)
  const start = top + Math.floor((bottom - top) * rules.legStart)
  return { cutId, height: bottom - top + 1, legs: mask.subarray(start * width, (bottom + 1) * width) }
}

type Frame = NonNullable<ReturnType<typeof walkMask>>

// Frames share one canvas width. Compare equal numbers of rows, aligned at the soles.
function legChange(a: Uint8Array, b: Uint8Array) {
  let changed = 0
  let union = 0
  for (let i = 1; i <= Math.min(a.length, b.length); i++) {
    const x = a[a.length - i], y = b[b.length - i]
    changed += x ^ y
    union += x | y
  }
  return changed / union
}

export function walkMetrics(frames: Frame[], loop: boolean) {
  const heights = frames.map(({ height }) => height)
  const pairs = loop ? frames.length : frames.length - 1
  let sum = 0
  for (let i = 0; i < pairs; i++) sum += legChange(frames[i].legs, frames[(i + 1) % frames.length].legs)
  return { bounce: Math.max(...heights) - Math.min(...heights), change: Math.round(100 * sum / pairs) }
}

export function walkNotes(frames: Frame[], loop: boolean): PlanCheck[] {
  if (frames.length < rules.minCuts) return []
  const { bounce, change } = walkMetrics(frames, loop)
  const notes: PlanCheck[] = []
  const cutId = frames[0].cutId
  if (bounce < rules.minBouncePx) notes.push({ cutId, level: 'note', text: `걷기 전체 · 몸의 위아래 흔들림이 작습니다 (키 차이 ${bounce}px)` })
  if (change > rules.maxChangePercent) notes.push({ cutId, level: 'note', text: `걷기 전체 · 이웃 컷의 다리 모양 변화가 큽니다 (평균 ${change}%)` })
  return notes
}
