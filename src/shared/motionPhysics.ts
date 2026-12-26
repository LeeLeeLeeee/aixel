/**
 * W233: whether a motion moves as a body with weight would, cut by cut. It reads what the pose sheet and the game show
 * (`projectMotion`, the proportions measured from the picture), never the name of the body: 부위, 닿는 곳 and 바닥 맞춤
 * decide which checks apply. Heights and distances are in 키 단위; the game's own size turns them into meters. Pure.
 */
import { Quaternion, Vector3 } from 'three'
import rules from '../../resources/rules/motionPhysics.json'
import { bodyPoints, massOf, spreadAbout, turnedAbout, type BodyMass, type BodyPoints } from './bodyMass'
import { motionGround } from './bodyMotion'
import type { BodyGameSize } from './bodySize'
import { bodyPlanFor } from './bodyPlan'
import { legShape } from './gaits'
import { defaultView, type MannequinFit } from './mannequin'
import { partMask, posedModel, type PosedModel } from './mannequinModel'
import { cutInAir, cutStarts, motionLength, type MotionDoc } from './mannequinMotion'
import { basisOf } from './motionTemplates'
import { projectMotion } from './motionPoseChecks'
import type { PoseSize } from './motionPlan'

export type Feel = 'real' | 'game' | 'big'

export type PhysicsCheck = 'arc' | 'drift' | 'spin' | 'crouch' | 'landing' | 'air' | 'balance' | 'slip' | 'stretch' | 'sink' | 'limits' | 'jerk' | 'seam'

export interface PhysicsIssue {
  /** The cut to look at, and the next one when it is about the way between the two. */
  cut: number
  to?: number
  /** 「공중에 멈춤」. */
  text: string
  amount: number
  unit: '키' | '°' | 's' | '배' | '%'
}

export interface MotionAdvice {
  kind: 'gap' | 'weight' | 'prepare' | 'recover' | 'timing'
  cut: number
  to?: number
  text: string
}

export interface PhysicsResult {
  /** Notes for the animator. Never scored or automatically fixed. */
  advice: MotionAdvice[]
  /** The middle of the body at each cut's start (키; z goes along with the motion's own travel, `here` is z as shown in place). */
  path: { ms: number; x: number; y: number; z: number; here: number; air: boolean }[]
  /** Each leap as one gravity would throw it, in place: points from where it leaves the floor to where it lands. */
  throws: { cuts: number[]; points: { x: number; y: number; z: number }[] }[]
  /** The strength (× real) that fits every leap best, and the one used within the chosen 느낌; null without a leap. */
  gravity: { best: number; used: number } | null
  /** Where one gravity would put the middle in the air, by cut. */
  arc: Record<number, number>
  /** `null`: 해당 없음, with why. */
  checks: Record<PhysicsCheck, PhysicsIssue[] | null>
  notes: Partial<Record<PhysicsCheck, string>>
}

const { value: TOUCH } = rules.touch

export interface Cut {
  body: BodyMass
  points: BodyPoints
  model: PosedModel
  /** Seconds. */
  t: number
  span: number
  /** World place of the middle, the motion's travel added at an even pace. */
  at: Vector3
  low: number
  contact: BodyPoints['edges']
}

/** Meters one 키 unit of this body is in the game. */
export function metersPerUnit(fit: MannequinFit, given?: BodyGameSize): number {
  const size = given ?? bodyPlanFor(fit).gameSize ?? { measure: 'height', times: 1 }
  const person = rules.personMeters.value * size.times
  if (size.measure === 'height') return person
  const zs = bodyPoints(fit, posedModel(fit)).edges.map(({ at }) => at.z)
  return person / (Math.max(...zs) - Math.min(...zs))
}

/** The hull of points on the floor, counter-clockwise. */
function hull(points: Vector3[]): [number, number][] {
  const all = points.map(({ x, z }): [number, number] => [x, z]).sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const cross = (o: number[], a: number[], b: number[]): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const half = (list: [number, number][]): [number, number][] => {
    const out: [number, number][] = []
    for (const p of list) {
      while (out.length > 1 && cross(out.at(-2)!, out.at(-1)!, p) <= 0) out.pop()
      out.push(p)
    }
    return out.slice(0, -1)
  }
  return all.length < 3 ? all : [...half(all), ...half([...all].reverse())]
}

