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
 * Makes a bounded reach calculation in model coordinates. Subsequent aims follow the last solution
 * so a gradual pointer move keeps the same bend. Only angles on the selected chain change.
 */
export function createMannequinReach(fit: MannequinFit, initial: MannequinPose, point: ReachPoint, ground: 'floor' | 'none' = 'floor', editable = initial) {
  const modelAt = preparePosedModel(fit, ground)
  const model = modelAt(initial)
  const origin = reachPosition(model, point)
  const parts = reachParts(model.template, point)
  const dofs = parts.flatMap((part) => part.angles.filter(({ name }) => name !== 'spin').map((angle) => {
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

  const middle = parts.length > 2 ? parts[1] : parts[0]
  const bend = dofs.findIndex(({ key }) => key === `${middle?.id}.bend` || key === `${middle?.id}.curl`)
  const upper = dofs.findIndex(({ key }) => key === `${parts.at(-1)?.id}.raise`)
  let previous = start
  let previousTarget = origin

  return {
    origin,
    aim(target: Vector3): { pose: MannequinPose; position: Vector3; stopped: boolean } {
      if (target.distanceToSquared(previousTarget) <= 1e-14 && previous === start) {
        return { pose: initial, position: origin, stopped: false }
      }
      const gradual = previousTarget.distanceToSquared(target) <= 0.005 ** 2
      // At a singularity, keep tiny pointer steps on the current bend even if there is a distant solution.
      const ranges = gradual ? dofs.map(({ min, max }, i) => ({
        min: Math.max(min, previous[i] - 8), max: Math.min(max, previous[i] + 8)
      })) : dofs
      const constrain = (value: number, i: number): number => limit(value, ranges[i].min, ranges[i].max)
      const distance = (values: number[]): number => values.reduce((sum, value, i) => sum + (value - previous[i]) ** 2, 0)
      let best = previous
      let bestAt = at(best)
      let bestError = bestAt.distanceToSquared(target)
      const reached = (error: number): boolean => error <= TOLERANCE ** 2
      const consider = (values: number[], position: Vector3, error: number): void => {
        if (reached(bestError) ? reached(error) && distance(values) < distance(best) : error < bestError) {
          [best, bestAt, bestError] = [values, position, error]
        }
      }

      const improve = (seed: number[]): void => {
        let values = seed
        let position = at(values)
        for (let step = 0; step < 28; step++) {
          const error = position.distanceToSquared(target)
          consider(values, position, error)
          if (reached(error)) return
          const residual = target.clone().sub(position)
          const columns = values.map((value, i) => {
            const { min, max } = ranges[i]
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
            const next = values.map((value, i) => constrain(value + stepBy[i] * scale, i))
            const now = at(next)
            const nowError = now.distanceToSquared(target)
            if (nowError >= error - 1e-10) continue
            values = next
            position = now
            consider(next, now, nowError)
            advanced = true
            break
          }
          if (!advanced) break
        }
      }

      improve(previous)
      // A straight limb may need to bend outward first. Seed the knee or elbow, then counter with the upper limb.
      if (!reached(bestError) && bend >= 0) {
        const seeds = new Set<string>()
        for (const turn of [60, -60, 30, -30]) {
          const seed = previous.slice()
          seed[bend] = constrain(seed[bend] + turn, bend)
          if (seed[bend] === previous[bend]) continue
          if (upper >= 0 && upper !== bend) {
            const change = (seed[bend] - previous[bend]) / 2
            seed[upper] = constrain(seed[upper] + change, upper)
          }
          const key = seed.join(',')
          if (seeds.has(key)) continue
          seeds.add(key)
          improve(seed)
        }
      }
      previous = best
      previousTarget = target.clone()
      return { pose: poseAt(best), position: bestAt, stopped: !reached(bestError) }
    }
  }
}
