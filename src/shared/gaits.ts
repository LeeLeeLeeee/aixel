/**
 * M12b 걸음 자세: walks, runs and 주먹 짚고 걷기 worked out from where each foot is, not written as angles. Every foot
 * follows one path over the cycle: on the floor it goes back by exactly the motion's travel (so the 디딘 발 does not
 * slide and the 보폭 is the 이동 값), in the air it swings forward with a lift. The body is as high as the standing
 * legs reach, and each leg's two angles come from its two bones (2-bone IK in the side plane), its foot kept level
 * while it stands. Measured on the plan's own model, so any body with the same plan and leg length gets the same
 * angles. Pure.
 */
import { Vector3 } from 'three'
import { bodyPlanFor, type BodyPlanRef } from './bodyPlan'
import type { MannequinFit, MannequinPose, MannequinTemplate, PartDef } from './mannequin'
import { partLowest, posedModel, type PosedModel } from './mannequinModel'

export interface GaitLeg {
  /** The plan's two-bone chain (`leg_l`, `fl_r`, `arm_l`). */
  chain: string
  /** Where in the cycle (0–1) this foot is at the front of its step. */
  phase: number
}

export interface Gait {
  legs: GaitLeg[]
  /** Share of the cycle a foot stands on the floor. */
  duty: number
  /** Body forward per cycle, 키 단위. A standing foot goes back by this much over a whole cycle. */
  cycle: number
  /** Share of `cycle` the foot is in front of its rest place when it is at the front (the step is centred on it). */
  reach: number
  /** Highest lift of a swinging foot, 키 단위. */
  lift: number
  /** A swinging foot's toe goes down by this many degrees at mid-swing. */
  toe: number
  /** The body this much lower than the standing legs reach (knees kept bent), 키 단위. */
  crouch: number
}

/** A leg's longest reach as a share of its two bones: a standing knee never locks straight. */
const STRAIGHT = 0.995

const ease = (u: number): number => u * u * (3 - 2 * u)
const deg = (rad: number): number => (rad * 180) / Math.PI
const rad = (d: number): number => (d * Math.PI) / 180

/** Angle of a side-plane vector (y, z), counter-clockwise from +y toward +z: a turn about +x adds to it. */
const planeAngle = (y: number, z: number): number => Math.atan2(z, y)

function jointAt(model: PosedModel, id: string): Vector3 {
  return new Vector3().applyMatrix4(model.world.get(id)!)
}

function tipAt(model: PosedModel, id: string): Vector3 {
  const part = model.parts.find((p) => p.id === id)!
  return part.tip.clone().applyMatrix4(model.world.get(id)!)
}

function angleOf(template: MannequinTemplate, part: string, name: string): { sign: number; min: number; max: number } | null {
  const def: PartDef | undefined = template.parts.find((p) => p.id === part)
  const angle = def?.angles.find((a) => a.name === name && a.axis === 'x')
  return angle ? { sign: angle.sign, min: angle.min, max: angle.max } : null
}

/** The x-axis angle name of a part (raise, bend …): the one a leg swings forward and back with. */
function swingAngle(template: MannequinTemplate, part: string): string | null {
  return template.parts.find((p) => p.id === part)?.angles.find((a) => a.axis === 'x')?.name ?? null
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))
const round1 = (n: number): number => Math.round(n * 10) / 10

interface LegShape {
  upper: string
  lower: string
  end: string
  /** The end is the lower bone's tip (no foot part). */
  tipEnd: boolean
  raise: { key: string; sign: number; min: number; max: number }
  bend: { key: string; sign: number; min: number; max: number }
  foot: { key: string; sign: number; min: number; max: number } | null
}

/** The part a chain stands on: the lower bone itself when it is a contact, else its contact (or first) child. */
function limbEnd(template: MannequinTemplate, lower: string): string | null {
  if (template.contacts.includes(lower)) return lower
  const parts = template.parts.filter((p) => p.parent === lower)
  return (parts.find((p) => template.contacts.includes(p.id)) ?? parts[0])?.id ?? null
}

