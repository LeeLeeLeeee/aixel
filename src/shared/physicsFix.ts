/**
 * W233: what the app itself can put right in a motion that does not move as a body with weight would: heights, cut
 * times, how a turn is shared and where the body is. Joint angles stay as they are, but for the legs of a standing cut
 * whose feet slid apart. Cuts the person fixed (`held`) stay too. A motion with nothing of this to put right comes back as it is, so doing it twice changes nothing. Pure.
 */
import rules from '../../resources/rules/motionPhysics.json'
import { Vector3 } from 'three'
import { bodyPlanFor } from './bodyPlan'
import { footContact } from './footLock'
import { legShape, solveLeg } from './gaits'
import { ROOT_MOVE, type MannequinFit, type MannequinPose } from './mannequin'
import { posedModel } from './mannequinModel'
import { CUT_LIMIT, cutPose, motionLength, newCutId, type MotionDoc } from './mannequinMotion'
import { airTime, checkPhysics, leapsOf, marksOf, measureMotion, throwFor, turnsOf, type Leap, type PhysicsCheck, type PhysicsIssue, type PhysicsOptions, type PhysicsResult } from './motionPhysics'

/** The checks the app can put right by itself. The rest needs other poses. */
const COUNTED: readonly PhysicsCheck[] = ['arc', 'drift', 'spin', 'air', 'slip', 'stretch', 'sink', 'jerk']

export interface FixOptions extends PhysicsOptions {
  /** Cuts filled in between two keys become keys where they must leave the way between them. */
  betweens?: boolean
}

export const physicsIssues = ({ checks }: PhysicsResult): (PhysicsIssue & { check: PhysicsCheck })[] =>
  (Object.entries(checks) as [PhysicsCheck, PhysicsIssue[] | null][]).flatMap(([check, found]) => (found ?? []).map((issue) => ({ ...issue, check })))

export const CHECK_WORDS: Record<PhysicsCheck, string> = {
  arc: '뜬 높이', drift: '뜬 동안의 위치', spin: '도는 빠르기', crouch: '뛰기 전 웅크림', landing: '착지', air: '뜸과 디딤', balance: '균형', slip: '발 미끄러짐',
  stretch: '다리 길이', sink: '바닥', limits: '관절 범위', jerk: '갑자기 튐', seam: '끝과 처음'
}

/** 「공중에 멈춤 · 0.12초」. Lengths in cells of the character's own picture (`cells` per 키). */
export function issueWords({ text, amount, unit }: PhysicsIssue, cells: number): string {
  if (unit === '°' && !amount) return text
  const by = Math.abs(amount)
  const size = { 키: `${Math.max(1, Math.round(by * cells))}칸`, s: `${by.toFixed(2)}초`, '°': `${Math.round(by)}°`, 배: `${by.toFixed(1)}배`, '%': `${Math.round(by)}%` }[unit]
  return `${text} · ${size}`
}

type Axis = 'x' | 'y' | 'z'
const near = (value: number): number => Math.round(value * 1000) / 1000

/** Moves cuts' bodies (키 of the drawn body) without turning a joint. */
function moved(doc: MotionDoc, shifts: Map<number, Partial<Record<Axis, number>>>, legs: number, betweens: boolean): MotionDoc {
  const keys = { ...doc.keys }
  for (const [i, shift] of shifts) {
    const { id, held } = doc.cuts[i]
    if (held || (!keys[id] && !betweens)) continue
    const pose = { ...cutPose(doc, i) }
    let changed = false
    for (const axis of ['x', 'y', 'z'] as const) {
      const key = `root.${axis}`
      const now = pose[key] ?? 0
      const [low, high] = ROOT_MOVE[axis]
      const next = near(Math.min(high, Math.max(low, now + (shift[axis] ?? 0) / legs)))
      if (Math.abs(next - now) < 0.0015) continue
      changed = true
      if (next) pose[key] = next
      else delete pose[key]
    }
    if (changed) keys[id] = keys[id] ? { ...keys[id], pose } : { pose, ease: 'linear' }
  }
  return { ...doc, keys }
}

