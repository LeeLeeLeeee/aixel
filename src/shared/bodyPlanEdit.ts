/**
 * M11f 몸 틀 직접 편집 (design v4 2-8): the structural edits of a user plan's draft, on the plan document as written
 * (a 좌우 짝 once, for both sides). Each answers the changed document and the words its undo step shows; the plan's
 * own checks (`readBodyPlan`, the same chain rules as reading a plan) run on the result and refuse it in words.
 *
 * A plan sized by the app's v1 code (`humanoid-v1`, `quadruped-v1`) is first written out as parts (`toParts`): every
 * joint, tip and shape as a sum of body values, angles as they were, so the body looks the same and parts can be added.
 */
import { readBodyPlan, rightName } from './bodyPlan'
import {
  CHAIN_KINDS, CONTACT_WAYS, CURL_NAMES, JOINT_KINDS, controlKey, partDef, partTurns, plainGeometry, resolvePose, writtenGeometry,
  type ChainSpec, type ContactWay, type Expr, type JointKind, type PartBuild, type MannequinPose, type MannequinTemplate, type ShapeSpec, type Vec3Expr
} from './mannequin'
import { bodyValues, exprValue, rawGeometry, type SolidPrim } from './mannequinModel'
import { chainLabel, partLabel } from './partNames'
import type { Vector3 } from 'three'
import { wordJosa } from './korean'

type Raw = Record<string, unknown>

export type PartShape = 'box' | 'capsule' | 'sphere' | 'cylinder' | 'flat'
export const PART_SHAPES: readonly PartShape[] = ['capsule', 'box', 'sphere', 'cylinder', 'flat']
export const SHAPE_WORDS: Record<PartShape, string> = { capsule: '캡슐', box: '상자', sphere: '공', cylinder: '원통', flat: '납작 모양' }
export const JOINT_WORDS: Record<JointKind, string> = { bend: '굽힘', ball: '공 관절', head: '머리', spine: '척추', fixed: '고정', wheel: '바퀴', wing: '날개 뿌리' }
export const CHAIN_WORDS: Record<ChainSpec['kind'], string> = { limb: '두 마디', segments: '여러 마디', wing: '날개', fin: '지느러미', wheel: '바퀴', rigid: '단단한 부품' }
export const CONTACT_WORDS: Record<ContactWay, string> = { plant: '디딤', slide: '미끄러짐', roll: '구름' }
export type Reach = 'down' | 'forward' | 'back' | 'out' | 'up'
export const REACH_WORDS: Record<Reach, string> = { down: '아래', forward: '앞', back: '뒤', out: '옆', up: '위' }

export interface NewPart {
  parent: string
  id: string
  label: string
  shape: PartShape
  kind: JointKind
  /** 키 단위 at the plan's default body values (before the body is scaled to height 1). */
  length: number
  thick: number
  way: Reach
  /** Where on the parent, from its joint (0) to its tip (1). */
  attach: number
  pair: boolean
  /** A body value the length follows (「팔 길이」에 묶기), or null for a fixed length. */
  bind: string | null
  autoChain?: boolean
}

export interface NewChain {
  kind: ChainSpec['kind']
  name: string
  /** Parts in order, the first nearest the body (one for 바퀴 and 단단한 부품). */
  parts: string[]
  /** 날개 막. */
  web: string[]
  spread: 'even' | 'tip'
  pair: boolean
}

export type BodyPlanStructureEdit =
  | { type: 'addPart'; part: NewPart }
  | { type: 'removePart'; part: string; children: boolean }
  | { type: 'chain'; chain: NewChain }
  | { type: 'removeChain'; name: string }
  | { type: 'contact'; part: string; way: ContactWay | null }
  | { type: 'control'; id: string; label: string; pair: boolean; pose: MannequinPose }
  | { type: 'removeControl'; id: string }
  /** M12d: a part already in the plan turned to reach `way` (its children with it), set on its parent at `attach`, or made deeper. */
  | { type: 'place'; part: string; way?: Reach | { x: number; y: number; z: number }; attach?: number; across?: number; depth?: number }
  /** M31: a part already in the plan drawn as another shape; its length, thickness, joint, tip and children stay. */
  | { type: 'shape'; part: string; shape: PartShape }
  | { type: 'partDetails'; part: string; label?: string; kind?: JointKind | null }
  /** W232 「벤드」: the part (with its 좌우 짝) bends into an arc along its length, or is stiff again. */
  | { type: 'curl'; part: string; on: boolean }

export interface Edited {
  document: Raw
  /** The undo step's words: 「부위 더하기: 날개 1」. */
  reason: string
}

const ID = /^[a-z][a-z0-9_]{0,39}$/
/** U5: a written part's name, and a chain's, for undo steps and refusals (ids stay in the plan). */
const labelIn = (parts: readonly Raw[], id: string): string => String(parts.find((p) => p.id === id)?.label ?? partLabel(id))
const chainIn = (parts: readonly Raw[], c: Raw): string =>
  chainLabel(String(c.name), [...((c.parts as string[] | undefined) ?? []), ...(typeof c.part === 'string' ? [c.part] : [])].map((id) => labelIn(parts, id)))
const round = (n: number): number => Math.round(n * 1e9) / 1e9
const clone = <T>(v: T): T => structuredClone(v)

// ── 식 ──────────────────────────────────────────────────────

function terms(e: Expr): Record<string, number> {
  return typeof e === 'number' ? (e === 0 ? {} : { 1: e }) : { ...e }
}

function tidy(t: Record<string, number>): Expr {
  const out: Record<string, number> = {}
  for (const [k, n] of Object.entries(t)) if (round(n) !== 0) out[k] = round(n)
  const keys = Object.keys(out)
  if (!keys.length) return 0
  if (keys.length === 1 && keys[0] === '1') return out['1']
  return out
}

export function addExpr(a: Expr, b: Expr): Expr {
  const out = terms(a)
  for (const [k, n] of Object.entries(terms(b))) out[k] = (out[k] ?? 0) + n
  return tidy(out)
}

export function scaleExpr(a: Expr, k: number): Expr {
  return tidy(Object.fromEntries(Object.entries(terms(a)).map(([id, n]) => [id, n * k])))
}

const addVec = (a: Vec3Expr, b: Vec3Expr): Vec3Expr => ({ x: addExpr(a.x, b.x), y: addExpr(a.y, b.y), z: addExpr(a.z, b.z) })
const scaleVec = (a: Vec3Expr, k: number): Vec3Expr => ({ x: scaleExpr(a.x, k), y: scaleExpr(a.y, k), z: scaleExpr(a.z, k) })

// ── 부위 식으로 펼치기 ──────────────────────────────────────

/**
 * A plan document sized by v1 code written out as parts. The v1 math is a sum of body values times numbers plus a
 * number (design 2-2), so each coordinate is read back by sizing once with every body value 0 and once per value at 1.
 * The right side of a pair is the left mirrored, as `readBodyPlan` makes it.
 */
