import { actionMotions } from './actionMotions'
import { motionForBody, onPlanOf } from './bodyMotion'
import { bodyDefaultsFor } from './bodyMotionDefaults'
import { isBuiltInBodyPlan, sameBody, type BodyPlanRef } from './bodyPlan'
import type { AssetViewpoint } from './mannequin'
import { DEFAULT_POSE_PLANS, defaultMotions, previewFit, type DefaultMotion, type MotionDoc, type MotionKey } from './mannequinMotion'
import { basisOf, defaultValues, templateMotion, templatesFor } from './motionTemplates'

export function presetForView({ id, doc }: DefaultMotion, viewpoint?: AssetViewpoint): MotionDoc {
  if (id !== 'humanoid-wave' || viewpoint !== 'quarter') return doc
  // Keep the elbow outside the silhouette from both diagonals.
  const wave = (key: MotionKey, spread: number, twist: number, bend: number, hand: number): MotionKey => ({
    ...key, pose: { ...key.pose, 'arm_r_up.raise': 0, 'arm_r_up.spread': spread, 'arm_r_up.twist': twist, 'arm_r_lo.bend': bend, 'hand_r.bend': hand }
  })
  const { c1, c2, c3, c4, c5, c6 } = doc.keys
  return { ...doc, keys: {
    c1: wave(c1, 67, 90, 58, 14),
    c2: wave(c2, 112, 50, 22, -16), c3: wave(c3, 112, 90, 86, 14),
    c4: wave(c4, 112, 50, 22, -16), c5: wave(c5, 112, 90, 86, 14), c6
  } }
}

/** The app's own motions for one body plan: its 동작 틀 at their usual values, then the ones without a 틀. */
export function basicMotions(ref: BodyPlanRef, viewpoint?: AssetViewpoint): (DefaultMotion & { viewpoints: AssetViewpoint[] })[] {
  const fit = previewFit(ref, { azimuth: 270, elevation: 0 })
  const templates = templatesFor(ref, viewpoint).map((template) => {
    const doc = templateMotion(template, defaultValues(template, false), basisOf(fit))
    return { id: `template:${template.id}`, name: template.name, doc: doc.template === ref.template ? onPlanOf(doc, fit) : motionForBody(doc, fit) }
  })
  const names = new Set(templates.map(({ name }) => name))
  const others = DEFAULT_POSE_PLANS.includes(ref.template) && sameBody(ref, { template: ref.template, templateVersion: 1 }) ? defaultMotions(ref.template) : bodyDefaultsFor(ref)
  const motions = [...templates, ...[...actionMotions(ref), ...others].map(m => ({ id: m.id, name: m.doc.name, doc: onPlanOf(presetForView(m, viewpoint), fit) })).filter(({ name }) => !names.has(name))]
  return motions.map(motion => ({ ...motion, viewpoints: basicViewpoints(motion) }))
}

export function basicViewpoints({ doc }: DefaultMotion): AssetViewpoint[] {
  if (!isBuiltInBodyPlan(doc.template)) return []
  return ['side', 'quarter', 'top-down']
}
