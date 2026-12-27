/**
 * M11d-2 동작 틀 (design v4 6-3): a ready-made 모형 동작 with a few values to slide (보폭, 빠르기 …). A template is a
 * function 「values → keys」 with an id and a version; the motion it makes says which template, version and values
 * it came from (`MotionDoc.from`), so the same values make the same keys again and a hand-edited key is noticed.
 * 사람형 and 네발 have walking, running, 대기 and 공격 (W55b; the other bodies come after M11c). Pure.
 */
import { bodyPlan, bodyPlanFor, sameBody, type BodyPlanRef } from './bodyPlan'
import { motionMatch } from './motionMatch'
import { knownPartLabel } from './partNames'
import { clampPoseValue, otherSidePart, poseKeys, type AssetViewpoint, type MannequinFit, type MannequinPose, type MannequinTemplateId } from './mannequin'
import { onFloor, relaxedStance, roundBack, runPoses, standPoses, stepPoses, walkPoses, type GaitPlan } from './gaits'
import { flipPose, motionLength, type MotionCut, type MotionDoc, type MotionKey } from './mannequinMotion'

/** One value a person slides. `choices` (컷 수) takes only those numbers. */
export interface TemplateValue {
  id: string
  label: string
  unit: string
  min: number
  max: number
  step: number
  value: number
  choices?: readonly number[]
  hint?: string
  /**
   * W56b: only for a character with a weapon part. Left out of the given values (a body without a weapon, or a motion
   * made before the value existed), the template uses this and `from.values` does not record it.
   */
  missing?: number
}

export interface MotionTemplate {
  id: string
  version: number
  plan: MannequinTemplateId
  /** The motion's name on the character (「걷기」). */
  name: string
  /** 「사람형 걷기」. */
  label: string
  /** W55b: 대기 repeats, 공격 plays once. */
  loop: boolean
  /** W55b: the arm holding something stays as drawn (걷기, 뛰기, 대기); an attack swings it. */
  holdArm: boolean
  /** Shoulder raise, elbow bend and wrist bend per cut when carrying an item, in degrees. */
  carryArm?: readonly (readonly [raise: number, elbow: number, wrist: number])[]
  values: readonly TemplateValue[]
}

/** The body the values are measured on: leg length and cells per 몸 높이 (키 단위). */
export interface TemplateBasis {
  leg: number
  scale: number
  /** W134: the person said the character holds things in its left hand, so 공격 strikes with the left arm. */
  hand?: 'left'
}

/** What a motion made from a template remembers (`MotionDoc.from`). */
export interface TemplateSource {
  template: string
  version: number
  values: Record<string, number>
  basis: TemplateBasis
}

/** The plans' v1 part and angle names the cycles are written for. */
const PLAN_VERSION = 1

/**
 * M12b: the cycles come from where the feet are (`gaits.ts`), not from written angles: v1's walks slid their standing
 * feet and stepped less than their 이동 값. A v1 motion no longer follows its values (its template is gone).
 */
export const TEMPLATE_VERSION = 2
/** W134: 사람형 공격 steps into the blow. A v2 attack keeps its own template (`OLD_TEMPLATES`), so it still follows its values. */
const ATTACK_VERSION = 3
/** W233: 네발 뛰기 leaves the floor twice a cycle. A v2 run keeps its own template too. */
const BEAST_RUN_VERSION = 3
const STEP_VERSION = 3

const ref = (plan: MannequinTemplateId) => ({ template: plan, templateVersion: PLAN_VERSION })
const cut = (id: string, label: string, ms: number): MotionCut => ({ id, label, ms })

const OLD_ATTACK_CUTS = [cut('c1', '준비', 120), cut('c2', '들어 올림', 140), cut('c3', '내려 벰', 80), cut('c4', '돌아옴', 180)]
// Keep both timing and pose spacing when remaking a saved template.
const PREVIOUS_TIMING: Record<string, { version: number; ms: number[] }> = {
  'humanoid-walk': { version: 3, ms: [120, 90, 120, 120, 90, 120] },
  'humanoid-run': { version: 3, ms: [100, 80, 100, 100, 80, 100] },
  'humanoid-idle': { version: 3, ms: [400, 400, 400, 400] },
  'quadruped-walk': { version: 4, ms: [150, 150, 150, 150] },
  'quadruped-run': { version: 4, ms: [100, 100, 100, 100] },
  'quadruped-idle': { version: 2, ms: [400, 400, 400, 400] }
}
/** Each template's own cuts (labels and times at its default 빠르기). */
const OWN_CUTS: Record<string, MotionCut[]> = {
  'humanoid-walk': [cut('c1', '왼발 닿음', 100), cut('c2', '내려앉음', 150), cut('c3', '오른발 지나감', 80), cut('c4', '오른발 닿음', 100), cut('c5', '내려앉음', 150), cut('c6', '왼발 지나감', 80)],
  'quadruped-walk': [cut('c1', '왼 뒷발 닿음', 180), cut('c2', '왼 앞발 닿음', 120), cut('c3', '오른 뒷발 닿음', 180), cut('c4', '오른 앞발 닿음', 120)],
  'humanoid-run': [cut('c1', '왼발 닿음', 100), cut('c2', '밀어냄', 50), cut('c3', '공중', 130), cut('c4', '오른발 닿음', 100), cut('c5', '밀어냄', 50), cut('c6', '공중', 130)],
  'quadruped-run': [cut('c1', '앞발 닿음', 70), cut('c2', '모아 뜸', 130), cut('c3', '뒷발 닿음', 70), cut('c4', '뻗어 뜸', 130)],
  'humanoid-idle': [cut('c1', '숨 들이쉼', 500), cut('c2', '숨 내쉼', 340), cut('c3', '가장 낮음', 540), cut('c4', '다시 들이쉼', 220)],
  'humanoid-attack': [cut('c1', '준비', 100), cut('c2', '힘 모음', 170), cut('c3', '내디뎌 침', 70), cut('c4', '여운', 150), cut('c5', '돌아옴', 110)],
  'humanoid-hurt': [cut('c1', '맞음', 70), cut('c2', '젖혀짐', 130), cut('c3', '버팀', 140), cut('c4', '돌아옴', 120)],
  'humanoid-fall': [cut('c1', '휘청임', 100), cut('c2', '무릎 꺾임', 140), cut('c3', '넘어감', 110), cut('c4', '바닥에 떨어짐', 110), cut('c5', '눈 감고 누움', 540)],
  'quadruped-idle': [cut('c1', '숨 들이쉼', 500), cut('c2', '숨 내쉼', 340), cut('c3', '가장 낮음', 540), cut('c4', '다시 들이쉼', 220)],
  'quadruped-bite': [cut('c1', '웅크림', 140), cut('c2', '뻗음', 90), cut('c3', '묾', 90), cut('c4', '돌아옴', 160)]
}

