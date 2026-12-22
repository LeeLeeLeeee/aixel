/**
 * M12b 걸음 자세: walks, runs and 주먹 짚고 걷기 worked out from where each foot is, not written as angles. Every foot
 * follows one path over the cycle: on the floor it goes back by exactly the motion's travel (so the 디딘 발 does not
 * slide and the 보폭 is the 이동 값), in the air it swings forward with a lift. The body is as high as the standing
 * legs reach, and each leg's two angles come from its two bones (2-bone IK in the side plane), its foot kept level
 * while it stands. Measured on the plan's own model, so any body with the same plan and leg length gets the same
 * angles. Pure.
 */
import { Vector3 } from 'three'
import { bodyPlanFor } from './bodyPlan'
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
  // shows the foot that just landed at the front of its step. 뛰기: the fore pair lands, then the hind pair.
  quadruped: {
    walk: [{ chain: 'hl_l', phase: -0.125 }, { chain: 'fl_l', phase: 0.125 }, { chain: 'hl_r', phase: 0.375 }, { chain: 'fl_r', phase: 0.625 }],
    run: [{ chain: 'fl_l', phase: 0 }, { chain: 'fl_r', phase: 0.06 }, { chain: 'hl_l', phase: 0.5 }, { chain: 'hl_r', phase: 0.56 }]
  }
}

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
export function walkPoses(plan: GaitPlan, o: { leg: number; stride: number; cuts: number; bob: number; swing: number }): GaitMotion {
  const human = plan === 'humanoid'
  const steps = human ? 2 : 1
  const cycle = steps * o.stride * o.leg
  const gait: Gait = human
    ? { legs: LEGS.humanoid.walk, duty: 0.6, cycle, reach: 0.25, lift: 0.2 * o.leg, toe: 8, crouch: 0 }
    : { legs: LEGS.quadruped.walk, duty: 0.75, cycle, reach: 0.375, lift: 0.1 * o.leg, toe: 10, crouch: 0 }
  const phases = Array.from({ length: o.cuts }, (_, i) => i / o.cuts)
  // Lowest just after each landing (두발: cuts 2 and 5 of 6; 네발: every other quarter).
  const drops = phases.map((p) => o.bob * Math.max(0, Math.cos(2 * Math.PI * (human ? 2 * (p - 1 / 6) : 2 * p))))
  const base = phases.map((p): MannequinPose => {
    if (!human) return { 'tail_1.raise': 12 }
    // Arms swing against the legs: the left arm back while the left foot is in front.
    const arm = o.swing * Math.cos(2 * Math.PI * p)
    return {
      'torso.bend': 3, 'arm_l_up.raise': round1(-arm), 'arm_r_up.raise': round1(arm),
      'arm_l_lo.bend': round1(15 + Math.max(0, -arm) * 0.4), 'arm_r_lo.bend': round1(15 + Math.max(0, arm) * 0.4)
    }
  })
  const cuts = gaitCuts(gaitFit(plan, o.leg), gait, base, drops)
  return { support: cuts.map(c => c.support), poses: cuts.map((c) => c.pose), air: cuts.map((c) => c.air), travel: cycle / o.cuts }
}

/** A run: 사람형 6 cuts (닿음, 밀어냄, 공중 for each foot), 네발 4 (앞발 닿음, 모아 뜸, 뒷발 닿음, 뻗어 뜸). */
export function runPoses(plan: GaitPlan, o: { leg: number; stride: number; bounce: number; lean: number }): GaitMotion {
  const human = plan === 'humanoid'
  const count = human ? 6 : 4
  const steps = human ? 2 : 1
  const cycle = steps * o.stride * o.leg
  const gait: Gait = human
    ? { legs: LEGS.humanoid.run, duty: 0.3, cycle, reach: 0.15, lift: 0.3 * o.leg, toe: 25, crouch: 0.04 * o.leg }
    : { legs: LEGS.quadruped.run, duty: 0.2, cycle, reach: 0.1, lift: 0.22 * o.leg, toe: 30, crouch: 0.03 * o.leg }
  const phases = Array.from({ length: count }, (_, i) => i / count)
  const base = phases.map((p): MannequinPose => {
    if (!human) return { 'chest.bend': o.lean, 'tail_1.raise': round1(20 + 5 * Math.sin(4 * Math.PI * p)), 'neck.nod': 5 }
    const arm = 40 * Math.cos(2 * Math.PI * p)
    return { 'torso.bend': o.lean, 'arm_l_up.raise': round1(-arm), 'arm_r_up.raise': round1(arm), 'arm_l_lo.bend': 85, 'arm_r_lo.bend': 85 }
  })
  const cuts = gaitCuts(gaitFit(plan, o.leg), gait, base)
  return {
    poses: cuts.map((c) => (c.air && o.bounce ? { ...c.pose, 'root.y': o.bounce } : c.pose)),
    support: cuts.map(c => c.support),
    air: cuts.map((c) => c.air),
    travel: cycle / count
  }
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
