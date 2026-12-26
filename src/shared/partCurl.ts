/**
 * W232 말기: a part bent into a circular arc along its joint → tip line. The line keeps its length, the shapes and the
 * joints hanging on the part go along with it, and past either end it goes on straight. Pure three.js math; the 3D view,
 * the masks and the pose sheets all draw the one mesh made here.
 */
import { Matrix4, Vector3 } from 'three'
import { CURL_NAMES, numberText, type AngleDef, type MannequinPose, type MannequinTemplate, type PartDef } from './mannequin'
import type { MeshPrim, PartGeometry, SolidPrim } from './mannequinModel'

export interface PartBend {
  /** The straight part's joint → tip, and its length. */
  d: Vector3
  length: number
  /** The arc turns about this (across `d`) by `turn` radians in all. */
  axis: Vector3
  turn: number
}

const UNIT = { x: new Vector3(1, 0, 0), y: new Vector3(0, 1, 0), z: new Vector3(0, 0, 1) }

/** What a 말기 above 0 turns the part about, across its line `d`. */
function curlAxis(def: PartDef, angle: AngleDef, d: Vector3): Vector3 {
  const mirror = def.side === 'r' && angle.axis !== 'x' ? -1 : 1
  return UNIT[angle.axis].clone().addScaledVector(d, -UNIT[angle.axis].dot(d)).normalize().multiplyScalar(mirror * angle.sign)
}

/** How this pose curls the part, or null when it stays straight. Both 말기 together make one arc between their two ways. */
export function bendOf(def: PartDef, part: PartGeometry, pose: MannequinPose): PartBend | null {
  const length = part.tip.length()
  if (!def.curl || !CURL_NAMES.some((name) => pose[`${def.id}.${name}`]) || length < 1e-6) return null
  const d = part.tip.clone().divideScalar(length)
  const axis = new Vector3()
  for (const angle of def.curl) axis.addScaledVector(curlAxis(def, angle, d), (pose[`${def.id}.${angle.name}`] ?? 0) * Math.PI / 180)
  const turn = axis.length()
  return turn < 1e-6 ? null : { d, length, axis: axis.divideScalar(turn), turn }
}

/** The arc at `s` along the straight part: how far it has turned, and where its middle line is. */
function arcAt({ d, length, axis, turn }: PartBend, s: number): { angle: number; at: Vector3 } {
  const on = Math.min(length, Math.max(0, s))
  const angle = turn * on / length
  const radius = length / turn
  const inward = axis.clone().cross(d)
  const at = d.clone().multiplyScalar(radius * Math.sin(angle)).addScaledVector(inward, radius * (1 - Math.cos(angle)))
  return { angle, at: at.addScaledVector(d.clone().applyAxisAngle(axis, angle), s - on) }
}

/** Where a point of the straight part goes. The inner side stops at the arc's centre, so a thick part never turns inside out. */
export function bendPoint(bend: PartBend, point: Vector3): Vector3 {
  const s = point.dot(bend.d)
  const off = point.clone().addScaledVector(bend.d, -s)
  if (s > 0 && s < bend.length) {
    const inward = bend.axis.clone().cross(bend.d)
    off.addScaledVector(inward, Math.min(0, bend.length / bend.turn - off.dot(inward)))
  }
  const { angle, at } = arcAt(bend, s)
  return at.add(off.applyAxisAngle(bend.axis, angle))
}

/** What the arc does to the frame of a joint at `joint` on the straight part: it moves there and turns along. */
export function bendFrame(bend: PartBend, joint: Vector3): Matrix4 {
  const { angle } = arcAt(bend, joint.dot(bend.d))
  const at = bendPoint(bend, joint)
  return new Matrix4().makeTranslation(at.x, at.y, at.z)
    .multiply(new Matrix4().makeRotationAxis(bend.axis, angle))
    .multiply(new Matrix4().makeTranslation(-joint.x, -joint.y, -joint.z))
}

/** The middle of the part's joint → tip line, on the arc for a curled one. */
export const partMiddle = (part: PartGeometry): Vector3 =>
  part.bend ? bendPoint(part.bend, part.bend.d.clone().multiplyScalar(part.bend.length / 2)) : part.tip.clone().multiplyScalar(0.5)

// ── 끌기 ────────────────────────────────────────────────────

/** Dragging as far as the part is long curls it this much. */
const DRAG_TURN = 150
/** A drag this close to straight is straight. */
const STRAIGHT = 3

/** Each 말기 of the part and the world direction it takes the tip in. */
function curlWays(def: PartDef, part: PartGeometry, world: Matrix4): { angle: AngleDef; key: string; toward: Vector3 }[] {
  const d = part.bend?.d ?? part.tip.clone().normalize()
  return (def.curl ?? []).map((angle) => ({ angle, key: `${def.id}.${angle.name}`, toward: curlAxis(def, angle, d).cross(d).transformDirection(world) }))
}

