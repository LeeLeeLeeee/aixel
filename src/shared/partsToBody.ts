/**
 * M12d 부위로 몸 틀 초안 (design-m12d 2판 1-2, 1-5, 2절): what one 06 rig says about a body, and a body plan document
 * built from it. The rules measure (joints, tips, lengths, widths, the lowest parts); the AI only names what one
 * picture cannot show (`BodyChoices`), and every choice is checked here before anything is built.
 *
 * Two starts: 「틀에서 시작」 keeps a built-in plan's parts, chains, angles and contacts and only sizes the parts 06
 * also has (and adds the ones it alone has); 「빈 몸에서 시작」 makes one plan part per 06 part.
 */
import { Matrix4, Quaternion, Vector3 } from 'three'
import { builtInBodyPlanSource, latestBodyPlan, readBodyPlan, rightName } from './bodyPlan'
import { PART_SHAPES, editStructure, toParts, type PartShape, type Reach } from './bodyPlanEdit'
import { CHAIN_KINDS, CONTACT_WAYS, JOINT_KINDS, type AngleDef, type ChainSpec, type ContactWay, type JointKind, type MannequinFit, type MannequinPose, type MannequinTemplate } from './mannequin'
import { cameraFor, partLocal, posedModel, screenBounds, templateGeometry, toScreen, type Camera, type SolidPrim, type StraightPart } from './mannequinModel'
import { wordJosa } from './korean'

type Raw = Record<string, unknown>

export interface Cell {
  x: number
  y: number
}

/** What the rules read of a 05 skeleton (a `RigSkeleton` fits it). */
export interface PartsSkeleton {
  groundY: number
  height: number
  /** How far above the lowest row a drawn part may be and still touch the floor. */
  groundTolerance?: number
  bones: { id: string; parent: string | null; pivot: Cell; side?: 'near' | 'far' | 'centre' }[]
  ik: Record<string, { bones: [string, string]; end: Cell; bend: 1 | -1 }>
  tips: Record<string, Cell>
}

/** One 06 part: its tree, bones and the painted cells of its setup shape where the setup cut puts it. */
export interface PartsPart {
  id: string
  /** Korean name without a side (가까운, 먼): the plan adds 왼, 오른 to a 좌우 짝. */
  label: string
  parent: string | null
  /** The bone the part turns with. */
  joint: string
  bones: string[]
  thickness?: number
  cells: Cell[]
}

export interface PartsInput {
  width: number
  height: number
  skeleton: PartsSkeleton
  parts: PartsPart[]
  view: MannequinFit['view']
  front?: boolean
}

export interface MeasuredPart {
  /** The 06 part. */
  id: string
  /** The plan part (`leg_far_up` → `leg_l_up`). */
  planId: string
  label: string
  parent: string | null
  planParent: string | null
  /** The 06 name says near or far: a 좌우 짝 in the plan. */
  pair: boolean
  side: 'near' | 'far' | null
  joint: Cell
  tip: Cell
  /** Joint → tip in model axes, 키 units of the drawn height (design 2-2). */
  drawn: { x: number; y: number; z: number }
  length: number
  thick: number
  /** Its lowest painted row is within a cell of the 05 floor line: a 닿는 곳 candidate only. */
  lowest: boolean
  /** Its joint sits on its parent's tip: the next link of a chain. */
  next: boolean
  /** The painted cells' box (cells, inclusive), null when nothing is painted. */
  box: { left: number; top: number; right: number; bottom: number } | null
  /** Bones cut into the part (a slot can hold several). */
  bones: string[]
}

export interface Measured {
  parts: MeasuredPart[]
  /** Cells per 키 of the drawn height (05 키). */
  unit: number
  /** Plan part ids, parents first, each once (a 좌우 짝 by its `_l` id). */
  order: string[]
  view: MannequinFit['view']
  front?: boolean
}

export type BendWay = 'forward' | 'back' | 'up' | 'down'

export interface PartChoice {
  reach?: Reach
  kind?: JointKind
  /** 굽힘 관절이 굽는 쪽 (design 2-4). */
  bend?: BendWay
  /** Narrows the first angle's range, never widens it. */
  range?: { min: number; max: number }
  shape?: PartShape
  /** 깊이: across the body, times the width (0.3–3). */
  depth?: number
  /** 한쪽만 그려짐: only one side is drawn (the name must say near or far). */
  oneSide?: boolean
  label?: string
}

export interface ChainChoice {
  kind: ChainSpec['kind']
  name: string
  parts: string[]
  web?: string[]
  spread?: 'even' | 'tip'
}

export interface BodyChoices {
  label: string
  /** By plan part id (`leg_l_up`). */
  parts?: Record<string, PartChoice>
  /** Left out: the rules' chains. Empty: none. 「틀에서 시작」 adds these to the plan's own. */
  chains?: ChainChoice[]
  /** Left out: the lowest parts stand (디딤). Ignored by 「틀에서 시작」. */
  contacts?: { part: string; way: ContactWay | 'none' }[]
  /** Ignored by 「틀에서 시작」. */
  ground?: 'floor' | 'none'
}

/** 「틀에서 시작」: the built-in plan of a biped or quadruped rig; null: 「빈 몸에서 시작」. */
export type BodyStart = { template: 'humanoid' | 'quadruped' } | null

const SIDE_WORD = /(^|_)(near|far)(?=_|$)/
const DEPTH_RANGE = [0.3, 3] as const
const BODY_RANGE = [0.5, 2] as const
const WAY: Record<Reach, Vector3> = {
  down: new Vector3(0, -1, 0), up: new Vector3(0, 1, 0), forward: new Vector3(0, 0, 1), back: new Vector3(0, 0, -1), out: new Vector3(1, 0, 0)
}
const ACROSS: Record<Reach, Vector3> = {
  down: new Vector3(0, 0, -1), up: new Vector3(0, 0, -1), forward: new Vector3(0, -1, 0), back: new Vector3(0, -1, 0), out: new Vector3(0, 0, -1)
}
const BEND_WAY: Record<BendWay, Vector3> = { forward: WAY.forward, back: WAY.back, up: WAY.up, down: WAY.down }
export const BEND_WORDS: Record<BendWay, string> = { forward: '앞으로', back: '뒤로', up: '위로', down: '아래로' }
const r3 = (n: number): number => Math.round(n * 1000) / 1000

