/**
 * W222: how the game steps a body on legs (`walk_trail.gd`), for the preview: one fixed tick at a time, in source px, on
 * an open floor. Angles are clockwise from the right, y goes down. A foot that is down stays where it is on the floor.
 * W223: in a quarter view too, with every place on the floor as it is and not as it is seen, and from the side
 * (`side_trail.gd`), where the body is turned over at once and the floor is one line.
 */
import type { AssetViewpoint } from '../../../../shared/mannequin'
import type { WalkTrail } from '../../../../shared/trail'
import { flat, hipAt, homeAt, paintedFromAbove, seen, standOf, strideLimits, type Stand } from '../../../../shared/trailStand'
import { clamp, type Spot } from './trailGeometry'
import { layLeg, type LegLay } from './walkGeometry'

export const TICK = 1 / 60
// The numbers are the game's own (`walk_trail.gd`), so both come to the same feet after many ticks.
const TURN_RATE = 12
const TURN_MAX = 9.4248
/** A step this near its end is down, and two groups this near each other are off alike: rounding does not choose. */
const CLOSE = 0.001
const SETTLE = 0.12
/** Maximum lift, in fractions of the stride on screen. */
const LIFT: Record<AssetViewpoint, number> = { 'top-down': 0.06, quarter: 0.2165, side: 0.25 }
const STAGGER = 0.18

export interface Gait extends Stand {
  /** How far a foot is to go in one step; the legs may not allow it. */
  stride: number
  radius: number
  sideLow: number
  sideArt: boolean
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
  /** Facing when this group started, to keep side-view timing through a turn. */
  stepSide: 1 | -1
  motion: number
  /** The body and hips move together in screen px while feet stay on the floor. */
  shift: Spot
}

const length = ({ x, y }: Spot): number => Math.hypot(x, y)
const add = (a: Spot, b: Spot, by = 1): Spot => ({ x: a.x + b.x * by, y: a.y + b.y * by })
const less = (a: Spot, b: Spot): Spot => add(a, b, -1)
const ease = (u: number): number => u ** 2 * (3 - 2 * u)

export function gaitOf(trail: WalkTrail, camera: AssetViewpoint = 'top-down'): Gait {
  const stand = standOf(trail, camera)
  const sideLow = camera === 'side' ? Math.min(0.3 * stand.rise, stand.rise - trail.body.height / 2) : 0
  const sideArt = camera === 'side' && !paintedFromAbove(trail.legs)
  return { ...stand, stride: trail.stride, unit: 1, sideLow, sideArt, radius: stand.legs.reduce((sum, { home }) => sum + length(home), 0) / stand.legs.length }
}

/** The longest step all legs can take the way the body looks, and the one they do take. */
function strides(gait: Gait, look: Pick<Walker, 'angle' | 'flip'>): { limit: number; stride: number } {
  const limit = Math.min(...strideLimits(gait, look))
  return { limit, stride: Math.min(gait.stride, limit) }
}

export function standing(gait: Gait, at: Spot, angle = 0): Walker {
  const flip = Math.cos(angle) < 0 ? -1 : 1
  return {
    at, angle, flip, feet: gait.legs.map((_, leg) => add(at, homeAt(gait, leg, { angle, flip }))),
    group: 0, done: 0, up: false, first: false, stepSide: flip, motion: 0, shift: { x: 0, y: 0 }
  }
}

function swingWindow({ camera, legs, sideArt }: Gait, walker: Walker, leg: number): { start: number; end: number } {
  if (legs.length < 6 || (camera === 'side' && !sideArt)) return { start: 0, end: 1 }
  const pair = Math.floor(leg / 2) / (legs.length / 2 - 1)
  const start = STAGGER * (camera === 'side' && walker.stepSide === walker.flip ? pair : 1 - pair)
  return { start, end: start + (1 - STAGGER) }
}

function swingProgress(phase: number, start: number, end: number): number {
  return clamp((phase - start) / (end - start), 0, 1)
}

function liftedFoot(gait: Gait, walker: Walker, leg: number, stride: number): Spot {
  const foot = seen(walker.feet[leg], gait.camera)
  if (!walker.up || groupOf(leg) !== walker.group) return foot
  const { start, end } = swingWindow(gait, walker, leg)
  const u = swingProgress(walker.done, start, end)
  if (gait.camera === 'side') return { x: foot.x, y: foot.y - LIFT.side * stride * Math.sin(Math.PI * u) ** 2 }
  const v = u <= 0.42 ? 0.5 * u / 0.42 : 0.5 + 0.5 * (u - 0.42) / 0.58
  return { x: foot.x, y: foot.y - LIFT[gait.camera] * stride * 16 * v ** 2 * (1 - v) ** 2 }
}

