import type { Point, RigPartLayer } from '../core/methods/pixel/document'
import { asArray, asInt, asRecord, asString } from '../core/json'
import { bodyPlan, type BodyPlanRef } from './bodyPlan'
import { motionBodyNames } from './bodyWords'
import type { ChainSpec, MannequinTemplate } from './mannequin'
import { chainLabel } from './partNames'
import { DIRECTIONS, type Direction } from './rig'
import type { InputVersionRef } from './stages'

/** Canvas coordinates and lengths in half-pixel steps, with the top-left cell center at (0, 0). */
export type GuideShape =
  | { kind: 'capsule'; from: Point; to: Point; thickness: number }
  | { kind: 'circle'; center: Point; radius: number }
  | { kind: 'rect'; center: Point; width: number; height: number }

export interface GuideGroup {
  id: string
  parts: string[]
  shapes: GuideShape[]
}

export interface GuideContext {
  touch: InputVersionRef
  width: number
  height: number
  bodyPlan: BodyPlanRef | null
  direction: Direction
}

export interface PartGuides extends GuideContext {
  v: 1
  groups: GuideGroup[]
}

export type PartGuideEdit =
  | { kind: 'addGroup'; id: string; parts: string[]; context?: GuideContext }
  | { kind: 'deleteGroup'; id: string }
  | { kind: 'setParts'; id: string; parts: string[] }
  | { kind: 'splitGroup'; id: string; newId: string; parts: string[] }
  | { kind: 'addShape'; id: string; shape: GuideShape }
  | { kind: 'deleteShape'; id: string; index: number }
  | { kind: 'moveShape'; id: string; index: number; delta: Point }
  | { kind: 'resizeShape'; id: string; index: number; shape: GuideShape }

export interface GuideChoice {
  id: string
  label: string
  parts: string[]
}

export interface GuideChoices {
  singles: GuideChoice[]
  groups: GuideChoice[]
}

export type GuideProblem =
  | { kind: 'no-owner'; group: ''; cells: [x: number, y: number][] }
  | { kind: 'empty-group'; group: string; cells: [x: number, y: number][] }

/** Inclusive horizontal run, ordered by row and then by start column. */
export type GuideSpan = [y: number, x0: number, x1: number]

export interface GuideCutInput {
  v: 1
  width: number
  height: number
  groups: { id: string; parts: string[]; spans: GuideSpan[] }[]
}

function halfPixel(value: unknown, what: string, length = false): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value * 4) || !Number.isInteger(value * 2)) {
    throw new Error(`${what}: 반 픽셀 단위 값이어야 합니다`)
  }
  if (length && value <= 0) throw new Error(`${what}: 길이는 0보다 커야 합니다`)
  return value === 0 ? 0 : value
}

function guidePoint(value: unknown, what: string): Point {
  const { x, y } = asRecord(value, what)
  return { x: halfPixel(x, `${what}.x`), y: halfPixel(y, `${what}.y`) }
}

function parseGuideShape(value: unknown, what: string): GuideShape {
  const raw = asRecord(value, what)
  const length = (key: string) => halfPixel(raw[key], `${what}.${key}`, true)
  switch (raw.kind) {
    case 'capsule':
      return { kind: 'capsule', from: guidePoint(raw.from, `${what}.from`), to: guidePoint(raw.to, `${what}.to`), thickness: length('thickness') }
    case 'circle':
      return { kind: 'circle', center: guidePoint(raw.center, `${what}.center`), radius: length('radius') }
    case 'rect':
      return { kind: 'rect', center: guidePoint(raw.center, `${what}.center`), width: length('width'), height: length('height') }
    default:
      throw new Error(`${what}: 모르는 울타리 도형입니다`)
  }
}

type GuideRig = Pick<RigPartLayer, 'parts' | 'skeleton' | 'mannequin' | 'guides'>

function guidePlan(rig: GuideRig, ref = rig.guides?.bodyPlan ?? rig.mannequin): MannequinTemplate | null {
  return ref ? bodyPlan(ref.template, ref.templateVersion) : null
}

