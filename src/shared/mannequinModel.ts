/**
 * M10a: the mannequin built from a fit and a pose, and its orthographic projection (관절 칸, 부위 마스크, 가이드).
 * Pure three.js math, no WebGL: the main process, tests and the editor get the same cells for the same input.
 */
import { Box3, Matrix4, Vector3 } from 'three'
import { bodyPlanFor } from './bodyPlan'
import { bendFrame, bendOf, bendPoint, bendPrim, type PartBend } from './partCurl'
import { BODY_GEOMETRIES, resolvePose, rootAngles, type AngleDef, type Expr, type MannequinFit, type MannequinPose, type MannequinTemplate, type PartDef, type ShapeSpec, type Vec3Expr } from './mannequin'

/** A half-space `n · p <= d` (a 납작 모양's faces). */
export interface Plane {
  n: Vector3
  d: number
}

export type SolidPrim =
  | { kind: 'box'; center: Vector3; half: Vector3; mark: boolean }
  | { kind: 'capsule'; a: Vector3; b: Vector3; r: number; mark: boolean }
  | { kind: 'sphere'; center: Vector3; r: number; mark: boolean }
  /** M11b 원통: flat caps at a and b. */
  | { kind: 'cylinder'; a: Vector3; b: Vector3; r: number; mark: boolean }
  /** M11b 납작 모양: a convex polygon `points` grown `thick` across its face; `planes` bound it. */
  | { kind: 'flat'; points: Vector3[]; thick: number; normal: Vector3; planes: Plane[]; mark: boolean }

/** W232: a shape of a curled part. `bands` are its slices along the part, each in a ball for a quick miss. */
export interface MeshPrim {
  kind: 'mesh'
  points: Vector3[]
  bands: { center: Vector3; r: number; faces: [number, number, number][] }[]
  /** The straight shape and the arc it was made from. */
  from: SolidPrim
  bend: PartBend
  mark: boolean
}

export type Prim = SolidPrim | MeshPrim
/** The shape before it was curled. */
export const straightPrim = (prim: Prim): SolidPrim => prim.kind === 'mesh' ? prim.from : prim

export interface PartGeometry {
  id: string
  /** The joint in the parent's frame (the root's frame for a part without a parent). */
  joint: Vector3
  /** In the part's own frame, joint at the origin. */
  prims: Prim[]
  /** The far end in the part's own frame (hand tip, head top), for joint dots. */
  tip: Vector3
  /** W232: how the pose curls the part; `prims` and `tip` are already bent, `joint` never is. */
  bend?: PartBend
}

/** A part as the plan sizes it, before any pose. */
export interface StraightPart extends PartGeometry {
  prims: SolidPrim[]
}

const v = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z)
const box = (center: Vector3, size: Vector3, mark = false): SolidPrim => ({ kind: 'box', center, half: size.clone().multiplyScalar(0.5), mark })
const capsule = (a: Vector3, b: Vector3, r: number): SolidPrim => ({ kind: 'capsule', a, b, r, mark: false })

type RawPart = Omit<StraightPart, 'id'>

function humanoidRaw(b: Record<string, number>): Record<string, RawPart> {
  const { head, shoulder, torso, arm, leg, limb, depth } = b
  const pelvisH = 0.06
  const neckL = 0.04
  const legUp = leg * 0.48, legLo = leg * 0.44, footH = leg * 0.08, footL = 0.12
  const armUp = arm * 0.45, armLo = arm * 0.4, handL = arm * 0.15
  const out: Record<string, RawPart> = {
    pelvis: { joint: v(0, leg, 0), prims: [box(v(0, pelvisH / 2, 0), v(shoulder * 0.8, pelvisH, depth))], tip: v(0, pelvisH, 0) },
    torso: { joint: v(0, pelvisH, 0), prims: [box(v(0, torso / 2, 0), v(shoulder, torso, depth))], tip: v(0, torso, 0) },
    neck: { joint: v(0, torso, 0), prims: [capsule(v(0, 0, 0), v(0, neckL, 0), limb * 0.6)], tip: v(0, neckL, 0) },
    head: {
      joint: v(0, neckL, 0),
      prims: [box(v(0, head / 2, head * 0.05), v(head * 0.8, head, head * 0.85)), box(v(0, head * 0.6, head * 0.47), v(head * 0.6, head * 0.12, head * 0.06), true)],
      tip: v(0, head, 0)
    }
  }
  for (const [side, s] of [['l', 1], ['r', -1]] as const) {
    out[`arm_${side}_up`] = { joint: v(s * (shoulder / 2 + limb / 2), torso - limb * 0.6, 0), prims: [capsule(v(0, 0, 0), v(0, -armUp, 0), limb / 2)], tip: v(0, -armUp, 0) }
    out[`arm_${side}_lo`] = { joint: v(0, -armUp, 0), prims: [capsule(v(0, 0, 0), v(0, -armLo, 0), limb * 0.45)], tip: v(0, -armLo, 0) }
    out[`hand_${side}`] = {
      joint: v(0, -armLo, 0),
      prims: [box(v(0, -handL / 2, 0), v(limb * 0.9, handL, limb * 1.1)), box(v(0, -handL * 0.4, limb * 0.6), v(limb * 0.4, handL * 0.4, limb * 0.4), true)],
      tip: v(0, -handL, 0)
    }
    out[`leg_${side}_up`] = { joint: v(s * shoulder * 0.22, 0, 0), prims: [capsule(v(0, 0, 0), v(0, -legUp, 0), limb / 2)], tip: v(0, -legUp, 0) }
    out[`leg_${side}_lo`] = { joint: v(0, -legUp, 0), prims: [capsule(v(0, 0, 0), v(0, -legLo, 0), limb * 0.45)], tip: v(0, -legLo, 0) }
    out[`foot_${side}`] = {
      joint: v(0, -legLo, 0),
      prims: [box(v(0, -footH / 2, footL * 0.25), v(limb * 1.1, footH, footL)), box(v(0, -footH * 0.6, footL * 0.85), v(limb * 0.7, footH * 0.6, footL * 0.2), true)],
      tip: v(0, -footH, footL * 0.75)
    }
  }
  return out
}