const value = (id: string, label: string, unit: string, min: number, max: number, step: number, v: number, extra: Partial<TemplateValue> = {}): TemplateValue =>
  ({ id, label, unit, min, max, step, value: v, ...extra })

const STRIDE_HINT = '다리 길이에 대한 한 걸음의 길이입니다. 이동 거리도 같이 바뀝니다'
/**
 * B9: 대기 at 4 cuts is the template's own cuts, so a 대기 made before this value keeps its keys. 1 cut stands still
 * (「서 있기」 is a copy of 대기 at 1 cut); 2 breathes in and out.
 */
const IDLE_CUTS = value('cuts', '컷 수', '컷', 1, 4, 1, 4, { choices: [1, 2, 4] })

const PLANTED_FALL_VERSION = 3
const QUARTER_FALL_VERSION = 4

export const MOTION_TEMPLATES: readonly MotionTemplate[] = [
  {
    id: 'humanoid-walk', version: 4, plan: 'humanoid', name: '걷기', label: '사람형 걷기', loop: true, holdArm: true,
    values: [
      value('stride', '보폭', '다리 길이', 0.3, 1.3, 0.01, 0.75, { hint: STRIDE_HINT }),
      value('speed', '빠르기', 'ms 한 바퀴', 300, 2000, 20, 660),
      value('bob', '몸 오르내림', '칸', 0, 4, 1, 1),
      value('swing', '팔 흔들기', '°', 0, 60, 0.5, 30),
      value('cuts', '컷 수', '컷', 4, 8, 2, 6, { choices: [4, 6, 8] })
    ]
  },
  {
    id: 'humanoid-run', version: 4, plan: 'humanoid', name: '뛰기', label: '사람형 뛰기', loop: true, holdArm: true,
    carryArm: [[-16, 66, -36], [-13, 72, -46], [-10, 80, -55], [-16, 66, -36], [-13, 72, -46], [-10, 80, -55]],
    values: [
      value('stride', '보폭', '다리 길이', 0.5, 1.8, 0.01, 1, { hint: STRIDE_HINT }),
      value('speed', '빠르기', 'ms 한 바퀴', 300, 1600, 20, 560),
      value('bounce', '튀는 높이', '몸 높이', 0, 0.3, 0.01, 0.08),
      value('lean', '앞으로 숙임', '°', 0, 40, 1, 23)
    ]
  },
  {
    id: 'quadruped-walk', version: 5, plan: 'quadruped', name: '걷기', label: '네발 걷기', loop: true, holdArm: true,
    values: [
      value('stride', '보폭', '다리 길이', 0.3, 1.3, 0.01, 0.73, { hint: STRIDE_HINT }),
      value('speed', '빠르기', 'ms 한 바퀴', 300, 2000, 20, 600),
      value('bob', '몸 오르내림', '칸', 0, 4, 1, 0),
      value('cuts', '컷 수', '컷', 4, 8, 2, 4, { choices: [4, 6, 8] })
    ]
  },
  {
    id: 'quadruped-run', version: 6, plan: 'quadruped', name: '뛰기', label: '네발 뛰기', loop: true, holdArm: true,
    values: [
      value('stride', '보폭', '다리 길이', 0.5, 2, 0.01, 1.2, { hint: STRIDE_HINT }),
      value('speed', '빠르기', 'ms 한 바퀴', 240, 1600, 20, 400),
      value('bounce', '튀는 높이', '몸 높이', 0, 0.3, 0.01, 0.06),
      value('lean', '앞으로 숙임', '°', 0, 30, 1, 0)
    ]
  },
  // W55b: the game plays a motion by its name (「대기」, 「공격」), so these keep the names it knows.
  {
    id: 'humanoid-idle', version: 4, plan: 'humanoid', name: '대기', label: '사람형 대기', loop: true, holdArm: true,
    values: [
      value('speed', '빠르기', 'ms 한 바퀴', 800, 3000, 20, 1600),
      value('breath', '숨 크기', '°', 0, 10, 0.5, 4, { hint: '숨 쉴 때 몸통이 숙여지는 각도입니다' }),
      value('bob', '몸 오르내림', '칸', 0, 3, 0.5, 1),
      IDLE_CUTS
    ]
  },
  {
    id: 'humanoid-attack', version: 4, plan: 'humanoid', name: '공격', label: '사람형 공격', loop: false, holdArm: false,
    values: [
      value('speed', '빠르기', 'ms 한 번', 300, 1200, 20, 600),
      value('raise', '들어 올림', '°', 90, 180, 1, 165, { hint: '힘을 모을 때 치는 팔의 위팔을 드는 각도입니다. 180°면 머리 위로 똑바로 듭니다' }),
      value('step', '내디딤', '다리 길이', 0, 0.8, 0.01, 0.62, { hint: '칠 때 치는 팔 쪽 발을 앞으로 내딛는 거리입니다. 다리 길이에 대한 값입니다' }),
      value('lean', '몸 숙임', '°', 0, 40, 1, 30, { hint: '칠 때 몸을 앞으로 숙이는 각도입니다. 힘을 모을 때는 그 절반만큼 뒤로 젖힙니다' }),
      value('weapon', '무기 휘두름', '°', 0, 90, 1, 15, {
        hint: '힘을 모을 때 무기를 뒤로 젖히고 칠 때 앞으로 꺾는 각도입니다. 무기 부위가 없으면 쓰지 않습니다', missing: 0
      })
    ]
  },
  {
    id: 'quadruped-idle', version: 3, plan: 'quadruped', name: '대기', label: '네발 대기', loop: true, holdArm: true,
    values: [
      value('speed', '빠르기', 'ms 한 바퀴', 800, 3000, 20, 1600),
      value('breath', '숨 크기', '°', 0, 15, 0.5, 6, { hint: '숨 쉴 때 목이 숙여지는 각도입니다' }),
      value('bob', '몸 오르내림', '칸', 0, 3, 0.5, 1),
      value('tail', '꼬리 흔들기', '°', 0, 40, 1, 15, { hint: '꼬리를 위아래로 흔드는 각도입니다' }),
      IDLE_CUTS
    ]
  },
  {
    id: 'humanoid-hurt', version: STEP_VERSION, plan: 'humanoid', name: '맞기', label: '사람형 맞기', loop: false, holdArm: false,
    values: [
      value('speed', '빠르기', 'ms 한 번', 200, 1000, 20, 460),
      value('lean', '젖혀짐', '°', 0, 30, 1, 30, { hint: '맞고 몸이 뒤로 젖혀지는 각도입니다' })
    ]
  },
  {
    id: 'humanoid-fall', version: PLANTED_FALL_VERSION, plan: 'humanoid', name: '쓰러지기', label: '사람형 쓰러지기', loop: false, holdArm: false,
    values: [value('speed', '빠르기', 'ms 한 번', 500, 2400, 20, 1000)]
  },
  {
    id: 'quadruped-bite', version: STEP_VERSION, plan: 'quadruped', name: '공격', label: '네발 공격 (물기)', loop: false, holdArm: false,
    values: [
      value('speed', '빠르기', 'ms 한 번', 300, 1200, 20, 480),
      value('crouch', '웅크림', '칸', 0, 4, 1, 2, { hint: '물기 전에 몸을 낮추는 높이입니다' }),
      value('reach', '고개 숙임', '°', 0, 50, 1, 30, { hint: '물 때 목을 앞으로 숙이는 각도입니다' })
    ]
  }
]

