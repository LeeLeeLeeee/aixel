import { Vector3 } from 'three'
import { legShape, solveLeg } from './gaits'
import type { MannequinFit, MannequinPose } from './mannequin'
import { partLowest, posedModel, type PosedModel } from './mannequinModel'

export function footContact(model: PosedModel, id: string): Vector3 {
  const shape = model.parts.find(p => p.id === id)?.prims[0]
  const point = shape && 'center' in shape ? shape.center.clone() : new Vector3()
  point.applyMatrix4(model.world.get(id)!)
  point.y = partLowest(model, id) ?? point.y
  return point
}

/** Solve in the common rest frame so lifting the model onto the floor cannot hide a change in hip height. */
export function lockFeet(fit: MannequinFit, before: MannequinPose, next: MannequinPose, support: string[]): MannequinPose {
  if (!support.length) return next
  const old = posedModel(fit, before, 'none')
  const pose = { ...next }
  const model = posedModel(fit, pose, 'none')
  for (const name of Object.keys(model.template.chains)) {
    const leg = legShape(model.template, name)
    if (!leg || !support.includes(leg.end) || leg.tipEnd) continue
    const ankle = new Vector3().setFromMatrixPosition(old.world.get(leg.end)!)
    const { raise, bend, foot } = leg
    const result = solveLeg(model, leg, ankle, { raise: pose[raise.key] ?? 0, bend: pose[bend.key] ?? 0 })
    pose[raise.key] = result.raise
    pose[bend.key] = result.bend
    if (foot) {
      const tilt = (result.raise - (before[raise.key] ?? 0)) * raise.sign + (result.bend - (before[bend.key] ?? 0)) * bend.sign
      pose[foot.key] = Math.max(foot.min, Math.min(foot.max, (before[foot.key] ?? 0) - tilt * foot.sign))
    }
  }
  return pose
}