function guidePartFilter({ parts, skeleton, mannequin }: GuideRig, plan: MannequinTemplate | null) {
  const attachments = new Set(parts.filter(({ role }) => role === 'equip' || role === 'fx').map(({ id }) => id))
  for (const slot of skeleton?.slots ?? []) if (slot.fx) attachments.add(slot.id)
  for (const extra of mannequin?.extras ?? []) attachments.add(extra.id)
  const anatomy = new Set(plan?.parts.flatMap(({ id }) => [id, plan.slots[id] ?? id]))
  const legacyAttachment = /^(?:(?:weapon|shield|sword|blade)(?:[_.-]|$)|fx\.)/i
  return (id: string) => !attachments.has(id) && (anatomy.has(id) || !legacyAttachment.test(id))
}

export function guidePartIds(rig: GuideRig, plan = guidePlan(rig)): string[] {
  return rig.parts.map(({ id }) => id).filter(guidePartFilter(rig, plan))
}

export function validateGuideGroups(groups: readonly Pick<GuideGroup, 'id' | 'parts'>[], parts: readonly string[]): void {
  const allowed = new Set(parts)
  const ids = new Set<string>()
  const assigned = new Set<string>()
  for (const group of groups) {
    if (ids.has(group.id)) throw new Error(`울타리 이름 ${group.id}이 겹칩니다`)
    if (group.parts.length === 0) throw new Error('울타리에 부위를 하나 이상 골라야 합니다')
    ids.add(group.id)
    for (const id of group.parts) {
      if (!allowed.has(id)) throw new Error(`울타리에 고를 수 없는 부위입니다 (${id})`)
      if (assigned.has(id)) throw new Error(`울타리에서 부위 ${id}이 겹칩니다`)
      assigned.add(id)
    }
  }
}

export function parsePartGuides(value: unknown, rigOrSlots: GuideRig | readonly string[]): PartGuides | undefined {
  if (value === undefined || value === null) return undefined
  const raw = asRecord(value, '울타리')
  if (raw.v !== 1) throw new Error('모르는 울타리 형식입니다')
  const groups = asArray(raw.groups, '울타리 목록').map((value, i): GuideGroup => {
    const field = `guides.groups[${i}]`
    const group = asRecord(value, field)
    return {
      id: asString(group.id, `${field}.id`),
      parts: asArray(group.parts, `${field}.parts`).map((id) => asString(id, `${field}.parts`)),
      shapes: asArray(group.shapes, `${field}.shapes`).map((shape, j) => parseGuideShape(shape, `${field}.shapes[${j}]`))
    }
  })
  if (groups.length === 0) return undefined
  const touch = asRecord(raw.touch, '손질 판')
  if (touch.stageId !== '04-touch') throw new Error('울타리의 손질 판을 확인해 주세요')
  const plan = raw.bodyPlan === null ? null : asRecord(raw.bodyPlan, '몸 틀')
  const ref = plan && { template: asString(plan.template, '몸 틀.template'), templateVersion: asInt(plan.templateVersion, '몸 틀.templateVersion', 1) }
  const parts = 'parts' in rigOrSlots ? guidePartIds(rigOrSlots, guidePlan(rigOrSlots, ref ?? undefined)) : rigOrSlots
  validateGuideGroups(groups, parts)
  const direction = DIRECTIONS.find((d) => d === raw.direction)
  if (!direction) throw new Error('울타리의 바라보는 방향을 확인해 주세요')
  return {
    v: 1,
    touch: {
      assetId: asString(touch.assetId, '손질 판.assetId'), stageId: touch.stageId,
      version: asInt(touch.version, '손질 판.version', 1), hash: asString(touch.hash, '손질 판.hash')
    },
    width: asInt(raw.width, '울타리 가로', 1),
    height: asInt(raw.height, '울타리 세로', 1),
    bodyPlan: ref,
    direction,
    groups
  }
}

const scale = (value: number) => BigInt(value * 4)
const squared = (x: bigint, y: bigint) => x * x + y * y
const min = (a: bigint, b: bigint) => a < b ? a : b
const max = (a: bigint, b: bigint) => a > b ? a : b

