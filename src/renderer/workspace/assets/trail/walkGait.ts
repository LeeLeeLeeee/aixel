/**
 * W222: how the game steps a body on legs (`walk_trail.gd`), for the preview: one fixed tick at a time, in source px, on
 * an open floor. Angles are clockwise from the right, y goes down. A foot that is down stays where it is on the floor.
 */
import { WALK_REACH, type WalkTrail } from '../../../../shared/trail'
import { clamp, type Spot } from './trailGeometry'
import { layLeg, type LegLay } from './walkGeometry'

export const TICK = 1 / 60
// The numbers are the game's own (`walk_trail.gd`), so both come to the same feet after many ticks.
const TURN_RATE = 12
const TURN_MAX = 9.4248
/** A step this near its end is down, and two groups this near each other are off alike: rounding does not choose. */
const CLOSE = 0.001
const SETTLE = 0.12
/** Of a stride: a quarter of it up from the floor, seen from 50° above. */
const LIFT = 0.1607

export interface Gait {
  legs: { hip: Spot; home: Spot; bend: 1 | -1; group: 0 | 1 }[]
  lengths: readonly [number, number]
  /** How far a foot goes in one step, no farther than the legs allow. */
  stride: number
  limit: number
  radius: number
}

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

export function gaitOf({ body, head, tail, legs, stride }: WalkTrail): Gait {
  const own = ({ front, back }: WalkTrail['head']): number => Math.hypot(front[0] - back[0], front[1] - back[1])
  const lengths = [own(head), own(tail)] as const
  const whole = lengths[0] + lengths[1]
  const local = ([x, y]: readonly [number, number]): Spot => ({ x: x + 0.5 - body.width / 2, y: y + 0.5 - body.height / 2 })
  let limit = Infinity
  const laid = legs.map(({ hip: from, foot, bend }, i) => {
    const hip = local(from)
    const out = less(local(foot), hip)
    const far = length(out)
    const reach = clamp(far, Math.abs(lengths[0] - lengths[1]), WALK_REACH * whole)
    const d = far ? { x: out.x * reach / far, y: out.y * reach / far } : { x: 0, y: reach }
    limit = Math.min(limit, 4 * (Math.sqrt(whole ** 2 - d.y ** 2) - Math.abs(d.x)))
    return { hip, home: add(hip, d), bend, group: (Math.floor(i / 2) + i % 2) % 2 as 0 | 1 }
  })
  return { legs: laid, lengths, limit, stride: Math.min(stride, limit), radius: laid.reduce((sum, { home }) => sum + length(home), 0) / laid.length }
}

/** From the body's own way round to the floor's. */
export function onFloor({ angle, flip }: Pick<Walker, 'angle' | 'flip'>, { x, y }: Spot): Spot {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
  return { x: x * cos - y * flip * sin, y: x * sin + y * flip * cos }
}

export function standing(gait: Gait, at: Spot, angle = 0): Walker {
  const flip = Math.cos(angle) < 0 ? -1 : 1
  return { at, angle, flip, feet: gait.legs.map(({ home }) => add(at, onFloor({ angle, flip }, home))), group: 0, done: 0, up: false, first: false }
}

/** One tick later: the body walked by `walk`, and the feet it needed to put forward went with it. */
export function stepWalker(gait: Gait, before: Walker, walk: Spot): Walker {
  const { legs, stride, limit, radius, lengths } = gait
  const now: Walker = { ...before, feet: [...before.feet] }
  const from = before.at
  const gone = length(walk)
  let turn = 0
  if (gone) {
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
  const half = Math.max(stride / 2, Math.min(gone / TICK * 0.08, limit / 2), 2)
  const lead = gone ? { x: walk.x / gone * half / 2, y: walk.y / gone * half / 2 } : { x: 0, y: 0 }
  const goal = (i: number, at: Spot): Spot => add(add(at, onFloor(now, legs[i].home)), lead)
  const off = (group: number, at: Spot): number => Math.max(...legs.map((leg, i) => leg.group === group ? length(less(now.feet[i], goal(i, at))) : 0))
  const asked = (gone + 0.5 * radius * Math.abs(turn)) / half
  const whole = gone ? asked : Math.max(asked, TICK / SETTLE)
  let left = whole
  while (left > 0) {
    let at = add(from, walk, 1 - left / whole)
    if (!now.up) {
      if (gone) now.group = off(1, at) > off(0, at) + CLOSE ? 1 : 0
      else {
        const group = ([now.group ? 0 : 1, now.group] as const).find((own) => off(own, at) > Math.max(1, stride / 8))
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
    legs.forEach(({ group }, i) => {
      if (group === now.group) now.feet[i] = landed ? goal(i, at) : add(now.feet[i], less(goal(i, at), now.feet[i]), share)
    })
    if (landed) Object.assign(now, { done: 0, first: false, up: gone > 0, group: gone ? now.group ? 0 : 1 : now.group })
  }
  now.at = add(from, walk)
  const reach = lengths[0] + lengths[1]
  now.feet = now.feet.map((foot, i) => {
    const hip = add(now.at, onFloor(now, legs[i].hip))
    const out = less(foot, hip)
    const far = length(out)
    return far > reach ? add(hip, out, reach / far) : foot
  })
  return now
}

/** The legs as they are drawn, a stepping foot lifted. `side`: which way the knee goes on screen. */
export function walkerLegs({ legs, lengths, stride }: Gait, walker: Walker): (LegLay & { side: 1 | -1 })[] {
  const lift = walker.up ? LIFT * stride * Math.sin(Math.PI * walker.done) : 0
  return legs.map(({ hip, home, bend, group }, i) => {
    const side = bend * walker.flip as 1 | -1
    const foot = walker.feet[i]
    const to = group === walker.group ? { x: foot.x, y: foot.y - lift } : foot
    return { side, ...layLeg(add(walker.at, onFloor(walker, hip)), to, lengths, side, onFloor(walker, less(home, hip))) }
  })
}
