/**
 * W154: 점프, 구르기 and 쏘기 as starting poses for a 사람형 body, and for a body drafted from it. Each is a plain
 * default motion (no 틀 values); the person changes the poses in the 자세 screen.
 */
import { motionForBody } from './bodyMotion'
import { bodyPoints, massOf } from './bodyMass'
import { bodyPlan, bodyPlanFor, sameBody, type BodyPlanRef } from './bodyPlan'
import { onFloor, stepPoses, type FootPlace } from './gaits'
import type { MannequinFit, MannequinPose } from './mannequin'
import { partLowest, posedModel } from './mannequinModel'
import { cutPose, cutStarts, previewFit, type DefaultMotion, type MotionDoc } from './mannequinMotion'

const HUMANOID = { template: 'humanoid', templateVersion: 1 }

interface Beat { label: string; ms: number; pose: MannequinPose; down?: true }

function motion(id: string, name: string, beats: Beat[]): DefaultMotion {
  const round = (pose: MannequinPose): MannequinPose => Object.fromEntries(Object.entries(pose)
    .map(([key, n]) => [key, Math.round(n * 1000) / 1000]).filter(([, n]) => n !== 0))
  const doc: MotionDoc = {
    kind: 'motion', ...HUMANOID, name, loop: false, travel: 0, hit: null,
    cuts: beats.map(({ label, ms, down }, i) => ({ id: `c${i + 1}`, label, ms, ...(down && { air: true }) })),
    keys: Object.fromEntries(beats.map(({ pose }, i) => [`c${i + 1}`, { pose: round(pose), ease: 'step' as const }]))
  }
  return { id, name, doc }
}

/**
 * W233: the root turns about the hips, so a body going over would jump back and forth. Each cut off the feet is put on
 * the floor with its weight on the straight way between the cuts that stand before and after it, for this body.
 */
function rolledOn(fit: MannequinFit, doc: MotionDoc): MotionDoc {
  const at = (pose: MannequinPose) => massOf(bodyPoints(fit, posedModel(fit, pose)).weights).middle
  const middle = (pose: MannequinPose): number => at(pose).z
  const height = (pose: MannequinPose): number => at(pose).y
  const starts = cutStarts(doc.cuts)
  const last = doc.cuts.length - 1
  const [from, to] = [middle(cutPose(doc, 0)), middle(cutPose(doc, last))]
  const keys = Object.fromEntries(doc.cuts.map(({ id, air }, i) => {
    if (!air) return [id, doc.keys[id]]
    const { 'root.y': _y, 'root.z': _z, ...pose } = doc.keys[id].pose
    const model = posedModel(fit, pose)
    const low = Math.min(...model.parts.flatMap((part) => partLowest(model, part.id) ?? []))
    const per = { y: height({ ...pose, 'root.y': 1 }) - height(pose), z: middle({ ...pose, 'root.z': 1 }) - middle(pose) }
    const z = (from + (to - from) * starts[i] / starts[last] - middle(pose)) / per.z
    return [id, { ...doc.keys[id], pose: { ...pose, 'root.y': Math.round(-low / per.y * 1000) / 1000, 'root.z': Math.round(z * 1000) / 1000 } }]
  }))
  return { ...doc, keys }
}

