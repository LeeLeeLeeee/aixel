/**
 * W222: how the game steps a body on legs (`walk_trail.gd`), for the preview: one fixed tick at a time, in source px, on
 * an open floor. Angles are clockwise from the right, y goes down. A foot that is down stays where it is on the floor.
 * W223: in a quarter view too, with every place on the floor as it is and not as it is seen, and from the side
 * (`side_trail.gd`), where the body is turned over at once and the floor is one line.
 */
import type { AssetViewpoint } from '../../../../shared/mannequin'
import type { WalkTrail } from '../../../../shared/trail'
import { flat, hipAt, homeAt, seen, standOf, strideLimits, type Stand } from '../../../../shared/trailStand'
import { clamp, type Spot } from './trailGeometry'
import { layLeg, type LegLay } from './walkGeometry'

export const TICK = 1 / 60
// The numbers are the game's own (`walk_trail.gd`), so both come to the same feet after many ticks.
const TURN_RATE = 12
const TURN_MAX = 9.4248
/** A step this near its end is down, and two groups this near each other are off alike: rounding does not choose. */
const CLOSE = 0.001
const SETTLE = 0.12
/** Of a stride: a quarter of it up from the floor, seen from 50° above, from 30° and from the side. */
const LIFT: Record<AssetViewpoint, number> = { 'top-down': 0.1607, quarter: 0.2165, side: 0.25 }

export interface Gait extends Stand {
  /** How far a foot is to go in one step; the legs may not allow it. */
  stride: number
  radius: number
  /** One source px. */
  unit: number
}
export const groupOf = (leg: number): number => (Math.floor(leg / 2) + leg % 2) % 2

export interface Walker {
  at: Spot
  angle: number
  /** −1 while it looks left: the picture is turned over so its top stays up. */
  flip: 1 | -1
  feet: Spot[]
  group: 0 | 1
  done: number
  up: boolean
  first: boolean
}

const length = ({ x, y }: Spot): number => Math.hypot(x, y)
const add = (a: Spot, b: Spot, by = 1): Spot => ({ x: a.x + b.x * by, y: a.y + b.y * by })
const less = (a: Spot, b: Spot): Spot => add(a, b, -1)

export function gaitOf(trail: WalkTrail, camera: AssetViewpoint = 'top-down'): Gait {
  const stand = standOf(trail, camera)
  return { ...stand, stride: trail.stride, unit: 1, radius: stand.legs.reduce((sum, { home }) => sum + length(home), 0) / stand.legs.length }
}

/** The longest step all legs can take the way the body looks, and the one they do take. */
function strides(gait: Gait, look: Pick<Walker, 'angle' | 'flip'>): { limit: number; stride: number } {
  const limit = Math.min(...strideLimits(gait, look))
  return { limit, stride: Math.min(gait.stride, limit) }
}

export function standing(gait: Gait, at: Spot, angle = 0): Walker {
  const flip = Math.cos(angle) < 0 ? -1 : 1
  return { at, angle, flip, feet: gait.legs.map((_, leg) => add(at, homeAt(gait, leg, { angle, flip }))), group: 0, done: 0, up: false, first: false }
}

