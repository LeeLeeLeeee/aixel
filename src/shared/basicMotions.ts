import { actionMotions } from './actionMotions'
import { motionForBody, onPlanOf } from './bodyMotion'
import { bodyDefaultsFor } from './bodyMotionDefaults'
import { isBuiltInBodyPlan, sameBody, type BodyPlanRef } from './bodyPlan'
import type { AssetViewpoint } from './mannequin'
import { DEFAULT_POSE_PLANS, defaultMotions, previewFit, type DefaultMotion } from './mannequinMotion'
import { basisOf, defaultValues, templateMotion, templatesFor } from './motionTemplates'

/** The app's own motions for one body plan: its 동작 틀 at their usual values, then the ones without a 틀. */
export function basicMotions(ref: BodyPlanRef): (DefaultMotion & { viewpoints: AssetViewpoint[] })[] {
  const fit = previewFit(ref, { azimuth: 270, elevation: 0 })
  const templates = templatesFor(ref).map((template) => {
    const doc = templateMotion(template, defaultValues(template, false), basisOf(fit))
    return { id: `template:${template.id}`, name: template.name, doc: doc.template === ref.template ? onPlanOf(doc, fit) : motionForBody(doc, fit) }
  })
  const names = new Set(templates.map(({ name }) => name))
  const others = DEFAULT_POSE_PLANS.includes(ref.template) && sameBody(ref, { template: ref.template, templateVersion: 1 }) ? defaultMotions(ref.template) : bodyDefaultsFor(ref)
  const motions = [...templates, ...[...actionMotions(ref), ...others].map(({ id, doc }) => ({ id, name: doc.name, doc: onPlanOf(doc, fit) })).filter(({ name }) => !names.has(name))]
  return motions.map(motion => ({ ...motion, viewpoints: basicViewpoints(motion) }))
}

export function basicViewpoints({ id, doc }: DefaultMotion): AssetViewpoint[] {
  if (!isBuiltInBodyPlan(doc.template)) return []
  if (id === 'template:humanoid-fall' || id === 'humanoid-wave') return ['side', 'top-down']
  return ['side', 'quarter', 'top-down']
}