function quadrupedRaw(b: Record<string, number>): Record<string, RawPart> {
  const { body, leg, neck, head, muzzle, tail, depth } = b
  const neckDir = v(0, 0.75, 0.66).normalize()
  const tailDir = v(0, 0.25, -0.97).normalize()
  const seg = tail / 3
  const out: Record<string, RawPart> = {
    spine: { joint: v(0, leg + depth / 2, 0), prims: [box(v(0, 0, -body / 4), v(depth * 0.9, depth, body / 2))], tip: v(0, 0, -body / 2) },
    chest: { joint: v(0, 0, 0), prims: [box(v(0, 0, body / 4), v(depth, depth * 1.05, body / 2))], tip: v(0, 0, body / 2) },
    neck: { joint: v(0, depth * 0.25, body / 2 - depth * 0.1), prims: [capsule(v(0, 0, 0), neckDir.clone().multiplyScalar(neck), depth * 0.22)], tip: neckDir.clone().multiplyScalar(neck) },
    head: {
      joint: neckDir.clone().multiplyScalar(neck),
      prims: [box(v(0, head * 0.2, head * 0.1), v(head * 0.8, head * 0.75, head * 0.9)), box(v(0, head * 0.35, head * 0.57), v(head * 0.6, head * 0.1, head * 0.05), true)],
      tip: v(0, head * 0.575, 0)
    },
    muzzle: { joint: v(0, head * 0.05, head * 0.55), prims: [box(v(0, 0, muzzle / 2), v(head * 0.45, head * 0.35, muzzle))], tip: v(0, 0, muzzle) },
    tail_1: { joint: v(0, depth * 0.3, -body / 2), prims: [capsule(v(0, 0, 0), tailDir.clone().multiplyScalar(seg), depth * 0.12)], tip: tailDir.clone().multiplyScalar(seg) },
    tail_2: { joint: tailDir.clone().multiplyScalar(seg), prims: [capsule(v(0, 0, 0), tailDir.clone().multiplyScalar(seg), depth * 0.1)], tip: tailDir.clone().multiplyScalar(seg) },
    tail_3: { joint: tailDir.clone().multiplyScalar(seg), prims: [capsule(v(0, 0, 0), tailDir.clone().multiplyScalar(seg), depth * 0.08)], tip: tailDir.clone().multiplyScalar(seg) }
  }
  const legPart = (up: number, lo: number, foot: number) => [leg * up, leg * lo, leg * foot]
  for (const [side, s] of [['l', 1], ['r', -1]] as const) {
    const [fu, fl, ff] = legPart(0.45, 0.42, 0.13)
    out[`fl_${side}_up`] = { joint: v(s * depth * 0.32, -depth / 2, body * 0.36), prims: [capsule(v(0, 0, 0), v(0, -fu, 0), depth * 0.14)], tip: v(0, -fu, 0) }
    out[`fl_${side}_lo`] = { joint: v(0, -fu, 0), prims: [capsule(v(0, 0, 0), v(0, -fl, 0), depth * 0.11)], tip: v(0, -fl, 0) }
    out[`fl_${side}_foot`] = {
      joint: v(0, -fl, 0),
      prims: [box(v(0, -ff / 2, ff * 0.35), v(depth * 0.24, ff, ff * 2)), box(v(0, -ff * 0.7, ff * 1.45), v(depth * 0.16, ff * 0.5, ff * 0.25), true)],
      tip: v(0, -ff, ff * 1.3)
    }
    const [hu, hs, hf] = legPart(0.42, 0.4, 0.18)
    out[`hl_${side}_thigh`] = { joint: v(s * depth * 0.3, -depth / 2 + depth * 0.1, -body * 0.38), prims: [capsule(v(0, 0, 0), v(0, -hu - depth * 0.1, 0), depth * 0.16)], tip: v(0, -hu - depth * 0.1, 0) }
    out[`hl_${side}_shin`] = { joint: v(0, -hu - depth * 0.1, 0), prims: [capsule(v(0, 0, 0), v(0, -hs, 0), depth * 0.1)], tip: v(0, -hs, 0) }
    out[`hl_${side}_foot`] = {
      joint: v(0, -hs, 0),
      prims: [capsule(v(0, 0, 0), v(0, -hf + depth * 0.06, 0), depth * 0.08), box(v(0, -hf + depth * 0.03, depth * 0.08), v(depth * 0.22, depth * 0.06, depth * 0.34)), box(v(0, -hf + depth * 0.03, depth * 0.27), v(depth * 0.14, depth * 0.04, depth * 0.06), true)],
      tip: v(0, -hf, depth * 0.24)
    }
  }
  return out
}

/** A 납작 모양 from its corners (any order around, nearly in one plane) and thickness. */
export function flatPrim(points: Vector3[], thick: number, mark = false): SolidPrim {
  const centre = points.reduce((s, p) => s.add(p), new Vector3()).multiplyScalar(1 / points.length)
  // Newell's normal: the face's direction even when the corners are not exactly in one plane.
  const normal = new Vector3()
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length]
    normal.x += (p.y - q.y) * (p.z + q.z)
    normal.y += (p.z - q.z) * (p.x + q.x)
    normal.z += (p.x - q.x) * (p.y + q.y)
  })
  if (normal.lengthSq() < 1e-18) normal.set(0, 1, 0)
  normal.normalize()
  const half = Math.max(thick, 1e-6) / 2
  const planes: Plane[] = [{ n: normal.clone(), d: normal.dot(centre) + half }, { n: normal.clone().negate(), d: -normal.dot(centre) + half }]
  points.forEach((p, i) => {
    const edge = points[(i + 1) % points.length].clone().sub(p)
    const n = edge.clone().cross(normal)
    if (n.lengthSq() < 1e-18) return
    n.normalize()
    if (n.dot(centre.clone().sub(p)) > 0) n.negate()
    planes.push({ n, d: n.dot(p) })
  })
  return { kind: 'flat', points, thick, normal, planes, mark }
}

/** A shape's points through a linear map (scale, mirror, 치수); radii and thickness times `r`. */
function mapPrim(p: SolidPrim, map: (v: Vector3) => Vector3, r: number, half?: (h: Vector3) => Vector3): SolidPrim {
  switch (p.kind) {
    case 'box': return { ...p, center: map(p.center), half: half ? half(p.half) : p.half.clone().multiplyScalar(r) }
    case 'capsule': return { ...p, a: map(p.a), b: map(p.b), r: p.r * r }
    case 'sphere': return { ...p, center: map(p.center), r: p.r * r }
    case 'cylinder': return { ...p, a: map(p.a), b: map(p.b), r: p.r * r }
    case 'flat': return flatPrim(p.points.map(map), p.thick * r, p.mark)
  }
}

