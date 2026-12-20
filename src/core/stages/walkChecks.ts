import rules from '../../../resources/rules/motionWalk.json'
import type { AiPlanCut, PlanCheck } from '../../shared/motionPlan'
import type { PictureCutResult } from '../../shared/picturePixels'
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
  const runs: Span[] = []
  for (let x = 0; x < width; x++) {
    if (!legs[start + x]) continue
    const left = x
    while (x + 1 < width && legs[start + x + 1]) x++
    runs.push({ left, right: x })
  }
  return runs
}

type Span = { left: number; right: number }
const overlaps = (a: Span, b: Span) => a.left <= b.right && b.left <= a.right

// Trace both legs separately. A merge followed by another split can be crossed legs.
function soles(mask: Mask) {
  const { minWidthPx, minSplitRows } = rules.support
  let pair: Span[] | undefined
  let splitRows = 0
  let standing: number | undefined
  let lower: Span | undefined
  let raised = 0
  for (let y = mask.bottom + 1 - mask.legs.length / mask.width; y <= mask.bottom; y++) {
    const row = spans(mask, y)
    if (!pair && row.length === 1) continue
    if (row.some(run => run.right - run.left + 1 < minWidthPx)) return null
    if (row.length === 2 && standing === undefined) {
      if (pair && (!overlaps(pair[0], row[0]) || !overlaps(pair[1], row[1]))) return null
      pair = row
      splitRows++
      continue
    }
    if (!pair || splitRows < minSplitRows || row.length !== 1) return null
    const [sole] = row
    standing ??= overlaps(pair[0], sole) ? 0 : 1
    if (!overlaps(lower ?? pair[standing], sole) || overlaps(pair[1 - standing], sole)) return null
    if (!lower) raised = y - 1
    lower = sole
  }
  if (!pair || standing === undefined || !lower) return null
  return { standing, lower, upper: pair[1 - standing], ankle: pair[standing], raised }
}

export type FootRecord = Pick<PictureCutResult, 'footY' | 'feet'>

export function oppositeSupport(mask: Mask, cut: Pick<AiPlanCut, 'grounded' | 'supportFoot'>,
  record: FootRecord, floor: number, direction?: Direction) {
  const { screenLeftFoot, contactTolerancePx } = rules.support
  const sides: Record<string, string> = screenLeftFoot
  const left = direction && sides[direction]
  if (!left || !cut.grounded || !cut.supportFoot || record.footY === undefined) return null
  if (Math.abs(mask.bottom - floor) > contactTolerancePx) return null
  const pair = soles(mask)
  if (!pair || (cut.supportFoot === left ? 0 : 1) === pair.standing) return null
  const { lower, upper, ankle, raised } = pair
  if (floor - raised <= contactTolerancePx || mask.bottom - raised <= contactTolerancePx) return null
  if (record.footY !== raised && record.footY !== mask.bottom) return null
  // A foot box on each side must corroborate both rows. Never substitute a prop for a detected foot.
  const feet = record.feet ?? []
  const matches = (span: Span, row: number) => feet.some(({ x, y }) => x >= span.left && x <= span.right && y === row)
  const confirmed = Number(matches(upper, raised)) + Number(matches(lower, mask.bottom))
  if (confirmed !== feet.length) return null
  // With no second box, require a distinct widening on both sides of the supporting ankle.
  if (feet.length < 2 && (lower.left >= ankle.left || lower.right <= ankle.right)) return null
  return { raised, standing: mask.bottom }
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