export function toParts(document: Raw): Raw {
  if (plainGeometry(document.geometry) === 'parts') return document
  const plan = readBodyPlan(document, '몸 틀')
  const ids = plan.body.map((b) => b.id)
  const zero = Object.fromEntries(ids.map((id) => [id, 0]))
  const base = rawGeometry(plan, zero)
  const unit = ids.map((id) => rawGeometry(plan, { ...zero, [id]: 1 }))
  const expr = (part: string, read: (g: ReturnType<typeof rawGeometry>[string]) => number): Expr => {
    const c = read(base[part])
    const t: Record<string, number> = { 1: c }
    ids.forEach((id, i) => { t[id] = read(unit[i][part]) - c })
    return tidy(t)
  }
  const vec = (part: string, read: (g: ReturnType<typeof rawGeometry>[string]) => Vector3): Vec3Expr => ({
    x: expr(part, (g) => read(g).x), y: expr(part, (g) => read(g).y), z: expr(part, (g) => read(g).z)
  })
  const shapes = (part: string): ShapeSpec[] => base[part].prims.map((prim, i) => {
    type G = ReturnType<typeof rawGeometry>[string]
    const box = (g: G) => g.prims[i] as Extract<SolidPrim, { kind: 'box' }>
    const round2 = (g: G) => g.prims[i] as Extract<SolidPrim, { kind: 'capsule' | 'cylinder' }>
    const ball = (g: G) => g.prims[i] as Extract<SolidPrim, { kind: 'sphere' }>
    const flat = (g: G) => g.prims[i] as Extract<SolidPrim, { kind: 'flat' }>
    const mark = prim.mark ? { mark: true } : {}
    switch (prim.kind) {
      case 'box': return { kind: 'box', center: vec(part, (g) => box(g).center), size: scaleVec(vec(part, (g) => box(g).half), 2), ...mark }
      case 'capsule': return { kind: 'capsule', a: vec(part, (g) => round2(g).a), b: vec(part, (g) => round2(g).b), r: expr(part, (g) => round2(g).r) }
      case 'cylinder': return { kind: 'cylinder', a: vec(part, (g) => round2(g).a), b: vec(part, (g) => round2(g).b), r: expr(part, (g) => round2(g).r), ...mark }
      case 'sphere': return { kind: 'sphere', center: vec(part, (g) => ball(g).center), r: expr(part, (g) => ball(g).r), ...mark }
      case 'flat': return { kind: 'flat', points: prim.points.map((_, j) => vec(part, (g) => flat(g).points[j])), thick: expr(part, (g) => flat(g).thick), ...mark }
    }
  })
  const raw = (document.parts as Raw[])
  const parts: Raw[] = []
  for (const def of plan.parts) {
    if (def.side === 'r' && partDef(plan, def.id.replace(/_r(?=_|$)/, '_l'))) continue
    const pair = def.side === 'l' && partDef(plan, rightName(def.id)) !== undefined
    const size = raw.find((p) => p.id === def.id)?.size as PartSize | undefined
    const rightSize = pair ? raw.find((p) => p.id === rightName(def.id))?.size as PartSize | undefined : undefined
    const right = rightSize ?? DEFAULT_PART_SIZE
    const left = size ?? DEFAULT_PART_SIZE
    parts.push({
      id: def.id, label: pair ? def.label.replace(/^왼 ?/, '') : def.label, parent: def.parent, ...(pair ? { pair: true } : {}),
      joint: vec(def.id, (g) => g.joint), tip: vec(def.id, (g) => g.tip), shapes: shapes(def.id),
      angles: def.angles.map((a) => ({ ...a })), ...(def.curl ? { curl: true } : {}), move: def.move,
      ...(plan.slots[def.id] ? { slot: plan.slots[def.id] } : {}), ...(size ? { size } : {}),
      ...(pair && (left.length !== right.length || left.thick !== right.thick) ? { rightSize: right } : {})
    })
  }
  const paired = (id: string, list: readonly string[]): boolean => /_l(?=_|$)/.test(id) && list.includes(rightName(id))
  const limbs = Object.entries(plan.chains)
  const chainNames = limbs.map(([name]) => name)
  const chains = limbs.flatMap(([name, two]) => {
    if (/_r(?=_|$)/.test(name) && chainNames.includes(name.replace(/_r(?=_|$)/, '_l'))) return []
    return [{ kind: 'limb', name, parts: [...two], ...(paired(name, chainNames) ? { pair: true } : {}) }]
  })
  const contacts = plan.contacts.flatMap((part) => {
    if (/_r(?=_|$)/.test(part) && plan.contacts.includes(part.replace(/_r(?=_|$)/, '_l'))) return []
    return [{ part, way: 'plant', ...(paired(part, plan.contacts) ? { pair: true } : {}) }]
  })
  const out: Raw = {
    ...clone(document), geometry: writtenGeometry('parts', parts.some((p) => p.curl)), parts, chains, contacts, sidePairs: plan.sidePairs.map((p) => ({ ...p })),
    ground: document.ground ?? 'floor'
  }
  delete out.slots
  return out
}

type PartSize = { length: number; thick: number }
const DEFAULT_PART_SIZE: PartSize = { length: 1, thick: 1 }

export function resizeBodyPart(document: Raw, id: string, size: PartSize, axis?: keyof PartSize): Raw {
  const out = toParts(structuredClone(document))
  const part = (out.parts as Raw[]).find((p) => p.id === writtenId(out.parts as Raw[], id))
  if (!part) throw new Error(`부위가 없습니다: ${id}`)
  const right = part.rightSize as PartSize | undefined
  if (size.length === 1 && size.thick === 1) delete part.size
  else part.size = size
  const rightSize = right && axis ? { ...right, [axis]: size[axis] } : size
  if (rightSize.length === size.length && rightSize.thick === size.thick) delete part.rightSize
  else part.rightSize = rightSize
  return out
}

// ── 편집 ────────────────────────────────────────────────────

export const WAY: Record<Reach, [number, number, number]> = { down: [0, -1, 0], up: [0, 1, 0], forward: [0, 0, 1], back: [0, 0, -1], out: [1, 0, 0] }
/** The second side of a 납작 모양: across the reach, flat for wings and legs, upright for tails. */
const ACROSS_WAY: Record<Reach, [number, number, number]> = { down: [0, 0, -1], up: [0, 0, -1], forward: [0, -1, 0], back: [0, -1, 0], out: [0, 0, -1] }

const along = (dir: [number, number, number], e: Expr): Vec3Expr => ({ x: scaleExpr(e, dir[0]), y: scaleExpr(e, dir[1]), z: scaleExpr(e, dir[2]) })