export function legShape(template: MannequinTemplate, chain: string): LegShape | null {
  const pair = template.chains[chain]
  if (!pair) return null
  const [upper, lower] = pair
  const end = limbEnd(template, lower) ?? lower
  const angle = (part: string) => {
    const name = swingAngle(template, part)
    const found = name ? angleOf(template, part, name) : null
    return found && name ? { key: `${part}.${name}`, ...found } : null
  }
  const raise = angle(upper)
  const bend = angle(lower)
  if (!raise || !bend) return null
  return { upper, lower, end, tipEnd: end === lower, raise, bend, foot: end === lower ? null : angle(end) }
}

/**
 * The leg's two angles that put its end at `target` (model coordinates, side plane), in the body posed as `model`
 * with the leg at the angles `from` (its base pose). The knee bends the way its angle's range allows; past reach the
 * leg points there. `turn` is how far the end turned from where `from` held it.
 */
export function solveLeg(
  model: PosedModel, leg: LegShape, target: { y: number; z: number }, from: { raise: number; bend: number }
): { raise: number; bend: number; turn: number } {
  const hip = jointAt(model, leg.upper)
  const knee = jointAt(model, leg.lower)
  const ankle = leg.tipEnd ? tipAt(model, leg.lower) : jointAt(model, leg.end)
  const u1 = { y: knee.y - hip.y, z: knee.z - hip.z }
  const u2 = { y: ankle.y - knee.y, z: ankle.z - knee.z }
  const l1 = Math.hypot(u1.y, u1.z)
  const l2 = Math.hypot(u2.y, u2.z)
  const t = { y: target.y - hip.y, z: target.z - hip.z }
  const d = clamp(Math.hypot(t.y, t.z), Math.abs(l1 - l2) + 1e-6, l1 + l2 - 1e-6)
  const rest = planeAngle(u2.y, u2.z) - planeAngle(u1.y, u1.z)
  const inner = Math.acos(clamp((d * d - l1 * l1 - l2 * l2) / (2 * l1 * l2), -1, 1))
  // The two ways the knee can fold; the one inside the angle's range (or nearer to it) wins.
  const options = [inner - rest, -inner - rest].map((turn) => {
    const value = from.bend + deg(turn) * leg.bend.sign
    const wrapped = ((value + 540) % 360) - 180
    const off = wrapped < leg.bend.min ? leg.bend.min - wrapped : wrapped > leg.bend.max ? wrapped - leg.bend.max : 0
    return { value: wrapped, off }
  })
  const best = options.sort((a, b) => a.off - b.off || Math.abs(a.value) - Math.abs(b.value))[0]
  const bend = clamp(best.value, leg.bend.min, leg.bend.max)
  const turn2 = rad((bend - from.bend) * leg.bend.sign)
  // The end with the knee bent, before the leg turns at the hip.
  const c = Math.cos(turn2)
  const s = Math.sin(turn2)
  const bent = { y: u1.y + u2.y * c - u2.z * s, z: u1.z + u2.y * s + u2.z * c }
  const turn1 = planeAngle(t.y, t.z) - planeAngle(bent.y, bent.z)
  const wrapped = ((from.raise + deg(turn1) * leg.raise.sign + 540) % 360) - 180
  const raise = clamp(wrapped, leg.raise.min, leg.raise.max)
  return { raise, bend, turn: rad((raise - from.raise) * leg.raise.sign) + turn2 }
}

/** Where a foot is put in one cut: ahead of its rest place (키 단위), and how high when it is off the floor. */
export interface FootPlace {
  z: number
  lift?: number
}

export interface GaitCut {
  support: string[]
  pose: MannequinPose
  /** No foot on the floor. */
  air: boolean
  /** How far the highest standing foot stays above the lowest one (키 단위): 0 when every standing foot reaches the floor. */
  gap: number
}

/**
 * The leg angles of `cuts` evenly spaced cuts of a gait on this body (cut 1 at the start of the cycle), each laid on
 * `base[i]` (the rest of the body: arms, lean, root height) and lowered by `drops[i]` (몸 오르내림, 키 단위). A gait
 * leg's base angles are where its foot rests (an arm hanging down from a leaning body); legs not in the gait keep them.
 * `feet[i]` puts cut i's feet by chain instead of along the gait's path.
 */
