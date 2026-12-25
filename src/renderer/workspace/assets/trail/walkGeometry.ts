import { kneeOut, legLengths, WALK_COUNTS, WALK_FOOT_MAX, WALK_REACH, WALK_STRIDE, type TrailBox, type TrailPart, type TrailPoint, type WalkDoc, type WalkLeg } from '../../../../shared/trail'
import { clamp, type Spot } from './trailGeometry'

/** The middle of a cell. */
export const middle = ([x, y]: TrailPoint): Spot => ({ x: x + 0.5, y: y + 0.5 })

export interface LegLay { hip: Spot; knee: Spot; foot: Spot }

/**
 * The two parts of a leg from the hip to the foot, by the game's rule: a foot the leg cannot reach is drawn as near to it
 * as it can. `rest`: the way it goes when the foot is on the hip.
 */
export function layLeg(hip: Spot, to: Spot, [upper, lower]: readonly [number, number], bend: 1 | -1, rest: Spot = { x: 0, y: 1 }): LegLay {
  const out = Math.hypot(to.x - hip.x, to.y - hip.y) > 1e-9 ? { x: to.x - hip.x, y: to.y - hip.y } : rest
  const far = Math.hypot(out.x, out.y) || 1
  const way = { x: out.x / far, y: out.y / far }
  const reach = clamp(Math.hypot(to.x - hip.x, to.y - hip.y), Math.abs(upper - lower) + 0.01, upper + lower - 0.01)
  const cos = clamp((upper ** 2 + reach ** 2 - lower ** 2) / (2 * upper * reach), -1, 1)
  const [along, aside] = [upper * cos, upper * Math.sqrt(1 - cos ** 2) * bend]
  return {
    hip, knee: { x: hip.x + way.x * along - way.y * aside, y: hip.y + way.y * along + way.x * aside },
    foot: { x: hip.x + way.x * reach, y: hip.y + way.y * reach }
  }
}

/** One joint of a leg's picture moved by whole px, kept on the picture and off the other joint. */
export function movedLegJoint(part: TrailPart, joint: 'front' | 'back', dx: number, dy: number): Pick<TrailPart, 'front' | 'back'> {
  const [x, y] = part[joint]!
  const moved: TrailPoint = [clamp(x + dx, 0, part.width - 1), clamp(y + dy, 0, part.height - 1)]
  const other = part[joint === 'front' ? 'back' : 'front']!
  return String(moved) === String(other) ? { front: part.front, back: part.back } : { front: part.front, back: part.back, [joint]: moved }
}

const partner = (leg: number): number => leg % 2 ? leg - 1 : leg + 1
const footIn = ([x, y]: TrailPoint): TrailPoint => [clamp(x, -WALK_FOOT_MAX, WALK_FOOT_MAX), clamp(y, -WALK_FOOT_MAX, WALK_FOOT_MAX)]

/**
 * The legs with one hip or foot moved by whole px. `both`: the leg across goes the same way, mirrored. A hip stays on the
 * body and between the hips before and behind it, as the pairs are kept from the front; a foot stays within reach.
 */
export function movedLegs({ legs, parts }: WalkDoc, at: number, what: 'hip' | 'foot', dx: number, dy: number, both: boolean): WalkLeg[] {
  const body = parts.body!
  const reach = legLengths(parts).reduce((sum, length) => sum + length, 0) * WALK_REACH
  const move = (index: number, x: number, y: number): WalkLeg => {
    const leg = legs[index]
    if (what === 'hip') {
      const hip: TrailPoint = [
        clamp(leg.hip[0] + x, legs[index + 2]?.hip[0] ?? 0, legs[index - 2]?.hip[0] ?? body.width - 1), clamp(leg.hip[1] + y, 0, body.height - 1)
      ]
      return { ...leg, hip }
    }
    const [toX, toY] = [leg.foot[0] + x - leg.hip[0], leg.foot[1] + y - leg.hip[1]]
    const far = Math.hypot(toX, toY)
    const short = far > reach ? reach / far : 1
    return { ...leg, foot: footIn([leg.hip[0] + Math.trunc(toX * short), leg.hip[1] + Math.trunc(toY * short)]) }
  }
  return legs.map((leg, index) => index === at ? move(index, dx, dy) : both && index === partner(at) ? move(index, dx, -dy) : leg)
}

export function turnedKnee(legs: WalkLeg[], at: number, both: boolean): WalkLeg[] {
  return legs.map((leg, index) => index === at || (both && index === partner(at)) ? { ...leg, bend: leg.bend === 1 ? -1 : 1 } : leg)
}

export const withoutPair = (legs: WalkLeg[], pair: number): WalkLeg[] => legs.length > WALK_COUNTS[0] ? legs.toSpliced(pair * 2, 2) : legs

/** One more pair where the body has the most room, the hind one of equals, its knees away from the middle; the others stay where a person put them. */
export function withPair(legs: WalkLeg[], body: { width: number }): WalkLeg[] {
  if (legs.length >= WALK_COUNTS.at(-1)!) return legs
  const pairs = Array.from({ length: legs.length / 2 }, (_, pair) => [legs[pair * 2], legs[pair * 2 + 1]] as const)
  const at = pairs.map(([left, right]) => (left.hip[0] + right.hip[0]) / 2)
  const edges = [body.width - 1, ...at, 0]
  const gaps = edges.slice(1).map((x, i) => edges[i] - x)
  const gap = gaps.lastIndexOf(Math.max(...gaps))
  const [ahead, behind] = [pairs[gap - 1], pairs[gap]]
  const made = ([0, 1] as const).map((side): WalkLeg => {
    const from = (ahead ?? behind)[side]
    const bend = kneeOut(gap, pairs.length + 1, side)
    if (ahead && behind) {
      const half = (a: TrailPoint, b: TrailPoint): TrailPoint => [Math.round((a[0] + b[0]) / 2), Math.round((a[1] + b[1]) / 2)]
      return { hip: half(ahead[side].hip, behind[side].hip), foot: half(ahead[side].foot, behind[side].foot), bend }
    }
    const x = clamp(from.hip[0] + Math.round((ahead ? -1 : 1) * gaps[gap] / 2), 0, body.width - 1)
    return { hip: [x, from.hip[1]], foot: footIn([from.foot[0] + x - from.hip[0], from.foot[1]]), bend }
  })
  return legs.toSpliced(gap * 2, 0, ...made)
}

export const strideIn = (stride: number): number => clamp(Math.round(stride), WALK_STRIDE.min, WALK_STRIDE.max)

/** What the legs at rest take up, from the body's top left. */
export function walkBounds({ legs, parts }: WalkDoc): TrailBox {
  const { width, height } = parts.body!
  const spots = legs.map(({ foot }) => middle(foot))
  const [left, top] = [Math.min(0, ...spots.map(({ x }) => x)), Math.min(0, ...spots.map(({ y }) => y))]
  return { x: left, y: top, width: Math.max(width, ...spots.map(({ x }) => x)) - left, height: Math.max(height, ...spots.map(({ y }) => y)) - top }
}