/** How far a floor point is outside the hull; 0 inside. */
function outside(shape: [number, number][], x: number, z: number): number {
  if (!shape.length) return Infinity
  let inside = shape.length > 2
  let best = Infinity
  shape.forEach(([ax, az], i) => {
    const [bx, bz] = shape[(i + 1) % shape.length]
    if ((bx - ax) * (z - az) - (bz - az) * (x - ax) < 0) inside = false
    const l2 = (bx - ax) ** 2 + (bz - az) ** 2
    const u = l2 ? Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / l2)) : 0
    best = Math.min(best, Math.hypot(x - ax - u * (bx - ax), z - az - u * (bz - az)))
  })
  return inside ? 0 : best
}

/** Cuts in the air one after another, with the standing cuts on either side (times unrolled over a loop's seam). */
export interface Leap { cuts: { i: number; t: number }[]; before: { i: number; t: number } | null; after: { i: number; t: number } | null }

export function leapsOf(cuts: Cut[], loop: boolean, total: number): Leap[] {
  const n = cuts.length
  const flying = (i: number): boolean => !cuts[i].contact.length
  const first = loop ? cuts.findIndex((_, i) => !flying(i)) : 0
  if (first < 0) return [{ cuts: cuts.map(({ t }, i) => ({ i, t })), before: null, after: null }]
  const at = (k: number): { i: number; t: number } => ({ i: k % n, t: cuts[k % n].t + Math.floor(k / n) * total })
  const out: Leap[] = []
  for (let k = first; k < first + n; k++) {
    if (!flying(k % n)) continue
    const from = k
    while (k + 1 < first + n && flying((k + 1) % n)) k++
    out.push({
      cuts: Array.from({ length: k - from + 1 }, (_, j) => at(from + j)),
      before: from > first || loop ? at(from - 1) : null,
      after: k + 1 < first + n || loop ? at(k + 1) : null
    })
  }
  return out
}

/** What a thrown body must meet, as heights over time: equal in the air, and no lower or higher where the floor joins in. */
export interface Mark { t: number; h: number; kind: 'at' | 'below' | 'above'; i: number }

export function marksOf(cuts: Cut[], { cuts: air, before, after }: Leap, g: number): Mark[] {
  const marks = air.map(({ i, t }): Mark => ({ i, t, h: cuts[i].at.y, kind: 'at' }))
  const [first, last] = [air[0], air.at(-1)!]
  // The floor only pushes up, so a standing body is never under where the same throw would have it.
  if (before) {
    const dt = first.t - before.t
    marks.push({ i: before.i, t: before.t, h: cuts[before.i].at.y, kind: 'below' })
    // Pushed off evenly from rest, half way through the standing cut it cannot be moving faster than this.
    marks.push({ i: first.i, t: first.t - dt / 2, h: cuts[before.i].at.y - g * dt * dt / 8, kind: 'above' })
  }
  if (after) {
    marks.push({ i: after.i, t: after.t, h: cuts[after.i].at.y, kind: 'below' })
    // Still shown off the floor half way through its last cut.
    marks.push({ i: last.i, t: (last.t + after.t) / 2, h: cuts[last.i].at.y - cuts[last.i].low, kind: 'above' })
  }
  return marks
}

/** The throw under `g` nearest to the marks, and how far each is off. */
export function throwFor(marks: Mark[], g: number): { off: number[]; height: (t: number) => number; cost: number } {
  const t0 = marks[0].t
  const offAt = ({ t, h, kind }: Mark, h0: number, v: number): number => {
    const gap = h - (h0 + v * (t - t0) - g * (t - t0) ** 2 / 2)
    return kind === 'at' ? gap : kind === 'below' ? Math.min(0, gap) : Math.max(0, gap)
  }
  let [h0, v] = [marks[0].h, 0]
  for (let pass = 0; pass < 25; pass++) {
    let [a, b, c, p, q] = [1e-9, 0, 1e-9, 0, 0]
    for (const mark of marks) {
      const off = offAt(mark, h0, v)
      if (mark.kind !== 'at' && !off) continue
      const dt = mark.t - t0
      a += 1; b += dt; c += dt * dt; p += off; q += off * dt
    }
    const det = a * c - b * b
    const [dh, dv] = Math.abs(det) > 1e-12 ? [(p * c - q * b) / det, (q * a - p * b) / det] : [p / a, 0]
    h0 += dh; v += dv
    if (Math.abs(dh) + Math.abs(dv) < 1e-9) break
  }
  const off = marks.map((mark) => offAt(mark, h0, v))
  return { off, height: (t) => h0 + v * (t - t0) - g * (t - t0) ** 2 / 2, cost: off.reduce((sum, d) => sum + d * d, 0) }
}