const quarterFall = { ...MOTION_TEMPLATES.find(t => t.id === 'humanoid-fall')!, version: QUARTER_FALL_VERSION }

/** Templates a new motion no longer starts from; the motions made with them still read, follow and remake their values. */
const OLD_TEMPLATES: readonly MotionTemplate[] = [
  ...MOTION_TEMPLATES.filter(t => t.id === 'humanoid-fall').map(t => ({ ...t, version: TEMPLATE_VERSION })),
  ...MOTION_TEMPLATES.filter(t => t.id === 'quadruped-run').map(t => ({ ...t, version: 5 })),
  ...MOTION_TEMPLATES.filter(t => PREVIOUS_TIMING[t.id]).map(t => ({ ...t, version: PREVIOUS_TIMING[t.id].version })),
  ...MOTION_TEMPLATES.filter(t => t.id === 'quadruped-walk' || t.id === 'quadruped-run').map(t => ({ ...t, version: 3 })),
  ...MOTION_TEMPLATES.filter(t => ['quadruped-walk', 'quadruped-bite', 'humanoid-walk', 'humanoid-run', 'humanoid-idle', 'humanoid-hurt', 'humanoid-attack'].includes(t.id)).map(t => ({
    ...t, version: t.id === 'humanoid-attack' ? 3 : 2,
    values: t.values.map(v => {
      if (t.id === 'humanoid-walk' && v.id === 'bob') return { ...v, value: 0, hint: '0이면 새로 만든 탑뷰 걷기의 정면과 옆만 4칸 내려앉습니다' }
      if (v.id === 'swing') return { ...v, value: 22.5 }
      if (v.id === 'lean') return { ...v, value: t.id === 'humanoid-run' ? 10 : 24 }
      if (v.id === 'step') return { ...v, value: 0.42 }
      if (v.id === 'raise') return { ...v, value: 150 }
      return v
    })
  })),
  {
    id: 'humanoid-attack', version: 2, plan: 'humanoid', name: '공격', label: '사람형 공격', loop: false, holdArm: false,
    values: [
      value('speed', '빠르기', 'ms 한 번', 300, 1200, 20, 520),
      value('raise', '들어 올림', '°', 90, 180, 1, 150, { hint: '오른 위팔을 앞으로 드는 각도입니다. 180°면 머리 위로 똑바로 듭니다' }),
      value('depth', '내려 벰 깊이', '°', 30, 120, 1, 70, { hint: '어깨 높이에서 얼마나 깊이 내려 베는지입니다. 90°면 몸 옆까지 내립니다' }),
      value('lean', '몸 숙임', '°', 0, 30, 1, 12),
      value('weapon', '무기 휘두름', '°', 0, 90, 1, 15, {
        hint: '들어 올릴 때 무기를 뒤로 젖히고 내려 벨 때 앞으로 꺾는 각도입니다. 무기 부위가 없으면 쓰지 않습니다', missing: 0
      })
    ]
  },
  {
    id: 'quadruped-run', version: 2, plan: 'quadruped', name: '뛰기', label: '네발 뛰기', loop: true, holdArm: true,
    values: [
      value('stride', '보폭', '다리 길이', 0.5, 2, 0.01, 1.2, { hint: STRIDE_HINT }),
      value('speed', '빠르기', 'ms 한 바퀴', 240, 1600, 20, 400),
      value('bounce', '튀는 높이', '몸 높이', 0, 0.3, 0.01, 0.06),
      value('lean', '앞으로 숙임', '°', 0, 30, 1, 0)
    ]
  }
]