export function gaitCuts(fit: MannequinFit, gait: Gait, base: MannequinPose[], drops: number[] = [], feet?: Record<string, FootPlace>[]): GaitCut[] {
  const template = bodyPlanFor(fit)
  const legs = gait.legs.flatMap((g) => {
    const shape = legShape(template, g.chain)
    return shape ? [{ ...g, shape }] : []
  })
  return base.map((given, i) => {
    const phase = i / base.length
    const pose: MannequinPose = { ...given }
    // The body as posed with every gait leg at its base angles; feet measured from there.
    const model = posedModel(fit, pose, 'none')
    const steps = legs.map((leg) => {
      const p = (((phase - leg.phase) % 1) + 1) % 1
      const place = feet?.[i][leg.chain]
      const down = place ? !place.lift : p < gait.duty
      const ankle = leg.shape.tipEnd ? tipAt(model, leg.shape.lower) : jointAt(model, leg.shape.end)
      const low = Math.min(partLowest(model, leg.shape.end) ?? ankle.y, ankle.y)
      const sole = ankle.y - low
      const hip = jointAt(model, leg.shape.upper)
      const knee = jointAt(model, leg.shape.lower)
      const bones = knee.distanceTo(hip) + ankle.distanceTo(knee)
      const reach = Math.min(STRAIGHT * bones, Math.hypot(ankle.y - hip.y, ankle.z - hip.z))
      const swing = gait.duty >= 1 ? 0 : (p - gait.duty) / (1 - gait.duty)
      const front = gait.reach * gait.cycle
      const back = front - gait.duty * gait.cycle
      // The body moves over a placed foot: root.z carried the foot along, so it is taken off again.
      const x = place ? place.z - (given['root.z'] ?? 0) : down ? front - p * gait.cycle : back + (front - back) * ease(swing)
      const lift = place ? place.lift ?? 0 : down ? 0 : gait.lift * Math.sin(Math.PI * swing)
      return { leg, down, ankle, sole, hip, reach, x, lift, swing }
    })
    // The floor as high as the standing legs need (the body as low): each standing foot within its reach.
    const standing = steps.filter((s) => s.down)
    let floor = Math.min(...steps.map((s) => s.ankle.y - s.sole))
    for (const s of standing) {
      const dz = s.ankle.z + s.x - s.hip.z
      const need = s.hip.y - s.sole - Math.sqrt(Math.max(0, s.reach * s.reach - dz * dz))
      floor = Math.max(floor, need)
    }
    floor += gait.crouch + (drops[i] ?? 0)
    for (const s of steps) {
      const target = { y: floor + s.sole + s.lift, z: s.ankle.z + s.x }
      const { raise, bend, foot } = s.leg.shape
      const solved = solveLeg(model, s.leg.shape, target, { raise: given[raise.key] ?? 0, bend: given[bend.key] ?? 0 })
      pose[raise.key] = round1(solved.raise)
      pose[bend.key] = round1(solved.bend)
      if (foot) {
        // As level as in the base pose while standing; toe down while swinging.
        const pitch = s.down ? 0 : gait.toe * Math.sin(Math.PI * s.swing)
        pose[foot.key] = round1(clamp((given[foot.key] ?? 0) + (-deg(solved.turn) + pitch) * foot.sign, foot.min, foot.max))
      }
    }
    for (const key of Object.keys(pose)) if (pose[key] === 0) delete pose[key]
    const posed = posedModel(fit, pose, 'none')
    const lows = standing.map((s) => partLowest(posed, s.leg.shape.end) ?? 0)
    const gap = lows.length ? Math.max(...lows) - Math.min(...lows) : 0
    return { pose, support: standing.map(s => s.leg.shape.end), air: standing.length === 0, gap }
  })
}

// ── 사람형과 네발의 걷기, 뛰기 ─────────────────────────────

export type GaitPlan = 'humanoid' | 'quadruped'

/** The plan's model with leg length `leg` (키 단위), seen from the side; the angles fit any body with that leg. */
function gaitFit(plan: GaitPlan, leg: number): MannequinFit {
  return { template: plan, templateVersion: 1, body: { leg }, joints: {}, extras: [], rest: {}, view: { azimuth: 270, elevation: 0 }, scale: 48, ground: { x: 0, y: 0 } }
}

