/**
 * M11d-2 동작 틀 (design v4 6-3): a ready-made 모형 동작 with a few values to slide (보폭, 빠르기 …). A template is a
 * function 「values → keys」 with an id and a version; the motion it makes says which template, version and values
 * it came from (`MotionDoc.from`), so the same values make the same keys again and a hand-edited key is noticed.
 * This 판 has walking and running for 사람형 and 네발 only (the other bodies come after M11c). Pure.
 */
import { bodyPlanFor } from './bodyPlan'
import { poseKeys, type MannequinFit, type MannequinPose, type MannequinTemplateId } from './mannequin'
import { cutStarts, defaultMotions, flipPose, motionLength, type MotionCut, type MotionDoc, type MotionKey } from './mannequinMotion'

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
}

export interface MotionTemplate {
  id: string
  version: number
  plan: MannequinTemplateId
  /** The motion's name on the character (「걷기」). */
  name: string
  /** 「사람형 걷기」. */
  label: string
  values: readonly TemplateValue[]
}

/** The body the values are measured on: leg length and cells per 몸 높이 (키 단위). */
export interface TemplateBasis {
  leg: number
  scale: number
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

interface Cycle {
  cuts: MotionCut[]
  poses: MannequinPose[]
  /** Per cut, how much 「몸 오르내림」 lowers the body there (0–1). */
  down: number[]
  /** Cuts in the air at the default 튀는 높이 (their `root.y` becomes the value). */
  air: boolean[]
  /** Steps one cycle takes (두발: two feet; 네발: each foot once). */
  steps: number
}

interface Rules {
  hips: string[]
  knees: string[]
  arms: string[]
  lean: string | null
}

const RULES: Record<'humanoid' | 'quadruped', Rules> = {
  humanoid: {
    hips: ['leg_l_up.raise', 'leg_r_up.raise'], knees: ['leg_l_lo.bend', 'leg_r_lo.bend'],
    arms: ['arm_l_up.raise', 'arm_r_up.raise'], lean: 'torso.bend'
  },
  quadruped: {
    hips: ['fl_l_up.raise', 'fl_r_up.raise', 'hl_l_thigh.raise', 'hl_r_thigh.raise'],
    knees: ['fl_l_lo.bend', 'fl_r_lo.bend', 'hl_l_shin.bend', 'hl_r_shin.bend'], arms: [], lean: 'chest.bend'
  }
}

const ref = (plan: MannequinTemplateId) => ({ template: plan, templateVersion: PLAN_VERSION })
const cut = (id: string, label: string, ms: number): MotionCut => ({ id, label, ms })

/** The default walk of a plan as a cycle (its keys are every cut). */
function walkCycle(plan: 'humanoid' | 'quadruped'): Cycle {
  const walk = defaultMotions(plan).find((m) => m.doc.name === '걷기')!.doc
  const poses = walk.cuts.map((c) => walk.keys[c.id].pose)
  return {
    cuts: walk.cuts, poses, air: walk.cuts.map(() => false), steps: plan === 'humanoid' ? 2 : 1,
    down: plan === 'humanoid' ? [0, 1, 0, 0, 1, 0] : [1, 0, 1, 0]
  }
}

/** 사람형 뛰기: left foot lands, pushes under the body, flight; then the same three for the right foot. */
const HUMAN_RUN: MannequinPose[] = [
  {
    'leg_l_up.raise': 35, 'leg_l_lo.bend': 20, 'leg_r_up.raise': -25, 'leg_r_lo.bend': 55, 'foot_r.bend': -15,
    'arm_l_up.raise': -35, 'arm_r_up.raise': 45, 'arm_l_lo.bend': 80, 'arm_r_lo.bend': 90
  },
  {
    'leg_l_up.raise': 5, 'leg_l_lo.bend': 40, 'leg_r_up.raise': 35, 'leg_r_lo.bend': 100,
    'arm_l_up.raise': -5, 'arm_r_up.raise': 10, 'arm_l_lo.bend': 85, 'arm_r_lo.bend': 85
  },
  {
    'root.y': 0.08, 'leg_l_up.raise': -30, 'leg_l_lo.bend': 60, 'foot_l.bend': 15, 'leg_r_up.raise': 50, 'leg_r_lo.bend': 75,
    'arm_l_up.raise': 40, 'arm_r_up.raise': -30, 'arm_l_lo.bend': 85, 'arm_r_lo.bend': 80
  }
]

/** 네발 뛰기 4컷: fore feet land, legs gathered in the air, hind feet land, legs stretched in the air. */
const QUAD_RUN: MannequinPose[] = [
  {
    'fl_l_up.raise': 30, 'fl_l_lo.bend': 10, 'fl_r_up.raise': 15, 'fl_r_lo.bend': 30, 'fl_r_foot.bend': 20,
    'hl_l_thigh.raise': -40, 'hl_l_shin.bend': 30, 'hl_r_thigh.raise': -25, 'hl_r_shin.bend': 40, 'tail_1.raise': 20
  },
  {
    'root.y': 0.06, 'fl_l_up.raise': -35, 'fl_l_lo.bend': 90, 'fl_l_foot.bend': 40, 'fl_r_up.raise': -25, 'fl_r_lo.bend': 80, 'fl_r_foot.bend': 40,
    'hl_l_thigh.raise': 45, 'hl_l_shin.bend': 80, 'hl_r_thigh.raise': 35, 'hl_r_shin.bend': 70, 'tail_1.raise': 25
  },
  {
    'fl_l_up.raise': -30, 'fl_l_lo.bend': 60, 'fl_r_up.raise': -15, 'fl_r_lo.bend': 50,
    'hl_l_thigh.raise': 35, 'hl_l_shin.bend': 30, 'hl_r_thigh.raise': 20, 'hl_r_shin.bend': 40, 'hl_r_foot.bend': 20, 'tail_1.raise': 15
  },
  {
    'root.y': 0.06, 'fl_l_up.raise': 60, 'fl_r_up.raise': 45, 'fl_l_foot.bend': 30, 'fl_r_foot.bend': 50,
    'hl_l_thigh.raise': -50, 'hl_r_thigh.raise': -40, 'hl_l_foot.bend': 40, 'hl_r_foot.bend': 20, 'tail_1.raise': 25, 'neck.nod': 10
  }
]

function runCycle(plan: 'humanoid' | 'quadruped'): Cycle {
  if (plan === 'humanoid') {
    const poses = [...HUMAN_RUN, ...HUMAN_RUN.map((p) => flipPose(ref(plan), p))]
    return {
      cuts: [cut('c1', '왼발 닿음', 100), cut('c2', '밀어냄', 80), cut('c3', '공중', 100), cut('c4', '오른발 닿음', 100), cut('c5', '밀어냄', 80), cut('c6', '공중', 100)],
      poses, air: [false, false, true, false, false, true], down: poses.map(() => 0), steps: 2
    }
  }
  return {
    cuts: [cut('c1', '앞발 닿음', 100), cut('c2', '모아 뜸', 100), cut('c3', '뒷발 닿음', 100), cut('c4', '뻗어 뜸', 100)],
    poses: QUAD_RUN, air: [false, true, false, true], down: [0, 0, 0, 0], steps: 1
  }
}

const value = (id: string, label: string, unit: string, min: number, max: number, step: number, v: number, extra: Partial<TemplateValue> = {}): TemplateValue =>
  ({ id, label, unit, min, max, step, value: v, ...extra })

const STRIDE_HINT = '다리 길이에 대한 한 걸음의 길이입니다. 이동 거리도 같이 바뀝니다'

export const MOTION_TEMPLATES: readonly MotionTemplate[] = [
  {
    id: 'humanoid-walk', version: 1, plan: 'humanoid', name: '걷기', label: '사람형 걷기',
    values: [
      value('stride', '보폭', '다리 길이', 0.3, 1.3, 0.01, 0.75, { hint: STRIDE_HINT }),
      value('speed', '빠르기', 'ms 한 바퀴', 300, 2000, 20, 660),
      value('bob', '몸 오르내림', '칸', 0, 4, 1, 0),
      value('swing', '팔 흔들기', '°', 0, 60, 0.5, 22.5),
      value('cuts', '컷 수', '컷', 4, 8, 2, 6, { choices: [4, 6, 8] })
    ]
  },
  {
    id: 'humanoid-run', version: 1, plan: 'humanoid', name: '뛰기', label: '사람형 뛰기',
    values: [
      value('stride', '보폭', '다리 길이', 0.5, 1.8, 0.01, 1, { hint: STRIDE_HINT }),
      value('speed', '빠르기', 'ms 한 바퀴', 300, 1600, 20, 560),
      value('bounce', '튀는 높이', '몸 높이', 0, 0.3, 0.01, 0.08),
      value('lean', '앞으로 숙임', '°', 0, 40, 1, 10)
    ]
  },
  {
    id: 'quadruped-walk', version: 1, plan: 'quadruped', name: '걷기', label: '네발 걷기',
    values: [
      value('stride', '보폭', '다리 길이', 0.3, 1.3, 0.01, 0.73, { hint: STRIDE_HINT }),
      value('speed', '빠르기', 'ms 한 바퀴', 300, 2000, 20, 600),
      value('bob', '몸 오르내림', '칸', 0, 4, 1, 0),
      value('cuts', '컷 수', '컷', 4, 8, 2, 4, { choices: [4, 6, 8] })
    ]
  },
  {
    id: 'quadruped-run', version: 1, plan: 'quadruped', name: '뛰기', label: '네발 뛰기',
    values: [
      value('stride', '보폭', '다리 길이', 0.5, 2, 0.01, 1.2, { hint: STRIDE_HINT }),
      value('speed', '빠르기', 'ms 한 바퀴', 240, 1600, 20, 400),
      value('bounce', '튀는 높이', '몸 높이', 0, 0.3, 0.01, 0.06),
      value('lean', '앞으로 숙임', '°', 0, 30, 1, 0)
    ]
  }
]

export function templateById(id: string, version?: number): MotionTemplate | null {
  return MOTION_TEMPLATES.find((t) => t.id === id && (version === undefined || t.version === version)) ?? null
}

/** The templates a character's 모형 can use (its plan id and version). */
export function templatesFor(fit: Pick<MannequinFit, 'template' | 'templateVersion'>): MotionTemplate[] {
  return fit.templateVersion === PLAN_VERSION ? MOTION_TEMPLATES.filter((t) => t.plan === fit.template) : []
}

export function defaultValues(template: MotionTemplate): Record<string, number> {
  return Object.fromEntries(template.values.map((v) => [v.id, v.value]))
}

/** A value kept in range and on its steps or choices. */
export function clampValue(def: TemplateValue, n: number): number {
  if (!Number.isFinite(n)) return def.value
  if (def.choices) return def.choices.reduce((best, c) => (Math.abs(c - n) < Math.abs(best - n) ? c : best), def.choices[0])
  const stepped = Math.round((Math.min(def.max, Math.max(def.min, n)) - def.min) / def.step) * def.step + def.min
  return Math.round(stepped * 1000) / 1000
}

export function basisOf(fit: MannequinFit): TemplateBasis {
  const plan = bodyPlanFor(fit)
  const leg = fit.body.leg ?? plan.body.find((b) => b.id === 'leg')?.value ?? 0.5
  return { leg, scale: fit.scale }
}

function loopPose(cycle: Cycle, t: number): { pose: MannequinPose; down: number; air: boolean } {
  const starts = cutStarts(cycle.cuts)
  const total = motionLength(cycle.cuts)
  let i = starts.length - 1
  while (i > 0 && starts[i] > t) i--
  const next = (i + 1) % cycle.cuts.length
  const end = next === 0 ? total : starts[next]
  const u = (t - starts[i]) / (end - starts[i])
  const a = cycle.poses[i], b = cycle.poses[next]
  const pose: MannequinPose = {}
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) pose[key] = (a[key] ?? 0) + ((b[key] ?? 0) - (a[key] ?? 0)) * u
  return { pose, down: cycle.down[i] + (cycle.down[next] - cycle.down[i]) * u, air: u < 0.5 ? cycle.air[i] : cycle.air[next] }
}

