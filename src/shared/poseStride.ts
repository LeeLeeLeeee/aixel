import { motionForBody, motionGround } from './bodyMotion'
import { bodyPlanFor } from './bodyPlan'
import type { MannequinFit } from './mannequin'
import { cameraFor } from './mannequinModel'
import type { MotionDoc } from './mannequinMotion'

/** Seen this much from the side, a step is as long in the picture as it is on the floor. */
const SIDE_VIEW = 0.9

/** Which way a body seen by `fit` walks on the screen; 0: toward or away from the viewer. */
export function walkWay(fit: Pick<MannequinFit, 'view'>): 1 | -1 | 0 {
  const across = cameraFor(fit.view).r.z
  return Math.abs(across) < SIDE_VIEW ? 0 : across < 0 ? -1 : 1
}

/**
 * W201: how far the poses themselves take the body in each cut, in the picture's px: the 모형's travel, the same for
 * every cut and at least 1. Null for a motion that does not go forward on feet (대기, 공격, 떠다님, 바퀴).
 */
export function poseStrides(doc: MotionDoc, fit: MannequinFit): number[] | null {
  const plan = bodyPlanFor(fit)
  if (!doc.loop || !doc.cuts.length || !plan.contacts.length || motionGround(doc) === 'none' || plan.chainKinds?.some(({ kind }) => kind === 'wheel')) return null
  const { travel } = motionForBody(doc, fit)
  if (!(travel > 0)) return null
  const px = travel * fit.scale * (walkWay(fit) ? Math.abs(cameraFor(fit.view).r.z) : 1)
  return doc.cuts.map(() => Math.max(1, Math.round(px * 100) / 100))
}