const turnWords = (by: number, open: number): string => by > 0 ? open > 1.1 ? '몸을 폈는데 더 빨리 돎' : '너무 빨리 돎' : open < 0.9 ? '몸을 말았는데 더 천천히 돎' : '너무 천천히 돎'

export interface PhysicsOptions { size?: PoseSize; gameSize?: BodyGameSize; feel?: Feel; amount?: number }

/** What the checks and 「고치기」 both read: the body of every cut, on the lengths it is drawn with. */
export function measureMotion(fit: MannequinFit, doc: MotionDoc, { size, gameSize, amount = 0 }: PhysicsOptions = {}) {
  const side: MannequinFit = { ...fit, newWalk: undefined, view: defaultView('side', 'e') }
  const plan = bodyPlanFor(fit)
  const frames = projectMotion(side, doc, amount)
  const meters = metersPerUnit(fit, gameSize)
  const real = 9.81 / meters
  const starts = cutStarts(doc.cuts)
  // The unadjusted positions are used to measure each planted sole’s slip.
  const poses = frames.map(({ pose }) => posedModel(side, pose, motionGround(doc)))
  const total = motionLength(doc.cuts) / 1000
  const n = frames.length
  const legs = size?.leg ?? 1
  const travel = doc.travel * (doc.from?.basis.leg ? basisOf(fit).leg / doc.from.basis.leg : 1) * legs
  const grounded = motionGround(doc) !== 'none' && (plan.contacts.length > 0 || !!plan.contactWays)
  const cuts = frames.map(({ model }, i): Cut => {
    const points = bodyPoints(side, model, size)
    const body = massOf(points.weights)
    const t = starts[i] / 1000
    const low = Math.min(...points.edges.map((edge) => edge.low))
    return { body, points, model, t, span: doc.cuts[i].ms / 1000, at: body.middle.clone().add(new Vector3(0, 0, travel * n * t / total)), low,
      contact: grounded ? points.edges.filter((edge) => edge.low <= TOUCH) : [] }
  })
  const flagged = (i: number): boolean => cutInAir(doc.cuts[i], frames[i].pose)
  const feet = new Set(plan.contacts)
  const root = plan.parts.find(({ parent }) => !parent)!.id
  /** 구르기 and 쓰러지기 say 「뜬 컷」 for a body that lies on the floor without its feet. */
  const lies = (i: number): boolean => new Vector3(0, 1, 0).transformDirection(cuts[i].model.world.get(root)!).y < Math.SQRT1_2 ||
    cuts[i].contact.some(({ part }) => !feet.has(part))
  // The same spot of the sole in every cut: where the part touches the floor as the body stands.
  const standing = posedModel(side)
  const soles = new Map(bodyPoints(side, standing).edges.reduce((map, { part, at, low }) => {
    const [lowest, spots] = map.get(part) ?? [Infinity, []]
    return map.set(part, low < lowest - 1e-6 ? [low, [at]] : low < lowest + 1e-6 ? [lowest, [...spots, at]] : [lowest, spots])
  }, new Map<string, [number, Vector3[]]>()))
  const soleAt = (model: PosedModel, id: string): Vector3 => {
    const [, spots] = soles.get(id)!
    return spots.reduce((sum, at) => sum.add(at), new Vector3()).divideScalar(spots.length)
      .applyMatrix4(standing.world.get(id)!.clone().invert()).applyMatrix4(model.world.get(id)!)
  }
  // Read from the pose, a foot just leaving the floor counts as standing: only a flat one is held to its place.
  const stands = (i: number, id: string): boolean => doc.cuts[i].support?.includes(id) ??
    (frames[i].support.includes(id) && soleAt(poses[i], id).y - soleAt(standing, id).y < rules.flat.value)
  /** How far each foot standing in both cut `from` and `to` slid between them. */
  const slides = (from: number, to: number): { id: string; x: number; z: number }[] => plan.contacts.filter((id) => stands(from, id) && stands(to, id)).map((id) => {
    const go = soleAt(poses[to], id).sub(soleAt(poses[from], id))
    return { id, x: go.x * legs, z: go.z * legs + travel }
  })
  return { side, plan, frames, poses, cuts, real, total, travel, legs, grounded, starts, flagged, lies, slides, root }
}

