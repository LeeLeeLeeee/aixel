import { bodyPlanFor, type BodyPlanRef } from './bodyPlan'
import { motionForBody, motionMatch } from './bodyMotion'
import { poseKeys, type ChainSpec, type MannequinPose } from './mannequin'
import { defaultMotions, DEFAULT_POSE_PLANS, flipPose, previewFit, type DefaultMotion, type MotionDoc } from './mannequinMotion'
import type { BodyPlanItem } from './mannequinLibrary'
import { gaitCuts } from './gaits'
import { posedModel } from './mannequinModel'

/** 주먹 짚고 걷기: the forward leans tried, least first. */
const LEANS = [45, 50, 55]

const beats = (durations: number[]) => durations.map((ms, index) => ({ id: `c${index + 1}`, label: `컷 ${index + 1}`, ms }))

export function bodyMotionDefaults(items: readonly BodyPlanItem[]): DefaultMotion[] {
  return [
    ...DEFAULT_POSE_PLANS.flatMap(id => defaultMotions(id)),
    ...items.flatMap((item) => item.version === null ? [] : bodyDefaultsFor({ template: item.id, templateVersion: item.version }))
  ]
}

export function bodyDefaultsFor({ template, templateVersion }: BodyPlanRef, { legacyCrawl = false, previous = false, previousTiming = false } = {}): DefaultMotion[] {
  const oldTiming = previous || previousTiming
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
  const available = new Set(poseKeys(body).map(({ key }) => key))
  const supported = (pose: MannequinPose) => Object.fromEntries(Object.entries(pose).filter(([key]) => available.has(key)))
  if (available.has('belly_front.z') && available.has('belly_back.z') && body.parts.some(({ id }) => id === 'belly_mid')) {
    // The two ends slide on the floor. Lowering both lifts the middle, with the load following half a beat later.
    const crawl = [
      [0, 0, 0], [0.07, -0.02, 0], [0.13, -0.04, 0.01], [0.08, -0.06, 0.05],
      [0.02, -0.02, 0.1], [-0.04, 0.06, 0.11], [-0.06, 0.12, 0.07], [-0.03, 0.06, 0.03]
    ]
    const poses = crawl.map(([front, back, rise], i) => supported({
      'belly_front.z': front, 'belly_back.z': back, 'belly_front.y': -rise, 'belly_back.y': -rise,
      'pack.y': crawl[(i + crawl.length - 1) % crawl.length][2] - rise
    }))
    return [add('crawl', '기어가기', crawl.map(() => 100), poses, { ground: 'floor', travel: 0.04 })]
  }
  const wings = chains.filter((chain): chain is Extract<ChainSpec, { kind: 'wing' }> => chain.kind === 'wing' && chain.parts.length >= 2)
  if (wings.length) {
    const flap = (amount: number, fold: number): MannequinPose => Object.fromEntries(wings.flatMap(({ parts }) => [
      [`${parts[0]}.flap`, amount], [`${parts[0]}.sweep`, -10 - fold * 30], [`${parts[1]}.bend`, 10 + fold * 30]
    ]))
    const legs = ['fl_l', 'fl_r', 'hl_l', 'hl_r']
    const fourLegs = legs.every((name) => body.chains[name])
    const beat = fourLegs && !previous
      ? [flap(75, 0), flap(15, 0), flap(-78, 0), flap(-15, 1)]
      : [flap(65, 0), flap(0, 0), flap(-25, 0.2), flap(20, 0)]
    if (!previous) {
      beat[2]['root.y'] = 0.06
      beat[3]['root.y'] = 0.09
    }
    // The legs trail throughout the stroke. The neck and tail follow the shoulders a beat later.
    if (fourLegs && !previous) beat.forEach((wing, i) => {
      const lag = [0, -1, 0, 1][i]
      const curl = [1, 0, -1, 0][i]
      const pose: MannequinPose = {
        'neck_1.bend': 20 + 18 * lag, 'neck_2.bend': 8 * curl, 'head.nod': -15 - 12 * lag,
        'tail_1.bend': -12 - 18 * lag, 'tail_2.bend': -8 * curl, 'tail_4.bend': 16 * lag
      }
      for (const side of ['l', 'r']) {
        const offset = side === 'l' ? 0 : 15
        Object.assign(pose, {
          [`fl_${side}_up.raise`]: -55 + offset + 5 * lag, [`fl_${side}_lo.bend`]: 15, [`fl_${side}_foot.bend`]: 55,
          [`hl_${side}_thigh.raise`]: -32 + offset + 10 * lag, [`hl_${side}_shin.bend`]: 58, [`hl_${side}_foot.bend`]: 14
        })
      }
      Object.assign(wing, supported(pose))
    })
    const options = [add('flap', '날갯짓', [130, 85, 95, 115], beat, {
      ground: 'none', requires: wings.map(({ name }) => name)
    })]
    const walk = defaultMotions('quadruped', previous, oldTiming).find(({ id }) => id === 'quadruped-walk')!
    if (fourLegs) {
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
    return [add('knuckle', '주먹 짚고 걷기', oldTiming ? [155, 125, 155, 125] : [110, 170, 110, 170], steps.map((c) => c.pose), {
      ground: 'floor', travel, requires: ['arm_l', 'arm_r', 'leg_l', 'leg_r']
    })]
  }
  const swimming = chains.find((chain) => chain.kind === 'segments' && chain.name === 'body')
  if (swimming) {
    const tail = body.parts.find((part) => part.id === 'tail_fin')
    const flat = tail?.build?.shapes.find((shape) => shape.kind === 'flat')
    const verticalTail = flat?.points.every((point) => point.x === 0)
    const axis = verticalTail ? 'side' : 'bend'
    // In profile the crest passes from snout to tail, one joint per cut. Each bend is relative to its parent.
    const swim = previous ? [{ 'root.y': 0.05 }] : [0, 1, 1, 0, -1, -1].map((rise, i) => {
      const pose: MannequinPose = { 'root.y': 0.05 + 0.08 * rise }
      const bend = verticalTail ? 1 : 0.65
      Object.assign(pose, supported({
        'body_1.bend': bend * [-9, -8, 1, 9, 8, -1][i], 'body_2.bend': bend * [2, -9, -12, -2, 9, 12][i],
        'body_3.bend': bend * [29, 5, -25, -29, -5, 25][i], 'tail_fin.bend': [10, 25, 15, -10, -25, -15][i]
      }))
      if (body.chains.flip_l && body.chains.flip_r) Object.assign(pose, supported({
        'flip_l_up.raise': 35 * rise, 'flip_r_up.raise': -35 * rise
      }))
      return pose
    })
    const options = [add('swim', '헤엄', oldTiming ? [105, 85, 100, 110, 95, 105] : [80, 95, 125, 80, 95, 125], swim, {
      ground: 'none', waves: [{ chain: swimming.name, axis, amplitude: previous ? 15 : verticalTail ? 30 : 3, cycles: 1, grow: 0.45 }]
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
    return [add('walk', '걷기', oldTiming ? [140, 140, 140, 140] : [170, 110, 170, 110], cuts.map((c) => c.pose), { ground: 'floor', travel, requires: legs.map(({ name }) => name) })]
  }
  const wheels = chains.filter((chain) => chain.kind === 'wheel')
  if (wheels.length) {
    return [add('roll', '굴러가기', [100, 100, 100, 100, 100, 100], [], {
      keys: previous
        ? { c1: { pose: {}, ease: 'smooth' }, c6: { pose: { 'root.y': 1 }, ease: 'smooth' } }
        // The last cut stays a cell up in the picture: drawn like the first, the loop would stop for a cut.
        : { c1: { pose: {}, ease: 'smooth' }, c4: { pose: { 'root.y': 1 }, ease: 'smooth' }, c6: { pose: { 'root.y': 0.6 }, ease: 'smooth' } },
      ground: 'floor', rootYCells: true, travel: 0.021, requires: wheels.map(({ name }) => name)
    })]
  }
  return []
}
