/**
 * W233: where the weight of a posed body is. Every part weighs what its shapes hold, all of one density, so the middle
 * and the spread (관성) follow the 모형, its 벤드 and the proportions measured from the character's picture for any body.
 * Lengths are in 키 단위 (the standing 모형 is 1 high). Pure.
 */
import { Vector3, type Matrix4 } from 'three'
import type { MannequinFit, MannequinTemplate } from './mannequin'
import { posedModel, straightPrim, type PartGeometry, type PosedModel, type SolidPrim } from './mannequinModel'
import { bendPoint } from './partCurl'
import type { PoseSize } from './motionPlan'

export interface Weight { at: Vector3; mass: number }

export interface BodyMass {
  points: Weight[]
  mass: number
  middle: Vector3
}

/** Slices along a shape: enough for a part bent into a half circle. */
const SLICES = 8

/** Points standing for a shape's volume; a slice's four points keep its own spread. */
function shapeWeights(prim: SolidPrim): Weight[] {
  switch (prim.kind) {
    case 'box': {
      const { center, half } = prim
      const long = half.x >= half.y && half.x >= half.z ? 'x' : half.y >= half.z ? 'y' : 'z'
      const [a, b] = (['x', 'y', 'z'] as const).filter((axis) => axis !== long)
      const mass = 8 * half.x * half.y * half.z / (SLICES * 4)
      return Array.from({ length: SLICES }, (_, i) => (i + 0.5) / SLICES * 2 - 1).flatMap((s) => [-1, 1].flatMap((p) => [-1, 1].map((q) => {
        const at = center.clone()
        at[long] += s * half[long]
        at[a] += p * half[a] / Math.sqrt(3)
        at[b] += q * half[b] / Math.sqrt(3)
        return { at, mass }
      })))
    }
    case 'flat': {
      const [first, ...rest] = prim.points
      return rest.slice(1).flatMap((p, i) => {
        const [q, r] = [rest[i], p]
        const mass = q.clone().sub(first).cross(r.clone().sub(first)).length() / 2 * prim.thick / 3
        return [[first, q], [q, r], [r, first]].map(([a, b]) => ({ at: a.clone().add(b).divideScalar(2), mass }))
      })
    }
    default: {
      const [a, b, round] = prim.kind === 'sphere' ? [prim.center, prim.center, true] : [prim.a, prim.b, prim.kind === 'capsule']
      const line = b.clone().sub(a)
      const length = line.length()
      const along = length > 1e-9 ? line.divideScalar(length) : new Vector3(0, 1, 0)
      const u = (Math.abs(along.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0)).cross(along).normalize()
      const w = along.clone().cross(u)
      const cap = round ? prim.r : 0
      const step = (length + 2 * cap) / SLICES
      return Array.from({ length: SLICES }, (_, i) => -cap + (i + 0.5) * step).flatMap((s) => {
        const past = Math.max(0, -s, s - length)
        const r2 = prim.r * prim.r - past * past
        const at = a.clone().addScaledVector(along, s)
        const off = Math.sqrt(r2 / 2)
        return [u, w].flatMap((way) => [-1, 1].map((k) => ({ at: at.clone().addScaledVector(way, k * off), mass: Math.PI * r2 * step / 4 })))
      })
    }
  }
}

function partWeights(part: PartGeometry): Weight[] {
  return part.prims.filter(({ mark }) => !mark).flatMap((prim) => shapeWeights(straightPrim(prim)))
    .map(({ at, mass }) => ({ at: part.bend ? bendPoint(part.bend, at) : at, mass }))
}

/** Points on a shape's outside that its lowest point is among, and the radius round them. */
function edgePoints(part: PartGeometry): { at: Vector3; r: number }[] {
  return part.prims.flatMap((prim): { at: Vector3; r: number }[] => {
    switch (prim.kind) {
      case 'mesh': return prim.points.map((at) => ({ at, r: 0 }))
      case 'sphere': return [{ at: prim.center, r: prim.r }]
      case 'capsule': case 'cylinder': return [{ at: prim.a, r: prim.r }, { at: prim.b, r: prim.r }]
      case 'flat': return [1, -1].flatMap((k) => prim.points.map((p) => ({ at: p.clone().addScaledVector(prim.normal, k * prim.thick / 2), r: 0 })))
      case 'box': return [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => ({ at: prim.center.clone().add(prim.half.clone().multiply(new Vector3(x, y, z))), r: 0 }))))
    }
  })
}

export interface BodyPoints {
  weights: Weight[]
  /** Each part's outside, each point's lowest height already less its radius. */
  edges: { part: string; at: Vector3; low: number }[]
}

type Put = (part: string, at: Vector3) => Vector3

/** The limb a part belongs to (its top part), or null for the trunk, neck and head. */
function limbTop(template: MannequinTemplate, id: string): string | null {
  const def = new Map(template.parts.map((part) => [part.id, part]))
  let top = def.get(id)
  if (!top?.side) return null
  while (top.parent && def.get(top.parent)?.side === top.side) top = def.get(top.parent)!
  return top.id
}

const jointOf = (world: Map<string, Matrix4>, id: string): Vector3 => new Vector3().setFromMatrixPosition(world.get(id)!)

/**
 * The 모형 with its parts at the sizes measured from the picture, as the pose sheet and the game draw it (`placed` in
 * `poseSheet.ts`), in space instead of on the screen. The head is handled apart: the picture gives it a box of its own.
 */
