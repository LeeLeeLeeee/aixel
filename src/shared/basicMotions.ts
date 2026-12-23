import { actionMotions } from './actionMotions'
import { motionForBody } from './bodyMotion'
import { bodyDefaultsFor } from './bodyMotionDefaults'
import type { BodyPlanRef } from './bodyPlan'
import { DEFAULT_POSE_PLANS, defaultMotions, previewFit, type DefaultMotion } from './mannequinMotion'
import { basisOf, defaultValues, templateMotion, templatesFor } from './motionTemplates'

/** The app's own motions for one body plan: its 동작 틀 at their usual values, then the ones without a 틀. */
export function basicMotions(ref: BodyPlanRef): DefaultMotion[] {
  const fit = previewFit(ref, { azimuth: 270, elevation: 0 })
  const templates = templatesFor(ref).map((template) => {
    const doc = templateMotion(template, defaultValues(template, false), basisOf(fit))
    return { id: `template:${template.id}`, name: template.name, doc: doc.template === ref.template ? doc : motionForBody(doc, fit) }
  })
  const names = new Set(templates.map(({ name }) => name))
  const others = DEFAULT_POSE_PLANS.includes(ref.template) && ref.templateVersion === 1 ? defaultMotions(ref.template) : bodyDefaultsFor(ref)
  return [...templates, ...[...actionMotions(ref), ...others].map(({ id, doc }) => ({ id, name: doc.name, doc })).filter(({ name }) => !names.has(name))]
}
