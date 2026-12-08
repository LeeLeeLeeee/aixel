import { bodyPlanFor, type BodyPlanRef } from './bodyPlan'
import { motionForBody, motionMatch } from './bodyMotion'
import type { ChainSpec, MannequinPose } from './mannequin'
import { defaultMotions, DEFAULT_POSE_PLANS, flipPose, previewFit, type DefaultMotion, type MotionDoc } from './mannequinMotion'
import type { BodyPlanItem } from './mannequinLibrary'

const beats = (durations: number[]) => durations.map((ms, index) => ({ id: `c${index + 1}`, label: `컷 ${index + 1}`, ms }))

export function bodyMotionDefaults(items: readonly BodyPlanItem[]): DefaultMotion[] {
  return [
    ...DEFAULT_POSE_PLANS.flatMap(defaultMotions),
    ...items.flatMap((item) => item.version === null || item.problem ? [] : defaultsFor({ template: item.id, templateVersion: item.version }))
  ]
}

function defaultsFor(ref: BodyPlanRef): DefaultMotion[] {
  const body = bodyPlanFor(ref)
  const chains = body.chainKinds ?? []
  const add = (code: string, name: string, durations: number[], poses: MannequinPose[], settings: Partial<MotionDoc>): DefaultMotion => ({
    id: `${body.id}-v${body.version}-${code}`, name: `${body.label} ${name}`, doc: {
      ...ref, kind: 'motion', name, cuts: beats(durations), loop: true, travel: 0, hit: null,
      keys: Object.fromEntries(poses.map((pose, i) => [`c${i + 1}`, { pose, ease: 'smooth' }])),
      ...settings
    }
  })
  const mirror = (poses: MannequinPose[]) => [...poses, ...poses.map((pose) => flipPose(ref, pose))]
  const wings = chains.filter((chain): chain is Extract<ChainSpec, { kind: 'wing' }> => chain.kind === 'wing' && chain.parts.length >= 2)
  if (wings.length) {
    const flap = (amount: number, fold: number): MannequinPose => Object.fromEntries(wings.flatMap(({ parts }) => [
      [`${parts[0]}.flap`, amount], [`${parts[0]}.sweep`, -10 - fold * 30], [`${parts[1]}.bend`, 10 + fold * 30]
    ]))
    const options = [add('flap', '날갯짓', [130, 85, 95, 115], [flap(65, 0), flap(0, 0), flap(-25, 0.2), flap(20, 0)], {
      ground: 'none', requires: wings.map(({ name }) => name)
    })]
    const walk = defaultMotions('quadruped').find(({ id }) => id === 'quadruped-walk')!
    const legs = ['fl_l', 'fl_r', 'hl_l', 'hl_r']
    if (legs.every((name) => body.chains[name])) {
      const fit = { ...previewFit(ref, { azimuth: 270, elevation: 0 }), rest: flap(65, 1) }
      const match = motionMatch(walk.doc, fit)
      if (!match.problem) {
        const { cuts, keys, travel } = motionForBody(walk.doc, fit, match)
        options.unshift(add('walk', '걷기', [], [], { cuts, keys, travel, ground: 'floor', requires: legs }))
      }
    }
    return options
  }
  if (['hand_l', 'hand_r', 'foot_l', 'foot_r'].every((id) => body.contacts.includes(id))) {
    const crouch = { 'torso.bend': 40, 'arm_l_up.raise': -38, 'arm_r_up.raise': -38, 'arm_l_lo.bend': 14, 'arm_r_lo.bend': 14 }
    return [add('knuckle', '주먹 짚고 걷기', [155, 125, 155, 125], mirror([
      { ...crouch, 'leg_l_up.raise': 18, 'arm_r_up.raise': -25 },
      { ...crouch, 'leg_r_up.raise': -10, 'leg_r_lo.bend': 22, 'arm_l_up.raise': -50 }
    ]), { ground: 'floor', travel: 0.08, requires: ['arm_l', 'arm_r', 'leg_l', 'leg_r'] })]
  }
  const swimming = chains.find((chain) => chain.kind === 'segments' && chain.name === 'body')
  if (swimming) {
    const tail = body.parts.find((part) => part.id === 'tail_fin')
    const flat = tail?.build?.shapes.find((shape) => shape.kind === 'flat')
    const verticalTail = flat?.points.every((point) => point.x === 0)
    const axis = verticalTail ? 'side' : 'bend'
    const options = [add('swim', '헤엄', [105, 85, 100, 110, 95, 105], [{ 'root.y': 0.05 }], {
      ground: 'none', waves: [{ chain: swimming.name, axis, amplitude: 15, cycles: 1, grow: 0.45 }]
    })]
    if (body.chains.flip_l && body.chains.flip_r) {
      options.push(add('crawl', '기어가기', [145, 125, 145, 125], mirror([
        { 'body_2.bend': -8, 'flip_l_up.raise': 24, 'flip_l_lo.bend': 20 },
        { 'body_2.bend': 12, 'body_3.bend': -8, 'flip_r_up.raise': -16, 'flip_r_lo.bend': 30 }
      ]), { ground: 'floor', travel: 0.06, requires: ['flip_l', 'flip_r'] }))
    }
    return options
  }
  const wheels = chains.filter((chain) => chain.kind === 'wheel')
  if (wheels.length) {
    return [add('roll', '굴러가기', [100, 100, 100, 100, 100, 100], [], {
      keys: { c1: { pose: {}, ease: 'smooth' }, c6: { pose: { 'root.y': 1 }, ease: 'smooth' } },
      ground: 'floor', rootYCells: true, travel: 0.021, requires: wheels.map(({ name }) => name)
    })]
  }
  return []
}