function scalePrim(p: SolidPrim, k: number): SolidPrim {
  switch (p.kind) {
    case 'box': return { ...p, center: p.center.clone().multiplyScalar(k), half: p.half.clone().multiplyScalar(k) }
    case 'capsule': return { ...p, a: p.a.clone().multiplyScalar(k), b: p.b.clone().multiplyScalar(k), r: p.r * k }
    case 'sphere': return { ...p, center: p.center.clone().multiplyScalar(k), r: p.r * k }
    default: return mapPrim(p, (q) => q.clone().multiplyScalar(k), k)
  }
}

/** M11b: a 1차식 at these body values (`{ arm: 0.45, '1': 0.02 }` = arm × 0.45 + 0.02). */
export function exprValue(e: Expr, b: Record<string, number>): number {
  if (typeof e === 'number') return e
  let sum = 0
  for (const [id, n] of Object.entries(e)) sum += id === '1' ? n : (b[id] ?? 0) * n
  return sum
}

/** M11b `geometry: 'parts'`: each part's joint, tip and shapes from its sums of body values; right parts mirror x. */
function partsRaw(b: Record<string, number>, template: MannequinTemplate): Record<string, RawPart> {
  const out: Record<string, RawPart> = {}
  for (const def of template.parts) {
    if (!def.build) throw new Error(`${template.label} 몸 틀의 ${def.label}에 모양이 없습니다`)
    const sx = def.side === 'r' ? -1 : 1
    const at = (e: Vec3Expr): Vector3 => v(sx * exprValue(e.x, b), exprValue(e.y, b), exprValue(e.z, b))
    const n = (e: Expr): number => Math.max(0, exprValue(e, b))
    const prim = (s: ShapeSpec): SolidPrim => {
      switch (s.kind) {
        case 'box': {
          const size = at(s.size)
          return box(at(s.center), v(Math.abs(size.x), Math.abs(size.y), Math.abs(size.z)), s.mark === true)
        }
        case 'capsule': return capsule(at(s.a), at(s.b), n(s.r))
        case 'sphere': return { kind: 'sphere', center: at(s.center), r: n(s.r), mark: s.mark === true }
        case 'cylinder': return { kind: 'cylinder', a: at(s.a), b: at(s.b), r: n(s.r), mark: s.mark === true }
        case 'flat': return flatPrim(s.points.map(at), n(s.thick), s.mark === true)
      }
    }
    out[def.id] = { joint: at(def.build.joint), tip: at(def.build.tip), prims: def.build.shapes.map(prim) }
  }
  return out
}

/** A plan's `geometry` → the code that sizes its parts. */
const RAW: Record<(typeof BODY_GEOMETRIES)[number], (b: Record<string, number>, template: MannequinTemplate) => Record<string, RawPart>> = { 'humanoid-v1': humanoidRaw, 'quadruped-v1': quadrupedRaw, parts: partsRaw }

/**
 * M11b 치수: a part's own length (along joint → tip) and thickness (across it) times the plan's `size`, and the joints
 * of its children (in its frame) moved with it. Parts without `size` are left exactly as they were.
 */
function sizedParts(template: MannequinTemplate, raw: Record<string, RawPart>): Record<string, RawPart> {
  if (!template.parts.some((def) => def.size)) return raw
  const out: Record<string, RawPart> = { ...raw }
  for (const def of template.parts) {
    if (!def.size || !out[def.id]) continue
    const { length: L, thick: T } = def.size
    const part = out[def.id]
    const d = part.tip.lengthSq() > 1e-12 ? part.tip.clone().normalize() : v(0, -1, 0)
    const map = (p: Vector3): Vector3 => p.clone().multiplyScalar(T).add(d.clone().multiplyScalar((L - T) * p.dot(d)))
    const half = (h: Vector3): Vector3 => v(h.x * (T + (L - T) * d.x * d.x), h.y * (T + (L - T) * d.y * d.y), h.z * (T + (L - T) * d.z * d.z))
    out[def.id] = { joint: part.joint, tip: map(part.tip), prims: part.prims.map((p) => mapPrim(p, map, T, half)) }
    for (const child of template.parts) {
      if (child.parent === def.id && out[child.id]) out[child.id] = { ...out[child.id], joint: map(out[child.id].joint) }
    }
  }
  return out
}

/**
 * M11f: each part's joint, tip and shapes at these body values as the plan's own code sizes them, before 치수 and before
 * the whole body is scaled to height 1 (the numbers a plan written as parts would hold).
 */
export function rawGeometry(template: MannequinTemplate, body: Record<string, number>): Record<string, RawPart> {
  const sized = RAW[template.geometry as (typeof BODY_GEOMETRIES)[number]] as (typeof RAW)[keyof typeof RAW] | undefined
  if (!sized) throw new Error(`${template.label} 몸 틀의 모양 계산 ${template.geometry}를 이 앱이 모릅니다`)
  return sized(body, template)
}

/** The body values with the template's defaults filled in. */
export function bodyValues(template: MannequinTemplate, body: Record<string, number>): Record<string, number> {
  return Object.fromEntries(template.body.map((def) => [def.id, body[def.id] ?? def.value]))
}

/**
 * Parts sized by the body values, then scaled together so the zero pose stands 1 high (다시 맞추기): raising the head
 * makes the head bigger and the rest smaller.
 */
export function templateGeometry(template: MannequinTemplate, body: Record<string, number>): StraightPart[] {
  const parts = unscaledParts(template, body)
  return normalizeParts(parts, restHeight(template, parts))
}

function unscaledParts(template: MannequinTemplate, body: Record<string, number>): StraightPart[] {
  const raw = sizedParts(template, rawGeometry(template, bodyValues(template, body)))
  return template.parts.map((def) => ({ id: def.id, ...raw[def.id] }))
}

export function bodyRestHeight(template: MannequinTemplate, body: Record<string, number>): number {
  return restHeight(template, unscaledParts(template, body))
}

function restHeight(template: MannequinTemplate, parts: PartGeometry[]): number {
  const { min, max } = yRange(parts, worldMatrices(template, parts, {}, {}))
  return max - min
}

function normalizeParts(parts: StraightPart[], height: number): StraightPart[] {
  const k = 1 / height
  return parts.map((p) => ({ id: p.id, joint: p.joint.clone().multiplyScalar(k), prims: p.prims.map((prim) => scalePrim(prim, k)), tip: p.tip.clone().multiplyScalar(k) }))
}