/** Half the parent's width across the body (its first shape), so a 좌우 짝 starts at its side, not inside it. */
function halfWidth(parent: Raw): Expr {
  const shape = (parent.shapes as Raw[] | undefined)?.[0]
  if (!shape) return 0
  switch (shape.kind) {
    case 'box': return scaleExpr((shape.size as Vec3Expr).x, 0.5)
    case 'capsule': case 'sphere': case 'cylinder': return shape.r as Expr
    default: return 0
  }
}

function addPart(document: Raw, p: NewPart): Edited {
  const out = toParts(clone(document))
  const parts = out.parts as Raw[]
  const parent = parts.find((q) => q.id === p.parent)
  if (!parent) throw new Error('붙일 부모 부위를 골라 주세요')
  if (!p.label.trim()) throw new Error('부위 이름을 적어 주세요')
  if (!PART_SHAPES.includes(p.shape)) throw new Error(`모르는 모양 ${p.shape}`)
  if (!JOINT_KINDS.includes(p.kind)) throw new Error(`모르는 관절 종류 ${p.kind}`)
  if (!(p.length > 0 && p.length <= 5)) throw new Error('길이는 0보다 크고 5 이하입니다')
  if (!(p.thick > 0 && p.thick <= 5)) throw new Error('굵기는 0보다 크고 5 이하입니다')
  if (!(p.attach >= 0 && p.attach <= 1)) throw new Error('붙는 자리는 부모 길이의 0–1입니다')
  let id = p.id.trim()
  if (!ID.test(id)) throw new Error('부위 id는 영문 소문자로 시작하고 영문 소문자, 숫자, _만 씁니다')
  if (p.pair && !/_l(?=_|$)/.test(id)) id = `${id}_l`
  if (!p.pair && /_[lr](?=_|$)/.test(id)) throw new Error('좌우 짝이 아닌 부위 id에는 _l, _r을 넣지 않습니다')
  const body = (out.body as Raw[]).find((b) => b.id === p.bind)
  if (p.bind && !body) throw new Error(`체형 값이 없습니다: ${p.bind}`)
  const length: Expr = body ? { [p.bind as string]: round(p.length / (body.value as number)) } : round(p.length)
  const t = round(p.thick)
  const tip = along(WAY[p.way], length)
  const shape = ((): ShapeSpec => {
    const zero = { x: 0, y: 0, z: 0 }
    switch (p.shape) {
      case 'capsule': return { kind: 'capsule', a: zero, b: tip, r: round(t / 2) }
      case 'cylinder': return { kind: 'cylinder', a: zero, b: tip, r: round(t / 2) }
      case 'sphere': return { kind: 'sphere', center: scaleVec(tip, 0.5), r: scaleExpr(length, 0.5) }
      case 'box': {
        const d = WAY[p.way]
        const size = { x: d[0] ? scaleExpr(length, 1) : t, y: d[1] ? scaleExpr(length, 1) : t, z: d[2] ? scaleExpr(length, 1) : t }
        return { kind: 'box', center: scaleVec(tip, 0.5), size }
      }
      case 'flat': {
        const side = along(ACROSS_WAY[p.way], t)
        return { kind: 'flat', points: [zero, tip, addVec(tip, side), side], thick: 0.02 }
      }
    }
  })()
  let joint = scaleVec(parent.tip as Vec3Expr, p.attach)
  // A pair on a middle part starts at that part's side.
  if (p.pair && parent.pair !== true) joint = { ...joint, x: addExpr(joint.x, halfWidth(parent)) }
  parts.push({ id, label: p.label.trim(), parent: parent.id, ...(p.pair ? { pair: true } : {}), kind: p.kind, joint, tip, shapes: [shape] })
  const reason = `부위 더하기: ${p.label.trim()}${p.pair ? ' (좌우)' : ''}`
  const chains = out.chains as Raw[]
  if (!p.autoChain || p.attach <= 0 || !parent.parent || parent.kind !== 'bend' || (parent.pair === true) !== p.pair ||
      chains.some((chain) => chain.part === parent.id || (chain.parts as string[] | undefined)?.includes(String(parent.id)))) {
    return { document: out, reason }
  }
  let number = 1
  while (chains.some((chain) => chain.name === `limb_${number}` || chain.name === `limb_${number}_l` || chain.name === `limb_${number}_r`)) number++
  const added = addChain(out, { kind: 'limb', name: `limb_${number}`, parts: [p.parent, id], pair: p.pair, web: [], spread: 'even' })
  return { document: added.document, reason: `${reason} · ${added.reason}` }
}

/** The written id a part of the expanded plan comes from (`wing_r_1` → `wing_l_1` when that one is a pair). */
function writtenId(parts: readonly Raw[], id: string): string {
  const left = id.replace(/_r(?=_|$)/, '_l')
  return left !== id && parts.some((p) => p.id === left && p.pair === true) ? left : id
}

/**
 * A part's 치수 as `sizedParts` applies it to its children's joints (T·p + (L−T)(p·d)d along its tip direction d), or its
 * inverse, on written sums. d is read at the plan's default body values (exact while the tip keeps its direction).
 */
function sizeMap(part: Raw, values: Record<string, number>, inverse: boolean): (e: Vec3Expr) => Vec3Expr {
  const size = part.size as { length: number; thick: number } | undefined
  if (!size) return (e) => e
  const tip = part.tip as Vec3Expr
  const raw = [exprValue(tip.x, values), exprValue(tip.y, values), exprValue(tip.z, values)]
  const n = Math.hypot(...raw)
  const d = n > 1e-6 ? raw.map((c) => c / n) : [0, -1, 0]
  const [T, along] = inverse ? [1 / size.thick, 1 / size.length - 1 / size.thick] : [size.thick, size.length - size.thick]
  return (e) => {
    const dot = addExpr(addExpr(scaleExpr(e.x, d[0]), scaleExpr(e.y, d[1])), scaleExpr(e.z, d[2]))
    const axis = (c: Expr, k: number): Expr => addExpr(scaleExpr(c, T), scaleExpr(dot, along * k))
    return { x: axis(e.x, d[0]), y: axis(e.y, d[1]), z: axis(e.z, d[2]) }
  }
}

export function partBindings(document: Raw, id: string): Set<string> {
  const part = (document.parts as (PartBuild & { id: string })[]).find((entry) => entry.id === id)
  const keys = new Set<string>()
  if (!part) return keys
  const add = (...values: Expr[]): void => {
    for (const value of values) if (typeof value === 'object') {
      Object.keys(value).forEach((key) => { if (key !== '1') keys.add(key) })
    }
  }
  add(...Object.values(part.joint), ...Object.values(part.tip))
  for (const shape of part.shapes) {
    if (shape.kind === 'box') add(...Object.values(shape.center), ...Object.values(shape.size))
    else if (shape.kind === 'flat') add(shape.thick, ...shape.points.flatMap((point) => Object.values(point)))
    else if (shape.kind === 'sphere') add(shape.r, ...Object.values(shape.center))
    else add(shape.r, ...Object.values(shape.a), ...Object.values(shape.b))
  }
  return keys
}