interface GuideRaster {
  left: bigint
  right: bigint
  top: bigint
  bottom: bigint
  contains: (x: bigint, y: bigint) => boolean
}

function raster(shape: GuideShape): GuideRaster {
  if (shape.kind === 'capsule') {
    const ax = scale(shape.from.x), ay = scale(shape.from.y)
    const bx = scale(shape.to.x), by = scale(shape.to.y)
    const radius = scale(shape.thickness) / 2n
    const dx = bx - ax, dy = by - ay
    const length2 = squared(dx, dy), radius2 = radius * radius
    return {
      left: min(ax, bx) - radius, right: max(ax, bx) + radius,
      top: min(ay, by) - radius, bottom: max(ay, by) + radius,
      contains(x, y) {
        const px = x - ax, py = y - ay
        const along = px * dx + py * dy
        if (along <= 0n) return squared(px, py) <= radius2
        if (along >= length2) return squared(x - bx, y - by) <= radius2
        const cross = px * dy - py * dx
        return cross * cross <= radius2 * length2
      }
    }
  }
  const x = scale(shape.center.x), y = scale(shape.center.y)
  const halfWidth = shape.kind === 'rect' ? scale(shape.width) / 2n : scale(shape.radius)
  const halfHeight = shape.kind === 'rect' ? scale(shape.height) / 2n : halfWidth
  return {
    left: x - halfWidth, right: x + halfWidth, top: y - halfHeight, bottom: y + halfHeight,
    contains: shape.kind === 'rect' ? () => true : (cx, cy) => squared(cx - x, cy - y) <= halfWidth * halfWidth
  }
}

function cellRuns(y: number, x0: number, x1: number, contains: (x: number) => boolean, spans: GuideSpan[]): void {
  let start = -1
  for (let x = x0; x <= x1; x++) {
    const inside = contains(x)
    if (inside && start < 0) start = x
    if (inside || start < 0) continue
    spans.push([y, start, x - 1])
    start = -1
  }
  if (start >= 0) spans.push([y, start, x1])
}

export function guideSpans(shapes: readonly GuideShape[], width: number, height: number): GuideSpan[] {
  const spans: GuideSpan[] = []
  for (const shape of shapes) {
    const { left, right, top, bottom, contains } = raster(shape)
    if (right < 0n || bottom < 0n) continue
    const x0 = Number((max(0n, left) + 3n) / 4n), x1 = Number(min(BigInt(width - 1), right / 4n))
    const y0 = Number((max(0n, top) + 3n) / 4n), y1 = Number(min(BigInt(height - 1), bottom / 4n))
    if (x0 > x1) continue
    for (let y = y0; y <= y1; y++) {
      const cy = scale(y)
      if (shape.kind === 'rect') spans.push([y, x0, x1])
      else cellRuns(y, x0, x1, (x) => contains(scale(x), cy), spans)
    }
  }
  const merged: GuideSpan[] = []
  for (const [y, x0, x1] of spans.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = merged.at(-1)
    if (last && last[0] === y && last[2] + 1 >= x0) last[2] = Math.max(last[2], x1)
    else merged.push([y, x0, x1])
  }
  return merged
}

export function buildGuideCutInput(guides: PartGuides | undefined, slots: readonly string[]): GuideCutInput | undefined {
  if (!guides?.groups.length) return undefined
  validateGuideGroups(guides.groups, slots)
  const { width, height } = guides
  return {
    v: 1, width, height,
    groups: guides.groups.map(({ id, parts, shapes }) => ({
      id, parts: slots.filter((slot) => parts.includes(slot)), spans: guideSpans(shapes, width, height)
    }))
  }
}

export function cellInGuideSpans(spans: readonly GuideSpan[], x: number, y: number): boolean {
  let lo = 0, hi = spans.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    const [row, x0, x1] = spans[mid]
    if (row < y || (row === y && x1 < x)) lo = mid + 1
    else if (row > y || x0 > x) hi = mid
    else return true
  }
  return false
}