/** A foot standing in two cuts stays where it was: the body moves over it. Later cuts go along up to one the person fixed. */
function footed(fit: MannequinFit, doc: MotionDoc, options: FixOptions): MotionDoc {
  if (doc.loop) return doc
  const { slides, frames, travel, legs, cuts } = measureMotion(fit, doc, options)
  const shifts = new Map<number, { x: number; z: number }>()
  let [x, z] = [0, 0]
  cuts.forEach((_, i) => {
    if (doc.cuts[i].held) return void ([x, z] = [0, 0])
    // Prefer flat contacts, then fall back to consecutive authored support points.
    const flat = i ? slides(i - 1, i) : []
    const slid = flat.length || !i ? flat : frames[i].support.filter((id) => frames[i - 1].support.includes(id) && frames[i].raw[id]).map((id) => {
      const go = frames[i].raw[id].clone().sub(frames[i - 1].raw[id])
      return { x: go.x * legs, z: go.z * legs + travel }
    })
    if (slid.length) {
      x -= slid.reduce((sum, foot) => sum + foot.x, 0) / slid.length
      z -= slid.reduce((sum, foot) => sum + foot.z, 0) / slid.length
    }
    if (x || z) shifts.set(i, { x, z })
  })
  return moved(doc, shifts, legs, !!options.betweens)
}

/** Hips this much lower (키) are tried in turn when a leg is too short to reach. */
const LOWER = [0, 0.01, 0.02, 0.04, 0.06, 0.09, 0.12]

/**
 * Two feet that slid by different amounts: no move of the body puts both back, so thighs and shins (and the ankles, to
 * keep the soles as they were) of that standing cut are turned until both stand where they stood.
 */
function legged(fit: MannequinFit, doc: MotionDoc, options: FixOptions): MotionDoc {
  if (doc.loop) return doc
  for (let i = 1; i < doc.cuts.length; i++) {
    const { id, held } = doc.cuts[i]
    if (held || (!doc.keys[id] && !options.betweens)) continue
    const { checks } = checkPhysics(fit, doc, options)
    if (![...checks.slip ?? [], ...checks.stretch ?? []].some(({ cut, to }) => (to ?? cut) === i)) continue
    const { side, frames, travel, legs, plan, flagged } = measureMotion(fit, doc, options)
    const feet = frames[i].support.filter((foot) => frames[i - 1].support.includes(foot))
    if (flagged(i) || !feet.length) continue
    const chains = Object.keys(plan.chains).flatMap((name) => {
      const leg = legShape(plan, name)
      return leg && feet.includes(leg.end) ? [leg] : []
    })
    const from = cutPose(doc, i)
    const start = posedModel(side, from, 'none')
    // The floor as this frame has it: the cut's lowest foot stands on it.
    const floor = Math.min(...feet.map((foot) => footContact(start, foot).y))
    let best: { off: number; pose: MannequinPose } | null = null
    for (const lower of LOWER) {
      const pose = { ...from }
      let off = 0
      for (const leg of chains) {
        const goal = frames[i - 1].raw[leg.end].clone()
        goal.set(goal.x, floor + lower, goal.z - travel / legs)
        const { raise, bend, foot } = leg
        const spot = goal.clone()
        // A foot at the end of its range tips, and its lowest point with it: aim again by what is left.
        for (let pass = 0; pass < 6; pass++) {
          const model = posedModel(side, pose, 'none')
          const left = goal.clone().sub(footContact(model, leg.end))
          if (Math.hypot(left.y, left.z) < 0.001) break
          const end = leg.tipEnd ? footContact(model, leg.end) : new Vector3().setFromMatrixPosition(model.world.get(leg.end)!)
          spot.copy(end).add(left)
          const angles = solveLeg(model, leg, spot, { raise: pose[raise.key] ?? 0, bend: pose[bend.key] ?? 0 })
          pose[raise.key] = angles.raise
          pose[bend.key] = angles.bend
          if (!foot) continue
          const tilt = (angles.raise - (from[raise.key] ?? 0)) * raise.sign + (angles.bend - (from[bend.key] ?? 0)) * bend.sign
          pose[foot.key] = Math.max(foot.min, Math.min(foot.max, (from[foot.key] ?? 0) - tilt * foot.sign))
        }
        const left = goal.clone().sub(footContact(posedModel(side, pose, 'none'), leg.end))
        off = Math.max(off, Math.hypot(left.y, left.z))
      }
      if (!best || off < best.off - 0.002) best = { off, pose }
      if (off < 0.002) break
    }
    if (!best) continue
    const pose = Object.fromEntries(Object.entries(best.pose).map(([key, value]) => [key, value === from[key] ? value : Math.round(value * 10) / 10]))
    doc = { ...doc, keys: { ...doc.keys, [id]: { ...doc.keys[id] ?? { ease: 'linear' as const }, pose } } }
  }
  return doc
}