/** Every pose's deviations from the cut-average of `keys` multiplied by `k` (the swing grows or shrinks around its middle). */
function scaleSwing(poses: MannequinPose[], keys: string[], k: number): void {
  for (const key of keys) {
    const mean = poses.reduce((sum, p) => sum + (p[key] ?? 0), 0) / poses.length
    for (const p of poses) p[key] = mean + ((p[key] ?? 0) - mean) * k
  }
}

/** Half the swing of the first key across the cycle (팔 흔들기 of the default walk). */
function swingOf(poses: MannequinPose[], key: string): number {
  const values = poses.map((p) => p[key] ?? 0)
  return (Math.max(...values) - Math.min(...values)) / 2
}

const deg = (rad: number): number => (rad * 180) / Math.PI

/**
 * The motion the template makes from these values on this body. Every cut is a key. The default values on the plan's
 * default body give the default motion's keys (walks: the app's default walk with its own times).
 */
export function templateMotion(template: MotionTemplate, given: Record<string, number>, basis: TemplateBasis): MotionDoc {
  const values = Object.fromEntries(template.values.map((v) => [v.id, clampValue(v, given[v.id] ?? v.value)]))
  const plan = template.plan as 'humanoid' | 'quadruped'
  const rules = RULES[plan]
  const walk = template.id.endsWith('-walk')
  const cycle = walk ? walkCycle(plan) : runCycle(plan)
  const count = values.cuts ?? cycle.cuts.length
  const total = motionLength(cycle.cuts)
  const own = count === cycle.cuts.length
  const samples = own
    ? cycle.cuts.map((_, i) => ({ pose: { ...cycle.poses[i] }, down: cycle.down[i], air: cycle.air[i] }))
    : Array.from({ length: count }, (_, i) => loopPose(cycle, (i / count) * total))
  const poses = samples.map((s) => s.pose)
  const defaults = defaultValues(template)
  scaleSwing(poses, rules.hips, values.stride / defaults.stride)
  if (rules.arms.length && values.swing !== undefined) {
    const base = swingOf(cycle.poses, rules.arms[0])
    if (base > 0) scaleSwing(poses, rules.arms, values.swing / base)
  }
  // 몸 오르내림: both knees bend where the body comes down, by the angle that lowers a straight leg that many cells.
  if (values.bob) {
    const drop = values.bob / Math.max(1, basis.scale)
    const angle = 2 * deg(Math.acos(Math.max(-1, 1 - drop / Math.max(0.05, basis.leg))))
    samples.forEach((s, i) => {
      if (!s.down) return
      for (const key of rules.knees) poses[i][key] = (poses[i][key] ?? 0) + angle * s.down
      if (plan === 'humanoid') for (const key of rules.hips) poses[i][key] = (poses[i][key] ?? 0) + (angle / 2) * s.down
    })
  }
  if (values.bounce !== undefined) samples.forEach((s, i) => { poses[i]['root.y'] = s.air ? values.bounce : 0 })
  if (values.lean && rules.lean) for (const p of poses) p[rules.lean] = (p[rules.lean] ?? 0) + values.lean
  const limits = new Map(poseKeys(bodyPlanFor(ref(plan))).map((k) => [k.key, k]))
  const keys: Record<string, MotionKey> = {}
  const cuts: MotionCut[] = samples.map((_, i) => {
    const id = `c${i + 1}`
    const ms = own ? cycle.cuts[i].ms * values.speed / total : values.speed / count
    const pose: MannequinPose = {}
    for (const [key, raw] of Object.entries(poses[i])) {
      const limit = limits.get(key)
      if (!limit) continue
      const n = Math.min(limit.max, Math.max(limit.min, raw))
      const rounded = limit.unit === '°' ? Math.round(n * 10) / 10 : Math.round(n * 1000) / 1000
      if (rounded !== 0) pose[key] = rounded
    }
    keys[id] = { pose, ease: 'step' }
    return { id, label: own ? cycle.cuts[i].label : `${template.name} ${i + 1}/${count}`, ms: Math.max(20, Math.round(ms)) }
  })
  return {
    kind: 'motion', name: template.name, template: plan, templateVersion: PLAN_VERSION, cuts, keys, loop: true,
    travel: Math.round((cycle.steps * values.stride * basis.leg / count) * 1000) / 1000, hit: null,
    from: { template: template.id, version: template.version, values, basis: { leg: basis.leg, scale: basis.scale } }
  }
}