/** The pose raised so that whatever part is lowest, not the feet, rests on the floor (a body lying down). */
export function onFloor(plan: GaitPlan, leg: number, pose: MannequinPose): MannequinPose {
  const model = posedModel(gaitFit(plan, leg), pose)
  const low = Math.min(...model.template.parts.flatMap(({ id }) => partLowest(model, id) ?? []))
  return { ...pose, 'root.y': (pose['root.y'] ?? 0) - low }
}

const LEGS: Record<GaitPlan, { walk: GaitLeg[]; run: GaitLeg[] }> = {
  // 두발: the left foot at the front of its step in cut 1, the right half a cycle later.
  humanoid: { walk: [{ chain: 'leg_l', phase: 0 }, { chain: 'leg_r', phase: 0.5 }], run: [{ chain: 'leg_l', phase: 0 }, { chain: 'leg_r', phase: 0.5 }] },
  // 네발 걷기: one foot lands per quarter, hind before fore on each side (왼 뒤, 왼 앞, 오른 뒤, 오른 앞); each cut
  // shows the foot that just landed at the front of its step. 뛰기: the fore pair lands, then the hind pair, each pair
  // off the floor again by the next cut (W233).
  quadruped: {
    walk: [{ chain: 'hl_l', phase: -0.125 }, { chain: 'fl_l', phase: 0.125 }, { chain: 'hl_r', phase: 0.375 }, { chain: 'fl_r', phase: 0.625 }],
    run: [{ chain: 'fl_l', phase: 0 }, { chain: 'fl_r', phase: -0.06 }, { chain: 'hl_l', phase: 0.5 }, { chain: 'hl_r', phase: 0.44 }]
  }
}
/** The 네발 뛰기 of template v2: its second foot of each pair lands so late that no cut is off the floor. */
const OLD_RUN: GaitLeg[] = [{ chain: 'fl_l', phase: 0 }, { chain: 'fl_r', phase: 0.06 }, { chain: 'hl_l', phase: 0.5 }, { chain: 'hl_r', phase: 0.56 }]

export interface GaitMotion {
  support: string[][]
  poses: MannequinPose[]
  air: boolean[]
  /** Forward per cut, 키 단위: what a standing foot goes back by. */
  travel: number
}

/**
 * A walk of `cuts` cuts: `stride` (보폭, leg lengths per step), `bob` (몸 오르내림, 키 단위, the body lower just after
 * each landing), `swing` (팔 흔들기, degrees each way; 사람형 only).
 */
export function walkPoses(plan: GaitPlan, o: { leg: number; stride: number; cuts: number; bob: number; swing: number; timed?: boolean; old?: boolean; beastV3?: boolean }): GaitMotion {
  const human = plan === 'humanoid'
  const steps = human ? 2 : 1
  const cycle = steps * o.stride * o.leg
  const gait: Gait = human
    ? { legs: LEGS.humanoid.walk, duty: o.old ? 0.6 : 0.55, cycle, reach: 0.25, lift: (o.old ? 0.2 : 0.16) * o.leg, toe: 8, crouch: 0 }
    : { legs: LEGS.quadruped.walk, duty: 0.75, cycle, reach: 0.375, lift: 0.1 * o.leg, toe: 10, crouch: 0 }
  const phases = Array.from({ length: o.cuts }, (_, i) => i / o.cuts)
  // Lowest just after each landing (두발: cuts 2 and 5 of 6; 네발: every other quarter).
  // The supporting leg straightens under the hip. Sink from the landing height, not from that higher stance.
  const reach = (x: number) => o.leg * Math.sqrt(STRAIGHT ** 2 - x ** 2)
  const dip = human && !o.old && o.bob ? o.bob + reach(o.stride / 6) - reach(o.stride / 2) : o.bob
  const drops = phases.map((p) => dip * Math.max(0, Math.cos(2 * Math.PI * (human ? 2 * (p - 1 / 6) : 2 * p))))
  // Soften the passing knee as the other foot comes through. Keep the rise within two cells at 48 px.
  if (human && !o.old && o.cuts === 6) drops[2] = drops[5] = Math.min(o.bob, 0.8 / 48)
  const base = phases.map((p, i): MannequinPose => {
    if (!human && o.old) return { 'tail_1.raise': 12 }
    if (!human) return {
      'neck.nod': round1(5 * Math.cos(4 * Math.PI * p)), 'head.nod': round1(6 * Math.cos(4 * Math.PI * p)),
      'tail_1.raise': round1(12 + 10 * Math.sin(2 * Math.PI * p)),
      'tail_2.raise': round1(-6 * Math.cos(2 * Math.PI * p))
    }
    // Arms swing against the legs: the left arm back while the left foot is in front.
    const arm = o.swing * Math.cos(2 * Math.PI * p)
    // Less arm travel over the long compression, more through the quick passing pose. Feet stay planted.
    const phase = o.timed && o.cuts === 6 ? p + [0, 1, -1][i % 3] / 30 : p
    if (!o.old) return stridePose(phase, o.swing, 5, false)
    return {
      'torso.bend': 3, 'arm_l_up.raise': round1(-arm), 'arm_r_up.raise': round1(arm),
      'arm_l_lo.bend': round1(15 + Math.max(0, -arm) * 0.4), 'arm_r_lo.bend': round1(15 + Math.max(0, arm) * 0.4)
    }
  })
  // In four cuts each paw has just one swing pose. Show the forepaw reaching and the hind paw pushing off.
  const feet = !human && !o.old && !o.beastV3 && o.cuts === 4 ? phases.map(p => {
    const { chain } = gait.legs.find(({ phase }) => (p - phase + 1) % 1 >= gait.duty)!
    return { [chain]: { z: (chain.startsWith('fl') ? 0.58 : -0.46) * cycle, lift: 0.24 * o.leg } }
  }) : undefined
  const cuts = gaitCuts(gaitFit(plan, o.leg), gait, base, drops, feet)
  return { support: cuts.map(c => c.support), poses: cuts.map((c) => c.pose), air: cuts.map((c) => c.air), travel: cycle / o.cuts }
}