const curledTo = (pose: MannequinPose, key: string, angle: AngleDef, value: number): MannequinPose => {
  const next = { ...pose }
  const kept = Math.round(Math.min(angle.max, Math.max(angle.min, value)))
  if (Math.abs(kept) < STRAIGHT) delete next[key]
  else next[key] = kept
  return next
}

/** The pose after pulling the part's 말기 handle by `delta` (world, in 키 units) from `start`. */
export function curlDrag(def: PartDef, part: PartGeometry, world: Matrix4, start: MannequinPose, delta: Vector3): MannequinPose {
  const length = part.bend?.length ?? part.tip.length()
  return curlWays(def, part, world).reduce((pose, { angle, key, toward }) => {
    const by = delta.dot(toward) / length * DRAG_TURN
    return Math.abs(by) < 0.5 ? pose : curledTo(pose, key, angle, (start[key] ?? 0) + by)
  }, start)
}

/**
 * The pose after one arrow key. The 말기 seen most across or along the view takes the arrows of that line (↑↓ when the
 * tip goes up and down on screen), the other one the other two arrows.
 */
export function curlStep(def: PartDef, part: PartGeometry, world: Matrix4, pose: MannequinPose, arrow: { x: number; y: number }, by: number, right: Vector3, up: Vector3): MannequinPose {
  const ways = curlWays(def, part, world).map((way) => ({ ...way, x: way.toward.dot(right), y: way.toward.dot(up) }))
  if (!ways.length) return pose
  const [first, second] = [...ways].sort((a, b) => Math.hypot(b.x, b.y) - Math.hypot(a.x, a.y))
  const level = Math.abs(first.x) >= Math.abs(first.y)
  const way = level === (arrow.x !== 0) ? first : second
  const seen = arrow.x !== 0 ? way.x : way.y
  const toward = (arrow.x || arrow.y) * (seen < -0.1 ? -1 : 1)
  return curledTo(pose, way.key, way.angle, (pose[way.key] ?? 0) + toward * by)
}

/** 「앞으로 60° · 왼쪽으로 10°」: the values beside the handle. */
export const curlWords = (def: PartDef, pose: MannequinPose): string =>
  (def.curl ?? []).map(({ name, label }) => `${label.replace(' 말기', '')} ${numberText(pose[`${def.id}.${name}`] ?? 0)}°`).join(' · ')

/** The parts a pose curls (「몸통」). */
export const curledIn = ({ parts }: Pick<MannequinTemplate, 'parts'>, pose: MannequinPose): string[] =>
  parts.filter(({ id, curl }) => curl?.some(({ name }) => pose[`${id}.${name}`])).map(({ label }) => label)

/** Said wherever a cut is put together from flat parts, which only turn. */
export const flatCurlWarning = (labels: string[]): string =>
  `${labels.join(', ')} 말기 · 부위를 돌려 만드는 그림은 휘지 않고 양 끝을 이은 쪽으로만 돎 · 둥근 모양은 AI로 컷 그리기`

/** What an AI that writes poses is told about 말기, or nothing for a body that does not curl. */
export function curlGuide({ parts }: Pick<MannequinTemplate, 'parts'>): string[] {
  const curls = parts.filter(({ curl }) => curl)
  if (!curls.length) return []
  return [`말기(${curls.map(({ id, label }) => `${label} ${id}.curl, ${id}.curl_side`).join(' · ')})는 부위를 둥근 호로 휜다. 값은 호가 뿌리에서 끝까지 도는 각도다. 0은 곧고, 45는 조금 둥글고, 90은 뚜렷이 둥글고, 130 넘게는 깊이 웅크린다. ` +
    '붙은 부위는 휜 자리로 옮겨지고 휜 방향만큼 함께 돈다. 등, 목, 꼬리가 둥글면 굽히기 각도만으로 꺾지 말고 말기로 휘고, 붙은 부위의 각도는 휜 끝을 기준으로 다시 센다.']
}

// ── 메시 ────────────────────────────────────────────────────

/** Corners round a capsule, ball or cylinder, and from its end's edge to its pole. */
const AROUND = 32
const CAP = 6
/** One slice of the arc turns at most this much. */
const SLICE = Math.PI / 24

