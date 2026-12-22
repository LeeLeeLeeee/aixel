import { Matrix3, Vector3 } from 'three'
import type { MannequinFit, MannequinPose, MannequinTemplate, PartDef } from './mannequin'
import { preparePosedModel, type PosedModel } from './mannequinModel'

export interface ReachPoint {
  part: string
  at: 'joint' | 'tip'
}

export function reachPosition(model: PosedModel, point: ReachPoint): Vector3 | null {
  const geometry = model.parts.find(({ id }) => id === point.part)
  const world = model.world.get(point.part)
  if (!geometry || !world) return null
  return (point.at === 'joint' ? new Vector3() : geometry.tip.clone()).applyMatrix4(world)
}

export function reachParts(template: MannequinTemplate, point: ReachPoint): PartDef[] {
  const parts = new Map(template.parts.map((part) => [part.id, part]))
  const path: PartDef[] = []
  for (let part = parts.get(point.part); part; part = part.parent ? parts.get(part.parent) : undefined) path.push(part)
  const indices = new Map(path.map((part, index) => [part.id, index]))
  // Hands and feet can sit just beyond the final rotating joint of a limb chain.
  const chains = template.chainKinds?.flatMap((chain) => (
    chain.kind === 'limb' || chain.kind === 'wing' || chain.kind === 'segments' ? [chain.parts] : []
  )) ?? Object.values(template.chains)
  const chain = chains.find((members) => members.includes(point.part))
    ?? chains.find((members) => path[1] && members.at(-1) === path[1].id)
  const start = point.at === 'joint' ? 1 : 0
  if (chain) {
    const top = Math.max(...chain.map((id) => indices.get(id) ?? -1))
    return path.slice(start, top + 1)
  }
  const spine = /^(body|trunk|torso|chest|spine|pelvis|hips)(?:$|[_-])/i
  const torsoLabel = /^(몸통|가슴|골반|허리)(?:$|\s)/
  const stop = path.findIndex((part) => !part.parent || spine.test(part.id) || torsoLabel.test(part.label))
  return path.slice(start, Math.min(start + 3, stop < 0 ? path.length : stop))
}

const TOLERANCE = 0.002
const PROBE = 0.25
const DAMPING = 0.000002
const limit = (n: number, min: number, max: number): number => Math.max(min, Math.min(max, n))

/**
 * Makes a bounded reach calculation in model coordinates. Each aim starts from the pose at pointer-down,
 * so the result does not depend on the path taken by the pointer. Only angles on the selected chain change.
 */
export function createMannequinReach(fit: MannequinFit, initial: MannequinPose, point: ReachPoint, ground: 'floor' | 'none' = 'floor', editable = initial) {
  const modelAt = preparePosedModel(fit, ground)
  const model = modelAt(initial)
  const origin = reachPosition(model, point)
  const dofs = reachParts(model.template, point).flatMap((part) => part.angles.filter(({ name }) => name !== 'spin').map((angle) => {
    const key = `${part.id}.${angle.name}`
    const start = initial[key] ?? 0
    // Motion playback can add a procedural angle. Bound both the displayed angle and the stored key.
    const extra = start - (editable[key] ?? 0)
    return { key, start, min: Math.max(angle.min, angle.min + extra), max: Math.min(angle.max, angle.max + extra) }
  })).filter(({ min, max }) => min < max)
  if (!origin || !dofs.length) return null

  const start = dofs.map(({ start, min, max }) => limit(start, min, max))
  const poseAt = (values: readonly number[]): MannequinPose => {
    const pose = { ...initial }
    dofs.forEach(({ key, start }, i) => {
      if (Math.abs(start - values[i]) > 1e-7) pose[key] = values[i]
    })
    return pose
  }
  const at = (values: readonly number[]): Vector3 => reachPosition(modelAt(poseAt(values)), point)!

  return {
    origin,
    aim(target: Vector3): { pose: MannequinPose; position: Vector3; stopped: boolean } {
      if (origin.distanceToSquared(target) <= 1e-14) return { pose: initial, position: origin, stopped: false }
      let best = start
      let bestAt = at(start)
      let bestError = bestAt.distanceToSquared(target)

      const improve = (seed: number[]): void => {
        let values = seed
        let position = at(values)
        for (let step = 0; step < 28; step++) {
          const error = position.distanceToSquared(target)
          if (error < bestError) [best, bestAt, bestError] = [values, position, error]
          if (error <= TOLERANCE ** 2) return
          const residual = target.clone().sub(position)
          const columns = values.map((value, i) => {
            const { min, max } = dofs[i]
            const toward = Math.min(value + PROBE, max)
            const other = toward > value + 1e-6 ? toward : Math.max(value - PROBE, min)
            const probe = values.slice()
            probe[i] = other
            const derivative = at(probe).sub(position).divideScalar(other - value)
            const direction = derivative.dot(residual)
            if ((value <= min + 1e-6 && direction < 0) || (value >= max - 1e-6 && direction > 0)) derivative.set(0, 0, 0)
            return derivative
          })
          // Damped least squares in endpoint space: solve the same 3×3 system even for long chains.
          let xx = DAMPING, yy = DAMPING, zz = DAMPING, xy = 0, xz = 0, yz = 0
          for (const { x, y, z } of columns) {
            xx += x * x; yy += y * y; zz += z * z
            xy += x * y; xz += x * z; yz += y * z
          }
          const correction = residual.applyMatrix3(new Matrix3().set(xx, xy, xz, xy, yy, yz, xz, yz, zz).invert())
          const stepBy = columns.map((column) => limit(column.dot(correction), -30, 30))
          let advanced = false
          for (const scale of [1, 0.5, 0.25, 0.125]) {
            const next = values.map((value, i) => limit(value + stepBy[i] * scale, dofs[i].min, dofs[i].max))
            const now = at(next)
            if (now.distanceToSquared(target) >= error - 1e-10) continue
            values = next
            position = now
            if (now.distanceToSquared(target) < bestError) [best, bestAt, bestError] = [next, now, now.distanceToSquared(target)]
            advanced = true
            break
          }
          if (!advanced) break
        }
      }

      improve(start)
      // A straight limb may first have to bend away from the target before its end can move inward.
      if (bestError > TOLERANCE ** 2) {
        const bend = dofs.findIndex(({ key }) => key.endsWith('.bend') || key.endsWith('.curl'))
        for (const direction of [1, -1]) {
          if (bend < 0 || bestError <= TOLERANCE ** 2) break
          const seed = start.slice()
          seed[bend] = limit(seed[bend] + direction * 35, dofs[bend].min, dofs[bend].max)
          if (seed[bend] !== start[bend]) improve(seed)
        }
      }
      return { pose: poseAt(best), position: bestAt, stopped: bestError > TOLERANCE ** 2 }
    }
  }
}