/** W233: a 네발 run off the floor: the back rounded and the feet gathered under it (1), or the body stretched out (-1). */
function reachedPose(pose: MannequinPose, way: 1 | -1): MannequinPose {
  const more: MannequinPose = { 'chest.bend': way * 10 }
  for (const side of ['l', 'r']) {
    more[`fl_${side}_up.raise`] = way * -28
    more[`hl_${side}_thigh.raise`] = way * 30
    more[`fl_${side}_lo.bend`] = way * 20
    more[`hl_${side}_shin.bend`] = way * 15
  }
  const { parts } = bodyPlanFor({ template: 'quadruped', templateVersion: 1 })
  return Object.fromEntries([...new Set([...Object.keys(pose), ...Object.keys(more)])].map((key) => {
    const [part, name] = key.split('.')
    const angle = parts.find(({ id }) => id === part)?.angles.find((a) => a.name === name)
    const n = round1((pose[key] ?? 0) + (more[key] ?? 0))
    return [key, angle ? clamp(n, angle.min, angle.max) : n] as const
  }).filter(([, n]) => n !== 0))
}

// Shoulders turn against the stepping leg. The elbows follow the backswing a little later.
function stridePose(p: number, swing: number, lean: number, running: boolean): MannequinPose {
  const arm = swing * Math.cos(2 * Math.PI * p)
  const twist = round1(arm * (running ? 0.3 : 0.45))
  const load = Math.sin(4 * Math.PI * p)
  const elbow = (a: number) => round1(running ? 85 - a * 0.22 : 18 + Math.max(0, a) * 0.5)
  const lag = Math.sin(2 * Math.PI * p) * swing * 0.2
  return {
    'torso.bend': round1(lean + load * (running ? 4 : 2)), 'torso.twist': twist,
    'head.turn': -twist, 'head.nod': round1(-load * 2),
    'arm_l_up.raise': round1(-arm), 'arm_r_up.raise': round1(arm),
    'arm_l_lo.bend': elbow(arm + lag), 'arm_r_lo.bend': elbow(-arm - lag)
  }
}

