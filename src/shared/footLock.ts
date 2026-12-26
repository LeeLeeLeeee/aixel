import { Quaternion, Vector3, type Matrix4 } from 'three'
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

function contactLeg(model: PosedModel, id: string) {
  const lower = model.template.parts.find(p => p.id === id)?.parent
  const chain = Object.values(model.template.chains).find(([, shin]) => shin === lower)
  if (!chain) return
  const upper = model.world.get(chain[0])!
  const shin = model.world.get(chain[1])!
  const foot = model.world.get(id)!
  const hip = new Vector3().setFromMatrixPosition(upper)
  const knee = new Vector3().setFromMatrixPosition(shin)
  const ankle = new Vector3().setFromMatrixPosition(foot)
  return { upper, shin, foot, hip, knee, ankle, thigh: knee.distanceTo(hip), calf: ankle.distanceTo(knee) }
}

/** Lower the hips just enough for the weight-bearing foot to reach its mark. */
export function contactDrop(model: PosedModel, id: string, goal: Vector3): number {
  const leg = contactLeg(model, id)
  if (!leg) return 0
  const reach = leg.ankle.add(goal).sub(footContact(model, id)).sub(leg.hip)
  const vertical = (leg.thigh + leg.calf) ** 2 - reach.x ** 2 - reach.z ** 2
  return vertical > 0 ? Math.max(0, -reach.y - Math.sqrt(vertical)) : 0
}

/** Reach the contact by rotating both bones. */
export function placeContact(model: PosedModel, id: string, goal: Vector3, screenUp?: Vector3): boolean {
  const leg = contactLeg(model, id)
  if (!leg) return false
  const { upper, shin, foot, hip, knee, ankle, thigh, calf } = leg
  const delta = goal.clone().sub(footContact(model, id))
  if (delta.lengthSq() < 1e-12) return true
  const target = ankle.clone().add(delta)
  const reach = target.clone().sub(hip)
  const far = thigh + calf
  // An elevated front view lines up with the standing picture. If needed,
  // give up horizontal alignment before changing the projected floor height.
  if (screenUp && reach.length() > far) {
    const up = reach.dot(screenUp)
    const height = Math.max(-far, Math.min(far, up))
    const across = Math.sqrt(Math.max(0, far ** 2 - height ** 2))
    reach.addScaledVector(screenUp, -up).setLength(across).addScaledVector(screenUp, height)
    target.copy(hip).add(reach)
  }
  const distance = reach.length()
  if (distance < 1e-6 || distance > far + 1e-9 || distance < Math.abs(thigh - calf)) return false
  const axis = reach.divideScalar(distance)
  const bend = knee.clone().sub(hip)
  bend.addScaledVector(axis, -bend.dot(axis))
  if (bend.lengthSq() < 1e-12) {
    bend.set(0, 0, 1).transformDirection(upper)
    bend.addScaledVector(axis, -bend.dot(axis))
    if (bend.lengthSq() < 1e-12) return false
  }
  const along = (thigh ** 2 - calf ** 2 + distance ** 2) / (2 * distance)
  const height = Math.sqrt(Math.max(0, thigh ** 2 - along ** 2))
  const nextKnee = hip.clone().addScaledVector(axis, along).addScaledVector(bend.normalize(), height)
  const turn = (matrix: Matrix4, at: Vector3, from: Vector3, to: Vector3) => {
    const rotation = new Quaternion().setFromUnitVectors(from.normalize(), to.normalize())
    rotation.multiply(new Quaternion().setFromRotationMatrix(matrix))
    matrix.makeRotationFromQuaternion(rotation).setPosition(at)
  }
  turn(upper, hip, knee.clone().sub(hip), nextKnee.clone().sub(hip))
  turn(shin, nextKnee, ankle.sub(knee), target.clone().sub(nextKnee))
  foot.setPosition(target)
  return true
}

/** Try the rear foot on its toe. If the old mark is beyond reach, use the toe at its authored position. */
export function liftHeel(model: PosedModel, id: string, goal: Vector3) {
  const foot = model.world.get(id)!
  const at = new Vector3().setFromMatrixPosition(foot)
  const side = new Vector3(1, 0, 0).transformDirection(foot)
  const rotate = new Quaternion().setFromAxisAngle(side, Math.PI / 12)
  rotate.multiply(new Quaternion().setFromRotationMatrix(foot))
  foot.makeRotationFromQuaternion(rotate).setPosition(at)
  if (placeContact(model, id, goal)) return
  const underToe = footContact(model, id)
  underToe.y = Math.max(0, underToe.y)
  placeContact(model, id, underToe)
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
