/**
 * M10a: the mannequin built from a fit and a pose, and its orthographic projection (관절 칸, 부위 마스크, 가이드).
 * Pure three.js math, no WebGL: the main process, tests and the editor get the same cells for the same input.
 */
import { Matrix4, Vector3 } from 'three'
import { bodyPlanFor } from './bodyPlan'
import { ROOT_LABEL, rootAngles, type AngleDef, type MannequinFit, type MannequinPose, type MannequinTemplate, type PartDef } from './mannequin'

export type Prim =
  | { kind: 'box'; center: Vector3; half: Vector3; mark: boolean }
  | { kind: 'capsule'; a: Vector3; b: Vector3; r: number; mark: boolean }
  | { kind: 'sphere'; center: Vector3; r: number; mark: boolean }

export interface PartGeometry {
  id: string
  /** The joint in the parent's frame (the root's frame for a part without a parent). */
  joint: Vector3
  /** In the part's own frame, joint at the origin. */
  prims: Prim[]
  /** The far end in the part's own frame (hand tip, head top), for joint dots. */
  tip: Vector3
}

const v = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z)
const box = (center: Vector3, size: Vector3, mark = false): Prim => ({ kind: 'box', center, half: size.clone().multiplyScalar(0.5), mark })
const capsule = (a: Vector3, b: Vector3, r: number): Prim => ({ kind: 'capsule', a, b, r, mark: false })

type RawPart = Omit<PartGeometry, 'id'>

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

/** A plan's `geometry` → the code that sizes its parts. */
const RAW: Record<string, (b: Record<string, number>) => Record<string, RawPart>> = { 'humanoid-v1': humanoidRaw, 'quadruped-v1': quadrupedRaw }

function scalePrim(p: Prim, k: number): Prim {
  switch (p.kind) {
    case 'box': return { ...p, center: p.center.clone().multiplyScalar(k), half: p.half.clone().multiplyScalar(k) }
    case 'capsule': return { ...p, a: p.a.clone().multiplyScalar(k), b: p.b.clone().multiplyScalar(k), r: p.r * k }
    case 'sphere': return { ...p, center: p.center.clone().multiplyScalar(k), r: p.r * k }
  }
}

/** The body values with the template's defaults filled in. */
export function bodyValues(template: MannequinTemplate, body: Record<string, number>): Record<string, number> {
  return Object.fromEntries(template.body.map((def) => [def.id, body[def.id] ?? def.value]))
}

/**
 * Parts sized by the body values, then scaled together so the zero pose stands 1 high (다시 맞추기): raising the head
 * makes the head bigger and the rest smaller.
 */
