import { bodyPlanFor, type BodyPlanRef } from './bodyPlan'
import { motionForBody, motionMatch } from './bodyMotion'
import type { ChainSpec, MannequinPose } from './mannequin'
import { defaultMotions, DEFAULT_POSE_PLANS, flipPose, previewFit, type DefaultMotion, type MotionDoc } from './mannequinMotion'
import type { BodyPlanItem } from './mannequinLibrary'
import { gaitCuts } from './gaits'
import { posedModel } from './mannequinModel'

/** 주먹 짚고 걷기: the forward leans tried, least first. */
const LEANS = [45, 50, 55]

const beats = (durations: number[]) => durations.map((ms, index) => ({ id: `c${index + 1}`, label: `컷 ${index + 1}`, ms }))

export function bodyMotionDefaults(items: readonly BodyPlanItem[]): DefaultMotion[] {
  return [
    ...DEFAULT_POSE_PLANS.flatMap(defaultMotions),
    ...items.flatMap((item) => item.version === null ? [] : bodyDefaultsFor({ template: item.id, templateVersion: item.version }))
  ]
}

export function bodyDefaultsFor({ template, templateVersion }: BodyPlanRef, { legacyCrawl = false } = {}): DefaultMotion[] {
  const ref = { template, templateVersion }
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
    } else {
      // W154: a body that only flies moves by its wings, so the game's 걷기 is the 날갯짓; its 공격 is a dive.
      const [{ doc }] = options
      const requires = wings.map(({ name }) => name)
      options.unshift(add('fly', '걷기', [], [], { cuts: doc.cuts, keys: doc.keys, ground: 'none', requires }))
      const dive = (amount: number, fold: number, y: number, z: number, pitch: number): MannequinPose =>
        ({ ...flap(amount, fold), 'root.y': y, 'root.z': z, 'root.pitch': pitch })
      const attack = add('dive', '공격', [140, 110, 80, 110, 130], [
        dive(45, 0.2, 0.06, -0.08, -15), dive(70, 0, 0.12, -0.12, -25), dive(-10, 1, -0.06, 0.16, 30), dive(-30, 0.4, 0, 0.1, 10), dive(20, 0, 0, 0, 0)
      ], { loop: false, ground: 'none', requires })
      options.push({ ...attack, doc: { ...attack.doc, cuts: attack.doc.cuts.map((cut, i) => ({ ...cut, label: ['날개 듦', '물러나 힘 모음', '덮침', '날개로 멈춤', '돌아옴'][i] })) } })
    }
    return options
  }
  if (['hand_l', 'hand_r', 'foot_l', 'foot_r'].every((id) => body.contacts.includes(id))) {
    // M12b: hands and feet step like a four-legged walk (왼 발, 왼 손, 오른 발, 오른 손), each standing one held where
    // it landed while the body goes on by the travel. The body leans forward, arms hanging straight down and knees
    // bent, as far as lets the standing hands and feet best reach the floor (each body's arms and legs differ). Leaning
    // further turns an upright drawing on its side, so the lean stays within `LEANS`.
    const travel = 0.08
    const fit = previewFit(ref, { azimuth: 270, elevation: 0 })
    const gait = {
      legs: [{ chain: 'leg_l', phase: -0.125 }, { chain: 'arm_l', phase: 0.125 }, { chain: 'leg_r', phase: 0.375 }, { chain: 'arm_r', phase: 0.625 }],
      duty: 0.75, cycle: travel * 4, reach: 0.375, lift: 0.16, toe: 10, crouch: 0
    }
    const lean = (deg: number) => gaitCuts(fit, gait, Array.from({ length: 4 }, () => ({ 'torso.bend': deg, 'arm_l_up.raise': deg, 'arm_r_up.raise': deg })))
    const gap = (cuts: ReturnType<typeof lean>) => Math.max(...cuts.map((c) => c.gap))
    const steps = LEANS.map(lean).reduce((best, cuts) => (gap(cuts) < gap(best) - 0.005 ? cuts : best))
    return [add('knuckle', '주먹 짚고 걷기', [155, 125, 155, 125], steps.map((c) => c.pose), {
      ground: 'floor', travel, requires: ['arm_l', 'arm_r', 'leg_l', 'leg_r']
    })]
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
      const bellySlides = ['body_1', 'body_2', 'body_3'].some((id) => body.contactWays?.[id] === 'slide')
      // Recognize the previous default in saved motions, too.
      const poses: MannequinPose[] = legacyCrawl || !bellySlides ? [
        { 'body_2.bend': -8, 'flip_l_up.raise': 24, 'flip_l_lo.bend': 20 },
        { 'body_2.bend': 12, 'body_3.bend': -8, 'flip_r_up.raise': -16, 'flip_r_lo.bend': 30 }
      ] : [
        // The belly stays down as each front flipper pulls and lifts in turn.
        { 'body_2.bend': 7, 'body_3.bend': 5, 'flip_l_up.raise': 65, 'flip_l_up.spread': 20, 'flip_l_lo.bend': -65, 'flip_r_up.raise': 80, 'flip_r_lo.bend': -30 },
        { 'body_2.bend': 12, 'body_3.bend': 5, 'flip_l_up.raise': 80, 'flip_l_lo.bend': -25, 'flip_r_up.raise': 75, 'flip_r_lo.bend': -38 }
      ]
      options.push(add('crawl', '기어가기', [145, 125, 145, 125], mirror(poses), {
        ground: 'floor', travel: 0.06, requires: ['flip_l', 'flip_r']
      }))
    }
    return options
  }
  // M12d (설계 9-4): a body with more than four legs on the floor (a crab drafted from its 06) walks with each side's
  // legs in two groups that take turns, the next leg along the body in the other group, the other side the other way.
  const standing = new Set(body.contacts)
  const legs = chains.filter((chain): chain is Extract<ChainSpec, { kind: 'limb' }> => chain.kind === 'limb' &&
    body.parts.some((part) => standing.has(part.id) && (part.id === chain.parts[1] || part.parent === chain.parts[1])))
  if (legs.length > 4) {
    const travel = 0.05
    const fit = previewFit(ref, { azimuth: 270, elevation: 0 })
    const sideOf = (chain: (typeof legs)[number]) => body.parts.find((part) => part.id === chain.parts[0])?.side ?? null
    // Along the body (the model's z, either end first): the next leg on a side goes in the other group.
    const { world } = posedModel(fit)
    const along = (chain: (typeof legs)[number]) => world.get(chain.parts[0])?.elements[14] ?? 0
    const order = new Map<string | null, number>()
    const gait = {
      legs: [...legs].sort((a, b) => along(a) - along(b)).map((chain) => {
        const side = sideOf(chain)
        const i = order.get(side) ?? 0
        order.set(side, i + 1)
        return { chain: chain.name, phase: ((i + (side === 'r' ? 1 : 0)) % 2) * 0.5 }
      }),
      duty: 0.6, cycle: travel * 4, reach: 0.375, lift: 0.08, toe: 0, crouch: 0
    }
    const cuts = gaitCuts(fit, gait, Array.from({ length: 4 }, () => ({})))
    return [add('walk', '걷기', [140, 140, 140, 140], cuts.map((c) => c.pose), { ground: 'floor', travel, requires: legs.map(({ name }) => name) })]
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
