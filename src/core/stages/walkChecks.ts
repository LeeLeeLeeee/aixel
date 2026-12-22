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

/**
 * Read from the sole up (W140): the first cells beside the standing foot are the other foot's sole. What is above it
 * (a hand's gap, a pouch, legs that touch) says nothing about which foot is lower.
 */
function soles(mask: Mask) {
  const { minWidthPx, minBesidePx } = rules.support
  let lower: Span | undefined
  for (let y = mask.bottom; y > mask.bottom - mask.legs.length / mask.width; y--) {
    const row = spans(mask, y)
    if (!lower && row.length !== 1) return null
    const sole: Span = lower ?? row[0]
    const own = row.find(run => overlaps(run, sole))
    if (!own || own.right - own.left + 1 < minWidthPx) return null
    // One cell either side is the shoe's own outline.
    const [low, high] = [sole.left - 1, sole.right + 1]
    const left = row.reduce((sum, run) => sum + Math.max(0, Math.min(run.right + 1, low) - run.left), 0)
    const right = row.reduce((sum, run) => sum + Math.max(0, run.right - Math.max(run.left - 1, high)), 0)
    if (left >= minBesidePx && right >= minBesidePx) return null
    if (left >= minBesidePx || right >= minBesidePx) return { standing: left >= minBesidePx ? 1 : 0, lower: sole, ankle: own, raised: y }
    lower = { left: Math.min(sole.left, Math.max(own.left, low)), right: Math.max(sole.right, Math.min(own.right, high)) }
  }
  return null
}

export type FootRecord = Pick<PictureCutResult, 'footY' | 'feet'>

/** Which foot the picture stands on against the plan, or null when it cannot be told. */
export function drawnSupport(mask: Mask, cut: Pick<AiPlanCut, 'grounded' | 'supportFoot'>,
  record: FootRecord, floor: number, direction?: Direction): { opposite: boolean; raised: number; standing: number } | null {
  const { screenLeftFoot, contactTolerancePx } = rules.support
  const sides: Record<string, string> = screenLeftFoot
  const left = direction && sides[direction]
  if (!left || !cut.grounded || !cut.supportFoot || record.footY === undefined) return null
  if (Math.abs(mask.bottom - floor) > contactTolerancePx) return null
  const pair = soles(mask)
  if (!pair) return null
  const { standing, lower, ankle, raised } = pair
  if (floor - raised <= contactTolerancePx || mask.bottom - raised <= contactTolerancePx) return null
  const at = (y: number, row: number): boolean => Math.abs(y - row) <= contactTolerancePx
  const onSole = at(record.footY, mask.bottom)
  if (!onSole && !at(record.footY, raised)) return null
  if (record.feet?.length === 2) {
    const [low, high] = [...record.feet].sort((a, b) => b.y - a.y)
    if (low.y - high.y <= contactTolerancePx || (low.x < high.x ? 0 : 1) !== standing) return null
  }
  // The lowest shape was not found as a foot: only one that widens like a shoe is taken for it, not a prop.
  if (!onSole && (lower.left >= ankle.left || lower.right <= ankle.right)) return null
  return { opposite: (cut.supportFoot === left ? 0 : 1) !== standing, raised, standing: mask.bottom }
}

export function oppositeSupport(...args: Parameters<typeof drawnSupport>): { raised: number; standing: number } | null {
  const drawn = drawnSupport(...args)
  return drawn?.opposite ? { raised: drawn.raised, standing: drawn.standing } : null
}

/**
 * Every cut on the other foot, both feet in turn: the walk only starts half a turn later, without a limp. `opposite` is
 * undefined for a cut that cannot be told; most of them must be.
 */
export function turnedWalk(cuts: readonly { supportFoot?: AiPlanCut['supportFoot']; opposite?: boolean }[]): boolean {
  const planned = cuts.filter(({ supportFoot }) => supportFoot)
  const told = planned.filter(({ opposite }) => opposite !== undefined)
  return told.length * 2 > planned.length && told.every(({ opposite }) => opposite) && new Set(told.map(({ supportFoot }) => supportFoot)).size > 1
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