/** The rotation a part's angles make, in its parent's frame: each angle about its axis, in the listed order. */
export function angleMatrix(angles: readonly AngleDef[], side: PartDef['side'], values: (name: string) => number): Matrix4 {
  const m = new Matrix4()
  for (const angle of angles) {
    let deg = angle.sign * values(angle.name)
    // The right side mirrors the left across the body's middle (x → −x): turns about y and z change sign.
    if (side === 'r' && angle.axis !== 'x') deg = -deg
    const rad = (deg * Math.PI) / 180
    const r = angle.axis === 'x' ? new Matrix4().makeRotationX(rad) : angle.axis === 'y' ? new Matrix4().makeRotationY(rad) : new Matrix4().makeRotationZ(rad)
    m.multiply(r)
  }
  return m
}

/** The last arc made of each straight part: a drag or a search asks for the same one many times. */
const lastCurl = new WeakMap<StraightPart, PartGeometry>()

/** W232: the parts with what this pose curls bent into arcs; the same list when nothing is. */
export function curledParts(template: MannequinTemplate, parts: StraightPart[], given: MannequinPose): PartGeometry[] {
  if (!template.parts.some((def) => def.curl)) return parts
  const pose = resolvePose(template, given)
  const bends = new Map(template.parts.map((def) => {
    const part = parts.find((p) => p.id === def.id)
    return [def.id, part ? bendOf(def, part, pose) : null]
  }))
  if (![...bends.values()].some(Boolean)) return parts
  return parts.map((part) => {
    const bend = bends.get(part.id)
    if (!bend) return part
    const last = lastCurl.get(part)
    if (last?.bend && last.bend.turn === bend.turn && last.bend.axis.equals(bend.axis)) return last
    const curled = { ...part, prims: part.prims.map((prim) => bendPrim(bend, prim)), tip: bendPoint(bend, part.tip), bend }
    lastCurl.set(part, curled)
    return curled
  })
}

/** The frame a part's joint hangs from, in its parent's own frame: moved and turned along when the parent is curled. */
function hangFrame(parent: PartGeometry | undefined, part: PartGeometry): Matrix4 {
  return parent?.bend ? bendFrame(parent.bend, part.joint) : new Matrix4()
}

/** `parts` already curled for the pose. */
function worldMatrices(template: MannequinTemplate, parts: PartGeometry[], given: MannequinPose, shifts: MannequinFit['joints']): Map<string, Matrix4> {
  const pose = resolvePose(template, given)
  const value = (key: string): number => pose[key] ?? 0
  const root = new Matrix4().makeTranslation(value('root.x'), 0, value('root.z'))
    .multiply(angleMatrix(rootAngles(), null, (name) => value(`root.${name}`)))
  const out = new Map<string, Matrix4>()
  for (const def of template.parts) {
    const part = parts.find((p) => p.id === def.id)
    if (!part) continue
    const parent = def.parent ? out.get(def.parent) : root
    out.set(def.id, (parent ?? root).clone().multiply(hangFrame(parts.find((p) => p.id === def.parent), part)).multiply(partLocal(def, part, pose, shifts)))
  }
  return out
}

/** Where a part's joint sits in the frame it hangs from (`parentFrame`): the template joint, the pose's own move and the fit's shift. */
export function jointPosition(def: PartDef, part: PartGeometry, pose: MannequinPose, shifts: MannequinFit['joints']): Vector3 {
  const value = (key: string): number => pose[key] ?? 0
  const sideX = def.side === 'r' ? -1 : 1
  const at = part.joint.clone().add(v(sideX * value(`${def.id}.x`), value(`${def.id}.y`), value(`${def.id}.z`)))
  const shift = shifts[def.id]
  return shift ? at.add(v(shift.x, shift.y, shift.z)) : at
}

/** A part's frame in the frame it hangs from. */
export function partLocal(def: PartDef, part: PartGeometry, pose: MannequinPose, shifts: MannequinFit['joints']): Matrix4 {
  const at = jointPosition(def, part, pose, shifts)
  return new Matrix4().makeTranslation(at.x, at.y, at.z).multiply(angleMatrix(def.angles, def.side, (name) => pose[`${def.id}.${name}`] ?? 0))
}

/** The frame a part turns in (its parent's where the part hangs on it, or the root's for a top part), in model coordinates; `null` = the root's own. */
export function parentFrame(fit: MannequinFit, model: PosedModel, pose: MannequinPose, id: string | null): Matrix4 {
  const top = model.template.parts.find((def) => def.parent === null)
  const def = id ? model.template.parts.find((part) => part.id === id) : top
  if (!def || !top) return new Matrix4()
  const part = model.parts.find((p) => p.id === def.id)
  if (def.parent) {
    const parent = model.world.get(def.parent)?.clone() ?? new Matrix4()
    return part ? parent.multiply(hangFrame(model.parts.find((p) => p.id === def.parent), part)) : parent
  }
  // A top part's parent is the root: its world without its own local frame.
  const world = model.world.get(def.id)
  if (!part || !world) return new Matrix4()
  return world.clone().multiply(partLocal(def, part, resolvePose(model.template, pose), fit.joints).invert())
}

/** Points that bound a primitive (box corners, capsule and sphere ends ± radius along each axis). */
function primPoints(p: Prim, m: Matrix4): { points: Vector3[]; r: number } {
  switch (p.kind) {
    case 'box': {
      const points: Vector3[] = []
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) points.push(v(p.center.x + sx * p.half.x, p.center.y + sy * p.half.y, p.center.z + sz * p.half.z).applyMatrix4(m))
      return { points, r: 0 }
    }
    case 'capsule': case 'cylinder': return { points: [p.a.clone().applyMatrix4(m), p.b.clone().applyMatrix4(m)], r: p.r }
    case 'sphere': return { points: [p.center.clone().applyMatrix4(m)], r: p.r }
    case 'flat': {
      const across = p.normal.clone().multiplyScalar(p.thick / 2)
      return { points: p.points.flatMap((q) => [q.clone().add(across).applyMatrix4(m), q.clone().sub(across).applyMatrix4(m)]), r: 0 }
    }
    case 'mesh': return { points: p.points.map((q) => q.clone().applyMatrix4(m)), r: 0 }
  }
}

