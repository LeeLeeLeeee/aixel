/**
 * M11d-2 동작 틀 (design v4 6-3): a ready-made 모형 동작 with a few values to slide (보폭, 빠르기 …). A template is a
 * function 「values → keys」 with an id and a version; the motion it makes says which template, version and values
 * it came from (`MotionDoc.from`), so the same values make the same keys again and a hand-edited key is noticed.
 * This 판 has walking and running for 사람형 and 네발 only (the other bodies come after M11c). Pure.
 */
import { bodyPlan, bodyPlanFor } from './bodyPlan'
import { poseKeys, type MannequinFit, type MannequinPose, type MannequinTemplateId } from './mannequin'
import { runPoses, walkPoses, type GaitPlan } from './gaits'
import { motionLength, type MotionCut, type MotionDoc, type MotionKey } from './mannequinMotion'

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

/**
 * M12b: the cycles come from where the feet are (`gaits.ts`), not from written angles: v1's walks slid their standing
 * feet and stepped less than their 이동 값. A v1 motion no longer follows its values (its template is gone).
 */
export const TEMPLATE_VERSION = 2

const ref = (plan: MannequinTemplateId) => ({ template: plan, templateVersion: PLAN_VERSION })
const cut = (id: string, label: string, ms: number): MotionCut => ({ id, label, ms })

/** Each template's own cuts (labels and times at its default 빠르기); another 컷 수 gets even cuts. */
const OWN_CUTS: Record<string, MotionCut[]> = {
  'humanoid-walk': [cut('c1', '왼발 닿음', 120), cut('c2', '내려앉음', 90), cut('c3', '오른발 지나감', 120), cut('c4', '오른발 닿음', 120), cut('c5', '내려앉음', 90), cut('c6', '왼발 지나감', 120)],
  'quadruped-walk': [cut('c1', '왼 뒷발 닿음', 150), cut('c2', '왼 앞발 닿음', 150), cut('c3', '오른 뒷발 닿음', 150), cut('c4', '오른 앞발 닿음', 150)],
  'humanoid-run': [cut('c1', '왼발 닿음', 100), cut('c2', '밀어냄', 80), cut('c3', '공중', 100), cut('c4', '오른발 닿음', 100), cut('c5', '밀어냄', 80), cut('c6', '공중', 100)],
  'quadruped-run': [cut('c1', '앞발 닿음', 100), cut('c2', '모아 뜸', 100), cut('c3', '뒷발 닿음', 100), cut('c4', '뻗어 뜸', 100)]
}

const value = (id: string, label: string, unit: string, min: number, max: number, step: number, v: number, extra: Partial<TemplateValue> = {}): TemplateValue =>
  ({ id, label, unit, min, max, step, value: v, ...extra })

const STRIDE_HINT = '다리 길이에 대한 한 걸음의 길이입니다. 이동 거리도 같이 바뀝니다'