/** A run: 사람형 6 cuts (닿음, 밀어냄, 공중 for each foot), 네발 4 (앞발 닿음, 모아 뜸, 뒷발 닿음, 뻗어 뜸). */
export function runPoses(plan: GaitPlan, o: { leg: number; stride: number; bounce: number; lean: number; old?: boolean; beastV3?: boolean }): GaitMotion {
  const human = plan === 'humanoid'
  const count = human ? 6 : 4
  const steps = human ? 2 : 1
  const cycle = steps * o.stride * o.leg
  const gait: Gait = human
    ? { legs: LEGS.humanoid.run, duty: 0.3, cycle, reach: 0.15, lift: 0.3 * o.leg, toe: 25, crouch: 0.04 * o.leg }
    : { legs: o.old ? OLD_RUN : LEGS.quadruped.run, duty: 0.2, cycle, reach: 0.1, lift: 0.22 * o.leg, toe: 30, crouch: 0.03 * o.leg }
  const phases = Array.from({ length: count }, (_, i) => i / count)
  const base = phases.map((p): MannequinPose => {
    if (!human) return { 'chest.bend': o.lean, 'tail_1.raise': round1(20 + 5 * Math.sin(4 * Math.PI * p)), 'neck.nod': 5 }
    const arm = 40 * Math.cos(2 * Math.PI * p)
    if (!o.old) return stridePose(p + 1 / 12, 50, o.lean, true)
    return { 'torso.bend': o.lean, 'arm_l_up.raise': round1(-arm), 'arm_r_up.raise': round1(arm), 'arm_l_lo.bend': 85, 'arm_r_lo.bend': 85 }
  })
  const drops = human && !o.old ? phases.map((_, i) => i % 3 === 1 ? 0.09 * o.leg : 0) : []
  const cuts = gaitCuts(gaitFit(plan, o.leg), gait, base, drops)
  // Open the stride in flight. The trailing heel stays up until the other foot lands.
  if (human && !o.old) for (const [i, front, back] of [[2, 'r', 'l'], [5, 'l', 'r']] as const) {
    const reach = Math.min(o.stride, 1.3)
    Object.assign(cuts[i].pose, {
      [`leg_${front}_up.raise`]: round1(42 + 28 * reach), [`leg_${front}_lo.bend`]: 78,
      [`leg_${back}_up.raise`]: round1(-18 * reach), [`leg_${back}_lo.bend`]: 54,
      [`foot_${front}.bend`]: 10, [`foot_${back}.bend`]: 22
    })
    Object.assign(cuts[(i + 1) % count].pose, {
      [`leg_${back}_up.raise`]: 4, [`leg_${back}_lo.bend`]: 80, [`foot_${back}.bend`]: 25
    })
  }
  if (!human && !o.old && o.beastV3) for (const [i, way] of [[1, 1], [3, -1]] as const) cuts[i].pose = reachedPose(cuts[i].pose, way)
  const poses = cuts.map((c) => (c.air && o.bounce ? { ...c.pose, 'root.y': o.bounce } : c.pose))
  if (!human && !o.old && !o.beastV3) {
    // Curl the spine around the gathered paws, then lead with the forelegs as the back opens.
    const gather = poses[1]
    const stretch = poses[3]
    // Floor-relative poses sink as the feet fold up. Restore the lost height before adding the bounce.
    if (o.bounce) {
      gather['root.y'] = o.bounce + 0.10
      stretch['root.y'] = o.bounce + 0.16
    }
    Object.assign(gather, { 'root.pitch': -15, 'chest.bend': 30, 'chest.z': -0.05, 'neck.nod': -10, 'head.nod': -4, 'tail_1.raise': 24, 'tail_2.raise': 16 })
    Object.assign(stretch, { 'root.pitch': 9, 'chest.bend': -14, 'neck.nod': 14, 'head.nod': -7, 'tail_1.raise': -8, 'tail_2.raise': -5 })
    for (const side of ['l', 'r']) {
      const lag = side === 'l' ? 0 : 12
      Object.assign(poses[0], {
        [`hl_${side}_thigh.raise`]: 8 + lag, [`hl_${side}_shin.bend`]: 90, [`hl_${side}_foot.bend`]: 32
      })
      Object.assign(poses[2], {
        [`fl_${side}_up.raise`]: -28 - lag, [`fl_${side}_lo.bend`]: 108, [`fl_${side}_foot.bend`]: 110
      })
      Object.assign(gather, {
        [`fl_${side}_up.raise`]: -60 + lag, [`fl_${side}_lo.bend`]: 4, [`fl_${side}_foot.bend`]: 60,
        [`hl_${side}_thigh.raise`]: 72 - lag, [`hl_${side}_shin.bend`]: 20 + lag, [`hl_${side}_foot.bend`]: 46
      })
      Object.assign(stretch, {
        [`fl_${side}_up.raise`]: 65 - lag, [`fl_${side}_lo.bend`]: 14, [`fl_${side}_foot.bend`]: 62,
        [`hl_${side}_thigh.raise`]: -48 + lag, [`hl_${side}_shin.bend`]: 27, [`hl_${side}_foot.bend`]: 12
      })
    }
  }
  return {
    poses,
    support: cuts.map(c => c.support),
    air: cuts.map((c) => c.air),
    travel: cycle / count
  }
}