export function templateById(id: string, version?: number): MotionTemplate | null {
  return [...MOTION_TEMPLATES, quarterFall, ...OLD_TEMPLATES].find((t) => t.id === id && (version === undefined || t.version === version)) ?? null
}

/**
 * The templates a character's 모형 can use (its plan id and version). M12d (검토 1-6): a character's own plan drafted
 * from 사람형 or 네발 keeps that plan's templates; the picker moves their motion onto it (motionForBody).
 */
export function templatesFor(fit: Pick<MannequinFit, 'template' | 'templateVersion'>, viewpoint?: AssetViewpoint): MotionTemplate[] {
  const plan = bodyPlan(fit.template, fit.templateVersion)
  const source = plan?.from
  const base = source ? { template: source.id, templateVersion: source.version } : fit
  if (!sameBody(base, ref(base.template))) return []
  const available = MOTION_TEMPLATES.filter(t => t.plan === base.template)
  // A straight body cannot keep the leg positions of a run made with a curved back.
  const bends = canRoundBack(fit)
  return available.map(t => {
    if (viewpoint === 'quarter' && t.id === quarterFall.id) return quarterFall
    return !bends && t.id === 'quadruped-run' ? templateById(t.id, 5)! : t
  })
}

/** 「들어 올림 150 · …」: the values the motion was made with; one it was made without (the weapon's) is not shown. */
export function valueLine(template: MotionTemplate, made: Record<string, number>): string {
  return template.values.filter((v) => made[v.id] !== undefined || v.missing === undefined)
    .map((v) => `${v.label} ${made[v.id] ?? v.value}`).join(' · ')
}

/** The values a person sets for this character: without a weapon part, the weapon's values are left out. */
export function templateValues(template: MotionTemplate, weapon: boolean): TemplateValue[] {
  return weapon ? [...template.values] : template.values.filter((v) => v.missing === undefined)
}

export function defaultValues(template: MotionTemplate, weapon = true): Record<string, number> {
  return Object.fromEntries(templateValues(template, weapon).map((v) => [v.id, v.value]))
}

/** A value kept in range and on its steps or choices. */
export function clampValue(def: TemplateValue, n: number): number {
  if (!Number.isFinite(n)) return def.value
  if (def.choices) return def.choices.reduce((best, c) => (Math.abs(c - n) < Math.abs(best - n) ? c : best), def.choices[0])
  const stepped = Math.round((Math.min(def.max, Math.max(def.min, n)) - def.min) / def.step) * def.step + def.min
  return Math.round(stepped * 1000) / 1000
}

// The target's plan supplies the leg mounts for a curved back. The motion already stores its plan.
type MakeBasis = TemplateBasis & { target?: BodyPlanRef }

function canRoundBack(ref: BodyPlanRef): boolean {
  const plan = bodyPlan(ref.template, ref.templateVersion)
  return ['spine', 'chest'].every(id => plan?.parts.some(p => p.id === id && p.curl))
    && ['hl_l_thigh', 'fl_l_up'].every(id => plan?.parts.some(p => p.id === id))
}

export function basisOf(fit: MannequinFit, hand?: TemplateBasis['hand']): MakeBasis {
  const plan = bodyPlanFor(fit)
  const leg = fit.body.leg ?? plan.body.find((b) => b.id === 'leg')?.value ?? 0.5
  const target = plan.from?.id === 'quadruped' ? { template: fit.template, templateVersion: fit.templateVersion } : undefined
  return { leg, scale: fit.scale, ...(hand && { hand }), ...(target && { target }) }
}

/** The poses, travel and 타격 of a template's motion before the cut times. */
interface Made {
  support?: string[][]
  /** Cuts with no foot to stand on though the body is not in the air of its own (쓰러짐): said on the cut, not read from the pose. */
  down?: number[]
  poses: MannequinPose[]
  travel: number
  hit: MotionDoc['hit']
  swings?: string
  /** W56b: each cut's weapon angle (°), when the template turns the weapon. */
  weapon?: number[]
}

/**
 * W55b 대기와 공격. 대기: the body breathes (숙임 and 몸 오르내림 deepest at cut 3) while the feet stand. 사람형 공격: the right
 * arm comes up and cuts down (cut 3 is the 타격). 네발 공격 (물기): the body crouches, then the neck darts down; no 타격,
 * the 네발 plan has no head chain. 네발 keeps its 가슴 still: the front legs hang from it, so bending it drags the front feet.
 */