const shape = (doc: MotionDoc) => JSON.stringify([doc.cuts, doc.keys, doc.travel, doc.loop, doc.hit, doc.template, doc.templateVersion])

/** The motion again from the values it was made with (「값으로 다시 만들기」), its name kept; null without a template. */
export function remadeMotion(doc: MotionDoc): MotionDoc | null {
  const template = doc.from && templateById(doc.from.template, doc.from.version)
  if (!doc.from || !template) return null
  return { ...templateMotion(template, doc.from.values, doc.from.basis), name: doc.name }
}

/**
 * Whether the motion still follows its values: false once a person changed a key, a cut or the travel by hand
 * (「키를 손으로 고쳐 값 조절을 껐습니다」), or when the app no longer has its template.
 */
export function followsValues(doc: MotionDoc): boolean {
  const made = remadeMotion(doc)
  return !!made && shape(made) === shape(doc)
}

/** Parts the motion moves and how many of them this body has (「맞음 18/20 부위」). */
export function matchedParts(doc: Pick<MotionDoc, 'keys'>, fit: Pick<MannequinFit, 'template' | 'templateVersion'>): { match: number; total: number } {
  const parts = new Set<string>()
  for (const key of Object.values(doc.keys)) for (const name of Object.keys(key.pose)) {
    // M11f: a 조절값 key (`@wing_fold_l`) is not a part.
    if (name.startsWith('@')) continue
    const part = name.slice(0, name.lastIndexOf('.'))
    if (part !== 'root') parts.add(part)
  }
  const own = new Set(bodyPlanFor(fit).parts.map((p) => p.id))
  return { match: [...parts].filter((p) => own.has(p)).length, total: parts.size }
}