// A shared size belongs to the remaining part only after the others have gone.
function updateBodyValues(before: Raw, after: Raw, changed: string): void {
  const owners = (doc: Raw) => (doc.parts as Raw[]).map(({ id, label }) => ({
    id, label, keys: partBindings(doc, String(id))
  }))
  const old = owners(toParts(before))
  const parts = owners(after)
  after.body = (after.body as Raw[]).flatMap((value) => {
    const key = String(value.id)
    const kept = parts.filter(({ keys }) => keys.has(key))
    const previous = old.filter(({ keys }) => keys.has(key))
    if (!kept.length && previous.length) return []
    if (kept.length !== 1 || !String(value.label).endsWith(' 크기')) return [value]
    if (kept[0].id !== changed && previous.length === 1) return [value]
    return [{ ...value, label: `${kept[0].label} 크기` }]
  })
}

function removePart(document: Raw, partId: string, children: boolean): Edited {
  const out = toParts(clone(document))
  const parts = out.parts as Raw[]
  const part = parts.find((p) => p.id === partId)
  if (!part) throw new Error(`부위가 없습니다: ${partId}`)
  if (part.parent === null || part.parent === undefined) throw new Error('맨 위 부위는 뺄 수 없습니다')
  const gone = new Set([partId])
  if (children) {
    for (const p of parts) if (p.parent && gone.has(String(p.parent))) gone.add(String(p.id))
  } else {
    // The children hang on the removed part's parent where they were (at rest every frame only moves). A part's 치수
    // moves its children's joints (`sizedParts`), so the child's place is the removed part's 치수 applied, then the new
    // parent's 치수 taken back off: J = P.joint + G⁻¹(M(C.joint)).
    const values = Object.fromEntries((out.body as Raw[]).map((b) => [String(b.id), Number(b.value)]))
    const grand = parts.find((p) => p.id === part.parent)
    const own = sizeMap(part, values, false)
    const back = grand ? sizeMap(grand, values, true) : (e: Vec3Expr) => e
    for (const p of parts) {
      if (p.parent !== partId) continue
      p.parent = part.parent
      p.joint = addVec(part.joint as Vec3Expr, back(own(p.joint as Vec3Expr)))
    }
  }
  const isGone = (id: string): boolean => gone.has(writtenId(parts, id))
  out.parts = parts.filter((p) => !gone.has(String(p.id)))
  for (const p of out.parts as Raw[]) if (typeof p.slot === 'string' && isGone(p.slot)) delete p.slot
  const fixed: string[] = []
  // Chains keep their remaining parts when the kind still allows them; otherwise they go.
  const parentOf = (id: string): string | null => (out.parts as Raw[]).find((p) => p.id === id)?.parent as string | null ?? null
  const linked = (ids: readonly string[]): boolean => ids.every((id, i) => i === 0 || parentOf(id) === ids[i - 1])
  out.chains = (out.chains as Raw[]).flatMap((c) => {
    const list = (c.parts as string[] | undefined) ?? []
    const uses = [...list, ...((c.web as string[] | undefined) ?? []), ...(typeof c.part === 'string' ? [c.part] : [])].some(isGone)
    if (!uses) return [c]
    fixed.push(`사슬 ${chainIn(parts, c)}`)
    if (c.kind === 'segments') {
      const left = list.filter((id) => !isGone(id))
      return left.length >= 2 && linked(left) ? [{ ...c, parts: left }] : []
    }
    if (c.kind === 'wing' && !list.some(isGone)) {
      const web = (c.web as string[]).filter((id) => !isGone(id))
      return web.length ? [{ ...c, web }] : []
    }
    return []
  })
  out.contacts = (out.contacts as Raw[]).filter((c) => {
    if (!isGone(String(c.part))) return true
    fixed.push(`닿는 곳 ${labelIn(parts, String(c.part))}`)
    return false
  })
  out.controls = ((out.controls as Raw[] | undefined) ?? []).flatMap((c) => {
    const at = Object.entries(c.at as Record<string, number>)
    const kept = at.filter(([key]) => !isGone(key.slice(0, key.lastIndexOf('.'))))
    if (kept.length === at.length) return [c]
    fixed.push(`조절값 ${String(c.label)}`)
    return kept.length ? [{ ...c, at: Object.fromEntries(kept) }] : []
  })
  if (!(out.controls as Raw[]).length) delete out.controls
  if (Array.isArray(out.sidePairs)) out.sidePairs = (out.sidePairs as Raw[]).filter((p) => !isGone(String(p.left)) && !isGone(String(p.right)))
  const label = String(part.label)
  const more = gone.size > 1 ? ` 외 자식 ${gone.size - 1}개` : ''
  return { document: out, reason: `부위 빼기: ${label}${more}${fixed.length ? ` · 함께 고침: ${fixed.join(', ')}` : ''}` }
}

function addChain(document: Raw, c: NewChain): Edited {
  const out = toParts(clone(document))
  if (!CHAIN_KINDS.includes(c.kind)) throw new Error(`모르는 사슬 종류 ${c.kind}`)
  let name = c.name.trim()
  if (!ID.test(name)) throw new Error('사슬 이름은 영문 소문자로 시작하고 영문 소문자, 숫자, _만 씁니다')
  if (!c.parts.length) throw new Error(`${CHAIN_WORDS[c.kind]} 사슬에 넣을 부위를 골라 주세요`)
  if (c.kind === 'wing' && !c.web.length) throw new Error('날개 사슬에는 막 부위도 골라 주세요')
  const all = [...c.parts, ...(c.kind === 'wing' ? c.web : [])]
  if (c.pair && !all.some((id) => /_l(?=_|$)/.test(id))) throw new Error('좌우 짝 사슬은 왼쪽 부위(_l)로 만듭니다')
  if (c.pair && !/_l(?=_|$)/.test(name) && /_r(?=_|$)/.test(name)) throw new Error('좌우 짝 사슬 이름은 왼쪽(_l)으로 적습니다')
  if (c.pair && !/_l(?=_|$)/.test(name)) name = `${name}_l`
  const pair = c.pair ? { pair: true } : {}
  const spec: Raw = (() => {
    switch (c.kind) {
      case 'limb': return { kind: 'limb', name, parts: c.parts, ...pair }
      case 'segments': return { kind: 'segments', name, parts: c.parts, spread: c.spread, ...pair }
      case 'wing': return { kind: 'wing', name, parts: c.parts, web: c.web, ...pair }
      case 'fin': return { kind: 'fin', name, parts: c.parts, ...pair }
      case 'wheel': case 'rigid': {
        if (c.parts.length !== 1) throw new Error(`${CHAIN_WORDS[c.kind]} 사슬은 부위 하나입니다`)
        return { kind: c.kind, name, part: c.parts[0], ...(c.kind === 'wheel' ? { phases: 0, spokes: 4 } : {}), ...pair }
      }
    }
  })()
  out.chains = [...(out.chains as Raw[]), spec]
  return { document: out, reason: `사슬 만들기: ${CHAIN_WORDS[c.kind]} ${chainIn(out.parts as Raw[], spec)}` }
}