function inPlace({ id, version }: MotionTemplate, plan: GaitPlan, values: Record<string, number>, basis: TemplateBasis, count: number): Made {
  const cells = (n: number) => n / Math.max(1, basis.scale)
  const breaths = count === 4 && PREVIOUS_TIMING[id] && version > PREVIOUS_TIMING[id].version ? [0, 0.37, 1, 0.66] : Array.from({ length: count }, (_, i) => (1 - Math.cos((2 * Math.PI * i) / count)) / 2)
  const r = (n: number) => Math.round(n * 10) / 10
  if (id === 'humanoid-idle') {
    if (version >= STEP_VERSION) {
      const poses = breaths.map((b) => ({
        ...relaxedStance(basis.leg, cells(values.bob) * b),
        'torso.bend': r(values.breath * b), 'head.nod': r(-values.breath * b * 0.5),
        'arm_l_lo.bend': r(18 + 6 * b), 'arm_r_lo.bend': r(20 + 10 * b)
      }))
      return { poses, travel: 0, hit: null }
    }
    const base = breaths.map((b): MannequinPose => ({
      'torso.bend': r(values.breath * b), 'head.nod': r(-values.breath * b * 0.5),
      'arm_l_up.spread': 5, 'arm_r_up.spread': 5, 'arm_l_lo.bend': r(5 + 5 * b), 'arm_r_lo.bend': r(5 + 5 * b)
    }))
    return { poses: standPoses(plan, { leg: basis.leg, base, drops: breaths.map((b) => cells(values.bob) * b) }), travel: 0, hit: null }
  }
  if (id === 'quadruped-idle') {
    const base = breaths.map((b, i): MannequinPose => ({
      'neck.nod': r(values.breath * b),
      // Up and down reads from the side (네발's usual view); a little to the side for the other views.
      'tail_1.raise': r(12 + values.tail * Math.sin((2 * Math.PI * i) / count)), 'tail_2.raise': r(values.tail * 0.5 * Math.cos((2 * Math.PI * i) / count)),
      'tail_1.swing': r(values.tail * 0.3 * Math.sin((2 * Math.PI * i) / count))
    }))
    return { poses: standPoses(plan, { leg: basis.leg, base, drops: breaths.map((b) => cells(values.bob) * b) }), travel: 0, hit: null }
  }
  if (id === 'humanoid-attack' && version < ATTACK_VERSION) {
    const { raise, depth, lean } = values
    const strike = 90 - depth
    // Out to the side and a turn of the body too, so the swing reads from the front (a top-down character's view).
    const base: MannequinPose[] = [
      { 'arm_r_up.raise': r(raise * 0.6), 'arm_r_up.spread': 20, 'arm_r_lo.bend': 70, 'torso.bend': -4, 'torso.twist': -10, 'arm_l_up.raise': 10 },
      { 'arm_r_up.raise': raise, 'arm_r_up.spread': 30, 'arm_r_lo.bend': 40, 'hand_r.bend': -20, 'torso.bend': -8, 'torso.twist': -15, 'arm_l_up.raise': 15 },
      { 'arm_r_up.raise': strike, 'arm_r_up.spread': 15, 'arm_r_lo.bend': 10, 'hand_r.bend': 20, 'torso.bend': lean, 'torso.twist': 15, 'arm_l_up.raise': -15 },
      { 'arm_r_up.raise': r(strike / 2 + 10), 'arm_r_up.spread': 10, 'arm_r_lo.bend': 25, 'torso.bend': r(lean / 2), 'torso.twist': 5 }
    ]
    const drops = [0, 0, cells(1), 0]
    // W56b: the weapon tips back as the arm comes up and snaps forward on the cut (+ counter-clockwise on screen).
    const swing = values.weapon ?? 0
    return { poses: standPoses(plan, { leg: basis.leg, base, drops }), travel: 0, hit: { cutId: 'c3', chain: 'arm_r' }, weapon: [0, swing, -swing, 0] }
  }
  if (id === 'humanoid-attack') {
    const right = steppedAttack(plan, values, basis, version)
    return basis.hand === 'left' ? leftHanded(plan, right) : right
  }
  if (id === 'humanoid-hurt') return struck(plan, values, basis)
  if (id === 'humanoid-fall') return fall(plan, basis, version)
  const { crouch, reach } = values
  const base: MannequinPose[] = [
    { 'neck.nod': -15, 'tail_1.raise': 20 },
    { 'neck.nod': r(reach * 0.7), 'head.nod': 10, 'tail_1.raise': 5 },
    { 'neck.nod': reach, 'head.nod': -10, 'tail_1.raise': 5 },
    { 'neck.nod': 5, 'tail_1.raise': 12 }
  ]
  if (version >= STEP_VERSION) {
    // Lead with the muzzle, even on a long neck without a single neck.nod joint.
    const pitch = [-0.65, -0.25, 0.65, 0.25]
    base.forEach((pose, i) => { pose['head.nod'] = r(pitch[i] * reach) })
  }
  const drops = [cells(crouch), cells(crouch / 2), cells(crouch / 2), 0]
  return { poses: standPoses(plan, { leg: basis.leg, base, drops }), travel: 0, hit: null }
}

/**
 * W134 사람형 공격: the weight goes back over the left foot with the arm behind the head, then the right foot steps far
 * out and the arm goes straight ahead with the shoulder behind it (cut 3, the 타격). The body goes on past the blow
 * before it comes back. The left foot never moves, so nothing slides. Angles are the ones that read in all of 정면, 옆, 뒤.
 */
function steppedAttack(plan: GaitPlan, values: Record<string, number>, { leg }: TemplateBasis, version: number): Made {
  const { raise, step, lean } = values
  const base: MannequinPose[] = [
    { 'root.z': -0.1 * leg, 'torso.bend': 4, 'torso.twist': -15, 'head.turn': 10, 'arm_r_up.raise': 30, 'arm_r_up.spread': 25, 'arm_r_lo.bend': 95, 'arm_l_up.raise': 35, 'arm_l_up.spread': 10, 'arm_l_lo.bend': 75 },
    { 'root.z': -0.17 * leg, 'torso.bend': -0.5 * lean, 'torso.side': -10, 'torso.twist': -35, 'head.turn': 28, 'arm_r_up.raise': raise, 'arm_r_up.spread': 30, 'arm_r_lo.bend': 45, 'hand_r.bend': -20, 'arm_l_up.raise': 40, 'arm_l_up.spread': 20, 'arm_l_lo.bend': 40 },
    { 'root.z': (0.6 * step - 0.2) * leg, 'torso.bend': lean, 'torso.side': 8, 'torso.twist': 15, 'head.turn': -12, 'head.nod': -0.5 * lean, 'arm_r_up.raise': 98 + lean, 'arm_r_up.spread': 40, 'arm_r_lo.bend': 0, 'arm_l_up.raise': -50, 'arm_l_up.spread': 30, 'arm_l_lo.bend': 25 },
    { 'root.z': (0.6 * step - 0.2) * leg, 'torso.bend': 1.15 * lean, 'torso.side': 12, 'torso.twist': 40, 'head.turn': -28, 'head.nod': -0.5 * lean, 'arm_r_up.raise': 62, 'arm_r_up.spread': -10, 'arm_r_lo.bend': 15, 'arm_l_up.raise': -35, 'arm_l_up.spread': 35, 'arm_l_lo.bend': 40 },
    { 'root.z': -0.1 * leg, 'torso.bend': 0.4 * lean, 'torso.twist': 8, 'arm_r_up.raise': 25, 'arm_r_up.spread': 15, 'arm_r_lo.bend': 60, 'arm_l_up.raise': 10, 'arm_l_up.spread': 15, 'arm_l_lo.bend': 45 }
  ]
  const back = { z: -0.4 * leg }
  const front = [{ z: 0.05 * leg }, { z: 0, lift: 0.14 * leg }, { z: (0.05 + step) * leg }, { z: (0.05 + step) * leg }, { z: (0.05 + 0.4 * step) * leg, lift: 0.08 * leg }]
  const made = stepPoses(plan, { leg, base, drops: [0.08, version >= 4 ? 0.1 : 0.24, 0.05, 0.12, 0.07].map((drop) => drop * leg), feet: front.map((foot) => ({ leg_l: back, leg_r: foot })) })
  // W56b: the weapon tips back as the arm comes up and snaps forward on the blow (+ counter-clockwise on screen).
  const swing = values.weapon ?? 0
  return { ...made, travel: 0, hit: { cutId: 'c3', chain: 'arm_r' }, swings: 'arm_r', weapon: [0, swing, -swing, -swing, 0] }
}