export function templateGeometry(template: MannequinTemplate, body: Record<string, number>): PartGeometry[] {
  const sized = RAW[template.geometry]
  if (!sized) throw new Error(`${template.label} 몸 틀의 모양 계산 ${template.geometry}를 이 앱이 모릅니다`)
  const raw = sized(bodyValues(template, body))
  const parts = template.parts.map((def) => ({ id: def.id, ...raw[def.id] }))
  const world = worldMatrices(template, parts, {}, {})
  const { min, max } = yRange(parts, world)
  const k = 1 / (max - min)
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

function worldMatrices(template: MannequinTemplate, parts: PartGeometry[], pose: MannequinPose, shifts: MannequinFit['joints']): Map<string, Matrix4> {
  const value = (key: string): number => pose[key] ?? 0
  const root = new Matrix4().makeTranslation(value('root.x'), 0, value('root.z'))
    .multiply(angleMatrix(rootAngles(), null, (name) => value(`root.${name}`)))
  const out = new Map<string, Matrix4>()
  for (const def of template.parts) {
    const part = parts.find((p) => p.id === def.id)
    if (!part) continue
    const parent = def.parent ? out.get(def.parent) : root
    out.set(def.id, (parent ?? root).clone().multiply(partLocal(def, part, pose, shifts)))
  }
  return out
}

/** Where a part's joint sits in its parent's frame: the template joint, the pose's own move and the fit's shift. */
export function jointPosition(def: PartDef, part: PartGeometry, pose: MannequinPose, shifts: MannequinFit['joints']): Vector3 {
  const value = (key: string): number => pose[key] ?? 0
  const sideX = def.side === 'r' ? -1 : 1
  const at = part.joint.clone().add(v(sideX * value(`${def.id}.x`), value(`${def.id}.y`), value(`${def.id}.z`)))
  const shift = shifts[def.id]
  return shift ? at.add(v(shift.x, shift.y, shift.z)) : at
}

/** A part's frame in its parent's frame. */
export function partLocal(def: PartDef, part: PartGeometry, pose: MannequinPose, shifts: MannequinFit['joints']): Matrix4 {
  const at = jointPosition(def, part, pose, shifts)
  return new Matrix4().makeTranslation(at.x, at.y, at.z).multiply(angleMatrix(def.angles, def.side, (name) => pose[`${def.id}.${name}`] ?? 0))
}

/** The frame a part turns in (its parent's, or the root's for a top part), in model coordinates; `null` = the root's own. */
export function parentFrame(fit: MannequinFit, model: PosedModel, pose: MannequinPose, id: string | null): Matrix4 {
  const top = model.template.parts.find((def) => def.parent === null)
  const def = id ? model.template.parts.find((part) => part.id === id) : top
  if (!def || !top) return new Matrix4()
  if (def.parent) return model.world.get(def.parent)?.clone() ?? new Matrix4()
  // A top part's parent is the root: its world without its own local frame.
  const part = model.parts.find((p) => p.id === def.id)
  const world = model.world.get(def.id)
  if (!part || !world) return new Matrix4()
  return world.clone().multiply(partLocal(def, part, pose, fit.joints).invert())
}

/** Points that bound a primitive (box corners, capsule and sphere ends ± radius along each axis). */
function primPoints(p: Prim, m: Matrix4): { points: Vector3[]; r: number } {
  switch (p.kind) {
    case 'box': {
      const points: Vector3[] = []
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) points.push(v(p.center.x + sx * p.half.x, p.center.y + sy * p.half.y, p.center.z + sz * p.half.z).applyMatrix4(m))
      return { points, r: 0 }
    }
    case 'capsule': return { points: [p.a.clone().applyMatrix4(m), p.b.clone().applyMatrix4(m)], r: p.r }
    case 'sphere': return { points: [p.center.clone().applyMatrix4(m)], r: p.r }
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
export function posedModel(fit: MannequinFit, pose: MannequinPose = fit.rest): PosedModel {
  const template = bodyPlanFor(fit)
  const parts = templateGeometry(template, fit.body)
  const world = worldMatrices(template, parts, pose, fit.joints)
  const lift = -yRange(parts, world).min + (pose['root.y'] ?? 0)
  const up = new Matrix4().makeTranslation(0, lift, 0)
  for (const [id, m] of world) world.set(id, up.clone().multiply(m))
  return { template, parts, world }
}

/**
 * The frame one angle turns in: the part's joint (or the root) with the angles listed before it applied. That angle
 * turns about this frame's own axis, so a ring here moves that one value and no other.
 */
export function angleFrame(fit: MannequinFit, model: PosedModel, pose: MannequinPose, id: string | null, name: string): Matrix4 {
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
  }
}

function sphereHit(c: Vector3, r: number, o: Vector3, dir: Vector3): number {
  const oc = o.clone().sub(c)
  const b = oc.dot(dir), cc = oc.dot(oc) - r * r
  const h = b * b - cc
  if (h < 0) return Infinity
  const t = -b - Math.sqrt(h)
  return t >= 0 ? t : -b + Math.sqrt(h) >= 0 ? 0 : Infinity
}

/** Which part shows at each cell centre, looking along the camera (no light, no smoothing). */
export function partMask(fit: MannequinFit, model: PosedModel, width: number, height: number): PartMask {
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
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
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
  const camera = cameraFor(fit.view)
  const dir = camera.d.clone().negate()
  const far = 100
  const out = new Map<string, Uint8Array>()
  for (const part of model.parts) {
    const m = model.world.get(part.id)
    if (!m) continue
    const inv = m.clone().invert()
    const localDir = dir.clone().transformDirection(inv)
    const cells = new Uint8Array(width * height)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const sx = (x + 0.5 - fit.ground.x) / fit.scale
        const sy = (fit.ground.y - (y + 0.5)) / fit.scale
        const origin = camera.r.clone().multiplyScalar(sx).add(camera.u.clone().multiplyScalar(sy)).add(camera.d.clone().multiplyScalar(far)).applyMatrix4(inv)
        if (part.prims.some((prim) => Number.isFinite(hit(prim, origin, localDir)))) cells[y * width + x] = 1
      }
    }
    out.set(part.id, cells)
  }
  return out
}

// ── 가이드 ──────────────────────────────────────────────────

/** Fixed colours per part, by template order (light enough to read black joint dots on). */
const GUIDE_COLORS = ['#e0a458', '#d77a61', '#7fb069', '#5aa9e6', '#c3a5e8', '#f2c14e', '#6cc4b0', '#e88ea6', '#9fb3c8', '#b5d16f',
  '#f08a4b', '#78a1bb', '#d4b483', '#8fd694', '#ff9f9f', '#a3a1ff', '#e3d26f', '#76c7c0', '#cfa0c9', '#9ccf5f']

export function guideColor(index: number): string {
  return GUIDE_COLORS[index % GUIDE_COLORS.length]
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
    const [r, g, b] = rgb(guideColor(c - 1))
    const k = mask.marks[i] ? 0.5 : 1
    out.set([Math.round(r * k), Math.round(g * k), Math.round(b * k), 255], i * 4)
  }
  for (const j of joints ?? []) {
    if (j.x < 0 || j.y < 0 || j.x >= mask.width || j.y >= mask.height) continue
    out.set(j.kind === 'joint' ? [20, 20, 20, 255] : [255, 255, 255, 255], (j.y * mask.width + j.x) * 4)
  }
  return out
}

/** Part label for a mask index (`ROOT_LABEL` never shows in a mask). */
export function maskPartLabel(template: MannequinTemplate, index: number): string {
  return template.parts[index]?.label ?? ROOT_LABEL
}