function removeChain(document: Raw, name: string): Edited {
  const out = toParts(clone(document))
  const chains = out.chains as Raw[]
  const gone = chains.find((c) => c.name === name)
  if (!gone) throw new Error(`사슬이 없습니다: ${name}`)
  out.chains = chains.filter((c) => c.name !== name)
  return { document: out, reason: `사슬 빼기: ${chainIn(out.parts as Raw[], gone)}` }
}

function setContact(document: Raw, partId: string, way: ContactWay | null): Edited {
  const out = toParts(clone(document))
  const part = (out.parts as Raw[]).find((p) => p.id === partId)
  if (!part) throw new Error(`부위가 없습니다: ${partId}`)
  if (way !== null && !CONTACT_WAYS.includes(way)) throw new Error(`모르는 닿는 방식 ${String(way)}`)
  const rest = (out.contacts as Raw[]).filter((c) => c.part !== partId)
  out.contacts = way ? [...rest, { part: partId, way, ...(part.pair === true ? { pair: true } : {}) }] : rest
  return { document: out, reason: `닿는 곳: ${String(part.label)} ${way ? CONTACT_WORDS[way] : '없음'}` }
}

/**
 * 「지금 자세를 값 1의 자세로」: the pose's part angles become the control's `at`. A 좌우 짝 keeps the left side's and
 * the middle's angles; the right side's twin is made from them when the plan is read.
 */
function addControl(document: Raw, plan: MannequinTemplate, id: string, label: string, pair: boolean, pose: MannequinPose): Edited {
  const out = clone(document)
  const name = label.trim()
  if (!name) throw new Error('조절값 이름을 적어 주세요')
  let cid = id.trim()
  if (!ID.test(cid)) throw new Error('조절값 id는 영문 소문자로 시작하고 영문 소문자, 숫자, _만 씁니다')
  if (pair && !/_l(?=_|$)/.test(cid)) cid = `${cid}_l`
  const at: Record<string, number> = {}
  // The pose as drawn: a control already in it counts as the angles it turns.
  const shown = resolvePose(plan, pose)
  for (const part of plan.parts) {
    if (pair && part.side === 'r') continue
    for (const angle of partTurns(part)) {
      const value = shown[`${part.id}.${angle.name}`]
      if (value) at[`${part.id}.${angle.name}`] = round(value)
    }
  }
  if (!Object.keys(at).length) throw new Error(pair ? '왼쪽이나 가운데 부위에서 돌린 각도가 없습니다. 관절을 돌린 뒤 저장해 주세요' : '자세에서 돌린 각도가 없습니다. 관절을 돌린 뒤 저장해 주세요')
  const controls = (out.controls as Raw[] | undefined) ?? []
  out.controls = [...controls, { id: cid, label: name, min: 0, max: 1, at, ...(pair ? { pair: true } : {}) }]
  return { document: out, reason: `조절값 만들기: ${name} (${Object.keys(at).length}각도${pair ? ', 좌우' : ''})` }
}

function removeControl(document: Raw, id: string): Edited {
  const out = clone(document)
  const controls = (out.controls as Raw[] | undefined) ?? []
  const found = controls.find((c) => c.id === id)
  if (!found) throw new Error(`조절값이 없습니다: ${id}`)
  out.controls = controls.filter((c) => c.id !== id)
  if (!(out.controls as Raw[]).length) delete out.controls
  return { document: out, reason: `조절값 빼기: ${String(found.label)}` }
}

// ── 부위 놓기 (M12d) ────────────────────────────────────────

type Mat3 = [number, number, number, number, number, number, number, number, number]

const turnVec = (m: Mat3, e: Vec3Expr): Vec3Expr => ({
  x: addExpr(addExpr(scaleExpr(e.x, m[0]), scaleExpr(e.y, m[1])), scaleExpr(e.z, m[2])),
  y: addExpr(addExpr(scaleExpr(e.x, m[3]), scaleExpr(e.y, m[4])), scaleExpr(e.z, m[5])),
  z: addExpr(addExpr(scaleExpr(e.x, m[6]), scaleExpr(e.y, m[7])), scaleExpr(e.z, m[8]))
})

/** The rotation taking unit `a` to unit `b` (Rodrigues; a half turn about an axis across `a` when they are opposite). */
function turnBetween(a: number[], b: number[]): Mat3 {
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  let k = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  let s = Math.hypot(...k)
  if (s < 1e-9) {
    if (dot > 0) return [1, 0, 0, 0, 1, 0, 0, 0, 1]
    k = Math.abs(a[0]) < 0.9 ? [0, -a[2], a[1]] : [a[2], 0, -a[0]]
    s = 0
  }
  const n = Math.hypot(...k)
  const [x, y, z] = k.map((c) => c / n)
  const sin = s
  const c = dot
  const t = 1 - c
  return [
    t * x * x + c, t * x * y - sin * z, t * x * z + sin * y,
    t * x * y + sin * z, t * y * y + c, t * y * z - sin * x,
    t * x * z - sin * y, t * y * z + sin * x, t * z * z + c
  ].map((v) => round(v)) as Mat3
}

/**
 * A shape turned with its part. A box stays square to the body, so its sides are shared out by how much each axis
 * turns into each (exact for a quarter turn, between for others); round sizes and a flat's thickness do not change.
 */
function turnShape(m: Mat3, shape: Raw): Raw {
  const vec = (key: string): Raw => ({ [key]: turnVec(m, shape[key] as Vec3Expr) })
  switch (shape.kind) {
    case 'capsule': case 'cylinder': return { ...shape, ...vec('a'), ...vec('b') }
    case 'sphere': return { ...shape, ...vec('center') }
    case 'flat': return { ...shape, points: (shape.points as Vec3Expr[]).map((p) => turnVec(m, p)) }
    case 'box': {
      const size = shape.size as Vec3Expr
      const share = (row: number): Expr => addExpr(addExpr(scaleExpr(size.x, round(m[row] ** 2)), scaleExpr(size.y, round(m[row + 1] ** 2))), scaleExpr(size.z, round(m[row + 2] ** 2)))
      return { ...shape, ...vec('center'), size: { x: share(0), y: share(3), z: share(6) } }
    }
    default: return shape
  }
}

/**
 * The level axis across a part (its 폭): x (across the body) unless the part reaches mostly sideways, then z (front
 * to back), so 폭 never stretches the length of a part that reaches out (M32).
 */
export function acrossAxis(tip: number[]): 'x' | 'z' {
  const [x, y, z] = tip.map(Math.abs)
  return x > 1e-9 && x >= y && x >= z ? 'z' : 'x'
}