export function partsAllowedByGuides(input: GuideCutInput | undefined, parts: readonly string[], x: number, y: number): string[] {
  return parts.filter((id) => {
    const group = input?.groups.find(({ parts }) => parts.includes(id))
    return !group || cellInGuideSpans(group.spans, x, y)
  })
}

/** Undefined for an unguarded part, an empty list for a guarded part with no covered cells. */
export function hiddenGuideSpans(
  input: GuideCutInput | undefined, parts: readonly string[], id: string, hasInk: (id: string, x: number, y: number) => boolean
): GuideSpan[] | undefined {
  const group = input?.groups.find(({ parts }) => parts.includes(id))
  const index = parts.indexOf(id)
  if (!group || index < 0) return undefined
  const front = parts.slice(index + 1)
  const hidden: GuideSpan[] = []
  for (const [y, x0, x1] of group.spans) {
    cellRuns(y, x0, x1, (x) => front.some((part) => hasInk(part, x, y)), hidden)
  }
  return hidden
}

function limbChain(name: string, parts: [string, string]): ChainSpec {
  return { kind: 'limb', name, parts }
}

export function guideChoices(rig: GuideRig, plan = guidePlan(rig)): GuideChoices {
  const { parts, skeleton } = rig
  const eligible = guidePartFilter(rig, plan)
  const labels = new Map(plan?.parts.map(({ id, label }) => [id, label]))
  const bodyNames = motionBodyNames(plan ?? null)
  const singles = parts.filter(({ id }) => eligible(id))
    .map(({ id, name }) => ({ id, label: labels.get(id) ?? name, parts: [id] }))
  const slotLabels = new Map(singles.map(({ id, label }) => [id, label]))

  const boneSlots = new Map(skeleton?.bones.map(({ id, partId }) => [id, partId]))
  for (const part of parts) {
    if (!eligible(part.id)) continue
    for (const bone of part.bones ?? []) boneSlots.set(bone, part.id)
    if (part.joint) boneSlots.set(part.joint, part.id)
  }
  for (const { id, bone, bones } of skeleton?.slots ?? []) {
    if (!eligible(id)) continue
    for (const member of [bone, ...bones]) boneSlots.set(member, id)
  }
  const slotFor = (bone: string) => boneSlots.get(bone) ?? plan?.slots[bone] ?? bone
  const tree = plan?.parts ?? skeleton?.bones ?? []
  const chains = plan
    ? plan.chainKinds ?? Object.entries(plan.chains).map(([name, parts]) => limbChain(name, parts))
    : Object.entries(skeleton?.ik ?? {}).map(([name, chain]) => limbChain(name, chain.bones))

  function limbEndParts(lower: string): string[] {
    const result: string[] = []
    const seen = new Set([lower])
    const tip = /(?:^|_)(?:hand|foot)(?:_|$)/
    const visit = (id: string) => {
      const children = tree.filter(({ parent }) => parent === id).map(({ id }) => id)
      if (!plan) children.push(...parts.filter(({ parent }) => parent === slotFor(id)).map(({ id }) => id))
      for (const child of children) {
        if (seen.has(child) || !eligible(slotFor(child))) continue
        seen.add(child)
        result.push(child)
        if (!tip.test(child) && !tip.test(slotFor(child))) visit(child)
      }
    }
    visit(lower)
    return result
  }

  const groups: GuideChoice[] = []
  for (const chain of chains) {
    if (!('parts' in chain)) continue
    const bones = chain.kind === 'limb' ? [...chain.parts, ...limbEndParts(chain.parts[1])]
      : chain.kind === 'wing' ? [...chain.parts, ...chain.web] : chain.parts
    const members = [...new Set(bones.map(slotFor).filter((id) => slotLabels.has(id)))]
    if (members.length < 2) continue
    const names = members.map((id) => slotLabels.get(id) ?? id)
    groups.push({ id: chain.name, label: bodyNames?.[chain.name] ?? labels.get(chain.name) ?? chainLabel(chain.name, names), parts: members })
  }
  return { singles, groups }
}