function yRange(parts: PartGeometry[], world: Map<string, Matrix4>): { min: number; max: number } {
  let min = Infinity
  let max = -Infinity
  for (const part of parts) {
    const m = world.get(part.id)
    if (!m) continue
    for (const prim of part.prims) {
      const { points, r } = primPoints(prim, m)
      for (const p of points) {
        min = Math.min(min, p.y - r)
        max = Math.max(max, p.y + r)
      }
    }
  }
  return { min, max }
}

/** The lowest point of one part in model coordinates (y), or null for a part not in the model. */
export function partLowest(model: PosedModel, id: string): number | null {
  const part = model.parts.find((p) => p.id === id)
  const m = model.world.get(id)
  if (!part || !m) return null
  return yRange([part], model.world).min
}

export interface PosedModel {
  template: MannequinTemplate
  parts: PartGeometry[]
  /** Part id → its frame in model coordinates, standing on the floor (lowest point at y = root.y). */
  world: Map<string, Matrix4>
}

/** The model in `pose` (the fit's rest pose when omitted), lifted so its lowest point is `root.y` above the floor. */
export function posedModel(fit: MannequinFit, pose: MannequinPose = fit.rest, ground: 'floor' | 'none' = 'floor'): PosedModel {
  return preparePosedModel(fit, ground)(pose)
}

/** Keep the original scale and floor while previewing a change to one part. */
export function previewResizedModel(base: MannequinTemplate, edited: MannequinTemplate, fit: MannequinFit, pose: MannequinPose): PosedModel {
  const original = unscaledParts(base, fit.body)
  const height = restHeight(base, original)
  const baseline = normalizeParts(original, height)
  const parts = normalizeParts(unscaledParts(edited, fit.body), height)
  const supports = baseline.filter(({ id }) => base.contactWays?.[id])
  const curled = curledParts(base, baseline, pose)
  const before = worldMatrices(base, curled, pose, fit.joints)
  const floor = yRange(supports.length ? curled.filter(({ id }) => base.contactWays?.[id]) : curled, before).min
  return modelAtPose(fit, edited, parts, pose, 'floor', floor)
}

/** Reuses the fit's geometry while evaluating many poses during a single drag. */
export function preparePosedModel(fit: MannequinFit, ground: 'floor' | 'none' = 'floor'): (pose: MannequinPose) => PosedModel {
  const template = bodyPlanFor(fit)
  const parts = templateGeometry(template, fit.body)
  return (pose) => modelAtPose(fit, template, parts, pose, ground)
}

function modelAtPose(fit: MannequinFit, template: MannequinTemplate, straight: StraightPart[], pose: MannequinPose, ground: 'floor' | 'none', floor?: number): PosedModel {
  const parts = curledParts(template, straight, pose)
  const world = worldMatrices(template, parts, pose, fit.joints)
  // An airborne cut keeps the registration pose's origin. Its own low point is free to move.
  const registered = ground === 'none' && pose !== fit.rest
  const from = registered ? curledParts(template, straight, fit.rest) : parts
  const base = registered ? worldMatrices(template, from, fit.rest, fit.joints) : world
  const supports = from.filter(({ id }) => template.contactWays?.[id])
  const lift = -(floor ?? yRange(supports.length ? supports : from, base).min) + (pose['root.y'] ?? 0)
  const up = new Matrix4().makeTranslation(0, lift, 0)
  for (const [id, m] of world) {
    const matrix = up.clone().multiply(m)
    if (ground === 'floor' && template.contactWays?.[id] === 'roll') matrix.elements[13] -= pose['root.y'] ?? 0
    world.set(id, matrix)
  }
  return { template, parts, world }
}

/**
 * The frame one angle turns in: the part's joint (or the root) with the angles listed before it applied. That angle
 * turns about this frame's own axis, so a ring here moves that one value and no other.
 */
export function angleFrame(fit: MannequinFit, model: PosedModel, given: MannequinPose, id: string | null, name: string): Matrix4 {
  const pose = resolvePose(model.template, given)
  const values = (key: string) => (angle: string): number => pose[`${key}.${angle}`] ?? 0
  if (!id) {
    const angles = rootAngles()
    const world = parentFrame(fit, model, pose, null)
    const base = world.clone().multiply(angleMatrix(angles, null, values('root')).invert())
    const i = Math.max(0, angles.findIndex((a) => a.name === name))
    return base.multiply(angleMatrix(angles.slice(0, i), null, values('root')))
  }
  const def = model.template.parts.find((p) => p.id === id)
  const part = model.parts.find((p) => p.id === id)
  if (!def || !part) return new Matrix4()
  const at = jointPosition(def, part, pose, fit.joints)
  const i = Math.max(0, def.angles.findIndex((a) => a.name === name))
  return parentFrame(fit, model, pose, id).multiply(new Matrix4().makeTranslation(at.x, at.y, at.z))
    .multiply(angleMatrix(def.angles.slice(0, i), def.side, values(id)))
}

// ── 투영 ────────────────────────────────────────────────────

export interface Camera {
  /** Toward the camera. */
  d: Vector3
  /** Screen right. */
  r: Vector3
  /** Screen up. */
  u: Vector3
}

/** M9 convention: azimuth 0 looks at the front (+Z), 90 at the left side (`w`), 270 at the right side (`e`). */
export function cameraFor(view: MannequinFit['view']): Camera {
  const az = (view.azimuth * Math.PI) / 180
  const el = (view.elevation * Math.PI) / 180
  const d = v(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el))
  const r = v(Math.cos(az), 0, -Math.sin(az))
  const u = d.clone().cross(r)
  return { d, r, u }
}

export interface ScreenPoint {
  x: number
  y: number
  /** Toward the camera: larger is nearer. */
  depth: number
}

/** A model point on the canvas, in cell edges (cell (i, j) covers i…i+1, j…j+1). */
export function toScreen(fit: Pick<MannequinFit, 'scale' | 'ground'>, camera: Camera, p: Vector3): ScreenPoint {
  return { x: fit.ground.x + p.dot(camera.r) * fit.scale, y: fit.ground.y - p.dot(camera.u) * fit.scale, depth: p.dot(camera.d) }
}

export interface JointCell {
  part: string
  label: string
  kind: 'joint' | 'tip'
  x: number
  y: number
}