/** The attack turned over left to right. The weapon keeps its angles: it still tips back and snaps forward as seen from the side. */
function leftHanded(plan: GaitPlan, made: Made): Made {
  const { parts } = bodyPlanFor(ref(plan))
  const other = (id: string): string => otherSidePart(parts, parts.find((part) => part.id === id)!) ?? id
  return {
    ...made, poses: made.poses.map((pose) => flipPose(ref(plan), pose)), support: made.support?.map((ids) => ids.map(other)),
    hit: made.hit && { ...made.hit, chain: 'arm_l' }, swings: 'arm_l'
  }
}

/**
 * W134 맞기: struck from the front. The head and chest are thrown back while the arms, bent, come after; the right foot leaves
 * the floor and lands again to hold the body up. The left foot, behind, never moves.
 */
function struck(plan: GaitPlan, { lean }: Record<string, number>, { leg }: TemplateBasis): Made {
  const base: MannequinPose[] = [
    { 'root.z': -0.12 * leg, 'torso.bend': -0.3 * lean, 'torso.twist': 10, 'head.nod': 12, 'arm_r_up.raise': 20, 'arm_r_up.spread': 25, 'arm_r_lo.bend': 60, 'arm_l_up.raise': 30, 'arm_l_up.spread': 20, 'arm_l_lo.bend': 70 },
    { 'root.z': -0.3 * leg, 'torso.bend': -lean, 'torso.side': 12, 'torso.twist': 25, 'head.nod': -22, 'head.tilt': 10, 'arm_r_up.raise': 50, 'arm_r_up.spread': 40, 'arm_r_lo.bend': 55, 'arm_l_up.raise': 15, 'arm_l_up.spread': 60, 'arm_l_lo.bend': 40 },
    { 'root.z': -0.22 * leg, 'torso.bend': 0.9 * lean, 'torso.side': -4, 'torso.twist': 10, 'head.nod': 12, 'arm_r_up.raise': 30, 'arm_r_up.spread': 20, 'arm_r_lo.bend': 100, 'arm_l_up.raise': 5, 'arm_l_up.spread': 35, 'arm_l_lo.bend': 45 },
    { 'root.z': -0.15 * leg, 'torso.bend': 0.3 * lean, 'torso.twist': 5, 'arm_r_up.raise': 20, 'arm_r_up.spread': 12, 'arm_r_lo.bend': 60, 'arm_l_up.raise': 10, 'arm_l_up.spread': 15, 'arm_l_lo.bend': 40 }
  ]
  const back = { z: -0.4 * leg }
  const front = [{ z: 0.12 * leg }, { z: 0.15 * leg, lift: 0.16 * leg }, { z: 0.1 * leg }, { z: 0.1 * leg }]
  return { ...stepPoses(plan, { leg, base, drops: [0.05, 0.1, 0.26, 0.1].map((drop) => drop * leg), feet: front.map((foot) => ({ leg_l: back, leg_r: foot })) }), travel: 0, hit: null }
}

/**
 * W134 쓰러지기: the knees give way, then the body goes over backward and to its own left and stays there. It lies at a slant
 * because straight back is upright on the screen in 정면 and 뒤, and straight to the side is upright in 옆.
 */