/** One tick later: the body walked by `walk` over the floor, and the feet it needed to put forward went with it. */
export function stepWalker(gait: Gait, before: Walker, walk: Spot): Walker {
  const { camera, legs, radius, lengths, unit } = gait
  const now: Walker = { ...before, feet: [...before.feet] }
  const from = before.at
  const gone = length(walk)
  let turn = 0
  if (camera === 'side') {
    if (walk.x * now.flip < 0) turnRound(now)
  } else if (gone) {
    const raw = Math.atan2(walk.y, walk.x) - now.angle
    let diff = Math.atan2(Math.sin(raw), Math.cos(raw))
    if (Math.abs(diff) > Math.PI - 0.01) diff = Math.PI
    turn = Math.abs(diff) < 0.001 ? diff : clamp(diff * TURN_RATE * TICK, -TURN_MAX * TICK, TURN_MAX * TICK)
    now.angle += turn
  }
  if (Math.cos(now.angle) * now.flip < -0.17) {
    now.flip = now.flip === 1 ? -1 : 1
    // The same feet stay where they stand; the left one is the right one's now.
    for (let i = 0; i < legs.length; i += 2) [now.feet[i], now.feet[i + 1]] = [now.feet[i + 1], now.feet[i]]
    now.group = now.group ? 0 : 1
  }
  const { limit, stride } = strides(gait, now)
  const homes = legs.map((_, leg) => homeAt(gait, leg, now))
  const half = Math.max(stride / 2, Math.min(gone / TICK * 0.08, limit / 2), 2 * unit)
  const lead = gone ? { x: walk.x / gone * half / 2, y: walk.y / gone * half / 2 } : { x: 0, y: 0 }
  const goal = (i: number, at: Spot): Spot => add(add(at, homes[i]), lead)
  const off = (group: number, at: Spot): number => Math.max(...legs.map((_, i) => groupOf(i) === group ? length(less(now.feet[i], goal(i, at))) : 0))
  // Seen at a slant the feet are far out on the floor: turning alone does not hurry them past the quickest step.
  const round = 0.5 * radius * Math.abs(turn) / half
  const asked = gone / half + (camera === 'quarter' ? Math.min(round, TICK / 0.08) : round)
  const whole = gone ? asked : Math.max(asked, TICK / SETTLE)
  let left = whole
  while (left > 0) {
    let at = add(from, walk, 1 - left / whole)
    if (!now.up) {
      if (gone) now.group = off(1, at) > off(0, at) + CLOSE ? 1 : 0
      else {
        const group = ([now.group ? 0 : 1, now.group] as const).find((own) => off(own, at) > Math.max(unit, stride / 8))
        if (group === undefined) break
        now.group = group
      }
      Object.assign(now, { done: 0, up: true, first: gone > 0 })
    }
    const rate = now.first ? 2 : 1
    const by = Math.min(1 - now.done, left * rate)
    left -= by / rate
    if (left < 1e-9) left = 0
    at = add(from, walk, 1 - left / whole)
    const share = by / (1 - now.done)
    now.done += by
    const landed = now.done >= 1 - CLOSE
    legs.forEach((_, i) => {
      if (groupOf(i) === now.group) now.feet[i] = landed ? goal(i, at) : add(now.feet[i], less(goal(i, at), now.feet[i]), share)
    })
    if (landed) Object.assign(now, { done: 0, first: false, up: gone > 0, group: gone ? now.group ? 0 : 1 : now.group })
  }
  now.at = add(from, walk)
  const reach = lengths[0] + lengths[1]
  now.feet = now.feet.map((foot, i) => {
    const hip = add(seen(now.at, camera), hipAt(gait, i, now))
    const out = less(seen(foot, camera), hip)
    const far = length(out)
    if (far <= reach) return foot
    if (camera !== 'side') return flat(add(hip, out, reach / far), camera)
    const wide = Math.sqrt(Math.max(0, reach ** 2 - out.y ** 2))
    return { x: clamp(foot.x, hip.x - wide, hip.x + wide), y: foot.y }
  })
  return now
}

/** From the side: turned over on the spot. The feet stay where they stand, so the front pairs take over those of the hind ones. */
export function turnRound(now: Walker): void {
  now.flip = now.flip === 1 ? -1 : 1
  now.angle = now.flip === 1 ? 0 : Math.PI
  const count = now.feet.length
  if (count > 2) now.feet = now.feet.map((_, leg) => now.feet[count - 2 - Math.floor(leg / 2) * 2 + leg % 2])
  if (count % 4 === 0) now.group = now.group ? 0 : 1
}

/** The legs as they are seen, a stepping foot lifted. `side`: which way the knee goes on screen. */
export function walkerLegs(gait: Gait, walker: Walker): (LegLay & { side: 1 | -1 })[] {
  const { camera, legs, lengths } = gait
  const lift = walker.up ? LIFT[camera] * strides(gait, walker).stride * Math.sin(Math.PI * walker.done) : 0
  return legs.map(({ bend }, i) => {
    const side = bend * walker.flip as 1 | -1
    const foot = seen(walker.feet[i], camera)
    const hip = hipAt(gait, i, walker)
    const to = groupOf(i) === walker.group ? { x: foot.x, y: foot.y - lift } : foot
    return { side, ...layLeg(add(seen(walker.at, camera), hip), to, lengths, side, camera === 'side' ? undefined : less(seen(homeAt(gait, i, walker), camera), hip)) }
  })
}