export function walkerMiddle(gait: Gait, walker: Walker): Spot {
  const { x, y } = add(seen(walker.at, gait.camera), walker.shift)
  return { x, y: y - gait.rise }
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
  const reach = lengths[0] + lengths[1]
  const homes = legs.map((_, leg) => homeAt(gait, leg, now))
  const half = Math.max(stride / 2, Math.min(gone / TICK * 0.08, limit / 2), 2 * unit)
  const lead = gone ? { x: walk.x / gone * half / 2, y: walk.y / gone * half / 2 } : { x: 0, y: 0 }
  const goal = (i: number, at: Spot): Spot => {
    const foot = add(add(at, homes[i]), lead)
    if (camera !== 'side') return foot
    const hip = add(at, hipAt(gait, i, now))
    const wide = Math.sqrt(Math.max(0, reach ** 2 - (foot.y - hip.y) ** 2))
    return { x: clamp(foot.x, hip.x - wide, hip.x + wide), y: foot.y }
  }
  const off = (group: number, at: Spot): number => Math.max(...legs.map((_, i) => groupOf(i) === group ? length(less(now.feet[i], goal(i, at))) : 0))
  // Seen at a slant the feet are far out on the floor: turning alone does not hurry them past the quickest step.
  const round = Math.abs(turn) > 0.0001 ? 0.5 * radius * Math.abs(turn) / half : 0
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
      Object.assign(now, { done: 0, up: true, first: gone > 0, stepSide: now.flip })
    }
    const phase = now.done
    const startedAt = at
    const rate = now.first ? 2 : 1
    const by = Math.min(1 - phase, left * rate)
    left -= by / rate
    if (left < 1e-9) left = 0
    at = add(from, walk, 1 - left / whole)
    now.done += by
    const landed = now.done >= 1 - CLOSE
    const after = landed ? 1 : now.done
    legs.forEach((_, i) => {
      if (groupOf(i) !== now.group) return
      const { start, end } = swingWindow(gait, now, i)
      if (phase >= end || after <= start) return
      // Sample the body's position at contact when the step ends within one tick.
      const when = after >= end ? add(startedAt, less(at, startedAt), clamp((end - phase) / by, 0, 1)) : at
      const extra = camera !== 'side' && gone ? half * (1 - end) / (gone * rate) : 0
      const target = add(goal(i, when), walk, extra)
      if (after >= end) {
        now.feet[i] = target
        return
      }
      const advanced = ease(swingProgress(phase, start, end))
      const next = ease(swingProgress(now.done, start, end))
      now.feet[i] = add(now.feet[i], less(target, now.feet[i]), (next - advanced) / (1 - advanced))
    })
    if (landed) Object.assign(now, { done: 0, first: false, up: gone > 0, group: gone ? now.group ? 0 : 1 : now.group, stepSide: now.flip })
  }
  now.at = add(from, walk)
  const floor = seen(now.at, camera)
  const wave = Math.sin(Math.PI * now.done) ** 2
  if (camera === 'side') {
    const compression = Math.min(1.5 * unit, stride / 10, gait.sideLow)
    const load = gone ? compression * wave : Math.max(0, before.shift.y - compression * TICK / SETTLE)
    now.shift = { x: 0, y: load }
    if (gone && now.flip !== now.stepSide) {
      let needed = 0
      const at = add(floor, now.shift)
      now.feet.forEach((foot, i) => {
        const { start, end } = swingWindow(gait, now, i)
        if (now.up && groupOf(i) === now.group && now.done >= start && now.done < end) return
        const line = less(foot, add(at, hipAt(gait, i, now)))
        const high = Math.sqrt(Math.max(0, reach ** 2 - line.x ** 2))
        needed = Math.max(needed, line.y - high)
      })
      now.shift.y = Math.min(load + needed, compression)
    }
  }
  now.feet = now.feet.map((foot, i) => {
    const hip = add(floor, hipAt(gait, i, now))
    if (camera === 'side') hip.y += now.shift.y
    const out = less(seen(foot, camera), hip)
    const far = length(out)
    if (far <= reach) return foot
    if (camera !== 'side') return flat(add(hip, out, reach / far), camera)
    const wide = Math.sqrt(Math.max(0, reach ** 2 - out.y ** 2))
    return { x: clamp(foot.x, hip.x - wide, hip.x + wide), y: foot.y }
  })
  if (camera !== 'side') {
    now.motion = gone ? Math.min(1, before.motion + TICK / 0.1) : 0
    const side = now.group === 0 ? now.flip : -now.flip
    const across = camera === 'quarter' ? { x: 0, y: -1 } : { x: -side * Math.sin(now.angle), y: side * Math.cos(now.angle) }
    const prior = length(before.shift)
    const wanted = gone ? Math.min(stride / 10, 1.75 * unit) * wave * now.motion
      : Math.max(0, prior - 1.75 * unit * TICK / SETTLE)
    now.shift = { x: 0, y: 0 }
    if (wanted > 0) {
      const direction = gone ? across : { x: before.shift.x / prior, y: before.shift.y / prior }
      const reachShift = legs.map((_, i) => {
        const hip = add(floor, hipAt(gait, i, now))
        const line = less(liftedFoot(gait, now, i, stride), hip)
        const dot = line.x * direction.x + line.y * direction.y
        return dot + Math.sqrt(Math.max(0, reach ** 2 - line.x ** 2 - line.y ** 2 + dot ** 2))
      })
      now.shift = add(now.shift, direction, Math.max(0, Math.min(wanted, ...reachShift)))
    }
  }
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
  const { stride } = strides(gait, walker)
  const at = add(seen(walker.at, camera), walker.shift)
  const pose = legs.map(({ bend }, i) => {
    const side = bend * walker.flip as 1 | -1
    const hip = hipAt(gait, i, walker)
    return { side, ...layLeg(add(at, hip), liftedFoot(gait, walker, i, stride), lengths, side, camera === 'side' ? undefined : less(seen(homeAt(gait, i, walker), camera), hip)) }
  })
  if (gait.sideArt) for (let i = 0; i < pose.length; i += 2) {
    const knee = pose[i].knee
    knee.x -= walker.flip * Math.max(0, 4 * gait.unit - length(less(knee, pose[i + 1].knee))) / 2
  }
  return pose
}
