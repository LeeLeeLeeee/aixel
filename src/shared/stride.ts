/**
 * W201 발 맞추기: how far the body goes while each cut of a walk is shown, read from the feet of the drawn cuts. The
 * game turns the cuts by the distance it really went, so the standing foot stays where it was put.
 */

interface Picture { width: number; height: number; data: ArrayLike<number> }

/** A painted run on the floor, in cells (both ends included). `up`: rows above the floor where it was first met. */
export interface Sole { left: number; right: number; up: number }

/** Rows looked at, from the floor up: a heel or a toe can be lifted a little. */
const ROWS = 5
const MIN_WIDTH = 3
/** A heel and a toe parted by the arch are one shoe up to this gap and this whole length. */
const ARCH = 11
const SHOE = 20
/** A shorter step is kept at this: a cut of 0 would never be shown. */
const LEAST = 1

function runs({ width, data }: Picture, y: number): [number, number][] {
  const out: [number, number][] = []
  for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3] < 128) continue
    const from = x
    while (x + 1 < width && data[(y * width + x + 1) * 4 + 3] >= 128) x++
    out.push([from, x])
  }
  return out
}

/** The feet on the row `floor`, from the left. */
export function soles(picture: Picture, floor: number): Sole[] {
  const found: Sole[] = []
  for (let up = 0; up < ROWS && floor - up >= 0; up++) {
    if (floor - up >= picture.height) continue
    for (const [left, right] of runs(picture, floor - up)) {
      if (right - left + 1 <= MIN_WIDTH) continue
      const under = found.find((sole) => left <= sole.right + 1 && right >= sole.left - 1)
      if (!under) found.push({ left, right, up })
      else if (up - under.up <= 1) Object.assign(under, { left: Math.min(left, under.left), right: Math.max(right, under.right) })
    }
  }
  found.sort((a, b) => a.left - b.left)
  for (let i = 0; i + 1 < found.length;) {
    const [a, b] = [found[i], found[i + 1]]
    const right = Math.max(a.right, b.right)
    if (b.left - a.right <= ARCH && right - a.left + 1 <= SHOE && Math.abs(a.up - b.up) <= 1) {
      found.splice(i, 2, { left: a.left, right, up: Math.min(a.up, b.up) })
    } else i++
  }
  return found
}

/** The standing feet of one cut as the 모형 has them: foot → its middle x in the picture's cells. */
export type StandingFeet = Record<string, number>

/** Which painted foot is which standing one. Empty when the picture does not show as many feet as stand. */
export function standingSoles(picture: Picture, floor: number, feet: StandingFeet): Record<string, Sole> {
  const ids = Object.keys(feet).sort((a, b) => feet[a] - feet[b])
  const found = soles(picture, floor)
  if (!ids.length || found.length < ids.length) return {}
  const middle = ({ left, right }: Sole): number => (left + right + 1) / 2
  if (ids.length === 1) {
    const [id] = ids
    return { [id]: found.reduce((a, b) => b.up < a.up || (b.up === a.up && Math.abs(middle(b) - feet[id]) < Math.abs(middle(a) - feet[id])) ? b : a) }
  }
  const lowest = [...found].sort((a, b) => a.up - b.up).slice(0, ids.length).sort((a, b) => a.left - b.left)
  return Object.fromEntries(ids.map((id, i) => [id, lowest[i]]))
}

/** How far the feet standing in both cuts went back from `a` to `b`; null when no foot stands in both. */
export function stepBetween(a: Record<string, Sole>, b: Record<string, Sole>, forward: 1 | -1): number | null {
  const moved = Object.keys(a).filter((id) => b[id]).map((id) => (a[id].left - b[id].left + a[id].right - b[id].right) / 2)
  return moved.length ? forward * moved.reduce((sum, value) => sum + value, 0) / moved.length : null
}

const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length
const round = (value: number): number => Math.round(value * 100) / 100

/** Every cut's distance: a cut with nothing to measure takes the average of those that have. Null: none was measured. */
export function filledStrides(steps: readonly (number | null)[]): number[] | null {
  const known = steps.filter((step) => step !== null)
  if (!known.length) return null
  const usual = mean(known)
  return steps.map((step) => Math.max(LEAST, round(step ?? usual)))
}

/** A whole turn spread evenly over `count` cuts. */
export const evenStrides = (cycle: number, count: number): number[] => Array.from({ length: count }, () => Math.max(LEAST, round(cycle / count)))

/** The cuts whose feet go much less or much more than the others: the walk limps when the game follows them. */
export function unevenCuts(strides: readonly number[]): number[] {
  const usual = mean(strides)
  return strides.flatMap((stride, i) => stride <= LEAST || stride < usual / 2 || stride > usual * 1.5 ? [i] : [])
}

export const strideCycle = (strides: readonly number[]): number => round(strides.reduce((sum, stride) => sum + stride, 0))

/** The cut shown after going `px` from the start of the first one; backward counts down (`stride-cases.json` `walk`). */
export function cutAtDistance(strides: readonly number[], px: number): number {
  const cycle = strides.reduce((sum, stride) => sum + stride, 0)
  let left = ((px % cycle) + cycle) % cycle
  const cut = strides.findIndex((stride) => (left -= stride) < 0)
  return cut < 0 ? 0 : cut
}

/** A whole turn made `cycle` long, every cut by the same share; whole px, or evenly when nothing was set before. */
export function withCycle(strides: readonly number[], cycle: number): number[] {
  const count = strides.length
  const total = Math.max(count, Math.round(cycle))
  const before = strides.reduce((sum, stride) => sum + stride, 0)
  const out = strides.map((stride) => Math.max(LEAST, Math.round(before ? stride * total / before : total / count)))
  for (let left = total - out.reduce((sum, stride) => sum + stride, 0), i = 0; left; i = (i + 1) % count) {
    if (left > 0) { out[i]++; left-- }
    else if (out[i] > LEAST) { out[i]--; left++ }
  }
  return out
}

/** How far the standing foot is off when cut `i` gives way to the next: minus is backward. Null: no foot to compare. */
export const slips = (strides: readonly number[], steps: readonly (number | null)[]): (number | null)[] =>
  steps.map((step, i) => step === null ? null : Math.round((strides[i] - step) * 10) / 10)

/** More than this is seen as sliding. */
export const SLIP_LIMIT = 2