/** A shape `k` times as deep across the part (`axis`), for a box or 납작 모양. */
function deeperShape(shape: Raw, k: number, axis: 'x' | 'z' = 'x'): Raw | null {
  const deep = (e: Vec3Expr): Vec3Expr => ({ ...e, [axis]: scaleExpr(e[axis], k) })
  switch (shape.kind) {
    case 'box': return { ...shape, center: deep(shape.center as Vec3Expr), size: deep(shape.size as Vec3Expr) }
    case 'flat': return { ...shape, points: (shape.points as Vec3Expr[]).map(deep) }
    default: return null
  }
}

function placePart(document: Raw, edit: Extract<BodyPlanStructureEdit, { type: 'place' }>): Edited {
  const out = toParts(clone(document))
  const parts = out.parts as Raw[]
  const id = writtenId(parts, edit.part)
  const part = parts.find((p) => p.id === id)
  if (!part) throw new Error(`부위가 없습니다: ${edit.part}`)
  if (edit.way === undefined && edit.attach === undefined && edit.across === undefined && edit.depth === undefined) {
    throw new Error('뻗는 쪽(way), 붙는 자리(attach, across), 깊이(depth) 중 하나는 적어 주세요')
  }
  const before = JSON.stringify(part)
  // A right part of a pair is written as its left twin, mirrored across x: a {x,y,z} for it is mirrored too (the words are per side).
  const mirror = id !== edit.part && typeof edit.way !== 'string' ? -1 : 1
  const values = Object.fromEntries((out.body as Raw[]).map((b) => [String(b.id), Number(b.value)]))
  const at = (e: Vec3Expr): number[] => [exprValue(e.x, values), exprValue(e.y, values), exprValue(e.z, values)]
  const unit = (v: number[]): number[] | null => {
    const n = Math.hypot(...v)
    return n > 1e-9 && v.every(Number.isFinite) ? v.map((c) => c / n) : null
  }
  const words: string[] = []
  if (edit.way !== undefined) {
    const raw = typeof edit.way === 'string' ? WAY[edit.way] : [edit.way.x, edit.way.y, edit.way.z]
    if (!raw) throw new Error(`뻗는 쪽은 ${Object.keys(WAY).join(', ')}이나 {x,y,z}입니다`)
    const to = unit([raw[0] * mirror, raw[1], raw[2]])
    if (!to) throw new Error('뻗는 쪽 {x,y,z}는 0이 아닌 수입니다')
    const from = unit(at(part.tip as Vec3Expr))
    if (!from) throw new Error(`${String(part.label)}${wordJosa(String(part.label), '은', '는')} 길이가 없어 돌릴 수 없습니다`)
    const m = turnBetween(from, to)
    // The part's tip and shapes turn about its joint; every part below turns with it.
    const below = new Set([id, ...writtenChildren(out, id)])
    for (const p of parts) {
      if (!below.has(String(p.id))) continue
      if (p.id !== id) p.joint = turnVec(m, p.joint as Vec3Expr)
      p.tip = turnVec(m, p.tip as Vec3Expr)
      p.shapes = (p.shapes as Raw[]).map((s) => turnShape(m, s))
    }
    words.push(`뻗는 쪽 ${typeof edit.way === 'string' ? REACH_WORDS[edit.way] : to.map((c) => round(c).toFixed(2)).join(', ')}`)
  }
  if (edit.attach !== undefined) {
    if (!(edit.attach >= 0 && edit.attach <= 1)) throw new Error('붙는 자리는 부모 길이의 0–1입니다')
    const parent = parts.find((p) => p.id === part.parent)
    if (!parent) throw new Error('맨 위 부위는 붙는 자리가 없습니다')
    const d = unit(at(parent.tip as Vec3Expr))
    if (!d) throw new Error(`부모 ${String(parent.label)}${wordJosa(String(parent.label), '은', '는')} 길이가 없어 붙는 자리를 옮길 수 없습니다`)
    // Only the place along the parent changes; the side and front offsets stay.
    const joint = part.joint as Vec3Expr
    const dot = addExpr(addExpr(scaleExpr(joint.x, d[0]), scaleExpr(joint.y, d[1])), scaleExpr(joint.z, d[2]))
    part.joint = addVec(addVec(joint, scaleVec(along(d as [number, number, number], dot), -1)), scaleVec(parent.tip as Vec3Expr, edit.attach))
    words.push(`붙는 자리 ${round(edit.attach)}`)
  }
  if (edit.across !== undefined) {
    // A 좌우 짝's joint nearer the middle or further out (D5: a shoulder off the body could not come in).
    if (!(edit.across >= 0 && edit.across <= 2)) throw new Error('가로 붙는 자리(across)는 지금 몸 가운데에서 떨어진 거리의 0–2배입니다')
    const joint = part.joint as Vec3Expr
    if (Math.abs(exprValue(joint.x, values)) < 1e-9) throw new Error(`${String(part.label)}${wordJosa(String(part.label), '은', '는')} 몸 가운데에 붙어 있어 가로로 옮길 수 없습니다`)
    part.joint = { ...joint, x: scaleExpr(joint.x, edit.across) }
    words.push(`가로 붙는 자리 ×${round(edit.across)}`)
  }
  if (edit.depth !== undefined) {
    if (!(edit.depth >= 0.3 && edit.depth <= 3)) throw new Error('깊이는 지금의 0.3–3배입니다')
    const axis = acrossAxis(at(part.tip as Vec3Expr))
    const shapes = (part.shapes as Raw[]).map((s) => deeperShape(s, edit.depth!, axis) ?? s)
    if (!(part.shapes as Raw[]).some((s) => deeperShape(s, 1))) throw new Error(`${String(part.label)}에는 상자나 납작 모양이 없어 깊이를 바꿀 수 없습니다(둥근 모양은 굵기로 바꿉니다)`)
    part.shapes = shapes
    // A 좌우 짝 on this part keeps to its side (only when the 폭 runs across the body).
    if (axis === 'x') for (const p of parts) if (p.parent === id && p.pair === true && part.pair !== true) p.joint = { ...(p.joint as Vec3Expr), x: scaleExpr((p.joint as Vec3Expr).x, edit.depth) }
    words.push(`깊이 ×${round(edit.depth)}`)
  }
  // D5: a depth of 1 read as 「back to 1」 changed nothing and said nothing.
  if (JSON.stringify(part) === before) throw new Error('바뀐 것이 없습니다. across와 depth는 지금의 배수라 1은 그대로이고, way와 attach는 지금과 같습니다')
  return { document: out, reason: `부위 놓기: ${String(part.label)}${part.pair === true ? ' (좌우)' : ''} ${words.join(' · ')}` }
}

// ── 모양 바꾸기 (M31) ───────────────────────────────────────

/** The shape a part is drawn as: its first shape that is not a mark (eyes and the like stay as they are). */
function mainShapeIndex(part: Raw): number {
  return ((part.shapes as Raw[] | undefined) ?? []).findIndex((s) => s.mark !== true)
}