/** The plan part id of a 06 part: `near`/`far` become `l` (one id for both sides of a 좌우 짝). */
export function planPartId(id: string): string {
  return id.replace(SIDE_WORD, (_, start: string) => `${start}l`)
}

// ── 재기 ────────────────────────────────────────────────────

/** A screen difference (cells, y down) in model axes, on the plane of screen-right and up (design 2-2). */
function unproject(camera: Camera, elevation: number, dx: number, dy: number, unit: number): Vector3 {
  const cos = Math.max(0.2, Math.cos((elevation * Math.PI) / 180))
  const a = dx / unit
  const b = -dy / (unit * cos)
  return camera.r.clone().multiplyScalar(a).add(new Vector3(0, b, 0))
}

function median(values: number[]): number {
  if (!values.length) return 0
  const s = [...values].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

/** Width across joint → tip: per one-cell step along it, the painted span; the middle value. */
function widthAcross(cells: Cell[], joint: Cell, tip: Cell): number {
  const dx = tip.x - joint.x, dy = tip.y - joint.y
  const len = Math.hypot(dx, dy)
  if (len < 1) return Math.max(1, Math.sqrt(cells.length))
  const [ux, uy] = [dx / len, dy / len]
  const spans = new Map<number, { min: number; max: number }>()
  for (const c of cells) {
    const along = Math.round((c.x - joint.x) * ux + (c.y - joint.y) * uy)
    const across = (c.x - joint.x) * -uy + (c.y - joint.y) * ux
    const s = spans.get(along) ?? { min: Infinity, max: -Infinity }
    spans.set(along, { min: Math.min(s.min, across), max: Math.max(s.max, across) })
  }
  return Math.max(1, median([...spans.values()].map((s) => s.max - s.min + 1)))
}

/**
 * The 06 parts measured on the 05 skeleton (design 2-1): joint at the turning bone, tip at the end of the deepest bone
 * cut into the part (its single child bone's joint, an IK end or a 05 tip), else the painted cell farthest away.
 */
export function measureParts(input: PartsInput): Measured {
  const { skeleton, view } = input
  const camera = cameraFor(view)
  const unit = skeleton.height
  if (!(unit > 0)) throw new Error('05 키가 없습니다')
  const bones = new Map(skeleton.bones.map((b) => [b.id, b]))
  const children = (id: string) => skeleton.bones.filter((b) => b.parent === id)
  const roots = input.parts.filter((p) => p.parent === null)
  if (roots.length !== 1) throw new Error(`부위 단계의 맨 위 부위는 하나여야 합니다(${roots.length}개)`)
  const centre = (c: Cell): Cell => ({ x: c.x + 0.5, y: c.y + 0.5 })
  const boneEnd = (id: string): Cell | null => {
    const kids = children(id)
    if (kids.length === 1) return kids[0].pivot
    const ik = Object.values(skeleton.ik).find((chain) => chain.bones[1] === id)
    if (ik) return ik.end
    return skeleton.tips[id] ?? null
  }
  /** The deepest bone of the part below its turning bone, following bones cut into the same part. */
  const deepest = (part: PartsPart): string => {
    let at = part.joint
    for (;;) {
      const next = children(at).filter((b) => part.bones.includes(b.id))
      if (next.length !== 1) return at
      at = next[0].id
    }
  }
  const measured: MeasuredPart[] = input.parts.map((part) => {
    if (!bones.get(part.joint)) throw new Error(`부위 ${part.id}의 뼈 ${part.joint}가 관절 단계에 없습니다`)
    // The part hangs on its parent at its shallowest bone (머리 부위는 목 뼈에서), whatever bone it turns with.
    const hang = part.bones.map((id) => bones.get(id)).find((b) => b && !part.bones.includes(b.parent ?? '')) ?? bones.get(part.joint)!
    const bone = bones.get(part.joint)!
    const joint = centre(hang.pivot)
    const end = boneEnd(deepest(part))
    let tip = end ? centre(end) : joint
    if (!end || Math.hypot(tip.x - joint.x, tip.y - joint.y) < 0.5) {
      const far = part.cells.reduce<Cell | null>((best, c) => (!best || Math.hypot(c.x + 0.5 - joint.x, c.y + 0.5 - joint.y) > Math.hypot(best.x + 0.5 - joint.x, best.y + 0.5 - joint.y) ? c : best), null)
      tip = far ? centre(far) : joint
    }
    const drawn = unproject(camera, view.elevation, tip.x - joint.x, tip.y - joint.y, unit)
    const word = SIDE_WORD.exec(part.id)?.[2] as 'near' | 'far' | undefined
    const side = bone.side === 'near' || bone.side === 'far' ? bone.side : word ?? null
    const thick = (part.thickness ?? widthAcross(part.cells, joint, tip)) / unit
    const lowest = part.cells.some((c) => c.y >= skeleton.groundY - (skeleton.groundTolerance ?? 1))
    const box = part.cells.length ? {
      left: Math.min(...part.cells.map((c) => c.x)), top: Math.min(...part.cells.map((c) => c.y)),
      right: Math.max(...part.cells.map((c) => c.x)), bottom: Math.max(...part.cells.map((c) => c.y))
    } : null
    return {
      id: part.id, planId: planPartId(part.id), label: part.label, parent: part.parent, planParent: null, pair: !!word, side: word ? side : null,
      joint, tip, drawn: { x: r3(drawn.x), y: r3(drawn.y), z: r3(drawn.z) }, length: r3(drawn.length()), thick: r3(thick), lowest, next: false,
      box, bones: part.bones
    }
  })
  const byId = new Map(measured.map((m) => [m.id, m]))
  for (const m of measured) {
    const parent = m.parent ? byId.get(m.parent) : undefined
    if (m.parent && !parent) throw new Error(`부위 ${m.id}의 부모 ${m.parent}가 없습니다`)
    m.planParent = parent ? parent.planId : null
    // The top part ends nowhere in particular: what hangs on it is placed where it is drawn, never on its tip.
    m.next = !!parent && parent.parent !== null && Math.hypot(parent.tip.x - m.joint.x, parent.tip.y - m.joint.y) <= Math.min(3, Math.max(1.5, (parent.thick * unit) / 2))
  }
  // Two 06 parts on one plan part must be the two sides of one 좌우 짝.
  const groups = new Map<string, MeasuredPart[]>()
  for (const m of measured) groups.set(m.planId, [...(groups.get(m.planId) ?? []), m])
  for (const [id, list] of groups) {
    if (list.length > 2 || (list.length === 2 && (!list.every((m) => m.pair) || list[0].side === list[1].side))) {
      throw new Error(`부위 ${list.map((m) => m.id).join(', ')}${wordJosa(list.map((m) => m.id).join(', '), '이', '가')} 몸 틀 부위 ${id} 하나로 모입니다. 관절 단계에서 관절 이름을 …_near_…, …_far_…로 나눠 주세요`)
    }
  }
  const order: string[] = []
  const visit = (planId: string) => {
    if (order.includes(planId)) return
    const lead = groups.get(planId)![0]
    if (lead.planParent) visit(lead.planParent)
    order.push(planId)
  }
  for (const m of measured) visit(m.planId)
  return { parts: measured, unit, order, view, front: input.front }
}

/** The 06 part that sizes a plan part: the near side of a pair when it is drawn. */
function lead(measured: Measured, planId: string): MeasuredPart {
  const list = measured.parts.filter((m) => m.planId === planId)
  return list.find((m) => m.side === 'near') ?? list[0]
}

// ── AI 선택 검사 ────────────────────────────────────────────

/** Why the choices cannot be used, or null: every name and value is read before anything is built (design 2-4). */
export function choicesProblem(measured: Measured, choices: BodyChoices, plan: MannequinTemplate | null): string | null {
  if (!choices.label.trim()) return '몸 틀 이름을 적어 주세요'
  const known = new Set([...measured.order, ...(plan?.parts.map((p) => p.id) ?? [])])
  const added = plan ? new Set(measured.order.filter((id) => !plan.parts.some((p) => p.id === id))) : null
  for (const [id, c] of Object.entries(choices.parts ?? {})) {
    if (!known.has(id)) return `없는 부위 ${id}입니다. 고를 수 있는 부위: ${[...known].join(', ')}`
    if (added && !added.has(id)) return `${id}는 틀 부위입니다. 틀에서 시작하면 06에만 있는 부위(${[...added].join(', ') || '없음'})만 고릅니다`
    if (c.reach !== undefined && !(c.reach in WAY)) return `${id}: 펴진 방향은 ${Object.keys(WAY).join(', ')} 중 하나입니다`
    if (c.kind !== undefined && !JOINT_KINDS.includes(c.kind)) return `${id}: 관절 종류는 ${JOINT_KINDS.join(', ')} 중 하나입니다`
    if (c.bend !== undefined && !(c.bend in BEND_WAY)) return `${id}: 굽는 쪽은 ${Object.keys(BEND_WAY).join(', ')} 중 하나입니다`
    if (c.bend !== undefined && (c.kind ?? 'bend') !== 'bend') return `${id}: 굽는 쪽은 굽힘 관절에만 고릅니다`
    if (c.shape !== undefined && !PART_SHAPES.includes(c.shape)) return `${id}: 모양은 ${PART_SHAPES.join(', ')} 중 하나입니다`
    if (c.depth !== undefined && !(c.depth >= DEPTH_RANGE[0] && c.depth <= DEPTH_RANGE[1])) return `${id}: 깊이는 ${DEPTH_RANGE[0]}–${DEPTH_RANGE[1]}배입니다`
    if (c.range !== undefined && !(Number.isFinite(c.range.min) && Number.isFinite(c.range.max) && c.range.min <= c.range.max)) return `${id}: 범위는 최소 ≤ 최대로 적습니다`
    if (c.oneSide && !measured.parts.some((m) => m.planId === id && m.pair)) {
      return `${id}: 한쪽만 그려짐은 관절 이름에 near나 far가 있는 부위만 고릅니다. 관절 단계에서 관절 이름을 …_near_…로 바꿔 주세요`
    }
    if (c.oneSide && measured.parts.filter((m) => m.planId === id).length > 1) return `${id}: 두 쪽이 모두 그려져 있습니다`
    if (c.label !== undefined && !c.label.trim()) return `${id}: 이름이 비었습니다`
  }
  for (const c of choices.chains ?? []) {
    if (!CHAIN_KINDS.includes(c.kind)) return `사슬 ${c.name}: 사슬 종류는 ${CHAIN_KINDS.join(', ')} 중 하나입니다`
    const missing = [...c.parts, ...(c.web ?? [])].find((id) => !known.has(id))
    if (missing) return `사슬 ${c.name}: 없는 부위 ${missing}입니다`
    if (added && c.parts.some((id) => !added.has(id))) return `사슬 ${c.name}: 틀에서 시작하면 06에만 있는 부위로만 사슬을 더합니다`
  }
  for (const c of choices.contacts ?? []) {
    if (!known.has(c.part)) return `닿는 곳: 없는 부위 ${c.part}입니다`
    if (c.way !== 'none' && !CONTACT_WAYS.includes(c.way)) return `닿는 곳 ${c.part}: ${CONTACT_WAYS.join(', ')}, none 중 하나입니다`
  }
  if (choices.ground !== undefined && choices.ground !== 'floor' && choices.ground !== 'none') return '바닥은 floor나 none입니다'
  return null
}

// ── 규칙 기본값 ─────────────────────────────────────────────

function dominantReach(d: { x: number; y: number; z: number }): Reach {
  const [ax, ay, az] = [Math.abs(d.x), Math.abs(d.y), Math.abs(d.z)]
  if (ay >= ax && ay >= az) return d.y >= 0 ? 'up' : 'down'
  if (ax > az) return 'out'
  return d.z >= 0 ? 'forward' : 'back'
}

/** The rules' chains: each 05 IK chain whose two bones turn two linked parts, then 3–8 part lines of single children. */
export function defaultChains(input: PartsInput, measured: Measured): ChainChoice[] {
  const byJoint = new Map(input.parts.map((p) => [p.joint, planPartId(p.id)]))
  const parentOf = (id: string) => lead(measured, id).planParent
  const out: ChainChoice[] = []
  const used = new Set<string>()
  for (const [name, chain] of Object.entries(input.skeleton.ik)) {
    const [a, b] = chain.bones.map((bone) => byJoint.get(bone))
    if (!a || !b || parentOf(b) !== a || used.has(a)) continue
    out.push({ kind: 'limb', name: planPartId(name), parts: [a, b] })
    used.add(a).add(b)
  }
  const kids = (id: string) => measured.order.filter((c) => parentOf(c) === id)
  for (const start of measured.order) {
    const parent = parentOf(start)
    if (!parent || used.has(start) || (kids(parent).length === 1 && lead(measured, start).next && parentOf(parent) !== null && !used.has(parent))) continue
    const line = [start]
    for (;;) {
      const next = kids(line.at(-1)!)
      if (next.length !== 1 || used.has(next[0]) || !lead(measured, next[0]).next) break
      line.push(next[0])
    }
    if (line.length < 3) continue
    const parts = line.slice(0, 8)
    const stem = parts[0].replace(/_\d+$/, '')
    out.push({ kind: 'segments', name: out.some((c) => c.name === stem) ? `${stem}_chain` : stem, parts, spread: 'tip' })
    parts.forEach((id) => used.add(id))
  }
  return out
}

/** Every value the AI did not choose, as the rules would (design 2-4, the right column). */
export function partDefaults(measured: Measured, chains: ChainChoice[], contacts: string[]): Record<string, Required<Pick<PartChoice, 'reach' | 'kind' | 'shape' | 'depth'>> & { bend: BendWay | null }> {
  const out: ReturnType<typeof partDefaults> = {}
  const chainOf = (id: string) => chains.find((c) => c.parts.includes(id))
  for (const id of measured.order) {
    const m = lead(measured, id)
    const reach = dominantReach(m.drawn)
    const chain = chainOf(id)
    const kind: JointKind = m.planParent === null ? 'fixed'
      : /(^|_)head(_|$)/.test(id) ? 'head'
        : chain?.kind === 'segments' ? 'spine'
          : chain && chain.parts[0] === id ? 'ball'
            : chain ? 'bend'
              : measured.order.some((c) => lead(measured, c).planParent === id) ? 'ball' : 'bend'
    const standing = chain?.kind === 'limb' && measured.order.some((c) => contacts.includes(c) && (c === chain.parts[1] || lead(measured, c).planParent === chain.parts[1]))
    const bend: BendWay | null = kind !== 'bend' ? null
      : reach === 'down' ? (standing ? 'back' : 'forward')
        : reach === 'up' ? 'forward' : reach === 'out' ? null : 'down'
    out[id] = { reach, kind, shape: m.planParent === null ? 'box' : 'capsule', depth: 1, bend }
  }
  return out
}

/** The lowest parts: 디딤 candidates (design 2-1). */
export function lowestParts(measured: Measured): string[] {
  return measured.order.filter((id) => measured.parts.some((m) => m.planId === id && m.lowest) && !measured.order.some((c) => lead(measured, c).planParent === id && measured.parts.some((m) => m.planId === c && m.lowest)))
}

// ── 짓기 ────────────────────────────────────────────────────

const vec = (p: Vector3): Raw => ({ x: r3(p.x), y: r3(p.y), z: r3(p.z) })
/** A vector as body-value terms: `{ leg_l: -0.3 }` (the chain's 길이 times the measured length). */
const bound = (p: Vector3, body: string | null): Raw => {
  if (!body) return vec(p)
  const e = (n: number) => (r3(n) === 0 ? 0 : { [body]: r3(n) })
  return { x: e(p.x), y: e(p.y), z: e(p.z) }
}

/** The sign that turns a part reaching `reach` toward `way` for a positive 굽히기 (rotation about x). */
function bendSign(reach: Reach, way: BendWay): 1 | -1 {
  const w = WAY[reach]
  const turn = new Vector3(0, -w.z, w.y)
  return turn.dot(BEND_WAY[way]) >= 0 ? 1 : -1
}

/**
 * A 굽힘 관절 that bends one way: up to 150° that way, 30° back (a drawn animal's leg can stand past straight a little). W240: a
 * person's elbow and knee stop at straight, as the built-in 사람형's do.
 */
function bendAngle(reach: Reach, way: BendWay, person = false): Raw {
  return { name: 'bend', sign: bendSign(reach, way), min: person ? 0 : BEND_BACK, max: 150 }
}

const BEND_BACK = -30
/** The elbow and knee of a person's rig in 06. Only a body with both is one: a two-legged animal's leg can have the same name. */
const PERSON_BENDS = ['arm_l_lo', 'leg_l_lo']

function shapeOf(shape: PartShape, tip: Vector3, reach: Reach, thick: number, depth: number, top: boolean, body: string | null): Raw {
  const zero = { x: 0, y: 0, z: 0 }
  const half = tip.clone().multiplyScalar(0.5)
  const length = tip.length()
  switch (shape) {
    case 'capsule': return { kind: 'capsule', a: zero, b: bound(tip, body), r: r3(thick / 2) }
    case 'cylinder': return { kind: 'cylinder', a: zero, b: bound(tip, body), r: r3(thick / 2) }
    case 'sphere': return { kind: 'sphere', center: bound(half, body), r: r3(Math.max(length, thick) / 2) }
    case 'box': {
      const size = top
        ? new Vector3(thick * depth, Math.max(Math.abs(tip.y), thick), Math.max(Math.abs(tip.z), thick))
        : new Vector3(Math.abs(tip.x) || thick * depth, Math.abs(tip.y) || thick, Math.abs(tip.z) || thick * (reach === 'out' ? depth : 1))
      return { kind: 'box', center: bound(half, body), size: vec(size) }
    }
    case 'flat': {
      const side = ACROSS[reach].clone().multiplyScalar(thick)
      return { kind: 'flat', points: [zero, bound(tip, body), vec(tip.clone().add(side)), vec(side)], thick: 0.02 }
    }
  }
}

/** The parts and chains of 「빈 몸에서 시작」: one plan part per 06 part, straight along its reach (design 2-3). */
function emptyBody(measured: Measured, choices: BodyChoices, chains: ChainChoice[], contacts: { part: string; way: ContactWay }[]): Raw[] {
  const defaults = partDefaults(measured, chains, contacts.map((c) => c.part))
  const person = PERSON_BENDS.every((id) => measured.order.includes(id))
  const chainOf = (id: string) => chains.find((c) => c.parts.includes(id) || c.web?.includes(id))
  const tips = new Map<string, { tip: Vector3; body: string | null }>()
  const turns = new Map<string, Quaternion>()
  const thick = new Map<string, number>()
  const parts: Raw[] = []
  for (const id of measured.order) {
    const m = lead(measured, id)
    const pick = { ...defaults[id], ...(choices.parts?.[id] ?? {}) }
    const drawn = new Vector3(m.drawn.x, m.drawn.y, m.drawn.z)
    const top = m.planParent === null
    const torso = top ? rootBox(measured, m, pick.depth) : null
    const tip = torso ? torso.center.clone().multiplyScalar(2) : WAY[pick.reach].clone().multiplyScalar(m.length)
    const turn = top || drawn.lengthSq() < 1e-9 ? new Quaternion() : new Quaternion().setFromUnitVectors(drawn.clone().normalize(), WAY[pick.reach])
    const body = chainOf(id)?.name ?? null
    tips.set(id, { tip, body })
    turns.set(id, turn)
    thick.set(id, m.thick * pick.depth)
    let joint: Raw
    if (top) joint = { x: 0, y: r3(Math.max(0, -drawn.y)), z: 0 }
    else if (m.next && tips.has(m.planParent!)) {
      const parentTip = tips.get(m.planParent!)!
      joint = bound(parentTip.tip, parentTip.body)
    } else {
      const parent = lead(measured, m.planParent!)
      const offset = measuredOffset(measured, parent, m).applyQuaternion(turns.get(m.planParent!)!)
      if (m.pair && !parent.pair) offset.x += (thick.get(m.planParent!) ?? 0) / 2
      joint = vec(offset)
    }
    parts.push({
      id, label: pick.label?.trim() || m.label, parent: m.planParent, ...(m.pair ? { pair: true } : {}), kind: pick.kind,
      ...(pick.kind === 'bend' && pick.bend ? { angles: [bendAngle(pick.reach, pick.bend, person && PERSON_BENDS.includes(id))] } : {}),
      joint, tip: bound(tip, body), shapes: [torso ? torsoShape(pick.shape, torso) : shapeOf(pick.shape, tip, pick.reach, m.thick, pick.depth, top, body)]
    })
  }
  return parts
}

/** The top part's box: its painted cells unprojected (design 2-2), as deep as the smaller of its width and height. */
function rootBox(measured: Measured, m: MeasuredPart, depth: number): { center: Vector3; size: Vector3 } {
  const camera = cameraFor(measured.view)
  const box = m.box ?? { left: m.joint.x - 0.5, top: m.joint.y - 0.5, right: m.joint.x - 0.5, bottom: m.joint.y - 0.5 }
  const cx = (box.left + box.right + 1) / 2, cy = (box.top + box.bottom + 1) / 2
  const center = unproject(camera, measured.view.elevation, cx - m.joint.x, cy - m.joint.y, measured.unit)
  const w = (box.right - box.left + 1) / measured.unit
  const h = unproject(camera, measured.view.elevation, 0, box.bottom - box.top + 1, measured.unit).length()
  const r = camera.r
  const across = new Vector3(Math.abs(r.z), 0, Math.abs(r.x))
  const size = new Vector3(Math.abs(r.x) * w, h, Math.abs(r.z) * w).add(across.multiplyScalar(Math.min(w, h) * depth))
  return { center, size }
}

function torsoShape(shape: PartShape, torso: { center: Vector3; size: Vector3 }): Raw {
  const { center, size } = torso
  const long = size.x >= size.y && size.x >= size.z ? new Vector3(size.x, 0, 0) : size.z >= size.y ? new Vector3(0, 0, size.z) : new Vector3(0, size.y, 0)
  const short = Math.min(...[size.x, size.y, size.z].filter((n) => n > 0))
  const half = long.clone().multiplyScalar(0.5).sub(long.clone().normalize().multiplyScalar(short / 2))
  switch (shape) {
    case 'box': case 'flat': return { kind: 'box', center: vec(center), size: vec(size) }
    case 'sphere': return { kind: 'sphere', center: vec(center), r: r3(Math.max(size.x, size.y, size.z) / 2) }
    case 'capsule': case 'cylinder': return { kind: shape, a: vec(center.clone().sub(half)), b: vec(center.clone().add(half)), r: r3(short / 2) }
  }
}

/**
 * The narrowed ranges (design 2-4: 좁히기만): each part's first angle that moves its tip, inside the range its joint
 * kind (and 굽는 쪽) gives it; a wider one is refused in words.
 */
function withRanges(doc: Raw, choices: BodyChoices, what: string): Raw {
  const plan = readBodyPlan(doc, what)
  const ranged = Object.entries(choices.parts ?? {}).filter(([, c]) => c.range)
  if (!ranged.length) return doc
  const out = structuredClone(doc)
  for (const [id, c] of ranged) {
    const angle = searchAngles(plan, id)[0]
    if (!angle) throw new Error(`${id}: 이 관절에는 좁힐 각도가 없습니다`)
    const { min, max } = c.range!
    if (min < angle.min || max > angle.max) throw new Error(`${id}: ${angle.label} 범위는 ${angle.min}–${angle.max} 안에서만 좁힙니다`)
    const raw = (out.parts as Raw[]).find((p) => p.id === id)!
    const own = ((raw.angles as Raw[] | undefined) ?? []).filter((a) => a.name !== angle.name)
    const was = ((raw.angles as Raw[] | undefined) ?? []).find((a) => a.name === angle.name)
    raw.angles = raw.kind === undefined
      ? ((raw.angles as Raw[]).map((a) => (a.name === angle.name ? { ...a, min, max } : a)))
      : [...own, { ...(was ?? {}), name: angle.name, min, max }]
  }
  readBodyPlan(out, what)
  return out
}

/** The child's joint from its parent's, in model axes, as drawn (the screen plane of design 2-2). */
function measuredOffset(measured: Measured, parent: MeasuredPart, child: MeasuredPart): Vector3 {
  return unproject(cameraFor(measured.view), measured.view.elevation, child.joint.x - parent.joint.x, child.joint.y - parent.joint.y, measured.unit)
}

function chainDoc(c: ChainChoice, pair: boolean): Raw {
  const base: Raw = { kind: c.kind, name: c.name, ...(pair ? { pair: true } : {}) }
  switch (c.kind) {
    case 'limb': return { ...base, parts: c.parts.slice(0, 2) }
    case 'segments': return { ...base, parts: c.parts, spread: c.spread ?? 'tip' }
    case 'wing': return { ...base, parts: c.parts, web: c.web ?? [] }
    case 'fin': return { ...base, parts: c.parts }
    case 'wheel': return { ...base, part: c.parts[0], phases: 0, spokes: 4 }
    case 'rigid': return { ...base, part: c.parts[0] }
  }
}

/**
 * The plan document the choices make (design 2-3, 2-4). 「틀에서 시작」: the built-in plan written out as parts, the
 * parts 06 also has sized to it (`size`), the parts 06 alone has added through the editor's own 부위 더하기.
 */
export function buildBodyPlan(input: PartsInput, choices: BodyChoices, start: BodyStart, id: string): Raw {
  const measured = measureParts(input)
  const template = start ? readBodyPlan(builtInBodyPlanSource(start.template, latestBodyPlan(start.template)!.version), start.template) : null
  const problem = choicesProblem(measured, choices, template)
  if (problem) throw new Error(problem)
  return start ? fromTemplate(input, measured, choices, start) : fromParts(input, measured, choices, id)
}

function fromParts(input: PartsInput, measured: Measured, choices: BodyChoices, id: string): Raw {
  const chains = choices.chains ?? defaultChains(input, measured)
  const contacts = (choices.contacts ?? lowestParts(measured).map((part) => ({ part, way: 'plant' as const })))
    .filter((c): c is { part: string; way: ContactWay } => c.way !== 'none')
  const ground = choices.ground ?? (contacts.length ? 'floor' : 'none')
  const parts = emptyBody(measured, choices, chains, contacts)
  const pairOf = (pid: string) => /_l(?=_|$)/.test(pid) && measured.parts.some((m) => m.planId === pid && m.pair)
  const body = chains.map((c) => ({ id: c.name, label: `${c.name} 길이`, min: BODY_RANGE[0], max: BODY_RANGE[1], value: 1 }))
  const doc: Raw = {
    kind: 'body', id, label: choices.label.trim(), version: 1, geometry: 'parts', from: null, ground, body, parts,
    chains: chains.map((c) => chainDoc(c, pairOf(c.parts[0]))),
    contacts: contacts.map((c) => ({ part: c.part, way: c.way, ...(pairOf(c.part) ? { pair: true } : {}) }))
  }
  return withRanges(doc, choices, '부위로 지은 몸 틀')
}

/** A part's 3D length and width in its plan's own sizes (the zero pose 1 high), for 「틀에서 시작」. */
function geometrySize(g: StraightPart): { length: number; thick: number } {
  const prim = g.prims.find((p) => !p.mark)
  const thick = !prim ? 0 : prim.kind === 'capsule' || prim.kind === 'cylinder' || prim.kind === 'sphere' ? prim.r * 2
    : prim.kind === 'box' ? Math.min(...[prim.half.x, prim.half.y, prim.half.z].map((h) => h * 2).filter((_, i) => Math.abs([g.tip.x, g.tip.y, g.tip.z][i]) < 1e-6).concat([Infinity]))
      : prim.thick
  return { length: g.tip.length(), thick: Number.isFinite(thick) ? thick : 0 }
}

function fromTemplate(input: PartsInput, measured: Measured, choices: BodyChoices, start: NonNullable<BodyStart>): Raw {
  let doc = toParts(structuredClone(builtInBodyPlanSource(start.template, latestBodyPlan(start.template)!.version)!))
  const plan = readBodyPlan(doc, start.template)
  const geometry = new Map(templateGeometry(plan, {}).map((g) => [g.id, g]))
  doc = { ...doc, label: choices.label.trim(), from: { id: start.template, version: latestBodyPlan(start.template)!.version } }
  // The parts both have: their size follows 06 (length and width over the plan's, 0.3–3).
  const clamp = (n: number) => Math.min(3, Math.max(0.3, Math.round(n * 100) / 100))
  const planIds = new Set(plan.parts.map((p) => p.id))
  /** A 06 part cut over several plan parts (생쥐 몸통: spine과 chest) says nothing about one of them. */
  const covers = (m: MeasuredPart) => new Set(m.bones.map(planPartId).filter((id) => planIds.has(id) && id !== m.planId)).size > 0
  for (const raw of doc.parts as Raw[]) {
    const g = geometry.get(String(raw.id))
    if (!g || !measured.order.includes(String(raw.id))) continue
    const m = lead(measured, String(raw.id))
    if (m.planParent === null || covers(m)) continue
    const own = geometrySize(g)
    const length = own.length > 1e-6 ? clamp(m.length / own.length) : 1
    const thick = own.thick > 1e-6 ? clamp(m.thick / own.thick) : 1
    if (Math.abs(length - 1) >= 0.05 || Math.abs(thick - 1) >= 0.05) raw.size = { length, thick }
  }
  // The parts 06 alone has, through 부위 더하기 (its checks and words), parents first.
  const rawUnit = rawToNormal(plan)
  const added = measured.order.filter((pid) => !plan.parts.some((p) => p.id === pid))
  const defaults = partDefaults(measured, choices.chains ?? [], [])
  for (const pid of added) {
    const m = lead(measured, pid)
    const parentId = m.planParent
    if (!parentId) throw new Error(`부위 단계의 맨 위 부위 ${m.id}가 ${start.template} 틀에 없습니다`)
    const pick = { ...defaults[pid], ...(choices.parts?.[pid] ?? {}) }
    const parent = lead(measured, parentId)
    const along = parent.length > 1e-9
      ? ((m.joint.x - parent.joint.x) * (parent.tip.x - parent.joint.x) + (m.joint.y - parent.joint.y) * (parent.tip.y - parent.joint.y)) /
        Math.max(1e-9, (parent.tip.x - parent.joint.x) ** 2 + (parent.tip.y - parent.joint.y) ** 2)
      : 1
    const edited = editStructure(doc, { type: 'addPart', part: {
      parent: parentId, id: pid, label: pick.label?.trim() || m.label,
      shape: pick.shape, kind: pick.kind, length: Math.max(0.01, Math.min(5, m.length / rawUnit)), thick: Math.max(0.005, Math.min(5, m.thick / rawUnit)),
      way: pick.reach, attach: Math.min(1, Math.max(0, along)), pair: m.pair, bind: null
    } })
    doc = edited.document
    const part = (doc.parts as Raw[]).at(-1)!
    if (pick.kind === 'bend' && pick.bend) part.angles = [bendAngle(pick.reach, pick.bend)]
  }
  for (const c of choices.chains ?? []) {
    const pair = c.parts.some((pid) => measured.parts.some((m) => m.planId === pid && m.pair))
    doc = { ...doc, chains: [...(doc.chains as Raw[]), chainDoc(c, pair)] }
  }
  return withRanges(doc, choices, '틀에서 지은 몸 틀')
}

/** How much the plan's raw sizes (`length` in 부위 더하기) are scaled to stand 1 high. */
function rawToNormal(plan: MannequinTemplate): number {
  const normal = templateGeometry(plan, {})
  let best = 1
  let longest = 0
  for (const g of normal) {
    const def = plan.parts.find((p) => p.id === g.id)
    if (!def?.build) continue
    const t = def.build.tip
    const at = (e: unknown) => typeof e === 'number' ? e : Object.entries(e as Record<string, number>).reduce((s, [k, n]) => s + n * (k === '1' ? 1 : plan.body.find((b) => b.id === k)?.value ?? 0), 0)
    const rawLength = Math.hypot(at(t.x), at(t.y), at(t.z))
    const length = g.tip.length()
    if (rawLength > longest && length > 1e-9) {
      longest = rawLength
      best = length / rawLength
    }
  }
  return best
}

// ── 기준 자세와 맞춤 (design 2-5) ───────────────────────────

/** Which plan side a 06 side stands for: the twin nearer the camera in the zero pose. */
function sideFor(view: MannequinFit['view'], side: 'near' | 'far'): 'l' | 'r' {
  const towardCamera = Math.sin((view.azimuth * Math.PI) / 180)
  const leftNear = towardCamera > 1e-6
  return (side === 'near') === leftNear ? 'l' : 'r'
}

/** The plan part (with its side) each 06 part stands for. */
export function partTargets(measured: Measured, view: MannequinFit['view'], plan: MannequinTemplate): Map<string, MeasuredPart> {
  const out = new Map<string, MeasuredPart>()
  for (const m of measured.parts) {
    if (!plan.parts.some((p) => p.id === m.planId)) continue
    if (!m.pair || !m.side) {
      out.set(m.planId, m)
      continue
    }
    const side = measured.front ? (m.side === 'near' ? 'l' : 'r') : sideFor(view, m.side)
    const id = side === 'l' ? m.planId : rightName(m.planId)
    out.set(id, m)
  }
  return out
}

interface Forward {
  geometry: Map<string, StraightPart>
  world: (pose: MannequinPose, id: string) => Matrix4
}

function forward(plan: MannequinTemplate, body: Record<string, number>): Forward {
  const geometry = new Map(templateGeometry(plan, body).map((g) => [g.id, g]))
  const world = (pose: MannequinPose, id: string): Matrix4 => {
    const def = plan.parts.find((p) => p.id === id)!
    const local = partLocal(def, geometry.get(id)!, pose, {})
    return def.parent ? world(pose, def.parent).multiply(local) : local
  }
  return { geometry, world }
}

/** The first two angles that move a part's tip (no twist or spin). */
function searchAngles(plan: MannequinTemplate, id: string): AngleDef[] {
  return (plan.parts.find((p) => p.id === id)?.angles ?? []).filter((a) => a.name !== 'twist' && a.name !== 'spin').slice(0, 2)
}

/**
 * The 04 pose as the model's rest pose: root to tips, each part's first two angles searched together (5°, then 1°
 * around the best) for the projected joint → tip nearest the drawn one. Parts 06 does not show keep 0.
 */
export function searchRest(plan: MannequinTemplate, measured: Measured, view: MannequinFit['view'], scale: number, oneSide: string[] = []): MannequinPose {
  const camera = cameraFor(view)
  const fk = forward(plan, {})
  const targets = partTargets(measured, view, plan)
  const pose: MannequinPose = {}
  const screen = (p: Vector3) => ({ x: p.dot(camera.r) * scale, y: -p.dot(camera.u) * scale })
  // An 06 part over several plan parts (머리 over 목 and 머리, 꼬리 over 꼬리 1–3) is one run: each of its parts, parents
  // first, turns so the run's end lands on the drawn tip, measured from the run's first joint.
  const index = new Map(plan.parts.map((p, i) => [p.id, i]))
  const runOf = new Map<string, { target: MeasuredPart; parts: string[] }>()
  for (const [id, target] of targets) {
    const side = (pid: string) => (id === target.planId ? pid : rightName(pid))
    const parts = [...new Set([id, ...target.bones.map((b) => side(planPartId(b)))])].filter((pid) => index.has(pid)).sort((a, b) => index.get(a)! - index.get(b)!)
    const run = { target, parts }
    for (const pid of parts) if (!targets.has(pid) || pid === id) runOf.set(pid, run)
  }
  for (const def of plan.parts) {
    const run = runOf.get(def.id)
    const angles = searchAngles(plan, def.id)
    if (!def.parent || !run || !angles.length) continue
    const { target, parts } = run
    const want = { x: target.tip.x - target.joint.x, y: target.tip.y - target.joint.y }
    const last = parts[parts.length - 1]
    const tip = fk.geometry.get(last)!.tip
    const error = (values: number[]): number => {
      const trial = { ...pose }
      angles.forEach((a, i) => { trial[`${def.id}.${a.name}`] = values[i] })
      const m = fk.world(trial, last)
      const s = screen(tip.clone().applyMatrix4(m).sub(new Vector3().applyMatrix4(fk.world(trial, parts[0]))))
      // A little for every degree, so of two equal fits the smaller turn wins (raise over a sideways spread).
      return (s.x - want.x) ** 2 + (s.y - want.y) ** 2 + 0.01 * values.reduce((sum, v) => sum + Math.abs(v), 0)
    }
    const grid = (a: AngleDef, centre: number | null, step: number): number[] => {
      const lo = centre === null ? a.min : Math.max(a.min, centre - 5)
      const hi = centre === null ? a.max : Math.min(a.max, centre + 5)
      const out: number[] = []
      for (let x = lo; x <= hi + 1e-9; x += step) out.push(Math.round(x))
      return out.length ? out : [0]
    }
    let best = angles.map(() => 0)
    let bestError = error(best)
    for (const step of [5, 1]) {
      const centre = step === 5 ? null : best
      const first = grid(angles[0], centre ? centre[0] : null, step)
      const second = angles[1] ? grid(angles[1], centre ? centre[1] : null, step) : [0]
      for (const a of first) for (const b of second) {
        const values = angles[1] ? [a, b] : [a]
        const e = error(values)
        if (e < bestError - 1e-9) {
          bestError = e
          best = values
        }
      }
    }
    angles.forEach((a, i) => { if (best[i] !== 0) pose[`${def.id}.${a.name}`] = best[i] })
  }
  // 한쪽만 그려짐: the hidden twin takes the drawn one's angles.
  for (const id of oneSide) {
    const drawn = [...targets.keys()].find((k) => k === id || k === rightName(id))
    if (!drawn) continue
    const other = drawn === id ? rightName(id) : id
    for (const [key, value] of Object.entries(pose)) if (key.startsWith(`${drawn}.`)) pose[`${other}.${key.slice(drawn.length + 1)}`] = value
  }
  return pose
}

/**
 * The model fit of a plan over the 06 rig (design 1-4의 3): the rest pose searched, the scale from the 3D lengths
 * (median cells per model unit), the ground putting the model's joints on the drawn ones on average.
 */
export function fitFromParts(plan: MannequinTemplate, input: PartsInput, oneSide: string[] = []): MannequinFit {
  const measured = measureParts(input)
  const fk = forward(plan, {})
  const targets = partTargets(measured, input.view, plan)
  const ratios = [...targets].flatMap(([id, m]) => {
    const g = fk.geometry.get(id)
    const length = g?.tip.length() ?? 0
    return length > 1e-6 && m.length > 1e-6 ? [(m.length * measured.unit) / length] : []
  })
  // 빈 몸에서 시작: every size was measured in 05 키, so the plan's own 키 (the zero pose 1 high) sets the scale.
  const scale = Math.round((plan.from ? median(ratios) || measured.unit : measured.unit / rawToNormal(plan)) * 1000) / 1000
  const rest = searchRest(plan, measured, input.view, scale, oneSide)
  const base: MannequinFit = { template: plan.id, templateVersion: plan.version, body: {}, joints: {}, extras: [], rest, view: { ...input.view }, scale, ground: { x: 0, y: 0 } }
  const model = posedModel(base)
  const camera = cameraFor(input.view)
  const shifts = [...targets].flatMap(([id, m]) => {
    const world = model.world.get(id)
    if (!world) return []
    const s = toScreen(base, camera, new Vector3().applyMatrix4(world))
    return [{ x: m.joint.x - s.x, y: m.joint.y - s.y }]
  })
  const ground = shifts.length
    ? { x: r3(median(shifts.map((s) => s.x))), y: r3(median(shifts.map((s) => s.y))) }
    : { x: input.width / 2, y: input.skeleton.groundY + 1 }
  // The 모형 cannot be confirmed off the canvas (이어서: the joints matched on average left the feet under it): the model
  // moves back inside, where it fits.
  const bounds = screenBounds({ ...base, ground }, model)
  const inside = (low: number, high: number, size: number): number => (high - low > size ? 0 : low < 0 ? -low : high > size ? size - high : 0)
  return { ...base, ground: { x: r3(ground.x + inside(bounds.left, bounds.right, input.width)), y: r3(ground.y + inside(bounds.top, bounds.bottom, input.height)) } }
}

// ── 떨어짐 검사 (design 5절 2) ──────────────────────────────

function segmentDistance(p: Vector3, a: Vector3, b: Vector3): number {
  const ab = b.clone().sub(a)
  const t = ab.lengthSq() > 1e-12 ? Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / ab.lengthSq())) : 0
  return p.distanceTo(a.clone().add(ab.multiplyScalar(t)))
}

