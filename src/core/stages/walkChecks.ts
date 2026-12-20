import rules from '../../../resources/rules/motionWalk.json'
import type { AiPlanCut, PlanCheck } from '../../shared/motionPlan'
import type { Direction } from '../../shared/rig'
import type { Rgba } from '../png'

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
  return { cutId, width, bottom, height: bottom - top + 1, legs: mask.subarray(start * width, (bottom + 1) * width) }
}

type Mask = NonNullable<ReturnType<typeof walkMask>>
type Frame = Pick<Mask, 'cutId' | 'height' | 'legs'>

function spans({ width, bottom, legs }: Mask, y: number) {
  const start = legs.length - (bottom - y + 1) * width
  const runs: { left: number; right: number }[] = []
  for (let x = 0; x < width; x++) {
    if (!legs[start + x]) continue
    const left = x
    while (x + 1 < width && legs[start + x + 1]) x++
    runs.push({ left, right: x })
  }
  return runs
}

// The recorded foot row identifies the raised sole. Only call a swap when the other shoe
// continues alone to the bottom, with no crossing, specks or third shape below the two feet.
export function oppositeSupport(mask: Mask, cut: Pick<AiPlanCut, 'grounded' | 'supportFoot'>, footY?: number, direction?: Direction): boolean {
  const { baseDirection, screenLeftFoot, contactTolerancePx, minWidthPx } = rules.support
  const sides: Record<string, string> = screenLeftFoot
  const left = sides[direction ?? baseDirection]
  if (!left || !cut.grounded || !cut.supportFoot || footY === undefined || mask.bottom - footY <= contactTolerancePx) return false
  const feet = spans(mask, footY)
  if (feet.length !== 2 || feet.some(run => run.right - run.left + 1 < minWidthPx)) return false
  const planned = cut.supportFoot === left ? 0 : 1
  const raised = feet[planned]
  let standing = feet[1 - planned]
  for (let y = footY + 1; y <= mask.bottom; y++) {
    const row = spans(mask, y)
    if (row.length !== 1) return false
    const [sole] = row
    if (sole.right - sole.left + 1 < minWidthPx || sole.right < standing.left || sole.left > standing.right) return false
    if (sole.left <= raised.right && sole.right >= raised.left) return false
    standing = sole
  }
  return true
}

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