/** Joints and tips (손끝, 발끝, 정수리) on the canvas, rounded to cells. */
export function projectJoints(fit: MannequinFit, model: PosedModel): JointCell[] {
  const camera = cameraFor(fit.view)
  const out: JointCell[] = []
  for (const def of model.template.parts) {
    const part = model.parts.find((p) => p.id === def.id)
    const m = model.world.get(def.id)
    if (!part || !m) continue
    const joint = toScreen(fit, camera, v(0, 0, 0).applyMatrix4(m))
    out.push({ part: def.id, label: def.label, kind: 'joint', x: Math.floor(joint.x), y: Math.floor(joint.y) })
    const child = model.template.parts.some((p) => p.parent === def.id)
    if (!child) {
      const tip = toScreen(fit, camera, part.tip.clone().applyMatrix4(m))
      out.push({ part: def.id, label: `${def.label} 끝`, kind: 'tip', x: Math.floor(tip.x), y: Math.floor(tip.y) })
    }
  }
  return out
}

/** A world-space box that encloses all of the posed body, independent of the view. */
export function posedBounds(model: PosedModel): Box3 {
  const bounds = new Box3()
  const extent = new Vector3()
  for (const part of model.parts) {
    const world = model.world.get(part.id)
    if (!world) continue
    for (const prim of part.prims) {
      const { points, r } = primPoints(prim, world)
      extent.setScalar(r)
      for (const point of points) {
        bounds.expandByPoint(point.clone().sub(extent))
        bounds.expandByPoint(point.clone().add(extent))
      }
    }
  }
  return bounds
}

/** The model's screen box in cell edges for a camera, at the fit's scale and ground. */
export function screenBounds(fit: MannequinFit, model: PosedModel): { left: number; top: number; right: number; bottom: number } {
  const camera = cameraFor(fit.view)
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const part of model.parts) {
    const m = model.world.get(part.id)
    if (!m) continue
    for (const prim of part.prims) {
      const { points, r } = primPoints(prim, m)
      for (const p of points) {
        const s = toScreen(fit, camera, p)
        const rr = r * fit.scale
        left = Math.min(left, s.x - rr)
        right = Math.max(right, s.x + rr)
        top = Math.min(top, s.y - rr)
        bottom = Math.max(bottom, s.y + rr)
      }
    }
  }
  return { left, top, right, bottom }
}

/**
 * Scale and ground that put the rest pose over the picture's opaque box (cells left…right, top…bottom inclusive):
 * the same height, the bottom on the picture's bottom edge, centred across.
 */
export function fitToBox(fit: MannequinFit, box: { left: number; top: number; right: number; bottom: number }): Pick<MannequinFit, 'scale' | 'ground'> {
  const unit = { ...fit, scale: 1, ground: { x: 0, y: 0 } }
  const b = screenBounds(unit, posedModel(unit))
  const scale = (box.bottom - box.top + 1) / (b.bottom - b.top)
  const ground = { x: (box.left + box.right + 1) / 2 - ((b.left + b.right) / 2) * scale, y: box.bottom + 1 - b.bottom * scale }
  const round = (n: number): number => Math.round(n * 1000) / 1000
  return { scale: round(scale), ground: { x: round(ground.x), y: round(ground.y) } }
}

/** M11b: like `fitToBox`, but a long body (물고기, 탈것) is made smaller until it fits across the box too. */
export function fitWithin(fit: MannequinFit, box: { left: number; top: number; right: number; bottom: number }): Pick<MannequinFit, 'scale' | 'ground'> {
  const tall = { ...fit, ...fitToBox(fit, box) }
  const b = screenBounds(tall, posedModel(tall))
  const k = (box.right - box.left + 1) / (b.right - b.left)
  if (k >= 1) return tall
  return fitToBox(fit, { ...box, top: box.bottom - Math.max(1, Math.floor((box.bottom - box.top + 1) * k)) + 1 })
}

// ── 마스크 ──────────────────────────────────────────────────

export interface PartMask {
  width: number
  height: number
  /** Part ids in template order; `cells` holds index + 1, 0 = empty. */
  parts: string[]
  cells: Uint8Array
  /** 1 where the front marker (눈 띠, 손발 앞) shows. */
  marks: Uint8Array
}

/** Nearest hit of the ray o + t·dir (t ≥ 0) with a primitive in its own frame, or Infinity. */
function hit(p: Prim, o: Vector3, dir: Vector3): number {
  switch (p.kind) {
    case 'box': {
      let near = -Infinity, far = Infinity
      for (const axis of ['x', 'y', 'z'] as const) {
        const lo = p.center[axis] - p.half[axis], hi = p.center[axis] + p.half[axis]
        if (Math.abs(dir[axis]) < 1e-12) {
          if (o[axis] < lo || o[axis] > hi) return Infinity
          continue
        }
        let t1 = (lo - o[axis]) / dir[axis], t2 = (hi - o[axis]) / dir[axis]
        if (t1 > t2) [t1, t2] = [t2, t1]
        near = Math.max(near, t1)
        far = Math.min(far, t2)
        if (near > far) return Infinity
      }
      return far < 0 ? Infinity : Math.max(near, 0)
    }
    case 'sphere': return sphereHit(p.center, p.r, o, dir)
    case 'capsule': {
      // Inigo Quilez's capsule intersection.
      const ba = p.b.clone().sub(p.a), oa = o.clone().sub(p.a)
      const baba = ba.dot(ba), bard = ba.dot(dir), baoa = ba.dot(oa), rdoa = dir.dot(oa), oaoa = oa.dot(oa)
      const qa = baba - bard * bard, qb = baba * rdoa - baoa * bard, qc = baba * oaoa - baoa * baoa - p.r * p.r * baba
      const h = qb * qb - qa * qc
      if (h >= 0 && qa > 1e-12) {
        const t = (-qb - Math.sqrt(h)) / qa
        const y = baoa + t * bard
        if (y > 0 && y < baba && t >= 0) return t
      }
      return Math.min(sphereHit(p.a, p.r, o, dir), sphereHit(p.b, p.r, o, dir))
    }
    case 'cylinder': return cylinderHit(p.a, p.b, p.r, o, dir)
    case 'flat': return planesHit(p.planes, o, dir)
    case 'mesh': return meshHit(p, o, dir)
  }
}

/** Nearest hit of a ray with a curled shape's faces, from either side. */
function meshHit({ points, bands }: MeshPrim, o: Vector3, dir: Vector3): number {
  let best = Infinity
  for (const { center, r, faces } of bands) {
    const [cx, cy, cz] = [center.x - o.x, center.y - o.y, center.z - o.z]
    const along = cx * dir.x + cy * dir.y + cz * dir.z
    if (cx * cx + cy * cy + cz * cz - along * along > r * r || along + r < 0) continue
    for (const [i, j, k] of faces) best = Math.min(best, faceHit(points[i], points[j], points[k], o, dir))
  }
  return best
}