/** The shape's faces, grouped by what is shaded as one smooth surface. */
function surfaces(prim: SolidPrim): Vector3[][][] {
  switch (prim.kind) {
    case 'box': {
      const corner = (x: number, y: number, z: number): Vector3 => prim.center.clone().add(prim.half.clone().multiply(new Vector3(x, y, z)))
      return [-1, 1].flatMap((k) => [
        [[corner(k, -1, -k), corner(k, 1, -k), corner(k, 1, k), corner(k, -1, k)]],
        [[corner(-k, k, -1), corner(-k, k, 1), corner(k, k, 1), corner(k, k, -1)]],
        [[corner(-1, -k, k), corner(1, -k, k), corner(1, k, k), corner(-1, k, k)]]
      ])
    }
    case 'flat': {
      const across = prim.normal.clone().multiplyScalar(prim.thick / 2)
      const top = prim.points.map((p) => p.clone().add(across))
      const bottom = prim.points.map((p) => p.clone().sub(across))
      return [[top], [[...bottom].reverse()], ...top.map((p, i) => {
        const j = (i + 1) % top.length
        return [[p, bottom[i], bottom[j], top[j]]]
      })]
    }
    case 'sphere': return [rings(prim.center, prim.center, prim.r)]
    case 'capsule': return [rings(prim.a, prim.b, prim.r)]
    case 'cylinder': {
      const [low, high] = [ring(prim.a, prim.b, prim.r, 0), ring(prim.b, prim.a, prim.r, 0, true)]
      return [band(low, high), [[...low].reverse()], [high]]
    }
  }
}

/** The circle round `a`, `up` radians toward its pole away from `b`. */
function ring(a: Vector3, b: Vector3, r: number, up: number, flip = false): Vector3[] {
  const line = flip ? a.clone().sub(b) : b.clone().sub(a)
  if (line.lengthSq() < 1e-18) line.set(0, 1, 0)
  line.normalize()
  const u = (Math.abs(line.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0)).cross(line).normalize()
  const w = line.clone().cross(u)
  const centre = a.clone().addScaledVector(line, (flip ? 1 : -1) * r * Math.sin(up))
  return Array.from({ length: AROUND }, (_, i) => {
    const at = i / AROUND * 2 * Math.PI
    return centre.clone().addScaledVector(u, r * Math.cos(up) * Math.cos(at)).addScaledVector(w, r * Math.cos(up) * Math.sin(at))
  })
}

const band = (low: Vector3[], high: Vector3[]): Vector3[][] => low.map((p, i) => {
  const j = (i + 1) % low.length
  return [p, low[j], high[j], high[i]]
})

function rings(a: Vector3, b: Vector3, r: number): Vector3[][] {
  const steps = Array.from({ length: CAP + 1 }, (_, i) => i / CAP * Math.PI / 2)
  const all = [...[...steps].reverse().map((up) => ring(a, b, r, up)), ...steps.map((up) => ring(b, a, r, up, true))]
  return all.slice(1).flatMap((high, i) => band(all[i], high))
}

/** The part of a convex face with from ≤ s ≤ to. */
function slice(face: Vector3[], s: (p: Vector3) => number, from: number, to: number): Vector3[] {
  const cut = (points: Vector3[], at: number, keep: 1 | -1): Vector3[] => points.flatMap((p, i) => {
    const q = points[(i + 1) % points.length]
    const [a, b] = [(s(p) - at) * keep, (s(q) - at) * keep]
    const out = a >= 0 ? [p] : []
    if ((a > 0 && b < 0) || (a < 0 && b > 0)) out.push(p.clone().lerp(q, a / (a - b)))
    return out
  })
  const above = Number.isFinite(from) ? cut(face, from, 1) : face
  return Number.isFinite(to) ? cut(above, to, -1) : above
}

/** The shape bent along the arc: its faces cut across the part and every corner moved. */
export function bendPrim(bend: PartBend, prim: SolidPrim): MeshPrim {
  const count = Math.max(4, Math.ceil(bend.turn / SLICE))
  const cuts = [-Infinity, ...Array.from({ length: count + 1 }, (_, i) => bend.length * i / count), Infinity]
  const s = (p: Vector3): number => p.dot(bend.d)
  const points: Vector3[] = []
  const bands: MeshPrim['bands'] = cuts.slice(1).map(() => ({ center: new Vector3(), r: 0, faces: [] }))
  for (const surface of surfaces(prim)) {
    const seen = new Map<string, number>()
    const index = (p: Vector3): number => {
      const key = `${Math.round(p.x * 1e7)},${Math.round(p.y * 1e7)},${Math.round(p.z * 1e7)}`
      const known = seen.get(key)
      if (known !== undefined) return known
      seen.set(key, points.length)
      return points.push(bendPoint(bend, p)) - 1
    }
    for (const face of surface) {
      const last = Math.max(...face.map(s))
      bands.forEach(({ faces }, i) => {
        // A face lying in a cut belongs to the slab below it only.
        if (last <= cuts[i]) return
        const corners = [...new Set(slice(face, s, cuts[i], cuts[i + 1]).map(index))]
        for (let k = 1; k + 1 < corners.length; k++) faces.push([corners[0], corners[k], corners[k + 1]])
      })
    }
  }
  const used = bands.filter(({ faces }) => faces.length)
  for (const slab of used) {
    const corners = [...new Set(slab.faces.flat())].map((i) => points[i])
    for (const p of corners) slab.center.addScaledVector(p, 1 / corners.length)
    slab.r = Math.max(...corners.map((p) => p.distanceTo(slab.center))) + 1e-9
  }
  return { kind: 'mesh', points, bands: used, from: prim, bend, mark: prim.mark }
}
