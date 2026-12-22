import { Matrix3, Vector3 } from 'three'
import { keptPose } from './bodyMotion'
import type { MannequinFit, MannequinPose, MannequinTemplate, PartDef } from './mannequin'
import { angleFrame, preparePosedModel, type PosedModel } from './mannequinModel'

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

const FRAME_TURN = 8
const AXES = { x: new Vector3(1, 0, 0), y: new Vector3(0, 1, 0), z: new Vector3(0, 0, 1) }

interface ReachResult {
  pose: MannequinPose
  position: Vector3
  stopped: boolean
}

/** The target determines the solution. Rendering may approach that solution over several frames. */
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
  const poseAt = (values: readonly number[], base: MannequinPose): MannequinPose => {
    const pose = { ...base }
    dofs.forEach(({ key }, i) => {
      if (Math.abs((base[key] ?? 0) - values[i]) > 1e-7) pose[key] = values[i]
    })
    return pose
  }
  const at = (values: readonly number[], base: MannequinPose): Vector3 => reachPosition(modelAt(poseAt(values, base)), point)!

  const middle = parts.length > 2 ? parts[1] : parts[0]
  const hinge = middle?.angles.find(({ name }) => name === 'bend' || name === 'curl')
  const bend = dofs.findIndex(({ key }) => key === `${middle?.id}.${hinge?.name}`)
  const upperPart = parts.at(-1)
  const upper = dofs.findIndex(({ key }) => key === `${upperPart?.id}.raise`)

  // With the last joint held still, the endpoint travels on a circle about the hinge.
  // Use the cosine rule to find the hinge angles at the target's shoulder/hip distance.
  const hingeSeeds = (target: Vector3, base: MannequinPose): number[] => {
    if (!hinge || bend < 0 || !upperPart || upperPart.id === middle.id) return []
    const reference = poseAt(start, base)
    const posed = base === initial ? model : modelAt(reference)
    const frame = angleFrame(fit, posed, reference, middle.id, hinge.name)
    const pivot = new Vector3().setFromMatrixPosition(frame)
    const root = new Vector3().setFromMatrixPosition(posed.world.get(upperPart.id)!)
    const axis = AXES[hinge.axis].clone().transformDirection(frame)
    const a = pivot.clone().sub(root)
    const b = reachPosition(posed, point)!.sub(pivot)
    const cosine = a.dot(b) - a.dot(axis) * b.dot(axis)
    const sine = a.dot(new Vector3().crossVectors(axis, b))
    const amplitude = Math.hypot(cosine, sine)
    if (amplitude < 1e-8) return []
    const phase = Math.atan2(sine, cosine)
    const offset = Math.acos(limit((target.distanceToSquared(root) - a.lengthSq() - b.lengthSq()
      - 2 * a.dot(axis) * b.dot(axis)) / (2 * amplitude), -1, 1))
    const sign = hinge.sign * (middle.side === 'r' && hinge.axis !== 'x' ? -1 : 1)
    return [phase + offset, phase - offset].map((rad) => start[bend] + Math.atan2(Math.sin(rad), Math.cos(rad)) * 180 / Math.PI / sign)
  }

  let lastTarget: Vector3 | null = null
  let lastBase: MannequinPose | null = null
  let lastHold = false
  let goal = start
  let goalError = 0
  let shown = start
  const reached = (error: number): boolean => error <= TOLERANCE ** 2
  const distance = (values: number[]): number => values.reduce((sum, value, i) => sum + (value - start[i]) ** 2, 0)

  const solve = (target: Vector3, base: MannequinPose, hold: boolean, near?: MannequinPose, preferred = start, guideHinge = false): { values: number[]; error: number } => {
    if (!near && base === initial && reached(target.distanceToSquared(origin))) {
      return { values: start, error: target.distanceToSquared(origin) }
    }
    const bounds = near ? dofs.map(({ key, min, max }, i) => {
      const center = limit(near[key] ?? 0, min, max)
      const lower = Math.max(min, center - FRAME_TURN)
      const upper = Math.min(max, center + FRAME_TURN)
      if (i === bend && guideHinge) {
        const angle = limit(preferred[i], lower, upper)
        return { min: angle, max: angle }
      }
      return { min: lower, max: upper }
    }) : dofs
    const constrain = (value: number, i: number): number => limit(value, bounds[i].min, bounds[i].max)
    const positionAt = (values: number[]): Vector3 => at(values, base)
    let best = near ? preferred.map(constrain) : start
    let bestError = positionAt(best).distanceToSquared(target)
    const consider = (values: number[], error: number): void => {
      if (reached(bestError) ? reached(error) && distance(values) < distance(best) : error < bestError) {
        [best, bestError] = [values, error]
      }
    }

    const improve = (seed: number[]): void => {
      let values = seed
      let position = positionAt(values)
      for (let step = 0; step < 28; step++) {
        const error = position.distanceToSquared(target)
        consider(values, error)
        if (reached(error)) return
        const residual = target.clone().sub(position)
        const columns = values.map((value, i) => {
          const { min, max } = bounds[i]
          const toward = Math.min(value + PROBE, max)
          const other = toward > value + 1e-6 ? toward : Math.max(value - PROBE, min)
          if (Math.abs(other - value) < 1e-8) return new Vector3()
          const probe = values.slice()
          probe[i] = other
          const derivative = positionAt(probe).sub(position).divideScalar(other - value)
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
          const now = positionAt(next)
          const nowError = now.distanceToSquared(target)
          if (nowError >= error - 1e-10) continue
          values = next
          position = now
          consider(next, nowError)
          advanced = true
          break
        }
        if (!advanced) break
      }
    }

    const tryHinges = (turns: number[]): void => {
      for (const value of new Set(turns.map((turn) => constrain(turn, bend)))) {
        if (value === start[bend]) continue
        const seed = start.slice()
        seed[bend] = value
        if (upper >= 0 && upper !== bend) seed[upper] = constrain(seed[upper] + (value - start[bend]) / 2, upper)
        improve(seed)
        if (reached(bestError)) return
      }
    }
    // Seed the knee before the ankle can absorb a planted foot's body motion.
    // Free dragging needs this seed only when the knee is straight.
    if (!near && bend >= 0 && hinge?.axis === 'x' && (hold || start[bend] === 0)) tryHinges(hingeSeeds(target, base))
    if (!reached(bestError)) improve(best)
    if (!near && !reached(bestError) && bend >= 0) {
      tryHinges([...hingeSeeds(target, base), ...[30, -30, 60, -60, 90, -90].map(turn => start[bend] + turn)])
    }
    return { values: best, error: bestError }
  }
  const updateGoal = (target: Vector3, base: MannequinPose, hold = false): void => {
    if (lastBase === base && lastTarget?.equals(target) && lastHold === hold) return
    lastBase = base
    lastTarget = target.clone()
    lastHold = hold
    const { values, error } = solve(target, base, hold)
    goal = values
    goalError = error
  }
  const result = (values: number[], base: MannequinPose, error = goalError): ReachResult =>
    values === start && base === initial
      ? { pose: initial, position: origin, stopped: !reached(error) }
      : { pose: poseAt(values, base), position: at(values, base), stopped: !reached(error) }
  return {
    origin,
    aim(target: Vector3, base = initial): ReachResult {
      updateGoal(target, base)
      return result(goal, base)
    },
    hold(target: Vector3, base: MannequinPose, previous: MannequinPose, guideHinge = true): ReachResult {
      updateGoal(target, base, true)
      const solved = solve(target, base, true, previous, goal, guideHinge)
      return result(solved.values, base, solved.error)
    },
    step(target: Vector3, base = initial): ReachResult & { settling: boolean } {
      updateGoal(target, base)
      const delta = Math.max(...shown.map((value, i) => Math.abs(goal[i] - value)))
      const settling = delta > FRAME_TURN
      shown = settling ? shown.map((value, i) => value + (goal[i] - value) * FRAME_TURN / delta) : goal
      return { ...result(shown, base), settling }
    }
  }
}