/** The shape a written part is drawn as (a plan sized by v1 code read as parts), or null for a part with marks only. */
export function partShape(document: Raw, id: string): PartShape | null {
  const parts = toParts(document).parts as Raw[]
  const part = parts.find((p) => p.id === writtenId(parts, id))
  if (!part) return null
  const kind = (part.shapes as Raw[])[mainShapeIndex(part)]?.kind
  return PART_SHAPES.includes(kind as PartShape) ? kind as PartShape : null
}

const AXES = ['x', 'y', 'z'] as const

/**
 * A part drawn as another shape. The old shape is read as a line a→b and a thickness across it, and the new one is
 * drawn on that line: a 상자 starts square across (its 폭 is the 굵기), a 캡슐 or 원통 drops a 상자's 폭, a 공 sits in
 * the middle as big as the line or the 굵기, and a 납작 모양 is as wide as the 굵기 (as 「부위 더하기」 draws them).
 */
function reshape(document: Raw, partId: string, shape: PartShape): Edited {
  if (!PART_SHAPES.includes(shape)) throw new Error(`모르는 모양 ${String(shape)}`)
  const out = toParts(clone(document))
  const parts = out.parts as Raw[]
  const id = writtenId(parts, partId)
  const part = parts.find((p) => p.id === id)
  if (!part) throw new Error(`부위가 없습니다: ${partId}`)
  const label = String(part.label)
  const index = mainShapeIndex(part)
  if (index < 0) throw new Error(`${label}에는 바꿀 모양이 없습니다`)
  const shapes = part.shapes as Raw[]
  const old = shapes[index]
  if (old.kind === shape) throw new Error(`${label}${wordJosa(label, '은', '는')} 이미 ${SHAPE_WORDS[shape]}입니다`)
  const values = Object.fromEntries((out.body as Raw[]).map((b) => [String(b.id), Number(b.value)]))
  const at = (e: Vec3Expr): number[] => [exprValue(e.x, values), exprValue(e.y, values), exprValue(e.z, values)]
  const unit = (v: number[]): [number, number, number] | null => {
    const n = Math.hypot(...v)
    return n > 1e-9 && v.every(Number.isFinite) ? [v[0] / n, v[1] / n, v[2] / n] : null
  }
  const minus = (a: Vec3Expr, b: Vec3Expr): Vec3Expr => addVec(a, scaleVec(b, -1))
  /** A written length as a sum, kept a sum when it lies along one axis. */
  const size = (v: Vec3Expr): Expr => {
    const n = at(v)
    const on = [0, 1, 2].filter((i) => Math.abs(n[i]) > 1e-9)
    return on.length === 1 ? scaleExpr(v[AXES[on[0]]], Math.sign(n[on[0]])) : round(Math.hypot(...n))
  }
  const tipWay = unit(at(part.tip as Vec3Expr))
  const line = ((): { a: Vec3Expr; b: Vec3Expr; thick: Expr } => {
    switch (old.kind) {
      case 'capsule': case 'cylinder': return { a: old.a as Vec3Expr, b: old.b as Vec3Expr, thick: scaleExpr(old.r as Expr, 2) }
      case 'sphere': {
        const r = along(tipWay ?? [0, -1, 0], old.r as Expr)
        return { a: minus(old.center as Vec3Expr, r), b: addVec(old.center as Vec3Expr, r), thick: scaleExpr(old.r as Expr, 2) }
      }
      case 'box': {
        // The box's length runs the way the part's tip does (its longest side for a part without one); 폭 is across the body (x).
        const box = old.size as Vec3Expr
        const sides = at(box).map(Math.abs)
        const pick = tipWay ? tipWay.map(Math.abs) : sides
        const k = pick.indexOf(Math.max(...pick))
        const axis: [number, number, number] = [0, 0, 0]
        axis[k] = tipWay && tipWay[k] < 0 ? -1 : 1
        const half = along(axis, scaleExpr(box[AXES[k]], 0.5))
        const thickAxis = k === 1 ? 2 : 1
        return { a: minus(old.center as Vec3Expr, half), b: addVec(old.center as Vec3Expr, half), thick: scaleExpr(box[AXES[thickAxis]], Math.sign(at(box)[thickAxis]) || 1) }
      }
      case 'flat': {
        const points = old.points as Vec3Expr[]
        return { a: points[0], b: points[1], thick: size(minus(points[points.length - 1], points[0])) }
      }
      default: throw new Error(`${label}의 모양 ${String(old.kind)}은 바꿀 수 없습니다`)
    }
  })()
  const { a, b, thick } = line
  const t = exprValue(thick, values)
  const span = at(minus(b, a))
  const way = unit(span) ?? tipWay ?? [0, -1, 0]
  const middle = scaleVec(addVec(a, b), 0.5)
  const next = ((): Raw => {
    switch (shape) {
      case 'capsule': case 'cylinder': return { kind: shape, a, b, r: scaleExpr(thick, 0.5) }
      case 'sphere': {
        const length = Math.hypot(...span)
        return { kind: 'sphere', center: middle, r: length > t ? round(length / 2) : scaleExpr(thick, 0.5) }
      }
      case 'box': {
        const side = (i: 0 | 1 | 2): Expr => (Math.abs(span[i]) > t ? scaleExpr(minus(b, a)[AXES[i]], Math.sign(span[i])) : thick)
        return { kind: 'box', center: middle, size: { x: side(0), y: side(1), z: side(2) } }
      }
      case 'flat': {
        const reach = (Object.keys(WAY) as Reach[]).reduce((best, w) => {
          const score = (r: Reach): number => WAY[r][0] * Math.abs(way[0]) + WAY[r][1] * way[1] + WAY[r][2] * way[2]
          return score(w) > score(best) ? w : best
        }, 'down')
        const across = along(ACROSS_WAY[reach], thick)
        return { kind: 'flat', points: [a, b, addVec(b, across), addVec(a, across)], thick: 0.02 }
      }
    }
  })()
  part.shapes = shapes.map((s, i) => (i === index ? next : s))
  return { document: out, reason: `모양 바꾸기: ${label}${part.pair === true ? ' (좌우)' : ''} ${SHAPE_WORDS[old.kind as PartShape] ?? String(old.kind)} → ${SHAPE_WORDS[shape]}` }
}

/** What each edit is called when it is refused: 「사슬을 만들 수 없습니다: …」. */
const REFUSED: Record<BodyPlanStructureEdit['type'], string> = {
  addPart: '부위를 더할 수 없습니다', removePart: '부위를 뺄 수 없습니다', chain: '사슬을 만들 수 없습니다', removeChain: '사슬을 뺄 수 없습니다',
  contact: '닿는 곳을 바꿀 수 없습니다', control: '조절값을 만들 수 없습니다', removeControl: '조절값을 뺄 수 없습니다',
  place: '부위를 놓을 수 없습니다', shape: '모양을 바꿀 수 없습니다', partDetails: '부위 값을 바꿀 수 없습니다', curl: '벤드를 바꿀 수 없습니다'
}