/** Only for a new fall or roll: these cuts rest on the body, even though the feet are free. */
export function groundBody(fit: MannequinFit, doc: MotionDoc, options: PhysicsOptions): MotionDoc {
  const { cuts, legs } = measureMotion(fit, doc, options)
  const shifts = new Map<number, { y: number }>()
  cuts.forEach(({ low }, i) => {
    if (doc.cuts[i].air || Math.abs(low) > rules.sink.value) shifts.set(i, { y: -low })
  })
  // A raised standing cut is still grounded. Locking its feet to the unscaled floor would undo the shift.
  const next = moved(doc, shifts, legs, false)
  return { ...next, cuts: doc.cuts.map((c, i) => shifts.has(i) && c.air === undefined ? { ...c, air: false, support: [] } : c) }
}

/** Off or on the floor as each cut says it is. */
function floored(fit: MannequinFit, doc: MotionDoc, options: FixOptions): MotionDoc {
  const { cuts, flagged, lies, legs, grounded } = measureMotion(fit, doc, options)
  if (!grounded) return doc
  const shifts = new Map<number, { y: number }>()
  cuts.forEach(({ low, contact }, i) => {
    const flies = flagged(i) && !lies(i)
    if (flies && contact.length) shifts.set(i, { y: rules.lift.value - low })
    else if ((!flagged(i) && !contact.length) || low < -rules.sink.value) shifts.set(i, { y: -low })
  })
  return moved(doc, shifts, legs, !!options.betweens)
}

/** A body going over on the floor (구르기) keeps going one way instead of jumping back about its hips. */
function rolled(fit: MannequinFit, doc: MotionDoc, options: FixOptions): MotionDoc {
  const { cuts, flagged, legs } = measureMotion(fit, doc, options)
  const shifts = new Map<number, { x: number; z: number }>()
  const over = (i: number): boolean => i < cuts.length && flagged(i) && !!cuts[i].contact.length && !doc.cuts[i].held
  for (let i = 1; i < cuts.length; i++) {
    if (!over(i) || over(i - 1)) continue
    let to = i
    while (over(to)) to++
    if (to === cuts.length) break
    const [a, b] = [cuts[i - 1], cuts[to]]
    for (let k = i; k < to; k++) {
      const u = (cuts[k].t - a.t) / (b.t - a.t)
      shifts.set(k, { x: a.at.x + (b.at.x - a.at.x) * u - cuts[k].at.x, z: a.at.z + (b.at.z - a.at.z) * u - cuts[k].at.z })
    }
  }
  return moved(doc, shifts, legs, !!options.betweens)
}

/** Whole ms that add up to `total` (enough for all), none under the shortest a cut is seen in. */
function shared(parts: number[], total: number): number[] {
  const least = rules.shortest.value
  const short = new Set<number>()
  for (;;) {
    const sum = parts.reduce((all, part, k) => short.has(k) ? all : all + part, 0)
    const rest = total - short.size * least
    const next = parts.findIndex((part, k) => !short.has(k) && rest * part / sum < least)
    if (next >= 0 && short.size < parts.length - 1) { short.add(next); continue }
    const out = parts.map((part, k) => short.has(k) ? least : Math.round(rest * part / sum))
    out[out.indexOf(Math.max(...out))] += total - out.reduce((a, b) => a + b, 0)
    return out
  }
}