/** Move the body only as far as the feet can stay planted in this frame. Each leg
 * aims from the original pose, so bending the body back also unwinds the legs. */
export function createFootHold(fit: MannequinFit, initial: MannequinPose, sample: (raw: MannequinPose) => MannequinPose,
  ground: 'floor' | 'none', markers: ReadonlyMap<string, Vector3>, fixedHeight = false) {
  const solveGround = fixedHeight ? 'none' : ground
  const modelAt = preparePosedModel(fit, solveGround)
  const shownAt = fixedHeight && ground === 'floor' ? preparePosedModel(fit, ground) : null
  const initialPose = sample(initial)
  const top = modelAt(initialPose).template.parts.find(({ parent }) => !parent)?.id
  // Express a grounded pose in the fixed frame while solving, then put its height
  // back relative to the floor of the solved pose when previewing and saving.
  const offset = (pose: MannequinPose): number => {
    if (!shownAt || !top) return 0
    const y = (model: PosedModel): number => model.world.get(top)!.elements[13]
    return y(shownAt(pose)) - y(modelAt(pose))
  }
  const toFixed = (pose: MannequinPose, by: number): MannequinPose => {
    if (!by) return pose
    return { ...pose, 'root.y': (pose['root.y'] ?? 0) + by }
  }
  const originOffset = offset(initialPose)
  const origin = toFixed(initialPose, originOffset)
  const feet = [...markers].map(([part, target]) => {
    const point = { part, at: 'tip' as const }
    return { point, target, reach: createMannequinReach(fit, origin, point, solveGround, initial) }
  })
  const template = modelAt(origin).template
  const owns = new Set(feet.flatMap(({ point }) => reachParts(template, point))
    .flatMap(({ id, angles }) => angles.filter(({ name }) => name !== 'spin').map(({ name }) => `${id}.${name}`)))

  return (wanted: MannequinPose, previous: MannequinPose): MannequinPose => {
    const previousPose = sample(previous)
    const previousOffset = offset(previousPose)
    const from = toFixed(previousPose, previousOffset)
    const keys = new Set([...Object.keys(initial), ...Object.keys(wanted), ...Object.keys(previous)])
    // A big pointer jump can require more than one frame to bend a straight knee.
    for (const fraction of [1, 0.5, 0.25, 0.125, 0.0625, 0.03125, 0.015625, 0.0078125, 0]) {
      const kept = { ...wanted }
      for (const key of keys) {
        const baseline = key === 'root.y' ? (previous[key] ?? 0) + previousOffset - originOffset : previous[key] ?? 0
        const value = owns.has(key) ? initial[key] : fraction === 1 ? wanted[key]
          : baseline + ((wanted[key] ?? 0) - baseline) * fraction
        if (value === undefined) delete kept[key]
        else kept[key] = value
      }
      let solved = kept
      for (const { target, reach } of feet) {
        if (!reach) continue
        const base = toFixed(sample(solved), originOffset)
        const pose = reach.hold(target, base, from, fraction > 0).pose
        solved = keptPose(solved, base, pose, Object.keys(pose), null).pose
      }
      if (shownAt) {
        const height = (solved['root.y'] ?? 0) + originOffset - offset(sample(solved))
        if (Math.abs(height) > 1e-9) solved['root.y'] = height
        else if (initial['root.y'] === undefined) delete solved['root.y']
        else solved['root.y'] = 0
      }
      const model = (shownAt ?? modelAt)(sample(solved))
      if (feet.every(({ point, target }) => (reachPosition(model, point)?.distanceTo(target) ?? Infinity) <= TOLERANCE)) return solved
    }
    return previous
  }
}
