import { Vector3 } from 'three'
import { bodyPlanFor } from './bodyPlan'
import { motionRestPose } from './bodyMotion'
import { heldChains, holdModelPose, holdsArmIn, type HeldArm } from './heldArm'
import type { MannequinFit, MannequinPose } from './mannequin'
import { cutInAir, type MotionDoc } from './mannequinMotion'
import { cameraFor, preparePosedModel, toScreen } from './mannequinModel'
import { projectMotion } from './motionPoseChecks'
import { templateById } from './motionTemplates'

interface Point { x: number; y: number }
export interface DrawnHeldArm {
  arm: HeldArm
  skeleton?: {
    bones: { id: string; parent: string | null; pivot: Point }[]
    ik: Record<string, { bones: [string, string] }>
    tips: Record<string, Point>
  }
  grip?: string | null
}

/** Match each held-arm segment to the direction it has in the source picture. */
function carryRest(fit: MannequinFit, rest: MannequinPose, { arm, skeleton, grip }: DrawnHeldArm): MannequinPose {
  if (!skeleton) return rest
  const camera = cameraFor(fit.view)
  const modelAt = preparePosedModel(fit)
  const fitted = { ...rest }
  const parts = bodyPlanFor(fit).parts
  const pivot = (id: string) => skeleton.bones.find(bone => bone.id === id)?.pivot
  for (const chain of heldChains(arm)) {
    const [upper, lower] = skeleton.ik[chain]?.bones ?? []
    const hand = `hand_${chain.slice(-1)}`
    const gripBone = grip && skeleton.bones.find(bone => bone.id === grip && bone.parent === hand)
    const segments = [
      { id: upper, end: lower, name: 'raise', target: lower && pivot(lower) },
      { id: lower, end: hand, name: 'bend', target: pivot(hand) },
      { id: hand, end: undefined, name: 'bend', target: gripBone ? gripBone.pivot : skeleton.tips[hand] }
    ]
    for (const { id, end, name, target } of segments) {
      const start = id && pivot(id)
      const range = parts.find(part => part.id === id)?.angles.find(angle => angle.name === name)
      if (!id || !start || !target || !range) continue
      const dx = target.x - start.x, dy = target.y - start.y
      const length = Math.hypot(dx, dy)
      if (!length) continue
      const key = `${id}.${name}`
      const initial = rest[key] ?? 0
      const score = (value: number) => {
        const model = modelAt({ ...fitted, [key]: value })
        const world = model.world.get(id)!
        const tip = model.parts.find(part => part.id === id)!.tip
        const endWorld = end && model.world.get(end)
        const a = toScreen(fit, camera, new Vector3().setFromMatrixPosition(world))
        const b = toScreen(fit, camera, endWorld ? new Vector3().setFromMatrixPosition(endWorld) : tip.clone().applyMatrix4(world))
        const x = b.x - a.x, y = b.y - a.y
        return (x * dx + y * dy) / (length * Math.max(0.25, Math.hypot(x, y))) - Math.abs(value - initial) * 0.00002
      }
      let best = initial, bestScore = score(initial)
      for (let value = range.min; value <= range.max; value += 2) {
        const match = score(value)
        if (match > bestScore) [best, bestScore] = [value, match]
      }
      fitted[key] = best
    }
  }
  return fitted
}

/** A forward flip uses the reference grip on the ground and the authored tuck in the air. */
export function referenceCarryOnFloor(doc: MotionDoc, i: number, pose = doc.keys[doc.cuts[i].id].pose): boolean {
  return !doc.loop && doc.turn === 'forward' && !cutInAir(doc.cuts[i], pose)
}

/** Most of the carrying pose follows the torso. A small share of the swing remains in the joints. */
export function projectDrawMotion(fit: MannequinFit, doc: MotionDoc, amount: number | undefined, source: DrawnHeldArm, saved = doc) {
  const { arm } = source
  const from = saved.from
  const current = from && templateById(from.template)
  // A motion imported from a newer template still carries its template id and version.
  const newerCarrier = current?.holdArm && from && from.version > current.version
  if (arm === 'none') return projectMotion(fit, doc, amount)
  const rest = motionRestPose(fit)
  if (!doc.loop && doc.turn === 'forward' && source.skeleton) {
    return projectMotion(fit, doc, amount, (pose, i) => referenceCarryOnFloor(doc, i, pose)
      ? carryRest(fit, holdModelPose(pose, rest, arm), source)
      : pose)
  }
  if (!holdsArmIn(saved) && !newerCarrier) return projectMotion(fit, doc, amount)
  const fitted = carryRest(fit, rest, source)
  return projectMotion(fit, doc, amount, (pose, cutIndex) => {
    const held = holdModelPose(pose, fitted, arm)
    const carried = current?.carryArm?.[cutIndex]
    if (carried && fitted === rest) {
      const [raise, elbow, wrist] = carried
      for (const chain of heldChains(arm)) {
        held[`${chain}_up.raise`] = raise
        held[`${chain}_lo.bend`] = elbow
        held[`hand_${chain.slice(-1)}.bend`] = wrist
      }
      return held
    }
    const carriedKeys = holdModelPose({}, fitted, arm)
    for (const key of new Set([...Object.keys(carriedKeys), ...Object.keys(pose).filter(key => held[key] !== pose[key])])) {
      const value = pose[key] ?? 0
      const at = held[key] ?? 0
      const base = rest[key] ?? 0
      if (at === value && at === base) continue
      held[key] = at + Math.max(-6, Math.min(6, (value - base) * 0.15))
    }
    return held
  })
}