/** Möller–Trumbore in plain numbers: this runs for every cell and face. */
function faceHit(a: Vector3, b: Vector3, c: Vector3, o: Vector3, dir: Vector3): number {
  const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z
  const wx = c.x - a.x, wy = c.y - a.y, wz = c.z - a.z
  const px = dir.y * wz - dir.z * wy, py = dir.z * wx - dir.x * wz, pz = dir.x * wy - dir.y * wx
  const det = ux * px + uy * py + uz * pz
  if (Math.abs(det) < 1e-16) return Infinity
  const tx = o.x - a.x, ty = o.y - a.y, tz = o.z - a.z
  const u = (tx * px + ty * py + tz * pz) / det
  // A little past the edges, so no ray slips between two faces.
  if (u < -1e-7 || u > 1 + 1e-7) return Infinity
  const qx = ty * uz - tz * uy, qy = tz * ux - tx * uz, qz = tx * uy - ty * ux
  const w = (dir.x * qx + dir.y * qy + dir.z * qz) / det
  if (w < -1e-7 || u + w > 1 + 1e-7) return Infinity
  const t = (wx * qx + wy * qy + wz * qz) / det
  return t >= 0 ? t : Infinity
}

/** Nearest hit of a ray with a capped cylinder (side between the caps, or a cap disc). */
function cylinderHit(a: Vector3, b: Vector3, r: number, o: Vector3, dir: Vector3): number {
  const ba = b.clone().sub(a), oa = o.clone().sub(a)
  const baba = ba.dot(ba)
  if (baba < 1e-18) return Infinity
  const bard = ba.dot(dir), baoa = ba.dot(oa)
  let best = Infinity
  const k2 = baba - bard * bard
  if (k2 > 1e-12) {
    const k1 = baba * oa.dot(dir) - baoa * bard
    const k0 = baba * oa.dot(oa) - baoa * baoa - r * r * baba
    const h = k1 * k1 - k2 * k0
    if (h >= 0) {
      for (const t of [(-k1 - Math.sqrt(h)) / k2, (-k1 + Math.sqrt(h)) / k2]) {
        const y = baoa + t * bard
        if (t >= 0 && y > 0 && y < baba) best = Math.min(best, t)
      }
    }
  }
  if (Math.abs(bard) > 1e-12) {
    for (const c of [a, b]) {
      const t = ba.dot(c.clone().sub(o)) / bard
      if (t >= 0 && o.clone().addScaledVector(dir, t).sub(c).lengthSq() <= r * r) best = Math.min(best, t)
    }
  }
  return best
}

/** Nearest hit of a ray with a convex solid given as half-spaces (the box test made general). */
function planesHit(planes: readonly Plane[], o: Vector3, dir: Vector3): number {
  let near = -Infinity, far = Infinity
  for (const { n, d } of planes) {
    const denom = n.dot(dir)
    const dist = d - n.dot(o)
    if (Math.abs(denom) < 1e-12) {
      if (dist < 0) return Infinity
      continue
    }
    const t = dist / denom
    if (denom > 0) far = Math.min(far, t)
    else near = Math.max(near, t)
    if (near > far) return Infinity
  }
  return far < 0 ? Infinity : Math.max(near, 0)
}

function sphereHit(c: Vector3, r: number, o: Vector3, dir: Vector3): number {
  const oc = o.clone().sub(c)
  const b = oc.dot(dir), cc = oc.dot(oc) - r * r
  const h = b * b - cc
  if (h < 0) return Infinity
  const t = -b - Math.sqrt(h)
  return t >= 0 ? t : -b + Math.sqrt(h) >= 0 ? 0 : Infinity
}

/**
 * W61b: masks already cast, by everything the cast reads (camera, placement, size, each part's frame and shapes).
 * A stage view asks for the same mask several times, and opening the library asks again for every character.
 */
const keptMasks = new Map<string, PartMask>()
/**
 * At most this many cells (two bytes each) and this many masks are kept; the longest unused go first. The count limit
 * also bounds the keys, which grow with the part count, while the editor drags through new poses.
 */
const KEPT_CELLS = 8 * 1024 * 1024
const KEPT_MASKS = 64
let keptCells = 0

/** Which part shows at each cell centre, looking along the camera (no light, no smoothing). */
export function partMask(fit: MannequinFit, model: PosedModel, width: number, height: number): PartMask {
  const key = JSON.stringify([fit.view, fit.scale, fit.ground, width, height, model.template.parts.map((p) => p.id),
    model.parts.map((part) => [part.id, model.world.get(part.id)?.elements ?? null, part.prims.map((prim) => prim.kind === 'mesh' ? [prim.from, prim.bend] : prim)])])
  let kept = keptMasks.get(key)
  if (kept) keptMasks.delete(key)
  else {
    kept = castPartMask(fit, model, width, height)
    // A mask bigger than the whole budget is never kept, so the caller may have it as it is.
    if (kept.cells.length > KEPT_CELLS) return kept
    keptCells += kept.cells.length
  }
  keptMasks.set(key, kept)
  for (const [old, mask] of keptMasks) {
    if (keptCells <= KEPT_CELLS && keptMasks.size <= KEPT_MASKS) break
    keptMasks.delete(old)
    keptCells -= mask.cells.length
  }
  // A copy each time, so a caller that writes into its mask never changes the kept one.
  return { width: kept.width, height: kept.height, parts: [...kept.parts], cells: kept.cells.slice(), marks: kept.marks.slice() }
}