function measuredPut(fit: MannequinFit, size: PoseSize, model: PosedModel): Put {
  const { template } = model
  const tops = new Map(template.parts.map(({ id }) => [id, limbTop(template, id)]))
  const legs = [...new Set(template.contacts.map((id) => tops.get(id)!))]
  const hips = (at: Map<string, Matrix4>): Vector3 => legs.reduce((sum, id) => sum.add(jointOf(at, id)), new Vector3()).divideScalar(legs.length)
  const [home, hip] = [hips(posedModel(fit).world), hips(model.world)]
  const to = home.clone().addScaledVector(hip.clone().sub(home), size.leg)
  to.y = size.hip / fit.scale + (hip.y - home.y) * size.leg
  const about = (from: Vector3, k: number, on: Vector3) => (p: Vector3): Vector3 => on.clone().addScaledVector(p.clone().sub(from), k)
  return (part, at) => {
    const top = tops.get(part)
    if (top && legs.includes(top)) return about(hip, size.leg, to)(at)
    if (top) {
      const joint = jointOf(model.world, top)
      const on = about(hip, size.body, to)(joint)
      on.y = to.y + (joint.y - hip.y) * size.shoulder
      return about(joint, size.arm, on)(at)
    }
    if (part === 'head') {
      const joint = jointOf(model.world, 'head')
      return about(joint, size.body, about(hip, size.shoulder, to)(joint))(at)
    }
    return about(hip, size.body, to)(at)
  }
}

/** The head as the picture has it: a rounded box of its own width and height on the neck. */
function measuredHead(fit: MannequinFit, size: PoseSize, model: PosedModel, put: Put): BodyPoints {
  const { width, height, x, bottom } = size.head
  const k = 1 / fit.scale
  const turn = model.world.get('head')!
  const joint = put('head', jointOf(model.world, 'head'))
  const place = (p: Vector3): Vector3 => {
    const length = p.length()
    return joint.clone().addScaledVector(p.clone().transformDirection(turn), length)
  }
  const center = new Vector3(0, (height / 2 - bottom) * k, x * k)
  const half = new Vector3(width / 2, height / 2, width / 2).multiplyScalar(k)
  const box: SolidPrim = { kind: 'box', center, half, mark: false }
  return {
    // A box with its corners rounded off (a⁴ + b⁴ ≤ 1 across) holds about this share of it.
    weights: shapeWeights(box).map(({ at, mass }) => ({ at: place(at), mass: mass * 0.85 })),
    edges: edgePoints({ id: 'head', joint: new Vector3(), tip: new Vector3(), prims: [{ ...box, half: half.clone().multiplyScalar(0.85) }] })
      .map(({ at }) => { const p = place(at); return { part: 'head', at: p, low: p.y } })
  }
}

/** Prepared per 모형: the same parts are posed for every cut. */
const straightWeights = new WeakMap<PartGeometry, Weight[]>()
const weightsOf = (part: PartGeometry): Weight[] => {
  const known = straightWeights.get(part)
  if (known) return known
  const made = partWeights(part)
  straightWeights.set(part, made)
  return made
}

export function bodyPoints(fit: MannequinFit, model: PosedModel, size?: PoseSize): BodyPoints {
  const put: Put = size ? measuredPut(fit, size, model) : (_, at) => at
  const scale = (id: string): number => {
    if (!size) return 1
    const top = limbTop(model.template, id)
    return (top ? model.template.contacts.some((contact) => limbTop(model.template, contact) === top) ? size.leg : size.arm : size.body) ** 3
  }
  const out: BodyPoints = size && model.world.has('head') ? measuredHead(fit, size, model, put) : { weights: [], edges: [] }
  for (const part of model.parts) {
    if (size && part.id === 'head') continue
    const world = model.world.get(part.id)
    if (!world) continue
    const k = scale(part.id)
    for (const { at, mass } of weightsOf(part)) out.weights.push({ at: put(part.id, at.clone().applyMatrix4(world)), mass: mass * k })
    for (const { at, r } of edgePoints(part)) {
      const p = put(part.id, at.clone().applyMatrix4(world))
      out.edges.push({ part: part.id, at: p, low: p.y - r * Math.cbrt(k) })
    }
  }
  return out
}

export function massOf(points: Weight[]): BodyMass {
  const mass = points.reduce((sum, point) => sum + point.mass, 0)
  const middle = points.reduce((sum, point) => sum.addScaledVector(point.at, point.mass / mass), new Vector3())
  return { points, mass, middle }
}

/** How far the weight is spread round the middle across `axis` (키², 관성 ÷ 무게). */
export function spreadAbout({ points, mass, middle }: BodyMass, axis: 'x' | 'y' | 'z'): number {
  const [a, b] = (['x', 'y', 'z'] as const).filter((other) => other !== axis)
  return points.reduce((sum, { at, mass: m }) => sum + m * ((at[a] - middle[a]) ** 2 + (at[b] - middle[b]) ** 2), 0) / mass
}

/** How far (°) the body as a whole turned about `axis` from one cut to the next: the turn that best lays one on the other. */
export function turnedAbout(from: BodyMass, to: BodyMass, axis: 'x' | 'y' | 'z'): number {
  const [a, b] = ({ x: ['y', 'z'], y: ['z', 'x'], z: ['x', 'y'] } as const)[axis]
  let [cross, dot] = [0, 0]
  from.points.forEach(({ at, mass }, i) => {
    const next = to.points[i].at
    const [p, q, r, s] = [at[a] - from.middle[a], at[b] - from.middle[b], next[a] - to.middle[a], next[b] - to.middle[b]]
    cross += mass * (p * s - q * r)
    dot += mass * (p * r + q * s)
  })
  return Math.atan2(cross, dot) * 180 / Math.PI
}
