/**
 * W223: how a body on legs stands in a game of each view, by the game's own rules (`walk_trail.gd`, `side_trail.gd`), in
 * source px. The floor is as it is, not as it is seen: a quarter view shows its depth by half, a side view none of it.
 */
import type { AssetViewpoint } from './mannequin'
import { WALK_REACH, type WalkTrail } from './trail'

interface Spot { x: number; y: number }
/** Which way the body looks on the floor, clockwise from the right, and −1 while its picture is turned over. */
export interface Look { angle: number; flip: 1 | -1 }
export const RIGHT: Look = { angle: 0, flip: 1 }
export interface Stand {
  camera: AssetViewpoint
  lengths: readonly [number, number]
  /** From the floor under the body up to its middle, as it is seen; 0 from above. */
  rise: number
  /** From the middle of the body as it looks right: the hip on its picture, and the foot on the floor. */
  legs: { hip: Spot; home: Spot; bend: 1 | -1 }[]
}

/** Of the leg's length: from the side a foot stands no farther ahead of its hip or behind it. */
const SIDE_SPREAD = 0.65
/** And that far apart the feet of a pair painted from above come to stand, or the far one would be hidden. */
const SIDE_APART = 0.2
/** Of the way's slope on screen: a quarter view leans the body that far, up to a slope of 45°; from there it catches up. */
const LEAN = 0.5
const STEEP = Math.PI / 4
/** Of a leg's length: no foot rests farther from its hip. Legs painted from above would have none left to step with in a quarter view. */
export const reachOf = (camera: AssetViewpoint): number => camera === 'quarter' ? 0.85 : WALK_REACH
/** A leg this far before the body on the floor of a quarter view is over it. */
const NEARER = 1

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))
const less = (a: Spot, b: Spot): Spot => ({ x: a.x - b.x, y: a.y - b.y })
const add = (a: Spot, b: Spot): Spot => ({ x: a.x + b.x, y: a.y + b.y })

/** A spot of the floor as it is seen, and back. */
export const seen = ({ x, y }: Spot, camera: AssetViewpoint): Spot => camera === 'quarter' ? { x, y: y / 2 } : { x, y }
export const flat = ({ x, y }: Spot, camera: AssetViewpoint): Spot => camera === 'quarter' ? { x, y: y * 2 } : { x, y }

const turned = ({ x, y }: Spot, { angle, flip }: Look): Spot => {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
  return { x: x * cos - y * flip * sin, y: x * sin + y * flip * cos }
}

/** A foot at rest no farther than the leg reaches, and no nearer than its two parts fold. */
function reached({ x, y }: Spot, [upper, lower]: readonly [number, number], camera: AssetViewpoint): Spot {
  const far = Math.hypot(x, y)
  const reach = clamp(far, Math.abs(upper - lower), reachOf(camera) * (upper + lower))
  return far ? { x: x * reach / far, y: y * reach / far } : { x: 0, y: reach }
}

/** Legs that go out to both sides of the body, as they are painted from above. */
export const paintedFromAbove = (legs: WalkTrail['legs']): boolean => legs.some(({ hip, foot }) => foot[1] < hip[1])

const lengthOf = ({ front, back }: WalkTrail['head']): number => Math.hypot(front[0] - back[0], front[1] - back[1])

export function standOf({ body, head, tail, legs }: WalkTrail, camera: AssetViewpoint): Stand {
  const lengths = [lengthOf(head), lengthOf(tail)] as const
  const whole = lengths[0] + lengths[1]
  const local = ([x, y]: readonly [number, number]): Spot => ({ x: x + 0.5 - body.width / 2, y: y + 0.5 - body.height / 2 })
  const drawn = legs.map(({ hip, foot, bend }) => ({ hip: local(hip), foot: local(foot), bend }))
  if (camera === 'top-down') return { camera, lengths, rise: 0, legs: drawn.map(({ hip, foot, bend }) => ({ hip, home: add(hip, reached(less(foot, hip), lengths, camera)), bend })) }
  if (camera === 'quarter') {
    const line = drawn.reduce((sum, { foot }) => sum + foot.y, 0) / drawn.length
    return { camera, lengths, rise: Math.max(0, line), legs: drawn.map(({ hip, foot, bend }) => ({ hip, home: { x: foot.x, y: 2 * (foot.y - line) }, bend })) }
  }
  const spread = drawn.map(({ hip, foot }) => clamp(foot.x - hip.x, -SIDE_SPREAD * whole, SIDE_SPREAD * whole))
  const drop = Math.max(...drawn.map(({ hip, foot }) => hip.y + Math.abs(foot.y - hip.y)))
  const straight = Math.min(...drawn.map(({ hip }, i) => hip.y + Math.sqrt((WALK_REACH * whole) ** 2 - spread[i] ** 2)))
  const rise = Math.max(body.height / 2, Math.min(drop, straight))
  if (!paintedFromAbove(legs)) return { camera, lengths, rise, legs: drawn.map(({ hip, bend }, i) => ({ hip, home: { x: hip.x + spread[i], y: 0 }, bend })) }
  // Folded down from both sides of the body, their knees out over the floor.
  return {
    camera, lengths, rise, legs: drawn.map(({ hip }, i) => {
      const [out, apart] = [spread[i] < 0 ? -1 : 1, SIDE_APART * whole]
      const beside = !spread[i] ? apart / 2 * (i % 2 ? 1 : -1) : i % 2 ? spread[i] : spread[i] - out * apart
      return { hip, home: { x: hip.x + beside, y: 0 }, bend: -out as 1 | -1 }
    })
  }
}

