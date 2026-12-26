import { Matrix4, Vector3 } from 'three'
import { legShape, solveLeg } from './gaits'
import type { MannequinFit, MannequinPose } from './mannequin'
import { cameraFor, partLowest, posedModel, straightPrim, type PosedModel } from './mannequinModel'
import { bendPoint } from './partCurl'

export function screenDrag(view: MannequinFit['view'], dx: number, dy: number): Vector3 {
  const { r, u } = cameraFor(view)
  return r.multiplyScalar(dx).addScaledVector(u, -dy)
}

export function footContact(model: PosedModel, id: string): Vector3 {
  const part = model.parts.find(p => p.id === id)
  const shape = part?.prims[0] && straightPrim(part.prims[0])
  const point = shape && 'center' in shape ? shape.center.clone() : new Vector3()
  if (part?.bend) point.copy(bendPoint(part.bend, point))
  point.applyMatrix4(model.world.get(id)!)
  point.y = partLowest(model, id) ?? point.y
  return point
}

/** Keep the knee fixed and carry the shin endpoint along with the ankle. */
export function placeContact(model: PosedModel, id: string, goal: Vector3) {
  const lower = model.template.parts.find(p => p.id === id)?.parent
  if (!lower || !Object.values(model.template.chains).some(([, shin]) => shin === lower)) return
  const foot = model.world.get(id)!
  const shin = model.world.get(lower)!
  const ankle = new Vector3().setFromMatrixPosition(foot)
  const knee = new Vector3().setFromMatrixPosition(shin)
  const axis = ankle.clone().sub(knee)
  if (!axis.lengthSq()) return
  const delta = goal.clone().sub(footContact(model, id))
  // Linear displacement from 0 at the knee to delta at the ankle.
  axis.divideScalar(axis.lengthSq())
  const transform = new Matrix4()
  for (let col = 0; col < 3; col++) for (let row = 0; row < 3; row++) {
    transform.elements[col * 4 + row] += delta.getComponent(row) * axis.getComponent(col)
  }
  shin.premultiply(transform).setPosition(knee)
  foot.setPosition(ankle.add(delta))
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