/**
 * Puts a leap on one throw: its times shared as the body turns (or as they are), its middle on the throw's height and on
 * a straight way along the floor. `top`: how high the person dragged it, the strength of gravity staying as it is.
 */
function thrown(fit: MannequinFit, doc: MotionDoc, options: FixOptions, leap: Leap, used: number, top?: number): MotionDoc {
  const { cuts, real, legs, total, travel } = measureMotion(fit, doc, options)
  const { feel = 'game' } = options
  const n = cuts.length
  const { after, before } = leap
  const chain = [...leap.cuts, ...(after ? [after] : [])]
  if (chain.length < 2) return doc
  const held = leap.cuts.map(({ i }) => !!doc.cuts[i].held)
  const { steps, turns, way, whole, spins } = turnsOf(cuts, leap, doc.turn)
  const share = spins ? steps.map(({ spread }, k) => Math.max(1, turns[k] * way) * spread) : steps.map(({ dt }) => dt)
  const kept = steps.reduce((sum, { dt }, k) => sum + (held[k] ? dt * 1000 : 0), 0)
  const free = steps.map((_, k) => k).filter((k) => !held[k])
  const timed = (ms: number): number[] => {
    const own = free.length ? shared(free.map((k) => share[k]), Math.max(free.length * rules.shortest.value, ms - kept)) : []
    return steps.map(({ dt }, k) => held[k] ? Math.round(dt * 1000) : own[free.indexOf(k)])
  }
  /** How far (°) the turn is from what the body's spread asks of these times: cuts kept long enough to see upset it. */
  const uneven = (times: number[]): number => {
    if (!spins) return 0
    const parts = times.map((ms, k) => ms / steps[k].spread)
    const all = parts.reduce((a, b) => a + b, 0)
    return Math.max(...parts.map((part, k) => Math.abs(turns[k] - whole * part / all)))
  }
  const heights = chain.map(({ i }) => cuts[i].at.y)
  const lows = leap.cuts.map(({ i }) => cuts[i].low)
  const last = heights.length - 1
  // As high off the floor as the poses say: on other lengths a curled body hangs lower than `root.y`.
  const peak = top ?? Math.max(heights[0], ...leap.cuts.map(({ i }, k) => heights[k] - lows[k] + Math.max(lows[k], (cutPose(doc, i)['root.y'] ?? 0) * legs)))
  const now = steps.reduce((sum, { dt }) => sum + dt, 0) * 1000
  const { min, max } = rules.feel[feel]
  const strengths = top === undefined ? Array.from({ length: 13 }, (_, k) => min * (max / min) ** (k / 12)) : [used]
  if (top === undefined) strengths.push(used)
  let best: { cost: number; times: number[]; goals: number[] } | null = null
  const attempt = (ms: number, strength: number, lift: number): void => {
    const g = strength * real
    const times = timed(ms)
    const at = [0]
    for (const time of times) at.push(at.at(-1)! + time / 1000)
    const T = at.at(-1)!
    const [h0, h1] = [heights[0] + lift, heights[last]]
    const v = (h1 - h0 + g * T * T / 2) / T
    const goals = at.map((t) => h0 + v * t - g * t * t / 2)
    const high = v > 0 && v / g < T ? h0 + v * v / 2 / g : Math.max(h0, h1)
    // Marks as they would be after the move, read by the same rule that judges the motion.
    const t0 = leap.cuts[0].t
    const next = cuts.map((cut) => ({ ...cut, at: cut.at.clone() }))
    leap.cuts.forEach(({ i }, k) => { if (!held[k]) { next[i].at.y = goals[k]; next[i].low = lows[k] + goals[k] - heights[k] } })
    const marks = marksOf(next, { before, after: after && { i: after.i, t: t0 + T }, cuts: leap.cuts.map(({ i }, k) => ({ i, t: t0 + at[k] })) }, g)
    const worst = Math.max(...throwFor(marks, g).off.map(Math.abs))
    const under = Math.max(0, ...leap.cuts.map(({ i }) => rules.lift.value - next[i].low))
    const cost = 40 * Math.max(0, worst - rules.arc.value / 2) + 40 * under + Math.max(0, uneven(times) - rules.spinOff.value * 0.8) + Math.abs(Math.log(T * 1000 / now)) + 3 * Math.abs(high - peak) + 2 * lift +
      0.2 * Math.abs(Math.log(strength / rules.feel[feel].usual))
    if (!best || cost < best.cost - 1e-9) best = { cost, times, goals }
  }
  for (const strength of strengths) {
    const fall = airTime(heights[0], Math.max(peak, heights[0], heights[last]), heights[last], strength * real) * 1000
    const lengths = top === undefined ? [now, fall, ...Array.from({ length: 25 }, (_, k) => now * 0.5 * 5 ** (k / 24))] : [fall]
    for (const ms of lengths) for (const lift of held[0] || top !== undefined ? [0] : [0, 0.03, 0.06, 0.1, 0.15, 0.2]) attempt(Math.round(ms), strength, lift)
  }
  const { times, goals } = best!
  const next: MotionDoc = { ...doc, cuts: doc.cuts.map((cut, i) => {
    const k = leap.cuts.findIndex((air) => air.i === i)
    return k < 0 || k >= times.length || held[k] ? cut : { ...cut, ms: times[k] }
  }) }
  const length = motionLength(next.cuts) / 1000
  const [first, end] = [cuts[chain[0].i], cuts[chain[last].i]]
  // In place: the motion's own travel is even over its cuts, whatever their times.
  const here = (i: number, t: number): number => cuts[i].at.z - travel * n * t / total
  const T = times.reduce((a, b) => a + b, 0)
  const drift = travel * n * T / 1000 * (1 / length)
  const [z0, z1] = [here(chain[0].i, first.t), here(chain[last].i, end.t)]
  const shifts = new Map(leap.cuts.map(({ i }, k) => {
    const passed = times.slice(0, k).reduce((a, b) => a + b, 0)
    const u = passed / T
    const z = z0 + (z1 + drift - z0) * u - travel * n * passed / 1000 / length
    return [i, { x: first.at.x + (end.at.x - first.at.x) * u - cuts[i].at.x, y: goals[k] - heights[k], z: z - here(i, cuts[i].t) }]
  }))
  return moved(next, shifts, legs, !!options.betweens)
}