function fall(plan: GaitPlan, { leg }: TemplateBasis, version: number): Made {
  const base: MannequinPose[] = [
    { 'root.z': -0.1 * leg, 'torso.bend': -10, 'torso.side': 8, 'torso.twist': 10, 'head.nod': -12, 'arm_r_up.raise': 25, 'arm_r_up.spread': 30, 'arm_r_lo.bend': 50, 'arm_l_up.raise': 10, 'arm_l_up.spread': 35, 'arm_l_lo.bend': 40 },
    { 'root.z': -0.15 * leg, 'torso.bend': 18, 'torso.side': 10, 'torso.twist': 5, 'head.nod': 25, 'arm_r_up.raise': 5, 'arm_r_up.spread': 15, 'arm_r_lo.bend': 25, 'arm_l_up.raise': 0, 'arm_l_up.spread': 20, 'arm_l_lo.bend': 20 }
  ]
  const feet = { leg_l: { z: -0.25 * leg }, leg_r: { z: 0.12 * leg } }
  // The second crouch must stay shallow enough for both soles to remain flat.
  const stood = stepPoses(plan, { leg, base, drops: [0.08 * leg, (version >= PLANTED_FALL_VERSION ? 0.32 : 0.5) * leg], feet: [feet, feet] })
  const down: MannequinPose[] = [
    { 'root.yaw': 20, 'root.pitch': -32, 'root.roll': 42, 'root.z': -0.1 * leg, 'head.nod': 8, 'arm_r_up.raise': 60, 'arm_r_up.spread': 35, 'arm_r_lo.bend': 35, 'arm_l_up.raise': 20, 'arm_l_up.spread': 60, 'arm_l_lo.bend': 30, 'leg_l_up.raise': 75, 'leg_l_lo.bend': 115, 'leg_r_up.raise': 65, 'leg_r_lo.bend': 70 },
    { 'root.yaw': 45, 'root.pitch': -65, 'root.roll': 82, 'torso.bend': 8, 'head.nod': 10, 'arm_r_up.raise': 60, 'arm_r_up.spread': 45, 'arm_r_lo.bend': 40, 'arm_l_up.raise': 15, 'arm_l_up.spread': 80, 'arm_l_lo.bend': 30, 'leg_l_up.raise': 35, 'leg_l_lo.bend': 60, 'leg_r_up.raise': 60, 'leg_r_lo.bend': 65 },
    { 'root.yaw': 45, 'root.pitch': -75, 'root.roll': 90, 'head.turn': 15, 'arm_r_up.raise': 0, 'arm_r_up.spread': 25, 'arm_r_lo.bend': 20, 'arm_l_up.raise': 0, 'arm_l_up.spread': 20, 'arm_l_lo.bend': 15, 'leg_l_up.raise': 5, 'leg_l_lo.bend': 15, 'leg_r_up.raise': 20, 'leg_r_lo.bend': 45 }
  ]
  // In quarter view the diagonal camera already shows the length of the body. Land straight back.
  if (version === QUARTER_FALL_VERSION) {
    down[0] = { ...down[0], 'root.yaw': 0, 'root.pitch': -39, 'root.roll': 9 }
    down[1] = { ...down[1], 'root.yaw': 0, 'root.pitch': -84, 'root.roll': 4, 'leg_l_up.raise': 20, 'leg_l_lo.bend': 34, 'leg_r_up.raise': 42, 'leg_r_lo.bend': 68, 'arm_r_up.raise': 24, 'arm_l_up.spread': 55 }
    down[2] = {
      'root.pitch': -90, 'head.turn': 15,
      'arm_l_up.raise': -9, 'arm_r_up.raise': -9, 'arm_l_up.spread': 34, 'arm_r_up.spread': 34, 'arm_l_lo.bend': 3, 'arm_r_lo.bend': 3,
      'leg_l_up.raise': -6, 'leg_r_up.raise': -6, 'leg_l_up.spread': 10, 'leg_r_up.spread': 14
    }
  }
  return { support: [...stood.support, [], [], []], down: [2, 3, 4], poses: [...stood.poses, ...down.map((pose) => onFloor(plan, leg, pose))], travel: 0, hit: null }
}

function timingWeights(id: string, own: MotionCut[], count: number): number[] {
  if (count === own.length) return own.map(c => c.ms)
  if (id.endsWith('-idle')) return count === 1 ? [1] : [42, 58]
  // Other walk cut counts still have two equal steps.
  if (count === 4) return [6, 4, 6, 4]
  if (count === 6) return [4, 3, 3, 4, 3, 3]
  const step = id === 'humanoid-walk' ? [5, 7, 5, 3] : [7, 4, 5, 4]
  return [...step, ...step]
}

// Rounding the cut boundaries keeps the two steps equal and preserves the cycle length.
function timedCuts(weights: number[], speed: number): number[] {
  const sum = weights.reduce((a, b) => a + b, 0)
  let elapsed = 0
  return weights.map(weight => {
    const start = Math.round(elapsed * speed / sum)
    elapsed += weight
    return Math.round(elapsed * speed / sum) - start
  })
}

/**
 * The motion the template makes from these values on this body. Every cut is a key. The default values on the plan's
 * default body give the default motion's keys (walks: the app's default walk with its own times).
 */
