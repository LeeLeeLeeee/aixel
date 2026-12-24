/**
 * W201 이어 보기: motions of one direction put in a line, and how far the feet, body and head jump where one cut
 * follows another. The jump is read from the drawn cuts; the 모형 only says where to look.
 */
import type { StageFinish, StageTarget } from './stages'
import { standingSoles, type StandingFeet } from './stride'

export interface CutBox { left: number; top: number; right: number; bottom: number }

/** Where the 모형 has a cut's standing feet, body and head, in the cut's cells. */
export interface CutPlaces { feet: StandingFeet; body: CutBox | null; head: CutBox | null }

export interface SequenceCut { id: string; durationMs: number; preview: string; places: CutPlaces | null }

export interface SequenceMotion {
  stageId: string
  name: string
  /** The row the feet stand on. */
  floor: number
  width: number
  height: number
  cuts: SequenceCut[]
  finish: StageFinish | null
  /** The document shown, so a move is saved only into what was looked at. */
  hash: string
}

export interface SequenceRoom {
  id: string
  name: string
  width: number
  height: number
  /** The room's pictures without its people and props, back first. */
  pictures: { src: string; x: number; y: number }[]
  /** Side rooms: the tops of the floors, in room pixels. Empty: seen from above, stands anywhere. */
  floors: { left: number; right: number; y: number }[]
  start: { x: number; y: number }
}

/** `screen`: the game's own screen, for its zoom; null when the game does not enlarge it. */
export interface SequenceGame { name: string; screen: { width: number; height: number } | null; rooms: SequenceRoom[] }

export interface AixelSequenceApi {
  /** The drawn motions that face the same way as `target`'s, itself included. `only`: read this stage again. */
  motions(target: StageTarget, only?: string): Promise<SequenceMotion[]>
  /** The rooms of the game this character goes to, read from its folder; null when it cannot be found. */
  game(target: Omit<StageTarget, 'stageId'>): Promise<SequenceGame | null>
}

export const SEQUENCE_IPC = { motions: 'sequence:motions', game: 'sequence:game' } as const

interface Picture { width: number; height: number; data: ArrayLike<number> }
export interface PlacedCut { picture: Picture; floor: number; places: CutPlaces | null }
export interface Shift { x: number; y: number }
/** `from`: where the part is in the first cut, in its cells. */
export interface PartJump extends Shift { from: CutBox }
/** null: not measurable in these pictures. */
export interface CutJump { foot: PartJump | null; body: PartJump | null; head: PartJump | null }

/** More than this is marked (the limit for a sliding foot). */
export const JUMP_LIMIT = 2
export const jumpPx = (shift: Shift | null): number | null => shift && Math.round(Math.hypot(shift.x, shift.y))

/** A part is looked for this far away. */
const REACH = 14
const SIDE = REACH * 2 + 1
/** Mean difference (0 same, 1 nothing alike) above which the part was not found again. A chest is redrawn with its arms. */
const UNLIKE = { head: 0.5, body: 0.6 }
/** Searching from either cut alone must end up this near the place both agree on. */
const AGREE = 2
const MIN_CELLS = 40

/** Where `to` has the cell that stands on the same spot of the floor, canvas middles together. */
const sameSpot = (from: PlacedCut, to: PlacedCut): Shift => ({ x: Math.round((to.picture.width - from.picture.width) / 2), y: to.floor - from.floor })