function castPartMask(fit: MannequinFit, model: PosedModel, width: number, height: number): PartMask {
  const camera = cameraFor(fit.view)
  const dir = camera.d.clone().negate()
  const far = 100
  const parts = model.template.parts.map((p) => p.id)
  const shapes = model.parts.flatMap((part, index) => {
    const m = model.world.get(part.id)
    if (!m) return []
    const inv = m.clone().invert()
    const localDir = dir.clone().transformDirection(inv)
    return part.prims.map((prim) => ({ index, prim, inv, localDir }))
  })
  const cells = new Uint8Array(width * height)
  const marks = new Uint8Array(width * height)
  // Only the cells the shapes can reach: a big character's one limb is a small part of its canvas.
  const reach = screenBounds(fit, model)
  const [x0, x1] = [Math.max(0, Math.floor(reach.left) - 1), Math.min(width, Math.ceil(reach.right) + 1)]
  const [y0, y1] = [Math.max(0, Math.floor(reach.top) - 1), Math.min(height, Math.ceil(reach.bottom) + 1)]
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const sx = (x + 0.5 - fit.ground.x) / fit.scale
      const sy = (fit.ground.y - (y + 0.5)) / fit.scale
      const origin = camera.r.clone().multiplyScalar(sx).add(camera.u.clone().multiplyScalar(sy)).add(camera.d.clone().multiplyScalar(far))
      let best = Infinity
      for (const s of shapes) {
        const t = hit(s.prim, origin.clone().applyMatrix4(s.inv), s.localDir)
        if (t < best - 1e-9) {
          best = t
          cells[y * width + x] = s.index + 1
          marks[y * width + x] = s.prim.mark ? 1 : 0
        }
      }
    }
  }
  return { width, height, parts, cells, marks }
}

/**
 * M10c: each part drawn alone (부위마다 따로 찍은 실루엣), cell centres it covers whatever lies in front of it, by
 * part id. 06 fills the hidden cells of a part within its silhouette.
 */
export function partSilhouettes(fit: MannequinFit, model: PosedModel, width: number, height: number): Map<string, Uint8Array> {
  const depth = surfaceDepth(fit, model, width)
  const out = new Map<string, Uint8Array>()
  for (const part of model.parts) {
    if (!model.world.has(part.id)) continue
    const cells = new Uint8Array(width * height)
    for (let j = 0; j < cells.length; j++) if (Number.isFinite(depth(part.id, j))) cells[j] = 1
    out.set(part.id, cells)
  }
  return out
}

/** Bottom raster row of one part, before occlusion or canvas clipping. */
export function partSilhouetteBottom(fit: MannequinFit, model: PosedModel, id: string): number | undefined {
  const isolated = { ...model, parts: model.parts.filter(part => part.id === id) }
  const bounds = screenBounds(fit, isolated)
  const left = Math.ceil(bounds.left - 0.5)
  const top = Math.ceil(bounds.top - 0.5)
  const right = Math.floor(bounds.right - 0.5)
  const bottom = Math.floor(bounds.bottom - 0.5)
  if (left > right || top > bottom) return
  const width = right - left + 1
  const depth = surfaceDepth({ ...fit, ground: { x: fit.ground.x - left, y: fit.ground.y - top } }, isolated, width)
  for (let y = bottom; y >= top; y--) {
    for (let x = 0; x < width; x++) {
      if (Number.isFinite(depth(id, (y - top) * width + x))) return y
    }
  }
}

/** Distance along the mask ray to a specific part, even behind another surface. */
export function surfaceDepth(fit: MannequinFit, model: PosedModel, width: number) {
  const camera = cameraFor(fit.view)
  const parts = new Map(model.parts.flatMap(({ id, prims }) => {
    const world = model.world.get(id)
    if (!world) return []
    const inv = world.clone().invert()
    const ray = camera.d.clone().negate().transformDirection(inv)
    return [[id, { inv, ray, prims }] as const]
  }))
  return (id: string, j: number) => {
    const part = parts.get(id)
    if (!part) return Infinity
    const sx = (j % width + 0.5 - fit.ground.x) / fit.scale
    const sy = (fit.ground.y - (Math.floor(j / width) + 0.5)) / fit.scale
    const origin = camera.r.clone().multiplyScalar(sx).addScaledVector(camera.u, sy).addScaledVector(camera.d, 100).applyMatrix4(part.inv)
    let best = Infinity
    for (const prim of part.prims) best = Math.min(best, hit(prim, origin, part.ray))
    return best
  }
}

// ── 가이드 ──────────────────────────────────────────────────

/** Fixed colours per part, by template order (light enough to read black joint dots on). */
const GUIDE_COLORS = ['#e0a458', '#d77a61', '#7fb069', '#5aa9e6', '#c3a5e8', '#f2c14e', '#6cc4b0', '#e88ea6', '#9fb3c8', '#b5d16f',
  '#f08a4b', '#78a1bb', '#d4b483', '#8fd694', '#ff9f9f', '#a3a1ff', '#e3d26f', '#76c7c0', '#cfa0c9', '#9ccf5f']

/**
 * The guide colour of part `index` of `count`. Up to 20 parts keep the fixed colours; more (a dragon has 30 or so)
 * get as many hues spread round the wheel, stepping through it so parts next in the tree are far apart (design 2-7).
 */
export function guideColor(index: number, count = GUIDE_COLORS.length): string {
  if (count <= GUIDE_COLORS.length) return GUIDE_COLORS[index % GUIDE_COLORS.length]
  let step = Math.max(1, Math.round(count * 0.382))
  while (gcd(step, count) !== 1) step++
  const hue = (((index * step) % count) / count) * 360
  const light = index % 2 ? 62 : 72
  return hslHex(hue, 60, light)
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b)
}

function hslHex(h: number, s: number, l: number): string {
  const sat = s / 100, li = l / 100
  const k = (n: number): number => (n + h / 30) % 12
  const a = sat * Math.min(li, 1 - li)
  const f = (n: number): number => Math.round(255 * (li - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))))
  return `#${[f(0), f(8), f(4)].map((c) => c.toString(16).padStart(2, '0')).join('')}`
}

function rgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]
}

/** RGBA bytes of the guide: each part in its colour, front markers darker; joint dots in black when given. */
export function guideRgba(mask: PartMask, joints: JointCell[] | null): Uint8Array {
  const out = new Uint8Array(mask.width * mask.height * 4)
  for (let i = 0; i < mask.cells.length; i++) {
    const c = mask.cells[i]
    if (!c) continue
    const [r, g, b] = rgb(guideColor(c - 1, mask.parts.length))
    const k = mask.marks[i] ? 0.5 : 1
    out.set([Math.round(r * k), Math.round(g * k), Math.round(b * k), 255], i * 4)
  }
  for (const j of joints ?? []) {
    if (j.x < 0 || j.y < 0 || j.x >= mask.width || j.y >= mask.height) continue
    out.set(j.kind === 'joint' ? [20, 20, 20, 255] : [255, 255, 255, 255], (j.y * mask.width + j.x) * 4)
  }
  return out
}