/** How the body's picture is turned. */
export function bodyTurn(camera: AssetViewpoint, { angle, flip }: Look): number {
  if (camera !== 'quarter') return angle
  const way = Math.atan2(Math.sin(angle) / 2, flip * Math.cos(angle))
  const past = Math.max(0, Math.abs(way) - STEEP)
  const lean = Math.sign(way) * (LEAN * (Math.abs(way) - past) + past * (Math.PI / 2 - LEAN * STEEP) / (Math.PI / 2 - STEEP))
  return flip === 1 ? lean : Math.PI - lean
}

/** Where a hip is seen, from the spot of the floor under the body. */
export function hipAt({ camera, legs, rise }: Stand, leg: number, look: Look): Spot {
  const { x, y } = turned(legs[leg].hip, { angle: bodyTurn(camera, look), flip: look.flip })
  return { x, y: y - rise }
}

/** Where a foot rests on the floor, from the spot under the body. */
export function homeAt(stand: Stand, leg: number, look: Look): Spot {
  const home = turned(stand.legs[leg].home, look)
  if (stand.camera !== 'quarter') return home
  const hip = hipAt(stand, leg, look)
  return flat(add(hip, reached(less(seen(home, 'quarter'), hip), stand.lengths, 'quarter')), 'quarter')
}

/** The longest step each leg can take while the body looks that way, on the floor. */
export function strideLimits(stand: Stand, look: Look = RIGHT): number[] {
  const { camera, lengths, legs } = stand
  const whole = lengths[0] + lengths[1]
  return legs.map(({ hip, home }, leg) => {
    // Along the body the same on every side of it, but not across the depth of a quarter view.
    const d = camera === 'quarter' ? less(seen(homeAt(stand, leg, look), camera), hipAt(stand, leg, look)) : camera === 'side' ? { x: home.x - hip.x, y: stand.rise - hip.y } : less(home, hip)
    const way = camera === 'quarter' ? { x: Math.cos(look.angle), y: Math.sin(look.angle) / 2 } : { x: 1, y: 0 }
    const [along, e] = [d.x * way.x + d.y * way.y, way.x ** 2 + way.y ** 2]
    return 4 * (Math.sqrt(Math.max(0, along ** 2 + e * (whole ** 2 - d.x ** 2 - d.y ** 2))) - Math.abs(along)) / e
  })
}

/** Eight ways round. */
const WAYS = Array.from({ length: 8 }, (_, i) => i * Math.PI / 4).map((angle): Look => ({ angle, flip: Math.cos(angle) < -1e-9 ? -1 : 1 }))

/** For each leg the longest step it can take whichever way the body goes. */
export function shortestLimits(stand: Stand): number[] {
  const ways = (stand.camera === 'quarter' ? WAYS : WAYS.slice(0, 1)).map((look) => strideLimits(stand, look))
  return stand.legs.map((_, leg) => Math.min(...ways.map((limit) => limit[leg])))
}

/** Rounding does not choose between two legs that are as deep. */
function legDepth(home: Spot, look: Look): number {
  return Math.round(turned(home, look).y * 1000) / 1000
}

export function legLight({ camera, legs }: Stand, leg: number, look: Look, unit: number): number {
  if (camera === 'top-down') return 1
  if (camera === 'side') return leg % 2 ? 1 : 0.72
  const depth = legDepth(legs[leg].home, look)
  return 0.82 + 0.18 * clamp(1 + (depth - NEARER) / (8 * unit), 0, 1)
}

/** The legs from back to front, split by whether they are behind the body. */
export function legOrder({ camera, legs }: Stand, look: Look): { behind: number[]; before: number[] } {
  const all = legs.map((_, leg) => leg)
  if (camera === 'top-down') return { behind: all, before: [] }
  if (camera === 'side') return { behind: all.filter((leg) => leg % 2 === 0), before: all.filter((leg) => leg % 2) }
  const deep = legs.map(({ home }) => legDepth(home, look))
  const order = all.toSorted((a, b) => deep[a] - deep[b] || a - b)
  return { behind: order.filter((leg) => deep[leg] <= NEARER), before: order.filter((leg) => deep[leg] > NEARER) }
}