/** How unlike `a`'s painted cells in `box` are to `b`, for each shift up to REACH; null with too few cells. */
function unlike(a: PlacedCut, b: PlacedCut, box: CutBox): Float64Array | null {
  const [from, to, spot] = [a.picture, b.picture, sameSpot(a, b)]
  const cells: number[] = []
  for (let y = Math.max(0, box.top); y <= Math.min(from.height - 1, box.bottom); y++) {
    for (let x = Math.max(0, box.left); x <= Math.min(from.width - 1, box.right); x++) {
      if (from.data[(y * from.width + x) * 4 + 3] >= 128) cells.push(x, y)
    }
  }
  if (cells.length / 2 < MIN_CELLS) return null
  const costs = new Float64Array(SIDE * SIDE)
  for (let n = 0; n < costs.length; n++) {
    const shift = shiftAt(n)
    for (let i = 0; i < cells.length; i += 2) {
      const [x, y] = [cells[i] + spot.x + shift.x, cells[i + 1] + spot.y + shift.y]
      const at = (y * to.width + x) * 4
      if (x < 0 || y < 0 || x >= to.width || y >= to.height || to.data[at + 3] < 128) {
        costs[n] += 1
        continue
      }
      const was = (cells[i + 1] * from.width + cells[i]) * 4
      const off = Math.abs(from.data[was] - to.data[at]) + Math.abs(from.data[was + 1] - to.data[at + 1]) + Math.abs(from.data[was + 2] - to.data[at + 2])
      // Another colour counts whole and no more: an arm in front says nothing about how far the chest went.
      costs[n] += Math.min(1, off / 120)
    }
    costs[n] /= cells.length / 2
  }
  return costs
}

const shiftAt = (n: number): Shift => ({ x: n % SIDE - REACH, y: Math.floor(n / SIDE) - REACH })
/** The lowest cost, the shortest shift among equals. */
const lowest = (costs: Float64Array): number => costs.reduce((best, cost, n) => {
  if (Math.abs(cost - costs[best]) > 1e-9) return cost < costs[best] ? n : best
  const [a, b] = [shiftAt(n), shiftAt(best)]
  return Math.hypot(a.x, a.y) < Math.hypot(b.x, b.y) ? n : best
}, 0)

/** The one shift that fits looking from `a` to `b` and from `b` back to `a`. */
function partShift(a: PlacedCut, b: PlacedCut, part: 'body' | 'head'): PartJump | null {
  const [from, to] = [a.places?.[part], b.places?.[part]]
  const there = from && unlike(a, b, from)
  // Reversed, so the same place in both lists is the same shift from `a` to `b`.
  const back = to && unlike(b, a, to)?.reverse()
  if (!from || !there || !back) return null
  const both = lowest(there.map((cost, n) => cost + back[n]))
  const at = shiftAt(both)
  if (Math.max(Math.abs(at.x), Math.abs(at.y)) === REACH) return null
  const near = [there, back].every((costs) => {
    const own = shiftAt(lowest(costs))
    return Math.hypot(own.x - at.x, own.y - at.y) <= AGREE
  })
  return near && (there[both] + back[both]) / 2 <= UNLIKE[part] ? { ...at, from } : null
}

/** The standing feet with their real rows; a cut moved down stands a few rows under the floor. */
function standing({ picture, floor, places }: PlacedCut) {
  if (!places) return {}
  for (let low = 4; low >= 0; low--) {
    const found = standingSoles(picture, floor + low, places.feet)
    if (Object.keys(found).length) return Object.fromEntries(Object.entries(found).map(([id, sole]) => [id, { ...sole, row: low - sole.up }]))
  }
  return {}
}

function footShift(a: PlacedCut, b: PlacedCut): PartJump | null {
  const [from, to]: Record<string, { left: number; right: number; row: number }>[] = [standing(a), standing(b)]
  const moved = Object.keys(from).filter((id) => to[id]).map((id) => ({
    x: (to[id].left - from[id].left + to[id].right - from[id].right) / 2, y: to[id].row - from[id].row,
    from: { left: from[id].left, right: from[id].right, top: a.floor + from[id].row, bottom: a.floor + from[id].row }
  }))
  return moved.sort((p, q) => Math.hypot(q.x, q.y) - Math.hypot(p.x, p.y))[0] ?? null
}

/** How far each part goes from `a` to `b`, both shown on the same spot of the floor. */
export function cutJump(a: PlacedCut, b: PlacedCut): CutJump {
  const foot = footShift(a, b)
  return { foot: foot && { ...foot, x: foot.x - sameSpot(a, b).x }, body: partShift(a, b, 'body'), head: partShift(a, b, 'head') }
}

/** The same jump once the second cut is moved by `by` against the first. */
export function movedJump(jump: CutJump, by: Shift): CutJump {
  const moved = (part: PartJump | null): PartJump | null => part && { ...part, x: part.x + by.x, y: part.y + by.y }
  return { foot: moved(jump.foot), body: moved(jump.body), head: moved(jump.head) }
}
