import type { RigPose } from '../../../shared/rig'
import type { Point, RigSkeleton } from './document'

/** Counter-clockwise on screen (y grows down), as `rig2d.rot`. */
export function rotate(v: Point, degrees: number): Point {
  const c = Math.cos((degrees * Math.PI) / 180)
  const s = Math.sin((degrees * Math.PI) / 180)
  return { x: v.x * c + v.y * s, y: -v.x * s + v.y * c }
}

/** Python's `round`: halves go to the even neighbour. */
export function roundHalfEven(n: number): number {
  const floor = Math.floor(n)
  const diff = n - floor
  if (Math.abs(diff - 0.5) > 1e-9) return Math.round(n)
  return floor % 2 === 0 ? floor : floor + 1
}

/** `rig2d.ang`: the screen angle of a vector in degrees. */
const angle = (v: Point): number => (Math.atan2(-v.y, v.x) * 180) / Math.PI
const length = (v: Point): number => Math.hypot(v.x, v.y)

/** Two-bone IK with the given local segment vectors (which may be shortened by a new drawing). */
export function solveLimb(pivot: Point, first: Point, second: Point, target: Point, bend: number) {
  const l1 = length(first)
  const l2 = length(second)
  const d = { x: target.x - pivot.x, y: target.y - pivot.y }
  const dist = Math.min(l1 + l2 - 1e-6, Math.max(Math.abs(l1 - l2) + 1e-6, length(d)))
  const cos = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist)
  const upper = angle(d) + bend * (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI
  const radians = (upper * Math.PI) / 180
  const knee = { x: pivot.x + l1 * Math.cos(radians), y: pivot.y - l1 * Math.sin(radians) }
  const scale = dist / Math.max(1e-9, length(d))
  const reach = { x: pivot.x + d.x * scale, y: pivot.y + d.y * scale }
  return { upper: upper - angle(first), lower: angle({ x: reach.x - knee.x, y: reach.y - knee.y }) - angle(second) }
}

export interface SolvedBone {
  /** World angle in degrees. */
  angle: number
  /** Float pivot on the canvas; the build rounds it half to even. */
  pivot: Point
}

/** `rig2d.solve`: every bone's world angle and float pivot for one pose. Parents come first in `bones`. */
export function solveSkeleton(skeleton: RigSkeleton, pose: RigPose): Map<string, SolvedBone> {
  const bones = new Map(skeleton.bones.map((bone) => [bone.id, bone] as const))
  const ikOf = new Map(Object.entries(skeleton.ik).filter(([name]) => pose.ik[name]).map(([name, chain]) => [chain.bones[0], { chain, target: pose.ik[name] }] as const))
  const forced = new Map<string, number>()
  const out = new Map<string, SolvedBone>()
  for (const bone of skeleton.bones) {
    const move = pose.move[bone.id] ?? { x: 0, y: 0 }
    let pivot: Point
    let world = 0
    if (bone.parent === null) pivot = { x: bone.pivot.x + move.x, y: bone.pivot.y + move.y }
    else {
      const parent = out.get(bone.parent)
      const parentBone = bones.get(bone.parent)
      if (!parent || !parentBone) throw new Error(`뼈 ${bone.id}의 부모 ${bone.parent}가 앞에 없습니다`)
      const turned = rotate({ x: bone.pivot.x - parentBone.pivot.x, y: bone.pivot.y - parentBone.pivot.y }, parent.angle)
      pivot = { x: parent.pivot.x + turned.x + move.x, y: parent.pivot.y + turned.y + move.y }
      world = parent.angle
    }
    world = forced.get(bone.id) ?? world + (pose.rot[bone.id] ?? 0)
    if (bone.id in pose.world) world = pose.world[bone.id]
    const ik = ikOf.get(bone.id)
    const midBone = ik && bones.get(ik.chain.bones[1])
    if (ik && midBone) {
      const upper = { x: midBone.pivot.x - bone.pivot.x, y: midBone.pivot.y - bone.pivot.y }
      const lower = { x: ik.chain.end.x - midBone.pivot.x, y: ik.chain.end.y - midBone.pivot.y }
      const solved = solveLimb(pivot, upper, lower, ik.target, ik.chain.bend)
      world = solved.upper
      forced.set(midBone.id, solved.lower)
    }
    out.set(bone.id, { angle: world, pivot })
  }
  return out
}

/** The cell the build puts a solved pivot on. */
export const solvedCell = (bone: SolvedBone): Point => ({ x: roundHalfEven(bone.pivot.x), y: roundHalfEven(bone.pivot.y) })