export const MOTION_TEMPLATES: readonly MotionTemplate[] = [
  {
    id: 'humanoid-walk', version: TEMPLATE_VERSION, plan: 'humanoid', name: '걷기', label: '사람형 걷기',
    values: [
      value('stride', '보폭', '다리 길이', 0.3, 1.3, 0.01, 0.75, { hint: STRIDE_HINT }),
      value('speed', '빠르기', 'ms 한 바퀴', 300, 2000, 20, 660),
      value('bob', '몸 오르내림', '칸', 0, 4, 1, 0),
      value('swing', '팔 흔들기', '°', 0, 60, 0.5, 22.5),
      value('cuts', '컷 수', '컷', 4, 8, 2, 6, { choices: [4, 6, 8] })
    ]
  },
  {
    id: 'humanoid-run', version: TEMPLATE_VERSION, plan: 'humanoid', name: '뛰기', label: '사람형 뛰기',
    values: [
      value('stride', '보폭', '다리 길이', 0.5, 1.8, 0.01, 1, { hint: STRIDE_HINT }),
      value('speed', '빠르기', 'ms 한 바퀴', 300, 1600, 20, 560),
      value('bounce', '튀는 높이', '몸 높이', 0, 0.3, 0.01, 0.08),
      value('lean', '앞으로 숙임', '°', 0, 40, 1, 10)
    ]
  },
  {
    id: 'quadruped-walk', version: TEMPLATE_VERSION, plan: 'quadruped', name: '걷기', label: '네발 걷기',
    values: [
      value('stride', '보폭', '다리 길이', 0.3, 1.3, 0.01, 0.73, { hint: STRIDE_HINT }),
      value('speed', '빠르기', 'ms 한 바퀴', 300, 2000, 20, 600),
      value('bob', '몸 오르내림', '칸', 0, 4, 1, 0),
      value('cuts', '컷 수', '컷', 4, 8, 2, 4, { choices: [4, 6, 8] })
    ]
  },
  {
    id: 'quadruped-run', version: TEMPLATE_VERSION, plan: 'quadruped', name: '뛰기', label: '네발 뛰기',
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

/**
 * The templates a character's 모형 can use (its plan id and version). M12d (검토 1-6): a character's own plan drafted
 * from 사람형 or 네발 keeps that plan's templates; the picker moves their motion onto it (motionForBody).
 */
export function templatesFor(fit: Pick<MannequinFit, 'template' | 'templateVersion'>): MotionTemplate[] {
  const own = MOTION_TEMPLATES.filter((t) => t.plan === fit.template)
  if (own.length) return fit.templateVersion === PLAN_VERSION ? own : []
  const from = bodyPlan(fit.template, fit.templateVersion)?.from
  return from && from.version === PLAN_VERSION ? MOTION_TEMPLATES.filter((t) => t.plan === from.id) : []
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

/**
 * The motion the template makes from these values on this body. Every cut is a key. The default values on the plan's
 * default body give the default motion's keys (walks: the app's default walk with its own times).
 */
export function templateMotion(template: MotionTemplate, given: Record<string, number>, basis: TemplateBasis): MotionDoc {
  const values = Object.fromEntries(template.values.map((v) => [v.id, clampValue(v, given[v.id] ?? v.value)]))
  const plan = template.plan as GaitPlan
  const walk = template.id.endsWith('-walk')
  const own = OWN_CUTS[template.id]
  const count = values.cuts ?? own.length
  const made = walk
    ? walkPoses(plan, { leg: basis.leg, stride: values.stride, cuts: count, bob: (values.bob ?? 0) / Math.max(1, basis.scale), swing: values.swing ?? 0 })
    : runPoses(plan, { leg: basis.leg, stride: values.stride, bounce: values.bounce ?? 0, lean: values.lean ?? 0 })
  const total = motionLength(own)
  const same = count === own.length
  const limits = new Map(poseKeys(bodyPlanFor(ref(plan))).map((k) => [k.key, k]))
  const keys: Record<string, MotionKey> = {}
  const cuts: MotionCut[] = made.poses.map((raw, i) => {
    const id = `c${i + 1}`
    const ms = same ? own[i].ms * values.speed / total : values.speed / count
    const pose: MannequinPose = {}
    for (const [key, n] of Object.entries(raw)) {
      const limit = limits.get(key)
      if (!limit) continue
      const kept = Math.min(limit.max, Math.max(limit.min, n))
      const rounded = limit.unit === '°' ? Math.round(kept * 10) / 10 : Math.round(kept * 1000) / 1000
      if (rounded !== 0) pose[key] = rounded
    }
    keys[id] = { pose, ease: 'step' }
    return { id, label: same ? own[i].label : `${template.name} ${i + 1}/${count}`, ms: Math.max(20, Math.round(ms)) }
  })
  return {
    kind: 'motion', name: template.name, template: plan, templateVersion: PLAN_VERSION, cuts, keys, loop: true,
    travel: Math.round(made.travel * 1000) / 1000, hit: null,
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