/** The motion with its leap thrown up to `top` (키, the middle of the body): height and time in the air go together. */
export function liftLeap(fit: MannequinFit, doc: MotionDoc, options: FixOptions, cuts: readonly number[], top: number): MotionDoc {
  const { cuts: bodies, total } = measureMotion(fit, doc, options)
  const leap = leapsOf(bodies, doc.loop, total).find(({ cuts: air }) => air[0].i === cuts[0])
  const { gravity } = checkPhysics(fit, doc, options)
  if (!leap || !gravity) return doc
  const least = Math.max(bodies[leap.cuts[0].i].at.y, bodies[(leap.after ?? leap.cuts.at(-1)!).i].at.y) + 0.02
  return thrown(fit, doc, { ...options, betweens: true }, leap, gravity.used, Math.max(least, top))
}

const wrong = (fit: MannequinFit, doc: MotionDoc, options: FixOptions): PhysicsIssue[] =>
  physicsIssues(checkPhysics(fit, doc, options)).filter(({ check }) => COUNTED.includes(check))

export function fixPhysics(fit: MannequinFit, doc: MotionDoc, options: FixOptions = {}): MotionDoc {
  let left = wrong(fit, doc, options).length
  const better = (next: MotionDoc): void => {
    const now = next === doc ? left : wrong(fit, next, options).length
    if (now < left) [doc, left] = [next, now]
  }
  const has = (...checks: PhysicsCheck[]): boolean => physicsIssues(checkPhysics(fit, doc, options)).some(({ check }) => checks.includes(check))
  if (left && has('sink', 'air')) better(floored(fit, doc, options))
  if (left && has('slip', 'stretch')) better(footed(fit, doc, options))
  if (left && has('slip', 'stretch')) better(legged(fit, doc, options))
  if (left && has('jerk')) better(rolled(fit, doc, options))
  if (left && has('arc', 'drift', 'spin')) {
    const { cuts, total } = measureMotion(fit, doc, options)
    const { throws } = checkPhysics(fit, doc, options)
    for (const { cuts: [first] } of throws) {
      const found = physicsIssues(checkPhysics(fit, doc, options)).filter(({ check }) => check === 'arc' || check === 'drift' || check === 'spin')
      const leap = leapsOf(cuts, doc.loop, total).find(({ cuts: air }) => air[0].i === first)!
      const own = new Set([...leap.cuts, leap.before, leap.after].flatMap((cut) => cut ? [cut.i] : []))
      if (found.some(({ cut }) => own.has(cut))) better(thrown(fit, doc, options, leap, checkPhysics(fit, doc, options).gravity!.used))
    }
  }
  return doc
}