function humanoidActions(): DefaultMotion[] {
  const leg = bodyPlanFor(HUMANOID).body.find(({ id }) => id === 'leg')!.value
  /** Both feet on the floor at `feet`, the knees bending for `drop`. */
  const stand = (base: MannequinPose, drop: number, [l, r]: [FootPlace, FootPlace] = [{ z: 0 }, { z: 0 }]): MannequinPose =>
    stepPoses('humanoid', { leg, base: [base], drops: [drop * leg], feet: [{ leg_l: l, leg_r: r }] }).poses[0]
  const arms = (raise: number, spread: number, bend: number): MannequinPose => ({
    'arm_l_up.raise': raise, 'arm_r_up.raise': raise, 'arm_l_up.spread': spread, 'arm_r_up.spread': spread, 'arm_l_lo.bend': bend, 'arm_r_lo.bend': bend
  })
  const legs = (raise: number, bend: number): MannequinPose => ({ 'leg_l_up.raise': raise, 'leg_r_up.raise': raise, 'leg_l_lo.bend': bend, 'leg_r_lo.bend': bend })
  const tuck: MannequinPose = { 'torso.bend': 45, 'head.nod': 40, ...arms(70, 5, 80), ...legs(110, 135) }
  const roll = (pitch: number, more: MannequinPose = {}): MannequinPose => onFloor('humanoid', leg, { ...tuck, ...more, 'root.pitch': pitch })
  const wide: [FootPlace, FootPlace] = [{ z: 0.3 * leg }, { z: -0.25 * leg }]
  const aim: MannequinPose = {
    'torso.twist': 20, 'head.turn': -20, 'arm_r_up.raise': 90, 'arm_r_lo.bend': 5, 'arm_l_up.raise': 75, 'arm_l_up.spread': -15, 'arm_l_lo.bend': 45
  }
  return [
    motion('humanoid-jump', '점프', [
      { label: '웅크림', ms: 100, pose: stand({ 'torso.bend': 28, 'head.nod': -15, ...arms(-35, 10, 20) }, 0.27) },
      { label: '박차고 오름', ms: 80, pose: { 'root.y': 0.06, 'torso.bend': 5, 'head.nod': -12, ...arms(110, 15, 15), 'arm_l_up.raise': 75, 'leg_l_up.raise': 47, 'leg_r_up.raise': -14, 'leg_l_lo.bend': 60, 'leg_r_lo.bend': 15 } },
      { label: '가장 높음', ms: 140, pose: { 'root.y': 0.19, 'torso.bend': 8, ...arms(115, 35, 25), 'arm_l_up.raise': 130, 'leg_l_up.raise': 65, 'leg_l_lo.bend': 95, 'leg_r_up.raise': 20, 'leg_r_lo.bend': 70 } },
      { label: '내려옴', ms: 100, pose: { 'root.y': 0.07, 'torso.bend': 5, 'head.nod': 10, ...arms(80, 55, 15), 'leg_l_up.raise': 28, 'leg_l_lo.bend': 12, 'leg_r_up.raise': -5, 'leg_r_lo.bend': 26 } },
      { label: '착지', ms: 130, pose: stand({ 'torso.bend': 30, 'head.nod': -10, ...arms(25, 45, 30) }, 0.3) }
    ]),
    motion('humanoid-roll', '구르기', [
      { label: '몸 낮춤', ms: 100, pose: stand({ 'torso.bend': 45, 'head.nod': 20, ...arms(75, 5, 30) }, 0.5, [{ z: 0.15 * leg }, { z: -0.2 * leg }]) },
      { label: '앞으로 넘어감', ms: 60, pose: roll(50), down: true },
      { label: '어깨로 구름', ms: 50, pose: roll(115, { 'torso.bend': 60, 'head.nod': 55 }), down: true },
      { label: '등으로 구름', ms: 50, pose: roll(-155, { 'torso.bend': 60, 'head.nod': 55 }), down: true },
      { label: '다리가 넘어옴', ms: 70, pose: roll(-70), down: true },
      { label: '일어남', ms: 120, pose: stand({ 'torso.bend': 30, 'head.nod': -10, ...arms(35, 15, 50) }, 0.4, [{ z: 0.15 * leg }, { z: -0.2 * leg }]) }
    ]),
    motion('humanoid-shoot', '쏘기', [
      { label: '들어 올림', ms: 90, pose: stand({ ...aim, 'arm_r_up.raise': 50, 'arm_r_lo.bend': 50, 'arm_l_up.raise': 45, 'arm_l_lo.bend': 65 }, 0.05, wide) },
      { label: '겨눔', ms: 120, pose: stand({ ...aim, 'torso.bend': 4 }, 0.08, wide) },
      { label: '쏨', ms: 60, pose: stand({ ...aim, 'torso.bend': 1, 'arm_r_up.raise': 91, 'arm_r_lo.bend': 8 }, 0.08, wide) },
      { label: '반동', ms: 90, pose: stand({ ...aim, 'root.z': -0.05 * leg, 'torso.bend': -2, 'arm_r_up.raise': 87, 'arm_r_lo.bend': 21, 'arm_l_up.raise': 73 }, 0.1, wide) },
      { label: '다시 겨눔', ms: 120, pose: stand(aim, 0.05, wide) }
    ])
  ]
}

export function actionMotions(ref: BodyPlanRef): DefaultMotion[] {
  const plan = ref.template === 'humanoid' ? { id: 'humanoid', version: ref.templateVersion } : bodyPlan(ref.template, ref.templateVersion)?.from
  if (plan?.id !== 'humanoid' || !sameBody({ template: plan.id, templateVersion: plan.version }, { template: 'humanoid', templateVersion: 1 })) return []
  const fit = previewFit(ref, { azimuth: 270, elevation: 0 })
  return humanoidActions().map(({ id, name, doc }) => {
    const own = ref.template === 'humanoid' ? doc : motionForBody(doc, fit)
    return { id, name, doc: id === 'humanoid-roll' ? rolledOn(fit, own) : own }
  })
}