/** Seconds a throw under `g` takes from `from` up to `top` and down to `to`. */
export const airTime = (from: number, top: number, to: number, g: number): number => Math.sqrt(2 * Math.max(0, top - from) / g) + Math.sqrt(2 * Math.max(0, top - to) / g)

/** What the body does between two cuts in the air, by cut: how far it turned and how spread it is. */
export function turnsOf(cuts: Cut[], leap: Leap, turn: MotionDoc['turn']) {
  const chain = [...leap.cuts, ...(leap.after ? [leap.after] : [])]
  const axis = turn === 'left' || turn === 'right' ? 'y' : 'x'
  const steps = chain.slice(1).map(({ i, t }, k) => {
    const [a, b] = [cuts[chain[k].i].body, cuts[i].body]
    return { from: chain[k].i, to: i, dt: t - chain[k].t, turn: turnedAbout(a, b, axis), spread: (spreadAbout(a, axis) + spreadAbout(b, axis)) / 2 }
  })
  const way = Math.sign(steps.reduce((sum, { turn: by }) => sum + by, 0))
  const turns = steps.map(({ turn: by }) => by * way < -90 ? by + 360 * way : by)
  const whole = turns.reduce((sum, by) => sum + by, 0)
  return { steps, way, turns, whole, spins: steps.length > 1 && Math.abs(whole) >= rules.spinTotal.value }
}

function shapeChange(side: MannequinFit, a: Cut, b: Cut): number {
  // Use the same camera for both silhouettes, independent of the editor zoom and game travel.
  const fit = { ...side, scale: 32, ground: { x: 64, y: 96 } }
  const left = partMask(fit, a.model, 128, 128).cells
  const right = partMask(fit, b.model, 128, 128).cells
  let either = 0, changed = 0
  for (let i = 0; i < left.length; i++) {
    if (!left[i] && !right[i]) continue
    either++
    if (!left[i] || !right[i]) changed++
  }
  return either ? changed / either : 0
}