/** What 「고치기」 changed, for the person: which cuts, and the time when it is not the same. */
export function fixWords(before: MotionDoc, after: MotionDoc): string[] {
  const changed = (name: (key: string) => boolean): string => after.cuts.flatMap(({ id }, i) => {
    const [a, b] = [cutPose(before, i), cutPose(after, i)]
    return Object.keys({ ...a, ...b }).some((key) => name(key) && Math.abs((a[key] ?? 0) - (b[key] ?? 0)) > 0.0015) && id ? [i + 1] : []
  }).join(', ')
  const [heights, places] = [changed((key) => key === 'root.y'), changed((key) => key === 'root.x' || key === 'root.z')]
  const plan = bodyPlanFor(after)
  const joints = after.cuts.flatMap(({ id }, i) => {
    const [a, b] = [cutPose(before, i), cutPose(after, i)]
    // Only a standing cut the app wrote: one filled in between two keys goes along with their times.
    if (!after.keys[id] || after.cuts[i].air) return []
    const by = Object.keys({ ...a, ...b }).flatMap((key) => {
      const turn = Math.round((b[key] ?? 0) - (a[key] ?? 0))
      return key.startsWith('root.') || !turn ? [] : [`${plan.parts.find((part) => key.startsWith(`${part.id}.`))?.label ?? key} ${turn > 0 ? '+' : ''}${turn}°`]
    })
    return by.length ? [`${i + 1}번 발을 제자리에 두려고 다리 각도 바꿈 (${by.join(', ')})`] : []
  })
  const times = after.cuts.flatMap(({ ms }, i) => ms === before.cuts[i].ms ? [] : [i + 1]).join(', ')
  const [a, b] = [motionLength(before.cuts), motionLength(after.cuts)]
  return [
    ...(heights ? [`${heights}번 높이`] : []), ...(places ? [`${places}번 앞뒤 위치`] : []),
    ...(times ? [`${times}번 시간${a === b ? '' : ` (전체 ${a / 1000}초 → ${b / 1000}초)`}`] : []),
    ...joints
  ]
}

/** A cut half way between `at` and the next one, or null when it cannot have one. Neither half is shorter than a cut is seen in. */
export function cutBetween(doc: MotionDoc, at: number): MotionDoc | null {
  const { ms, held } = doc.cuts[at]
  if (held || doc.cuts.length >= CUT_LIMIT.max || (at === doc.cuts.length - 1 && !doc.loop)) return null
  const least = rules.shortest.value
  const half = Math.max(least, Math.round(ms / 2))
  const cut = { id: newCutId(doc.cuts), label: '', ms: Math.max(least, ms - half), ...(doc.cuts[at].air && { air: true }) }
  const cuts = [...doc.cuts.slice(0, at), { ...doc.cuts[at], ms: half }, cut, ...doc.cuts.slice(at + 1)]
  const next = { ...doc, cuts }
  return { ...next, keys: { ...doc.keys, [cut.id]: { pose: cutPose({ ...next, keys: Object.fromEntries(Object.entries(doc.keys).map(([id, key]) => [id, { ...key, ease: 'linear' as const }])) }, at + 1), ease: 'linear' } } }
}