/** How far a point (in the part's frame) is outside one shape; 0 inside. */
function primDistance(p: Vector3, prim: SolidPrim): number {
  switch (prim.kind) {
    case 'capsule': case 'cylinder': return Math.max(0, segmentDistance(p, prim.a, prim.b) - prim.r)
    case 'sphere': return Math.max(0, p.distanceTo(prim.center) - prim.r)
    case 'box': {
      const d = p.clone().sub(prim.center)
      const q = new Vector3(Math.max(0, Math.abs(d.x) - prim.half.x), Math.max(0, Math.abs(d.y) - prim.half.y), Math.max(0, Math.abs(d.z) - prim.half.z))
      return q.length()
    }
    case 'flat': {
      let best = Infinity
      prim.points.forEach((a, i) => { best = Math.min(best, segmentDistance(p, a, prim.points[(i + 1) % prim.points.length])) })
      const inside = prim.planes.every((plane) => plane.n.dot(p) <= plane.d + 1e-9)
      return inside ? 0 : Math.max(0, best - prim.thick / 2)
    }
  }
}

/** Child joints more than `cells` from their parent's surface in the zero pose (cells at the fit's scale). */
export function detachedParts(fit: MannequinFit, plan: MannequinTemplate, cells = 1): { id: string; label: string; cells: number }[] {
  const fk = forward(plan, fit.body)
  const out: { id: string; label: string; cells: number }[] = []
  for (const def of plan.parts) {
    if (!def.parent) continue
    const parent = fk.geometry.get(def.parent)
    const own = fk.geometry.get(def.id)
    if (!parent || !own) continue
    const prims = parent.prims.filter((p) => !p.mark)
    if (!prims.length) continue
    const gap = Math.min(...prims.map((prim) => primDistance(own.joint, prim))) * fit.scale
    if (gap > cells) out.push({ id: def.id, label: def.label, cells: Math.round(gap * 10) / 10 })
  }
  return out
}