/**
 * 네발 뛰기 v6: replace the 30° hinge with two arcs tangent at the waist. At the leg mounts the arcs have
 * turned 30° × .72 in front and −30° × .76 behind. Undo the extra turn beyond the old ±15° on each leg.
 */
export function roundBack(pose: MannequinPose, leg: number, target: BodyPlanRef = { template: 'quadruped', templateVersion: 2 }): void {
  const fit = { ...gaitFit('quadruped', leg), template: target.template, templateVersion: target.templateVersion }
  const before = posedModel(fit, pose).world
  delete pose['root.pitch']
  delete pose['chest.bend']
  delete pose['chest.z']
  Object.assign(pose, { 'spine.curl': -30, 'chest.curl': 30, 'neck.nod': -23.7, 'tail_1.raise': 39 })
  for (const side of ['l', 'r']) {
    pose[`fl_${side}_up.raise`] += 6.6
    pose[`hl_${side}_thigh.raise`] -= 7.8
  }
  // Move the hips back to their previous depth, then the shoulders relative to the hips. Floor alignment
  // already restores the common height. The dragon and the built-in beast have different body proportions.
  const after = posedModel(fit, pose).world
  const shift = (id: string) => new Vector3().setFromMatrixPosition(before.get(id)!).sub(new Vector3().setFromMatrixPosition(after.get(id)!))
  const hip = shift('hl_l_thigh')
  const shoulder = shift('fl_l_up').sub(hip)
  pose['root.z'] = hip.z
  pose['chest.z'] = shoulder.z
  pose['chest.y'] = shoulder.y
}

// ── 제자리 동작: 대기와 공격 ───────────────────────────────

/** Every leg of the plan, standing the whole time. */
const STAND_LEGS: Record<GaitPlan, GaitLeg[]> = {
  humanoid: [{ chain: 'leg_l', phase: 0 }, { chain: 'leg_r', phase: 0 }],
  quadruped: ['fl_l', 'fl_r', 'hl_l', 'hl_r'].map((chain) => ({ chain, phase: 0 }))
}

/**
 * W55b: cuts in place: every foot stays where it stands while `base[i]` moves the rest of the body and `drops[i]`
 * (키 단위) lowers it, the knees bending to keep the feet on the floor (대기의 숨, 공격의 웅크림).
 */
export function standPoses(plan: GaitPlan, o: { leg: number; base: MannequinPose[]; drops: number[] }): MannequinPose[] {
  return stepPoses(plan, o).poses
}

/** W134: the same with each cut's feet put where `feet` says (공격의 내디딤); a foot with a `lift` is off the floor. */
export function stepPoses(plan: GaitPlan, o: { leg: number; base: MannequinPose[]; drops: number[]; feet?: Record<string, FootPlace>[] }): { poses: MannequinPose[]; support: string[][] } {
  const gait: Gait = { legs: STAND_LEGS[plan], duty: 1, cycle: 0, reach: 0, lift: 0, toe: 0, crouch: 0 }
  const cuts = gaitCuts(gaitFit(plan, o.leg), gait, o.base, o.drops, o.feet)
  return { poses: cuts.map((c) => c.pose), support: cuts.map((c) => c.support) }
}

// Offset the feet and settle on the back leg without locking either knee.
export function relaxedStance(leg: number, drop = 0): MannequinPose {
  return stepPoses('humanoid', {
    leg, drops: [0.008 * leg + drop], feet: [{ leg_l: { z: -0.29 * leg }, leg_r: { z: 0.17 * leg } }],
    base: [{ 'root.z': -0.045 * leg, 'torso.bend': 3, 'arm_l_up.raise': -18, 'arm_l_lo.bend': 18, 'arm_r_up.raise': 10, 'arm_r_lo.bend': 20 }]
  }).poses[0]
}
