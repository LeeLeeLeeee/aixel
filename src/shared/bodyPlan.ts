/**
 * M11a 몸 틀: the body plans the app knows, read by id and version. Every reader of a model, pose set or motion asks
 * here with the document's own `template` and `templateVersion`, so a character made on v1 keeps reading v1 after a
 * v2 exists. The two built-in plans are the old 사람형 and 네발 templates moved into JSON unchanged (design v4 2-2).
 */
import humanoidV1 from './bodies/humanoid.v1.json'
import quadrupedV1 from './bodies/quadruped.v1.json'
import type { Axis, MannequinTemplate } from './mannequin'

/** What a document names its body plan by. */
export interface BodyPlanRef {
  template: string
  templateVersion: number
}

const AXES: readonly Axis[] = ['x', 'y', 'z']

/** Checks a body-plan document's shape (parents first, known axes and signs, chains and pairs on real parts). */
export function readBodyPlan(raw: unknown, what: string): MannequinTemplate {
  const plan = raw as MannequinTemplate & { kind?: unknown }
  const fail = (why: string): never => {
    throw new Error(`${what}: ${why}`)
  }
  if (!plan || typeof plan !== 'object' || plan.kind !== 'body') fail('몸 틀 문서가 아닙니다')
  if (typeof plan.id !== 'string' || !plan.id) fail('id가 없습니다')
  if (!Number.isInteger(plan.version) || plan.version < 1) fail('판 번호가 올바르지 않습니다')
  const seen = new Set<string>()
  for (const part of plan.parts) {
    if (seen.has(part.id)) fail(`부위 ${part.id}가 두 번 있습니다`)
    if (part.parent !== null && !seen.has(part.parent)) fail(`부위 ${part.id}의 부모 ${part.parent}가 앞에 없습니다`)
    for (const angle of part.angles) {
      if (!AXES.includes(angle.axis) || (angle.sign !== 1 && angle.sign !== -1)) fail(`${part.id}.${angle.name}의 축이나 부호가 올바르지 않습니다`)
    }
    seen.add(part.id)
  }
  const named = [...Object.values(plan.chains).flat(), ...plan.contacts, ...Object.keys(plan.slots), ...plan.sidePairs.flatMap((p) => [p.left, p.right])]
  const missing = named.find((id) => !seen.has(id))
  if (missing) fail(`없는 부위 ${missing}를 가리킵니다`)
  const { kind: _kind, ...template } = plan
  return template
}

const BUILT_IN: readonly MannequinTemplate[] = [readBodyPlan(humanoidV1, 'humanoid.v1.json'), readBodyPlan(quadrupedV1, 'quadruped.v1.json')]

/** The plan with this id and version, or null when this app does not have it. */
export function bodyPlan(id: string, version: number): MannequinTemplate | null {
  return BUILT_IN.find((plan) => plan.id === id && plan.version === version) ?? null
}

/** Why a document's body plan cannot be read here (unknown id, or a version this app does not have), or null. */
export function bodyPlanProblem(id: unknown, version: unknown): string | null {
  if (typeof id !== 'string' || !BUILT_IN.some((plan) => plan.id === id)) return `모르는 틀 ${String(id)}`
  if (typeof version !== 'number' || !bodyPlan(id, version)) return `이 앱에 없는 몸 틀 ${id} v${String(version)}입니다`
  return null
}

/** The plan a model, pose set or motion was made on; throws when this app does not have it. */
export function bodyPlanFor(ref: BodyPlanRef): MannequinTemplate {
  const plan = bodyPlan(ref.template, ref.templateVersion)
  if (!plan) throw new Error(bodyPlanProblem(ref.template, ref.templateVersion) ?? `모르는 틀 ${ref.template}`)
  return plan
}

/** The newest version of a plan, for a new model or document. */
export function latestBodyPlan(id: string): MannequinTemplate | null {
  return BUILT_IN.filter((plan) => plan.id === id).reduce<MannequinTemplate | null>((best, plan) => (!best || plan.version > best.version ? plan : best), null)
}

/** Ids of the plans a new document may start on, newest version each. */
export function bodyPlanIds(): string[] {
  return [...new Set(BUILT_IN.map((plan) => plan.id))]
}