function partDetails(document: Raw, edit: Extract<BodyPlanStructureEdit, { type: 'partDetails' }>): Edited {
  const out = toParts(clone(document))
  const parts = out.parts as Raw[]
  const part = parts.find((p) => p.id === edit.part)
  if (!part) throw new Error('부위가 없습니다')
  if (edit.label !== undefined) {
    if (!edit.label.trim()) throw new Error('부위 이름을 적어 주세요')
    part.label = edit.label.trim()
  }
  if (edit.kind !== undefined) {
    if (edit.kind !== null && !JOINT_KINDS.includes(edit.kind)) throw new Error('모르는 관절 종류입니다')
    const saved = (part.savedJointAngles as Record<string, unknown> | undefined) ?? {}
    const old = String(part.kind ?? 'original')
    const next = edit.kind ?? 'original'
    if (old !== next) {
      if (part.angles !== undefined) saved[old] = part.angles
      if (saved[next] !== undefined) part.angles = saved[next]
      else delete part.angles
      if (Object.keys(saved).length) part.savedJointAngles = saved
      if (edit.kind === null) delete part.kind
      else part.kind = edit.kind
    }
  }
  return { document: out, reason: `부위 값: ${String(part.label)}` }
}

/** Only the part's own mark changes: a plan sized by v1 code stays one. */
function setCurl(document: Raw, plan: MannequinTemplate, partId: string, on: boolean): Edited {
  const out = clone(document)
  const parts = out.parts as Raw[]
  const id = writtenId(parts, partId)
  const both = [id, id.replace(/_(l|r)(?=_|$)/, (side) => side === '_l' ? '_r' : '_l')]
  const chosen = parts.filter((p) => both.includes(String(p.id)))
  const part = parts.find((p) => p.id === id)
  if (!part) throw new Error(`부위가 없습니다: ${partId}`)
  const label = String(part.label).replace(/^(왼|오른) /, '')
  if ((part.curl === true) === on) throw new Error(`${label}의 벤드는 이미 ${on ? '켜져' : '꺼져'} 있습니다`)
  const length = Math.max(...rawTip(plan, id))
  if (on && length < 1e-6) throw new Error(`${label}에는 길이가 없습니다`)
  for (const p of chosen) {
    if (on) p.curl = true
    else delete p.curl
  }
  if (on) return { document: out, reason: `벤드 켬: ${label}` }
  // A 조절값 that curled the part keeps its other angles; one left with none goes.
  const gone = (key: string): boolean => both.some((name) => CURL_NAMES.some((curl) => key === `${name}.${curl}`))
  const fixed: string[] = []
  const controls = ((out.controls as Raw[] | undefined) ?? []).flatMap((c) => {
    const at = Object.entries(c.at as Record<string, number>)
    const kept = at.filter(([key]) => !gone(key))
    if (kept.length === at.length) return [c]
    fixed.push(`조절값 ${String(c.label)}`)
    return kept.length ? [{ ...c, at: Object.fromEntries(kept) }] : []
  })
  if (controls.length) out.controls = controls
  else delete out.controls
  return { document: out, reason: `벤드 끔: ${label}${fixed.length ? ` · 함께 고침: ${fixed.join(', ')}` : ''}` }
}

const rawTip = (plan: MannequinTemplate, id: string): number[] =>
  rawGeometry(plan, bodyValues(plan, {}))[id].tip.toArray().map(Math.abs)

/** One structural edit, the result read as a plan (so a chain that breaks the kind's rule is refused in words). */
export function editStructure(document: Raw, edit: BodyPlanStructureEdit): Edited {
  try {
    const plan = readBodyPlan(document, '작업본')
    const result = ((): Edited => {
      switch (edit.type) {
        case 'addPart': return addPart(document, edit.part)
        case 'removePart': return removePart(document, edit.part, edit.children)
        case 'chain': return addChain(document, edit.chain)
        case 'removeChain': return removeChain(document, edit.name)
        case 'contact': return setContact(document, edit.part, edit.way)
        case 'control': return addControl(document, plan, edit.id, edit.label, edit.pair, edit.pose)
        case 'removeControl': return removeControl(document, edit.id)
        case 'place': return placePart(document, edit)
        case 'shape': return reshape(document, edit.part, edit.shape)
        case 'partDetails': return partDetails(document, edit)
        case 'curl': return setCurl(document, plan, edit.part, edit.on)
      }
    })()
    if (edit.type === 'removePart' || edit.type === 'shape' || (edit.type === 'partDetails' && edit.label !== undefined)) {
      updateBodyValues(document, result.document, edit.part)
    }
    result.document.geometry = writtenGeometry(plainGeometry(result.document.geometry), (result.document.parts as Raw[]).some((p) => p.curl))
    readBodyPlan(result.document, '고친 몸 틀')
    return result
  } catch (error) {
    const text = (error instanceof Error ? error.message : String(error)).replace(/^(작업본|고친 몸 틀): /, '')
    throw new Error(`${REFUSED[edit.type]}: ${text}`)
  }
}

/** A part's children in the written plan (what 「자식까지 함께 빼기」 removes). */
export function writtenChildren(document: Raw, partId: string): string[] {
  const parts = document.parts as Raw[]
  const out: string[] = []
  const take = (id: string): void => {
    for (const p of parts) {
      if (p.parent !== id) continue
      out.push(String(p.id))
      take(String(p.id))
    }
  }
  take(partId)
  return out
}

/**
 * 시험 자세 (design 2-8): 서기, then each chain bent all the way: every part of it at the end of its first angle's
 * range away from 0 (a pair's right twin too). Named for the person and the guide.
 */
export function testPoses(plan: MannequinTemplate): { id: string; label: string; pose: MannequinPose }[] {
  const out: { id: string; label: string; pose: MannequinPose }[] = [{ id: 'stand', label: '서기', pose: {} }]
  for (const chain of plan.chainKinds ?? Object.entries(plan.chains).map(([name, parts]): ChainSpec => ({ kind: 'limb', name, parts }))) {
    const ids = 'part' in chain ? [chain.part] : chain.parts
    const pose: MannequinPose = {}
    for (const id of ids) {
      const angle = partDef(plan, id)?.angles.find((a) => a.name !== 'spin') ?? null
      if (!angle) continue
      pose[`${id}.${angle.name}`] = Math.abs(angle.max) >= Math.abs(angle.min) ? angle.max : angle.min
    }
    if (Object.keys(pose).length) out.push({ id: `chain:${chain.name}`, label: `${chainLabel(chain.name, ids.map((id) => partDef(plan, id)?.label ?? partLabel(id)))} 끝까지 굽히기`, pose })
  }
  for (const c of plan.controls ?? []) out.push({ id: `control:${c.id}`, label: `${c.label} 1`, pose: { [controlKey(c.id)]: c.max >= 1 ? 1 : c.max } })
  return out
}