export function templateMotion(template: MotionTemplate, given: Record<string, number>, basis: MakeBasis, poseCopy = false): MotionDoc {
  const values = Object.fromEntries(template.values.flatMap((v) =>
    given[v.id] === undefined && v.missing !== undefined ? [] : [[v.id, clampValue(v, given[v.id] ?? v.value)]]))
  const plan = template.plan as GaitPlan
  const walk = template.id.endsWith('-walk')
  const run = template.id.endsWith('-run')
  const own = template.id === 'humanoid-attack' && template.version < ATTACK_VERSION ? OLD_ATTACK_CUTS : OWN_CUTS[template.id]
  const count = values.cuts ?? own.length
  const previous = PREVIOUS_TIMING[template.id]
  const timed = !!previous && template.version > previous.version
  const made: Made = walk
    ? { ...walkPoses(plan, { leg: basis.leg, stride: values.stride, cuts: count, bob: (values.bob ?? 0) / Math.max(1, basis.scale), swing: values.swing ?? 0, timed, beastV3: plan === 'quadruped' && template.version === 3, old: template.version < STEP_VERSION }), hit: null }
    : run ? { ...runPoses(plan, { leg: basis.leg, stride: values.stride, bounce: values.bounce ?? 0, lean: values.lean ?? 0, beastV3: plan === 'quadruped' && template.version === 3, old: template.version < (plan === 'humanoid' ? STEP_VERSION : BEAST_RUN_VERSION) }), hit: null }
      : inPlace(template, plan, values, basis, count)
  const total = motionLength(own)
  const same = count === own.length
  const durations = timed ? timedCuts(timingWeights(template.id, own, count), values.speed) : null
  const curved = template.id === 'quadruped-run' && template.version >= 6
  const templateVersion = curved ? 2 : PLAN_VERSION
  const limits = new Map(poseKeys(bodyPlanFor({ template: plan, templateVersion })).map((k) => [k.key, k]))
  const keys: Record<string, MotionKey> = {}
  const cuts: MotionCut[] = made.poses.map((raw, i) => {
    const id = `c${i + 1}`
    const ms = durations?.[i] ?? (same ? (previous?.ms[i] ?? own[i].ms) * values.speed / total : values.speed / count)
    const pose: MannequinPose = {}
    for (const [key, n] of Object.entries(raw)) {
      const limit = limits.get(key)
      if (!limit) continue
      const kept = Math.min(limit.max, Math.max(limit.min, n))
      const rounded = limit.unit === '°' ? Math.round(kept * 10) / 10 : Math.round(kept * 1000) / 1000
      if (rounded !== 0) pose[key] = rounded
    }
    if (template.id === 'humanoid-fall' && template.version >= PLANTED_FALL_VERSION && i < 2) {
      // Keep the hip angles used by the side-plane solver when applying these poses to a standing model.
      pose['leg_l_up.spread'] = 0
      pose['leg_r_up.spread'] = 0
    }
    if (curved && i === 1) {
      roundBack(pose, basis.leg, basis.target && canRoundBack(basis.target) ? basis.target : undefined)
      for (const key of ['chest.y', 'chest.z', 'root.z']) {
        const { min, max } = limits.get(key)!
        pose[key] = Math.min(max, Math.max(min, pose[key]))
      }
    }
    keys[id] = { pose, ease: 'step' }
    const weapon = made.weapon?.[i] ?? 0
    return { id, ...(poseCopy && made.support ? { support: made.support[i] } : {}), label: same ? own[i].label : `${template.name} ${i + 1}/${count}`, ...(made.down?.includes(i) && { air: true }), ms: Math.max(20, Math.round(ms)), ...(weapon ? { weaponAngle: weapon } : {}) }
  })
  return {
    kind: 'motion', name: template.name, template: plan, templateVersion, cuts, keys, loop: template.loop,
    travel: Math.round(made.travel * 1000) / 1000, hit: made.hit, ...(made.swings && { swings: made.swings }),
    from: { template: template.id, version: template.version, values, basis: { leg: basis.leg, scale: basis.scale, ...(basis.hand && made.swings && { hand: basis.hand }) } }
  }
}

/** W107: how far (칸) a new walk sinks after each landing, unless a person set 몸 오르내림. */
const NEW_WALK_BOB = 4

/**
 * The walk as the directions with the new look show it. Only the change from sinking is added to each cut's own angles, so what a person
 * moved stays moved by as much. The result records the 몸 오르내림 it has, so it is not added twice.
 */
export function sunkWalk(doc: MotionDoc): MotionDoc {
  const { from } = doc
  const template = from?.template === 'humanoid-walk' && templateById(from.template, from.version)
  if (!from || !template || template.version >= STEP_VERSION || from.values.bob) return doc
  const values = { ...from.values, bob: NEW_WALK_BOB }
  const level = templateMotion(template, from.values, from.basis).keys
  const sunk = templateMotion(template, values, from.basis).keys
  const keys = Object.fromEntries(Object.entries(doc.keys).map(([id, key]) => {
    const pose = { ...key.pose }
    for (const name of Object.keys({ ...level[id]?.pose, ...sunk[id]?.pose })) {
      const change = (sunk[id].pose[name] ?? 0) - (level[id].pose[name] ?? 0)
      if (change) pose[name] = clampPoseValue(bodyPlanFor(doc), name, Math.round(((pose[name] ?? 0) + change) * 10) / 10)
    }
    return [id, { ...key, pose }]
  }))
  return { ...doc, keys, from: { ...from, values } }
}

const shape = (doc: MotionDoc, weapon: boolean) =>
  JSON.stringify([weapon ? doc.cuts : doc.cuts.map(({ weaponAngle: _, ...cut }) => cut), doc.keys, doc.travel, doc.loop, doc.hit, doc.template, doc.templateVersion])

/** The motion again from the values it was made with (「값으로 다시 만들기」), its name kept; null without a template. */
export function remadeMotion(doc: MotionDoc): MotionDoc | null {
  const template = doc.from && templateById(doc.from.template, doc.from.version)
  if (!doc.from || !template) return null
  const made = { ...templateMotion(template, doc.from.values, { ...doc.from.basis, target: doc }), name: doc.name }
  return sameBody(made, doc) ? { ...made, template: doc.template, templateVersion: doc.templateVersion } : made
}

/**
 * Whether the motion still follows its values: false once a person changed a key, a cut or the travel by hand
 * (「키를 손으로 고쳐 값 조절을 껐습니다」), or when the app no longer has its template. W56b: a weapon angle changed by hand
 * counts too, unless `weapon` is false (the held arm asks only whether the body's poses were changed).
 */
export function followsValues(doc: MotionDoc, weapon = true): boolean {
  const made = remadeMotion(doc)
  return !!made && shape(made, weapon) === shape(doc, weapon)
}

/** Parts the motion moves and how many of them this body has (「맞음 18/20 부위」). */
export function matchedParts(doc: MotionDoc, fit: MannequinFit): { match: number; total: number; missing: string[] } {
  const { compatible, matched, total, uncurled } = motionMatch(doc, fit)
  const missing = new Set<string>(), moved = new Set<string>()
  for (const { pose } of Object.values(doc.keys)) for (const key of Object.keys(pose)) {
    if (key.startsWith('@') || key.startsWith('root.')) continue
    const id = key.split('.')[0]
    missing.add(id)
    if (compatible(key)) moved.add(id)
  }
  const labels = new Map(bodyPlanFor(doc).parts.map(({ id, label }) => [id, label]))
  return {
    match: matched, total,
    missing: [...[...missing].filter((id) => !moved.has(id)).map((id) => labels.get(id) ?? knownPartLabel(id) ?? '이름 없는 부위'), ...uncurled]
  }
}