export function checkPhysics(fit: MannequinFit, doc: MotionDoc, options: PhysicsOptions = {},
  displayed?: ReturnType<typeof projectMotion>): PhysicsResult {
  const { size, feel = 'game' } = options
  const { side, plan, frames, poses, cuts, real, total, travel, grounded, starts, flagged, lies, slides } = measureMotion(fit, doc, options)
  const n = cuts.length
  const checks: PhysicsResult['checks'] = { arc: null, drift: null, spin: null, crouch: null, landing: null, air: null, balance: null, slip: null, stretch: null, sink: null, limits: [], jerk: [], seam: doc.loop ? [] : null }
  const notes: PhysicsResult['notes'] = doc.loop ? {} : { seam: '반복하지 않는 동작' }
  const arc: Record<number, number> = {}
  const throws: PhysicsResult['throws'] = []
  let gravity: PhysicsResult['gravity'] = null

  const leaps = grounded ? leapsOf(cuts, doc.loop, total) : []
  if (!grounded) for (const key of ['arc', 'drift', 'spin', 'crouch', 'landing', 'air', 'balance', 'slip', 'sink'] as const) notes[key] = '바닥을 쓰지 않는 동작'
  else if (!leaps.length) for (const key of ['arc', 'drift', 'spin', 'crouch', 'landing'] as const) notes[key] = '뜨는 컷 없음'

  if (leaps.length) {
    const range = rules.feel[feel]
    const cost = (g: number): number => leaps.reduce((sum, leap) => sum + throwFor(marksOf(cuts, leap, g), g).cost, 0)
    const best = (from: number, to: number): number => {
      const tries = Array.from({ length: 61 }, (_, i) => from * (to / from) ** (i / 60))
      // The weakest of those that fit about as well: a short leap fits many.
      const costs = tries.map((k) => cost(k * real))
      const least = Math.min(...costs)
      const fits = tries.filter((_, i) => costs[i] <= least + 1e-6)
      return fits.reduce((a, b) => Math.abs(Math.log(b)) < Math.abs(Math.log(a)) ? b : a)
    }
    gravity = { best: best(0.05, 20), used: best(range.min, range.max) }
    const g = gravity.used * real
    checks.arc = []; checks.drift = []; checks.crouch = []; checks.landing = []; checks.spin = []
    const rest = bodyPoints(side, posedModel(side), size)
    const stand = massOf(rest.weights).middle.y - Math.min(...rest.edges.map(({ low }) => low))
    const near = (i: number): number | null => i >= 0 && i < n ? i : doc.loop ? (i + n) % n : null
    /** It came onto the feet it leaps from out of the air or off other feet, and the leap carries it on forward. */
    const runsInto = ({ before, after }: Leap): boolean => {
      if (!before || !after) return false
      const feetOn = new Set(cuts[before.i].contact.map(({ part }) => part))
      let from = near(before.i - 1)
      for (let k = 0; from !== null && k < n && cuts[from].contact.some(({ part }) => feetOn.has(part)); k++) from = near(from - 1)
      const far = cuts[after.i].at.z - cuts[before.i].at.z + (after.i < before.i ? travel * n : 0)
      return from !== null && far > rules.runUp.value
    }
    /** How far the middle goes down and comes up again (the less of the two) while the body stands, from cut `on` away from the leap. */
    const dipOf = (on: number, step: 1 | -1): number => {
      const [air, ys] = [cuts[near(on - step)!].at.y, [] as number[]]
      let k: number | null = on
      for (; k !== null && ys.length < 3 && cuts[k].contact.length; k = near(k + step)) ys.push(cuts[k].at.y)
      const low = Math.min(...ys)
      // The motion may end, or start, at its lowest: then only the side of the leap can be seen.
      const other = [...ys.slice(ys.indexOf(low) + 1), ...(k === null ? [] : [cuts[k].at.y])]
      return Math.min(air - low, other.length ? Math.max(...other) - low : Infinity)
    }
    for (const leap of leaps) {
      if (!leap.before && !leap.after && doc.loop) {
        checks.arc.push({ cut: 0, text: '내려오지 않고 떠 있음', amount: total, unit: 's' })
        continue
      }
      const marks = marksOf(cuts, leap, g)
      const { off, height } = throwFor(marks, g)
      for (const { i, t } of leap.cuts) arc[i] = height(t)
      const worst = new Map<number, number>()
      marks.forEach(({ i }, k) => { if (Math.abs(off[k]) > Math.abs(worst.get(i) ?? 0)) worst.set(i, off[k]) })
      const [from, to] = [leap.cuts[0], leap.after ?? leap.cuts.at(-1)!]
      const [a, b] = [cuts[from.i].at, cuts[to.i].at]
      const back = (i: number): number => travel * n * cuts[i].t / total
      throws.push({ cuts: leap.cuts.map(({ i }) => i), points: Array.from({ length: 17 }, (_, k) => {
        const u = k / 16
        return { x: a.x + (b.x - a.x) * u, y: height(from.t + (to.t - from.t) * u), z: a.z - back(from.i) + (b.z - back(to.i) - a.z + back(from.i)) * u }
      }) })
      const landed = leap.after ?? leap.cuts.at(-1)!
      const top = leap.cuts.reduce((best, { i }) => cuts[i].at.y > cuts[best].at.y ? i : best, leap.cuts[0].i)
      const hang = landed.t - leap.cuts[0].t - airTime(cuts[leap.cuts[0].i].at.y, cuts[top].at.y, cuts[landed.i].at.y, g)
      const floats = hang > rules.hang.value && gravity.best < gravity.used * 0.99 && [...worst.values()].some((by) => Math.abs(by) > rules.arc.value)
      if (floats) checks.arc.push({ cut: top, text: '공중에 멈춤', amount: hang, unit: 's' })
      else for (const [i, by] of worst) if (Math.abs(by) > rules.arc.value) checks.arc.push({ cut: i, text: by > 0 ? '몸이 너무 높음' : '몸이 너무 낮음', amount: by, unit: '키' })

      if (leap.cuts.length > 2) for (const axis of ['x', 'z'] as const) {
        const ts = leap.cuts.map(({ t }) => t), ps = leap.cuts.map(({ i, t }) => cuts[i].at[axis] + (axis === 'z' ? travel * n * (t - cuts[i].t) / total : 0))
        const [mt, mp] = [ts.reduce((a, b) => a + b) / ts.length, ps.reduce((a, b) => a + b) / ps.length]
        const slope = ts.reduce((sum, t, k) => sum + (t - mt) * (ps[k] - mp), 0) / ts.reduce((sum, t) => sum + (t - mt) ** 2, 0)
        ps.forEach((p, k) => {
          const by = p - mp - slope * (ts[k] - mt)
          if (Math.abs(by) > rules.drift.value) checks.drift!.push({ cut: leap.cuts[k].i, text: '공중에서 앞뒤로 튐', amount: by, unit: '키' })
        })
      }

      // From the first cut in the air to the landing the body turns on what it left the floor with.
      const { steps, way, turns, whole, spins } = turnsOf(cuts, leap, doc.turn)
      if (spins) {
        const share = steps.map(({ dt, spread }) => dt / spread)
        const all = share.reduce((sum, s) => sum + s, 0)
        const usual = steps.reduce((sum, { spread }) => sum + spread, 0) / steps.length
        steps.forEach(({ from, to }, k) => {
          const by = (turns[k] - whole * share[k] / all) * way
          if (Math.abs(by) > rules.spinOff.value) checks.spin!.push({ cut: from, to, text: turnWords(by, steps[k].spread / usual), amount: by, unit: '°' })
        })
      }

      const rise = Math.max(...leap.cuts.map(({ i }) => cuts[i].at.y)) - stand
      if (rise > rules.hop.value) {
        const lowest = (from: { i: number } | null, step: 1 | -1): number => {
          let low = Infinity
          for (let i = from?.i, k = 0; i !== undefined && i >= 0 && i < n && k < 3 && cuts[i].contact.length; i += step, k++) low = Math.min(low, cuts[i].at.y)
          return low
        }
        // A body already running lands and leaves on the speed it has: it only has to give under its weight and come up again.
        if (runsInto(leap)) {
          for (const [check, on, step] of [['crouch', leap.before, -1], ['landing', leap.after, 1]] as const) {
            const lack = on ? rules.dip.value - dipOf(on.i, step) : 0
            if (lack > 0) checks[check]!.push({ cut: on!.i, text: '딛는 동안 몸이 내려갔다 올라오지 않음', amount: lack, unit: '키' })
          }
          continue
        }
        const need = rise / rules.legForce.value
        const [down, up] = [stand - lowest(leap.before, -1), stand - lowest(leap.after, 1)]
        if (leap.before && down < need) checks.crouch.push({ cut: leap.before.i, text: '웅크리지 않고 뜀', amount: need - down, unit: '키' })
        if (leap.after && up < need) checks.landing.push({ cut: leap.after.i, text: '무릎을 굽히지 않고 내림', amount: need - up, unit: '키' })
      }
    }
    if (!checks.spin.length && !leaps.some(({ cuts: c }) => c.length > 1)) { checks.spin = null; notes.spin = '도는 컷 없음' }
  }

  if (grounded) {
    checks.air = []; checks.balance = []; checks.sink = []
    const lean: { by: number; way: Vector3; pace: number }[] = []
    cuts.forEach(({ contact, low, body, at, t }, i) => {
      const up = flagged(i)
      if (up && contact.length && !lies(i)) checks.air!.push({ cut: i, text: '뜬 컷인데 발이 닿음', amount: low, unit: '키' })
      if (!up && !contact.length) checks.air!.push({ cut: i, text: '딛는 컷인데 떠 있음', amount: low, unit: '키' })
      if (low < -rules.sink.value) checks.sink!.push({ cut: i, text: '바닥에 파고듦', amount: -low, unit: '키' })
      // A body said to be off its feet (구르기, 쓰러지기) is going over, not standing.
      if (!contact.length || up) return
      const shape = hull(contact.map((edge) => edge.at))
      const still = outside(shape, body.middle.x, body.middle.z)
      const near = (k: number): { t: number; at: Vector3 } | null => {
        if (k >= 0 && k < n) return { t: cuts[k].t, at: cuts[k].at }
        if (!doc.loop) return null
        const lap = Math.floor(k / n)
        return { t: cuts[(k + n) % n].t + lap * total, at: cuts[(k + n) % n].at.clone().add(new Vector3(0, 0, travel * n * lap)) }
      }
      const [prev, next] = [near(i - 1), near(i + 1)]
      const speed = (axis: 'x' | 'z', a: typeof prev, b: typeof prev): number => a && b ? (b.at[axis] - a.at[axis]) / (b.t - a.t) : 0
      const here = { t, at }
      const push = (axis: 'x' | 'z'): number => {
        const span = ((next?.t ?? t + cuts[i].span) - (prev?.t ?? t - cuts[i].span)) / 2
        return (speed(axis, here, next) - speed(axis, prev, here)) / span
      }
      const h = body.middle.y / real
      const by = Math.min(still, outside(shape, body.middle.x - h * push('x'), body.middle.z - h * push('z')))
      const mid = shape.reduce((sum, [x, z]) => sum.add(new Vector3(x, 0, z)), new Vector3()).divideScalar(shape.length)
      lean[i] = { by, way: body.middle.clone().sub(mid).setY(0).normalize(), pace: Math.sqrt(real / body.middle.y) }
    })
    // Off its feet for a moment is a step, a gallop or a fall under way; for longer the body would have gone over.
    cuts.forEach((_, first) => {
      const start = lean[first]
      const joins = (a: number, b: number): boolean => !!lean[a] && !!lean[b] && lean[a].by > rules.off.value && lean[b].by > rules.off.value && lean[a].way.dot(lean[b].way) > 0
      if (!start || start.by <= rules.off.value || (first ? joins(first - 1, first) : doc.loop && joins(n - 1, 0))) return
      let [last, time, sum] = [first, cuts[first].span, start.by * cuts[first].span]
      for (let k = first + 1; k < first + n && (doc.loop || k < n) && joins((k - 1) % n, k % n); k++) {
        last = k
        time += cuts[k % n].span
        sum += lean[k % n].by * cuts[k % n].span
      }
      const went = cuts[last % n].body.middle.clone().sub(cuts[first].body.middle).dot(start.way)
      const over = sum / time * (Math.cosh(time * start.pace) - 1) - Math.max(0, went)
      if (over > rules.balance.value) {
        const at = Array.from({ length: last - first + 1 }, (_, k) => (first + k) % n).reduce((a, b) => lean[b].by > lean[a].by ? b : a)
        checks.balance!.push({ cut: at, text: '중심이 발 밖', amount: lean[at].by, unit: '키' })
      }
    })
    if (plan.contacts.length) {
      checks.slip = []
      frames.forEach((_, i) => {
        if (i || doc.loop) for (const { x, z } of slides((i + n - 1) % n, i)) {
          const by = Math.hypot(x, z)
          if (by > rules.slip.value) checks.slip!.push({ cut: (i + n - 1) % n, to: i, text: '디딘 발이 미끄러짐', amount: by, unit: '키' })
        }
      })
    } else notes.slip = '미끄러지거나 구르는 몸'
  }

  const legs = Object.keys(plan.chains).map(chain => legShape(plan, chain))
    .filter((leg): leg is NonNullable<typeof leg> => leg !== null && plan.contacts.includes(leg.end))
  if (legs.length) {
    checks.stretch = []
    const position = (model: PosedModel, id: string) => new Vector3().setFromMatrixPosition(model.world.get(id)!)
    const lengths = (model: PosedModel, { upper, lower, end, tipEnd }: typeof legs[number]) => {
      const knee = position(model, lower)
      const ankle = tipEnd ? model.parts.find(part => part.id === lower)!.tip.clone().applyMatrix4(model.world.get(lower)!) : position(model, end)
      return [position(model, upper).distanceTo(knee), ankle.distanceTo(knee)]
    }
    const reference = posedModel(fit)
    const shown = displayed ?? projectMotion(fit, doc, options.amount)
    shown.forEach(({ model }, i) => {
      const long = Math.max(0, ...legs.flatMap(leg => {
        const base = lengths(reference, leg)
        return lengths(model, leg).map((length, j) => base[j] ? length / base[j] - 1 : 0)
      }))
      if (long > rules.stretch.value) checks.stretch!.push({ cut: i, text: '다리가 늘어남', amount: long * 100, unit: '%' })
    })
  } else notes.stretch = '길이를 잴 다리가 없는 몸'

  frames.forEach(({ warnings }, i) => { for (const text of warnings) if (/°|키/.test(text)) checks.limits!.push({ cut: i, text, amount: 0, unit: '°' }) })

  const turnOf = (model: PosedModel, id: string): Quaternion => {
    const parent = plan.parts.find((part) => part.id === id)!.parent
    const own = new Quaternion().setFromRotationMatrix(model.world.get(id)!.clone())
    return parent ? new Quaternion().setFromRotationMatrix(model.world.get(parent)!.clone()).invert().multiply(own) : new Quaternion()
  }
  const ways = Array.from({ length: doc.loop ? n : n - 1 }, (_, i) => ({ i, to: (i + 1) % n }))
  const moved = ways.map(({ i, to }) => {
    const [a, b] = [cuts[i].body, cuts[to].body]
    return Math.sqrt(a.points.reduce((sum, { at, mass }, k) => sum + mass * at.distanceToSquared(b.points[k].at), 0) / a.mass)
  })
  const advice: MotionAdvice[] = []
  const steady = doc.waves?.length || plan.chainKinds?.some(chain => chain.kind === 'wheel') || /기계|등속|물결|파도/.test(doc.name)
  const durations = doc.cuts.map(c => c.ms)
  if (!steady && n >= 4 && Math.max(...durations) * 10 <= Math.min(...durations) * 11) {
    advice.push({ kind: 'timing', cut: 0, text: '모든 컷 시간이 거의 같습니다. 힘을 모으거나 여운이 남는 자세는 길게, 빠르게 지나는 자세는 짧게 잡아 보세요.' })
  }
  const hit = doc.cuts.findIndex(({ id }) => id === doc.hit?.cutId)
  if (!doc.loop && hit >= 0) {
    if (!hit || moved[hit - 1] < 0.02) advice.push({ kind: 'prepare', cut: Math.max(0, hit - 1), text: '타격 전에 몸을 뒤로 실어 힘을 모으는 자세를 보여 주세요.' })
    if (hit === n - 1 || moved[hit] < 0.02) advice.push({ kind: 'recover', cut: Math.min(n - 1, hit + 1), text: '타격 뒤에 팔이나 몸이 더 나갔다 돌아오는 여운을 주세요.' })
  }
  const steps = doc.loop && travel > 0 && grounded && plan.contacts.length === 2 && n >= 6
  const footHeight = (c: Cut) => Math.min(...c.points.edges.filter(e => plan.contacts.includes(e.part)).map(e => e.low))
  const fast = Math.sqrt(real)
  for (const { i, to } of ways) {
    let most = { by: 0, id: '' }
    for (const { id } of plan.parts) {
      const by = turnOf(poses[i], id).angleTo(turnOf(poses[to], id)) * 180 / Math.PI
      if (by > most.by) most = { by, id }
    }
    if (most.by > rules.limbTurn.value && most.by / cuts[i].span > rules.limbSpeed.value) {
      checks.jerk!.push({ cut: i, to, text: `${plan.parts.find(({ id }) => id === most.id)!.label} 튐`, amount: most.by, unit: '°' })
    }
    const go = Math.hypot(cuts[to].body.middle.x - cuts[i].body.middle.x, cuts[to].body.middle.y - cuts[i].body.middle.y, cuts[to].body.middle.z - cuts[i].body.middle.z)
    if (steps && cuts[to].at.y >= cuts[i].at.y) {
      const previous = frames[(i + n - 1) % n].support
      const newSupport = frames[i].support.some(id => !previous.includes(id) && frames[to].support.includes(id))
      if (newSupport) advice.push({ kind: 'weight', cut: to, text: '디딘 발로 무게를 받도록 무릎을 풀고 골반을 살짝 낮춰 보세요.' })
    }
    const lands = grounded && cuts[to].contact.some(e => plan.contacts.includes(e.part))
    const drops = lands && footHeight(cuts[i]) - footHeight(cuts[to]) > rules.gapMove.value
    // Match the displacement to the same side view used for the silhouette.
    const across = Math.hypot(cuts[to].body.middle.y - cuts[i].body.middle.y, cuts[to].body.middle.z - cuts[i].body.middle.z)
    if ((drops || across > rules.gapMove.value) && shapeChange(side, cuts[i], cuts[to]) > rules.gapShape.value) {
      advice.push({ kind: 'gap', cut: i, to, text: drops ? '발이 한꺼번에 떨어집니다. 착지 전에 발을 내리는 사이 컷을 더해 보세요.' : '몸이 멀리 옮겨 가고 윤곽도 크게 바뀝니다. 사이 컷을 더해 보세요.' })
    }
    if (go / cuts[i].span / fast > rules.moveSpeed.value) checks.jerk!.push({ cut: i, to, text: '몸이 순간 이동', amount: go, unit: '키' })
  }
  if (doc.loop && n > 2) {
    const pace = moved.map((by, i) => by / cuts[i].span)
    const others = pace.slice(0, -1).sort((a, b) => a - b)
    const usual = others[others.length >> 1]
    if (moved.at(-1)! > rules.slip.value * 2 && pace.at(-1)! > rules.seam.value * Math.max(usual, 1e-6)) checks.seam!.push({ cut: n - 1, to: 0, text: '끝과 처음이 안 이어짐', amount: pace.at(-1)! / usual, unit: '배' })
  }

  return { path: cuts.map(({ at, contact }, i) => ({ ms: starts[i], x: at.x, y: at.y, z: at.z, here: at.z - travel * n * starts[i] / 1000 / total, air: grounded && !contact.length })), throws, gravity, arc, checks, notes, advice }
}
